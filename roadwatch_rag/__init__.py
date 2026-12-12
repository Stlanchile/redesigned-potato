"""Governed section retrieval and reviewed incident lessons for RoadWatch."""

from incident_agents.analysis import DECISIONS
from incident_agents.contracts import ContractError, Message, reply, validate

from .embeddings import ApiEmbedder, EmbeddingError, RagError
from .store import IndexNotReady, RagStore, ReviewConflict

__all__ = [
    'ApiEmbedder',
    'EmbeddingError',
    'IndexNotReady',
    'RagError',
    'RagStore',
    'ReviewConflict',
    'answer_request',
]


def answer_request(
    store: RagStore,
    incoming: Message,
    *,
    include_fixture=False,
    require_corpus=False,
    context=None,
    legacy=False,
) -> Message:
    """Answer an Analysis query using its incident ID to avoid self-citation."""
    if (incoming.sender, incoming.recipient, incoming.kind) != ('analysis', 'rag', 'knowledge_request'):
        raise ContractError('Expected an Analysis knowledge request')
    validate(DECISIONS['knowledge_request'], incoming.payload)
    if legacy:
        hits = store.search(
            incoming.payload['query'],
            context=context,
            exclude_incident_id=incoming.incident_id,
            include_fixture=include_fixture,
            require_corpus=require_corpus,
        )
        fields = ('id', 'document_id', 'version', 'text', 'source', 'fixture')
        excerpts = [{k: h[k] for k in fields if k in h} for h in hits]
        text = f'检索到 {len(excerpts)} 条相关知识。' if excerpts else '未找到相关知识。'
        return reply(incoming, 'analysis', 'knowledge_result', text, {'excerpts': excerpts})
    result = store.retrieve(
        incoming.payload['query'],
        context=context,
        include_fixture=include_fixture,
        exclude_incident_id=incoming.incident_id,
    )
    reasons = dict(
        no_match='未找到相关知识。',
        no_corpus='缺少已发布的可用资料。',
        insufficient_applicability='缺少适用范围信息。',
        wrong_equipment='资料不适用于本次设备或点位。',
        conflict='资料存在未解决的冲突，需要人工复核。',
        integrity_failure='来源完整性校验失败。',
    )
    summary = reasons.get(result['outcome'], f'检索到 {len(result["excerpts"])} 条相关知识。')
    return reply(incoming, 'analysis', 'knowledge_result', summary, dict(contract='2', **result))
