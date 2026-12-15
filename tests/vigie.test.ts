import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { checkContact, linkAccount, forgetAccount, setVigieFetch, toE164, vigieEnabled } from '../src/lib/vigie.ts';

type Call = { url: string; init: RequestInit };
const KEY = 'vk_secret_key_123';
let calls: Call[] = [];
let logs: { level: 'warn' | 'error'; text: string }[] = [];
const realWarn = console.warn;
const realError = console.error;
const saved = { url: process.env.VIGIE_URL, key: process.env.VIGIE_API_KEY };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fake = (answer: () => Response | Promise<Response>) => setVigieFetch((async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return answer(); }) as typeof fetch);
const on = () => { process.env.VIGIE_URL = 'https://vigie.example.org'; process.env.VIGIE_API_KEY = KEY; };
const ok200 = { check_id: 'chk_1', verdict: 'review', score: 40, reasons: [{ code: 'phone_voip', field: 'phone', severity: 'review' }], unknown: [], phone: { line_type: 'voip', country: 'CM' } };
const sent = () => JSON.parse(String(calls[0].init.body));

beforeEach(() => {
  calls = []; logs = [];
  console.warn = (...a: unknown[]) => { logs.push({ level: 'warn', text: a.join(' ') }); };
  console.error = (...a: unknown[]) => { logs.push({ level: 'error', text: a.join(' ') }); };
  on();
});
afterEach(() => {
  console.warn = realWarn; console.error = realError;
  setVigieFetch(null);
  if (saved.url === undefined) delete process.env.VIGIE_URL; else process.env.VIGIE_URL = saved.url;
  if (saved.key === undefined) delete process.env.VIGIE_API_KEY; else process.env.VIGIE_API_KEY = saved.key;
});

test('disabled without both variables', async () => {
  fake(() => json(200, ok200));
  for (const drop of ['VIGIE_URL', 'VIGIE_API_KEY']) {
    on(); delete process.env[drop];
    assert.equal(vigieEnabled(), false);
    assert.deepEqual(await checkContact({ email: 'a@b.cm' }), { ok: false, reason: 'disabled' });
    await linkAccount('chk_1', 7);
    assert.equal(await forgetAccount(7), true, 'disabled: nothing to forget, nothing to report');
  }
  assert.equal(calls.length, 0);
  assert.equal(vigieEnabled({ VIGIE_URL: 'https://x', VIGIE_API_KEY: 'k' }), true);
  assert.equal(vigieEnabled({ VIGIE_URL: 'https://x', VIGIE_API_KEY: '' }), false);
});

test('sends the check', async () => {
  fake(() => json(200, ok200));
  await checkContact({ email: 'a@b.cm', phone: '+237 677 12 34 56', ip: '102.244.1.10', name: 'Awa', accountRef: 42 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://vigie.example.org/v1/check');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${KEY}`);
  assert.deepEqual(sent(), { email: 'a@b.cm', phone: '+237677123456', ip: '102.244.1.10', display_name: 'Awa', account_ref: '42' });
  assert.ok(calls[0].init.signal);
});

test('omits what is missing', async () => {
  fake(() => json(200, ok200));
  await checkContact({ email: 'a@b.cm', ip: 'unknown', name: '  ' });
  await checkContact({ email: 'a@b.cm', ip: '1.2.3.4:80' });
  for (const c of calls) {
    const b = JSON.parse(String(c.init.body));
    assert.deepEqual(b, { email: 'a@b.cm' });
  }
});

test('reads a 200', async () => {
  fake(() => json(200, ok200));
  assert.deepEqual(await checkContact({ email: 'a@b.cm' }), { ok: true, checkId: 'chk_1', verdict: 'review', reasons: ok200.reasons, lineType: 'voip' });
  for (const phone of [undefined, { line_type: 7, country: 'CM' }]) {
    fake(() => json(200, { ...ok200, phone }));
    const r = await checkContact({ email: 'a@b.cm' });
    assert.ok(r.ok);
    assert.equal('lineType' in r, false);
  }
});

test('unexpected 200 body is a failure', async () => {
  for (const body of [{ ...ok200, verdict: 'maybe' }, { ...ok200, reasons: undefined }, { ...ok200, check_id: 5 }]) {
    fake(() => json(200, body));
    assert.deepEqual(await checkContact({ email: 'a@b.cm' }), { ok: false, reason: 'bad_body' });
  }
  const r0 = ok200.reasons[0];
  for (const bad of [null, 'x', { ...r0, code: '' }, { ...r0, code: 3 }, { ...r0, field: 'phone_number' }, { ...r0, field: undefined }, { ...r0, severity: 'allow' }, { ...r0, severity: undefined }, { ...r0, detail: 5 }, { ...r0, detail: 'x'.repeat(321) }]) {
    fake(() => json(200, { ...ok200, reasons: [r0, bad] }));
    assert.deepEqual(await checkContact({ email: 'a@b.cm' }), { ok: false, reason: 'bad_body' });
  }
  fake(() => json(200, { ...ok200, reasons: [{ ...r0, detail: 'x'.repeat(320) }, { code: 'email_invalid_syntax', field: 'email', severity: 'block' }] }));
  assert.equal((await checkContact({ email: 'a@b.cm' })).ok, true);
  fake(() => new Response('<html>', { status: 200 }));
  assert.deepEqual(await checkContact({ email: 'a@b.cm' }), { ok: false, reason: 'bad_body' });
});

test('failures never throw', async () => {
  setVigieFetch((async () => { throw new DOMException('t', 'TimeoutError'); }) as typeof fetch);
  assert.deepEqual(await checkContact({ email: 'a@b.cm' }), { ok: false, reason: 'timeout' });
  setVigieFetch((async () => { throw new TypeError('fetch failed'); }) as typeof fetch);
  assert.deepEqual(await checkContact({ email: 'a@b.cm' }), { ok: false, reason: 'network' });
  for (const status of [401, 422, 429, 500]) {
    fake(() => new Response(status === 429 ? 'slow down' : JSON.stringify({ error: { code: 'x' } }), { status }));
    assert.deepEqual(await checkContact({ email: 'a@b.cm' }), { ok: false, reason: 'http', status });
  }
});

test('logs', async () => {
  const secrets = ['a@b.cm', '677123456', '102.244.1.10', KEY];
  const run = async (answer: () => Response | Promise<Response>) => {
    logs = [];
    setVigieFetch((async () => answer()) as typeof fetch);
    await checkContact({ email: 'a@b.cm', phone: '+237677123456', ip: '102.244.1.10', name: 'Awa' });
    return logs;
  };
  for (const status of [401, 422]) assert.deepEqual((await run(() => new Response('{}', { status }))).map((l) => l.level), ['error']);
  for (const status of [429, 500]) assert.deepEqual((await run(() => new Response('{}', { status }))).map((l) => l.level), ['warn']);
  assert.deepEqual((await run(() => { throw new DOMException('t', 'TimeoutError'); })).map((l) => l.level), ['warn']);
  assert.deepEqual((await run(() => { throw new TypeError(`fetch failed a@b.cm ${KEY}`); })).map((l) => l.level), ['warn']);
  const bad = await run(() => json(200, { verdict: 'maybe', email: 'a@b.cm' }));
  assert.deepEqual(bad.map((l) => l.level), ['error'], 'an unreadable answer is a bug to look at, not a success');
  assert.equal(bad[0].text, 'vigie: /v1/check réponse illisible');
  const all = (await run(() => new Response('{}', { status: 401 }))).map((l) => l.text).join('\n');
  for (const s of secrets) assert.ok(!all.includes(s), s);
  assert.match(all, /vigie: \/v1\/check 401/);
});

test('links and forgets', async () => {
  fake(() => new Response(null, { status: 201 }));
  await linkAccount('chk_1', 7);
  assert.equal(calls[0].url, 'https://vigie.example.org/v1/accounts');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(sent(), { check_id: 'chk_1', account_ref: '7' });
  fake(() => new Response(null, { status: 204 }));
  assert.equal(await forgetAccount(7), true);
  assert.equal(calls[1].url, 'https://vigie.example.org/v1/accounts/7');
  assert.equal(calls[1].init.method, 'DELETE');
  setVigieFetch((async () => { throw new TypeError('down'); }) as typeof fetch);
  await linkAccount('chk_1', 7);
  logs = [];
  assert.equal(await forgetAccount(7), false, 'Vigie down: not confirmed');
  assert.ok(logs.some((l) => l.level === 'error' && /forget|oubli/i.test(l.text)), JSON.stringify(logs));
  fake(() => new Response('{}', { status: 500 }));
  logs = [];
  assert.equal(await forgetAccount(7), false);
  assert.ok(logs.some((l) => l.level === 'error'), JSON.stringify(logs));
  fake(() => new Response('{}', { status: 404 }));
  assert.equal(await forgetAccount(8), true, '404: already unknown');
});

test('toE164', () => {
  assert.equal(toE164('+237 677 12 34 56'), '+237677123456');
  assert.equal(toE164('abc'), null);
});
