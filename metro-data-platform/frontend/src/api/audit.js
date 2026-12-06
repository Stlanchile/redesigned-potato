import request from './request'

// 审计日志:未来接审计服务(PostgreSQL 审计表)
export function listAuditLogs(params) {
  return request.get('/v1/audit-logs', { params })
}
