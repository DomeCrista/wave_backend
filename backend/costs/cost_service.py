"""Cost dashboard data: refuels + FIFO cost of every trip, filtered by period (WI-135, ADR-0113)."""
import threading

from backend.costs.fuel_costs import GROUPS, fifo, summarize
from backend.costs.fuel_prices import FUELS, now_ms
from backend.costs.month_forecast import forecast
from backend.costs.refuels import DEFAULTS, RANGES
from backend.trips.trip_digest import local_time

MAX_RANGE_DAYS = 3660
DEFAULT_DAYS = 30


class CostService:
    def __init__(self, storage, digests, refuels, prices, clock=now_ms, maintenance=None):
        self.storage, self.digests, self.refuels, self.prices, self._clock = storage, digests, refuels, prices, clock
        self.maintenance = maintenance

    def default_device(self):
        devices = self.storage.list_devices(1, 0)
        return devices[0]['device_id'] if devices else None

    def settings_payload(self):
        return {'settings': self.refuels.settings(), 'defaults': DEFAULTS,
                'ranges': {k: list(v) for k, v in RANGES.items()}, 'fuels': FUELS, 'prices': self.prices.status(),
                'tank_litres': 44}

    def refresh_prices(self):
        """Start a MIMIT import in the background (the files are large); the page follows `/api/costs/settings`."""
        if self.prices.status()['importing']:
            return False
        threading.Thread(target=self._import, name='fuel-prices-now', daemon=True).start()
        return True

    def _import(self):
        try:
            self.prices.import_now()
        except Exception:  # noqa: BLE001 - the error is stored in the status
            pass

    # ---- FIFO over the whole history -----------------------------------------------------------
    def _priced(self, device, budget=3):
        """(trips with their FIFO cost, refuels, number of digests still to build). FIFO needs every trip since the first refuel."""
        missing = self.digests.ensure(device, budget)
        digests = self.digests.digests(device)
        refuels = self.refuels.list(device)
        refuel_input = [{'id': r['id'], 'at_ms': r['occurred_ms'], 'litres': r['litres'], 'price': r['price_eur_l'],
                         'before_l': r['level_before_l']} for r in refuels]
        trip_input = [{'id': d['trip_id'], 'at_ms': d['start_ms'], 'litres': d['fuel']['liters']}
                      for d in digests if d['fuel']['liters'] is not None]
        costs = fifo(refuel_input, trip_input)
        titles = self._titles(device)
        trips = []
        for d in digests:
            cost = costs.get(d['trip_id'])
            item = {'trip_id': d['trip_id'], 'start_ms': d['start_ms'], 'at_ms': d['start_ms'], 'title': titles.get(d['trip_id']),
                    'distance_km': d['distance_km'], 'duration_min': d['duration_min'], 'litres': d['fuel']['liters'],
                    'l_per_100km': d['fuel']['l_per_100km'], 'cost': None, 'complete': False, 'avg_price': None, 'lots': [],
                    'reason': 'no_fuel_estimate'}
            if cost:
                item.update(cost=None if cost['cost'] is None else round(cost['cost'], 2), complete=cost['complete'],
                            avg_price=None if cost['avg_price'] is None else round(cost['avg_price'], 3), lots=cost['lots'],
                            reason=cost['reason'])
                item['cost_raw'] = cost['cost']
            trips.append(item)
        return trips, refuels, missing

    def _titles(self, device):
        with self.storage.reader() as c:
            rows = c.execute(
                """SELECT p.id, COALESCE(NULLIF(p.name,''), t.title) FROM physical_trips p LEFT JOIN trip_titles t ON t.trip_id=p.id
                   WHERE p.device_id=?""", (device,)).fetchall()
        return {r[0]: r[1] for r in rows if r[1]}

    # ---- API --------------------------------------------------------------------------------------
    def summary(self, device, from_ms=None, to_ms=None, group='day'):
        if group not in GROUPS:
            raise ValueError('group must be one of ' + ', '.join(GROUPS))
        now = self._clock()
        to_ms = now if to_ms is None else to_ms
        from_ms = to_ms - DEFAULT_DAYS * 86400_000 if from_ms is None else from_ms
        if from_ms > to_ms:
            raise ValueError('from must not be after to')
        if to_ms - from_ms > MAX_RANGE_DAYS * 86400_000:
            raise ValueError(f'the period cannot exceed {MAX_RANGE_DAYS} days')
        trips, refuels, missing = self._priced(device)
        in_trips = [t for t in trips if from_ms <= t['at_ms'] <= to_ms]
        in_refuels = [r for r in refuels if from_ms <= r['occurred_ms'] <= to_ms]
        totals = summarize([{'at_ms': r['occurred_ms'], 'litres': r['litres'], 'price': r['price_eur_l'], 'cost': r['cost']} for r in in_refuels],
                           [{'at_ms': t['at_ms'], 'distance_km': t['distance_km'], 'litres': t['litres'], 'cost': t.get('cost_raw'),
                             'complete': t['complete']} for t in in_trips], group, local_time)
        for t in trips:
            t.pop('cost_raw', None)
            t.pop('at_ms', None)
        return {'device_id': device, 'from_ms': from_ms, 'to_ms': to_ms, 'group': group, **totals,
                'refuels': in_refuels, 'trips': [t for t in trips if from_ms <= t['start_ms'] <= to_ms][::-1],
                'refuels_without_price': sum(1 for r in in_refuels if r['price_eur_l'] is None),
                'digests_missing': missing, 'settings': self.refuels.settings(), 'prices': self.prices.status(),
                'maintenance': self.maintenance.cost_summary(device, from_ms, to_ms, group, local_time) if self.maintenance else None}

    def forecast(self, device):
        """Spending and consumption of the current month: so far, and to the end at the usual pace (WI-144)."""
        trips, refuels, missing = self._priced(device)
        result = forecast([{'start_ms': t['start_ms'], 'distance_km': t['distance_km'], 'litres': t['litres'], 'cost': t.get('cost_raw')} for t in trips],
                          refuels, self._clock())
        return {'device_id': device, **result, 'digests_missing': missing}

    def climate(self, device):
        """Clima e consumi fra viaggi (WI-164): minuti col clima acceso e confronto del modello a parita' di temperatura."""
        from backend.trips import climate_stats
        missing = self.digests.ensure(device, 3)
        return {'device_id': device, **climate_stats.build(self.digests.digests(device)), 'digests_missing': missing}

    def trip_cost(self, device, trip_id):
        trips, refuels, _ = self._priced(device, budget=1)
        found = next((t for t in trips if t['trip_id'] == trip_id), None)
        if found is None:
            return None
        found.pop('cost_raw', None)
        found.pop('at_ms', None)
        return {'device_id': device, **found, 'refuels_known': len(refuels)}
