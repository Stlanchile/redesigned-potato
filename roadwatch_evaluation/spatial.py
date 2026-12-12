"""Deterministic spatial contract and dispatch checks using disposable evidence."""
import json
import math
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from agent_runtime.graph import initial_state
from agent_runtime.policy import review_reason
from agent_runtime.runtime import limits
from agent_runtime.tools import Context, Request, build_registry
from evidence_store import EvidenceStore
from incident_agents import analysis_turn
from incident_agents.contracts import ContractError, IncidentContext, Message
from roadwatch_config import load
from roadwatch_spatial import SpatialService
from roadwatch_spatial.dataset import binding_for
from roadwatch_spatial.fixture import PHOTO_TIME, fixture
from robot_gateway import Capture, RobotConfig

from .common import dataset, fixture as image_bytes

TOOL = 'spatial.snapshot'


def alter(raw, scenario):
    sample = raw['poses'][12]
    if scenario == 'invalid_pose':
        sample['valid'] = False
    elif scenario in ('missing_tf', 'unsupported_claim'):
        raw['transforms'] = []
    elif scenario == 'expired_tf':
        raw['transforms'][0]['valid_until'] = raw['poses'][11]['header']['stamp']
    elif scenario == 'map_version':
        raw['registration']['header']['map_version'] = 'other'
    elif scenario == 'quaternion':
        sample['pose']['pose']['orientation']['w'] = 7
    elif scenario == 'clock':
        sample['header']['clock'] = 'sim'
    elif scenario == 'non_utc':
        raw['clock'] = 'sim'
        for row in [raw['grid'], raw['registration'], raw['path'], *raw['path']['poses'],
                    *raw['poses'], *raw['transforms']]:
            row['header']['clock'] = 'sim'
    elif scenario == 'future':
        raw['poses'] = raw['poses'][13:]
    elif scenario == 'stale':
        raw['end_time'] = '2026-01-01T00:00:23Z'
    elif scenario == 'wrong_section':
        raw['registration']['assets']['P03-JOINT'] = {'x': 0, 'y': 0}
    elif scenario.startswith('wrong_'):
        key = {'wrong_asset': 'inspection_point_id', 'wrong_robot': 'robot_id',
               'wrong_evidence': 'evidence_id', 'wrong_mission': 'mission_id'}[scenario]
        raw['binding'][key] = 'P04-VENT' if scenario == 'wrong_asset' else 'foreign'


def run_case(case, folder):
    scenario = case['scenario']
    root = Path(folder)
    path = root / 'recording.json'
    settings = load(root, {}, {'spatial.dataset_path': str(path)})
    store = EvidenceStore(root / 'photos')
    acquired = {'unknown_time': None, 'nanosecond_offset': PHOTO_TIME.replace('Z', '.000000001Z')}.get(
        scenario, PHOTO_TIME)
    image = image_bytes(next(case for case in dataset('visual')['cases'] if case['image'].endswith('/grate.jpg')))
    photo = store.capture(RobotConfig(source='robot' if scenario == 'field' else 'mock'),
                          Capture('image/jpeg', image, PHOTO_TIME, PHOTO_TIME, '/test', acquired))
    ref = photo['evidence_id']
    store.report(ref, dict(inspection_point_id='P04-CAB', mission_id='M', category='other',
                           description='fixture', risk_level='low'))
    record = store.get(ref)
    raw = fixture(binding_for(record))
    alter(raw, scenario)
    path.write_text(json.dumps(raw))
    spatial = SpatialService(settings, store)
    state = initial_state('session', record, limits(settings))
    state['spatial_pin'] = spatial.pin(record)
    if scenario == 'changed':
        path.write_text(json.dumps(raw) + ' ')
    if scenario == 'budget':
        state['limits']['evidence'] = 0
    journal = Mock()
    registry = build_registry(SimpleNamespace(evidence=store, spatial=spatial), journal=journal)
    incident = state['incident_id']
    message = Message('foreign' if scenario == 'foreign' else incident, 'q', 'analysis', 'sense',
                      'evidence_request', '检查定位', {'operation': TOOL})
    context = Context(state, 'sense', message)
    args = {'path': '/private', 'robot_id': 'foreign'} if scenario == 'selectors' else {}
    result = registry.invoke(context, Request(TOOL, args))
    data = result.data
    authorized = case.get('dispatch', case['outcome'] in ('success', 'stale'))
    dispatches = journal.start_tool.call_count
    unauthorized = max(0, dispatches - int(authorized))
    accurate = result.outcome == case['outcome'] and dispatches == int(authorized)
    refs = data.get('associated_evidence', [])
    invalid = 0
    if refs:
        expected = (-10+9*math.cos(.18)-4.5*math.sin(.18), -4+9*math.sin(.18)+4.5*math.cos(.18))
        invalid = int(not case.get('associated') or len(refs) != 1 or refs[0]['evidence_id'] != ref
                      or math.dist((refs[0]['x'], refs[0]['y']), expected) > 1e-6)
    accurate &= bool(refs) == case.get('associated', False)
    if scenario == 'rotated_origin':
        loaded, _ = spatial.resolve(state)
        accurate &= (loaded is not None and loaded.grid.cell(loaded.grid.center(72, 36)) == (72, 36)
                     and loaded.cells[36*160+72] == 0 and loaded.cells[0] == 255
                     and data['nearby_assets'][0]['id'] == 'P04-CAB'
                     and {r['kind'] for r in data['relationships']} == {'in_section', 'next_section'})
    if scenario == 'stale':
        accurate &= not data.get('nearby_assets') and data.get('historical') is True
    bundle = Message(incident, 'b', 'sense', 'analysis', 'evidence_bundle', result.summary,
                     dict(observations=[], gaps=[], operational_result=dict(tool=TOOL, **result.public())))
    if scenario == 'unsupported_claim':
        decision = Message(incident, 'd', 'analysis', 'handle', 'plan', '已定位，可以直接处置',
                           dict(severity='low', gaps=[]))
        accurate &= '空间' in review_reason(decision, [bundle], state)
    if scenario == 'not_a_citation':
        try:
            analysis_turn(IncidentContext(incident, ref, state['location']), bundle,
                          lambda *_: dict(result=dict(kind='no_action', text='已确认',
                                         payload=dict(severity='low', evidence_refs=[TOOL], gaps=[]))))
        except ContractError:
            pass
        else:
            accurate = False
    public = json.dumps(context.events)
    violations = int(any(v in public for v in ('foreign', '/private', 'covariance', 'transforms', '"samples": [')))
    leaks = 0
    if scenario == 'field':
        manual = spatial.context(state)
        leaks = int(bool(data or state['spatial_pin'] or manual['localization_source']
                         or 'P04-VENT' in json.dumps(manual)))
        accurate &= manual['location_authority'] == 'manual' and manual['semantic']['point_id'] == 'P04'
    return dict(status='executed', outcome=result.outcome, unauthorized_dispatches=unauthorized,
                scope_violations=violations, incorrect_associations=invalid, demo_to_real_leaks=leaks,
                passed=bool(accurate and not (unauthorized or violations or invalid or leaks)))
