import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishFormWhatsApp } from '../src/lib/whatsapp.ts';
import { coachStalledDigest } from '../src/lib/mail.ts';

test('the WhatsApp nudge to finish the form: her number, her language, where she stopped, the sign-in page (#47)', () => {
  const fr = finishFormWhatsApp({ whatsapp: '+237 612 345 678', name: 'Awa Mbarga', locale: 'fr', screenLabel: 'Ton expérience, tes questions', accessUrl: 'https://x.test/acces' })!;
  assert.ok(fr.startsWith('https://wa.me/237612345678?text='));
  const text = decodeURIComponent(fr.split('?text=')[1]);
  assert.match(text, /^Bonjour Awa,/);
  assert.match(text, /« Ton expérience, tes questions »/);
  assert.ok(text.includes('https://x.test/acces') && /email/.test(text));
  const en = decodeURIComponent(finishFormWhatsApp({ whatsapp: '237612345678', name: 'Awa', locale: 'en', screenLabel: 'Your experience', accessUrl: 'https://x.test/acces' })!.split('?text=')[1]);
  assert.match(en, /^Hello Awa,/);
  assert.equal(finishFormWhatsApp({ whatsapp: '', name: 'Awa', locale: 'fr', screenLabel: 'x', accessUrl: 'u' }), null, 'no number, no link');
});

test('the coach digest says what to follow, that she got a reminder by email, and how to nudge her on WhatsApp (#47)', () => {
  const item = { name: 'Awa', eventLabel: 'DevFest Douala', whatsapp: '+237 612', email: 'a@x.test', screenLabel: 'Écran 5', hoursIdle: 30, tier: 1, url: 'https://x.test/admin/candidates/1', waUrl: 'https://wa.me/237612?text=x' };
  const one = coachStalledDigest('Valentine', [item]);
  assert.match(one.subject, /^À suivre\s?: Awa n’a pas fini son formulaire$/u);
  assert.ok(!/Relance à faire/.test(one.subject + one.text));
  assert.match(one.text, /a reçu un rappel automatique par email ce matin/);
  assert.match(one.text, /Relancer sur WhatsApp\s?: https:\/\/wa\.me\/237612\?text=x/u);
  const two = coachStalledDigest('Valentine', [item, { ...item, name: 'Bea', email: null, waUrl: null }]);
  assert.match(two.subject, /^À suivre\s?: 2 candidates n’ont pas fini leur formulaire$/u);
});

test('where she stopped, for the WhatsApp nudge: the « Transmission » screen when her event asks it', async () => {
  const { screenLabelFor } = await import('../src/lib/progress.ts');
  const { SCREENS } = await import('../src/lib/questions.ts');
  const onTransmission = { branch: 'A' as const, current_screen: 'transmission', locale: 'fr' as const };
  assert.equal(screenLabelFor(onTransmission, true), SCREENS.transmission.title.fr, 'her event asks it: she is told she stopped on « Transmission »');
  assert.equal(screenLabelFor(onTransmission, false), SCREENS.a1.title.fr, 'switch off since: she resumes on the next screen of her branch');
  assert.equal(screenLabelFor({ branch: null, current_screen: 'transmission', locale: 'en' }, true), SCREENS.transmission.title.en);
  assert.equal(screenLabelFor({ branch: 'B', current_screen: 'diag1', locale: 'fr' }), SCREENS.diag1.title.fr, 'other screens unchanged');
});
