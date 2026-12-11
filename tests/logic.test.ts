import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REFS, OTHER_EVENT, SCREENS, asksTransmission, flowFor, hasTransmissionAnswers, isEmail, resumeScreen, totalSteps, validateScreen } from '../src/lib/questions.ts';
import { generateTracks } from '../src/lib/topics.ts';
import { assembleAbstract } from '../src/lib/abstract.ts';
import { autoChecks } from '../src/lib/review.ts';
import { buildRoadmap } from '../src/lib/roadmap.ts';
import { initials } from '../src/lib/text.ts';

test('flow: 3 common screens, then the two screens of the branch (no photo screen)', () => {
  assert.deepEqual(flowFor('A'), ['profile', 'diag1', 'diag2', 'a1', 'a2']);
  assert.deepEqual(flowFor('C'), ['profile', 'diag1', 'diag2', 'c1', 'c2']);
  assert.equal(flowFor(undefined).length, 3);
  assert.equal(totalSteps('D'), 6);
  assert.equal(totalSteps(undefined), 6);
  assert.equal(SCREENS.photo, undefined);
});

test('resume pointer: the removed photo screen falls back to the last screen of the branch', () => {
  assert.equal(resumeScreen('A', 'photo'), 'a2');
  assert.equal(resumeScreen('B', 'photo'), 'b2');
  assert.equal(resumeScreen('C', 'photo'), 'c2');
  assert.equal(resumeScreen('D', 'photo'), 'd2');
  assert.equal(resumeScreen(null, 'photo'), 'diag2', 'no branch yet: last common screen');
  assert.equal(resumeScreen('B', 'b1'), 'b1');
  assert.equal(resumeScreen('A', 'done'), 'done');
  assert.ok(SCREENS[resumeScreen('C', 'photo')], 'the fallback is a real screen');
});

const EVENT_REFS = { ...DEFAULT_REFS, events: [{ value: 'douala', label: { fr: 'DevFest Douala 2026', en: 'DevFest Douala 2026' } }, OTHER_EVENT] };

test('validation: required, phone, email, "Autre" event', () => {
  const e = validateScreen(SCREENS.profile, { P1: 'Aïcha', P2: 'autre', P3: 'abc', P4: 'nope', P6: 'dev', P7: '1-3' }, EVENT_REFS);
  assert.equal(e.P3, 'invalid_phone');
  assert.equal(e.P4, 'invalid_email');
  assert.equal(e.P2o, 'required');
  const noEmail = validateScreen(SCREENS.profile, { P1: 'A', P2: 'douala', P3: '+237 612 34 56 78', P6: 'dev', P7: '1-3' }, EVENT_REFS);
  assert.deepEqual(noEmail, { P4: 'required' }, 'the email is required');
  const ok = validateScreen(SCREENS.profile, { P1: 'A', P2: 'douala', P3: '+237 612 34 56 78', P4: 'a@example.com', P6: 'dev', P7: '1-3' }, EVENT_REFS);
  assert.deepEqual(ok, {});
});

test('A2 accepts 1 to 3 domains', () => {
  const base = { A7: ['retour'] };
  assert.equal(validateScreen(SCREENS.a1, { ...base, A2: [] }, DEFAULT_REFS).A2, 'required');
  assert.equal(validateScreen(SCREENS.a1, { A2: ['web', 'cloud', 'qa', 'ux'] }, DEFAULT_REFS).A2, 'too_many');
  assert.deepEqual(validateScreen(SCREENS.a1, { A2: ['web'] }, DEFAULT_REFS), {});
});

test('tracks: personal first, then domain x angle, max 5, unique', () => {
  const t = generateTracks(
    { P5: 'fr', A2: ['web', 'cloud'], A3: 'Flutter, Figma', A4: 'x'.repeat(100), A5: 'Git', A6: 'tout', A7: ['demo', 'lecons'] },
    'A', 'fr', DEFAULT_REFS,
  );
  assert.equal(t.length, 5);
  assert.equal(t[0].origin, 'personnelle');
  assert.ok(t[0].title.startsWith('Cas pratique : '));
  assert.equal(t[0].title.length, 'Cas pratique : '.length + 71); // 70 chars + ellipsis
  assert.equal(t[1].title, 'Les questions qu’on me pose le plus sur Git');
  assert.equal(t[2].title, 'Ce que j’aurais aimé savoir en débutant en Développement web');
  assert.equal(t[3].title, 'Live demo : construire une app avec Flutter en 25 minutes');
  assert.equal(t[3].format, 'atelier');
  assert.equal(new Set(t.map((x) => x.title)).size, 5);
});

test('tracks: no techno => demo becomes "premier projet"; B2 replaces the domain name', () => {
  const t = generateTracks({ P5: 'fr', B1: 'web', B2: 'accessibilité web', B4: ['demo', 'lecons'] }, 'B', 'fr', DEFAULT_REFS);
  assert.equal(t[0].title, 'Live demo : construire un premier projet accessibilité web');
  assert.equal(t[1].title, '5 leçons apprises en accessibilité web');
});

test('abstract assembly FR and EN', () => {
  const a = { P5: 'fr', C1: 'Mon titre', C2: 'debutant', C3: 'a', C4: 'b', C5: 'c', C6: 'une checklist' };
  const fr = assembleAbstract(a, 'fr');
  assert.match(fr, /Ce talk s’adresse aux débutant·es\. Ensemble, nous verrons a, b et c\./);
  assert.match(fr, /vous repartirez avec une checklist\./);
  assert.match(assembleAbstract({ ...a, C4: '', C5: '' }, 'fr'), /nous verrons a\./);
  assert.match(assembleAbstract({ ...a, P5: 'en' }, 'fr'), /This talk is for beginners\. Together, we will look at a, b and c\./);
});

test('review grid automatic checks', () => {
  const abstract = ('Ce talk s’adresse aux débutants. ' + 'mot '.repeat(90) + 'Vous allez repartir avec une méthode.').trim();
  const r = autoChecks('Un titre court', abstract);
  assert.ok(r.every((c) => c.ok));
  const bad = autoChecks('un deux trois quatre cinq six sept huit neuf dix onze douze treize', 'trop court');
  assert.deepEqual(bad.map((c) => c.ok), [false, false, false, false]);
});

test('review: the audience is recognised in more ways, and a text without one is still flagged', () => {
  const audience = (abstract: string) => autoChecks('Un titre', abstract).find((c) => c.code === 'audience')!.ok;
  for (const t of ['Un talk pour les femmes qui veulent se lancer.', 'Ouvert à tous niveaux.', 'Pour celles qui débutent en cloud.', 'For women starting out in tech.', 'Suitable for all levels.', 'Pour les équipes produit.'])
    assert.equal(audience(t), true, t);
  assert.equal(audience('Un texte sans aucune précision sur les personnes visées.'), false);
  assert.equal(audience('A text with no detail about its readers.'), false);
});

test('roadmap: personalised actions and next action', () => {
  const a = { P1: 'Aïcha', P2: 'douala', P5: 'en', P6: 'dev', D1: 'premiere', D2: 2, D3: ['legitime', 'trac', 'candidature'], D4: 'atelier', D5: '1-2', D6: 'A' };
  const r = buildRoadmap({ answers: a, branch: 'A', locale: 'fr', event: null, eventName: 'DevFest Douala 2026' });
  const stars = (n: number) => r.steps[n - 1].actions.filter((x) => x.personalized).length;
  assert.equal(stars(1), 2);
  assert.equal(stars(2), 2);
  assert.equal(stars(3), 1);
  assert.equal(stars(4), 3); // filming and the 2-minute pitch are two separate actions + the extra first-time rehearsal
  assert.equal(stars(5), 1);
  assert.equal(r.steps.length, 5);
  const step2Stars = (D5: string) => buildRoadmap({ answers: { ...a, D5 }, branch: 'A', locale: 'fr', event: null, eventName: 'DevFest Douala 2026' }).steps[1].actions.filter((x) => x.personalized).length;
  assert.equal(step2Stars('lt1'), step2Stars('1-2'), 'less than an hour a week gets the fixed-slots action, like 1 to 2 hours');
  assert.equal(step2Stars('3-4'), step2Stars('1-2') - 1, 'three hours or more does not');
  assert.match(r.nextAction, /L’équipe SheSpeaks, notifiée automatiquement/);
  const d = buildRoadmap({ answers: { ...a, 'D1-d': 'retenue' }, branch: 'D', locale: 'fr', event: null, eventName: 'DevFest Douala 2026' });
  assert.equal(d.steps[0].done, true);
  assert.match(d.nextAction, /Félicitations/);
  assert.equal(stars(1), 2); // not affected
  assert.equal(d.steps[0].actions.filter((x) => x.personalized).length, 1); // "rédiger candidature" skipped when already accepted
});

test('initials: first and last word, accents kept', () => {
  assert.equal(initials('Valentine Nguemne'), 'VN');
  assert.equal(initials('  chantal  '), 'C');
  assert.equal(initials('Éloïse Ngo Bayiha'), 'ÉB');
  assert.equal(initials(''), '?');
});

test('profile: a very long email is refused at once (the pattern would backtrack on it)', () => {
  const base = { P1: 'A', P2: 'douala', P3: '+237 612 34 56 78', P6: 'dev', P7: '1-3' };
  const started = Date.now();
  assert.equal(validateScreen(SCREENS.profile, { ...base, P4: 'a@' + '.'.repeat(100_000) + '@' }, EVENT_REFS).P4, 'invalid_email');
  assert.equal(validateScreen(SCREENS.profile, { ...base, P4: 'a'.repeat(250) + '@example.com' }, EVENT_REFS).P4, 'invalid_email', 'over 254 characters');
  assert.ok(Date.now() - started < 500, 'answered without backtracking');
  assert.equal(validateScreen(SCREENS.profile, { ...base, P4: 'a'.repeat(64) + '@example.com' }, EVENT_REFS).P4, undefined, 'a long but valid address passes');
});

test('isEmail: the shape of an address, with the length checked before the pattern (also used by the coach invitation)', () => {
  assert.equal(isEmail('a@example.com'), true);
  assert.equal(isEmail('a.b+c@sub.example.org'), true);
  for (const bad of ['', 'a', 'a@', '@b.com', 'a@b', 'a b@c.com', 'a@@b.com']) assert.equal(isEmail(bad), false, JSON.stringify(bad));
  const started = Date.now();
  assert.equal(isEmail('a@' + '.'.repeat(100_000) + '@'), false);
  assert.equal(isEmail('a'.repeat(250) + '@b.com'), false, '254 characters at most');
  assert.ok(Date.now() - started < 500, 'answered without backtracking');
});

test('the transmission screen sits after diag2 only when the event asks for it', () => {
  assert.deepEqual(flowFor('A', true), ['profile', 'diag1', 'diag2', 'transmission', 'a1', 'a2']);
  assert.deepEqual(flowFor('A'), ['profile', 'diag1', 'diag2', 'a1', 'a2']);
  assert.equal(totalSteps('D', true), 7);
  assert.equal(totalSteps(undefined, true), 7);
  assert.equal(resumeScreen('B', 'transmission', true), 'transmission');
  assert.equal(resumeScreen('B', 'transmission', false), 'b1', 'switch turned off: the screen after it, never a later one (she would skip b1)');
  assert.equal(resumeScreen(null, 'transmission', false), 'diag2');
  assert.equal(resumeScreen('B', 'photo'), 'b2', 'other screens no longer in the flow still fall back to the last one');
  assert.equal(asksTransmission('iwd', { transmission: ['iwd'] }), true);
  assert.equal(asksTransmission('devfest', { transmission: ['iwd'] }), false);
  assert.equal(asksTransmission(undefined, { transmission: ['iwd'] }), false);
});

test('T1: « Pas encore » does not combine; unknown values are refused; T4 and T5 are required', () => {
  const t = SCREENS.transmission;
  const base = { T4: ['atelier'] };
  assert.equal(validateScreen(t, { ...base, T1: ['pas-encore', 'mentorat'] }, DEFAULT_REFS).T1, 'exclusive');
  assert.equal(validateScreen(t, { ...base, T1: ['pas-encore'] }, DEFAULT_REFS).T1, undefined);
  assert.equal(validateScreen(t, { ...base, T1: ['ailleurs'] }, DEFAULT_REFS).T1, 'invalid');
  assert.equal(validateScreen(t, { T1: ['mentorat'] }, DEFAULT_REFS).T4, 'required');
  assert.deepEqual(validateScreen(t, { T1: ['mentorat'], T4: ['atelier', 'contenu'], T2: 'Une amie, sur Git', T3: 'Git' }, DEFAULT_REFS), {});
  assert.equal(validateScreen(t, { ...base, T1: ['mentorat'], T3: 'x'.repeat(161) }, DEFAULT_REFS).T3, 'too_long');
  assert.equal(validateScreen(SCREENS.diag2, { D4: 'talk', P5: 'fr', D5: '1-2', D6: 'A' }, DEFAULT_REFS).T5, 'required');
  assert.equal(validateScreen(SCREENS.diag2, { D4: 'talk', P5: 'fr', D5: '1-2', D6: 'A', T5: 'peut-etre' }, DEFAULT_REFS).T5, undefined);
  assert.equal(validateScreen(SCREENS.diag2, { D4: 'talk', P5: 'fr', D5: '1-2', D6: 'A', T5: 'jamais' }, DEFAULT_REFS).T5, 'invalid');
});

test('the fiche shows the transmission group only when she answered it', () => {
  assert.equal(hasTransmissionAnswers({ T1: ['mentorat'] }), true);
  assert.equal(hasTransmissionAnswers({ T3: 'Git' }), true);
  assert.equal(hasTransmissionAnswers({ T5: 'oui', D4: 'talk' }), false, 'T5 alone is not the transmission screen');
  assert.equal(hasTransmissionAnswers({}), false);
});
