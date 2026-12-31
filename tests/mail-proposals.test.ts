import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidateAssignedEmail, candidateConfirmation, candidateReminder, candidateStarted, coachInvite, coachNewDiagnostic, coachStalledDigest, loginCodeEmail, candidateGreetings2027, candidateCoachMessage, coachCandidateMessage, candidateChoiceSent, candidateClosingReminder, candidateExchangeReminder, candidateSubmitReminder, candidatePhotoRequested, candidateProposalReminder, candidateReadyToSubmit, candidateSubjectSent, coachCandidateAnswered } from '../src/lib/mail.ts';

const url = 'https://shespeaks.test/acces';
const ai = /\bIA\b|\bAI\b|intelligence artificielle|artificial intelligence|Claude|OpenAI|GPT/i;

test('candidate emails exist in French and English, point to her sign-in page, never mention AI', () => {
  for (const loc of ['fr', 'en'] as const) {
    const all = [
      candidateChoiceSent('Aïcha Mbarga', url, loc), candidateSubjectSent('Aïcha', url, loc), candidatePhotoRequested('Aïcha', url, loc, 'Plus lumineuse'),
      candidateReadyToSubmit('Aïcha', url, loc, { title: 'Mon titre', abstract: 'Mon résumé', cfpUrl: 'https://sessionize.com/x', cfpLabel: 'Sessionize', deadline: '31 octobre 2026' }),
      candidateProposalReminder('Aïcha', url, loc),
      ...[3, 1, 0].map((daysLeft) => candidateClosingReminder({ name: 'Aïcha' }, url, loc, { daysLeft, deadline: '26 octobre 2026', step: { done: 3, total: 6 } })),
      ...(['choix', 'sujet', 'photo'] as const).flatMap((what) => [7, 1, 0].map((daysLeft) => candidateExchangeReminder('Aïcha', url, loc, { what, daysLeft, deadline: '26 octobre 2026' }))),
      ...[7, 0].flatMap((daysLeft) => [candidateSubmitReminder('Aïcha', url, loc, { daysLeft, date: '26 octobre 2026', kind: 'internal', callCloses: '31 octobre 2026', where: 'Sessionize' }), candidateSubmitReminder('Aïcha', url, loc, { daysLeft, date: '31 octobre 2026', kind: 'cfp', callCloses: null, where: null })]),
    ];
    for (const m of all) {
      assert.ok(m.html.includes(url) && m.text.includes(url), m.subject);
      assert.ok(!ai.test(`${m.subject}\n${m.text}`), `${loc}: ${m.subject}`);
    }
  }
  assert.match(candidateChoiceSent('Aïcha', url, 'fr').subject, /propose des sujets/);
  assert.match(candidateChoiceSent('Aïcha', url, 'en').subject, /topics/);
});

test('comments are escaped in HTML', () => {
  const m = coachCandidateAnswered({ name: 'Aïcha' }, 'changements', '<script>alert(1)</script>', 'https://shespeaks.test/admin/candidates/1');
  assert.ok(!m.html.includes('<script>') && m.html.includes('&lt;script&gt;'));
  assert.ok(!candidatePhotoRequested('A', url, 'fr', '<b>x</b>').html.includes('<b>x</b>'));
});

test('the coach email names the chosen topic when there is one', () => {
  const m = coachCandidateAnswered({ name: 'Aïcha' }, 'choisie', null, 'https://shespeaks.test/admin/candidates/1', 'Automatiser son déploiement');
  assert.match(m.subject, /a choisi un sujet : « Automatiser son déploiement »/);
  assert.ok(m.text.includes('Automatiser son déploiement'));
  assert.equal(coachCandidateAnswered({ name: 'Aïcha' }, 'approuvee', null, 'https://shespeaks.test/admin/candidates/1').subject, 'Aïcha approuve son sujet');
});

test('the coach email of a choice carries what she imagined, escaped like any text she wrote', () => {
  const m = coachCandidateAnswered({ name: 'Awa' }, 'choisie', null, 'https://x.test/admin/candidates/1', 'Mon sujet', ['Comment l’aborder : montrer une démo en direct', 'Ce que le public doit retenir : <b>tester tôt</b>']);
  assert.match(m.text, /Ce qu’elle a imaginé/);
  assert.match(m.text, /montrer une démo en direct/);
  assert.ok(!m.html.includes('<b>tester tôt</b>') && m.html.includes('&lt;b&gt;tester tôt&lt;/b&gt;'));
});

test('the calendar reminders say how many days are left, in both languages', () => {
  const closing = (n: number, loc: 'fr' | 'en') => candidateClosingReminder({ name: 'Aïcha' }, url, loc, { daysLeft: n, deadline: '26 octobre 2026', step: { done: 3, total: 6 } });
  assert.match(closing(3, 'fr').subject, /Plus que 3 jours pour envoyer/);
  assert.match(closing(1, 'fr').subject, /Plus que 1 jour pour envoyer/);
  assert.match(closing(0, 'fr').subject, /Dernier jour/);
  assert.match(closing(0, 'en').subject, /Last day/);
  assert.match(closing(1, 'en').subject, /Only 1 day left/);
  assert.ok(closing(3, 'fr').text.includes('26 octobre 2026') && closing(3, 'fr').text.includes('écran 3 sur 6'));
  const submit = candidateSubmitReminder('Aïcha', url, 'fr', { daysLeft: 3, date: '26 octobre 2026', kind: 'internal', callCloses: '31 octobre 2026', where: 'Sessionize' });
  assert.ok(submit.text.includes('31 octobre 2026') && submit.text.includes('Sessionize'));
  assert.ok(!candidateSubmitReminder('Aïcha', url, 'fr', { daysLeft: 3, date: '31 octobre 2026', kind: 'cfp', callCloses: null, where: null }).text.includes('Où soumettre'));
});

test('message emails: hers to the coaches, the coach\'s to her (FR/EN, pointing to her sign-in page, no AI wording), the text escaped', () => {
  const ai = /\bIA\b|\bAI\b|intelligence artificielle|artificial intelligence|Claude|OpenAI|GPT/i;
  for (const loc of ['fr', 'en'] as const) {
    const m = candidateCoachMessage('Awa Test', 'https://x.test/acces', loc, 'Bonne question <b>!</b>');
    assert.ok(m.text.includes('https://x.test/acces'));
    assert.ok(!ai.test(m.subject + m.text), loc);
    assert.ok(m.html.includes('&lt;b&gt;!&lt;/b&gt;') && !m.html.includes('<b>!</b>'));
  }
  const c = coachCandidateMessage({ name: 'Awa' }, 'Je peux changer de format ?', 'https://x.test/admin/candidates/3', 'le sujet proposé');
  assert.match(c.subject, /Awa a écrit un message/);
  assert.match(c.text, /À propos de\s?: le sujet proposé/u);
});

test('the wishes keep the usual template, with the picture above the text and the signature under it', () => {
  const m = candidateGreetings2027('1.x');
  const at = (x: string) => { const i = m.html.indexOf(x); assert.ok(i >= 0, x); return i; };
  assert.ok(at('shespeaks-logo-nuit.png') < at('/email/bonne-annee-2027.jpg') && at('/email/bonne-annee-2027.jpg') < at('Hello chère SheSpeaker,') && at('À très bientôt,') < at('<strong>Valentine Nguemne</strong>'));
  assert.ok(m.text.includes('Valentine Nguemne') && m.text.includes('https://shespeaks.techiesconnect.org'));
  assert.ok(!candidateChoiceSent('Aïcha', url, 'fr').html.includes('/email/'), 'the other emails have no picture');
});

test('every email says why it was received; only reminders and news carry the link to stop them', () => {
  const flat = (t: string) => t.replace(/[\s\u00a0\u202f]+/g, ' ');
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  const step = { done: 1, total: 6 };
  for (const loc of ['fr', 'en'] as const) {
    const why = loc === 'fr' ? 'Tu reçois cet email parce que tu as donné cette adresse' : 'You are receiving this email because you gave this address';
    const stoppable = [
      candidateReminder({ name: 'A' }, url, loc, step, '7.sig'), candidateProposalReminder('A', url, loc, '7.sig'),
      candidateClosingReminder({ name: 'A' }, url, loc, { daysLeft: 1, deadline: 'x', step }, '7.sig'),
      candidateExchangeReminder('A', url, loc, { what: 'photo', daysLeft: 1, deadline: 'x' }, '7.sig'),
      candidateSubmitReminder('A', url, loc, { daysLeft: 1, date: 'x', kind: 'cfp', callCloses: null, where: null }, '7.sig'),
      ...(loc === 'fr' ? [candidateGreetings2027('7.sig')] : []),
    ];
    for (const m of stoppable) {
      assert.equal(m.stop, '7.sig', m.subject);
      assert.ok(flat(m.text).includes(why) && flat(m.html).includes(why), m.subject);
      assert.ok(m.text.includes(`/desabonnement?d=7.sig&lang=${loc}`) && hrefs(m.html).some((h) => h.endsWith(`/desabonnement?d=7.sig&lang=${loc}`)), m.subject);
    }
    const needed = [candidateStarted({ name: 'A' }, url, loc), candidateConfirmation({ name: 'A' }, url, loc), candidateChoiceSent('A', url, loc), candidateSubjectSent('A', url, loc), candidatePhotoRequested('A', url, loc, 'c'), candidateCoachMessage('A', url, loc, 'b')];
    for (const m of needed) assert.ok(flat(m.text).includes(why), m.subject);
    const codes = [loginCodeEmail('123456', loc, 'candidate'), loginCodeEmail('123456', loc, 'coach')];
    for (const m of codes) assert.match(flat(m.text), loc === 'fr' ? /parce qu’un code a été demandé/ : /because a code was requested/);
    const team = [coachCandidateMessage({ name: 'A' }, 'b', url), coachCandidateAnswered({ name: 'A' }, 'aucune', null, url), coachStalledDigest('A', []), candidateAssignedEmail('A', 'B', url), coachNewDiagnostic({ name: 'A', eventLabel: 'e', branchLabel: 'b', whatsapp: '1', email: null }, url)];
    for (const m of team) assert.match(flat(m.text), /parce que tu fais partie de l’équipe SheSpeaks/);
    for (const m of [...needed, ...codes, ...team, coachInvite('A', 'B', url)]) assert.ok(!m.stop && !m.text.includes('/desabonnement') && !m.html.includes('/desabonnement'), m.subject);
    for (const m of [...stoppable, ...needed, ...codes, ...team]) assert.ok(m.text.includes('shespeaks@techiesconnect.org') && m.text.includes('/confidentialite?lang='), m.subject);
  }
});
