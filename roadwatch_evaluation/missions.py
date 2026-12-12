"""Fixed-clock mission scenarios using the normal command, read, and projection paths."""
import json
from pathlib import Path
from types import SimpleNamespace

from agent_runtime.knowledge import projection
from evidence_store import EvidenceStore
from roadwatch_config import load
from roadwatch_missions.service import Missions
from robot_gateway import Capture, RobotConfig

from .common import dataset, fixture

START = '2026-02-01T12:00:00.000Z'
CURRENT = '2026-02-10T12:00:00.000Z'
LATER = '2026-02-15T12:00:00.000Z'
KEY = 'P02-LIN'


class Scenario:
    def __init__(self, root, image=None):
        self.now = START
        self.root = Path(root)
        self.store = EvidenceStore(self.root / 'evidence')
        self.config = RobotConfig(source='mock')
        self.image = image or fixture(next(c for c in dataset('visual')['cases'] if c['image'].endswith('/tile.jpg')))
        self.settings = load(self.root, {}, {'storage.swarm_dir': 'swarm'})
        self.service = Missions(self.store, self.settings, self, clock=lambda: self.now)
        self.count = 0
        self.mid = None
        self.revision = 0

    def capture(self):
        return Capture('image/jpeg', self.image, self.now, self.now, '/synthetic')

    def send(self, resource, **body):
        self.count += 1
        self.last = (resource, None if resource in ('create', 'follow-ups') else self.mid,
                     dict(action_id=str(self.count), expected_revision=self.revision, **body))
        result = self.service.mutate(*self.last)
        self.revision, self.mid = result['revision'], result['mission_id']
        return result

    def start(self, *keys, mode='exercise', links=()):
        self.revision = 0
        self.send('create', mode=mode, title='演练巡检', follow_up_ids=list(links),
                  targets=[dict(target_id=k, requirement='目视检查') for k in keys or (KEY,)])
        return self.send('actions', action='activate')

    def observe(self, key=KEY, category='lining_crack', **extra):
        return self.send('observations', target_id=key, category=category, result='abnormal' if category else 'normal',
                         note='private inspection note', observed_at=extra.pop('observed_at', self.now), **extra)

    def abnormal(self, key=KEY):
        eid = self.send('captures', target_id=key)['evidence_id']
        oid = self.observe(key, evidence_ids=[eid])['observation_id']
        return self.send('incidents', observation_id=oid, evidence_id=eid, risk_level='low')


def rejected(fn):
    try:
        fn()
    except ValueError:
        return True
    return False


def check(s, mode):
    if mode == 'three_of_four':
        s.start(KEY, 'P03', 'P04', 'P01')
        s.observe('P01', None)
        first, second = s.abnormal(), s.abnormal('P03')
        return first['event_id'] != second['event_id'] and second['coverage'] == dict(covered=3, planned=4, missed=1)
    if mode == 'demo':
        return rejected(lambda: s.start('P04-ROOM', mode='field'))
    if mode == 'field':
        s.start(mode='field')
        return rejected(lambda: s.send('captures', target_id=KEY))
    if mode in ('mode','asset','late','future','other','recurring','expired'):
        if mode == 'expired':
            s.now = '2025-12-01T12:00:00.000Z'
        key = 'P02-ARCH' if mode == 'asset' else KEY
        s.start(key, mode='field' if mode == 'mode' else 'exercise')
        if mode in ('late','future'):
            s.now = LATER
        category = 'other' if mode == 'other' else 'lining_crack'
        s.observe(key, category, observed_at=START if mode == 'late' else s.now)
        s.now = LATER
        s.start()
        s.observe(category=category, observed_at=CURRENT)
        history = s.service.read(s.mid, 'history', target_id=KEY)
        rec = history['recurrence']
        if mode == 'other':
            return rec is None and len(history['observations']) == 1
        if mode == 'recurring':
            return (rec['recurring'] and rec['dates'] == [START[:10], CURRENT[:10]]
                    and rec['occurrences'] == rec['distinct_missions'] == 2)
        return not rec['recurring'] and (len(history['observations']) == int(mode == 'expired'))
    s.start()
    if mode == 'unplanned':
        return s.observe('P05')['coverage']['covered'] == 0
    if mode in ('repeat', 'correction'):
        prior = s.observe()['observation_id']
        s.observe(category=None, **({'supersedes': prior} if mode == 'correction' else {}))
        detail = s.service.read(s.mid)
        return (detail['coverage']['covered'] == 1 and len(detail['observations']) == 2
                and bool(detail['observations'][0]['superseded_by']) == (mode == 'correction'))
    if mode == 'foreign':
        ref = s.send('captures', target_id=KEY)['evidence_id']
        return rejected(lambda: s.observe('P01', evidence_ids=[ref]))
    if mode in ('gap', 'carry', 'review', 'wrong'):
        mid = s.mid
        s.send('actions', action='close', reason='通道暂不可达')
        snapshot = s.service.read(mid, 'report')
        fid = snapshot['snapshot']['follow_ups'][0]['follow_up_id']
        if mode == 'gap':
            return snapshot['snapshot']['missed_targets'] == [KEY]
        s.now = CURRENT
        s.start(links=[fid])
        if mode == 'carry':
            return s.service.read(s.mid)['follow_ups'][0]['follow_up_id'] == fid and len(
                s.service.read(resource='follow-ups')['follow_ups']) == 1
        oid = s.observe('P05' if mode == 'wrong' else KEY, None)['observation_id']
        refused = rejected(lambda: s.send('follow-ups', mission_id=s.mid, action='review', follow_up_id=fid,
                                          observation_id=oid, outcome='已复查'))
        return (refused == (mode == 'wrong') and s.service.read(mid, 'report') == snapshot and
                bool(s.service.read(resource='follow-ups')['follow_ups']) == refused)
    first = s.abnormal()
    if mode == 'duplicate':
        return s.service.mutate(*s.last) == first and len(s.service.read(s.mid)['incidents']) == 1
    if mode == 'hidden':
        return (not s.store.list(10, 0) and not s.store.events() and not s.store.event_page(0, 1)[0]
                and not s.store.get(first['evidence_id'], authorized=False))
    s.now = CURRENT
    s.start()
    second = s.abnormal()
    if mode in ('identical', 'changed'):
        if mode == 'changed':
            path = s.store.root / s.store.get(first['evidence_id'])['file_path']
            path.write_bytes(b'X' + s.image[1:])
        pair = s.service.read(s.mid, 'history', target_id=KEY, current_evidence_id=second['evidence_id'],
                              previous_evidence_id=first['evidence_id'])['comparison']
        if mode == 'changed':
            return pair['identical'] is None and pair['previous']['integrity'] == 'integrity_failed'
        return pair['identical'] and pair['previous']['source_capture_time'] is None
    if mode not in ('disabled', 'untrusted', 'authorized'):
        raise ValueError('Unknown mission scenario')
    from roadwatch_missions.history import agent_history
    from roadwatch_missions.store import binding
    with s.store._db() as db:
        bound = binding(db, second['event_id'])
    state = dict(mission_binding=bound, incident_id=second['event_id'], evidence_id=second['evidence_id'],
                 robot_id=s.config.robot_id, fixture=True, location=KEY)
    settings = load(s.root, {}, {'model.base_url': 'https://example.invalid',
                                 'model.trusted_base_url': '' if mode == 'untrusted' else 'https://example.invalid',
                                 'privacy.allow_operational_history': mode != 'disabled'})
    service = SimpleNamespace(evidence=s.store, settings=settings, path=s.service.operations)
    data = agent_history(service, state)
    outcome = dict(tool='mission.history', outcome='success', data=data)
    state['messages'] = [dict(sender='sense', recipient='analysis', incident_id=second['event_id'], id='test',
                              kind='evidence_bundle', payload={'operational_result': outcome}, text='历史')]
    with projection(service, state, dict(operational_results=[outcome], nested=[outcome, data],
                                         latest_message=state['messages'][0]['payload'])) as safe:
        wire = json.dumps(safe)
        return (data['recurrence']['recurring'] and ('distinct_missions' in wire) == (mode == 'authorized')
                and first['mission_id'] not in wire and 'private' not in wire and not safe['nested'])


def run_case(case, folder):
    passed = bool(check(Scenario(folder), case['scenario']))
    return dict(status='executed', passed=passed, check=case['check'])
