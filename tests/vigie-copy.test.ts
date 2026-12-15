import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DICT } from '../src/lib/i18n.ts';

for (const lang of ['fr', 'en'] as const) {
  test(`copy exists in both languages (${lang})`, () => {
    const w = DICT[lang].wiz;
    assert.ok(w.errors.email_typo?.trim());
    assert.ok(w.fatal.refused.trim());
    assert.ok(w.typo.keep.trim());
    assert.ok(w.typo.use('gmail.com').includes('gmail.com'));
    assert.ok(w.fatal.refused.includes('shespeaks@techiesconnect.org'));
  });
}
