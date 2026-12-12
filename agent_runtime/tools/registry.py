import re
import time
from uuid import uuid4

from incident_agents.contracts import ContractError, EvidenceQuery, validate
from incident_agents.sense import OPERATIONS, QUERY
from roadwatch_sensors import discovery, select
from .contracts import Capability, Context, Journal, Request, Result


class Registry:
    def __init__(self, journal: Journal | None = None):
        self.journal = journal
        self.catalog = {}

    def register(self, capability: Capability):
        if capability.name in self.catalog:
            raise ValueError('Duplicate capability')
        self.catalog[capability.name] = capability

    def discover(self, role, state):
        for cap in self.catalog.values():
            if cap.caller != role and not (role == 'analysis' and cap.caller in ('sense', 'rag')
                                          and cap.name != 'evidence.load'):
                continue
            reason = cap.readiness(state) if cap.adapter else 'unsupported'
            arguments = cap.shape['properties'].copy()
            detail = {}
            if cap.adapter and cap.name.startswith('sensor.'):
                family = cap.name.split('.')[-1]
                detail = discovery(state, family)
            if role == 'analysis':
                if cap.name in OPERATIONS:
                    arguments = {'operation': cap.name}
                elif cap.name.startswith('sensor.'):
                    arguments = dict(source=cap.name.split('.')[-1], location=state['location'],
                                     start='UTC Z', end='UTC Z', question='metric or * [@asset_id]')
                elif cap.name == 'photo.request':
                    arguments = {'source': 'photo',
                                 'location': state['location'], 'start': 'ISO8601', 'end': 'ISO8601',
                                 'question': 'string'}
            yield dict(tool=cap.name, caller=cap.caller, arguments=arguments,
                       constraint=cap.constraint, available=not reason, reason=reason, **detail)

    @staticmethod
    def _authorized(ctx, req):
        msg, state = ctx.message, ctx.state
        if msg.incident_id != state['incident_id']:
            return False
        if req.tool == 'evidence.load':
            return (msg.sender, msg.kind, msg.recipient) == ('operator', 'start', 'sense')
        if req.tool == 'lesson.submit':
            orders = [m['payload'] for m in state['messages'] if m['kind'] == 'work_order']
            return (msg.sender == 'summarize' and msg.kind == 'incident_report' and orders
                    and orders[-1]['status'] == 'resolved' and orders[-1]['receipts'][-1]['action'] == 'accept'
                    and msg.payload['lesson_candidate']['incident_id'] == state['incident_id']
                    and msg.payload['lesson_candidate']['work_order_id'] == orders[-1]['order_id']
                    and msg.payload['lesson_candidate']['status'] == 'pending_review')
        if msg.sender != 'analysis':
            return False
        if req.tool == 'knowledge.search':
            return msg.kind == 'knowledge_request' and msg.recipient == 'rag' and msg.payload == req.arguments
        if msg.kind != 'evidence_request' or msg.recipient != 'sense':
            return False
        if 'operation' in msg.payload:
            return req.tool in OPERATIONS and msg.payload == {'operation': req.tool}
        validate(QUERY, msg.payload)
        query = EvidenceQuery(**msg.payload)
        target = 'photo.request' if query.source == 'photo' else 'sensor.' + query.source
        return (query.location == state['location'] and req.tool == target
                and (query.source == 'photo' or req.arguments == msg.payload))

    def invoke(self, ctx: Context, req: Request) -> Result:
        cap = self.catalog.get(req.tool) if isinstance(req.tool, str) else None
        state = ctx.state
        payload = dict(call_id=uuid4().hex, tool=cap.name if cap else 'unknown', agent=ctx.node,
                       requested_by=ctx.message.sender, message_id=ctx.message.id,
                       source='mock_robot' if state['fixture'] else 'real_robot',
                       arguments={})

        sensor = bool(cap and cap.name.startswith('sensor.'))

        def reject(outcome, reason):
            detail = {'data_policy_denied': '部署策略未授权发送检索资料', 'robot_disabled': '机器人接入未启用',
                      'spatial_unavailable': '没有与本次事件绑定的空间记录',
                      'sensor_unavailable': '本次事件缺少可用的传感来源',
                      'measurement': '不支持所选量测', 'window': '时间窗口须在事件前 24 小时内',
                      'selector': '量测选择条件无效',
                      'no_adapter': '该来源尚未接入'}.get(reason, '请求未执行')
            result = Result(outcome, detail, reason=reason)
            ctx.events.append(('tool.rejected', dict(payload, **result.public(), duration_ms=0)))
            return result

        if not cap or cap.caller != ctx.node:
            return reject('denied', 'unauthorized')
        try:
            validate(cap.shape, req.arguments)
            if not self._authorized(ctx, req):
                return reject('denied', 'scope')
        except (ContractError, TypeError, KeyError, AttributeError, IndexError):
            return reject('invalid_arguments', 'contract')
        if sensor or req.tool in OPERATIONS or req.tool == 'photo.request' or req.tool == 'knowledge.search':
            knowledge = req.tool == 'knowledge.search'
            kind = 'knowledge_request' if knowledge else 'evidence_request'
            used = sum(m['kind'] == kind and m['id'] != ctx.message.id for m in state['messages'])
            if used >= state['limits']['knowledge' if knowledge else 'evidence']:
                return reject('denied', 'round_limit')
        if req.tool == 'knowledge.search':
            query = req.arguments['query'].strip()
            # The sole free-text argument is a bounded search phrase, never an execution target.
            if len(query) > 512 or re.search(
                r'://|(?:^|\s)(?:[~.]?\.?/|[A-Z]:\\)|[\x00-\x1f]|EVT-API-|SWARM-|'
                r'^(?:select|insert|delete|update|drop|alter|exec|curl|wget|sh|bash|powershell)\s',
                query, re.I
            ):
                return reject('invalid_arguments', 'query')
        if not cap.adapter:
            return reject('unsupported', 'no_adapter')
        reason = cap.readiness(state)
        if reason:
            return reject('denied' if reason in ('scope', 'data_policy_denied') else 'unavailable', reason)
        if sensor:
            _, outcome, reason = select(state, EvidenceQuery(**req.arguments))
            if reason:
                return reject(outcome, reason)
            payload['arguments'] = {k: req.arguments[k] for k in ('source', 'start', 'end', 'question')}
        elif req.tool == 'knowledge.search':
            payload['arguments'] = {'query_length': len(req.arguments['query'])}
        elif req.tool in ('incident.history', 'mission.history'):
            payload['arguments'] = {'days': 30}
        elif req.tool == 'photo.request':
            payload['arguments'] = {'source': 'photo', 'start': ctx.message.payload['start'],
                                    'end': ctx.message.payload['end']}
        if self.journal:
            self.journal.start_tool(state, payload)
        started = time.monotonic()
        try:
            result = cap.adapter(ctx)
        except Exception:
            if req.tool in ('evidence.load', 'lesson.submit'):
                raise
            result = Result('failed', '服务执行失败', reason='service_error')
        kind = {'success': 'completed', 'empty': 'completed', 'conflict': 'completed', 'failed': 'failed',
                'denied': 'failed'}.get(result.outcome, 'unavailable')
        terminal = dict(payload, **result.public(), duration_ms=round((time.monotonic()-started)*1000))
        if result.outcome in ('success', 'empty') and req.tool in (
            'evidence.load', 'inspection.context', 'spatial.snapshot', 'incident.history', 'mission.history', 'photo.request'
        ):
            terminal['location'] = state['location']
        ctx.events.append(('tool.' + kind, terminal))
        return result
