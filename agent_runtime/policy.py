"""Rules applied to a validated agent decision before dispatch."""


def review_reason(decision, history, state):
    if decision.kind == 'knowledge_request':
        used = sum(m.sender == 'rag' and m.kind == 'knowledge_result' for m in history)
        if used >= state['limits']['knowledge']:
            return '知识检索轮次已用完'
    if decision.kind in ('plan', 'no_action'):
        for message in reversed(history):
            if message.kind == 'start':
                break
            result = message.payload.get('operational_result', {})
            if result.get('tool') == 'spatial.snapshot' and result.get('outcome') != 'success':
                return '空间核查未完成，需要人工复核'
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
