"""Genera le dashboard Grafana di WAVE (WI-148) in grafana/dashboards/*.json.

Le dashboard sono provisionate in sola lettura: per cambiarle si modifica questo file e si rigenera
(`python deploy/monitoring/build_dashboards.py`), poi si copiano in <stack-dir>\\monitoring (DEPLOYMENT §9).
"""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent / 'grafana' / 'dashboards'
DS = {'type': 'prometheus', 'uid': 'wave-prometheus'}


class Board:
    def __init__(self, uid, title, tags, variables=()):
        self.uid, self.title, self.tags, self.variables = uid, title, tags, list(variables)
        self.panels, self.x, self.y, self.row_h, self.next_id = [], 0, 0, 0, 1

    def _place(self, w, h):
        if self.x + w > 24:
            self.x, self.y, self.row_h = 0, self.y + self.row_h, 0
        pos = {'x': self.x, 'y': self.y, 'w': w, 'h': h}
        self.x += w
        self.row_h = max(self.row_h, h)
        return pos

    def _add(self, panel, w, h):
        panel.update(id=self.next_id, gridPos=self._place(w, h), datasource=DS)
        self.next_id += 1
        self.panels.append(panel)
        return self

    def row(self, title):
        self.x, self.y, self.row_h = 0, self.y + self.row_h, 0
        self.panels.append({'id': self.next_id, 'type': 'row', 'title': title, 'collapsed': False,
                            'gridPos': {'x': 0, 'y': self.y, 'w': 24, 'h': 1}, 'panels': []})
        self.next_id += 1
        self.y += 1
        return self

    @staticmethod
    def targets(queries):
        return [{'refId': chr(65 + i), 'expr': expr, 'legendFormat': legend, 'datasource': DS}
                for i, (expr, legend) in enumerate(queries)]

    def stat(self, title, expr, unit='short', w=4, h=4, thresholds=None, mappings=None, decimals=None, legend=''):
        steps = thresholds or [{'color': 'green', 'value': None}]
        defaults = {'unit': unit, 'thresholds': {'mode': 'absolute', 'steps': steps}, 'mappings': mappings or []}
        if decimals is not None:
            defaults['decimals'] = decimals
        return self._add({'type': 'stat', 'title': title, 'targets': self.targets([(expr, legend)]),
                          'fieldConfig': {'defaults': defaults, 'overrides': []},
                          'options': {'reduceOptions': {'calcs': ['lastNotNull'], 'fields': '', 'values': False},
                                      'colorMode': 'value', 'graphMode': 'area', 'textMode': 'auto', 'justifyMode': 'auto'}}, w, h)

    def ts(self, title, queries, unit='short', w=12, h=8, stack=False, min_zero=True, description=''):
        custom = {'drawStyle': 'line', 'lineWidth': 1, 'fillOpacity': 15 if stack else 8, 'showPoints': 'never',
                  'spanNulls': False, 'stacking': {'mode': 'normal' if stack else 'none', 'group': 'A'}}
        defaults = {'unit': unit, 'custom': custom}
        if min_zero:
            defaults['min'] = 0
        return self._add({'type': 'timeseries', 'title': title, 'description': description, 'targets': self.targets(queries),
                          'fieldConfig': {'defaults': defaults, 'overrides': []},
                          'options': {'legend': {'displayMode': 'list', 'placement': 'bottom', 'showLegend': True},
                                      'tooltip': {'mode': 'multi', 'sort': 'desc'}}}, w, h)

    def bars(self, title, expr, legend, unit='short', w=12, h=8):
        return self._add({'type': 'bargauge', 'title': title, 'targets': [{**self.targets([(expr, legend)])[0], 'instant': True}],
                          'fieldConfig': {'defaults': {'unit': unit, 'min': 0, 'thresholds': {'mode': 'absolute', 'steps': [
                              {'color': 'blue', 'value': None}]}}, 'overrides': []},
                          'options': {'orientation': 'horizontal', 'displayMode': 'gradient', 'showUnfilled': True,
                                      'reduceOptions': {'calcs': ['lastNotNull'], 'fields': '', 'values': False}}}, w, h)

    def table(self, title, expr, w=24, h=10, hide=('Time', '__name__', 'job', 'instance')):
        return self._add({'type': 'table', 'title': title,
                          'targets': [{**self.targets([(expr, '')])[0], 'instant': True, 'format': 'table'}],
                          'transformations': [{'id': 'organize', 'options': {'excludeByName': {k: True for k in hide}}}],
                          'fieldConfig': {'defaults': {}, 'overrides': []}, 'options': {'showHeader': True}}, w, h)

    def json(self):
        return {'uid': self.uid, 'title': self.title, 'tags': self.tags, 'timezone': 'browser', 'editable': False,
                'schemaVersion': 39, 'version': 1, 'refresh': '30s', 'time': {'from': 'now-24h', 'to': 'now'},
                'templating': {'list': self.variables}, 'annotations': {'list': []}, 'panels': self.panels}


def query_var(name, label, query, multi=True, include_all=True):
    return {'name': name, 'label': label, 'type': 'query', 'datasource': DS, 'query': {'query': query, 'refId': name},
            'definition': query, 'refresh': 2, 'multi': multi, 'includeAll': include_all, 'sort': 1,
            'current': {'selected': True, 'text': ['All'], 'value': ['$__all']} if include_all else {}}


UP = [{'color': 'red', 'value': None}, {'color': 'green', 'value': 1}]
YES_NO = [{'type': 'value', 'options': {'0': {'text': 'No', 'color': 'red'}, '1': {'text': 'Sì', 'color': 'green'}}}]


def backend():
    b = Board('wave-backend', 'WAVE · Backend', ['wave', 'backend'])
    b.row('Stato')
    b.stat('Backend raggiungibile', 'up{job="wave-backend"}', thresholds=UP, mappings=YES_NO)
    b.stat('Versione', 'wave_build_info', legend='{{version}}', unit='none')
    b.panels[-1]['options']['textMode'] = 'name'
    b.stat('Attivo da', 'time() - wave_process_start_time_seconds', unit='s')
    b.stat('MQTT collegato', 'wave_mqtt_connected * wave_mqtt_subscribed', thresholds=UP, mappings=YES_NO)
    b.stat('Pacchetti/min', 'sum(rate(wave_ingest_messages_total[5m])) * 60', unit='short', decimals=1)
    b.stat('Errori 5xx/min', 'sum(rate(wave_http_requests_total{status=~"5.."}[5m])) * 60 or vector(0)', decimals=2,
           thresholds=[{'color': 'green', 'value': None}, {'color': 'red', 'value': 0.01}])
    b.row('HTTP')
    b.ts('Richieste al secondo per rotta (top 10)', [('topk(10, sum by (route) (rate(wave_http_requests_total[5m])))', '{{route}}')], 'reqps')
    b.ts('Richieste per codice', [('sum by (status) (rate(wave_http_requests_total[5m]))', '{{status}}')], 'reqps', stack=True)
    b.ts('Latenza p95 per rotta (top 10)', [(
        'topk(10, histogram_quantile(0.95, sum by (le, route) (rate(wave_http_request_duration_seconds_bucket[5m]))))', '{{route}}')], 's')
    b.ts('Latenza p50 / p95 / p99 (tutte le rotte)', [
        (f'histogram_quantile({q}, sum by (le) (rate(wave_http_request_duration_seconds_bucket[5m])))', f'p{int(q * 100)}')
        for q in (0.5, 0.95, 0.99)], 's')
    b.ts('Accessi per esito', [('sum by (outcome) (increase(wave_auth_logins_total[1h]))', '{{outcome}}')], 'short', w=8)
    b.ts('Sessioni attive', [('wave_auth_sessions_active', 'ricordami {{remember}}'), ('wave_auth_users_active_15m', 'utenti attivi 15 min')],
         'short', w=8)
    b.ts('Stream Live (SSE) aperti', [('wave_live_streams', 'aperti'), ('wave_live_streams_max', 'massimo')], 'short', w=8)
    b.row('Ingest dal firmware')
    b.ts('Pacchetti al minuto per stream ed esito', [('sum by (stream, outcome) (rate(wave_ingest_messages_total[5m])) * 60',
                                                     '{{stream}} · {{outcome}}')], 'short', stack=True)
    b.ts('Tempo di elaborazione p95 per stream', [(
        'histogram_quantile(0.95, sum by (le, stream) (rate(wave_ingest_duration_seconds_bucket[5m])))', '{{stream}}')], 's')
    b.ts('Coda MQTT', [('wave_mqtt_queue_depth', 'in coda'), ('wave_mqtt_queue_capacity', 'capacità'), ('wave_mqtt_log_queue_depth', 'log')],
         'short', w=8)
    b.ts('Ritardo MQTT', [('wave_mqtt_lag_seconds', '{{kind}}')], 's', w=8)
    b.ts('Scarti, rifiuti, errori MQTT (all\'ora)', [
        ('sum by (reason) (increase(wave_mqtt_dropped_total[1h]))', 'scartati {{reason}}'),
        ('increase(wave_mqtt_rejected_total[1h])', 'rifiutati'), ('increase(wave_mqtt_duplicates_total[1h])', 'doppi'),
        ('increase(wave_mqtt_storage_errors_total[1h])', 'errori di salvataggio')], 'short', w=8)
    b.ts('Connessione al broker', [('increase(wave_mqtt_reconnects_total[1h])', 'riconnessioni/h'),
                                   ('increase(wave_mqtt_disconnects_total[1h])', 'disconnessioni/h'),
                                   ('increase(wave_mqtt_connect_failures_total[1h])', 'connessioni fallite/h')], 'short')
    b.ts('Callback ed elaborazione MQTT', [('wave_mqtt_processing_seconds', '{{kind}}')], 's')
    b.row('Processo')
    b.ts('Memoria residente', [('wave_process_resident_memory_bytes', 'RSS')], 'bytes', w=6)
    b.ts('CPU', [('rate(wave_process_cpu_seconds_total[5m])', 'core usati')], 'percentunit', w=6)
    b.ts('Thread e file aperti', [('wave_process_threads', 'thread'), ('wave_process_open_fds', 'file descriptor')], 'short', w=6)
    b.ts('Garbage collector', [('sum by (generation) (rate(wave_python_gc_collections_total[5m]))', 'gen {{generation}}')], 'ops', w=6)
    b.row('Database')
    b.ts('File del database', [('wave_db_file_bytes', '{{file}}')], 'bytes', w=8)
    b.ts('Spazio sul volume dati', [('wave_disk_free_bytes', 'libero'), ('wave_disk_total_bytes', 'totale')], 'bytes', w=8)
    b.ts('Cache e allegati', [('wave_cache_dir_bytes', '{{cache}}')], 'bytes', w=8)
    b.ts('Crescita righe all\'ora (top 10 tabelle)', [('topk(10, delta(wave_db_table_rows[1h]))', '{{table}}')], 'short')
    b.bars('Righe per tabella (top 15)', 'topk(15, wave_db_table_rows)', '{{table}}')
    b.row('Servizi in background')
    b.ts('Telegram', [('wave_telegram_deliveries', '{{status}}')], 'short', w=8)
    b.ts('Notifiche push', [('wave_push_pending', 'in coda'), ('increase(wave_push_sent_total[1h])', 'inviate/h'),
                            ('increase(wave_push_failed_total[1h])', 'fallite/h'), ('wave_push_subscriptions', 'dispositivi')], 'short', w=8)
    b.ts('Analisi dei viaggi', [('wave_analytics_pending_devices', 'dispositivi in attesa'),
                                ('increase(wave_analytics_failures_total[1h])', 'errori/h'),
                                ('wave_analytics_alive', 'thread vivo')], 'short', w=8)
    b.ts('Gemini: chiamate di oggi per modello', [('wave_gemini_calls_today', '{{model}}'), ('wave_gemini_daily_cap', 'tetto {{model}}')],
         'short')
    b.ts('Collettori delle metriche', [('wave_metrics_collector_duration_seconds', '{{collector}}')], 's')
    return b


def car():
    variables = [query_var('device', 'Dispositivo', 'label_values(wave_device_last_seen_timestamp_seconds, device)'),
                 query_var('signal', 'Segnali DBC', 'label_values(wave_vehicle_dbc_signal{device=~"$device"}, signal)')]
    b = Board('wave-car', 'WAVE · Auto', ['wave', 'auto'], variables)
    b.row('Adesso')
    b.stat('ESP online', 'max(wave_vehicle_online{device=~"$device"}) or vector(0)', thresholds=UP, mappings=YES_NO)
    b.stat('Ultimo dato', 'min(wave_device_last_seen_age_seconds{device=~"$device"})', unit='s',
           thresholds=[{'color': 'green', 'value': None}, {'color': 'yellow', 'value': 120}, {'color': 'red', 'value': 86400}])
    b.stat('Contachilometri', 'max(wave_odometer_km{device=~"$device"})', unit='lengthkm', decimals=0)
    b.stat('Km al giorno', 'max(wave_km_per_day{device=~"$device"})', unit='lengthkm', decimals=1)
    b.stat('Manutenzioni scadute', 'sum(wave_maintenance_items{device=~"$device",level="overdue"}) or vector(0)',
           thresholds=[{'color': 'green', 'value': None}, {'color': 'red', 'value': 1}])
    b.stat('Manutenzioni vicine', 'sum(wave_maintenance_items{device=~"$device",level="soon"}) or vector(0)',
           thresholds=[{'color': 'green', 'value': None}, {'color': 'orange', 'value': 1}])
    b.row('Segnali dal CAN (solo valori validi, auto accesa)')
    b.ts('Segnali DBC scelti', [('wave_vehicle_dbc_signal{device=~"$device",signal=~"$signal"}', '{{signal}} ({{unit}})')], 'none',
         w=24, h=10, min_zero=False, description='Scegli i segnali dal menu in alto; gli spazi vuoti sono periodi senza dati (auto spenta).')
    b.ts('Segnali semantici del firmware', [('wave_vehicle_signal{device=~"$device"}', 'id {{signal_id}} · {{source}}')], 'none',
         min_zero=False)
    b.ts('Età dei segnali (top 10 più vecchi)', [('topk(10, wave_vehicle_dbc_signal_age_seconds{device=~"$device"})', '{{signal}}')], 's')
    b.row('Viaggi')
    b.stat('Viaggi completati', 'sum(wave_trips{device=~"$device"})', w=4)
    b.stat('Km totali', 'sum(wave_trips_distance_km{device=~"$device"})', unit='lengthkm', decimals=0, w=4)
    b.stat('Ore di guida', 'sum(wave_trips_duration_minutes{device=~"$device"}) / 60', unit='h', decimals=1, w=4)
    b.stat('Litri stimati', 'sum(wave_trips_fuel_litres{device=~"$device"})', unit='litre', decimals=0, w=4)
    b.stat('Consumo medio (stima)', 'sum(wave_trips_fuel_litres{device=~"$device"}) / sum(wave_trips_distance_km{device=~"$device"}) * 100',
           unit='none', decimals=1, w=4, legend='l/100 km')
    b.stat('Manovre ogni 100 km', 'sum(wave_trips_maneuvers{device=~"$device"}) / sum(wave_trips_distance_km{device=~"$device"}) * 100',
           decimals=1, w=4)
    b.ts('Km percorsi al giorno', [('sum(increase(wave_trips_distance_km{device=~"$device"}[1d]))', 'km')], 'lengthkm', w=8)
    b.ts('Viaggi al giorno', [('sum(increase(wave_trips{device=~"$device"}[1d]))', 'viaggi')], 'short', w=8)
    b.ts('Viaggi fisici per stato', [('wave_physical_trips', '{{state}}')], 'short', w=8)
    b.table('Ultimo viaggio', 'wave_last_trip{device=~"$device"}', w=12, h=9)
    b.bars('Manovre per tipo', 'sum by (type) (wave_trips_maneuvers{device=~"$device"})', '{{type}}')
    b.row('Carburante e costi')
    b.stat('Rifornimenti', 'sum(wave_refuels{device=~"$device"})', w=6)
    b.stat('Litri riforniti', 'sum(wave_refuels_litres{device=~"$device"})', unit='litre', decimals=0, w=6)
    b.stat('Spesa carburante', 'sum(wave_refuels_spent_eur{device=~"$device"})', unit='currencyEUR', decimals=0, w=6)
    b.stat('Ultimo prezzo', 'max(wave_refuel_last_price_eur_per_litre{device=~"$device"})', unit='currencyEUR', decimals=3, w=6)
    b.ts('Consumo dell\'ultimo viaggio', [('wave_last_trip{device=~"$device",field="fuel_l_per_100km"}', 'l/100 km')], 'none', w=8)
    b.ts('Drive Score dell\'ultimo viaggio', [('wave_last_trip{device=~"$device",field="drive_score"}', 'punteggio')], 'none', w=8)
    b.ts('Prezzi MIMIT', [('wave_fuel_price_stations', 'distributori'), ('wave_fuel_price_rows', 'prezzi')], 'short', w=8)
    b.row('Manutenzione e notifiche')
    b.ts('Voci di manutenzione per livello', [('sum by (level) (wave_maintenance_items{device=~"$device"})', '{{level}}')], 'short', stack=True)
    b.ts('Notifiche', [('sum by (severity) (wave_notifications)', '{{severity}}'), ('wave_notifications_unread', 'non lette')], 'short')
    return b


def infra():
    b = Board('wave-infra', 'WAVE · Infrastruttura', ['wave', 'infra'])
    b.row('Target')
    b.table('Target di Prometheus', 'up', w=24, h=7, hide=('Time', '__name__'))
    b.row('Container (cAdvisor)')
    b.ts('CPU per container', [('sum by (name) (rate(container_cpu_usage_seconds_total{name!=""}[5m]))', '{{name}}')], 'percentunit')
    b.ts('Memoria per container', [('sum by (name) (container_memory_working_set_bytes{name!=""})', '{{name}}')], 'bytes')
    b.ts('Rete ricevuta per container', [('sum by (name) (rate(container_network_receive_bytes_total{name!=""}[5m]))', '{{name}}')], 'Bps')
    b.ts('Rete inviata per container', [('sum by (name) (rate(container_network_transmit_bytes_total{name!=""}[5m]))', '{{name}}')], 'Bps')
    b.row('Macchina (node-exporter, VM di Docker)')
    b.ts('CPU usata', [('1 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m]))', 'cpu')], 'percentunit', w=8)
    b.ts('Memoria', [('node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes', 'usata'), ('node_memory_MemTotal_bytes', 'totale')],
         'bytes', w=8)
    b.ts('Load average', [('node_load1', '1m'), ('node_load5', '5m'), ('node_load15', '15m')], 'short', w=8)
    b.row('Caddy (reverse proxy)')
    b.ts('Richieste per codice', [('sum by (code) (rate(caddy_http_requests_total[5m]))', '{{code}}')], 'reqps', stack=True)
    b.ts('Latenza p95', [('histogram_quantile(0.95, sum by (le) (rate(caddy_http_request_duration_seconds_bucket[5m])))', 'p95')], 's')
    b.row('Prometheus e Grafana')
    b.ts('Serie in memoria', [('prometheus_tsdb_head_series', 'serie')], 'short', w=8)
    b.ts('Spazio del TSDB', [('prometheus_tsdb_storage_blocks_bytes', 'blocchi'), ('prometheus_tsdb_wal_storage_size_bytes', 'WAL')],
         'bytes', w=8)
    b.ts('Durata degli scrape', [('scrape_duration_seconds', '{{job}}')], 's', w=8)
    return b


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for board in (backend(), car(), infra()):
        (OUT / f'{board.uid}.json').write_text(json.dumps(board.json(), ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        print('wrote', board.uid)


if __name__ == '__main__':
    main()
