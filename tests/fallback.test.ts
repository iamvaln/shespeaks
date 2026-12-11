import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orFallback } from '../src/lib/fallback.ts';

test('orFallback: the value when the work succeeds', async () => {
  assert.equal(await orFallback(async () => 7, 0, 'x'), 7);
});

test('orFallback: the fallback, and a log line naming what failed, when the work throws', async (t) => {
  const logged: unknown[][] = [];
  t.mock.method(console, 'error', (...a: unknown[]) => { logged.push(a); });
  assert.deepEqual(await orFallback(async () => { throw new Error('connection refused'); }, [], 'talks'), []);
  assert.equal(logged.length, 1);
  assert.match(String(logged[0].join(' ')), /talks.*connection refused/);
});
