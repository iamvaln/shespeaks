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
  const prod = consoleLine(m, { NODE_ENV: 'production', DEPLOY_ENV: 'production' });
  assert.ok(!/\d{6}/.test(prod), prod);
  assert.ok(!prod.includes('Ton code'), prod);
  assert.match(prod, /coach_code → a@example\.org/);
  const welcome = consoleLine({ kind: 'candidate_welcome', to: 'b@example.org', subject: 'Bienvenue Awa', text: 'Bonjour Awa' }, { NODE_ENV: 'production', DEPLOY_ENV: 'production' });
  assert.ok(!welcome.includes('Awa'), welcome);
  // Fail closed: a production build whose DEPLOY_ENV is missing or mistyped hides the content too.
  for (const DEPLOY_ENV of [undefined, '', 'prod', 'Production', 'staging'])
    assert.ok(!/\d{6}/.test(consoleLine(m, { NODE_ENV: 'production', DEPLOY_ENV })), String(DEPLOY_ENV));
  // Preprod (also CI) and local development read the code there, as before.
  for (const DEPLOY_ENV of ['preprod', ' Preprod '])
    assert.ok(consoleLine(m, { NODE_ENV: 'production', DEPLOY_ENV }).includes('123456'), DEPLOY_ENV);
  const dev = consoleLine(m, { NODE_ENV: 'development' });
  assert.ok(dev.includes('123456') && dev.startsWith('[mail:logged] coach_code → a@example.org'), dev);
});

test('her link to stop the emails is not kept in the log', () => {
  const kept = logText({ kind: 'candidate_reminder_1', text: 'Ne plus recevoir ces emails : https://x.test/desabonnement?d=7.abc-DEF_1&lang=fr' });
  assert.ok(!kept.includes('7.abc') && kept.endsWith('&lang=fr'));
});
