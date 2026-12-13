import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { finishFormWhatsApp } from '../src/lib/whatsapp.ts';
import {
  accessUrl, candidateStarted, candidateConfirmation, candidateReminder, candidateClosingReminder, candidateChoiceSent, candidateSubjectSent,
  accessHint, coachCandidateMessage, coachCandidateAnswered, candidatePhotoRequested, candidateReadyToSubmit, candidateProposalReminder, candidateExchangeReminder, candidateSubmitReminder, candidateCoachMessage,
} from '../src/lib/mail.ts';

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : []; });

test('no source file builds a personal link or reads the old token cookie', () => {
  for (const f of walk('src')) {
    const s = readFileSync(f, 'utf8');
    assert.ok(!s.includes('/reprendre/${'), `${f}: /reprendre/\${`);
    assert.ok(!s.includes('.token}'), `${f}: .token}`);
    assert.ok(!s.includes('TOKEN_COOKIE'), `${f}: TOKEN_COOKIE`);
    assert.ok(!s.includes('getCandidateByToken') && !s.includes('newToken'), `${f}: token lookup`);
    assert.ok(!/candidates\s*\(\s*token|resume_codes|login_tokens/.test(s) || f.endsWith('maillog.ts'), `${f}: dropped column or tables`);
  }
});

test('every candidate email points to the sign-in page and carries no personal link', () => {
  const url = accessUrl();
  assert.match(url, /\/acces$/);
  for (const loc of ['fr', 'en'] as const) {
    const mails = [
      candidateStarted({ name: 'Aïcha' }, url, loc), candidateConfirmation({ name: 'Aïcha' }, url, loc),
      candidateReminder({ name: 'Aïcha' }, url, loc, { done: 2, total: 6 }),
      candidateClosingReminder({ name: 'Aïcha' }, url, loc, { daysLeft: 3, deadline: 'x', step: { done: 2, total: 6 } }),
      candidateChoiceSent('Aïcha', url, loc), candidateSubjectSent('Aïcha', url, loc), candidatePhotoRequested('Aïcha', url, loc, 'c'),
      candidateReadyToSubmit('Aïcha', url, loc, { title: 't', abstract: 'a', cfpUrl: null, cfpLabel: null, deadline: null }),
      candidateProposalReminder('Aïcha', url, loc),
      candidateExchangeReminder('Aïcha', url, loc, { what: 'sujet', daysLeft: 3, deadline: 'x' }),
      candidateSubmitReminder('Aïcha', url, loc, { daysLeft: 3, date: 'x', kind: 'internal', callCloses: null, where: null }),
      candidateCoachMessage('Aïcha', url, loc, 'Bonjour'),
    ];
    for (const m of mails) {
      assert.ok(m.text.includes('/acces'), m.subject);
      assert.ok(!m.text.includes('/reprendre/') && !m.html.includes('/reprendre/'), m.subject);
      assert.ok(!/lien personnel|personal link/i.test(m.text), m.subject);
      const flat = (t: string) => t.replace(/[\s\u00a0\u202f]+/g, ' ');
      assert.equal(flat(m.text).split(flat(accessHint(loc))).length, 2, `${m.subject}: the access sentence appears once`);
      assert.ok(flat(m.html).includes(flat(accessHint(loc)).replace(/’/g, '’')), m.subject);
    }
  }
});

test('the WhatsApp nudge tells her to sign in with her email', () => {
  for (const locale of ['fr', 'en'] as const) {
    const t = decodeURIComponent(finishFormWhatsApp({ whatsapp: '237612345678', name: 'Awa', locale, screenLabel: 'x', accessUrl: 'https://x.test/acces' })!.split('text=')[1]);
    assert.ok(t.includes('https://x.test/acces'));
    assert.match(t, /email/);
    assert.ok(!t.includes('reprendre'));
  }
});

test('the access sentence is the agreed copy, and coach emails do not carry it', () => {
  assert.equal(accessHint('fr'), 'Pour entrer, saisis ton email sur la page : on t’envoie un code.');
  assert.equal(accessHint('en'), 'To get in, enter your email on the page: we’ll send you a code.');
  for (const m of [coachCandidateMessage({ name: 'A' }, 'Hello', 'https://x.test/admin/candidates/1', 'x'), coachCandidateAnswered({ name: 'A' }, 'choix', 'c', 'https://x.test/admin/candidates/1', 't', [])]) {
    for (const loc of ['fr', 'en'] as const) assert.ok(!m.text.replace(/[\s\u00a0\u202f]+/g, ' ').includes(accessHint(loc).replace(/ /g, ' ')));
  }
});
