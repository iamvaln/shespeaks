# Questions de transmission — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-event switch that adds a « Transmission » screen (T1–T4) to the interest form, a « marraine » question (T5) asked to every candidate, a « Marraines » filter in the admin list, and T1–T4 in the AI topic context.

**Architecture:** The form stays code-defined in `src/lib/questions.ts`. The screen order becomes `flowFor(branch, transmission)`, where `transmission` is true when the candidate's event (answer P2 / `candidates.city`) is in `refs.transmission`, the list of event keys whose new column `devfest_events.ask_transmission` is 1. Every place that computes a flow, a resume screen or a progress count passes that flag.

**Tech Stack:** Next.js 15 App Router, TypeScript run by Node 22 `--experimental-strip-types`, Postgres through `src/lib/db.ts` (`?` placeholders), `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-11-transmission-design.md`

## Global Constraints

- Commit messages never carry `Co-Authored-By: Claude …`, « Generated with Claude Code » or any assistant attribution.
- Node 22: `export PATH=/opt/homebrew/opt/node@22/bin:$PATH` before `npm test` / `npm run test:db`.
- DB tests: `DATABASE_URL=postgres://shespeaks:shespeaks@localhost:55432/shespeaks npm run test:db` (docker `ss-test-pg`). Known local-only failure: « written to today … 22:59 UTC ».
- Booleans are `integer not null default 0` (house style, see `0019_articles.sql`).
- Copy is exactly the spec's (fr / en), written through `L(fr, en)` (it applies French typography).
- The switch is off by default, for existing and new events.
- Answers already given stay when a coach unchecks the switch; they are erased only when the candidate herself moves to an event without the switch.
- Candidates who never saw T5 are not asked again and never match the « Marraines » filter.

## Review Focus

1. A candidate whose resume pointer is `transmission` when the coach unchecks the switch: she resumes on a valid screen, no crash, no refusal loop (Task 3 test).
2. A candidate who answered T1–T4, goes back and picks an event without the switch: T1–T4 are erased and the flow skips the screen (Task 3 test).
3. A hand-built submission of the `transmission` screen for an event without the switch is refused with `wrong_branch` (Task 3 test).
4. Dossiers created before this change (no T5, no T1–T4): fiche shows no empty T5 line, list filter excludes them, nothing throws on a missing answer (Task 4 tests).
5. T1 with « Pas encore » plus another choice, or an unknown value: refused (`exclusive`, `invalid`) on the server, not only in the browser (Task 2 test).

---

### Task 1: The switch on the event

**Files:**
- Create: `supabase/migrations/0020_event_transmission.sql`
- Modify: `src/lib/roadmap.ts` (`DevfestEvent`), `src/lib/questions.ts` (`Refs`, `DEFAULT_REFS`), `src/lib/data.ts` (`getRefs`), `src/app/admin/actions.ts` (`saveEventAction`), `src/app/admin/(panel)/events/page.tsx`
- Test: `tests/db/migrate.test.mjs`, `tests/db/transmission.test.mjs` (new, same setup as `tests/db/calendar.test.mjs`)

**Interfaces:**
- Produces: column `devfest_events.ask_transmission integer not null default 0`; `DevfestEvent.ask_transmission?: number`; `Refs.transmission: string[]` (event keys, i.e. `devfest_events.city`, whose switch is 1); `DEFAULT_REFS.transmission = []`. `getFormRefs` keeps `transmission` unfiltered (it spreads `getRefs()`).

- [ ] **Step 1: Write the failing tests**

In `tests/db/migrate.test.mjs`, next to the 0019 test: `test('migration 0020: events get ask_transmission, off for existing rows')` — insert an event before migrating to 0020 is not needed; assert `select ask_transmission from devfest_events` is `0` for every seeded row and that inserting without the column gives `0`.

New `tests/db/transmission.test.mjs` (copy the `before`/`after` of `calendar.test.mjs`; events `('iwd', 'IWD', day(60), ask_transmission 1)` and `('devfest', 'DevFest', day(60), 0)`):

```js
test('refs list the events that ask the transmission questions', { skip }, async () => {
  assert.deepEqual((await data.getRefs()).transmission, ['iwd']);
  assert.deepEqual((await data.getFormRefs()).transmission, ['iwd']);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `DATABASE_URL=… npm run test:db 2>&1 | tail -30`
Expected: FAIL — column `ask_transmission` does not exist.

- [ ] **Step 3: Implement**

Migration: `alter table devfest_events add column if not exists ask_transmission integer not null default 0;`. `getRefs` adds `transmission: events.filter((e) => e.ask_transmission === 1).map((e) => e.city)`. Admin form: one checkbox `name="ask_transmission" value="1"` labelled « Poser les questions de transmission », help « Ajoute l’écran « Transmission » (4 questions) au formulaire des candidates de cet événement. », placed after « Thèmes attendus ». `saveEventAction` writes `f.get('ask_transmission') === '1' ? 1 : 0` in both UPDATE and INSERT.

- [ ] **Step 4: Run the tests**

Run: `DATABASE_URL=… npm run test:db 2>&1 | tail -30` and `npm test`
Expected: the two new tests PASS; only the known calendar failure remains.

- [ ] **Step 5: Commit** — `Events: switch to ask the transmission questions`

### Task 2: The questions and the flow

**Files:**
- Modify: `src/lib/questions.ts`, `src/lib/i18n.ts` (form error `exclusive`, fr and en, next to `too_many`)
- Test: `tests/logic.test.ts`

**Interfaces:**
- Consumes: `Refs.transmission` (Task 1).
- Produces:
  - `TRANSMISSION_CODES = ['T1', 'T2', 'T3', 'T4'] as const`
  - `asksTransmission(event: unknown, refs: Pick<Refs, 'transmission'>): boolean` — true when `String(event)` is in `refs.transmission`
  - `flowFor(branch?: Branch | null, transmission = false): string[]` — `['profile','diag1','diag2', ...(transmission ? ['transmission'] : []), ...branchScreens]`
  - `totalSteps(branch?: Branch | null, transmission = false): number`
  - `resumeScreen(branch, current: string, transmission = false): string` — a `transmission` pointer with the flag off resumes on the first screen after `diag2` in the flow (`diag2` itself without a branch); any other unknown pointer keeps today's fallback (last screen)
  - `Question.exclusive?: string` — an option value that cannot be combined with others (multi only); error key `'exclusive'`
  - screen `transmission` in `SCREENS` (kind `form`, block « Ton projet » / “Your project”, title « Transmission » / “Sharing what you know”, intro « Le thème de cet événement parle d’élever les autres en s’élevant : dis-nous ce que tu transmets déjà. » / “This event’s theme is about lifting others as you climb: tell us what you already share.”)
  - T5 appended to `diag2.questions`
  - Option values: T1 `communaute, mentorat, enseignement, travail, reseaux, proches, pas-encore` (`exclusive: 'pas-encore'`); T4 `talk, atelier, mentorat, groupe, contenu`; T5 `oui, peut-etre, non`. Labels, types, `required`, `maxLength` exactly as the spec.

- [ ] **Step 1: Write the failing tests** in `tests/logic.test.ts`

```ts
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

test('T1: « Pas encore » does not combine; unknown values are refused; T5 is required on diag2', () => {
  const t = SCREENS.transmission;
  const base = { T4: ['atelier'] };
  assert.equal(validateScreen(t, { ...base, T1: ['pas-encore', 'mentorat'] }, DEFAULT_REFS).T1, 'exclusive');
  assert.equal(validateScreen(t, { ...base, T1: ['pas-encore'] }, DEFAULT_REFS).T1, undefined);
  assert.equal(validateScreen(t, { ...base, T1: ['ailleurs'] }, DEFAULT_REFS).T1, 'invalid');
  assert.equal(validateScreen(t, { T1: ['mentorat'] }, DEFAULT_REFS).T4, 'required');
  assert.equal(validateScreen(SCREENS.diag2, { D4: 'talk', P5: 'fr', D5: '1-2', D6: 'A' }, DEFAULT_REFS).T5, 'required');
});
```

(Use a valid `D4` value from `FORMATS`.) Existing tests keep passing: `flowFor('A')` and `totalSteps('D') === 6` are unchanged.

- [ ] **Step 2: Run** `npm test 2>&1 | tail -30` — Expected: FAIL (`asksTransmission` not exported / `SCREENS.transmission` undefined).

- [ ] **Step 3: Implement** the Interfaces above. `validateScreen`, case `multi`: after the `invalid` check, `else if (q.exclusive && v.includes(q.exclusive) && v.length > 1) errors[q.code] = 'exclusive'`. i18n `exclusive`: fr « Ce choix ne se combine pas avec les autres. », en “This choice can’t be combined with the others.”

- [ ] **Step 4: Run** `npm test` — Expected: PASS (including `tests/ai-topics.test.ts`'s « says nothing about the AI tool » over the new screen).

- [ ] **Step 5: Commit** — `Form: transmission questions and the « marraine » question`

### Task 3: The form follows the switch

**Files:**
- Modify: `src/lib/diagnostic.ts` (`wizardState`, `submitScreen`), `src/components/Wizard.tsx`
- Test: `tests/db/transmission.test.mjs`

**Interfaces:**
- Consumes: Task 2's `flowFor`, `resumeScreen`, `asksTransmission`, `TRANSMISSION_CODES`; `deleteAnswers(id, codes)` from `data.ts`.
- Produces: no new export. In `submitScreen`, `const transmission = asksTransmission(merged['P2'] ?? c?.city, refs)` decides legality (`wrong_branch` for `transmission` when false) and the next screen. On the `profile` screen, when the saved P2 differs from `c.city` and the new event does not ask, `deleteAnswers(id, [...TRANSMISSION_CODES])`. `wizardState` passes the flag to `resumeScreen`. `Wizard.tsx` computes the same flag from `answers['P2']` and its refs for `flowFor` and `totalSteps`.

- [ ] **Step 1: Write the failing tests** (in `tests/db/transmission.test.mjs`, helpers `profile`/`fresh` as in `calendar.test.mjs`; walk the form with `diag.submitScreen`)

```js
test('an event with the switch: diag2 leads to the transmission screen, then to the branch', { skip }, async () => {
  // profile P2 'iwd' → diag1 → diag2 { …, D6: 'A', T5: 'oui' } : r.next === 'transmission'
  // transmission { T1: ['mentorat'], T4: ['atelier'] } : r.next === 'a1'
});
test('an event without the switch: diag2 leads straight to the branch; the transmission screen is refused', { skip }, async () => {
  // P2 'devfest' … diag2 → r.next === 'a1'; submitScreen(token, 'transmission', …) → fatal 'wrong_branch'
});
test('moving to an event without the switch erases T1–T4; unchecking the switch keeps them', { skip }, async () => {
  // candidate A on 'iwd' answers T1–T4, then re-saves profile with P2 'devfest' → getAnswers has no T1..T4, still has T5
  // candidate B on 'iwd' answers T1–T4; coach sets ask_transmission = 0 on 'iwd'; B re-saves profile unchanged → T1..T4 still there
});
test('a pointer left on the transmission screen after the switch is turned off resumes on a valid screen', { skip }, async () => {
  // candidate on 'iwd' stops with current_screen 'transmission' (branch A); switch → 0; wizardState(c).candidate.current === 'a1'
  // and submitScreen(token, 'a1', valid a1 answers) succeeds
});
```

Write each body with real calls and `assert`s as the comments say.

- [ ] **Step 2: Run** `DATABASE_URL=… npm run test:db 2>&1 | tail -40` — Expected: the four tests FAIL (next is `a1` instead of `transmission`, etc.).

- [ ] **Step 3: Implement** the Interfaces above.

- [ ] **Step 4: Run** `npm run test:db` and `npm test` — Expected: PASS, only the known calendar failure. Then start the dev server (see the project's usual command) and walk the form in a browser with an event whose switch is on: the step counter shows 7 steps, « Retour » from `a1` goes to `transmission`.

- [ ] **Step 5: Commit** — `Form: the transmission screen follows the event's switch`

### Task 4: Admin — fiche, progress and the « Marraines » filter

**Files:**
- Modify: `src/lib/reminders.ts` (`screenProgress`), `src/lib/admin-data.ts` (`Row`, `candidateRows`), `src/app/admin/(panel)/candidates/page.tsx`, `src/app/admin/(panel)/candidates/[id]/page.tsx`, `src/app/admin/(panel)/page.tsx`, the reminder call sites (`src/lib/reminders.ts`, `src/lib/calendar-reminders.ts`)
- Create: `src/lib/mentors.ts`
- Test: `tests/mentors.test.ts` (new), `tests/db/transmission.test.mjs`

**Interfaces:**
- Consumes: Task 2's `flowFor`, `resumeScreen`, `asksTransmission`; `Refs.transmission`.
- Produces:
  - `screenProgress(c: Pick<Candidate, 'branch' | 'current_screen'>, transmission = false)` — total counts the transmission screen when the flag is set.
  - `Row.asks_transmission: boolean`, `Row.mentor: 'oui' | 'peut-etre' | 'non' | null` (T5, parsed from its JSON; a missing or unreadable answer is `null`).
  - `src/lib/mentors.ts`: `MENTOR_FILTERS = [['', 'Toutes les réponses'], ['oui', 'Marraines : oui'], ['ouvertes', 'Marraines : oui ou peut-être']] as const`; `matchesMentor(mentor: Row['mentor'], filter: string): boolean` (`''` → true; `'oui'` → mentor === 'oui'; `'ouvertes'` → oui or peut-etre; anything else → true, like the other filters ignore unknown values).
  - Candidates list: query parameter `mentor`, a `<select name="mentor">` after « Point de départ », kept by `href()` and counted in `filtered`.
  - Fiche « Réponses au formulaire »: screens are `flowFor(c.branch, asks || hasTransmissionAnswers)`; a T5 row is shown only when answered.

- [ ] **Step 1: Write the failing tests**

`tests/mentors.test.ts`:

```ts
test('the « Marraines » filter', () => {
  assert.equal(matchesMentor('oui', 'oui'), true);
  assert.equal(matchesMentor('peut-etre', 'oui'), false);
  assert.equal(matchesMentor('peut-etre', 'ouvertes'), true);
  assert.equal(matchesMentor('non', 'ouvertes'), false);
  assert.equal(matchesMentor(null, 'ouvertes'), false, 'a dossier from before the question never matches');
  assert.equal(matchesMentor(null, ''), true);
  assert.equal(matchesMentor('non', 'nimporte'), true, 'an unknown filter is ignored');
});
test('progress counts the transmission screen when the event asks for it', () => {
  assert.deepEqual(screenProgress({ branch: 'A', current_screen: 'a1' }, true), { done: 5, total: 7, label: SCREENS.a1.title.fr });
  assert.deepEqual(screenProgress({ branch: 'A', current_screen: 'a1' }), { done: 4, total: 6, label: SCREENS.a1.title.fr });
});
```

(`screenProgress` lives in `reminders.ts`, which imports the DB module: if importing it in a unit test pulls in a connection, move `screenProgress` into `src/lib/questions.ts`-free pure module `src/lib/progress.ts` and re-export it from `reminders.ts`; ledger the choice.)

In `tests/db/transmission.test.mjs`: `candidateRows()` returns `mentor: 'oui'` for a candidate who answered T5 « oui », `mentor: null` and no throw for one created by direct insert without T5, and `asks_transmission: true` for a candidate on `iwd`.

- [ ] **Step 2: Run** `npm test` and `npm run test:db` — Expected: FAIL (`mentors.ts` missing, `mentor` undefined).

- [ ] **Step 3: Implement** the Interfaces above. Pass the flag to `screenProgress` everywhere it is called: rows use `r.asks_transmission`; the fiche and the reminder senders compute `asksTransmission(c.city, await getRefs())` once per request or per run (never one query per candidate).

- [ ] **Step 4: Run** both suites — Expected: PASS. In the browser: the « Marraines » select filters the list and survives paging and sorting; a fiche of an IWD candidate shows the « Transmission » group; an old fiche shows no T5 line.

- [ ] **Step 5: Commit** — `Admin: « Marraines » filter, transmission answers on the fiche`

### Task 5: The AI reads what she transmits

**Files:**
- Modify: `src/lib/ai-topics.ts` (`facts`)
- Test: `tests/ai-topics.test.ts`

**Interfaces:**
- Consumes: question codes T1–T4 and their options (Task 2), `questionLabel`, `optionLabel`, `maskContacts`, `defang` (existing in `ai-topics.ts`).
- Produces: `facts(i)` ends with, when answered: T1 as option labels joined by « , » (`pas-encore` included as its label), T2 and T3 as masked free text (like A4), T4 as option labels. T5 never appears.

- [ ] **Step 1: Write the failing test**

```ts
test('facts carry what she already transmits, never the « marraine » answer', () => {
  const lines = facts({ ...baseInput, answers: { ...baseInput.answers, T1: ['mentorat', 'reseaux'], T2: 'J’ai aidé une amie, joignable au 699 99 99 99', T3: 'Git en une heure', T4: ['atelier'], T5: 'oui' } });
  const text = lines.join('\n');
  assert.match(text, /Où transmets-tu déjà ce que tu sais \? : Mentorat d’une personne, Réseaux sociaux, blog, vidéos/);
  assert.match(text, /\[numéro masqué\]/);
  assert.match(text, /Git en une heure/);
  assert.match(text, /Un atelier pratique/);
  assert.doesNotMatch(text, /accompagner à ton tour/);
});
```

(`baseInput`: reuse the input the file's existing `facts` tests build; adjust the labels to the exact typographic output of `L()` — non-breaking spaces before « ? » and « : ».)

- [ ] **Step 2: Run** `npm test` — Expected: FAIL (no T1 line).
- [ ] **Step 3: Implement** — a multi-option helper beside `optionLabel` (`(Array.isArray(v) ? v : []).map((x) => optionLabel(code, x, 'fr')).join(', ')`), lines added after the branch block.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** — `AI: topic ideas read what the candidate already transmits`
