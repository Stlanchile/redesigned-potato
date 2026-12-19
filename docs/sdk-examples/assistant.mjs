import {run} from './connect.mjs';

await run(async rw => {
  const view = await rw.swarm.overview(process.argv[2]);
  const {stage, summary, assessment, evidence, next_step} = view;
  console.log('阶段', stage, summary);
  console.log('有效风险', assessment?.severity ?? 'unassessed', '依据', assessment?.basis ?? '尚无研判');
  console.log('研判引用', assessment?.evidence_refs ?? [], assessment?.knowledge_refs ?? []);
  console.table(evidence.gaps);
  for (const gap of evidence.gaps.filter(item => item.kind === 'conflict')) {
    console.table(gap.evidence_refs.map(id => {
      const row = evidence.sensors.find(item => item.id === id);
      return {id, source:row?.source_id, at:row?.observed_at, value:row?.value ?? '待核对'};
    }));
  }
  console.log('下一步', next_step.owner, next_step.label);
});
