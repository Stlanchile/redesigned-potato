"""Public facts only. Never consult private observations to reconstruct a decision."""
REVIEWABLE = ('verification_failed', 'failed', 'timed_out', 'unknown')
TIMEOUT = {'dispatched': 'ack_timeout', 'acknowledged': 'readback_timeout',
           'readback_received': 'verification_timeout'}
CHECKS = ('correlation', 'source', 'quality', 'timestamp', 'state', 'comparison')


def summary(op, at, reason=None):
    reading = op.get('readback') or {}
    legacy = reason is None
    checks = dict.fromkeys(CHECKS, 'unavailable' if legacy else 'not_run')
    if legacy:
        reason = 'legacy_unavailable'
        if op['state'] == 'failed' and op.get('acknowledgment', {}).get('accepted') is False:
            reason = 'device_refused'
        verification = op.get('verification', {})
        if (op['state'] in ('verified', 'verification_failed') and reading
                and verification.get('result') == op['state']
                and verification.get('reason') in ('match', 'mismatch')):
            reason = verification['reason']
    if reading:
        checks.update(dict.fromkeys(CHECKS[:-1], 'passed'))
    elif reason in ('correlation_mismatch', 'invalid_source', 'invalid_quality', 'invalid_timestamp', 'invalid_state'):
        failed = 'correlation' if reason == 'correlation_mismatch' else reason.removeprefix('invalid_')
        for key in CHECKS:
            if key == failed:
                checks[key] = 'failed'
                break
            if key == 'correlation' or 'verification' in op:
                checks[key] = 'passed'
    elif 'acknowledgment' in op:
        checks.update(correlation='passed', timestamp='passed')
    expected = op['command']['desired']
    observed = reading.get('state')
    differences = []
    if reason in ('match', 'mismatch'):
        checks['comparison'] = 'passed' if reason == 'match' else 'failed'
        if reason == 'mismatch':
            differences.append(dict(field='indicator', expected=expected['indicator'], observed=observed['indicator']))
    return dict(origin='legacy' if legacy else 'recorded', command_id=op['command']['command_id'],
                terminal_revision=op['revision'], terminal_at=at, reason_code=reason, expected=expected,
                observed=observed, readback_sequence=op['revision'] - 1 if reading else None,
                observed_at=reading.get('observed_at'), source=reading.get('source'), quality=reading.get('quality'),
                checks=checks, differences=differences)
