"""Merge of the physical trips that share the same boot (WI-136, ADR-0114).

A stop of 15 minutes or an ignition-off closes a physical trip, but the ESP can stay on (same `boot_id`): the pieces are one outing split in
two. This module finds those trips and merges them with the ordinary, audited and undoable `merge` operation of the trip history (preview then
apply, one operation per merged trip). Raw data is never touched."""
import logging

log = logging.getLogger('wave.trip_boot_merge')

MAX_GROUPS = 200
MAX_GAP_MINUTES = 7 * 24 * 60


def _eligible(trip):
    return (trip['state'] != 'IN_PROGRESS' and trip['merged_into'] is None and trip['management']['status'] == 'active' and trip['segments'])


def _span(trip, boot):
    """(first start, last end) in microseconds of the segments of a trip inside one boot (the boot clock is shared by the trips)."""
    parts = [(int(s['start_us']), int(s['end_us'])) for s in trip['segments'] if s['boot_id'] == boot]
    return (min(a for a, _ in parts), max(b for _, b in parts)) if parts else None


def _gap_s(before, after):
    """Seconds between the end of one trip and the start of the next on a boot they share (None if they share none)."""
    shared = {s['boot_id'] for s in before['segments']} & {s['boot_id'] for s in after['segments']}
    gaps = []
    for boot in sorted(shared):
        a, b = _span(before, boot), _span(after, boot)
        gaps.append((b[0] - a[1]) / 1e6)
    return min(gaps) if gaps else None


def build_plan(trips, max_gap_minutes=None):
    """Groups of trips to merge. `trips`: snapshots of one device ({id: trip}). Trips are chained in time order: a trip joins the group of the
    previous one when they share a boot and, if a limit is given, the stop between them is not longer than `max_gap_minutes`."""
    if max_gap_minutes is not None and not 0 <= max_gap_minutes <= MAX_GAP_MINUTES:
        raise ValueError(f'max_gap_minutes must be 0..{MAX_GAP_MINUTES}')
    eligible = sorted((t for t in trips.values() if _eligible(t)), key=lambda t: (t['created_at_ms'], t['id']))
    by_boot = {}
    for trip in eligible:
        for boot in {s['boot_id'] for s in trip['segments']}:
            by_boot.setdefault(boot, []).append(trip)
    groups, assigned = [], set()
    for trip in eligible:
        if trip['id'] in assigned:
            continue
        chain, last = [trip], trip
        assigned.add(trip['id'])
        while True:
            boots = {s['boot_id'] for s in last['segments']}
            following = next((t for t in eligible if t['id'] not in assigned and (t['created_at_ms'], t['id']) > (last['created_at_ms'], last['id'])
                              and boots & {s['boot_id'] for s in t['segments']}), None)
            if following is None:
                break
            gap = _gap_s(last, following)
            if max_gap_minutes is not None and gap is not None and gap > max_gap_minutes * 60:
                break
            chain.append(following)
            assigned.add(following['id'])
            last = following
        if len(chain) > 1:
            groups.append(chain)
    result = []
    for chain in groups[:MAX_GROUPS]:
        items = []
        for index, trip in enumerate(chain):
            items.append({'trip_id': trip['id'], 'name': trip['name'], 'start_ms': trip['created_at_ms'], 'state': trip['state'],
                          'boots': sorted({s['boot_id'] for s in trip['segments']}),
                          'gap_before_s': None if index == 0 else _gap_s(chain[index - 1], trip)})
        result.append({'target_id': chain[0]['id'], 'source_ids': [t['id'] for t in chain[1:]], 'trips': items,
                       'longest_gap_s': max([i['gap_before_s'] for i in items[1:] if i['gap_before_s'] is not None], default=None)})
    return {'groups': result, 'truncated': len(groups) > MAX_GROUPS, 'max_gap_minutes': max_gap_minutes}


class BootMerge:
    def __init__(self, history):
        self.history = history

    def plan(self, device, max_gap_minutes=None):
        with self.history.storage.reader() as c:
            trips = self.history.snapshots(c, device)
        return {'device_id': device, **build_plan(trips, max_gap_minutes)}

    def apply(self, device, target_ids=None, max_gap_minutes=None):
        """Merge the groups of the current plan (only the ones whose target is in `target_ids`, if given). One audited operation per
        merged trip; an error stops that group and is reported, the others go on."""
        h = self.history
        wanted = None if target_ids is None else {str(t) for t in target_ids}
        done, errors = [], []
        for group in self.plan(device, max_gap_minutes)['groups']:
            if wanted is not None and str(group['target_id']) not in wanted:
                continue
            merged = []
            try:
                for source in group['source_ids']:
                    with h.storage.reader() as c:
                        trips = h.snapshots(c, device)
                    target, origin = trips[str(group['target_id'])], trips[str(source)]
                    preview = h.preview(device, {'operation': 'merge', 'trip_id': group['target_id'], 'expected_version': h.etag(target),
                                                 'source_trip_id': source, 'source_expected_version': h.etag(origin)})
                    outcome = h.apply(device, preview['preview_token'])
                    merged.append({'source_id': source, 'operation_id': outcome.get('operation_id')})
            except (ValueError, KeyError) as exc:
                log.warning('boot merge of trip %s stopped: %s', group['target_id'], exc)
                errors.append({'target_id': group['target_id'], 'message': str(exc)})
            if merged:
                done.append({'target_id': group['target_id'], 'merged': merged})
        return {'device_id': device, 'groups_merged': len(done), 'trips_merged': sum(len(g['merged']) for g in done), 'groups': done, 'errors': errors}
