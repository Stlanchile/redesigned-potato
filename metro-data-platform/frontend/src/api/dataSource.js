import request from './request'

// 数据源管理:未来接数据源适配层(MQTT/GB28181/机器人/文件)
export function listDataSources(params) {
  return request.get('/v1/data-sources', { params })
}

export function createDataSource(data) {
  return request.post('/v1/data-sources', data)
}

export function updateDataSource(id, data) {
  return request.put(`/v1/data-sources/${id}`, data)
}

export function deleteDataSource(id) {
  return request.delete(`/v1/data-sources/${id}`)
}

export function toggleDataSource(id, enabled) {
  return request.post(`/v1/data-sources/${id}/toggle`, { enabled })
}

export function getDataSourceTypes() {
  return request.get('/v1/data-sources/types')
}
