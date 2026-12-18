import re
import unittest
from unittest import mock

from backend.core import version
from test_system_events import NOW, Fixture

R = [{'version': '1.2.0', 'date': '2026-11-20', 'notes': ['Novità B']},
     {'version': '1.1.0', 'date': '2026-11-14', 'notes': ['Novità A1', 'Novità A2']},
     {'version': '1.0.0', 'date': '2026-11-13', 'notes': ['Prima']}]


class VersionTest(unittest.TestCase):
    def test_shipped_releases_are_valid_and_newest_first(self):
        self.assertTrue(version.RELEASES)
        versions = [tuple(int(p) for p in r['version'].split('.')) for r in version.RELEASES]
        self.assertEqual(versions, sorted(versions, reverse=True))
        self.assertEqual(len(set(versions)), len(versions))
        self.assertTrue(re.fullmatch(r'\d+\.\d+\.\d+', version.VERSION))
        for release in version.RELEASES:
            self.assertTrue(release['notes'] and all(isinstance(n, str) and n for n in release['notes']))
            self.assertTrue(re.fullmatch(r'\d{4}-\d{2}-\d{2}', release['date']))

    def test_what_changed_since_the_last_announced_version(self):
        self.assertEqual([r['version'] for r in version.releases_since('1.0.0', R)], ['1.2.0', '1.1.0'])
        self.assertEqual([r['version'] for r in version.releases_since('1.1.0', R)], ['1.2.0'])
        self.assertEqual([r['version'] for r in version.releases_since(None, R)], ['1.2.0'])        # first run: only the current one
        self.assertEqual([r['version'] for r in version.releases_since('0.9', R)], ['1.2.0'])      # unknown: same
        self.assertEqual(version.releases_since('1.2.0', R), [])

    def test_message_lists_the_notes_and_the_previous_version(self):
        text = version.release_message(version.releases_since('1.0.0', R), '1.0.0', 'abc1234')
        self.assertIn('Versione 1.2.0 (build abc1234)', text)
        self.assertIn('rispetto alla 1.0.0', text)
        for note in ('Novità B', 'Novità A1', 'Novità A2'):
            self.assertIn(f'• {note}', text)
        self.assertNotIn('Prima', text)
        self.assertLessEqual(len(version.release_message([{'version': '1.0.0', 'date': 'x', 'notes': ['x' * 200] * 100}])), version.MAX_TELEGRAM_CHARS)

    def test_a_broken_file_means_no_versioning(self):
        self.assertEqual(version.load_releases('does-not-exist.json'), [])


class ReleaseEventTest(Fixture):
    def run_check(self, now=NOW):
        with mock.patch.object(version, 'RELEASES', R), mock.patch.object(version, 'VERSION', '1.2.0'), mock.patch.object(version, 'BUILD', 'abc1234'):
            self.events.check_release(now)

    def test_first_run_announces_the_current_version_once(self):
        self.run_check()
        self.run_check(NOW + 5000)
        messages = self.sent()
        self.assertEqual(len(messages), 1)
        self.assertIn('Nuova versione 1.2.0', messages[0])
        self.assertIn('Novità B', messages[0])
        self.assertNotIn('Novità A1', messages[0])

    def test_a_skipped_version_is_included_in_the_next_message(self):
        self.events._set_state('release_version', '1.0.0')
        self.run_check()
        message = self.sent()[0]
        self.assertIn('rispetto alla 1.0.0', message)
        self.assertIn('Novità A1', message)

    def test_same_version_after_a_restart_is_silent(self):
        self.events._set_state('release_version', '1.2.0')
        self.run_check()
        self.assertEqual(self.sent(), [])


if __name__ == '__main__':
    unittest.main()
