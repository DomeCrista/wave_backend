import unittest
from datetime import datetime, timezone

from backend.costs.fuel_costs import fifo, summarize
from backend.trips.trip_digest import local_time

H = 3600_000


def refuel(i, at, litres, price, before=None):
    return {'id': i, 'at_ms': at, 'litres': litres, 'price': price, 'before_l': before}


def trip(i, at, litres):
    return {'id': i, 'at_ms': at, 'litres': litres}


class FifoTest(unittest.TestCase):
    def test_oldest_fuel_is_consumed_first_and_a_trip_can_span_two_lots(self):
        costs = fifo([refuel(1, 0, 20, 1.90, before=0), refuel(2, 10 * H, 10, 2.30, before=10)],
                     [trip('a', 1 * H, 10), trip('b', 11 * H, 12)])
        self.assertAlmostEqual(costs['a']['cost'], 19.0)
        # trip b: the 10 L left of the first lot (1.90) + 2 L of the second (2.30)
        self.assertAlmostEqual(costs['b']['cost'], 10 * 1.90 + 2 * 2.30)
        self.assertTrue(costs['b']['complete'])
        self.assertEqual([lot['price'] for lot in costs['b']['lots']], [1.90, 2.30])

    def test_trips_before_the_first_refuel_have_no_price(self):
        costs = fifo([refuel(1, 10 * H, 30, 1.9, before=10)], [trip('early', 1 * H, 5)])
        self.assertIsNone(costs['early']['cost'])
        self.assertEqual(costs['early']['reason'], 'no_refuel')
        self.assertFalse(costs['early']['complete'])

    def test_refuel_without_price_leaves_the_trip_incomplete(self):
        costs = fifo([refuel(1, 0, 30, None, before=0)], [trip('a', H, 6)])
        self.assertIsNone(costs['a']['cost'])
        self.assertEqual(costs['a']['reason'], 'price_missing')

    def test_partially_priced_trip_keeps_the_known_part(self):
        costs = fifo([refuel(1, 0, 5, None, before=0), refuel(2, 2 * H, 20, 2.0)], [trip('a', 3 * H, 8)])
        # 5 L (no price) first, then 3 L at 2.0
        self.assertAlmostEqual(costs['a']['cost'], 6.0)
        self.assertFalse(costs['a']['complete'])

    def test_measured_level_corrects_the_lots_of_the_model(self):
        # the model has 30 L left but the car shows 10 L before the second refuel: the 20 L burned unseen come from the oldest lot
        costs = fifo([refuel(1, 0, 40, 1.8, before=0), refuel(2, 5 * H, 10, 2.5, before=10)],
                     [trip('a', 1 * H, 10), trip('b', 6 * H, 12)])
        self.assertEqual([lot['price'] for lot in costs['b']['lots']], [1.8, 2.5])
        self.assertAlmostEqual(costs['b']['cost'], 10 * 1.8 + 2 * 2.5)

    def test_consuming_more_than_the_tank_model_holds_is_marked(self):
        costs = fifo([refuel(1, 0, 5, 2.0, before=0)], [trip('a', H, 8)])
        self.assertEqual(costs['a']['reason'], 'tank_model_empty')
        self.assertFalse(costs['a']['complete'])
        self.assertAlmostEqual(costs['a']['cost'], 10.0)

    def test_zero_litres_trip(self):
        costs = fifo([refuel(1, 0, 5, 2.0, before=0)], [trip('a', H, 0)])
        self.assertFalse(costs['a']['complete'])
        self.assertEqual(costs['a']['lots'], [])


class SummaryTest(unittest.TestCase):
    @staticmethod
    def ms(day, hour=10):
        return int(datetime(2026, 11, day, hour, tzinfo=timezone.utc).timestamp() * 1000)

    def test_totals_and_buckets(self):
        refuels = [{'at_ms': self.ms(2), 'litres': 20, 'price': 2.0, 'cost': 40.0}, {'at_ms': self.ms(9), 'litres': 10, 'price': 1.9, 'cost': 19.0},
                   {'at_ms': self.ms(9, 12), 'litres': 5, 'price': None, 'cost': None}]
        trips = [{'at_ms': self.ms(3), 'distance_km': 50, 'litres': 3.0, 'cost': 6.0, 'complete': True},
                 {'at_ms': self.ms(10), 'distance_km': 50, 'litres': 3.0, 'cost': None, 'complete': False}]
        result = summarize(refuels, trips, 'week', local_time)
        self.assertEqual([p['period'] for p in result['series']], ['2026-11-02', '2026-11-09'])
        self.assertEqual(result['totals']['refuel_count'], 3)
        self.assertAlmostEqual(result['totals']['refuel_cost'], 59.0)
        self.assertAlmostEqual(result['totals']['avg_price'], 59 / 30, places=3)   # only the priced litres count
        self.assertEqual(result['totals']['cost_per_100km'], 12.0)                  # the unpriced trip is left out, with its km
        self.assertEqual(result['totals']['trips_priced'], 1)

    def test_month_and_day_labels_and_bad_group(self):
        data = [{'at_ms': self.ms(2), 'litres': 1, 'price': 1.0, 'cost': 1.0}]
        self.assertEqual(summarize(data, [], 'month', local_time)['series'][0]['period'], '2026-11')
        self.assertEqual(summarize(data, [], 'day', local_time)['series'][0]['period'], '2026-11-02')
        with self.assertRaises(ValueError):
            summarize(data, [], 'year', local_time)

    def test_empty(self):
        result = summarize([], [], 'day', local_time)
        self.assertEqual(result['series'], [])
        self.assertIsNone(result['totals']['cost_per_100km'])


if __name__ == '__main__':
    unittest.main()
