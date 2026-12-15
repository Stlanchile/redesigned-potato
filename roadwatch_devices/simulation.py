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


def correlated(at, start, now):
    # timestamp validates the date and UTC suffix, the wire format requires milliseconds.
    if not isinstance(at, str) or len(at) != 24 or not at.isascii():
        return False
    try:
        return timestamp(start) <= timestamp(at) <= timestamp(now)
    except (ValueError, OverflowError, OSError):
        return False


class IndicatorVerifier:
    @staticmethod
    def diagnose(command, reading, now):
        if not isinstance(reading, dict) or any(
                reading.get(key) != command[key] for key in ('command_id', 'device_id')):
            return 'correlation_mismatch'
        if reading.get('source') != 'simulation':
            return 'invalid_source'
        if reading.get('quality') != 'good':
            return 'invalid_quality'
        if now >= command['deadline'] or not correlated(reading.get('observed_at'), command['dispatched_at'], now):
            return 'invalid_timestamp'
        state = reading.get('state')
        if not isinstance(state, dict) or state.keys() != {'indicator'} or state['indicator'] not in VALUES:
            return 'invalid_state'
        return 'match' if state == command['desired'] else 'mismatch'

    def verify(self, command, reading, now):
        reason = self.diagnose(command, reading, now)
        result = {'match': 'verified', 'mismatch': 'verification_failed'}.get(reason, 'unknown')
        valid = result != 'unknown'
        return dict(expected=command['desired'], observed=reading['state'] if valid else None, result=result,
                    reason=reason if valid else 'insufficient', readback=reading if valid else None)


class ControlledSimulator:
    """Tests release feedback explicitly. Retain at most one slot per device."""
    def __init__(self):
        from threading import Lock
        self._lock = Lock()
        self._slots = {}
        self.count = 0

    def dispatch(self, command, feedback):
        with self._lock:
            self.count += 1
            self._slots[command['device_id']] = (command['command_id'], feedback)

    def feedback(self, command):
        with self._lock:
            cid, feedback = self._slots[command['device_id']]
            if cid != command['command_id']:
                raise KeyError(command['command_id'])
            return feedback

    def release(self, command):
        with self._lock:
            key = command['device_id']
            if self._slots.get(key, (None,))[0] == command['command_id']:
                del self._slots[key]

    def close(self):
        with self._lock:
            self._slots.clear()
