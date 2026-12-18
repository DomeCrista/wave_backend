FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend backend
ARG GIT_SHA=
ENV WAVE_BUILD=$GIT_SHA
COPY dbc dbc
COPY config config


RUN mkdir /data
EXPOSE 8080 9464
# /metrics (WI-148) sulla 9464 per Prometheus nella rete interna del compose: non pubblicarla né metterla dietro Caddy.
CMD ["python", "-m", "backend.main", "--database", "/data/telemetry.sqlite3", "--host", "0.0.0.0", "--port", "8080", "--mqtt", \
     "--metrics-host", "0.0.0.0", "--metrics-port", "9464"]
