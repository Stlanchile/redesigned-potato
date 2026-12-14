import assert from 'node:assert/strict';
import test from 'node:test';
import {completed} from '../frontend/dev/test-reporter.mjs';

function summary(file, changes = {}) {
  const counts = {tests: 1, passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0, ...changes};
  return {type: 'test:summary', data: {file, success: true, counts}};
}

test('the reporter rejects missing, duplicate and mismatched completion events', async () => {
  const start = summary('sample');
  const end = summary();
  for (const events of [[], [start], [end], [start, end, end], [start, start, end]]) {
    await assert.rejects(Array.fromAsync(completed(events)), /summary|Incomplete/);
  }
});

test('the reporter rejects empty, skipped, cancelled and incomplete suites', async () => {
  for (const changes of [{tests: 0, passed: 0}, {passed: 0}, {cancelled: 1}, {skipped: 1}, {todo: 1}]) {
    await assert.rejects(Array.fromAsync(completed([summary('sample', changes), summary(undefined, changes)])),
      /Incomplete/);
  }
});
