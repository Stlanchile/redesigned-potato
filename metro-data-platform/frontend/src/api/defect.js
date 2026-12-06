import request from './request'

// 缺陷库:未来接视觉检测模型输出与人工复核工作流
export function listDefects(params) {
  return request.get('/v1/defects', { params })
}

export function getDefect(id) {
  return request.get(`/v1/defects/${id}`)
}

export function reviewDefect(id, data) {
  return request.patch(`/v1/defects/${id}/review`, data)
}

export function getDefectTypes() {
  return request.get('/v1/defects/types')
}

export function getDefectStatuses() {
  return request.get('/v1/defects/statuses')
}
