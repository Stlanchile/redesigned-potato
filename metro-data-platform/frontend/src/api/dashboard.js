import request from './request'

// 总览看板:当前后端返回全 0 占位数据,未来接实时聚合统计服务
export function getDashboardSummary() {
  return request.get('/v1/dashboard/summary')
}
