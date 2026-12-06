import request from './request'

// 知识库 RAG:未来接 RAGFlow 文档解析 + Milvus 向量检索
export function listKnowledgeDocuments(params) {
  return request.get('/v1/knowledge/documents', { params })
}

export function createKnowledgeDocument(data) {
  return request.post('/v1/knowledge/documents', data)
}

export function deleteKnowledgeDocument(id) {
  return request.delete(`/v1/knowledge/documents/${id}`)
}

export function getKnowledgeStats() {
  return request.get('/v1/knowledge/stats')
}

export function searchKnowledge(data) {
  return request.post('/v1/knowledge/search', data)
}
