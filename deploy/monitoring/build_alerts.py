"""Genera il provisioning degli avvisi di Grafana (WI-148): contact point Telegram, politica e regole.

Gli avvisi girano dentro Grafana (non nel backend): arrivano anche se il backend è fermo, finché Grafana e Prometheus sono su.
Token e chat ID di Telegram vengono da `runtime/grafana.env` (TG_BOT_TOKEN, TG_CHAT_ID) con `$__env{...}`: mai nel repo.
Uso: python deploy/monitoring/build_alerts.py  (poi copiare grafana/ in <stack-dir>\\monitoring e `docker compose restart grafana`).
"""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent / 'grafana' / 'provisioning' / 'alerting'
EXPR = {'type': '__expr__', 'uid': '__expr__'}

# (uid, titolo, condizione PromQL vera = in allarme, attesa, gravità, testo)
RULES = [
    ('wave-backend-down', 'Backend giù', 'up{job="wave-backend"} == 0', '2m', 'critical',
     'Il backend non risponde alle metriche da 2 minuti: il sito e la ricezione dei dati potrebbero essere fermi.'),
    ('wave-mqtt-down', 'MQTT scollegato', 'wave_mqtt_enabled == 1 and (wave_mqtt_connected == 0 or wave_mqtt_subscribed == 0)', '5m', 'critical',
     "Il backend non è collegato al broker MQTT: l'auto non sta inviando dati."),
    ('wave-mqtt-queue', 'Coda MQTT piena', 'wave_mqtt_queue_depth / wave_mqtt_queue_capacity > 0.8', '2m', 'warning',
     "La coda di elaborazione MQTT è oltre l'80%: il backend non tiene il passo."),
    ('wave-mqtt-dropped', 'Messaggi scartati', 'increase(wave_mqtt_dropped_total[10m]) > 0 or increase(wave_mqtt_storage_errors_total[10m]) > 0',
     '0s', 'warning', 'Messaggi MQTT scartati o non salvati negli ultimi 10 minuti.'),
    ('wave-http-5xx', 'Errori 5xx', 'sum(rate(wave_http_requests_total{status=~"5.."}[5m])) > 0.05', '5m', 'warning',
     'Il backend sta rispondendo con errori 5xx.'),
    ('wave-disk-low', 'Disco quasi pieno', 'wave_disk_free_bytes / wave_disk_total_bytes < 0.15', '10m', 'warning',
     'Meno del 15% di spazio libero sul volume dei dati.'),
    ('wave-analytics-down', 'Analisi viaggi ferma', 'wave_analytics_alive == 0 or wave_analytics_error == 1', '5m', 'warning',
     'Il thread di analisi dei viaggi è fermo o in errore.'),
    ('wave-telegram-failed', 'Telegram non consegna', 'wave_telegram_deliveries{status="failed"} > 0', '15m', 'warning',
     'Ci sono messaggi Telegram del backend non consegnati.'),
    ('wave-mimit-failed', 'Import prezzi fallito', 'wave_fuel_price_import_error == 1', '1h', 'warning',
     "L'ultimo import dei prezzi MIMIT è fallito."),
    ('wave-maintenance-overdue', 'Manutenzione scaduta', 'wave_maintenance_items{level="overdue"} > 0', '0s', 'warning',
     'Ci sono voci di manutenzione scadute.'),
    ('wave-target-down', 'Sorgente di metriche giù', 'up{job!="wave-backend"} == 0', '5m', 'warning',
     'Una sorgente del monitoraggio (Caddy, cAdvisor, node-exporter, Grafana) non risponde.'),
]


def rule(uid, title, condition, wait, severity, summary):
    return {
        'uid': uid, 'title': title, 'condition': 'C', 'for': wait, 'noDataState': 'OK', 'execErrState': 'Error',
        'isPaused': False, 'labels': {'severity': severity}, 'annotations': {'summary': summary},
        'data': [
            {'refId': 'A', 'relativeTimeRange': {'from': 600, 'to': 0}, 'datasourceUid': 'wave-prometheus',
             'model': {'refId': 'A', 'expr': f'count({condition})', 'instant': True, 'intervalMs': 1000, 'maxDataPoints': 43200}},
            {'refId': 'B', 'datasourceUid': '__expr__',
             'model': {'refId': 'B', 'type': 'reduce', 'expression': 'A', 'reducer': 'last', 'settings': {'mode': 'dropNN'}, 'datasource': EXPR}},
            {'refId': 'C', 'datasourceUid': '__expr__',
             'model': {'refId': 'C', 'type': 'threshold', 'expression': 'B', 'datasource': EXPR,
                       'conditions': [{'evaluator': {'type': 'gt', 'params': [0]}}]}},
        ]}


MESSAGE = ('{{ define "wave.message" }}{{ range .Alerts.Firing }}🔴 {{ .Labels.alertname }}\n{{ .Annotations.summary }}\n{{ end }}'
           '{{ range .Alerts.Resolved }}✅ Risolto: {{ .Labels.alertname }}\n{{ end }}{{ end }}')


def dump(name, value):
    # JSON è YAML valido: nessuna dipendenza da PyYAML
    (OUT / name).write_text(json.dumps(value, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print('wrote', name)


def install(destination, env_file):
    """Copia il contact point in `destination` sostituendo token e chat ID letti da `env_file`.

    Grafana 13 trasforma in numero il chat ID sostituito da `$__env{}` e rifiuta il contact point: il file con i valori veri
    resta quindi solo in <stack-dir>\monitoring (fuori dal repo), mai versionato.
    """
    values = dict(line.strip().split('=', 1) for line in Path(env_file).read_text(encoding='utf-8').splitlines() if '=' in line)
    text = (OUT / 'wave-contact-points.yml').read_text(encoding='utf-8')
    text = text.replace('$__env{TG_BOT_TOKEN}', values['TG_BOT_TOKEN']).replace('$__env{TG_CHAT_ID}', values['TG_CHAT_ID'])
    if values.get('TG_THREAD_GRAFANA'):   # topic «Alert Grafana» del supergruppo; senza, il messaggio va nella conversazione principale
        text = text.replace('$__env{TG_THREAD_GRAFANA}', values['TG_THREAD_GRAFANA'])
    else:
        text = '\n'.join(line for line in text.splitlines() if 'TG_THREAD_GRAFANA' not in line) + '\n'
    Path(destination).write_text(text, encoding='utf-8')
    print('installed contact point (valori non stampati)')


def main():
    import sys
    if len(sys.argv) == 4 and sys.argv[1] == '--install':
        return install(sys.argv[2], sys.argv[3])
    OUT.mkdir(parents=True, exist_ok=True)
    # YAML a mano (non JSON): `!!str` impedisce che il chat ID, dopo la sostituzione di $__env, diventi un numero
    (OUT / 'wave-contact-points.yml').write_text("""apiVersion: 1
contactPoints:
  - orgId: 1
    name: wave-telegram
    receivers:
      - uid: wave-telegram
        type: telegram
        disableResolveMessage: false
        settings:
          bottoken: $__env{TG_BOT_TOKEN}
          chatid: "$__env{TG_CHAT_ID}"
          messagethreadid: "$__env{TG_THREAD_GRAFANA}"
          message: '{{ template "wave.message" . }}'
""", encoding='utf-8')
    print('wrote wave-contact-points.yml')
    dump('wave-templates.yml', {'apiVersion': 1, 'templates': [{'orgId': 1, 'name': 'wave.message', 'template': MESSAGE}]})
    dump('wave-policies.yml', {'apiVersion': 1, 'policies': [{
        'orgId': 1, 'receiver': 'wave-telegram', 'group_by': ['alertname'], 'group_wait': '30s', 'group_interval': '5m',
        'repeat_interval': '4h'}]})
    dump('wave-rules.yml', {'apiVersion': 1, 'groups': [{
        'orgId': 1, 'name': 'wave', 'folder': 'WAVE', 'interval': '1m', 'rules': [rule(*r) for r in RULES]}]})


if __name__ == '__main__':
    main()
