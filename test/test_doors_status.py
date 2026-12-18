import unittest

from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.generated import telemetry_pb2 as pb


class DoorsStatusTest(unittest.TestCase):
    def test_reads_bits_51_to_55_and_agrees_with_the_single_door_signals(self):
        # PSA-RE 7.7-7.3 counts bytes from 1: it is the seventh byte, where the DBC keeps DRIVER_DOOR and PASSENGER_DOOR.
        decoder = DbcRawDecoder()
        for byte in range(256):
            frame = pb.RawCanFrame(can_id=0x412, observed=True, age_ms=0, data=bytes([0, 0, 0, 0, 0, 0, byte, 0xFF]))
            found = {m.signal_name: m for m in decoder.decode([frame]).measurements}
            self.assertEqual(byte >> 3, found['DOORS_STATUS'].value)
            self.assertEqual(pb.QUALITY_VALID, found['DOORS_STATUS'].quality)
            self.assertEqual(found['DRIVER_DOOR'].value, byte >> 3 & 1)
            self.assertEqual(found['PASSENGER_DOOR'].value, byte >> 4 & 1)

    def test_confirmed_values(self):
        decoder = DbcRawDecoder()
        for byte, mask in ((0x00, 0), (0x08, 1), (0x10, 2), (0x20, 4), (0x40, 8), (0x80, 16)):
            frame = pb.RawCanFrame(can_id=0x412, observed=True, age_ms=0, data=bytes([0, 0, 0, 0, 0, 0, byte, 0]))
            signal = next(m for m in decoder.decode([frame]).measurements if m.signal_name == 'DOORS_STATUS')
            self.assertEqual(mask, signal.value)

    def test_light_signals_decode_as_valid(self):
        decoder = DbcRawDecoder()
        def read(can_id, data, name):
            frame = pb.RawCanFrame(can_id=can_id, observed=True, age_ms=0, data=bytes(data))
            signal = next(m for m in decoder.decode([frame]).measurements if m.signal_name == name)
            self.assertEqual(pb.QUALITY_VALID, signal.quality, name)
            return signal.value
        self.assertEqual(1, read(0x612, [0, 0b010, 0, 0, 0, 0, 0, 0], 'ETAT_FEUX_CROIST'))
        self.assertEqual(1, read(0x612, [0, 0b100, 0, 0, 0, 0, 0, 0], 'ETAT_FEUX_ROUTE'))
        self.assertEqual(0, read(0x612, [0, 0b100, 0, 0, 0, 0, 0, 0], 'ETAT_FEUX_CROIST'))
        self.assertEqual(0, read(0x412, [0, 0, 0, 0, 0, 0, 0, 0], 'P013_MainBrake'))
        self.assertEqual(1, read(0x412, [0b100000, 0, 0, 0, 0, 0, 0, 0], 'P013_MainBrake'))
        for code, value in ((0, 0), (1, 0x10), (2, 0x20), (3, 0x30)):
            self.assertEqual(code, read(0x452, [value, 0, 0, 0, 0, 0], 'TURN_SIGNAL_STATUS'))

    def test_lane_frames_read_the_logged_values(self):
        # Frames taken from the repo's CAN logs.
        decoder = DbcRawDecoder()
        def read(can_id, data):
            frame = pb.RawCanFrame(can_id=can_id, observed=True, age_ms=0, data=bytes.fromhex(data))
            return {m.signal_name: m for m in decoder.decode([frame]).measurements}
        left = read(0x42B, '0001009c01d516a0')
        self.assertAlmostEqual(1.44, left['DISTANCE_TO_LEFT_LINE'].value, places=3)
        self.assertEqual(pb.QUALITY_VALID, left['DISTANCE_TO_LEFT_LINE'].quality)
        self.assertEqual(2, left['LEFT_LINE_TYPE'].value)
        self.assertEqual(1, left['LEFT_LINE_VALIDITY_LKA'].value)
        right = read(0x44B, '000100800163e9a0')
        self.assertLess(right['DISTANCE_TO_RIGHT_LINE'].value, 0)
        self.assertAlmostEqual(-1.44, right['DISTANCE_TO_RIGHT_LINE'].value, places=3)
        self.assertEqual(1, right['RIGHT_LINE_TYPE'].value)
        secondary = read(0x40B, '4b5fe10000000000')
        self.assertAlmostEqual(4.8, secondary['SECONDARY_LEFT_LINE_DISTANCE'].value, places=1)
        self.assertEqual(1, secondary['SECONDARY_LEFT_LINE_LKA_STATUS'].value)

    def test_no_line_default_is_not_a_valid_distance(self):
        decoder = DbcRawDecoder()
        frame = pb.RawCanFrame(can_id=0x42B, observed=True, age_ms=0, data=bytes.fromhex('7ffe7ffe7fe07f80'))
        found = {m.signal_name: m for m in decoder.decode([frame]).measurements}
        self.assertEqual(pb.QUALITY_OUT_OF_RANGE, found['DISTANCE_TO_LEFT_LINE'].quality)
        self.assertEqual(0, found['LEFT_LINE_VALIDITY_LKA'].value)


if __name__ == '__main__':
    unittest.main()


class LaneShapeFramesTests(unittest.TestCase):
    """Curvature, curvature derivative and heading of 0x42B/0x44B, on real frames of boot 10818081212844440399 (3/11)."""
    CASES = (
        # can id, payload, curvature 1/m, derivative 1/m2, heading deg (expected from an independent extraction of the bits)
        (0x42B, '0d161d8803430e40', 0.0067, 3.024e-05, 0.78), (0x42B, 'f1282c910eb13e20', -0.0076, 4.5636e-05, 3.525),
        (0x42B, 'ffd3fc2c0c911e60', -9e-05, -3.92e-06, 3.015), (0x44B, '0d2ff781fd73dda0', 0.00675, -8.7e-06, -0.615),
        (0x44B, 'f45d0a91ed25da60', -0.005958, 1.082e-05, -4.53), (0x44B, 'ffb307720591d7e0', -0.000154, 7.624e-06, 1.335),
    )

    def decode(self, can_id, data):
        from backend.ingest.dbc_decoder import DbcRawDecoder
        frame = pb.RawCanFrame(can_id=can_id, observed=True, age_ms=0, data=bytes.fromhex(data))
        return {m.signal_name: m for m in DbcRawDecoder().decode([frame]).measurements}

    def test_real_frames(self):
        for can_id, data, curvature, derivative, heading in self.CASES:
            side = 'LEFT' if can_id == 0x42B else 'RIGHT'
            found = self.decode(can_id, data)
            self.assertAlmostEqual(found[f'{side}_LINE_ESTIMATED_CURVATURE'].value, curvature, places=6, msg=data)
            self.assertAlmostEqual(found[f'{side}_LINE_CURVATURE_DERIVATIVE'].value, derivative, places=9, msg=data)
            self.assertAlmostEqual(found[f'{side}_LINE_HEADING_ANGLE'].value, heading, places=3, msg=data)
            for name in ('ESTIMATED_CURVATURE', 'CURVATURE_DERIVATIVE', 'HEADING_ANGLE'):
                self.assertEqual(pb.QUALITY_VALID, found[f'{side}_LINE_{name}'].quality, msg=f'{data} {name}')

    def test_no_line_default_is_never_a_valid_shape(self):
        for can_id in (0x42B, 0x44B):
            side = 'LEFT' if can_id == 0x42B else 'RIGHT'
            found = self.decode(can_id, '7ffe7ffe7fe07f80')
            for name in ('ESTIMATED_CURVATURE', 'CURVATURE_DERIVATIVE', 'HEADING_ANGLE'):
                self.assertEqual(pb.QUALITY_OUT_OF_RANGE, found[f'{side}_LINE_{name}'].quality, msg=name)
            invalid = self.decode(can_id, '7fff7fff7ff07f80')   # the documented "invalid" codes 0x7FFF / 0x7FF
            for name in ('ESTIMATED_CURVATURE', 'CURVATURE_DERIVATIVE', 'HEADING_ANGLE'):
                self.assertEqual(pb.QUALITY_OUT_OF_RANGE, invalid[f'{side}_LINE_{name}'].quality, msg=name)


class ReverseAndSteeringTests(unittest.TestCase):
    """REVERSE_STATUS (0x572 bit 1.1) and STEERING_WHEEL_ANGLE (0x305), on real frames of boot 10818081212844440399."""

    def decode(self, can_id, data):
        frame = pb.RawCanFrame(can_id=can_id, observed=True, age_ms=0, data=bytes.fromhex(data))
        return {m.signal_name: m for m in DbcRawDecoder().decode([frame]).measurements}

    def test_reverse_status_and_the_other_bits_of_the_byte(self):
        engaged = self.decode(0x572, '9a80782001000000')
        free = self.decode(0x572, '9880786001000000')
        self.assertEqual(1, engaged['REVERSE_STATUS'].value)
        self.assertEqual(0, free['REVERSE_STATUS'].value)
        self.assertEqual(pb.QUALITY_VALID, engaged['REVERSE_STATUS'].quality)
        # the seat belt fields of the same byte are untouched by the new bit
        self.assertEqual((engaged['DRIVER_SEATBELT'].value, engaged['PASSENGER_SEATBELT'].value), (free['DRIVER_SEATBELT'].value, free['PASSENGER_SEATBELT'].value))

    def test_reverse_status_equals_the_reverse_gear_bit_of_0x412(self):
        # On the boot both are set in exactly the same frames: flip the same snapshot's two bytes.
        for bit in (0, 1):
            r = self.decode(0x572, bytes([0x98 | (bit << 1)]).hex() + '80786001000000')
            g = self.decode(0x412, bytes([bit << 2]).hex() + '0000000000000000'[2:])
            self.assertEqual(r['REVERSE_STATUS'].value, g['P103_Com_bRevGear'].value)

    def test_steering_angle_full_lock_and_invalid_code(self):
        for data, expected in (('13d70087700030', 507.9), ('ec500d07490d30', -504.0), ('00000087870030', 0.0)):
            found = self.decode(0x305, data)
            self.assertAlmostEqual(expected, found['ANGLE'].value, places=1, msg=data)
            self.assertEqual(pb.QUALITY_VALID, found['ANGLE'].quality, msg=data)
        invalid = self.decode(0x305, '7fff0087870030')   # documented invalid code 0x7FFF = 3276.7 deg
        self.assertEqual(pb.QUALITY_OUT_OF_RANGE, invalid['ANGLE'].quality)
