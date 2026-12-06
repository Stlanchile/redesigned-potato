import request from './request'

// 媒体证据库:文件实体未来存 MinIO,元数据存 PostgreSQL
export function listMedia(params) {
  return request.get('/v1/media', { params })
}

export function getMedia(id) {
  return request.get(`/v1/media/${id}`)
}
