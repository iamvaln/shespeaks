import { test } from 'node:test';
import assert from 'node:assert/strict';
import { domainOf, matchesDomain, pureDomainVerdict, ruleKind } from '../src/lib/email-domains.ts';

const disposable = new Set(['yopmail.com']);
const v = (email: string, rules: { domain: string; kind: 'block' | 'allow' }[] = []) => pureDomainVerdict(domainOf(email), rules, disposable);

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

test('disposable domains and their subdomains are refused, others pass', () => {
  assert.equal(v('x@yopmail.com'), 'refused');
  assert.equal(v('x@mail.yopmail.com'), 'refused');
  assert.equal(v('x@gmail.com'), 'ok');
  assert.equal(v('x@notyopmail.com'), 'ok');
});

test('admin block rules cover the domain and its subdomains', () => {
  const rules = [{ domain: 'example-bad.cm', kind: 'block' as const }];
  assert.equal(v('x@example-bad.cm', rules), 'refused');
  assert.equal(v('x@sub.example-bad.cm', rules), 'refused');
  assert.equal(v('x@example-good.cm', rules), 'ok');
});

test('an allow rule wins over the disposable list and block rules', () => {
  assert.equal(v('x@yopmail.com', [{ domain: 'yopmail.com', kind: 'allow' }]), 'ok');
  assert.equal(v('x@a.b.com', [{ domain: 'b.com', kind: 'block' }, { domain: 'a.b.com', kind: 'allow' }]), 'ok');
});

test('normaliseRuleDomain: lowercase, trim, strips @ and *., refuses malformed input', async () => {
  const { normaliseRuleDomain: n } = await import('../src/lib/email-domains.ts');
  assert.equal(n('  @Example.ORG '), 'example.org');
  assert.equal(n('*.Example.org'), 'example.org');
  assert.equal(n('bücher.example'), 'xn--bcher-kva.example');
  for (const bad of ['', '   ', '@', 'localhost', 'a b.com', 'a@b.com', '-a.com', 'a..com', 'http://a.com']) assert.equal(n(bad), '', bad);
});

test('a trailing dot does not dodge the disposable list or a block rule', () => {
  assert.equal(domainOf('x@yopmail.com.'), 'yopmail.com');
  assert.equal(v('x@yopmail.com.'), 'refused');
  assert.equal(v('x@sub.example-bad.cm.', [{ domain: 'example-bad.cm', kind: 'block' }]), 'refused');
});

test('ruleKind: allow wins, subdomains match, none is null', () => {
  assert.equal(ruleKind('a.cm', [{ domain: 'a.cm', kind: 'block' }, { domain: 'a.cm', kind: 'allow' }]), 'allow');
  assert.equal(ruleKind('sub.a.cm', [{ domain: 'a.cm', kind: 'block' }]), 'block');
  assert.equal(ruleKind('b.cm', [{ domain: 'a.cm', kind: 'block' }]), null);
  assert.equal(ruleKind('a.cm', []), null);
});
