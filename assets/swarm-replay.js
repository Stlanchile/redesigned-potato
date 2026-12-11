'use strict';

(() => {
  // Cabinet replay follows the Message handoffs in incident_agents.
  const roles = {
    operator: '值班席',
    sense: '感知智能体',
    analysis: '研判智能体',
    rag: '维护知识库',
    handle: '处置智能体',
    summarize: '复盘智能体',
  };
  const phases = ['接收事件', '多轮补证', '检索知识', '拟定方案', '人工处置', '复盘归档'];
  const order = {
    draft: '待审批',
    approved: '待签收',
    acknowledged: '待回执',
    awaiting_acceptance: '待验收',
    resolved: '已验收',
  };
  const task = '由授权机电人员核对 CAB-01 的设备型号、告警记录及仪表读数。';
  const acceptance = '回执需记录柜号、告警时间、实测值及现场照片。';
  const feedback = '班组复核 CAB-01，登记实测电流 23 A，并附现场复核照片。';
  const replay = [
    {
      phase: 0, from: 'operator', to: 'sense', kind: 'start', title: '接收机器人上报',
      text: '值班席提交 EVT-26002 及 TRON1-01 采集的 CAB-01 图像。',
    },
    {
      phase: 0, from: 'sense', to: 'analysis', kind: 'evidence_bundle', title: '提交首轮证据',
      text: '配电柜红色指示灯点亮。仅凭照片无法确定告警原因。',
      notes: ['已提交 PHOTO-01。', '证据缺口：本次上报未附激光雷达摘要。'],
      source: ['PHOTO-01', '巡检图像', 'TRON1-01 · 团山隧道 P04，配电柜指示灯点亮。'],
    },
    {
      phase: 1, from: 'analysis', to: 'sense', kind: 'evidence_request', title: '第 1 轮 · 请求告警记录',
      text: '查询 P04 配电柜在照片采集前后的 IoT 告警，核对柜号和发生时间。',
      notes: ['范围：P04 · 11:10–11:12 · IoT 告警。'],
    },
    {
      phase: 1, from: 'sense', to: 'analysis', kind: 'evidence_bundle', title: '第 1 轮 · 返回告警记录',
      text: '11:11 监测到 CAB-01 告警。该条监测记录缺少同期电流趋势。',
      source: ['IOT-01', 'IoT · 11:11', 'CAB-01 告警已登记，缺少同期电流趋势。'],
    },
    {
      phase: 1, from: 'analysis', to: 'sense', kind: 'evidence_request', title: '第 2 轮 · 请求电流趋势',
      text: '根据上一轮告警发生时间，补查 11:10–11:12 的同期电流趋势。',
      notes: ['范围：P04 · 11:10–11:12 · 电力监测。', '依据：IOT-01。'],
    },
    {
      phase: 1, from: 'sense', to: 'analysis', kind: 'evidence_bundle', title: '第 2 轮 · 返回电流记录',
      text: '告警时段存在短时电流波动。交由研判智能体结合设备资料继续核对。',
      source: ['ELEC-01', '电力监测 · 11:11', '同一时段有短时电流波动，现场读数待复核。'],
    },
    {
      phase: 2, from: 'analysis', to: 'rag', kind: 'knowledge_request', title: '检索设备档案',
      text: '查询 CAB-01 指示灯定义与告警核验项目。',
    },
    {
      phase: 2, from: 'rag', to: 'analysis', kind: 'knowledge_result', title: '返回带版本的知识摘录',
      text: 'KB-006 v1 将红灯定义为告警提示，现场仍需核对厂家手册和设备参数。',
      source: ['KB-006 · v1', '模拟设备档案', '红灯为告警提示，现场以对应厂家手册及实际参数为准。'],
    },
    {
      phase: 3, from: 'analysis', to: 'handle', kind: 'plan', title: '提交现场复核方案',
      text: task,
      notes: ['引用：PHOTO-01、IOT-01、ELEC-01、KB-006 v1。', acceptance],
    },
    {
      phase: 4, from: 'handle', to: 'operator', kind: 'work_order', title: '生成待审批工单',
      text: 'WO-EVT-26002 交值班席审批，待授权后由机电维护班组签收。',
      order: 'draft',
    },
    {
      phase: 4, from: 'operator', to: 'handle', kind: 'work_update', title: '值班席审批通过',
      text: '值班席已核对复核范围、接收岗位与验收要求。',
      action: '模拟审批',
    },
    {
      phase: 4, from: 'handle', to: 'operator', kind: 'work_order', title: '登记授权结果',
      text: '工单已审批，等待机电维护班组签收。',
      order: 'approved',
    },
    {
      phase: 4, from: 'operator', to: 'handle', kind: 'work_update', title: '提交班组签收',
      text: '值班席将机电维护班组的签收回执转交处置智能体。',
      action: '模拟签收',
    },
    {
      phase: 4, from: 'handle', to: 'operator', kind: 'work_order', title: '登记签收结果',
      text: '工单已签收，等待现场复核回执及证据。',
      order: 'acknowledged',
    },
    {
      phase: 4, from: 'operator', to: 'handle', kind: 'work_update', title: '提交现场复核回执',
      text: feedback,
      action: '模拟提交回执',
      source: ['RETURN-01', '现场复核', '复核照片与实测记录随班组回执登记。'],
    },
    {
      phase: 4, from: 'handle', to: 'operator', kind: 'work_order', title: '回执送验',
      text: '现场回执与 RETURN-01 已关联至工单，等待值班席核对。',
      order: 'awaiting_acceptance',
    },
    {
      phase: 4, from: 'operator', to: 'handle', kind: 'work_update', title: '值班席确认验收',
      text: '已核对柜号、告警日志、实测值和 RETURN-01，复核工单通过验收。',
      action: '模拟验收',
    },
    {
      phase: 5, from: 'handle', to: 'summarize', kind: 'work_order', title: '移交已验收工单',
      text: '复盘智能体收到已验收工单及其关联的证据与现场回执。',
      order: 'resolved',
    },
    {
      phase: 5, from: 'summarize', to: 'operator', kind: 'incident_report', title: '生成事件报告与候选经验',
      text: '报告记录已完成的复核工作。候选经验等待审核后入库。',
      notes: ['经验建议：同时留存告警时间、实测电流与现场照片。', '经验引用：IOT-01、RETURN-01。'],
    },
  ];

  window.roadwatchSwarmReplay = {roles, phases, order, task, acceptance, feedback, replay};
})();
