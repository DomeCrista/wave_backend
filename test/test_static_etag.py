import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.web.api import make_handler
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage


class StaticEtagTest(unittest.TestCase):
    def test_static_page_has_etag_and_answers_304_when_unchanged(self):
        with tempfile.TemporaryDirectory() as folder:
            storage = TelemetryStorage(Path(folder) / "t.sqlite3")
            server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(IngestionService(storage), require_login=False))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                url = f"http://127.0.0.1:{server.server_port}/trips"
                with urlopen(url) as first:
                    etag, body = first.headers["ETag"], first.read()
                self.assertTrue(etag and body)
                self.assertEqual("no-cache", first.headers["Cache-Control"])
                with self.assertRaises(HTTPError) as caught:
                    urlopen(Request(url, headers={"If-None-Match": etag}))
                self.assertEqual(304, caught.exception.code)
                with urlopen(Request(url, headers={"If-None-Match": '"altro"'})) as other:
                    self.assertEqual(200, other.status)
            finally:
                server.shutdown()
                server.server_close()
                storage.close()


if __name__ == "__main__":
    unittest.main()
