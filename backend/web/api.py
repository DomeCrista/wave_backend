import json
import math
import re
import logging
import socket
import threading
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import time
from urllib.parse import parse_qs, unquote, urlparse

from backend.web.auth import COOKIE as AUTH_COOKIE, REMEMBER_TTL_MS, AuthError, public_user
from backend.core.config import HttpRequestLimits, MAX_INGEST_HEX_BYTES
from backend.core.errors import IngestionError
from backend.system import metrics
from backend.core import version as backend_version
from backend.ingest.service import IngestionService
from backend.trips.share import ShareError
from backend.maps.tile_proxy import TileUnavailable
from backend.maps.vector_map_proxy import local_origin
from backend.ingest.radio import MAX_RADIO_HEX_BYTES
from backend.core.paths import STATIC_DIR


STATIC_FILES = {
    "/": ("live.html", "text/html; charset=utf-8"),
    "/live": ("live.html", "text/html; charset=utf-8"),
    "/trips": ("trips.html", "text/html; charset=utf-8"),
    "/trip": ("trip.html", "text/html; charset=utf-8"),
    "/guide": ("guide.html", "text/html; charset=utf-8"),
    "/notifications": ("notifications.html", "text/html; charset=utf-8"),
    "/assistant": ("assistant.html", "text/html; charset=utf-8"),
    "/system": ("system.html", "text/html; charset=utf-8"),
    "/costs": ("costs.html", "text/html; charset=utf-8"),
    "/coaching": ("coaching.html", "text/html; charset=utf-8"),
    "/maintenance": ("maintenance.html", "text/html; charset=utf-8"),
    "/settings": ("settings.html", "text/html; charset=utf-8"),
    "/app": ("webapp.html", "text/html; charset=utf-8"),
    # Interfaccia Next (ADR-0131): sito desktop su /next, webapp telefono su /next/app/ (ambito e service worker propri).
    "/next": ("next.html", "text/html; charset=utf-8"),
    "/next/": ("next.html", "text/html; charset=utf-8"),
    "/next/app": ("next-app.html", "text/html; charset=utf-8"),
    "/next/app/": ("next-app.html", "text/html; charset=utf-8"),
    "/next/app/sw.js": ("next-app-sw.js", "text/javascript; charset=utf-8"),
    "/next/app/manifest.webmanifest": ("next-app.webmanifest", "application/manifest+json"),
    # Accesso (WI-146): la pagina di login sta anche dentro l'ambito della webapp, così l'app installata non esce dalla sua finestra.
    "/next/login": ("next-login.html", "text/html; charset=utf-8"),
    "/next/app/login": ("next-login.html", "text/html; charset=utf-8"),
    "/sw.js": ("sw.js", "text/javascript; charset=utf-8"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
    "/debug": ("index.html", "text/html; charset=utf-8"),
    "/debug/": ("index.html", "text/html; charset=utf-8"),
    "/live.js": ("live.js", "text/javascript; charset=utf-8"),
    "/live-model.js": ("live-model.js", "text/javascript; charset=utf-8"),
    "/live-map.js": ("live-map.js", "text/javascript; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/app.css": ("app.css", "text/css; charset=utf-8"),
}

# Explicit generated asset allowlist; no directory listing or arbitrary file paths.
STATIC_FILES.update(json.loads(
    (STATIC_DIR / "gui/asset-manifest.json").read_text(encoding="utf-8")))

# Accesso (WI-146, ADR-0132): tutto il sito chiede la sessione (cookie `wave_session`); senza, le pagine rispondono 401 con una pagina
# visuale e il resto 401 JSON. Liberi solo: ingest del firmware, healthcheck, pagina di login con i suoi file, manifest, service worker
# e icone delle app (file senza dati, che il browser o il sistema possono chiedere senza cookie).
PUBLIC_GET = frozenset({"/health", "/next/login", "/next/app/login", "/manifest.webmanifest", "/next/app/manifest.webmanifest",
                        "/sw.js", "/next/app/sw.js", "/gui/css/next-login.css", "/gui/js/next-core.js", "/gui/js/next-login.js",
                        # pagina dei link condivisi (WI-149): solo codice e stile, nessun dato
                        "/gui/css/next-share.css", "/gui/js/next-share.js", "/gui/vendor/leaflet/leaflet.js", "/gui/vendor/leaflet/leaflet.css"})
PUBLIC_POST = frozenset({"/ingest", "/ingest/radio", "/ingest/driving", "/ingest/driving/maneuvers"})
PUBLIC_PREFIXES = ("/gui/app/", "/api/auth/")   # /api/auth/* controlla da sé la sessione (login e logout sono liberi)
LOGIN_PAGES = frozenset({"/next/login", "/next/app/login"})
METRIC_PAGES = frozenset(p for p, (_, kind) in STATIC_FILES.items() if kind.startswith("text/html"))
METRIC_STATIC = frozenset(STATIC_FILES) - METRIC_PAGES
METRIC_METHODS = frozenset({"GET", "POST", "PATCH", "DELETE", "HEAD"})
UNAUTHORIZED_PAGE = "next-401.html"

# Link condivisi (WI-149, ADR-0140): tutto ciò che un token apre sta sotto /s/<token>; nessun'altra rotta lo accetta.
SHARE_PREFIX = "/s/"
SHARE_PAGE = "next-share.html"
SHARE_RE = re.compile(r"/s/([A-Za-z0-9_-]{20,128})(?:/(data|charts|live|track|tiles/([0-9]{1,2})/([0-9]{1,8})/([0-9]{1,8})\.png))?")
SHARE_HEADERS = (("Referrer-Policy", "no-referrer"), ("X-Robots-Tag", "noindex, nofollow"), ("X-Content-Type-Options", "nosniff"))
SHARE_PAGE_HEADERS = (*SHARE_HEADERS, ("X-Frame-Options", "DENY"), ("Cache-Control", "no-store"),
                      ("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                       "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"))
TOKEN_IN_PATH = re.compile(r"^/s/[^/?]+")


def reject_json_constant(value: str):
    raise ValueError("non-finite JSON constants are not supported")


def finite_json_float(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("JSON numbers must be finite")
    return number


class RequestBodyError(IngestionError):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(code, message)
        self.status = status


SLOW_REQUEST_S = 1.0   # GETs slower than this are logged (the handler itself logs nothing): finds what holds the database
log = logging.getLogger('wave.http')


def make_handler(service: IngestionService, mqtt_health=None, *, limits: HttpRequestLimits | None = None, osm_roads=None,
                 tile_proxy=None, vector_proxy=None, require_login: bool = True):
    """`require_login=False` solo per test e server di prova su dati finti: in produzione il sito chiede sempre la sessione (ADR-0132)."""
    from backend.driving.driving_api import DrivingRoutes
    driving_routes = DrivingRoutes(service)
    from backend.notify.notification_api import NotificationRoutes
    notification_routes = NotificationRoutes(service)
    from backend.assistant.insight_api import InsightRoutes
    insight_routes = InsightRoutes(service)
    from backend.costs.cost_api import CostRoutes
    cost_routes = CostRoutes(service)
    from backend.costs.maintenance_api import MaintenanceRoutes
    maintenance_routes = MaintenanceRoutes(service)
    from backend.system.system_api import SystemRoutes
    system_routes = SystemRoutes(service)
    from backend.notify.geofence_api import GeofenceRoutes
    geofence_routes = GeofenceRoutes(service)
    from backend.notify.engine_health_api import EngineHealthRoutes
    engine_health_routes = EngineHealthRoutes(service)
    from backend.trips.achievements_api import AchievementRoutes
    achievement_routes = AchievementRoutes(service)
    from backend.trips.calendar_api import CalendarRoutes
    calendar_routes = CalendarRoutes(service)
    from backend.live.app_api import AppRoutes
    app_routes = AppRoutes(service)
    limits = limits or HttpRequestLimits()
    limits.validate()

    class Handler(BaseHTTPRequestHandler):
        timeout = limits.header_timeout_s

        # ---- metriche (WI-148): una riga per richiesta, rotta a cardinalità limitata -----------------------------------
        def send_response(self, code, message=None):
            self.metric_status = code
            super().send_response(code, message)

        def handle_one_request(self):
            self.metric_status = None
            started = time.monotonic()
            super().handle_one_request()
            if self.metric_status is None or not self.command:
                return
            route = metrics.route_label(urlparse(self.path).path, self.metric_status, METRIC_PAGES, METRIC_STATIC)
            method = self.command if self.command in METRIC_METHODS else 'OTHER'
            metrics.HTTP_REQUESTS.inc(method=method, route=route, status=str(self.metric_status))
            if not route.endswith('/stream'):
                metrics.HTTP_DURATION.observe(time.monotonic() - started, method=method, route=route)

        def read_body(self, max_bytes: int, timeout_s: float | None = None) -> bytes:
            # Reject ambiguous framing before reading or allocating a body.
            if self.headers.get_all("Transfer-Encoding"):
                raise RequestBodyError(400, "unsupported_transfer_encoding", "Transfer-Encoding is not supported")
            lengths = self.headers.get_all("Content-Length", [])
            if not lengths:
                raise RequestBodyError(411, "length_required", "Content-Length is required")
            if len(lengths) != 1 or re.fullmatch(r"[0-9]+", lengths[0]) is None:
                raise RequestBodyError(400, "invalid_content_length", "Content-Length must be one unsigned decimal integer")
            significant = lengths[0].lstrip("0") or "0"
            if len(significant) > len(str(max_bytes)) or int(significant) > max_bytes:
                raise RequestBodyError(413, "payload_too_large", "request body exceeds the configured bound")
            length = int(significant)
            if length == 0:
                raise RequestBodyError(400, "empty_body", "request body cannot be empty")
            deadline = time.monotonic() + (timeout_s or limits.body_timeout_s)
            chunks = []
            remaining = length
            try:
                while remaining:
                    budget = deadline - time.monotonic()
                    if budget <= 0:
                        raise socket.timeout()
                    self.connection.settimeout(budget)
                    chunk = self.rfile.read1(min(remaining, 4096))
                    if not chunk:
                        raise RequestBodyError(400, "truncated_body", "body is shorter than Content-Length")
                    chunks.append(chunk)
                    remaining -= len(chunk)
                if time.monotonic() > deadline:
                    raise socket.timeout()
                return b"".join(chunks)
            except TimeoutError as exc:
                raise RequestBodyError(408, "body_timeout", "request body deadline exceeded") from exc
            except (ConnectionError, OSError) as exc:
                raise RequestBodyError(400, "truncated_body", "request body connection was interrupted") from exc
            finally:
                self.connection.settimeout(limits.header_timeout_s)

        def send_body_error(self, exc: IngestionError) -> None:
            self.close_connection = True
            status = exc.status if isinstance(exc, RequestBodyError) else (
                413 if exc.code == "payload_too_large" else
                409 if exc.code in ("identity_conflict", "unknown_trip") else 400)
            self.send_json(status, exc.as_dict())

        def send_json(self, status: int, value: object, headers: tuple = ()) -> None:
            body = json.dumps(value).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            for name, val in headers:
                self.send_header(name, val)
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection = True

        # ---- accesso (WI-146) ------------------------------------------------------------------------------------------
        def session_token(self) -> str | None:
            raw = self.headers.get("Cookie")
            if not raw:
                return None
            jar = SimpleCookie()
            try:
                jar.load(raw)
            except CookieError:
                return None
            morsel = jar.get(AUTH_COOKIE)
            return morsel.value if morsel else None

        def client_ip(self) -> str:
            """Indirizzo del client: dietro Caddy l'ultimo di X-Forwarded-For (lo scrive il proxy), altrimenti quello del socket."""
            forwarded = self.headers.get("X-Forwarded-For", "")
            return (forwarded.split(",")[-1].strip() or self.client_address[0])[:64]

        def session_user(self) -> dict | None:
            return service.auth.session(self.session_token())

        def session_cookie(self, token: str, remember: bool) -> tuple:
            secure = "; Secure" if self.headers.get("X-Forwarded-Proto", "").lower() == "https" else ""
            age = f"; Max-Age={REMEMBER_TTL_MS // 1000}" if remember else ""
            return ("Set-Cookie", f"{AUTH_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax{age}{secure}")

        def renewed_cookie(self, user: dict) -> tuple:
            """Con «ricordami» il cookie si rinnova insieme alla scadenza della sessione (che scorre)."""
            return (self.session_cookie(self.session_token(), True),) if user.get("renewed") and user.get("remember") else ()

        def gate(self, verb: str) -> bool:
            """True se la richiesta può proseguire; altrimenti ha già risposto 401 (pagina visuale per le pagine, JSON per il resto)."""
            path = urlparse(self.path).path
            self.auth_extra = ()
            if not require_login:
                return True
            if verb == "GET" and path.startswith(SHARE_PREFIX):   # lo controlla il token, in share_request
                return True
            if path.startswith(PUBLIC_PREFIXES) or (verb == "GET" and path in PUBLIC_GET) or (verb == "POST" and path in PUBLIC_POST):
                return True
            user = self.session_user()
            if user is not None:
                self.auth_extra = self.renewed_cookie(user)
                return True
            if verb != "GET":
                self.close_connection = True   # il corpo non è stato letto
            page = path in STATIC_FILES and STATIC_FILES[path][1].startswith("text/html")
            if verb == "GET" and (page or self.headers.get("Sec-Fetch-Mode") == "navigate"):
                self.send_unauthorized_page()
            else:
                self.send_json(401, {"error": "unauthorized", "message": "Accesso richiesto"})
            return False

        def same_origin(self) -> bool:
            origin = self.headers.get("Origin")
            return origin is None or urlparse(origin).netloc == self.headers.get("Host", "")

        def send_unauthorized_page(self) -> None:
            body = (STATIC_DIR / UNAUTHORIZED_PAGE).read_bytes()
            self.send_response(401)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Frame-Options", "DENY")
            self.end_headers()
            self.wfile.write(body)

        def auth_request(self, verb: str, path: str) -> None:
            auth = service.auth
            try:
                if verb != "GET" and not self.same_origin():
                    self.send_json(403, {"error": "cross_origin"})
                    return
                if verb == "POST" and path == "/api/auth/logout":
                    auth.logout(self.session_token())
                    self.send_json(200, {"status": "logged_out"},
                                   (("Set-Cookie", f"{AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"),))
                    return
                data = None
                if verb in ("POST", "PATCH"):
                    data = json.loads(self.read_body(4096), parse_constant=reject_json_constant, parse_float=finite_json_float)
                    if not isinstance(data, dict):
                        raise AuthError("invalid_request", "Il corpo deve essere un oggetto JSON")
                if verb == "POST" and path == "/api/auth/login":
                    remember = data.get("remember") is True
                    try:
                        user, token = auth.login(data.get("username"), data.get("password"), remember,
                                                 self.headers.get("User-Agent", ""), self.client_ip())
                    except AuthError as exc:
                        metrics.LOGINS.inc(outcome=metrics.outcome_label(exc.code))
                        raise
                    metrics.LOGINS.inc(outcome="ok")
                    self.send_json(200, {"user": public_user({**user, "remember": remember})}, (self.session_cookie(token, remember),))
                    return
                user = self.session_user()
                if user is None:
                    self.send_json(401, {"error": "unauthorized", "message": "Accesso richiesto"})
                    return
                token, renew = self.session_token(), self.renewed_cookie(user)
                if verb == "GET" and path == "/api/auth/me":
                    self.send_json(200, {"user": public_user(user)}, renew)
                elif verb == "GET" and path == "/api/auth/sessions":
                    self.send_json(200, {"items": auth.sessions(user["id"], token)}, renew)
                elif verb == "PATCH" and path == "/api/auth/profile":
                    updated = auth.update_profile(user["id"], data)
                    self.send_json(200, {"user": public_user({**updated, "remember": user["remember"]})})
                elif verb == "POST" and path == "/api/auth/password":
                    closed = auth.change_password(user["id"], data.get("current_password"), data.get("new_password"), token)
                    self.send_json(200, {"status": "changed", "closed_sessions": closed})
                elif verb == "POST" and path == "/api/auth/sessions/revoke-others":
                    self.send_json(200, {"status": "revoked", "closed_sessions": auth.revoke_others(user["id"], token)})
                else:
                    self.send_json(404, {"error": "not_found"})
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except AuthError as exc:
                self.send_json(exc.status, {"error": exc.code, "message": str(exc)})
            except (ValueError, RecursionError) as exc:
                self.send_json(400, {"error": "invalid_request", "message": str(exc)})

        # ---- link condivisi (WI-149) -------------------------------------------------------------------------------------
        def share_request(self, path: str) -> None:
            """GET /s/<token>[/data|/charts|/live|/track|/tiles/z/x/y.png]: la risorsa la decide la riga del link, non la richiesta."""
            match = SHARE_RE.fullmatch(path)
            part = match[2] if match else None
            no_store = (*SHARE_HEADERS, ("Cache-Control", "no-store"))
            try:
                if match is None:
                    raise ShareError("unknown")
                shares, token = service.shares, match[1]
                if part is None:
                    shares.resolve(token)
                    self.send_share_page(200)
                elif part.startswith("tiles/"):
                    if tile_proxy is None:
                        raise ShareError("tiles_disabled", 404)
                    body = shares.tile(token, tile_proxy, *(int(g) for g in match.groups()[2:]))
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", "private, max-age=86400")
                    for name, val in SHARE_HEADERS:
                        self.send_header(name, val)
                    self.end_headers()
                    self.wfile.write(body)
                else:
                    self.send_json(200, getattr(shares, part)(token), no_store)
            except ShareError as exc:
                if part is None:
                    self.send_share_page(exc.status)
                else:
                    self.send_json(exc.status, {"error": exc.code}, no_store)
            except TileUnavailable:
                self.send_json(502, {"error": "tile_unavailable"}, no_store)
            except ValueError:
                self.send_json(503, {"error": "unavailable"}, no_store)

        def send_share_page(self, status: int) -> None:
            body = (STATIC_DIR / SHARE_PAGE).read_bytes()
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            for name, val in SHARE_PAGE_HEADERS:
                self.send_header(name, val)
            self.end_headers()
            self.wfile.write(body)

        def share_write(self, verb: str, path: str) -> None:
            """POST /api/shares (crea) e DELETE /api/shares/{id} (disattiva): solo con la sessione, dalla stessa origine."""
            try:
                if not self.same_origin():
                    self.close_connection = True
                    self.send_json(403, {"error": "cross_origin"})
                elif verb == "POST" and path == "/api/shares":
                    data = json.loads(self.read_body(1024), parse_constant=reject_json_constant, parse_float=finite_json_float)
                    user = self.session_user()
                    created = service.shares.create(data, user["id"] if user else None)
                    base = service.telegram_config.public_url
                    self.send_json(201, {**created, "url": base + created["path"] if base else None}, (("Cache-Control", "no-store"),))
                elif verb == "DELETE" and re.fullmatch(r"/api/shares/[0-9]{1,18}", path):
                    done = service.shares.revoke(int(path.rsplit("/", 1)[1]))
                    self.send_json(*((200, {"status": "revoked"}) if done else (404, {"error": "share_not_found"})))
                else:
                    self.close_connection = True
                    self.send_json(404, {"error": "not_found"})
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except ShareError as exc:
                self.send_json(exc.status, {"error": exc.code, "message": str(exc)})
            except (ValueError, TypeError, RecursionError) as exc:
                self.send_json(400, {"error": "invalid_request", "message": str(exc)})

        def health_payload(self) -> dict:
            mqtt = mqtt_health() if mqtt_health is not None else {"enabled": False, "healthy": None}
            return {"status": "degraded" if mqtt["enabled"] and not mqtt["healthy"] else "ok",
                    "http": {"healthy": True}, "mqtt": mqtt}

        def client_gone(self) -> bool:
            """True se il client ha chiuso la connessione (EOF in lettura)."""
            import select
            try:
                if not select.select([self.connection], [], [], 0)[0]:
                    return False
                return self.connection.recv(1, socket.MSG_PEEK) == b""
            except OSError:
                return True

        def stream_live(self, device_id: str) -> None:
            """SSE: `snapshot` a ogni nuovo messaggio (coalescing) e come heartbeat, `health` ogni 10 s."""
            from backend.live.live_stream import HEALTH_INTERVAL_S, HEARTBEAT_S, MIN_SNAPSHOT_INTERVAL_S
            bus = getattr(service, "live_bus", None)
            now_ms = lambda: time.time_ns() // 1_000_000
            if bus is None or service.storage.get_live_snapshot(device_id, now_ms()) is None:
                self.send_json(404, {"error": "not_found"})
                return
            if not bus.acquire_stream():
                self.send_json(503, {"error": "too_many_streams"})
                return
            self.close_connection = True
            try:
                self.connection.settimeout(5)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "close")
                self.send_header("X-Accel-Buffering", "no")
                self.end_headers()
                self.wfile.write(b"retry: 1000\n\n")  # stream caduto: il browser riprova dopo 1 s (non i ~3 s predefiniti)
                self.wfile.flush()

                def emit(event: str, value: object) -> None:
                    self.wfile.write(f"event: {event}\ndata: {json.dumps(value)}\n\n".encode("utf-8"))
                    self.wfile.flush()

                seen = bus.version(device_id)
                last_snapshot = last_health = 0.0
                while not bus.closed:
                    if self.client_gone():
                        break
                    now = time.monotonic()
                    if now - last_health >= HEALTH_INTERVAL_S:
                        emit("health", self.health_payload())
                        last_health = now
                    changed = bus.version(device_id) != seen
                    if (changed and now - last_snapshot >= MIN_SNAPSHOT_INTERVAL_S) or now - last_snapshot >= HEARTBEAT_S:
                        seen = bus.version(device_id)
                        published = bus.published_at(device_id) if changed else None
                        built = time.monotonic()
                        snapshot = service.storage.get_live_snapshot(device_id, now_ms())
                        metrics.LIVE_SNAPSHOT.observe(time.monotonic() - built)
                        if snapshot is not None:
                            if published is not None:
                                metrics.LIVE_EMIT_DELAY.observe(max(0.0, time.monotonic() - published))
                            emit("snapshot", snapshot)
                        last_snapshot = time.monotonic()
                        continue
                    wait = MIN_SNAPSHOT_INTERVAL_S - (now - last_snapshot) if changed else HEARTBEAT_S - (now - last_snapshot)
                    seen_before = seen
                    if not changed:
                        bus.wait(device_id, seen_before, max(0.05, min(wait, HEALTH_INTERVAL_S - (now - last_health))))
                    else:
                        time.sleep(max(0.01, wait))
            except OSError:
                pass  # client chiuso o scrittura scaduta
            finally:
                bus.release_stream()

        def do_GET(self) -> None:
            started = time.monotonic()
            try:
                if self.gate("GET"):
                    self.handle_get()
            finally:
                elapsed = time.monotonic() - started
                if elapsed >= SLOW_REQUEST_S and not self.path.split('?')[0].endswith('/live/stream'):
                    log.warning('slow GET %.2f s %s (threads alive: %d)', elapsed, TOKEN_IN_PATH.sub('/s/…', self.path)[:200], threading.active_count())

        def handle_get(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path.startswith(SHARE_PREFIX):
                self.share_request(parsed.path)
                return
            try:
                if parsed.path == "/api/shares":
                    self.send_json(200, service.shares.list())
                    return
                query = parse_qs(parsed.query)
                limit = self.query_int(query, "limit", 100)
                offset = self.query_int(query, "offset", 0)
                if parsed.path.startswith("/api/auth/"):
                    self.auth_request("GET", parsed.path)
                    return
                if notification_routes.matches(parsed.path):
                    status, result = notification_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if insight_routes.matches(parsed.path):
                    status, result = insight_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if cost_routes.matches(parsed.path):
                    status, result = cost_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if geofence_routes.matches(parsed.path):
                    status, result = geofence_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if engine_health_routes.matches(parsed.path):
                    status, result = engine_health_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if achievement_routes.matches(parsed.path):
                    status, result = achievement_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if calendar_routes.matches(parsed.path):
                    status, result = calendar_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if app_routes.matches(parsed.path):
                    status, result = app_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if system_routes.matches(parsed.path):
                    status, result = system_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                if maintenance_routes.matches(parsed.path):
                    attachment = maintenance_routes.attachment_id(parsed.path)
                    if attachment is not None:
                        self.send_attachment(attachment)
                    else:
                        status, result = maintenance_routes.get(parsed.path, query)
                        self.send_json(status, result)
                    return
                if parsed.path.startswith('/driving/'):
                    status, result = driving_routes.get(parsed.path, query)
                    self.send_json(status, result)
                    return
                extra = getattr(self, "auth_extra", ())
                if parsed.path in LOGIN_PAGES:
                    extra = (*extra, ("X-Frame-Options", "DENY"))
                if parsed.path in STATIC_FILES:
                    filename, content_type = STATIC_FILES[parsed.path]
                    path = STATIC_DIR / filename
                    if not path.is_file():  # optional local asset, see ADR-0095
                        self.send_error(404)
                        return
                    info = path.stat()
                    etag = '"%x-%x"' % (info.st_mtime_ns, info.st_size)
                    cache = "private, no-cache" if require_login and not (parsed.path in PUBLIC_GET or parsed.path.startswith(PUBLIC_PREFIXES)) else "no-cache"
                    if etag in [t.strip() for t in self.headers.get("If-None-Match", "").split(",")]:
                        self.send_response(304)
                        self.send_header("ETag", etag)
                        self.send_header("Cache-Control", cache)
                        for name, val in extra:
                            self.send_header(name, val)
                        self.end_headers()
                        return
                    body = path.read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", content_type)
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", cache)
                    for name, val in extra:
                        self.send_header(name, val)
                    self.end_headers()
                    self.wfile.write(body)
                elif parsed.path.startswith("/map/tiles/"):  # WI-134: OSM raster tiles through the backend cache
                    match = re.fullmatch(r"/map/tiles/([0-9]{1,2})/([0-9]{1,8})/([0-9]{1,8})\.png", parsed.path)
                    if match is None:
                        self.send_json(404, {"error": "not_found"})
                    elif tile_proxy is None:
                        self.send_json(404, {"error": "tiles_disabled"})
                    else:
                        try:
                            state, body = tile_proxy.get(*(int(g) for g in match.groups()))
                        except TileUnavailable:
                            self.send_json(502, {"error": "tile_unavailable"})
                            return
                        self.send_response(200)
                        self.send_header("Content-Type", "image/png")
                        self.send_header("Content-Length", str(len(body)))
                        self.send_header("Cache-Control", "public, max-age=86400")
                        self.send_header("X-Tile-Cache", state)
                        self.end_headers()
                        self.wfile.write(body)
                elif parsed.path.startswith("/map/ofm/"):  # ADR-0122: OpenFreeMap style, tiles, fonts and sprites through the backend cache
                    if vector_proxy is None:
                        self.send_json(404, {"error": "tiles_disabled"})
                        return
                    origin = local_origin(self.headers.get("X-Forwarded-Proto"), self.headers.get("Host"))
                    if origin is None:
                        self.send_json(400, {"error": "invalid_host"})
                        return
                    try:
                        state, content_type, encoding, body = vector_proxy.get(parsed.path[len("/map/ofm/"):], origin)
                    except ValueError:
                        self.send_json(404, {"error": "not_found"})
                        return
                    except TileUnavailable:
                        self.send_json(502, {"error": "map_unavailable"})
                        return
                    self.send_response(200)
                    self.send_header("Content-Type", content_type)
                    if encoding:
                        self.send_header("Content-Encoding", encoding)
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", "public, max-age=86400" if parsed.path.endswith((".pbf", ".png", ".json")) else "no-cache")  # style and TileJSON: always revalidated
                    self.send_header("X-Tile-Cache", state)
                    self.end_headers()
                    self.wfile.write(body)
                elif parsed.path == "/osm/roads":  # WI-130: road cells of the local OSM extract
                    keys = [k for v in query.get("cells", []) for k in v.split(",") if k]
                    result = osm_roads.cells(keys) if osm_roads is not None else None
                    if result is None:
                        self.send_json(404, {"error": "osm_unavailable"})
                    else:
                        self.send_json(200, result)
                elif parsed.path == "/health":
                    mqtt =mqtt_health() if mqtt_health is not None else {"enabled": False, "healthy": None}
                    self.send_json(200, {
                        "status": "degraded" if mqtt["enabled"] and not mqtt["healthy"] else "ok",
                        "http": {"healthy": True}, "mqtt": mqtt, "version": backend_version.VERSION, "build": backend_version.BUILD or None,
                    })
                elif parsed.path == "/dbc-catalog":
                    from backend.core.label_config import frontend_labels, load_labels
                    labels = load_labels()
                    self.send_json(200, {"items": service.dbc_catalog(labels), **frontend_labels(labels)})
                elif parsed.path == "/devices":
                    self.send_json(200, {"items": service.storage.list_devices(limit, offset)})
                elif parsed.path.startswith("/devices/"):
                    parts = parsed.path.strip("/").split("/")
                    if len(parts) == 4 and parts[2] == "live" and parts[3] == "stream":
                        self.stream_live(unquote(parts[1]))
                        return
                    if len(parts) != 3:
                        self.send_json(404, {"error": "not_found"})
                        return
                    device_id = unquote(parts[1])
                    if parts[2] == "live":
                        snapshot = service.storage.get_live_snapshot(
                            device_id, time.time_ns() // 1_000_000)
                        if snapshot is None:
                            self.send_json(404, {"error": "not_found"})
                        else:
                            self.send_json(200, snapshot)
                        return
                    elif parts[2] == "radio":
                        boot=self.query_text(query,"boot_id"); trip=self.query_int(query,"trip_number",None)
                        if boot is None or trip is None or offset:
                            raise ValueError("radio requires trip identity and cursor pagination")
                        self.send_json(200,service.query_radio(device_id,boot,trip,
                            from_uptime_ms=self.query_int(query,"from_uptime_ms",None),
                            to_uptime_ms=self.query_int(query,"to_uptime_ms",None),limit=limit,
                            cursor=self.query_text(query,"cursor")))
                        return
                    elif parts[2] == "sessions":
                        items = service.storage.list_sessions(device_id, limit, offset)
                    elif parts[2] == "trips":
                        items = service.storage.list_sessions(device_id, limit, offset)
                    elif parts[2] == "messages":
                        boot_id = self.query_text(query, "boot_id")
                        trip_number = self.query_int(query, "trip_number", None)
                        if boot_id is None or trip_number is None:
                            raise ValueError("boot_id and trip_number are required")
                        sequence_number = self.query_int(query, "sequence_number", None)
                        if sequence_number is None:
                            items = service.storage.list_trip_messages(
                                device_id, boot_id, trip_number, limit, offset)
                            self.send_json(200, {"items": items})
                            return
                        else:
                            item = service.storage.get_trip_message(
                                device_id, boot_id, trip_number, sequence_number)
                            if item is None:
                                self.send_json(404, {"error": "not_found"})
                            else:
                                self.send_json(200, {"item": item})
                            return
                    elif parts[2] == "track":
                        boot_id = self.query_text(query, "boot_id")
                        trip_number = self.query_int(query, "trip_number", None)
                        if boot_id is None or trip_number is None:
                            raise ValueError("boot_id and trip_number are required")
                        items = service.storage.list_trip_track(
                            device_id, boot_id, trip_number, limit, offset)
                    elif parts[2] == "measurements":
                        items = service.storage.list_measurements(
                            device_id,
                            boot_id=self.query_text(query, "boot_id"),
                            trip_number=self.query_int(query, "trip_number", None),
                            signal_id=self.query_int(query, "signal_id", None),
                            from_ms=self.query_int(query, "from_ms", None),
                            to_ms=self.query_int(query, "to_ms", None),
                            limit=limit, offset=offset)
                    elif parts[2] == "dbc-measurements":
                        items = service.storage.list_dbc_measurements(
                            device_id,
                            boot_id=self.query_text(query, "boot_id"),
                            trip_number=self.query_int(query, "trip_number", None),
                            signal_name=self.query_text(query, "signal_name"),
                            from_ms=self.query_int(query, "from_ms", None),
                            to_ms=self.query_int(query, "to_ms", None),
                            limit=limit, offset=offset)
                    else:
                        self.send_json(404, {"error": "not_found"})
                        return
                    self.send_json(200, {"items": items})
                else:
                    self.send_json(404, {"error": "not_found"})
            except ValueError as exc:
                self.send_json(400, {"error": "invalid_query", "message": str(exc)})

        @staticmethod
        def query_text(query: dict[str, list[str]], name: str) -> str | None:
            values = query.get(name)
            return values[0] if values else None

        @classmethod
        def query_int(cls, query: dict[str, list[str]], name: str,
                      default: int | None) -> int | None:
            value = cls.query_text(query, name)
            if value is None:
                return default
            try:
                return int(value)
            except ValueError as exc:
                raise ValueError(f"{name} must be an integer") from exc

        def do_POST(self) -> None:
            if not self.gate('POST'):
                return
            if self.path.split('?')[0].startswith('/api/auth/'):
                self.auth_request('POST', self.path.split('?')[0])
                return
            if self.path.split('?')[0] == '/api/shares':
                self.share_write('POST', '/api/shares')
                return
            if self.path == '/ingest/driving':
                try:
                    result = service.ingest_driving_details(self.read_body(1100)).result
                    self.send_json(202, result)
                except IngestionError as exc:
                    self.send_body_error(exc)
                return
            if self.path == '/ingest/driving/maneuvers':
                try:
                    result = service.ingest_maneuver_details(self.read_body(1100)).result
                    self.send_json(202, result)
                except IngestionError as exc:
                    self.send_body_error(exc)
                return
            if notification_routes.matches(self.path.split('?')[0]):
                self.notification_write('post')
                return
            if insight_routes.matches(self.path.split('?')[0]):
                self.insight_write()
                return
            if cost_routes.matches(self.path.split('?')[0]):
                self.cost_write('post')
                return
            if maintenance_routes.matches(self.path.split('?')[0]):
                self.maintenance_write('post')
                return
            if geofence_routes.matches(self.path.split('?')[0]):
                self.geofence_write('post')
                return
            if achievement_routes.matches(self.path.split('?')[0]):
                self.achievement_write('post')
                return
            if self.path.startswith('/driving/'):
                try:
                    data = json.loads(self.read_body(32768), parse_constant=reject_json_constant,
                                      parse_float=finite_json_float)
                    status, result = driving_routes.post(self.path, data)
                    self.send_json(status, result)
                except IngestionError as exc:
                    self.send_body_error(exc)
                except (ValueError, KeyError, TypeError, OverflowError) as exc:
                    self.send_json(400, {'error':'invalid_driving_request','message':str(exc)})
                return
            if self.path not in ("/ingest", "/ingest/radio"):
                self.send_json(404, {"error": "not_found"})
                return
            try:
                radio = self.path == "/ingest/radio"
                payload = self.read_body(MAX_RADIO_HEX_BYTES if radio else MAX_INGEST_HEX_BYTES)
                result = service.ingest_radio_hex(payload) if radio else service.ingest_hex(payload)
                self.send_json(202, result)
            except IngestionError as exc:
                self.send_body_error(exc)

        def send_attachment(self, attachment_id: int) -> None:
            from backend.costs.maintenance import AttachmentsDisabled
            try:
                found = service.maintenance.attachment(attachment_id)
            except AttachmentsDisabled:
                self.send_json(503, {"error": "attachments_disabled"})
                return
            if found is None:
                self.send_json(404, {"error": "attachment_not_found"})
                return
            meta, body = found
            name = re.sub(r'[^A-Za-z0-9._-]', '_', meta["filename"])[:100] or "allegato"
            self.send_response(200)
            self.send_header("Content-Type", meta["mime"])
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Disposition", f'inline; filename="{name}"')
            self.send_header("X-Content-Type-Options", "nosniff")
            if meta["mime"] != "application/pdf":   # the browser's PDF viewer does not run under a sandbox policy
                self.send_header("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'")
            self.send_header("Cache-Control", "private, max-age=3600")
            self.end_headers()
            self.wfile.write(body)

        def maintenance_write(self, verb: str) -> None:
            from backend.costs.maintenance import AttachmentsDisabled, MAX_ATTACHMENT_BYTES
            parts = urlparse(self.path)
            query = parse_qs(parts.query)
            try:
                upload = maintenance_routes.upload_target(parts.path) if verb == 'post' else None
                if upload is not None:
                    data = self.read_body(MAX_ATTACHMENT_BYTES, timeout_s=120)
                    name = unquote((query.get('name') or ['allegato'])[0])
                    result = service.maintenance.add_attachment(upload, name, data)
                    self.send_json(*((201, {'item': result}) if result else (404, {'error': 'log_not_found'})))
                    return
                data = json.loads(self.read_body(4096), parse_constant=reject_json_constant, parse_float=finite_json_float)
                status, result = (maintenance_routes.post(parts.path, data, query) if verb == 'post'
                                  else maintenance_routes.patch(parts.path, data))
                self.send_json(status, result)
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except AttachmentsDisabled:
                self.send_json(503, {'error': 'attachments_disabled'})
            except (ValueError, TypeError, KeyError, RecursionError) as exc:
                self.send_json(400, {'error': 'invalid_maintenance_request', 'message': str(exc)})

        def insight_write(self) -> None:
            try:
                data = json.loads(self.read_body(1024), parse_constant=reject_json_constant, parse_float=finite_json_float)
                status, result = insight_routes.post(self.path.split('?')[0], data)
                self.send_json(status, result)
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except (ValueError, TypeError, KeyError, RecursionError) as exc:
                self.send_json(400, {'error': 'invalid_insight_request', 'message': str(exc)})

        def cost_write(self, verb: str) -> None:
            parts = urlparse(self.path)
            try:
                data = json.loads(self.read_body(4096), parse_constant=reject_json_constant, parse_float=finite_json_float)
                if verb == 'post':
                    status, result = cost_routes.post(parts.path, data, parse_qs(parts.query))
                else:
                    status, result = cost_routes.patch(parts.path, data)
                self.send_json(status, result)
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except (ValueError, TypeError, KeyError, RecursionError) as exc:
                self.send_json(400, {'error': 'invalid_cost_request', 'message': str(exc)})

        def geofence_write(self, verb: str) -> None:
            path = self.path.split('?')[0]
            try:
                if verb == 'delete':
                    status, result = geofence_routes.delete(path)
                else:
                    data = json.loads(self.read_body(1024), parse_constant=reject_json_constant, parse_float=finite_json_float)
                    status, result = getattr(geofence_routes, verb)(path, data)
                self.send_json(status, result)
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except (ValueError, TypeError, KeyError, RecursionError) as exc:
                self.send_json(400, {'error': 'invalid_geofence', 'message': str(exc)})

        def achievement_write(self, verb: str) -> None:
            path = self.path.split('?')[0]
            try:
                if verb == 'delete':
                    status, result = achievement_routes.delete(path)
                else:
                    data = json.loads(self.read_body(4096), parse_constant=reject_json_constant, parse_float=finite_json_float)
                    status, result = getattr(achievement_routes, verb)(path, data)
                self.send_json(status, result)
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except (ValueError, TypeError, KeyError, RecursionError) as exc:
                self.send_json(400, {'error': 'invalid_achievement', 'message': str(exc)})

        def notification_write(self, verb: str) -> None:
            path = self.path.split('?')[0]
            try:
                if verb == 'delete':
                    status, result = notification_routes.delete(path)
                else:
                    data = json.loads(self.read_body(4096), parse_constant=reject_json_constant,
                                      parse_float=finite_json_float)
                    status, result = getattr(notification_routes, verb)(path, data)
                self.send_json(status, result)
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except (ValueError, TypeError, KeyError, RecursionError) as exc:
                self.send_json(400, {'error': 'invalid_notification_request', 'message': str(exc)})

        def do_PATCH(self) -> None:
            if not self.gate('PATCH'):
                return
            parts = urlparse(self.path)
            if parts.path.startswith('/api/auth/'):
                self.auth_request('PATCH', parts.path)
                return
            if notification_routes.matches(parts.path):
                self.notification_write('patch')
                return
            if cost_routes.matches(parts.path):
                self.cost_write('patch')
                return
            if maintenance_routes.matches(parts.path):
                self.maintenance_write('patch')
                return
            if geofence_routes.matches(parts.path):
                self.geofence_write('patch')
                return
            if achievement_routes.matches(parts.path):
                self.achievement_write('patch')
                return
            route = parts.path.strip("/").split("/")
            if len(route) != 4 or route[0] != "devices" or route[2] != "trips":
                self.send_json(404, {"error": "not_found"})
                return
            try:
                trip_number = int(route[3])
                boot_id = parse_qs(parts.query).get("boot_id", [None])[0]
                if boot_id is None:
                    raise ValueError("boot_id is required")
                payload = json.loads(
                    self.read_body(limits.rename_max_bytes),
                    parse_constant=reject_json_constant, parse_float=finite_json_float)
                if not isinstance(payload, dict) or "name" not in payload:
                    raise ValueError("JSON body must contain a name")
                name = service.storage.rename_trip(
                    unquote(route[1]), boot_id, trip_number, payload["name"])
                if name is None:
                    self.send_json(404, {"error": "trip_not_found"})
                    return
                self.send_json(200, {"status": "renamed", "name": name})
            except RequestBodyError as exc:
                self.send_body_error(exc)
            except (ValueError, RecursionError) as exc:
                self.send_json(400, {"error": "invalid_request", "message": str(exc)})

        def do_DELETE(self) -> None:
            if not self.gate('DELETE'):
                return
            parsed = urlparse(self.path)
            if notification_routes.matches(parsed.path):
                self.notification_write('delete')
                return
            if parsed.path.startswith('/api/shares/'):
                self.share_write('DELETE', parsed.path)
                return
            if geofence_routes.matches(parsed.path):
                self.geofence_write('delete')
                return
            if achievement_routes.matches(parsed.path):
                self.achievement_write('delete')
                return
            route = parsed.path.strip("/").split("/")
            if len(route) != 4 or route[0] != "devices" or route[2] != "trips":
                self.send_json(404, {"error": "not_found"})
                return
            try:
                trip_number = int(route[3])
                boot_id = parse_qs(parsed.query).get("boot_id", [None])[0]
                if boot_id is None:
                    raise ValueError("boot_id is required")
                self.send_json(410, {'error':'physical_trip_deletion_retired',
                    'message':'Use /trips for logical archive/remove with preview. Original acquired data was not deleted.'})
            except ValueError as exc:
                self.send_json(400, {"error": "invalid_request", "message": str(exc)})

        def log_message(self, format: str, *args: object) -> None:
            pass

    return Handler


def serve(service: IngestionService, host: str = "127.0.0.1", port: int = 8080,
          mqtt_health=None, osm_roads=None, tile_proxy=None, vector_proxy=None) -> None:
    server = ThreadingHTTPServer((host, port), make_handler(service, mqtt_health, osm_roads=osm_roads, tile_proxy=tile_proxy, vector_proxy=vector_proxy))
    try:
        server.serve_forever()
    finally:
        bus = getattr(service, "live_bus", None)
        if bus is not None:
            bus.close()  # sblocca gli stream SSE aperti
