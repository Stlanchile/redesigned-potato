"""Semantic retrieval and reviewed incident lessons for RoadWatch."""

from incident_agents.analysis import DECISIONS
from incident_agents.contracts import ContractError, Message, reply, validate

from .embeddings import ApiEmbedder, EmbeddingError, RagError
from .store import IndexNotReady, RagStore, ReviewConflict

__all__ = ['ApiEmbedder', 'EmbeddingError', 'IndexNotReady', 'RagError', 'RagStore',
           'ReviewConflict', 'answer_request']


def answer_request(store: RagStore, incoming: Message, *, include_fixture=True, require_corpus=False) -> Message:
    """Answer an Analysis query using its incident ID to avoid self-citation."""
    if (incoming.sender, incoming.recipient, incoming.kind) != ('analysis', 'rag', 'knowledge_request'):
        raise ContractError('Expected an Analysis knowledge request')
    validate(DECISIONS['knowledge_request'], incoming.payload)
    excerpts = store.search(incoming.payload['query'], exclude_incident_id=incoming.incident_id, include_fixture=include_fixture,
                            require_corpus=require_corpus)
    text = f'检索到 {len(excerpts)} 条相关知识。' if excerpts else '未找到相关知识。'
    return reply(incoming, 'analysis', 'knowledge_result', text, {'excerpts': excerpts})
