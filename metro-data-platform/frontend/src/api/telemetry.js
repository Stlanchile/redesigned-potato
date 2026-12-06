import request from './request'

// 遥测时序:未来接 TDengine 时序数据库
export function queryTelemetry(params) {
  return request.get('/v1/telemetry/query', { params })
}

export function getLatestTelemetry(deviceId) {
  return request.get('/v1/telemetry/latest', { params: { deviceId } })
}

export function getTelemetryMetrics() {
  return request.get('/v1/telemetry/metrics')
}
