import { test } from 'node:test';
import assert from 'node:assert/strict';
import { domainOf, matchesDomain, ruleKind } from '../src/lib/email-domains.ts';

const k = (email: string, rules: { domain: string; kind: 'block' | 'allow' }[] = []) => ruleKind(domainOf(email), rules);

test('domainOf: lowercase, trimmed, IDN to ASCII', () => {
  assert.equal(domainOf('  Ana@GMAIL.com '), 'gmail.com');
  assert.equal(domainOf('a@bücher.example'), 'xn--bcher-kva.example');
  assert.equal(domainOf('no-at-sign'), 'no-at-sign');
});

test('matchesDomain: equal, or a subdomain at a dot', () => {
  assert.equal(matchesDomain('a.com', 'a.com'), true);
  assert.equal(matchesDomain('mail.a.com', 'a.com'), true);
  assert.equal(matchesDomain('nota.com', 'a.com'), false);
});

test('admin block rules cover the domain and its subdomains', () => {
  const rules = [{ domain: 'example-bad.cm', kind: 'block' as const }];
  assert.equal(k('x@example-bad.cm', rules), 'block');
  assert.equal(k('x@sub.example-bad.cm', rules), 'block');
  assert.equal(k('x@example-good.cm', rules), null);
  assert.equal(k('x@notexample-bad.cm', rules), null);
});

test('an allow rule wins over a block rule', () => {
  assert.equal(k('x@yopmail.com', [{ domain: 'yopmail.com', kind: 'allow' }]), 'allow');
  assert.equal(k('x@a.b.com', [{ domain: 'b.com', kind: 'block' }, { domain: 'a.b.com', kind: 'allow' }]), 'allow');
});

test('normaliseRuleDomain: lowercase, trim, strips @ and *., refuses malformed input', async () => {
  const { normaliseRuleDomain: n } = await import('../src/lib/email-domains.ts');
  assert.equal(n('  @Example.ORG '), 'example.org');
  assert.equal(n('*.Example.org'), 'example.org');
  assert.equal(n('bücher.example'), 'xn--bcher-kva.example');
  for (const bad of ['', '   ', '@', 'localhost', 'a b.com', 'a@b.com', '-a.com', 'a..com', 'http://a.com']) assert.equal(n(bad), '', bad);
});

test('a trailing dot does not dodge a block rule', () => {
  assert.equal(domainOf('x@example-bad.cm.'), 'example-bad.cm');
  assert.equal(k('x@sub.example-bad.cm.', [{ domain: 'example-bad.cm', kind: 'block' }]), 'block');
});

test('ruleKind: allow wins, subdomains match, none is null', () => {
  assert.equal(ruleKind('a.cm', [{ domain: 'a.cm', kind: 'block' }, { domain: 'a.cm', kind: 'allow' }]), 'allow');
  assert.equal(ruleKind('sub.a.cm', [{ domain: 'a.cm', kind: 'block' }]), 'block');
  assert.equal(ruleKind('b.cm', [{ domain: 'a.cm', kind: 'block' }]), null);
  assert.equal(ruleKind('a.cm', []), null);
});
