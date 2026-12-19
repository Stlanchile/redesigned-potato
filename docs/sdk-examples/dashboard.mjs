import {run} from './connect.mjs';

await run(async (rw, {output, showError}) => {
  const health = await rw.runtime.health();
  const caps = await rw.runtime.capabilities();
  output.log('HTTP', health.status, '部署能力', caps.swarm);
  const ready = await rw.runtime.ready();
  output.log('Live 接单', ready.ready, ready.reason_code);
  const {agents} = await rw.agents.list();
  output.table(agents.map(({id, name, duty}) => ({id, name, duty})));
  try {
    const status = await rw.runtime.status();
    output.table(status.components);
    for (const step of status.next_steps) output.log(step);
  } catch (error) {
    output.log('运行状态暂不可用。');
    if (error.status === 403) throw error;
    showError(error);
  }
  if (ready.reason_code === 'LIVE_DISABLED') return;
  const team = await rw.agents.status();
  output.log(team.total_sessions ? '本实例会话' : '当前空场', team.total_sessions);
  output.table(team.agents);
  output.log('操作席待办', team.human_pending_count, team.pending_truncated ? '仅显示前一部分' : '');
  output.table(team.pending_items);
});
