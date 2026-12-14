"""Only synthetic registrations have an adapter. No transport addresses."""
from typing import Protocol

from roadwatch_time import timestamp

from roadwatch_missions.store import VERSION
from roadwatch_spatial.catalog import ASSETS

ASSET = 'P04-SENSOR'
VALUES = ('off', 'amber', 'green')
SCENARIOS = ('success', 'refusal', 'timeout', 'ambiguous', 'mismatch', 'unavailable')


def registry():
    if ASSET not in ASSETS:
        raise ValueError('Missing simulation asset')
    for case in SCENARIOS:
        yield dict(device_id='sim-' + case, asset_id=ASSET, catalog_version=VERSION,
                   registration_revision=1, provenance='simulation', revision=1,
                   available=case != 'unavailable', hold=False, outstanding=None,
                   desired=None, reported=None, capability=dict(
                       action='set_indicator', parameters={'indicator': list(VALUES)},
                       expectation='indicator', requires_authorization=True))


class Adapter(Protocol):
    def execute(self, command: dict, clock) -> tuple[dict | None, dict | None]: ...


class Verifier(Protocol):
    def verify(self, command: dict, reading: dict, now: str) -> dict: ...


class Simulator:
    def execute(self, command, clock):
        case = command['device_id']
        if case == 'sim-ambiguous':
            return None, None
        ack = dict(command_id=command['command_id'], accepted=case != 'sim-refusal', at=clock())
        if not ack['accepted'] or case == 'sim-timeout':
            return ack, None
        value = command['desired']['indicator']
        if case == 'sim-mismatch':
            value = VALUES[(VALUES.index(value) + 1) % len(VALUES)]
        return ack, dict(command_id=command['command_id'], device_id=case, source='simulation',
                         quality='good', observed_at=clock(), state=dict(indicator=value))


class IndicatorVerifier:
    def verify(self, command, reading, now):
        state = reading.get('state')
        try:
            observed = timestamp(reading.get('observed_at'))
            fresh = timestamp(command['dispatched_at']) <= observed <= timestamp(now) < timestamp(command['deadline'])
        except (ValueError, OverflowError, OSError):
            fresh = False
        valid = (fresh and reading.get('command_id') == command['command_id']
                 and reading.get('device_id') == command['device_id']
                 and reading.get('quality') == 'good' and reading.get('source') == 'simulation'
                 and isinstance(state, dict) and state.keys() == {'indicator'} and state['indicator'] in VALUES)
        result = 'unknown' if not valid else 'verified' if state == command['desired'] else 'verification_failed'
        return dict(expected=command['desired'], observed=state, result=result,
                    reason={'unknown': 'insufficient', 'verified': 'match', 'verification_failed': 'mismatch'}[result],
                    readback=reading)
