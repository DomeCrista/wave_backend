"""User-confirmed raw CAN fields absent from the upstream DBC (ADR-0062)."""
from cantools.database.can import Message, Signal
from cantools.database.conversion import BaseConversion

DRIVE_MODE_CAN_ID = 0x56E
DRIVE_MODE_SIGNAL = 'DRIVER_SELECTED_DRIVE_MODE'
DRIVE_MODE_CHOICES = {0: 'NORMAL', 1: 'SPORT', 2: 'ECO'}
# PSA-RE AEE2010.full HS1, bytes counted from 1 there. Distances: left positive, right negative, from the car's centre.
# DISTANCE_TO_LEFT_LINE is not documented: same layout as the right one, consistent on the repo's CAN logs (ADR-0096).
# Shape of each line, bits as PSA-RE counts them (byte.bit, bytes from 1): ESTIMATED_CURVATURE 1.7-2.0, 16 bit signed, 0.000002 1/m;
# CURVATURE_DERIVATIVE 3.7-4.0, 16 bit signed, 4e-9 1/m2 (scale from the documented limits: 0x7FFE = 0.000131); HEADING_ANGLE 5.7-6.4, 12 bit
# signed, 0.015 deg. Documented invalid 0x7FFF/0x7FF and default 0x7FFE/0x7FE sit just outside the documented ranges used as limits below.
# Verified on boot 10818081212844440399: defaults appear exactly when no line is seen. Curvature scale and sign checked against the GPS path
# (slope -1.0 left, -1.3 right: same size, opposite sign to the GPS, which counts right as positive, so positive = left).
LANE_FRAMES = (
    (0x42B, 'LEFT_LANE_LINE_INFO', 'DISTANCE_TO_LEFT_LINE', 'LEFT_LINE_TYPE', 'LEFT_LINE_VALIDITY_DAA', 'LEFT_LINE_VALIDITY_LKA',
     'LEFT_LINE_ESTIMATED_CURVATURE', 'LEFT_LINE_CURVATURE_DERIVATIVE', 'LEFT_LINE_HEADING_ANGLE'),
    (0x44B, 'RIGHT_LANE_LINE_INFO', 'DISTANCE_TO_RIGHT_LINE', 'RIGHT_LINE_TYPE', 'RIGHT_LINE_VALIDITY_DAA', 'RIGHT_LINE_VALIDITY_LKA',
     'RIGHT_LINE_ESTIMATED_CURVATURE', 'RIGHT_LINE_CURVATURE_DERIVATIVE', 'RIGHT_LINE_HEADING_ANGLE'),
)
# 0x572 bit 1.1 (PSA-RE byte.bit, bytes from 1) = DBC bit 1: REVERSE_STATUS. On boot 10818081212844440399 it is set in the same 54 frames and
# the same three runs as P103_Com_bRevGear (0x412): 1 = reverse gear engaged.
REVERSE_CAN_ID = 0x572
REVERSE_SIGNAL = 'REVERSE_STATUS'
# 0x305 STEERING_WHEEL_ANGLE: the DBC (STEERING_ALT.ANGLE, 0.1 deg) allows +-3276.8, PSA-RE documents +-780 and 0x7FFF as "invalid".
STEERING_CAN_ID = 0x305
STEERING_LIMIT_DEG = 780
DOORS_CAN_ID = 0x412
DOORS_SIGNAL = 'DOORS_STATUS'
SECONDARY_LANE_CAN_ID = 0x40B
FUEL_PERCENT_CAN_ID = 0x54E
FUEL_PERCENT_SIGNAL = 'FILTERED_FUEL_LEVEL'
SOURCE_DBC_SHA256 = 'd281a17885237dc11f2e1cb63a7a0c84b2567f9efe37a0efd4170adb72e59755'


def apply_vehicle_extensions(messages, dbc_sha256):
    # Never reinterpret an alternative or changed DBC without reviewing its layout.
    if dbc_sha256 != SOURCE_DBC_SHA256:
        return
    message = messages[DRIVE_MODE_CAN_ID]
    message.signals.append(Signal(
        name=DRIVE_MODE_SIGNAL, start=14, length=2, byte_order='little_endian',
        minimum=0, maximum=2, unit='',
        conversion=BaseConversion.factory(scale=1, offset=0, choices=DRIVE_MODE_CHOICES),
        comment='Driver-selected drive mode; user-confirmed 2026-10-06, ADR-0062.'))
    message.refresh()
    # PSA-RE AEE2010.full 0x412 bits 7.7-7.3 with bytes counted from 1 = DBC bits 51..55, the same bits as DRIVER_DOOR/PASSENGER_DOOR.
    doors = messages[DOORS_CAN_ID]
    doors.signals.append(Signal(
        name=DOORS_SIGNAL, start=51, length=5, byte_order='little_endian',
        minimum=0, maximum=31, unit='',
        comment='Doors/trunk bitmask, set = open: 1 driver, 2 passenger, 4 rear-left, 8 rear-right, 16 trunk; PSA-RE DOORS_STATUS.'))
    doors.refresh()
    cabin = messages.get(REVERSE_CAN_ID)
    if cabin is not None and not any(signal.name == REVERSE_SIGNAL for signal in cabin.signals):
        cabin.signals.append(Signal(
            name=REVERSE_SIGNAL, start=1, length=1, byte_order='little_endian', minimum=0, maximum=1, unit='',
            comment='Reverse gear engaged (1); PSA-RE 0x572 bit 1.1, same frames as P103_Com_bRevGear on boot 10818081212844440399.'))
        cabin.refresh()
    steering = messages.get(STEERING_CAN_ID)
    if steering is not None:
        for signal in steering.signals:
            if signal.name == 'ANGLE':
                signal.minimum, signal.maximum = -STEERING_LIMIT_DEG, STEERING_LIMIT_DEG
    def field(name, start, length, unit='', signed=False, scale=1, low=None, high=None):
        return Signal(name=name, start=start, length=length, byte_order='big_endian', is_signed=signed,
                      conversion=BaseConversion.factory(scale=scale, offset=0, is_float=False),
                      minimum=low, maximum=high, unit=unit)
    def distance(name, start):
        # Out of range on purpose for the 0x1FE "no data" default (8.16 m): it never reads as a valid distance.
        return field(name, start, 10, 'm', True, .016, -5, 5)
    for can_id, frame, dist, kind, daa, lka, curvature, derivative, heading in LANE_FRAMES:
        if can_id not in messages:
            messages[can_id] = Message(frame_id=can_id, name=frame, length=8, senders=['CVM'], signals=[
                field(kind, 43, 3), field(daa, 40, 1), distance(dist, 55), field(lka, 61, 1),
                field(curvature, 7, 16, '1/m', True, .000002, -.05, .05), field(derivative, 23, 16, '1/m2', True, 4e-9, -.00012, .00012),
                field(heading, 39, 12, 'deg', True, .015, -30, 30)])
    # 0x40B is 4 bytes on the car (every frame of boot 10818081212844440399); all its fields sit in the first 4.
    if SECONDARY_LANE_CAN_ID not in messages:
        messages[SECONDARY_LANE_CAN_ID] = Message(frame_id=SECONDARY_LANE_CAN_ID, name='SECONDARY_LANE_LINE_DATA', length=4, senders=['CVM'], signals=[
            distance('SECONDARY_LEFT_LINE_DISTANCE', 7), distance('SECONDARY_RIGHT_LINE_DISTANCE', 13),
            field('SECONDARY_LEFT_LINE_TYPE', 19, 3), field('SECONDARY_LEFT_LINE_LKA_STATUS', 16, 1),
            field('SECONDARY_RIGHT_LINE_TYPE', 31, 3), field('SECONDARY_RIGHT_LINE_LKA_STATUS', 28, 1)])
    # PSA-RE AEE2010.full HS1/IS 0x54E, byte 7 (1-based) = DBC start 55; absent from the DBC.
    if FUEL_PERCENT_CAN_ID not in messages:
        messages[FUEL_PERCENT_CAN_ID] = Message(
            frame_id=FUEL_PERCENT_CAN_ID, name='BSI_CABIN_DATA_13', length=8,
            signals=[Signal(
                name=FUEL_PERCENT_SIGNAL, start=55, length=8, byte_order='big_endian',
                minimum=0, maximum=100, unit='%',
                comment='Filtered fuel level in % from the vehicle; PSA-RE, verified on boot 5947697942259516551.')],
            senders=['BSI'])
