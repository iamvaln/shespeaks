import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test('candidate copy names the SheSpeaks team, not a coach', () => {
  const all = ['src/lib/i18n.ts', 'src/lib/mail.ts', ...files('src/app/(public)'), ...files('src/components')];
  const re = /\b(ta|ton|ma|mon) coach\b|\b(your|my) coach\b/i;
  const bad = all.flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => (re.test(l) ? `${f}:${i + 1}` : '')).filter(Boolean));
  assert.deepEqual(bad, []);
  const mail = readFileSync('src/lib/mail.ts', 'utf8');
  assert.ok(mail.includes('L’équipe SheSpeaks'));
  assert.ok(mail.includes('The SheSpeaks team'));
});
