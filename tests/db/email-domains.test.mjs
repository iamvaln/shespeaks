// domainRuleOf follows the rules stored in email_domain_rules (with the 60 s cache cleared on change). Run: npm run test:db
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
let dbName = '';
let mod;
let raw;

const urlFor = (db) => { const u = new URL(adminUrl.replace(/^postgres(ql)?:/, 'http:')); u.pathname = `/${db}`; u.search = ''; return u.toString().replace(/^http:/, 'postgres:'); };

before(async () => {
  if (!admin) return;
  dbName = `ss_domains_${crypto.randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${dbName}`);
  const url = urlFor(dbName);
  const r = spawnSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/db.mjs', 'migrate'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  process.env.DATABASE_URL = url;
  mod = await import('../../src/lib/email-domains.ts');
  raw = postgres(url, { max: 2, onnotice: () => {} });
});
after(async () => {
  if (!admin) return;
  await raw?.end();
  const db = await import('../../src/lib/db.ts');
  await db.sql().end();
  await admin.unsafe(`drop database if exists ${dbName} with (force)`);
  await admin.end();
});

test('without rules, no domain has a rule', { skip }, async () => {
  assert.equal(await mod.domainRuleOf('x@yopmail.com'), null);
  assert.equal(await mod.domainRuleOf('x@gmail.com'), null);
});

test('a block rule inserted in the table is followed once the cache is cleared', { skip }, async () => {
  assert.equal(await mod.domainRuleOf('x@sub.example-bad.cm'), null);
  await raw`insert into email_domain_rules (domain, kind) values ('example-bad.cm', 'block')`;
  mod.clearDomainRulesCache();
  assert.equal(await mod.domainRuleOf('x@sub.example-bad.cm'), 'block');
  assert.equal(await mod.domainRuleOf('x@example-bad.cm'), 'block');
});

test('an allow rule on a subdomain wins over the block rule of its parent', { skip }, async () => {
  await raw`insert into email_domain_rules (domain, kind) values ('yopmail.com', 'block'), ('ok.yopmail.com', 'allow')`;
  mod.clearDomainRulesCache();
  assert.equal(await mod.domainRuleOf('x@yopmail.com'), 'block');
  assert.equal(await mod.domainRuleOf('x@ok.yopmail.com'), 'allow');
});

test('rules are cached between calls until cleared', { skip }, async () => {
  mod.clearDomainRulesCache();
  assert.equal(await mod.domainRuleOf('x@cached-one.cm'), null);
  await raw`insert into email_domain_rules (domain, kind) values ('cached-one.cm', 'block')`;
  assert.equal(await mod.domainRuleOf('x@cached-one.cm'), null);
  mod.clearDomainRulesCache();
  assert.equal(await mod.domainRuleOf('x@cached-one.cm'), 'block');
});
