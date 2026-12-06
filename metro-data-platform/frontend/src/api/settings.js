import request from './request'

// 系统设置:未来接配置服务(配置加密落库)
export function getSettings() {
  return request.get('/v1/settings')
}

export function updateSettings(data) {
  return request.put('/v1/settings', data)
}
