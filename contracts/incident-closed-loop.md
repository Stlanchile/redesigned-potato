# 联合演练接口增量

保持 55 个 HTTP 操作及 7 个模拟设备操作。原有历史记录可以省略新增字段。浏览器不得自行指定联动状态或授权依据。

- GET /api/missions/{mid} 的 incidents[].assessment 提供批次修订、摘要和 blocked 或 corroborated 状态。后者包含会话、消息、决定摘要及必要告警引用。lesson_choices 按任务修订顺序返回人工选择。
- POST /api/device-operations 的关联提案在 proposal.context.assessment 保存决定。提交、授权和确认下发重新检查。409 assessment_blocked 表示当前没有可执行研判，scope_conflict 表示原范围变化。相同 action_id 和正文重放原回执，另查详情获得当前状态。
- GET /api/missions/{mid}/history 使用 target_id 及可选 observation_id 返回 precedents，包含经验版本、来源任务、事件、工单、反馈编号和退回说明。
- POST /api/missions/{mid}/actions 使用 choose_lesson，提供 action_id、expected_revision、observation_id、document_id、version 及布尔 adopt。服务端重查资格和任务版本，失效返回 409。采纳记录不改变设备、工单或正式复检要求。
