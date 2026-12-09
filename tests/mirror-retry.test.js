import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withMirrorRetry } from '../scripts/mirror-retry.mjs';

test('429 respects Retry-After and a shared cooldown before retrying', async () => {
  const state = { resumeAt: 1500 };
  let time = 1000, calls = 0;
  const waits = [];
  const result = await withMirrorRetry(async () => {
    if (++calls === 1) throw Object.assign(new Error('429'), { retryAfter: 4000, retryable: true });
    return 'bytes';
  }, state, { now: () => time, sleep: async ms => { waits.push(ms); time += ms; } });
  assert.equal(result, 'bytes'); assert.deepEqual(waits, [500, 4000]); assert.equal(calls, 2);
});

test('bad response, local disk failures and overlong Retry-After do not hammer a mirror', async () => {
  for (const fields of [{ retryable: false }, { code: 'ENOSPC' }, { retryAfter: 100000 }]) {
    let calls = 0;
    await assert.rejects(withMirrorRetry(async () => { calls++; throw Object.assign(new Error('stop'), fields); },
      { resumeAt: 0 }, { sleep: () => assert.fail('unexpected wait') }), /stop/);
    assert.equal(calls, 1);
  }
});

test('bounded transient retries, then fail with the source error', async () => {
  let time = 0, calls = 0;
  await assert.rejects(withMirrorRetry(async () => { calls++; throw new Error('503'); }, { resumeAt: 0 },
    { now: () => time, sleep: async ms => { time += ms; } }), /503/);
  assert.equal(calls, 4); assert.equal(time, 10500);
});
