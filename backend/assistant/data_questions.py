"""«Chiedi ai tuoi dati»: domande in italiano sui propri viaggi, spese e manutenzione (WI-139, ADR-0126).

Il modello NON vede i dati e NON scrive la risposta: legge la domanda e restituisce un piano strutturato (quale grandezza e
quale periodo). Il backend risolve il periodo, calcola con le funzioni che già alimentano Costi, Storico e Manutenzione e scrive la
risposta con modelli di testo fissi. Così ogni cifra viene dal database (stima = stima, assente = assente) e verso Gemini esce solo
la frase dell'utente. Costo: una richiesta per domanda, sempre al modello con più richieste al giorno.
"""
import logging
import re
from datetime import timedelta

from backend.driving.coaching import build_overview
from backend.trips.trip_digest import local_time
from backend.assistant.weekly_summary import MONTHS, local_to_utc_ms, week_stats

log = logging.getLogger(__name__)

MAX_QUESTION = 300
MIN_QUESTION = 3
PLAN_VERSION = 1

PERIODS = ('oggi', 'ieri', 'questa_settimana', 'settimana_scorsa', 'ultimi_7_giorni', 'questo_mese', 'mese_scorso', 'ultimi_30_giorni',
           'mese_specifico', 'quest_anno', 'anno_scorso', 'sempre')
INTENTS = ('spesa_carburante', 'carburante_consumato_costo', 'litri_riforniti', 'prezzo_medio_litro', 'ultimo_rifornimento',
           'km_percorsi', 'numero_viaggi', 'tempo_di_guida', 'consumo_medio', 'viaggio_piu_lungo', 'stile_di_guida',
           'manutenzione_prossima', 'spesa_manutenzione', 'previsione_mese', 'coaching_lavorare', 'coaching_progressi', 'coaching_obiettivo', 'non_supportata')

PLAN_SCHEMA = {
    'type': 'OBJECT',
    'properties': {
        'intent': {'type': 'STRING', 'enum': list(INTENTS)},
        'period': {'type': 'STRING', 'enum': list(PERIODS)},
        'month': {'type': 'INTEGER'},
        'year': {'type': 'INTEGER'},
        'compare': {'type': 'BOOLEAN'},
    },
    'required': ['intent', 'period'],
}

PLAN_PROMPT = (
    "Sei il lettore di domande di un'app per l'auto. L'utente scrive una domanda in italiano sui propri dati di guida. NON rispondere: "
    "scegli quale grandezza vuole conoscere (intent) e per quale periodo (period).\n"
    "intent:\n"
    "- spesa_carburante: quanto ha speso alla pompa (rifornimenti, soldi pagati).\n"
    "- carburante_consumato_costo: quanto è costato il carburante bruciato nei viaggi (stima).\n"
    "- litri_riforniti: quanti litri ha messo.\n"
    "- prezzo_medio_litro: a quanto ha pagato in media il carburante al litro.\n"
    "- ultimo_rifornimento: quando, dove e quanto è stato l'ultimo pieno (il periodo è irrilevante: usa sempre).\n"
    "- km_percorsi: quanti chilometri ha fatto. numero_viaggi: quanti viaggi. tempo_di_guida: quante ore/minuti alla guida.\n"
    "- consumo_medio: consumo in litri ogni 100 km (stima).\n"
    "- viaggio_piu_lungo: il viaggio più lungo.\n"
    "- stile_di_guida: com'è la sua guida (manovre, giudizi dati).\n"
    "- manutenzione_prossima: cosa c'è da fare sull'auto e quando (tagliando, gomme, revisione; il periodo è irrilevante: usa sempre).\n"
    "- spesa_manutenzione: quanto ha speso per interventi e manutenzione.\n"
    "- previsione_mese: quanto spenderà o consumerà (km, litri, euro) entro la fine del mese, «a questo ritmo», «come finirò il mese» "
    "(il periodo è irrilevante: usa sempre).\n"
    "- coaching_lavorare: su quali abitudini di guida dovrebbe lavorare (frenate, accelerazioni, curve, velocità, motore acceso da fermo). "
    "coaching_progressi: se sta migliorando la guida. coaching_obiettivo: qual è il suo obiettivo o il consiglio per il prossimo viaggio "
    "(per questi tre il periodo di default è ultimi_30_giorni).\n"
    "- non_supportata: la domanda non riguarda questi dati (meteo, notizie, consigli generici, altre auto) o non è chiara.\n"
    "period: oggi, ieri, questa_settimana, settimana_scorsa, ultimi_7_giorni, questo_mese, mese_scorso, ultimi_30_giorni, quest_anno, "
    "anno_scorso, sempre; mese_specifico quando nomina un mese («a ottobre»): metti month (1-12) e, se lo dice, year. «Quest'anno» è "
    "quest_anno. Se non indica un periodo scegli «sempre» per i totali e «ultimi_30_giorni» per spesa, consumo e stile.\n"
    "compare = true solo se chiede un confronto («rispetto a», «più o meno di»): il backend confronta col periodo precedente.\n"
    "Non inventare: nel dubbio non_supportata. Rispondi solo col JSON richiesto.")


def clean_plan(plan, payload=None):
    """The model's plan, validated; raises ValueError (the next model is tried)."""
    if not isinstance(plan, dict) or plan.get('intent') not in INTENTS or plan.get('period') not in PERIODS:
        raise ValueError('plan: intent or period invalid')
    month, year = plan.get('month'), plan.get('year')
    if plan['period'] == 'mese_specifico':
        if isinstance(month, bool) or not isinstance(month, int) or not 1 <= month <= 12:
            raise ValueError('plan: month required')
        if year is not None and (isinstance(year, bool) or not isinstance(year, int) or not 2000 <= year <= 2100):
            raise ValueError('plan: year invalid')
    else:
        month = year = None
    return {'intent': plan['intent'], 'period': plan['period'], 'month': month, 'year': year, 'compare': plan.get('compare') is True}


PAGES = {'live': 'Live', 'trips': 'Storico viaggi', 'trip': 'Dettaglio di un viaggio', 'coaching': 'Coaching', 'costs': 'Costi',
         'maintenance': 'Manutenzione', 'system': 'Sistema', 'notifications': 'Notifiche', 'assistant': 'Assistente',
         'guide': 'Guida', 'settings': 'Impostazioni'}
PAGE_HINTS = {'costs': "«quanto ho speso» riguarda i rifornimenti (spesa_carburante); «quanto spenderò» è previsione_mese.",
              'coaching': "le domande su abitudini e miglioramenti sono coaching_*.",
              'maintenance': "«cosa devo fare» riguarda manutenzione_prossima.",
              'trip': "«questo viaggio» non è supportato: usa non_supportata."}
CONTEXT_RANGES = {'oggi': 'oggi', 'ieri': 'ieri', 'questa_settimana': 'questa settimana', 'ultimi_7_giorni': 'ultimi 7 giorni', 'questo_mese': 'questo mese',
                  'mese_scorso': 'il mese scorso', 'ultimi_30_giorni': 'ultimi 30 giorni', 'quest_anno': "quest'anno", 'sempre': 'tutto il periodo'}


def clean_context(context):
    """The page the user is looking at ({'page', 'period'?}), validated: only known names reach the model; anything else is dropped."""
    if not isinstance(context, dict) or context.get('page') not in PAGES:
        return None
    period = context.get('period')
    return {'page': context['page'], 'period': period if period in CONTEXT_RANGES else None}


def context_prompt(context):
    """Extra lines for the plan prompt: the page (and period) on screen disambiguate vague questions; they never change the figures."""
    if not context:
        return ''
    text = f"\nContesto: l'utente sta guardando la pagina «{PAGES[context['page']]}»"
    if context['period']:
        text += f" con il periodo «{CONTEXT_RANGES[context['period']]}» ({context['period']})"
    text += '. Per domande ambigue («e il mese scorso?», «quanto ho speso?») riferisciti a ciò che vede.'
    if context['period']:
        text += f" Se non indica un periodo usa «{context['period']}»."
    if context['page'] in PAGE_HINTS:
        text += ' ' + PAGE_HINTS[context['page']]
    return text


def normalise_question(text):
    text = ' '.join(str(text or '').split())
    if not MIN_QUESTION <= len(text) <= MAX_QUESTION:
        raise ValueError(f'question: {MIN_QUESTION}..{MAX_QUESTION} characters')
    return text


# ---- periods (local Italian time, like the digests) ---------------------------------------------------------
def _midnight(local):
    return local.replace(hour=0, minute=0, second=0, microsecond=0)


def _month_start(year, month):
    return _midnight(local_time(0).replace(year=year, month=month, day=1))


def resolve_period(plan, now_ms):
    """(label, from_ms, to_ms) with `to` excluded; None when the period is not known (a month not yet started)."""
    now = local_time(now_ms)
    today = _midnight(now)
    kind = plan['period']
    if kind == 'oggi':
        start, end, label = today, today + timedelta(days=1), 'oggi'
    elif kind == 'ieri':
        start, end, label = today - timedelta(days=1), today, 'ieri'
    elif kind in ('questa_settimana', 'settimana_scorsa'):
        monday = today - timedelta(days=today.weekday())
        start = monday - timedelta(days=7) if kind == 'settimana_scorsa' else monday
        end = start + timedelta(days=7)
        label = 'la settimana scorsa' if kind == 'settimana_scorsa' else 'questa settimana'
    elif kind in ('ultimi_7_giorni', 'ultimi_30_giorni'):
        days = 7 if kind == 'ultimi_7_giorni' else 30
        start, end, label = today - timedelta(days=days - 1), today + timedelta(days=1), f'negli ultimi {days} giorni'
    elif kind in ('questo_mese', 'mese_scorso'):
        year, month = now.year, now.month - (1 if kind == 'mese_scorso' else 0)
        if month == 0:
            year, month = year - 1, 12
        start = _month_start(year, month)
        end = _month_start(year + (month == 12), month % 12 + 1)
        label = 'il mese scorso' if kind == 'mese_scorso' else 'questo mese'
    elif kind == 'mese_specifico':
        year = plan['year'] or (now.year if plan['month'] <= now.month else now.year - 1)   # «ottobre» = the latest one that has begun
        start, end = _month_start(year, plan['month']), _month_start(year + (plan['month'] == 12), plan['month'] % 12 + 1)
        if start > now:
            return None
        label = f'a {MONTHS[plan["month"] - 1]} {year}' if plan['year'] or year != now.year else f'a {MONTHS[plan["month"] - 1]}'
    elif kind in ('quest_anno', 'anno_scorso'):
        year = now.year - (1 if kind == 'anno_scorso' else 0)
        start, end = _month_start(year, 1), _month_start(year + 1, 1)
        label = "l'anno scorso" if kind == 'anno_scorso' else "quest'anno"
    else:
        return 'in totale', now_ms - 3600 * 86_400_000, now_ms + 1   # the cost service accepts at most 3660 days
    return label, local_to_utc_ms(start), min(local_to_utc_ms(end), now_ms + 1) if end > now else local_to_utc_ms(end)


def previous_period(label, from_ms, to_ms):
    """The window of the same length right before: where a comparison looks."""
    return from_ms - (to_ms - from_ms), from_ms


# ---- number words ---------------------------------------------------------------------------------------------
def num(value, digits=1):
    text = f'{value:.{digits}f}'.rstrip('0').rstrip('.') if digits else f'{value:.0f}'
    return text.replace('.', ',')


def eur(value):
    return f'{value:.2f} €'.replace('.', ',')


def hours(value):
    minutes = round((value or 0) * 60)
    return f'{minutes // 60} h {minutes % 60:02d} min' if minutes >= 60 else f'{minutes} min'


def day_text(ms):
    d = local_time(ms)
    return f'{d.day} {MONTHS[d.month - 1]} {d.year}'


class DataQuestions:
    """Question -> plan (one model call) -> answer computed from the data."""

    def __init__(self, ai, digests, costs, refuels, maintenance=None, clock=None):
        import time
        self.ai, self.digests, self.costs, self.refuels, self.maintenance = ai, digests, costs, refuels, maintenance
        self._clock = clock or (lambda: time.time_ns() // 1_000_000)

    @property
    def enabled(self):
        return self.ai is not None and self.ai.enabled

    # ---- entry point ---------------------------------------------------------------------------------------------
    def ask(self, device, question, context=None):
        """{'status': 'ok'|'unsupported'|'empty'|'unavailable', 'answer': text, ...}; ValueError for a malformed question."""
        question = normalise_question(question)
        if not self.enabled:
            return {'status': 'disabled', 'question': question, 'answer': "L'assistente è spento: manca la chiave di Gemini."}
        now = self._clock()
        plan = self.ai.plan_question(question, day_text(now), PLAN_PROMPT + context_prompt(clean_context(context)), PLAN_SCHEMA, clean_plan)
        if plan is None:
            return {'status': 'unavailable', 'question': question,
                    'answer': "Non riesco a interpretare la domanda adesso (l'assistente non risponde o ha finito le richieste di oggi). Riprova tra poco."}
        return {**self.answer(device, plan, now), 'question': question, 'model': plan.get('model')}

    def answer(self, device, plan, now):
        if plan['intent'] == 'non_supportata':
            return {'status': 'unsupported', 'answer': 'Posso rispondere su viaggi, chilometri, consumi, rifornimenti, spese e manutenzione. '
                                                       'Prova con «Quanto ho speso di benzina a ottobre?» o «Quanti km ho fatto questa settimana?».'}
        period = resolve_period(plan, now)
        if period is None:
            return {'status': 'empty', 'answer': 'Quel mese non è ancora cominciato.'}
        label, start, end = period
        handler = getattr(self, f'_{plan["intent"]}')
        values, text = handler(device, label, start, end, now)
        result = {'status': 'ok' if values is not None else 'empty', 'intent': plan['intent'],
                  'period': {'label': label, 'from_ms': start, 'to_ms': end}, 'values': values or {}, 'answer': text}
        if plan['compare'] and values and values.get('value') is not None and plan['period'] != 'sempre' and plan['intent'] in COMPARABLE:
            before = previous_period(label, start, end)
            earlier, _ = handler(device, 'prima', before[0], before[1], now)
            if earlier and earlier.get('value') is not None:
                result['previous'] = {'from_ms': before[0], 'to_ms': before[1], 'value': earlier['value']}
                result['answer'] += ' ' + compare_text(values['value'], earlier['value'], values['unit'], values.get('digits', 1))
            else:
                result['answer'] += ' Nel periodo precedente non ho dati per il confronto.'
        return result

    def _previsione_mese(self, device, label, start, end, now):
        f = self.costs.forecast(device)
        month, actual, fc = f['month']['label'], f['actual'], f.get('forecast')
        if fc is None or fc.get('km') is None:
            return None, ('Per una previsione affidabile servono almeno due settimane di viaggi: '
                          f'per ora a {month} hai fatto {num(actual["km"])} km.')
        text = f'A questo ritmo a fine {month} avrai percorso circa {num(fc["km"], 0)} km'
        if fc.get('litres') is not None:
            text += f', consumando circa {num(fc["litres"])} litri'
        if fc.get('cost') is not None:
            text += f', per circa {eur(fc["cost"])} di carburante'
            if fc.get('cost_low') is not None and fc.get('cost_high') is not None:
                text += f' (tra {eur(fc["cost_low"])} e {eur(fc["cost_high"])})'
        text += '.'
        if actual.get('cost') is not None:
            text += f' Finora {num(actual["km"])} km e {eur(actual["cost"])}.'
        delta = fc.get('vs_previous_percent')
        if delta is not None and f.get('previous'):
            text += (f' Rispetto a {f["previous"]["label"]} è il {abs(delta)}% {"in più" if delta > 0 else "in meno"}.' if delta
                     else f' Come a {f["previous"]["label"]}.')
        text += ' È una stima basata sulle tue abitudini.'
        return {'value': fc.get('cost'), 'unit': '€', 'digits': 2, 'km': fc['km'], 'litres': fc.get('litres'), 'estimate': True}, text

    # ---- the quantities ---------------------------------------------------------------------------------------------
    def _trips(self, device, start, end):
        self.digests.ensure(device, 5)
        items = [d for d in self.digests.digests(device) if start <= d.get('start_ms', -1) < end]
        return week_stats(items), items

    def _costs(self, device, start, end):
        return self.costs.summary(device, start, end - 1, 'month')['totals']

    def _spesa_carburante(self, device, label, start, end, now):
        t = self._costs(device, start, end)
        if not t['refuel_count']:
            return None, f'Non risultano rifornimenti {label}.'
        spent = t['refuel_cost']
        text = f'Hai speso {eur(spent)} di carburante {label}, in {t["refuel_count"]} {"rifornimento" if t["refuel_count"] == 1 else "rifornimenti"} ({num(t["refuel_litres"])} L).'
        if t.get('avg_price') is not None and t['refuel_cost'] and t['avg_price']:
            text += f' Prezzo medio {num(t["avg_price"], 3)} €/L.'
        return {'value': spent, 'unit': '€', 'digits': 2, 'litres': t['refuel_litres'], 'refuels': t['refuel_count']}, text

    def _carburante_consumato_costo(self, device, label, start, end, now):
        t = self._costs(device, start, end)
        if not t['trips_priced']:
            return None, f'Non ho abbastanza dati (rifornimenti e consumi) per stimare il costo del carburante bruciato {label}.'
        text = f'Il carburante bruciato nei viaggi {label} è costato circa {eur(t["trip_cost"])} (stima, {num(t["trip_litres"])} L in {num(t["trip_km"])} km).'
        if t['trips_incomplete']:
            text += f' Per {t["trips_incomplete"]} viaggi il prezzo è incompleto.'
        return {'value': t['trip_cost'], 'unit': '€', 'digits': 2, 'estimate': True}, text

    def _litri_riforniti(self, device, label, start, end, now):
        t = self._costs(device, start, end)
        if not t['refuel_count']:
            return None, f'Non risultano rifornimenti {label}.'
        return ({'value': t['refuel_litres'], 'unit': 'L', 'digits': 1},
                f'Hai rifornito {num(t["refuel_litres"])} litri {label}, in {t["refuel_count"]} {"volta" if t["refuel_count"] == 1 else "volte"}.')

    def _prezzo_medio_litro(self, device, label, start, end, now):
        t = self._costs(device, start, end)
        if t.get('avg_price') is None:
            return None, f'Non ho prezzi del carburante per i rifornimenti {label}.'
        return {'value': t['avg_price'], 'unit': '€/L', 'digits': 3}, f'Il carburante {label} ti è costato in media {num(t["avg_price"], 3)} €/L.'

    def _ultimo_rifornimento(self, device, label, start, end, now):
        items = [r for r in self.refuels.list(device) if r['status'] != 'dismissed']
        if not items:
            return None, 'Non ho ancora rilevato rifornimenti.'
        last = items[-1]
        parts = [f'L\'ultimo rifornimento è del {day_text(last["occurred_ms"])}: {num(last["litres"])} litri']
        if last.get('cost') is not None:
            parts.append(f'{eur(last["cost"])}')
        where = ' '.join(filter(None, [last.get('brand'), last.get('station_name') if last.get('station_name') != last.get('brand') else None]))
        text = ', '.join(parts) + (f' ({where})' if where else '') + '.'
        return {'value': last['litres'], 'unit': 'L', 'occurred_ms': last['occurred_ms']}, text

    def _km_percorsi(self, device, label, start, end, now):
        stats, _ = self._trips(device, start, end)
        if not stats['trips']:
            return None, f'Non ho viaggi {label}.'
        return ({'value': stats['km'], 'unit': 'km', 'digits': 1, 'trips': stats['trips']},
                f'Hai percorso {num(stats["km"])} km {label}, in {stats["trips"]} {"viaggio" if stats["trips"] == 1 else "viaggi"}.')

    def _numero_viaggi(self, device, label, start, end, now):
        stats, _ = self._trips(device, start, end)
        if not stats['trips']:
            return None, f'Non ho viaggi {label}.'
        return ({'value': stats['trips'], 'unit': 'viaggi', 'digits': 0, 'km': stats['km']},
                f'Hai fatto {stats["trips"]} {"viaggio" if stats["trips"] == 1 else "viaggi"} {label} ({num(stats["km"])} km in {stats["days"]} {"giorno" if stats["days"] == 1 else "giorni"}).')

    def _tempo_di_guida(self, device, label, start, end, now):
        stats, _ = self._trips(device, start, end)
        if not stats['trips']:
            return None, f'Non ho viaggi {label}.'
        return {'value': stats['hours'], 'unit': 'h', 'digits': 1}, f'Hai guidato per {hours(stats["hours"])} {label}, in {stats["trips"]} {"viaggio" if stats["trips"] == 1 else "viaggi"}.'

    def _consumo_medio(self, device, label, start, end, now):
        stats, _ = self._trips(device, start, end)
        if not stats['l_per_100km']:
            return None, f'Non ho consumi stimati {label}.'
        return ({'value': stats['l_per_100km'], 'unit': 'L/100 km', 'digits': 1, 'estimate': True},
                f'Il consumo {label} è circa {num(stats["l_per_100km"])} L/100 km (stima del modello, {num(stats["litres"])} L in {stats["trips"]} viaggi).')

    def _viaggio_piu_lungo(self, device, label, start, end, now):
        stats, items = self._trips(device, start, end)
        if not stats['trips']:
            return None, f'Non ho viaggi {label}.'
        longest = max(items, key=lambda d: d.get('distance_km') or 0)
        return ({'value': longest['distance_km'], 'unit': 'km', 'digits': 1, 'trip_id': longest['trip_id']},
                f'Il viaggio più lungo {label} è di {num(longest["distance_km"])} km, del {day_text(longest["start_ms"])} ({hours(longest["duration_min"] / 60)}).')

    def _stile_di_guida(self, device, label, start, end, now):
        stats, _ = self._trips(device, start, end)
        if not stats['trips']:
            return None, f'Non ho viaggi {label}.'
        parts = []
        if stats['maneuvers_per_100km'] is not None:
            parts.append(f'{num(stats["maneuvers_per_100km"])} manovre ogni 100 km')
        if stats['rated']:
            parts.append('giudicati da te: ' + ', '.join(f'{n} {name}' for name, n in stats['styles'].items() if n))
        text = f'{label.capitalize()} hai fatto {stats["trips"]} {"viaggio" if stats["trips"] == 1 else "viaggi"}' + (f': {"; ".join(parts)}.' if parts else '. Non ci sono ancora manovre né giudizi.')
        return {'value': stats['maneuvers_per_100km'], 'unit': 'manovre/100 km', 'digits': 1, 'styles': stats['styles']}, text

    def _manutenzione_prossima(self, device, label, start, end, now):
        if self.maintenance is None:
            return None, 'La manutenzione non è attiva.'
        status = self.maintenance.status(device)
        due = [i for i in status['items'] if i['level'] in ('overdue', 'soon') or i['id'] == status['next']]
        if not due:
            return None, 'Non ci sono scadenze di manutenzione da segnalare.'
        lines = []
        for item in due[:3]:
            when = []
            if item.get('remaining_km') is not None:
                when.append(f'{num(abs(item["remaining_km"]), 0)} km {"di ritardo" if item["remaining_km"] <= 0 else "ancora"}')
            if item.get('remaining_days') is not None:
                when.append(f'{abs(int(item["remaining_days"]))} giorni {"di ritardo" if item["remaining_days"] <= 0 else "ancora"}')
            lines.append(f'{item["name"]}: ' + (' / '.join(when) or {'overdue': 'scaduta', 'soon': 'in scadenza'}.get(item['level'], 'ok')))
        return {'value': len(due), 'unit': 'voci', 'digits': 0}, 'Da tenere d\'occhio: ' + '; '.join(lines) + '.'

    def _spesa_manutenzione(self, device, label, start, end, now):
        if self.maintenance is None:
            return None, 'La manutenzione non è attiva.'
        total = self.maintenance.cost_summary(device, start, end - 1, 'month', local_time)['total']
        if not total:
            return None, f'Non risultano spese di manutenzione {label}.'
        return {'value': total, 'unit': '€', 'digits': 2}, f'In manutenzione hai speso {eur(total)} {label}.'

    # ---- coaching (WI-141): the same numbers as the Coaching page, in words ---------------------------------------------
    def _overview(self, device, start, end):
        return build_overview(self.digests.digests(device), start, end)

    def _coaching_lavorare(self, device, label, start, end, now):
        ov = self._overview(device, start, end)
        if not ov['kpis']['judged']:
            return None, f'Servono almeno 4 viaggi di almeno 3 km {label} per confrontare la tua guida con il tuo solito.'
        habits = {h['area']: h for h in ov['habits']}
        if not ov['to_work_on']:
            return {'value': 0, 'unit': 'abitudini', 'digits': 0}, f'{label.capitalize()} nessuna abitudine è peggiore del tuo solito: continua così.'
        top = [habits[a] for a in ov['to_work_on'][:2]]
        parts = [f'{h["label"].lower()} ({h["worse_trips"]} viaggi su {h["trips"]})' for h in top]
        return ({'value': len(ov['to_work_on']), 'unit': 'abitudini', 'digits': 0, 'areas': ov['to_work_on']},
                f'{label.capitalize()} le abitudini da correggere più spesso sono: ' + ' e '.join(parts) + f'. {top[0]["tip"]}')

    def _coaching_progressi(self, device, label, start, end, now):
        ov = self._overview(device, start, end)
        moving = [h for h in ov['habits'] if h['trend']]
        if not moving:
            return None, f'Servono almeno 4 viaggi {label} per dire se la tua guida sta cambiando.'
        group = lambda name: [h['label'].lower() for h in moving if h['trend'] == name]  # noqa: E731
        parts = [f'{title}: {", ".join(items)}' for title, items in (('in miglioramento', group('in miglioramento')),
                                                                     ('in peggioramento', group('in peggioramento')), ('stabili', group('stabile'))) if items]
        text = f'{label.capitalize()} ' + '; '.join(parts) + '.'
        if ov['kpis']['streak'] >= 2:
            text += f' Ultimi {ov["kpis"]["streak"]} viaggi di fila senza abitudini da correggere.'
        return {'value': ov['kpis']['improving'] - ov['kpis']['worsening'], 'unit': 'abitudini', 'digits': 0}, text

    def _coaching_obiettivo(self, device, label, start, end, now):
        ov = self._overview(device, start, end)
        if not ov['goal']:
            return None, 'Per ora non c\'è un obiettivo: nessuna abitudine è peggiore del tuo solito (o servono più viaggi).'
        habit = next(h for h in ov['habits'] if h['area'] == ov['goal']['area'])
        return {'value': habit['median'], 'unit': habit['unit'], 'digits': 1}, f'Obiettivo: {ov["goal"]["text"]}. {habit["tip"]}'


COMPARABLE = ('spesa_carburante', 'carburante_consumato_costo', 'litri_riforniti', 'prezzo_medio_litro', 'km_percorsi', 'numero_viaggi',
              'tempo_di_guida', 'consumo_medio', 'stile_di_guida', 'spesa_manutenzione')


def compare_text(now, before, unit, digits):
    if before == 0:
        return f'Nel periodo precedente: 0 {unit}.'
    diff = now - before
    if abs(diff) < 10 ** -(digits + 1):
        return 'Come nel periodo precedente.'
    percent = abs(diff) / abs(before) * 100
    return f'Rispetto al periodo precedente ({num(before, digits)} {unit}) è {"più alto" if diff > 0 else "più basso"} di {num(abs(diff), digits)} {unit} ({percent:.0f} %).'
