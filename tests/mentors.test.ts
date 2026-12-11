import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesMentor, MENTOR_FILTERS, mentorOf } from '../src/lib/mentors.ts';
import { screenProgress, transmissionFor } from '../src/lib/progress.ts';
import { SCREENS } from '../src/lib/questions.ts';

test('the « Marraines » filter', () => {
  assert.equal(matchesMentor('oui', 'oui'), true);
  assert.equal(matchesMentor('peut-etre', 'oui'), false);
  assert.equal(matchesMentor('peut-etre', 'ouvertes'), true);
  assert.equal(matchesMentor('non', 'ouvertes'), false);
  assert.equal(matchesMentor(null, 'ouvertes'), false, 'a dossier from before the question never matches');
  assert.equal(matchesMentor(null, 'oui'), false);
  assert.equal(matchesMentor(null, ''), true);
  assert.equal(matchesMentor('non', 'nimporte'), true, 'an unknown filter is ignored');
  assert.deepEqual(MENTOR_FILTERS.map(([v]) => v), ['', 'oui', 'ouvertes']);
});

test('the « marraine » answer as stored (JSON text), or null', () => {
  assert.equal(mentorOf('"oui"'), 'oui');
  assert.equal(mentorOf('"peut-etre"'), 'peut-etre');
  assert.equal(mentorOf(null), null);
  assert.equal(mentorOf('"autre"'), null, 'an unknown value is not an answer');
  assert.equal(mentorOf('{oops'), null, 'unreadable: no answer, no throw');
});

test('progress counts the transmission screen when the event asks for it', () => {
  assert.deepEqual(screenProgress({ branch: 'A', current_screen: 'a1' }, true), { done: 5, total: 7, label: SCREENS.a1.title.fr });
  assert.deepEqual(screenProgress({ branch: 'A', current_screen: 'a1' }), { done: 4, total: 6, label: SCREENS.a1.title.fr });
  assert.deepEqual(screenProgress({ branch: null, current_screen: 'diag2' }, true), { done: 3, total: 7, label: SCREENS.diag2.title.fr });
  assert.deepEqual(screenProgress({ branch: 'B', current_screen: 'transmission' }, false), { done: 4, total: 6, label: SCREENS.b1.title.fr }, 'switch turned off on her screen: the next one');
});

test('the switch of her event, from the event rows', () => {
  const events = [{ city: 'iwd', ask_transmission: 1 }, { city: 'devfest', ask_transmission: 0 }, { city: 'old' }];
  assert.equal(transmissionFor({ city: 'iwd' }, events), true);
  assert.equal(transmissionFor({ city: 'devfest' }, events), false);
  assert.equal(transmissionFor({ city: 'old' }, events), false);
  assert.equal(transmissionFor({ city: null }, events), false);
});
