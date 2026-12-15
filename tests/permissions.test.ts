import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PERMISSIONS, ROLE_GRANTS, isRole, reachOf } from '../src/lib/permissions.ts';

test('coach grants exactly the six candidate permissions, own', () => {
  assert.deepEqual(Object.entries(ROLE_GRANTS.coach).sort(([a], [b]) => (a < b ? -1 : 1)), [
    ['candidates.follow', 'own'],
    ['candidates.message', 'own'],
    ['candidates.photos', 'own'],
    ['candidates.subject', 'own'],
    ['candidates.view', 'own'],
    ['talks.prepare', 'own'],
  ]);
});

test('admin grants every permission, all', () => {
  assert.equal(PERMISSIONS.length, 20);
  assert.ok(PERMISSIONS.every((p) => ROLE_GRANTS.admin[p] === 'all'));
});

test('reachOf takes the widest', () => {
  assert.equal(reachOf(['coach', 'admin'], 'candidates.view'), 'all');
  assert.equal(reachOf(['coach'], 'candidates.view'), 'own');
  assert.equal(reachOf(['coach'], 'talks.publish'), null);
  assert.equal(reachOf([], 'candidates.view'), null);
});

test('isRole', () => {
  assert.equal(isRole('admin'), true);
  assert.equal(isRole('coach'), true);
  for (const v of ['volontaire', '', undefined, '__proto__']) assert.equal(isRole(v), false);
});
