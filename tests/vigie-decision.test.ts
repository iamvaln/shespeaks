import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, mergeKept, REASON_LABELS, reasonLabel, type Changed } from '../src/lib/vigie-decision.ts';
import type { VigieCheck, VigieReason } from '../src/lib/vigie.ts';

const NEW: Changed = { isNew: true, email: false, phone: false, name: false };
const NONE: Changed = { isNew: false, email: false, phone: false, name: false };
const own = { sameMailbox: false, samePhoneInMailbox: false };
const r = (code: string, field: VigieReason['field'], severity: 'block' | 'review', detail?: string): VigieReason => ({ code, field, severity, ...(detail ? { detail } : {}) });
const ok = (reasons: VigieReason[], lineType?: string): VigieCheck => ({ ok: true, checkId: 'c1', verdict: 'allow', reasons, ...(lineType ? { lineType } : {}) });
const run = (check: VigieCheck, o: { changed?: Changed; domainRule?: 'allow' | null; own?: typeof own; keepEmail?: string } = {}) =>
  decide({ check, changed: o.changed ?? NEW, domainRule: o.domainRule ?? null, own: o.own ?? own, email: 'a@b.cm', keepEmail: o.keepEmail });

test('an admin block rule is not decide\'s: the caller refuses the address before Vigie is asked', () => {
  // the type no longer admits 'block'; a JavaScript caller passing it anyway gets no refusal out of decide
  const d = decide({ check: { ok: false, reason: 'timeout' }, changed: NEW, domainRule: 'block' as unknown as null, own, email: 'a@b.cm' });
  assert.deepEqual(d, { kind: 'accept', vigie: null });
});

test('Vigie failure accepts unverified', () => {
  assert.deepEqual(run({ ok: false, reason: 'network' }), { kind: 'accept', vigie: null });
});

test('a new dossier counts every field', () => {
  const d = run(ok([r('ip_vpn', 'ip', 'review')]));
  assert.equal(d.kind, 'accept');
  assert.equal(d.kind === 'accept' && d.vigie?.verdict, 'review');
});

test('a number change ignores email and ip reasons', () => {
  const d = run(ok([r('email_disposable_domain', 'email', 'block'), r('ip_vpn', 'ip', 'review')]), { changed: { ...NONE, phone: true } });
  assert.equal(d.kind, 'accept');
  assert.equal(d.kind === 'accept' && d.vigie?.verdict, 'allow');
});

test('a name change counts display_name impersonation', () => {
  assert.equal(run(ok([r('impersonation', 'display_name', 'block')]), { changed: { ...NONE, name: true } }).kind, 'refuse');
});

test('admin allow rule lifts domain reasons only', () => {
  assert.equal(run(ok([r('email_disposable_domain', 'email', 'block'), r('impersonation', 'display_name', 'block')]), { domainRule: 'allow' }).kind, 'refuse');
  const d = run(ok([r('email_disposable_domain', 'email', 'block')]), { domainRule: 'allow' });
  assert.equal(d.kind, 'accept');
  assert.equal(d.kind === 'accept' && d.vigie?.verdict, 'allow');
});

test('admin allow rule lifts a typo too: no suggestion, the address is kept as typed', () => {
  const d = run(ok([r('email_domain_typo', 'email', 'review', 'gmail.com')]), { domainRule: 'allow' });
  assert.deepEqual(d, { kind: 'accept', vigie: { checkId: 'c1', verdict: 'allow', reasons: [] } });
  const e = run(ok([r('email_domain_typo', 'email', 'review', 'gmail.com'), r('ip_vpn', 'ip', 'review')]), { domainRule: 'allow' });
  assert.deepEqual(e, { kind: 'accept', vigie: { checkId: 'c1', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }] } });
});

test('a reason code named like an Object property never throws', () => {
  for (const code of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.deepEqual(run(ok([r(code, 'email', 'block')])), { kind: 'refuse', reasons: [{ code, field: 'email' }] }, code);
    assert.equal(reasonLabel(code), code, code);
  }
});

test('her own dossiers are not duplicates', () => {
  const a = run(ok([r('email_alias_of_existing_account', 'email', 'block')]), { own: { ...own, sameMailbox: true } });
  assert.equal(a.kind === 'accept' && a.vigie?.verdict, 'allow');
  const b = run(ok([r('phone_already_used', 'phone', 'review')]), { own: { ...own, sameMailbox: true } });
  assert.equal(b.kind === 'accept' && b.vigie?.verdict, 'review');
  const c = run(ok([r('phone_already_used', 'phone', 'review')]), { own: { ...own, samePhoneInMailbox: true } });
  assert.equal(c.kind === 'accept' && c.vigie?.verdict, 'allow');
});

test('typo comes first, even when blocked', () => {
  assert.deepEqual(run(ok([r('email_disposable_domain', 'email', 'block'), r('email_domain_typo', 'email', 'review', 'gmail.com')])),
    { kind: 'field', errors: { P4: 'email_typo' }, suggestion: 'gmail.com', keepable: false });
  const d = run(ok([r('email_domain_typo', 'email', 'review', 'gmail.com')]));
  assert.equal(d.kind === 'field' && d.keepable, true);
});

test('keepEmail only covers the exact address', () => {
  const typo = ok([r('email_domain_typo', 'email', 'review', 'gmail.com')]);
  const kept = run(typo, { keepEmail: 'a@b.cm' });
  assert.equal(kept.kind, 'accept');
  assert.equal(kept.kind === 'accept' && kept.vigie?.verdict, 'review');
  const other = run(typo, { keepEmail: 'x@b.cm' });
  assert.equal(other.kind === 'field' && other.errors.P4, 'email_typo');
});

test('line type', () => {
  assert.deepEqual(run(ok([], 'fixed_line')), { kind: 'field', errors: { P3: 'invalid_whatsapp' } });
  for (const t of ['fixed_line_or_mobile', 'voip', 'unknown', undefined]) assert.equal(run(ok([], t)).kind, 'accept');
  assert.equal(run(ok([], 'fixed_line'), { changed: { ...NONE, email: true } }).kind, 'accept');
});

test('field errors when every block reason is a typing error', () => {
  assert.deepEqual(run(ok([r('email_domain_no_mail', 'email', 'block'), r('phone_invalid', 'phone', 'block')])),
    { kind: 'field', errors: { P4: 'undeliverable_email', P3: 'invalid_whatsapp' } });
  assert.equal(run(ok([r('email_domain_no_mail', 'email', 'block'), r('email_disposable_domain', 'email', 'block')])).kind, 'refuse');
});

test('accepted reasons keep code and field only', () => {
  const d = run(ok([r('ip_vpn', 'ip', 'review', 'x')]));
  assert.deepEqual(d.kind === 'accept' && d.vigie, { checkId: 'c1', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }] });
});

test('every Vigie code has a coach label', () => {
  for (const c of ['email_invalid_syntax', 'email_domain_no_mail', 'email_disposable_domain', 'email_domain_typo', 'email_mailbox_not_found', 'email_catch_all', 'email_role_account', 'email_alias_of_existing_account', 'phone_invalid', 'phone_not_mobile', 'phone_known_disposable', 'phone_voip', 'phone_country_mismatch_ip', 'phone_already_used', 'ip_tor', 'ip_vpn', 'ip_datacenter', 'ip_velocity', 'impersonation', 'impersonation_lookalike'])
    assert.ok(REASON_LABELS[c]?.length > 0, c);
  assert.equal(reasonLabel('nouveau'), 'nouveau');
});

// ---- a re-check of some fields keeps what was said of the others -------------------------------------------------------------
test('mergeKept: a name re-check with no reason keeps the stored ip flag', () => {
  const m = mergeKept([{ code: 'ip_vpn', field: 'ip' }], { checkId: 'c2', verdict: 'allow', reasons: [] }, ['display_name']);
  assert.deepEqual(m, { kept: { checkId: 'c2', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }] }, newReason: false });
});

test('mergeKept: a phone re-check that returns nothing replaces the stored phone reason', () => {
  const m = mergeKept([{ code: 'phone_voip', field: 'phone' }], { checkId: 'c3', verdict: 'allow', reasons: [] }, ['phone']);
  assert.deepEqual(m, { kept: { checkId: 'c3', verdict: 'allow', reasons: [] }, newReason: false });
});

test('mergeKept: a new reason on a re-checked field is new', () => {
  const m = mergeKept([{ code: 'ip_vpn', field: 'ip' }], { checkId: 'c4', verdict: 'review', reasons: [{ code: 'phone_voip', field: 'phone' }] }, ['phone']);
  assert.deepEqual(m.kept.reasons, [{ code: 'ip_vpn', field: 'ip' }, { code: 'phone_voip', field: 'phone' }]);
  assert.equal(m.kept.verdict, 'review'); assert.equal(m.newReason, true);
});

test('mergeKept: the same reason found again is kept once and is not new', () => {
  const stored = [{ code: 'phone_voip', field: 'phone' }, { code: 'ip_vpn', field: 'ip' }];
  const m = mergeKept(stored, { checkId: 'c5', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }, { code: 'phone_voip', field: 'phone' }] }, ['phone']);
  assert.deepEqual(m.kept.reasons, [{ code: 'ip_vpn', field: 'ip' }, { code: 'phone_voip', field: 'phone' }]);
  assert.equal(m.newReason, false);
});

test('mergeKept: nothing stored (an unverified dossier) takes the new result', () => {
  const m = mergeKept(null, { checkId: 'c6', verdict: 'review', reasons: [{ code: 'email_role_account', field: 'email' }] }, ['email']);
  assert.deepEqual(m, { kept: { checkId: 'c6', verdict: 'review', reasons: [{ code: 'email_role_account', field: 'email' }] }, newReason: true });
});
