import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logText, logSubject, consoleLine } from '../src/lib/maillog.ts';

const TOKEN = 'WRGZX_BJx3jplOT38fwmdnJvXScFsZdZn2FN0vjLjcM';

test('email log: one-time coach login and invitation links are not kept', () => {
  for (const kind of ['coach_login', 'coach_invite']) {
    const out = logText({ kind, text: `Bonjour,\nOuvre https://shespeaks.example/admin/verify?token=${TOKEN}\nMerci` });
    assert.ok(!out.includes(TOKEN), `${kind}: token removed`);
    assert.match(out, /\/admin\/verify\?token=\(lien à usage unique, non conservé\)\nMerci/, `${kind}: the log says why and the rest is intact`);
  }
});

test('email log: every other email is kept as it is', () => {
  const text = `Ton lien : https://shespeaks.example/reprendre/${TOKEN}`;
  for (const kind of ['candidate_started', 'candidate_confirmation', 'candidate_reminder_1', 'coach_new_diagnostic'])
    assert.equal(logText({ kind, text }), text, kind);
});

test('email log: login codes are masked in subject and text, for candidates and coaches', () => {
  for (const kind of ['candidate_code', 'coach_code']) {
    assert.equal(logSubject({ kind, subject: 'Ton code SheSpeaks : 123456' }), 'Ton code SheSpeaks : ••••••', kind);
    assert.equal(logText({ kind, text: 'Code 654321 et 007007.' }), 'Code •••••• et ••••••.', kind);
  }
  assert.equal(logSubject({ kind: 'candidate_started', subject: 'Code 123456' }), 'Code 123456');
  assert.equal(logText({ kind: 'candidate_started', text: '123456' }), '123456');
});

test('console line of an email that is not sent: never its content on the production stack', () => {
  const m = { kind: 'coach_code', to: 'a@example.org', subject: 'Ton code SheSpeaks : 123456', text: 'Ton code : 123456' };
  const prod = consoleLine(m, { DEPLOY_ENV: 'production' });
  assert.ok(!/\d{6}/.test(prod), prod);
  assert.ok(!prod.includes('Ton code'), prod);
  assert.match(prod, /coach_code → a@example\.org/);
  const welcome = consoleLine({ kind: 'candidate_welcome', to: 'b@example.org', subject: 'Bienvenue Awa', text: 'Bonjour Awa' }, { DEPLOY_ENV: 'production' });
  assert.ok(!welcome.includes('Awa'), welcome);
  // Preprod, CI and local development read the code there, as before.
  const pre = consoleLine(m, { DEPLOY_ENV: 'preprod' });
  assert.ok(pre.includes('123456') && pre.startsWith('[mail:logged] coach_code → a@example.org'), pre);
  assert.ok(consoleLine(m, {}).includes('123456'));
});
