import request from './request'

// 历史事件流:未来接 MQTT/Kafka 事件流落库
export function listEvents(params) {
  return request.get('/v1/events', { params })
}

export function getEventTypes() {
  return request.get('/v1/events/types')
}
