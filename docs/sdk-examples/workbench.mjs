import {createInterface} from 'node:readline/promises';
import {stdin, stdout} from 'node:process';
import {run} from './connect.mjs';
import {operator} from './operator.mjs';

await run(async (rw, {args, showError, summary, describeLast, resolved}) => {
  const [selector, id] = args;
  if (summary) {
    // A non-interactive summary may only read an existing session.
    if (selector !== '--sid' || !id || args.length !== 2) throw Object.assign(Error(), {kind:'input'});
    await rw.swarm.overview(id);
    return;
  }
  if (!id || args.length !== 2 || !['--sid', '--incident', '--evidence'].includes(selector)) {
    console.error('请指定 --sid、--incident 或 --evidence 及对应的编号。');
    process.exitCode = 1;
    return;
  }
  const sid = selector === '--sid' ? id : (await rw.swarm.start(
    selector === '--incident' ? {incidentId:id} : {evidenceId:id})).session_id;
  console.log('会话', sid);
  let displayed;
  const sub = rw.swarm.subscribe(sid, {
    onUpdate(view) {
      const visible = JSON.stringify([view.status, view.summary, view.next_step, view.pending_action]);
      if (displayed === visible) return;
      displayed = visible;
      console.log('\n当前状态', view.status, view.summary, view.next_step.label);
      if (view.pending_action) console.log('允许动作', view.pending_action.actions.join(' '));
    },
    onState(state) { console.log('订阅', state); },
    onError:showError,
  });
  const consoleInput = createInterface({input:stdin, output:stdout});
  const stop = new AbortController();
  const cancel = () => { process.exitCode = 130; stop.abort(); };
  consoleInput.on('SIGINT', cancel);
  process.once('SIGINT', cancel);
  consoleInput.once('close', () => stop.abort());
  const ask = question => consoleInput.question(question + ' > ', {signal:stop.signal});
  let after = 0n, decision;
  const seat = operator(rw, showError, console.log, resolved);
  try {
    await sub.ready;
    console.log('输入 page 翻页、inspect 核对、submit 提交、check 核查、handoff 授权交接、summary 脱敏摘要、replay 重放、report 查看报告、quit 退出。');
    while (!stop.signal.aborted) {
      const command = (await ask('命令')).trim();
      if (command === 'quit') break;
      try {
        if (command === 'page') {
          const page = await rw.swarm.timeline(sid, {after, limit:10});
          after = page.next_after;
          console.table(page.items.map(({sequence, type, summary}) => ({sequence, type, summary})));
          console.log(page.has_more ? '还有下一页' : '已到当前末尾', String(after));
        } else if (command === 'report') {
          const report = await rw.swarm.report(sid);
          console.log('报告已生成，正文字数', [...report.report_markdown].length);
          console.table(report.citations.map(({id, version}) => ({id, version})));
        } else if (command === 'summary') {
          console.log(describeLast());
        } else if (command === 'handoff') {
          seat.handoff();
        } else if (command === 'check') {
          await seat.check();
        } else if (command === 'replay') {
          await seat.replay(ask);
        } else if (seat.pending) {
          console.log('原动作仍待核查，请使用 check。');
        } else if (command === 'inspect') {
          decision = undefined;
          decision = await rw.actions.inspect(sid);
          if (!decision) { console.log('当前无人工待办。'); continue; }
          console.log('核对依据', decision.incident_id, decision.pending_action, decision.work_order,
            decision.assessment, decision.required_inputs);
          console.table(decision.evidence.gaps);
          console.table(decision.evidence.knowledge);
        } else if (command === 'submit' && decision) {
          const action = await ask('选择当前允许的动作');
          if (!decision.pending_action.actions.includes(action)) continue;
          const note = await ask('说明');
          if (!note.trim()) continue;
          const fields = {action, note};
          if (action === 'supply_photo' || action === 'feedback') {
            fields.evidence_refs = [(await ask('本次中断后新拍的同点位照片编号')).trim()];
          }
          if (await ask('确认 ' + action + ' 请输入 YES') !== 'YES') continue;
          const confirmed = decision;
          decision = undefined;
          await seat.submit(confirmed, fields);
        } else console.log('请先 inspect，或检查命令与当前状态。');
      } catch (error) { if (!stop.signal.aborted) showError(error); }
    }
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    process.off('SIGINT', cancel);
    seat.quit();
    sub.close();
    consoleInput.close();
  }
});
