import {run, showError} from './connect.mjs';

await run(async rw => {
  const health = await rw.runtime.health();
  const caps = await rw.runtime.capabilities();
  console.log('HTTP', health.status, '部署能力', caps.swarm);
  const ready = await rw.runtime.ready();
  console.log('Live 接单', ready.ready, ready.reason_code);
  const {agents} = await rw.agents.list();
  console.table(agents.map(({id, name, duty}) => ({id, name, duty})));
  try {
    const status = await rw.runtime.status();
    console.table(status.components);
    for (const step of status.next_steps) console.log(step);
  } catch (error) {
    console.error('运行状态暂不可用。');
    showError(error);
  }
  if (ready.reason_code === 'LIVE_DISABLED') return;
  const team = await rw.agents.status();
  console.log(team.total_sessions ? '本实例会话' : '当前空场', team.total_sessions);
  console.table(team.agents);
  console.log('操作席待办', team.human_pending_count, team.pending_truncated ? '仅显示前一部分' : '');
  console.table(team.pending_items);
});
