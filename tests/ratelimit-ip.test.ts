import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestIp } from '../src/lib/ratelimit.ts';

test('the last X-Forwarded-For entry wins: earlier ones come from the client', () => {
  assert.equal(requestIp(new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7' })), '203.0.113.7');
});

test('a forged X-Real-Ip does not beat X-Forwarded-For', () => {
  assert.equal(requestIp(new Headers({ 'x-real-ip': '6.6.6.6', 'x-forwarded-for': '203.0.113.7' })), '203.0.113.7');
});

test('without X-Forwarded-For, X-Real-Ip, else unknown', () => {
  assert.equal(requestIp(new Headers({ 'x-real-ip': '198.51.100.2' })), '198.51.100.2');
  assert.equal(requestIp(new Headers()), 'unknown');
});
