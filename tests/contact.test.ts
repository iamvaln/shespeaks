import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailboxKey } from '../src/lib/contact.ts';

test('mailbox key: « +tags », case and Gmail dots do not make a new mailbox; other providers keep their dots', () => {
  assert.equal(mailboxKey('Ada.Lovelace+club@Gmail.com'), 'adalovelace@gmail.com');
  assert.equal(mailboxKey(' a.d.a.lovelace@googlemail.com '), 'adalovelace@gmail.com');
  assert.equal(mailboxKey('bob+1@example.org'), 'bob@example.org');
  assert.equal(mailboxKey('a.b@example.org'), 'a.b@example.org', 'dots matter outside Gmail');
  assert.notEqual(mailboxKey('a.b@example.org'), mailboxKey('ab@example.org'));
  assert.equal(mailboxKey('nobody'), 'nobody@', 'not an address: still a stable key, never an error');
});

test('mailbox key: the domain is read as Vigie reads it, and a quoted local part is the same mailbox', () => {
  const victim = mailboxKey('victim@gmail.com');
  for (const variant of ['victim@ｇmail.com', 'victim@gmail.com\u200b', 'victim@gma\u00adil.com', 'victim@gmail.com.', '"victim"@gmail.com', '"vic.tim"@googlemail.com', 'V.I.C.T.I.M+x@Gmail.COM'])
    assert.equal(mailboxKey(variant), victim, JSON.stringify(variant));
  assert.notEqual(mailboxKey('victim@gmail.org'), victim);
});
