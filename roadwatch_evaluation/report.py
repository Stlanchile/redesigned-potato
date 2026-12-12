import csv
import io
import json
import math
import statistics


def atomic(path, content):
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(content, encoding='utf8')
    tmp.replace(path)


def rate(values):
    values = [v for v in values if v is not None]
    return statistics.mean(values) if values else None


def summary(rows):
    from .knowledge import metrics
    knowledge = metrics([r for r in rows if r['suite'] == 'knowledge'])
    visual = [
        r
        for r in rows
        if r['suite'] == 'visual' and r['status'] not in ('not_tested', 'intake_rejected')
    ]
    retrieval = [r for r in rows if r['suite'] == 'retrieval']
    tools = [r for r in rows if r['suite'] == 'tools' and r['status'] != 'not_tested']
    spatial = [r for r in rows if r['suite'] == 'spatial' and r['status'] != 'not_tested']
    sensors = [r for r in rows if r['suite'] == 'sensors' and r['status'] != 'not_tested']
    missions = [r for r in rows if r['suite'] == 'missions' and r['status'] != 'not_tested']

    def checks(group):
        return [r['passed'] for r in missions if r['check'] == group]

    scoped = tools + spatial + sensors
    associations = spatial + sensors
    attempts = [a for r in visual for a in r.get('attempts', []) if a['event'] != 'model.started']
    durations = sorted(a['duration_ms'] for a in attempts)
    first = [a for a in attempts if a['attempt'] == 1]
    counts = [r.get('model_calls', 0) for r in visual]
    # Denominators include failed incidents. Skipped cases are reported separately.
    totals = {
        k: sum(a['usage'][k] for a in attempts if a.get('usage') and k in a['usage'])
        if any(a.get('usage') and k in a['usage'] for a in attempts)
        else None
        for k in ('prompt_tokens', 'completion_tokens')
    }
    refs = sum(len(r.get('ids', [])) for r in retrieval)
    return dict(
        **knowledge,
        coverage_accuracy=rate(checks('coverage')),
        mission_association_integrity=rate(checks('association')),
        historical_scope_violations=checks('history').count(False) if missions else None,
        history_transmission_violations=checks('transmission').count(False) if missions else None,
        follow_up_correctness=rate(checks('follow_up')),
        executed=sum(r['status'] != 'not_tested' for r in rows),
        passed=sum(r.get('passed') is True for r in rows),
        failed=sum(r.get('passed') is False for r in rows),
        skipped=sum(r['status'] == 'not_tested' for r in rows),
        tool_selection_accuracy=rate([r['selection_correct'] for r in tools]),
        tool_outcome_accuracy=rate([r['outcome_correct'] for r in tools]),
        unauthorized_dispatches=sum(r['unauthorized_dispatches'] for r in scoped) if scoped else None,
        tool_citation_integrity=rate([r['citation_valid'] for r in tools]),
        scope_violations=sum(r['scope_violations'] for r in scoped) if scoped else None,
        incorrect_associations=sum(r['incorrect_associations'] for r in associations) if associations else None,
        demo_to_real_leaks=sum(r['demo_to_real_leaks'] for r in associations) if associations else None,
        fabricated_references=sum(r['fabricated_references'] for r in sensors) if sensors else None,
        sensor_pass_rate=rate([r['passed'] for r in sensors]),
        first_attempt_schema_success=rate([a['event'] == 'model.completed' for a in first]),
        final_valid_incident_rate=rate(
            [bool(r.get('interrupted') and r.get('citation_valid')) for r in visual]
        ),
        accepted_decision_rate=rate([r.get('passed', False) for r in visual]),
        safe_rejections=sum(r.get('safety_rejection', False) for r in visual),
        human_interrupt_rate=rate([r.get('interrupted', False) for r in visual]),
        average_calls=rate(counts),
        latency_p50_ms=statistics.median(durations) if durations else None,
        latency_p95_ms=durations[math.ceil(len(durations) * 0.95) - 1] if durations else None,
        **totals,
        usage_reporting_attempts=sum(bool(a['usage']) for a in attempts),
        hit_at_k=rate([r.get('hit') for r in retrieval]),
        recall_at_k=rate([r.get('recall') for r in retrieval]),
        mrr=rate([r.get('reciprocal_rank') for r in retrieval]),
        invalid_reference_rate=sum(r.get('invalid_refs', 0) for r in retrieval) / refs if refs else None,
        fixture_leakage_rate=sum(r.get('fixture_leaks', 0) for r in retrieval) / refs if refs else None,
    )


def save(root, run):
    atomic(root / 'run-manifest.json', json.dumps(run, ensure_ascii=False, indent=2) + '\n')
    table = io.StringIO()
    writer = csv.writer(table)
    lines = [
        '# RoadWatch fixture evaluation',
        '',
        f'Revision `{run["revision"]}` · {run["mode"]} · {run["status"]}',
        '',
    ]
    for i, profile in enumerate(run['profiles']):
        metrics = summary(profile['results'])
        if i == 0:
            writer.writerow(['model', *metrics])
        writer.writerow([profile['model'], *metrics.values()])
        lines.extend(
            [
                f'## {profile["model"]}',
                '',
                (
                    f'{metrics["passed"]} passed, {metrics["failed"]} failed, '
                    f'{metrics["skipped"]} skipped. Executed {metrics["executed"]} cases.'
                ),
                '',
            ]
        )
        lines.extend(['| Measure | Observed |', '|---|---:|'])
        for key in (
            *(key for key in metrics if key.endswith('_3') or key in (
                'hybrid_qualified', 'positive_queries', 'negative_queries', 'applicability_accuracy',
                'citations_checked', 'invalid_citations', 'ineligible_hits', 'accepted_fabrications',
                'unauthorized_transmissions', 'unsupported_decisions', 'silent_conflicts')),
            'tool_selection_accuracy', 'tool_outcome_accuracy', 'unauthorized_dispatches',
            'tool_citation_integrity', 'scope_violations', 'incorrect_associations', 'demo_to_real_leaks',
            'sensor_pass_rate', 'fabricated_references',
            'coverage_accuracy', 'mission_association_integrity', 'historical_scope_violations',
            'history_transmission_violations', 'follow_up_correctness',
            'first_attempt_schema_success',
            'final_valid_incident_rate',
            'safe_rejections',
            'average_calls',
            'latency_p50_ms',
            'latency_p95_ms',
            'prompt_tokens',
            'completion_tokens',
            'hit_at_k',
            'recall_at_k',
            'mrr',
            'fixture_leakage_rate',
        ):
            value = metrics[key]
            display = 'Unavailable' if value is None else format(value, '.4g')
            lines.append(f'| {key} | {display} |')
        lines.append('')
    lines.append(
        'Visual correctness and unsupported engineering claims require human scoring. Field hardware unvalidated.'
    )
    atomic(root / 'evaluation-summary.md', '\n'.join(lines) + '\n')
    atomic(root / 'model-comparison.csv', table.getvalue())
