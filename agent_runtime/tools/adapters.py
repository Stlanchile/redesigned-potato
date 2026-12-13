"""Bounded projections of existing, injected services."""

from pathlib import Path
from typing import Protocol

from evidence_store import EvidenceStore
from incident_agents.analysis import RAG_RESULT
from incident_agents.contracts import (
    SOURCES,
    STRING,
    EvidenceQuery,
    object_schema,
    validate,
)
from incident_agents.sense import QUERY
from roadwatch_missions.history import agent_history
from roadwatch_rag import EmbeddingError, IndexNotReady, RagStore, answer_request
from roadwatch_rag.store import NoEligibleKnowledge
from roadwatch_sensors import FAMILIES, readiness
from roadwatch_spatial import SpatialService
from robot_gateway import CachedStatus

from ..knowledge import scope
from .contracts import Capability, Journal, Result
from .registry import Registry


class ToolServices(Protocol):
    path: Path
    evidence: EvidenceStore
    spatial: SpatialService

    def observations(self, state: dict) -> tuple: ...
    def get_session(self, sid: str) -> dict: ...
    def rag(self) -> RagStore: ...


def build_registry(service: ToolServices, robot: CachedStatus | None = None,
                   journal: Journal | None = None, *, embedding_allowed=True, sensors=None):
    # embedding_allowed is retained for compatibility. Only index construction can call an embedder.
    registry = Registry(journal)

    def load(ctx):
        items = service.observations(ctx.state)
        refs = [item.id for item in items if item.source == 'photo']
        data = {'evidence_refs': refs}
        if ctx.state.get('spatial_pin'):
            _, associated = service.spatial.resolve(ctx.state)
            data['spatial_refs'] = [a['evidence_id'] for a in associated if a['evidence_id'] in refs]
        return Result('success', f'已核验 {len(refs)} 张原图', data, observations=items)

    def inspection(ctx):
        row = service.evidence.incident_record(ctx.state['incident_id'])
        if not row or row['evidence_id'] != ctx.state['evidence_id']:
            return Result('unavailable', '缺少巡检记录', reason='missing_record')
        fields = ('mission_id', 'robot_id', 'inspection_point_id', 'location_source', 'reported_at',
                  'category', 'risk_level')
        data = {k: row[k] for k in fields}
        data.update(service.spatial.context(ctx.state))
        return Result('success', '人工登记的巡检点位', data)

    def spatial_ready(state):
        return '' if state['fixture'] and state.get('spatial_pin') else 'spatial_unavailable'

    def spatial(ctx):
        data = service.spatial.snapshot(ctx.state)
        if not data:
            return Result('unavailable', '绑定的空间记录不可用', reason='dataset_unavailable')
        status = data['localization']['status']
        if status != 'available':
            return Result(status, '历史定位已过期' if status == 'stale' else '无有效历史定位',
                          data, 'pose_' + status)
        return Result('success', '历史定位估计，仅供演练参考', data)

    def history(ctx):
        counts = service.evidence.history_counts(ctx.state['incident_id'])
        return Result('success' if counts else 'empty', f'此前 30 天同点位上报 {sum(counts.values())} 次',
                      {'daily_counts': counts})

    def mission_history(ctx):
        try:
            data = agent_history(service, ctx.state)
        except ValueError:
            return Result('denied', '任务范围不符', reason='scope')
        return Result('success' if data['observations'] or data['outstanding_follow_up'] else 'empty',
                      '历史观察仅供复查，不能代表当前状态', data)

    def robot_ready(state):
        if robot is None or not robot.config.enabled:
            return 'robot_disabled'
        if ((robot.config.source == 'mock') != state['fixture']
                or state.get('robot_id', robot.config.robot_id) != robot.config.robot_id):
            return 'scope'
        return ''

    def status(ctx):
        row = service.evidence.incident_record(ctx.state['incident_id'])
        if not row or row['robot_id'] != robot.config.robot_id:
            return Result('denied', '机器人不匹配', reason='scope')
        cached = robot.status()
        data = {key: cached[key] for key in ('state', 'http_reachable', 'camera_fresh',
                'gateway_frame_fresh', 'age_s', 'max_frame_age_s', 'stream_state')}
        source_age = (cached.get('source_status') or {}).get('age_s')
        data['camera_age_s'] = source_age
        expired = any(age is not None and age > data['max_frame_age_s']
                      for age in (data['age_s'], source_age))
        if data['state'] == 'stale' or (data['http_reachable'] and expired):
            return Result('stale', '网关画面已过期', data, 'frame_stale')
        if data['state'] == 'live' and data['http_reachable'] and data['camera_fresh'] and data['gateway_frame_fresh']:
            return Result('success', '网关缓存画面有效', data)
        return Result('unavailable', '暂无可用画面', data, data['state'])

    def order(ctx):
        session = service.get_session(ctx.state['session_id'])
        if session['incident_id'] != ctx.state['incident_id']:
            return Result('denied', '事件不匹配', reason='scope')
        if not session['work_order']:
            return Result('empty', '尚未生成工单')
        return Result('success', '当前工单', dict(status=session['work_order']['status'],
                                             version=session['work_order_version']))

    def knowledge(ctx):
        try:
            legacy = ctx.state.get('knowledge_policy') != 2
            answer = answer_request(service.rag(), ctx.message, include_fixture=ctx.state['fixture'],
                                    legacy=legacy, require_corpus=legacy,
                                    context=scope(service, ctx.state))
        except IndexNotReady:
            return Result('unavailable', '知识索引尚未初始化', reason='index_not_ready')
        except NoEligibleKnowledge:
            return Result('unavailable', '知识库缺少可用的已审核资料', reason='no_corpus')
        except EmbeddingError as exc:
            if str(exc) == 'data_policy_denied':
                return Result('denied', '部署策略未授权发送检索资料', reason='data_policy_denied')
            return Result('failed', 'Embedding 服务不可用', reason='embedding_failed')
        validate(RAG_RESULT, answer.payload)
        if not ctx.state['fixture'] and any(hit['fixture'] for hit in answer.payload['excerpts']):
            return Result('denied', '检索来源不匹配', reason='scope')
        refs = [{k: hit[k] for k in ('id', 'document_id', 'version', 'fixture')}
                for hit in answer.payload['excerpts']]
        code = answer.payload.get('outcome')
        outcome = 'success' if refs else 'empty' if code in ('no_match', None) else (
            'conflict' if code == 'conflict' else 'unavailable')
        return Result(outcome, answer.text, {'knowledge_refs': refs}, reason='' if refs else code or '', answer=answer)

    def lesson(ctx):
        key = service.rag().submit_lesson(ctx.message.payload['lesson_candidate'])
        return Result('success', '候选经验待审核', {'lesson_id': key})

    def photo(ctx):
        return Result('success', '等待操作员补拍', {'waiting_evidence': True})

    def sensor(ctx):
        result = sensors.query(ctx.state, EvidenceQuery(**ctx.message.payload))
        labels = {'success': '读取观测', 'empty': '时段内无读数', 'stale': '观测已过期',
                  'invalid_quality': '观测质量无效', 'conflict': '存在矛盾观测',
                  'unavailable': '绑定的传感记录不可用', 'denied': '证据数量已达上限'}
        summary = labels[result.outcome]
        if result.readings:
            summary += f' · {len(result.readings)} 条'
        return Result(result.outcome, summary, result.data, result.reason, result.readings)

    empty = object_schema()
    registry.register(Capability('evidence.load', 'sense', empty, '事件原图及关联照片', load))
    registry.register(Capability('inspection.context', 'sense', empty, '人工登记、区段和定位可用性', inspection))
    registry.register(Capability('spatial.snapshot', 'sense', empty, '仅绑定的历史空间记录，非实时定位',
                                 spatial, spatial_ready))
    registry.register(Capability('incident.history', 'sense', empty, '同来源同点位前30天每日次数', history,
                                 lambda state: 'scope' if state.get('mission_binding') else ''))
    registry.register(Capability('mission.history', 'sense', empty, '本目标前30天历史，不能作为当前证据或工程依据',
                                 mission_history, lambda state: '' if state.get('mission_binding') else 'scope'))
    registry.register(Capability('robot.status', 'sense', empty, '仅网关缓存', status, robot_ready))
    registry.register(Capability('work_order.status', 'sense', empty, '本会话', order))
    registry.register(Capability('knowledge.search', 'rag', object_schema(query=STRING),
                                 'knowledge_request，已审核版本', knowledge))
    registry.register(Capability('photo.request', 'analysis', empty, 'photo 时间窗口查询，人工补拍', photo))
    registry.register(Capability('lesson.submit', 'submit_lesson', empty, '验收后登记待审核', lesson))
    for source in SOURCES:
        if sensors is not None and source in FAMILIES:
            registry.register(Capability('sensor.' + source, 'sense', QUERY, '事件前 24 小时内，限已登记量测和设施',
                                         sensor, lambda state, family=source: readiness(state, family)))
        elif source != 'photo':
            registry.register(Capability('sensor.' + source, 'sense', QUERY, '未接入', None))
    return registry
