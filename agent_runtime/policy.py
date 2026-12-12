"""Rules applied to a validated agent decision before dispatch."""
import re


def sensor_review(decision, fusion):
    if not fusion or fusion['gaps'] or decision.payload['gaps']:
        return '传感核查尚未完成、观测冲突或告警缺少独立印证，需要人工复核'
    refs = set(decision.payload['evidence_refs'])
    available = {r['id'] for r in fusion['facts'] if r['current']}
    if not refs.intersection(available):
        return '需要引用本次核查的有效传感观测'
    # An active alarm needs a cited pair from independent sources, even if the
    # model only mentions a different reading in its recommendation.
    for fact in fusion['facts']:
        if fact['metric'] != 'alarm' or fact['value'] != 'active' or fact['id'] not in available:
            continue
        if not any(c['kind'] == 'corroborated' and fact['id'] in c['evidence_refs']
                   and refs.issuperset(c['evidence_refs']) for c in fusion['comparisons']):
            return '告警研判需引用相互独立的观测'
    # Explicit causal assertions are outside the v1 contract. Free-form phrasing
    # additionally needs semantic review, independent of these mechanical checks.
    prose = ' '.join([decision.text, *decision.payload.get('findings', [])])
    if re.search(r'根因|导致|引发|造成|故障原因|确诊|caused by|root cause|resulted in', prose, re.I):
        return '观测相关性不足以确定故障原因，需要人工复核'
    return ''


def review_reason(decision, history, state, fusion=None):
    if (state.get('sensor_pin') or state.get('knowledge_policy')) and decision.kind == 'no_action' and state['risk'] == 'high':
        return '高风险事件需要人工复核'
    if decision.kind == 'knowledge_request':
        used = sum(m.sender == 'rag' and m.kind == 'knowledge_result' for m in history)
        if used >= state['limits']['knowledge']:
            return '知识检索轮次已用完'
    if decision.kind in ('plan', 'no_action'):
        if state.get('sensor_pin'):
            reason = sensor_review(decision, fusion)
            if reason:
                return reason
        for message in reversed(history):
            if message.kind == 'start':
                break
            result = message.payload.get('operational_result', {})
            if result.get('tool') == 'spatial.snapshot' and result.get('outcome') != 'success':
                return '空间核查未完成，需要人工复核'
            if state.get('sensor_pin') and result and result['outcome'] not in ('success', 'empty'):
                return '已请求的业务核查未完成，需要人工复核'
    if decision.kind == 'plan':
        if state['risk'] == 'high' or decision.payload['severity'] in ('high', 'unassessed'):
            return '事件或方案风险需要人工复核'
        if decision.payload['gaps'] or not state['location']:
            return '方案有待核实项或缺少点位'
        observations = [
            o for m in history if m.kind == 'evidence_bundle' for o in m.payload['observations']
        ]
        if any(o['status'] == 'conflicting' for o in observations):
            return '观测来源冲突'
    return ''
