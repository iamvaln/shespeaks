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

test('admin diagnostics speak of accounts, not of coaches', () => {
  const env = readFileSync('src/lib/env.ts', 'utf8');
  assert.ok(!/coach/i.test(env));
  assert.ok(env.includes('tant que personne n’a de compte, personne ne peut se connecter à l’espace de l’équipe. (À ignorer une fois le premier compte créé.)'));
  assert.ok(env.includes('Les codes de connexion de l’équipe ne seront pas livrés.'));
  assert.ok(env.includes('les réponses n’atteindraient personne dans l’équipe.'));
});

test('talk messages do not name what a coach cannot reach', () => {
  const talks = readFileSync('src/lib/talks.ts', 'utf8');
  assert.ok(talks.includes('Son événement n’est pas dans le calendrier : il doit y être ajouté avant que son talk puisse être publié.'));
  assert.ok(!talks.includes('ajoute-le dans Événements'));
  assert.ok(talks.includes('Un talk à l’accueil garde au moins une citation : ajoute-en une.'));
  assert.ok(!talks.includes('avant de mettre son talk sur l’accueil'));
});

test('privacy page says who sees the file, in both languages', () => {
  const i18n = readFileSync('src/lib/i18n.ts', 'utf8');
  assert.ok(i18n.includes('L’équipe SheSpeaks voit ton dossier : les admins, et la personne de l’équipe qui t’accompagne.'));
  assert.ok(i18n.includes('The SheSpeaks team sees your file: the admins, and the team member who supports you.'));
  assert.ok(!i18n.includes('(les coachs) voit'));
  assert.ok(!i18n.includes('(the coaches) sees'));
});
