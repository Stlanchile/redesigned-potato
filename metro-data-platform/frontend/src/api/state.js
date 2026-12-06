import request from './request'

// 智能体状态存储:未来接后端状态服务(会话/检查点)
export function listStateSessions(params) {
  return request.get('/v1/state/sessions', { params })
}

export function getStateSession(id) {
  return request.get(`/v1/state/sessions/${id}`)
}

export function listStateCheckpoints(taskId) {
  return request.get('/v1/state/checkpoints', { params: { taskId } })
}
