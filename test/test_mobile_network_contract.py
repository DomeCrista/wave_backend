import unittest

from backend.generated import mobile_network_pb2 as pb
from backend.ingest.mobile_network_contract import (
    ACT_TECHNOLOGY, csq_power, observation_fresh, validate_mobile_network,
)
from tools.generate_mobile_network_golden import build_envelope, cases


class MobileContractTest(unittest.TestCase):
    def test_all_csq_codes_and_relations(self):
        for code in (*range(32), 99):
            with self.subTest(code=code):
                e = build_envelope()
                e.power.csq_code = code
                value, relation = csq_power(code)
                e.power.relation = relation
                if value is None:
                    e.power.ClearField('rssi_dbm')
                    e.power.observation.absence_reason = pb.UNKNOWN_VALUE
                else:
                    e.power.rssi_dbm = value
                validate_mobile_network(e, 10000)
        self.assertEqual((-113, pb.AT_MOST), csq_power(0))
        self.assertEqual((-51, pb.AT_LEAST), csq_power(31))
        self.assertEqual((-73, pb.EXACT), csq_power(20))

    def test_every_documented_act(self):
        for act, technology in ACT_TECHNOLOGY.items():
            e = build_envelope()
            e.connection.cops_act, e.connection.technology = act, technology
            validate_mobile_network(e, 10000)

    def test_unknown_and_never_observed_fixtures(self):
        for name, e in cases().items():
            with self.subTest(name=name):
                validate_mobile_network(e, 2**64-1 if name == 'maximum' else 10000)
        e = build_envelope()
        e.connection.ClearField('cops_act')
        e.connection.technology = pb.UNKNOWN
        e.connection.observation.absence_reason = pb.NOT_REPORTED
        validate_mobile_network(e, 10000)

    def test_errors_preserve_old_observation_without_renewing_it(self):
        for status in (pb.ERROR, pb.TIMEOUT, pb.INVALID_RESPONSE, pb.UNSUPPORTED):
            e = build_envelope()
            e.power.observation.attempt_status = status
            e.power.observation.attempt_uptime_ms = 10000
            validate_mobile_network(e, 10000)
            self.assertEqual(9000, e.power.observation.observed_uptime_ms)
        e.power.observation.attempt_status = pb.LINK_LOST
        e.power.observation.invalidated = True
        e.power.observation.absence_reason = pb.NO_SERVICE
        validate_mobile_network(e, 10000)
        self.assertFalse(observation_fresh(e.power.observation, 10000, 15000))

    def test_first_failed_attempt_and_explicit_unsupported(self):
        e = cases()['absent']
        for field in (e.power, e.connection):
            field.observation.has_attempt = True
            field.observation.attempt_uptime_ms = 10000
            field.observation.attempt_status = pb.TIMEOUT
        validate_mobile_network(e, 10000)
        e.power.observation.attempt_status = pb.UNSUPPORTED
        e.power.observation.absence_reason = pb.NOT_SUPPORTED
        validate_mobile_network(e, 10000)

    def test_ttl_boundary_and_uint64_do_not_wrap(self):
        o = build_envelope().power.observation
        self.assertTrue(observation_fresh(o, 23999, 15000))
        self.assertFalse(observation_fresh(o, 24000, 15000))
        self.assertFalse(observation_fresh(o, 8999, 15000))
        e = cases()['maximum']
        validate_mobile_network(e, 2**64-1)
        self.assertTrue(observation_fresh(e.power.observation, 2**64-1, 15000))

    def test_invalid_combinations_rejected(self):
        mutations = [
            lambda e: setattr(e, 'schema_version', 1),
            lambda e: e.ClearField('power'),
            lambda e: e.connection.ClearField('observation'),
            lambda e: setattr(e.power, 'csq_code', 32),
            lambda e: setattr(e.power, 'rssi_dbm', 0),
            lambda e: e.power.ClearField('csq_code'),
            lambda e: e.power.ClearField('rssi_dbm'),
            lambda e: setattr(e.power, 'relation', pb.AT_MOST),
            lambda e: setattr(e.power, 'relation', 42),
            lambda e: setattr(e.connection, 'cops_act', 9),
            lambda e: setattr(e.connection, 'technology', pb.TWO_G),
            lambda e: setattr(e.connection, 'technology', 42),
            lambda e: e.connection.ClearField('cops_act'),
            lambda e: setattr(e.power.observation, 'observed_uptime_ms', 10001),
            lambda e: setattr(e.power.observation, 'attempt_uptime_ms', 8999),
            lambda e: setattr(e.power.observation, 'has_observation', False),
            lambda e: setattr(e.power.observation, 'has_attempt', False),
            lambda e: setattr(e.power.observation, 'attempt_status', pb.NEVER),
            lambda e: setattr(e.power.observation, 'attempt_status', pb.LINK_LOST),
            lambda e: setattr(e.power.observation, 'attempt_status', 42),
            lambda e: setattr(e.power.observation, 'absence_reason', pb.NEVER_OBSERVED),
            lambda e: setattr(e.power.observation, 'absence_reason', pb.NO_SERVICE),
            lambda e: setattr(e.power.observation, 'absence_reason', 42),
            lambda e: e.power.ParseFromString(e.power.SerializeToString() + b'\x78\x01'),
        ]
        for index, mutate in enumerate(mutations):
            with self.subTest(index=index):
                e = build_envelope()
                mutate(e)
                with self.assertRaises(ValueError):
                    validate_mobile_network(e, 10000)


if __name__ == '__main__':
    unittest.main()
