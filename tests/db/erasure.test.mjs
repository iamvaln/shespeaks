// Erasing a candidate (the privacy page promises it): the email log must forget her too, not only the candidates table.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import postgres from 'postgres';
import './next-stub.mjs';
import { resolveDatabaseUrl } from '../../src/lib/env.ts';

const adminUrl = resolveDatabaseUrl(process.env);
const skip = adminUrl ? false : 'DATABASE_URL not set';
const admin = adminUrl ? postgres(adminUrl, { max: 1, onnotice: () => {} }) : null;
let dbName = ''; let db; let mail; let raw;
const urlFor = (d) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${d}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_er_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url; process.env.SESSION_SECRET = 'test-secret'; delete process.env.RESEND_API_KEY;
  db = await import('../../src/lib/db.ts');
  mail = await import('../../src/lib/mail.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
});
after(async () => {
  if (!admin) return;
  await raw?.end(); await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`); await admin.end();
});

test('forgetting a candidate removes every logged email about her and keeps the others', { skip }, async () => {
  const [{ id: her }] = await raw`insert into candidates (token, name, email, whatsapp) values ('tok-her', 'Awa Test', 'Awa.Test@example.org', '+237612345678') returning id`;
  const [{ id: other }] = await raw`insert into candidates (token, name, email) values ('tok-other', 'Bea Autre', 'bea@example.org') returning id`;
  await mail.sendMail({ kind: 'candidate_welcome', to: 'awa.test@example.org', subject: 'Bienvenue', text: 'Bonjour Awa', candidateId: her });
  await mail.sendMail({ kind: 'coach_new_diagnostic', to: 'coach@example.org', subject: 'Nouveau dossier', text: 'Awa Test, +237612345678', candidateId: her });
  await mail.sendMail({ kind: 'candidate_access_link', to: 'awa.test@example.org', subject: 'Ton lien', text: 'Voici ton lien' });
  await mail.sendMail({ kind: 'coach_stalled_digest', to: 'coach@example.org', subject: 'En attente', text: 'Awa Test — awa.test@example.org\nBea Autre — bea@example.org' });
  await mail.sendMail({ kind: 'candidate_welcome', to: 'bea@example.org', subject: 'Bienvenue', text: 'Bonjour Bea', candidateId: other });
  assert.equal((await raw`select count(*)::int as n from email_log`)[0].n, 5);

  await mail.forgetEmailsOf(her);

  const left = await raw`select kind, to_addr, body_text from email_log order by id`;
  assert.deepEqual(left.map((m) => m.to_addr), ['bea@example.org'], 'her emails, the coaches’ notice about her and the digest naming her are gone');
  assert.equal(left.some((m) => /awa/i.test(m.body_text)), false);
});

test('a candidate without an email is forgotten by her id alone', { skip }, async () => {
  await raw`delete from email_log`;
  const [{ id }] = await raw`insert into candidates (token, name) values ('tok-noemail', 'Sans Email') returning id`;
  await mail.sendMail({ kind: 'coach_new_diagnostic', to: 'coach@example.org', subject: 'Nouveau dossier', text: 'Sans Email', candidateId: id });
  await mail.sendMail({ kind: 'coach_stalled_digest', to: 'coach@example.org', subject: 'En attente', text: 'Quelqu’un d’autre' });
  await mail.forgetEmailsOf(id);
  assert.deepEqual((await raw`select kind from email_log`).map((m) => m.kind), ['coach_stalled_digest']);
});
