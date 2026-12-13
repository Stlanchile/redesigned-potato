"""Send a single bounded history summary to an authorized model endpoint."""
from datetime import date

from evidence_store import CATEGORIES

TOOL = 'mission.history'
INCIDENT = 'incident.history'


def permitted(settings, endpoint):
    return bool(endpoint and settings['privacy.allow_operational_history']
                and settings['model.base_url'].rstrip('/') == endpoint
                and settings['model.trusted_base_url'].rstrip('/') == endpoint)


def strip_history(value):
    """Remove historical results even inside copied messages or recovered turns."""
    if isinstance(value, (list, tuple)):
        return [strip_history(v) for v in value if not historical(v)]
    if isinstance(value, dict):
        if historical(value):
            return {}
        return {k: strip_history(v) for k, v in value.items()
                if k not in ('history', 'previous_messages', 'messages', 'mission_history', 'mission_binding')
                and not historical(v)}
    return value


def historical(value):
    return isinstance(value, dict) and (
        value.get('tool') in (TOOL, INCIDENT) and ('outcome' in value or 'data' in value or 'summary' in value)
        or 'daily_counts' in value or 'recurrence' in value or 'distinct_missions' in value or 'outstanding_work' in value
        or 'outstanding_follow_up' in value or ('date' in value and 'result' in value and 'category' in value)
    )


def summary(data):
    """Reconstruct permitted fields instead of forwarding an arbitrary stored payload."""
    def day(value):
        return date.fromisoformat(value).isoformat()

    def count(value):
        if type(value) is not int or value < 0:
            raise ValueError
        return value

    def category(value):
        if value is not None and value not in CATEGORIES:
            raise ValueError
        return value

    result = dict(historical=True, observations=[], recurrence=None, hazard_verification='unverified')
    for key in ('truncated', 'outstanding_work', 'outstanding_follow_up'):
        if data[key] is not None and type(data[key]) is not bool:
            raise ValueError
        result[key] = data[key]
    for obs in data['observations'][:12]:
        if obs['result'] not in ('normal', 'abnormal'):
            raise ValueError
        result['observations'].append(dict(date=day(obs['date']), category=category(obs['category']),
                                           result=obs['result']))
    if rec := data['recurrence']:
        missions = count(rec['distinct_missions'])
        result['recurrence'] = dict(recurring=missions >= 2, category=category(rec['category']), days=30,
                                    occurrences=count(rec['occurrences']), distinct_missions=missions,
                                    dates=[day(d) for d in rec['dates'][:31]])
    return result


def project_history(service, state, inputs):
    safe = strip_history(inputs)
    # Proposal prose can echo any retrieved document or mission history, even
    # sources omitted from the final citations. Keep the full plan local.
    if 'plan' in safe:
        safe['plan'] = {k: v for k, v in safe['plan'].items()
                        if k in ('version', 'fixture', 'severity', 'evidence_refs', 'knowledge_refs')}
    if 'previous_evidence_requests' in safe:
        safe['previous_evidence_requests'] = [
            {k: v for k, v in request.items() if k in ('operation', 'source', 'location', 'start', 'end')}
            for request in safe['previous_evidence_requests']
        ]
    tool = TOOL if state.get('mission_binding') else INCIDENT
    if inputs.get('latest_message', {}).get('operational_result', {}).get('tool') in (TOOL, INCIDENT):
        safe.pop('latest_summary', None)
    # Recover the permitted copy only from the server's Sense messages.
    if ('operational_results' not in safe or
            not permitted(service.settings, service.settings['model.base_url'].rstrip('/'))):
        return safe
    for message in reversed(state['messages']):
        if message['kind'] == 'start':
            break
        if message['kind'] != 'evidence_bundle' or message['sender'] != 'sense':
            continue
        outcome = message['payload'].get('operational_result', {})
        if outcome.get('tool') == tool and outcome.get('outcome') in ('success', 'empty'):
            try:
                if tool == TOOL:
                    data = summary(outcome['data'])
                else:
                    counts = outcome['data']['daily_counts']
                    if not isinstance(counts, dict) or len(counts) > 31 or any(
                        type(n) is not int or n < 0 or date.fromisoformat(day).isoformat() != day
                        for day, n in counts.items()
                    ):
                        break
                    data = {'daily_counts': counts.copy()}
            except (ValueError, KeyError, TypeError):
                break
            safe['operational_results'].append(dict(tool=tool, outcome=outcome['outcome'], data=data))
            break
    return safe
