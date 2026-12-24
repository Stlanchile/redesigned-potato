export const names = {ch4:'甲烷 CH₄', o2:'氧气 O₂', co:'一氧化碳 CO', h2s:'硫化氢 H₂S',
  thermal:'热像帧最高温', rgb1:'可见光 1', rgb2:'可见光 2', smoke:'烟雾'};
export const links = {waiting:'等待首个快照', disabled:'采集未启用', connected:'链路已连接', offline:'上游断开',
  http_error:'上游请求失败', timeout:'上游超时', invalid_response:'快照格式异常', too_large:'快照过大',
  storage_error:'遥测存储异常', interrupted:'采集中断'};
export const qualities = {missing:'缺测', null_value:'空值', invalid_value:'读数无效', stale:'已过期', warming:'预热中',
  unit_mismatch:'单位不符', module_fault:'模组不可用', invalid_time:'采样时间无效', clock_future:'采样时间超前',
  conflict:'同一时刻读数冲突', out_of_order:'采样时间回拨', ok:'有效'};
export const modules = {normal:'正常', warning:'预警', low_alarm:'低报', high_alarm:'高报', stel_alarm:'短时报警',
  twa_alarm:'加权报警', read_error:'读取失败', data_error:'数据错误', sensor_fault:'传感器故障',
  access_fault:'访问故障', over_range:'超量程', calibration_required:'待校准', timeout:'超时',
  communication_fault:'通信故障', warming:'预热', reserved:'保留状态', unknown:'未知'};

export function stamp(value) {
  return value ? new Date(value).toLocaleString('zh-CN', {hour12:false}) : '—';
}

export function reason(value) {
  return qualities[value] || links[value] ||
    ({fresh:'有效',status_only:'仅联动状态',unknown:'时效未知',future:'时间超前'})[value] || '未知';
}

export const emitted = value => '蜂鸣器' + (value == null ? '状态未知' : value ? '鸣响' : '未鸣响');
export const archive = value => value == null ? '存档状态未知' : value ? '上游存档中' : '上游仅预览';
