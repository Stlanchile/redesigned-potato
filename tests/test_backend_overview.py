"""Exercise-only reconciliation against the same individual reads as fusion01."""

import json
from collections import Counter
from datetime import datetime
from unittest import TestCase
from unittest.mock import patch
from zoneinfo import ZoneInfo

from backend_next_support import TERMINAL, Scene, uid

from roadwatch_time import utc_now


def compare(case, seat):
    payload = seat.call('overview')
    ids = [row['mission_id'] for row in seat.call('/api/missions')['missions'] if row['mode'] == 'exercise']
    missions = [seat.call('/api/missions/' + mid) for mid in ids]
    orders = seat.call('/api/work-orders?limit=100')
    inbox = seat.call('/api/notifications?limit=5')
    follow = seat.call('/api/missions/follow-ups')['follow_ups']
    photos = [p for m in missions for p in m['evidence'] if p['purpose'] == 'observation']
    abnormal = [
        o for m in missions for o in m['observations'] if o['result'] == 'abnormal' and not o['superseded_by']
    ]
    events = [i for m in missions for i in m['incidents']]
    case.assertEqual(payload['mission_ids'], sorted(ids))
    case.assertEqual(payload['missions']['active'], sum(m['status'] == 'active' for m in missions))
    case.assertEqual(payload['originals'], len(photos))
    case.assertEqual(payload['abnormal_observations'], len(abnormal))
    case.assertEqual(payload['incidents'], len(events))
    case.assertEqual(payload['follow_ups'], sum(f['mode'] == 'exercise' for f in follow))
    case.assertEqual(payload['orders']['total'], orders['total'])
    case.assertEqual(payload['orders']['pending'], orders['pending_count'])
    case.assertEqual(payload['orders']['unread'], inbox['unread_count'])
    case.assertEqual(payload['orders']['resolved'], sum(o['status'] == 'resolved' for o in orders['items']))
    case.assertEqual(payload['points']['count'], sum(m['coverage']['covered'] for m in missions))
    case.assertEqual(payload['points']['total'], sum(m['coverage']['planned'] for m in missions))

    def local(timestamp):
        return datetime.fromisoformat(timestamp).astimezone(ZoneInfo('Asia/Shanghai')).date().isoformat()

    today = [m for m in missions if local(m['created_at']) == local(payload['as_of'])]
    for status in ('active', 'closed', 'planned', 'cancelled'):
        case.assertEqual(payload['today'][status], sum(m['status'] == status for m in today))
    report_days = Counter(local(i['reported_at']) for i in events)
    order_days = Counter(local(i['created_at']) for i in orders['items'])
    case.assertEqual(payload['trends']['7'], payload['trends']['30'][-7:])
    for day in payload['trends']['30']:
        case.assertEqual(day['reports'], report_days[day['day']])
        case.assertEqual(day['orders'], order_days[day['day']])
    return payload


class Overview(TestCase):
    def test_B11(self):
        scene = Scene(self)
        a, b = scene.a, scene.b
        empty = compare(self, a)
        self.assertEqual(empty['missions']['total'], 0)
        self.assertIsNone(empty['points']['ratio'])
        self.assertIsNone(empty['orders']['acceptance']['ratio'])
        self.assertIsNone(empty['distance_m'])
        self.assertIsNone(empty['position'])
        self.assertEqual(empty['telemetry']['channels'], {})
        a.call('overview?timezone=Invalid', status=400)
        a.call('overview?from=2025-01-01T00:00:00Z&to=2024-12-31T23:00:00Z', status=400)
        rounds = []
        for when in ('2024-06-01T15:59:59.000Z', '2024-06-01T16:00:00.000Z'):
            with patch('roadwatch_app.candidate.utc_now', return_value=when):
                plan = a.plan(start=when)
                rounds.append(a.post('schedule', 1, id=plan['id'])['instances'][0]['mission_id'])
        first, second = rounds
        for mid in rounds:
            a.mission(mid, 'activate')
            b.mission(
                mid,
                resource='observations',
                observed_at=utc_now(),
                target_id='EX-CRACK',
                result='abnormal',
                category='lining_crack',
                evidence_ids=[],
                note='同类复检',
            )
        a.bind(first)
        scene.send(first)
        a.call(
            '/api/missions',
            dict(
                title='现场文字',
                mode='field',
                action_id=uid(),
                expected_revision=0,
                targets=[dict(target_id='P03', requirement='不属于演练')],
            ),
            201,
        )
        a.call(
            '/api/work-orders',
            dict(title='无关联', owner_role='演练席', requirements='单独处理', action_id=uid()),
            201,
        )
        a.call('/api/devices')  # unrelated, lazily seeded legacy single event
        from urllib.parse import urlencode

        query = 'overview?to=2024-06-02T16:00:00Z'
        all_rows = a.call(query)
        self.assertEqual(all_rows['missions']['total'], 2)
        self.assertEqual(len(all_rows['recurring_observations']), 1)
        self.assertEqual(all_rows['orders']['total'], 0)
        self.assertEqual(all_rows['incidents'], 0)
        self.assertEqual([r['missions'] for r in all_rows['trends']['7'][-2:]], [1, 1])
        self.assertEqual([r['missions'] for r in b.call(query + '&timezone=UTC')['trends']['7'][-2:]], [2, 0])
        self.assertEqual(b.call('overview?from=2024-06-01T16:00:00Z')['mission_ids'], [second])
        self.assertEqual(b.call('overview?tunnel_id=TUANSHAN')['mission_ids'], [])
        self.assertEqual(b.call('overview?terminal_id=TRON1-SIM&tunnel_id=EXERCISE-ONLY')['missions']['total'], 2)
        self.assertEqual(a.call('overview?mission_id=' + first)['mission_ids'], [first])
        self.assertEqual(a.call('overview?source_id=' + TERMINAL)['mission_ids'], [first])
        self.assertEqual(b.call('overview?source_id=unknown')['telemetry']['channels'], {})
        self.assertEqual(a.call('overview?mission_id=' + first)['telemetry']['link'], 'connected')
        self.assertIsNone(a.call('overview?mission_id=' + second)['telemetry']['link'])
        data = dict(
            map_version='exercise-five-v1',
            frame='local',
            poses=[dict(at='2024-06-01T16:00:00Z', x_m=0, y_m=0), dict(at=utc_now(), x_m=3, y_m=4)],
        )
        track = a.upload(
            second, 'EX-ROAD', 'track', 'track.json', json.dumps(data).encode(), source_id='test-track'
        )
        scene.restart()
        for seat in (scene.a, scene.b):
            totals = seat.call('overview?' + urlencode({'source_id': 'test-track'}))
            self.assertEqual(totals['mission_ids'], [second])
            self.assertIsNone(totals['distance_m'])
            self.assertEqual(totals['historical_tracks'][0]['preview']['path_length_m'], 5)
            self.assertEqual(json.loads(seat.call(track['download_url'], raw=True)), data)
