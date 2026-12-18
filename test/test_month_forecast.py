import unittest
from datetime import datetime, timedelta

from backend.costs.month_forecast import forecast
from backend.assistant.weekly_summary import local_to_utc_ms


def at(*args):
    return local_to_utc_ms(datetime(*args))


NOW = at(2026, 11, 18, 12, 0)   # Wednesday


def commute(first, last, km=20.0, litres=1.2, price=1.9, cost=True):
    """One trip at 08:00 on every weekday between two dates (inclusive)."""
    trips, day = [], first
    while day <= last:
        if day.weekday() < 5:
            trips.append({'start_ms': local_to_utc_ms(day.replace(hour=8)), 'distance_km': km, 'litres': litres,
                          'cost': litres * price if cost else None})
        day += timedelta(days=1)
    return trips


REFUEL = [{'occurred_ms': at(2026, 11, 3, 18), 'litres': 30.0, 'price_eur_l': 1.9, 'cost': 57.0, 'status': 'confirmed'}]


class ForecastTest(unittest.TestCase):
    def test_weekday_habit_projects_the_rest_of_the_month(self):
        trips = commute(datetime(2026, 9, 1), datetime(2026, 11, 18))
        f = forecast(trips, REFUEL, NOW)
        self.assertEqual(f['status'], 'ok')
        self.assertEqual((f['month']['label'], f['month']['days'], f['month']['day'], f['month']['days_left']), ('novembre 2026', 30, 18, 12))
        self.assertEqual(f['actual']['trips'], 13)                 # weekdays 2-18 November
        self.assertEqual(f['actual']['km'], 260.0)
        self.assertEqual(f['basis']['km_by_weekday'], [20.0] * 5 + [0.0, 0.0])
        self.assertEqual(f['basis']['l_per_100km'], 6.0)
        self.assertEqual((f['basis']['price_eur_l'], f['basis']['price_source']), (1.9, 'last_refuel'))
        fc = f['forecast']
        self.assertEqual(fc['remaining_km'], 160.0)                # 8 weekdays left (19, 20, 23-27, 30); today already driven
        self.assertEqual(fc['km'], 420)
        self.assertEqual(fc['litres'], 25.2)
        self.assertAlmostEqual(fc['cost'], 13 * 1.2 * 1.9 + 160 * .06 * 1.9, places=2)
        self.assertEqual((fc['cost_low'], fc['cost_high']), (fc['cost'], fc['cost']))   # every week identical: no spread

    def test_the_daily_series_joins_the_observed_and_the_projected_line(self):
        f = forecast(commute(datetime(2026, 9, 1), datetime(2026, 11, 18)), REFUEL, NOW)
        days = f['days']
        self.assertEqual(len(days), 30)
        today = days[17]
        self.assertEqual(today['cost'], today['projected_cost'])  # the bridge point
        self.assertIsNone(days[16]['projected_cost'])
        self.assertIsNone(days[18]['cost'])
        self.assertAlmostEqual(days[-1]['projected_cost'], f['forecast']['cost'], places=2)
        self.assertEqual(days[-1]['projected_km'], 420.0)

    def test_a_trip_still_to_come_today_is_counted(self):
        trips = commute(datetime(2026, 9, 1), datetime(2026, 11, 17))   # nothing driven yet today
        f = forecast(trips, REFUEL, NOW)
        self.assertEqual(f['forecast']['remaining_km'], 180.0)

    def test_without_a_priced_refuel_the_recent_trips_give_the_price(self):
        f = forecast(commute(datetime(2026, 9, 1), datetime(2026, 11, 18)), [], NOW)
        self.assertEqual(f['basis']['price_source'], 'recent_trips')
        self.assertAlmostEqual(f['basis']['price_eur_l'], 1.9, places=3)

    def test_without_any_price_km_and_litres_are_still_forecast(self):
        f = forecast(commute(datetime(2026, 9, 1), datetime(2026, 11, 18), cost=False), [], NOW)
        self.assertIsNone(f['basis']['price_eur_l'])
        self.assertEqual(f['forecast']['km'], 420)
        self.assertIsNone(f['forecast']['cost'])
        self.assertIsNone(f['actual']['cost'])                      # trips that burned fuel but cannot be priced: unknown, not 0

    def test_variable_weeks_give_a_band(self):
        trips = commute(datetime(2026, 9, 1), datetime(2026, 11, 18))
        for t in trips:   # every other week twice the distance
            if (NOW - t['start_ms']) // (7 * 86_400_000) % 2:
                t['distance_km'] *= 2
                t['litres'] *= 2
                t['cost'] *= 2
        fc = forecast(trips, REFUEL, NOW)['forecast']
        self.assertLess(fc['cost_low'], fc['cost'])
        self.assertGreater(fc['cost_high'], fc['cost'])

    def test_too_little_history_gives_no_forecast(self):
        f = forecast(commute(datetime(2026, 11, 10), datetime(2026, 11, 18)), REFUEL, NOW)
        self.assertEqual(f['status'], 'insufficient')
        self.assertIsNone(f['forecast'])
        self.assertEqual(f['actual']['trips'], 7)

    def test_no_trips(self):
        f = forecast([], [], NOW)
        self.assertEqual(f['status'], 'no_data')
        self.assertEqual((f['actual']['km'], f['actual']['cost']), (0, 0))

    def test_previous_month_comparison(self):
        f = forecast(commute(datetime(2026, 9, 1), datetime(2026, 11, 18)), REFUEL, NOW)
        self.assertEqual(f['previous']['label'], 'ottobre')
        self.assertEqual(f['previous']['trips'], 22)                # weekdays of October 2026
        expected = round((f['forecast']['cost'] - f['previous']['cost']) / f['previous']['cost'] * 100)
        self.assertEqual(f['forecast']['vs_previous_percent'], expected)


if __name__ == '__main__':
    unittest.main()
