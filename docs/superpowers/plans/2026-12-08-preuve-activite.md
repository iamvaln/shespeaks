# Preuve d'activité (livraison 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show on the public site the programme's figures (computed from the database), the speakers' testimonials and a page per talk given, fed from a « Sur le site » block in the admin fiche.

**Architecture:** Pure functions (`src/lib/proof.ts`) decide the figures, the bilingual fallback and who is public; a data module (`src/lib/talks.ts`) loads rows and writes talks; stage photos live in their own table and storage prefix, served publicly only through a route that re-checks visibility. Admin: a new fiche tab. Public: a night band and a testimonials section on the home page, `/talks` and `/talks/[id]`.

**Tech Stack:** Next.js 15 App Router (server components, server actions, route handlers), TypeScript run by Node's strip-types, `postgres` via `src/lib/db.ts` helpers (`all/get/run/insert/tx`, `?` placeholders), `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-08-preuve-activite-design.md`

## Global Constraints

- Migration is additive only, file `supabase/migrations/0018_talks.sql` (prod and preprod run `db:deploy`).
- Nothing about a speaker is public unless: talk `published` = true **and** her status is `jour_j` **and** the talk's event exists in `devfest_events`.
- Candidacy photos (table `photos`) are never served publicly. Free text of an « Autre » candidate (`city_other`) is never shown publicly.
- Talk title = `subjects.title`, never translated. Every public text field is FR + EN with fallback to the other language when empty.
- Stage photos: JPG/PNG checked on bytes (reuse `sniff`/`dims` logic from `src/lib/photos.ts`), 10 Mo max, 12 per talk; portrait: one, separate from the gallery.
- Public copy FR and EN in `src/lib/i18n.ts`; admin is French only. French typography goes through the existing `typo` pass (no manual non-breaking spaces).
- Home band: option B (night): background `var(--lp-navy)`, figures `var(--lp-amber)`, thin separators, 2 columns under 760px. Absent when nobody is `jour_j` or when the DB fails (never an error page).
- Commits without any Claude attribution line (user rule).

## Review Focus

1. A speaker who leaves `jour_j` (status set back, or « Non retenue ») while `published` stays true → disappears from home, `/talks`, her page (404) and her photo URLs (404). Test in Task 3 and Task 4.
2. An event renamed or deleted in Admin → Événements → a talk whose event row is gone is not public (no crash on a null event). Test in Task 3.
3. A testimonial or summary filled only in EN viewed in FR (and vice versa) → the other language shows, never an empty block. Test in Task 2.
4. A guessed photo URL (`/api/talk-photos/<id>` of an unpublished talk, or a candidacy photo id) → 404, same response as a missing id. Test in Task 4.
5. The home page with the DB down → renders without the band and testimonials. Test in Task 6 (figures loader returns `null` on error).

---

### Task 1: Migration 0018 (talks, stage photos)

**Files:**
- Create: `supabase/migrations/0018_talks.sql`
- Test: `tests/db/migrate.test.mjs` (existing: it runs every migration; add one assertion)

**Interfaces:**
- Produces tables:
  - `talks(id int identity pk, candidate_id int not null references candidates on delete cascade, event_id int not null references devfest_events on delete cascade, published int not null default 0, published_at timestamp, public_name text, tagline_fr text, tagline_en text, summary_fr text, summary_en text, testimonial_fr text, testimonial_en text, created_at timestamp default utc now, updated_at timestamp default utc now, unique(candidate_id, event_id))`
  - `talk_photos(id int identity pk, talk_id int not null references talks on delete cascade, filename text not null, mime text not null, size int not null, width int, height int, position int not null default 0, is_portrait int not null default 0, created_at timestamp default utc now)`; index on `talk_id`.
  - `alter table ... enable row level security` on both (same as 0001).
  - The portrait is the `talk_photos` row with `is_portrait = 1` (at most one per talk, enforced in code); it is not part of the gallery.

- [ ] **Step 1:** In `tests/db/migrate.test.mjs`, add a test `0018 creates talks and talk_photos` asserting both tables exist and that inserting two `talks` rows with the same `(candidate_id, event_id)` fails with code `23505`.
- [ ] **Step 2:** Run `npm run test:db` (needs `DATABASE_URL` to a local Postgres, e.g. `docker compose -f docker-compose.local.yml up -d`). Expected: the new test FAILS (relation does not exist).
- [ ] **Step 3:** Write `0018_talks.sql` (header comment in the style of 0016: what and why, « Additive only »).
- [ ] **Step 4:** Run `npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Commit `Talks: tables for the public talks and their stage photos (migration 0018)`.

### Task 2: Pure rules (figures, visibility, bilingual fallback, slug)

**Files:**
- Create: `src/lib/proof.ts`
- Test: `tests/proof.test.ts`

**Interfaces:**
- Consumes: `STATUS_PATH` from `src/lib/status.ts`; `findEvent`, `eventName` from `src/lib/data.ts` (pure).
- Produces:
  - `type FigureRow = { status: string; completed_at: string | Date | null; application_state: string | null; city: string | null; city_other: string | null }`
  - `type Figures = { applicants: number; sent: number; selected: number; onStage: number; events: { id: number; name: string; date: string | null }[] }`
  - `programFigures(rows: FigureRow[], events: { id: number; city: string; name: string; title: string | null; event_date: string | null }[]): Figures` — rules exactly as the spec table; `events` = distinct calendar events matched by `findEvent` for `jour_j` rows, sorted by `event_date` ascending.
  - `isPublic(t: { published: number | boolean; status: string; eventExists: boolean }): boolean`
  - `pickLang(fr: string | null, en: string | null, locale: Locale): string | null` — trimmed; the asked language, else the other, else null.
  - `talkSlug(id: number, publicName: string): string` → `"3-sandra-macheu"` (lowercase, accents stripped, non-alphanumerics → `-`, trimmed); `talkIdFromSlug(slug: string): number | null` reads the leading integer.

- [ ] **Step 1: Write the failing tests** in `tests/proof.test.ts`:
  - the production snapshot gives the spec's values: build the 15 rows of 2026-12-07 (statuses/app states/cities from the spec: 6 `jour_j` in yaounde ×5 + douala ×1; fiche 2 `retenue`/`retenue`; fiche 7 `non_retenue`/`soumise`/douala; 3 `diagnostic_recu` + 3 `sujet_valide` with `a_soumettre` and a `completed_at`; 1 `en_cours` without `completed_at`) → `{ applicants: 14, sent: 8, selected: 7, onStage: 6 }`, events `['DevFest Yaoundé 2026', 'DevFest Douala 2026']`.
  - `non_retenue` with `application_state='retenue'` → counted in `sent`, not in `selected`.
  - `candidature_soumise` with `application_state='a_soumettre'` (reopened) → counted in `sent`.
  - a `jour_j` row with `city='autre'`, `city_other='TEDx Yaoundé'` and no matching event → `onStage` +1, `events` unchanged; with `city_other='DevFest Douala 2026'` → matches the Douala event (no duplicate).
  - `isPublic`: true only for `(1, 'jour_j', true)`; false for each one condition missing.
  - `pickLang('', 'Hello', 'fr') === 'Hello'`, `pickLang('Salut', 'Hello', 'en') === 'Hello'`, `pickLang(' ', null, 'en') === null`.
  - `talkSlug(3, 'Raïssa Wokmeni') === '3-raissa-wokmeni'`; `talkIdFromSlug('3-raissa-wokmeni') === 3`; `talkIdFromSlug('abc') === null`.
- [ ] **Step 2:** Run `node --test --experimental-strip-types tests/proof.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `src/lib/proof.ts` (pure: no DB import; import `findEvent`/`eventName` only if `data.ts` loads without a DB connection at import time — otherwise move those two helpers' use behind a parameter).
- [ ] **Step 4:** Run `npm test`. Expected: all PASS.
- [ ] **Step 5:** Commit `Proof: programme figures, visibility and bilingual rules`.

### Task 3: Talks data (load, upsert, public lists)

**Files:**
- Create: `src/lib/talks.ts`
- Test: `tests/db/talks.test.mjs` (pattern of `tests/db/reminders.test.mjs`: throwaway database, migrations, `raw` client)

**Interfaces:**
- Consumes: Task 1 tables; Task 2 `programFigures`, `isPublic`, `pickLang`.
- Produces:
  - `type Talk` = the `talks` row.
  - `type PublicTalk = { id: number; slug: string; name: string; tagline: string | null; title: string; summary: string | null; testimonial: string | null; event: { id: number; name: string; date: string | null }; portraitId: number | null; photoIds: number[] }` (texts already resolved for a locale).
  - `loadFigures(): Promise<Figures | null>` — `null` on any DB error (logged), and `null` when `onStage === 0`.
  - `talkForFiche(candidateId: number): Promise<{ talk: Talk | null; event: EventRow | null; refusal: string | null }>` — event from `eventFor(candidate)`; `refusal` = `'Son événement n’est pas dans le calendrier : ajoute-le dans Événements pour pouvoir publier son talk.'` when null, `'Le bloc « Sur le site » s’ouvre quand elle est à « Jour J ».'` when status ≠ `jour_j`.
  - `saveTalk(candidateId: number, fields: { published: boolean; public_name: string; tagline_fr: string; tagline_en: string; summary_fr: string; summary_en: string; testimonial_fr: string; testimonial_en: string }): Promise<{ ok: true; talkId: number } | { ok: false; msg: string }>` — upsert on `(candidate_id, event_id)`; sets `published_at` the first time `published` becomes true; refuses to publish without `public_name`.
  - `newTalkDefaults(c: Candidate, s: Subject | undefined): { public_name: string; summary_fr: string; summary_en: string }` — `public_name` = `c.name`; the abstract goes into `summary_en` when `c.talk_language === 'en'`, else `summary_fr`.
  - `publicTalks(locale: Locale): Promise<PublicTalk[]>` — public ones only (Task 2 `isPublic`), sorted by event date desc then `published_at` desc.
  - `publicTalk(id: number, locale: Locale): Promise<PublicTalk | null>`
  - `homeTestimonials(locale: Locale, limit = 3): Promise<PublicTalk[]>` — `publicTalks` filtered on a non-empty resolved testimonial, first `limit`.

- [ ] **Step 1: Write the failing tests** in `tests/db/talks.test.mjs`: seed two events and candidates, then:
  - `loadFigures()` matches `programFigures` on the seeded rows; returns `null` when no one is `jour_j`.
  - `saveTalk` on a `jour_j` candidate creates one row; a second call updates it (still one row); `published_at` set once and kept on later saves.
  - `saveTalk` with `published: true` and empty `public_name` → `{ ok: false }`.
  - `publicTalks('fr')`: contains the published `jour_j` talk; not after its status is set to `repetition_faite`; not after `published = 0`; not after its event row is deleted (cascade removes the talk: assert no throw and empty list).
  - `pickLang` fallback applied: talk with only `testimonial_en` → `homeTestimonials('fr')[0].testimonial` is the EN text.
  - `homeTestimonials` skips a published talk without testimonial and returns at most 3.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `src/lib/talks.ts` (one query joining `talks`, `candidates`, `subjects`, `devfest_events`; the portrait = the `is_portrait` photo, else the first gallery photo by `position, id`).
- [ ] **Step 4:** Run `npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Commit `Talks: data layer (figures loader, fiche talk, public lists)`.

### Task 4: Stage photos (upload, order, portrait, public route)

**Files:**
- Create: `src/lib/talk-photos.ts`, `src/app/api/admin/talks/[id]/photos/route.ts`, `src/app/api/talk-photos/[id]/route.ts`
- Modify: `src/lib/photos.ts` (export `sniff` and `dims` instead of duplicating them)
- Test: `tests/db/talk-photos.test.mjs`

**Interfaces:**
- Consumes: Task 3 `Talk`, Task 2 `isPublic`; `putObject/getObject/removeObject` from `src/lib/storage.ts`.
- Produces:
  - `MAX_TALK_PHOTOS = 12`
  - `addTalkPhoto(talkId: number, data: Buffer, opts: { portrait: boolean }): Promise<{ id?: number; error?: PhotoError }>` — object path `talks/<talkId>/<uuid>.<ext>`; `portrait: true` replaces the previous portrait (old file and row removed); the gallery limit ignores the portrait.
  - `deleteTalkPhoto(talkId: number, photoId: number): Promise<void>`
  - `moveTalkPhoto(talkId: number, photoId: number, dir: -1 | 1): Promise<void>` — swaps `position` with the neighbour.
  - `talkPhotos(talkId: number): Promise<{ portrait: TalkPhoto | null; gallery: TalkPhoto[] }>`
  - `publicPhoto(photoId: number): Promise<TalkPhoto | null>` — the photo only if its talk is public (same rule as Task 3).
  - `POST /api/admin/talks/[id]/photos` (multipart: `file`, `portrait=1|0`) — `getSessionCoach()` else 403; answers JSON `{ ok, msg }` with the French messages of the existing photo errors.
  - `GET /api/talk-photos/[id]` — 404 unless `publicPhoto`; `cache-control: public, max-age=3600`, `x-content-type-options: nosniff`.

- [ ] **Step 1: Write the failing tests**: add 2 gallery photos + 1 portrait to a talk; `talkPhotos` returns portrait separate and gallery in order; a 13th gallery photo → `too_many`; a second portrait replaces the first (one portrait row, old file gone from `DATA_DIR/uploads`); `moveTalkPhoto` swaps order; `publicPhoto` returns null when the talk is unpublished, when status ≠ `jour_j`, and for an id that is a candidacy photo id (different table: assert null).
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Implement `src/lib/talk-photos.ts` and the two routes (`export const dynamic = 'force-dynamic'`; read the body with `await req.formData()`; 10 Mo check before reading the bytes via `file.size`).
- [ ] **Step 4:** Run `npm run test:db` and `npm run typecheck`. Expected: PASS, no type errors.
- [ ] **Step 5:** Commit `Talks: stage photos with a portrait, served publicly only for a public talk`.

### Task 5: Admin fiche tab « Sur le site »

**Files:**
- Modify: `src/lib/fiche-tabs.ts` (new input `onStage: boolean`, tab `{ id: 'site', label: 'Sur le site' }` placed last when true), `src/app/admin/(panel)/candidates/[id]/page.tsx` (render the tab), `src/app/admin/actions.ts` (`saveTalkAction`, `talkPhotoAction`)
- Create: `src/components/TalkPhotos.tsx` (client: upload with `fetch` to Task 4's POST route, list with ↑ ↓ and delete buttons calling `talkPhotoAction`)
- Test: `tests/fiche-tabs.test.ts`

**Interfaces:**
- Consumes: Task 3 `talkForFiche`, `saveTalk`, `newTalkDefaults`; Task 4 `talkPhotos`, `deleteTalkPhoto`, `moveTalkPhoto`; Task 2 `talkSlug`.
- Produces: `saveTalkAction(f: FormData)` (fields of `saveTalk`, checkbox `published`), `talkPhotoAction(f: FormData)` (`op` = `delete|up|down`, `photo_id`, `talk_id`); both `requireCoach()`, then `back(cpath(id, 'site'), …)` and `revalidatePath('/')`, `revalidatePath('/talks', 'layout')`.

Tab content, top to bottom: the refusal line from `talkForFiche` (if any, nothing else editable); the switch « Publier sur le site » with the help line « Seulement avec son accord. » and, when published, a link « Voir sa page » to `/talks/<slug>`; « Nom public »; for each of « Ligne de présentation », « Résumé du talk », « Témoignage », two fields side by side « Français » / « English » (stacked on narrow screens); the talk title shown read-only with « (titre du sujet, modifiable dans l'onglet Sujet) »; « Enregistrer » (`InlineForm` + `watchEdits`, like the subject form). Below: « Portrait » (one photo, replace/delete) and « Photos sur scène » (`TalkPhotos`), shown once the talk exists (after the first save), with « Enregistre d'abord le bloc pour ajouter des photos. » before that. Empty fields are prefilled from `newTalkDefaults` until the first save.

- [ ] **Step 1:** In `tests/fiche-tabs.test.ts`, add: with `onStage: true` the last tab is `site` « Sur le site »; with `onStage: false` there is no `site` tab; existing expectations unchanged.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL on the new cases.
- [ ] **Step 3:** Implement `ficheTabs` change, the tab in the fiche page, the two actions and `TalkPhotos`.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: PASS. Then `npm run dev` against the local DB, set a seeded candidate to `jour_j`, fill the tab, upload a portrait and two photos, reorder, publish: each action shows its confirmation message and the page keeps the tab.
- [ ] **Step 5:** Commit `Fiche: « Sur le site » tab (public name, bilingual texts, portrait and stage photos)`.

### Task 6: Home page (figures band, testimonials, menu)

**Files:**
- Modify: `src/app/(public)/page.tsx`, `src/app/(public)/landing.css`, `src/lib/i18n.ts` (`home.proof`, `home.voices`, `home.nav.talks` in `fr` and `en`), `src/components/SiteHeader.tsx` (link « Talks » to `/talks`)
- Create: `src/components/ProofBand.tsx`, `src/components/Voices.tsx` (server components, props only, no data access)

**Interfaces:**
- Consumes: Task 3 `loadFigures`, `homeTestimonials`; Task 2 `talkSlug`.
- Produces: `ProofBand({ figures, locale })`, `Voices({ talks, locale })`.

Copy (FR / EN):
- eyebrow « Ce qu’on a déjà fait » / « What we have done so far »
- title `${onStage} femmes préparées par SheSpeaks sont déjà montées sur scène` / `${onStage} women prepared by SheSpeaks have already taken the stage`
- figures: « postulantes / ont envoyé leur intérêt », « candidatures envoyées / sujet préparé et soumis aux organisateurs », « retenues / par les organisateurs », « sur scène / ont présenté leur talk » — EN « applicants / sent their interest », « applications sent / topic prepared and submitted to the organisers », « selected / by the organisers », « on stage / gave their talk »
- events line « Sur {n} événements : » / « Across {n} events: » (singular « Sur 1 événement : » / « At 1 event: »), one chip per event name
- voices: eyebrow « Elles racontent » / « In their words », link « Voir tous les talks » / « See all talks »

Layout: `ProofBand` right after the hero section, styles from the validated mockup (classes `lp-proof`, `lp-proof-stats`; see Global Constraints). `Voices` right after it: 3 cards (testimonial clamped to 6 lines with CSS `line-clamp`, portrait 56px round via `/api/talk-photos/<portraitId>`, name, title, event), each card links to its talk page. Both render nothing when given `null`/`[]`. Load both with `Promise.all` wrapped so a failure yields `null`/`[]`.

- [ ] **Step 1:** Add to `tests/logic.test.ts` (or a new `tests/proof-copy.test.ts`): the FR and EN dictionaries both define `home.proof.title(6)`, the four figure labels, `home.proof.events(1)` and `(2)` with the singular/plural forms above.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement copy, components, CSS, page wiring and the header link (the link also goes in the footer section links, like the other ones).
- [ ] **Step 4:** Run `npm test && npm run typecheck && npm run build`. Expected: PASS. In `npm run dev`: home shows the band and the testimonials; stop the local Postgres and reload: home renders without them, no error page.
- [ ] **Step 5:** Commit `Home: the programme's figures (night band) and the speakers' testimonials`.

### Task 7: Public pages `/talks` and `/talks/[slug]`

**Files:**
- Create: `src/app/(public)/talks/page.tsx`, `src/app/(public)/talks/[slug]/page.tsx`, `src/app/(public)/talks/talks.css`, `src/components/Gallery.tsx` (client: thumbnails, click opens a full-size `<dialog>` with previous/next and Escape)
- Modify: `src/lib/i18n.ts` (`talks` section FR/EN)

**Interfaces:**
- Consumes: Task 3 `publicTalks`, `publicTalk`; Task 2 `talkSlug`, `talkIdFromSlug`.

Behaviour:
- `/talks`: `SiteHeader` (landing variant) + title « Les talks » / « Talks », lead « Les talks donnés par les femmes accompagnées par SheSpeaks. » / « Talks given by women supported by SheSpeaks. »; groups by event (heading = event name + date formatted with `fmtDate`), cards (portrait, name, tagline, title) linking to `/talks/<slug>`. Empty state « Les premiers talks arrivent bientôt. » / « The first talks are coming soon. »
- `/talks/[slug]`: `talkIdFromSlug`, `publicTalk`; `notFound()` when null; when the slug text differs from `talkSlug(id, name)`, `permanentRedirect` to the right one. Content: portrait, name, tagline, title, event + date, « Le talk » summary, « Son témoignage » / « In her words » testimonial, `Gallery`, back link « Tous les talks ». `generateMetadata`: title `${title} · ${name}`, description = summary (first 160 chars), `openGraph.images` = portrait URL.
- Both `export const dynamic = 'force-dynamic'`.

- [ ] **Step 1:** Add to `tests/db/talks.test.mjs`: `publicTalk(id, 'en')` returns null for an unpublished talk and the resolved EN fields for a published one (the page relies on it).
- [ ] **Step 2:** Run `npm run test:db`. Expected: PASS if Task 3 is right (it guards the page contract; fix Task 3 if not).
- [ ] **Step 3:** Implement the two pages, `Gallery`, CSS and copy.
- [ ] **Step 4:** Run `npm run typecheck && npm run build`. In `npm run dev`: `/talks` lists the published talk; its page shows everything; `/talks/<id>-wrong-name` redirects; unpublishing gives 404 on the page and on its photos; the gallery opens, navigates, closes with Escape; the page reads well at 390px wide.
- [ ] **Step 5:** Commit `Talks: public list and talk page with the stage photo gallery`.

### Task 8: Preprod check and handover

- [ ] **Step 1:** Push the branch, open the PR to `develop` (description without Claude attribution), wait for CI green.
- [ ] **Step 2:** After merge (owner's explicit go), preprod deploys; on https://sheleads.techiesconnect.net run the migration (`db:deploy` in the deploy job), set a test candidate to `jour_j`, fill « Sur le site », publish, check home band + testimonials + `/talks` + talk page + 404 after unpublishing, on desktop and mobile. Screenshots for the owner.
- [ ] **Step 3:** Hand over to the owner for review; production release only on her go (release PR develop → main, tag, Production approval by her).
