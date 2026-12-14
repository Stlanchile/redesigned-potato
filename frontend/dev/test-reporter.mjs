import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

export async function* completed(source) {
  let total = 0;
  let final;
  for await (const event of source) {
    if (event.type !== 'test:summary') {
      continue;
    }
    const {counts, file, success} = event.data;
    if (final || !success || !Number.isSafeInteger(counts.tests) || counts.tests <= 0 ||
        counts.tests !== counts.passed ||
        ['failed', 'cancelled', 'skipped', 'todo'].some(key => counts[key] !== 0)) {
      throw Error('Incomplete Node test suite');
    }
    if (file) total += counts.tests;
    else final = counts;
  }
  if (!final || final.tests !== total) throw Error('Missing or inconsistent Node test summary');
  if (process.env.RW_CHECK_DIR) {
    writeFileSync(join(process.env.RW_CHECK_DIR, 'node.json'), JSON.stringify(final));
  }
}

export default completed;
