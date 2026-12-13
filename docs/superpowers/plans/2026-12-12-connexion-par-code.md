# Connexion par email et code — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everyone (candidates and coaches) signs in with their email and a 6-digit one-time code; sessions live server-side (hashed),
expire after 7 idle days / 30 days at most and can be revoked; no secret is ever in a link or stored in clear; the candidature form
verifies the email at the end of « Ton profil »; disposable and admin-blocked email domains are refused on new sign-ups.

**Architecture:** Three new pure-DB modules — `sessions.ts` (create / read / touch / revoke / purge, raw key in, row out),
`login-codes.ts` (issue / verify a code for a mailbox and a purpose, with an optional JSON payload), `email-domains.ts` (disposable
list + admin rules) — and one thin cookie layer (`session-cookies.ts`, the only file touching `next/headers` cookies for sessions).
Every reader of the old `ss_token` cookie or of `candidates.token`, and the coach signed cookie, moves to that layer. The plaintext
`candidates.token`, `resume_codes` and `login_tokens` are dropped last, once nothing reads them.

**Tech Stack:** Next.js 15 App Router, TypeScript run by Node 22 `--experimental-strip-types`, Postgres through `src/lib/db.ts`
(`?` placeholders, `tx`), `node:test`, `scripts/smoke.mjs` against the built container in CI.

**Spec:** `docs/superpowers/specs/2026-12-12-connexion-par-code-design.md`

## Global Constraints

- Commit messages never carry `Co-Authored-By: Claude …`, « Generated with Claude Code » or any assistant attribution.
- Node 22: `export PATH=/opt/homebrew/opt/node@22/bin:$PATH` before `npm test` / `npm run test:db`.
- DB tests: `DATABASE_URL=postgres://shespeaks:shespeaks@localhost:55432/shespeaks npm run test:db` (docker `ss-test-pg`). Known
  local-only failure: « written to today … 22:59 UTC ». DB tests that reach `mail.ts` import `./next-stub.mjs` first.
- Code: 6 digits, **10 minutes**, single use, **5 tries**, a new code voids the previous one for the same mailbox and purpose, stored as
  HMAC (`secret()`), never in clear, never in `email_log` (subject and body masked at write time).
- Session: random key of 32 bytes (`base64url`), only `sha256(key)` stored; valid while not revoked, `now < created_at + 30 days` and
  `now < last_seen_at + 7 days`; `last_seen_at` written at most once per hour. Cookies `httpOnly`, `SameSite=Lax`, `Secure` + name
  prefixed `__Host-` when `NODE_ENV=production`, `path=/`, no `domain`, `maxAge` 30 days. Candidate cookie `ss_session`, coach cookie
  `ss_coach` (the prefix is added in production).
- Answers never say whether an email has a dossier or a coach account (same response, same work).
- Disposable/blocked message, exactly: FR « Utilise une adresse email que tu consultes durablement. » / EN « Use an email address you
  will keep checking. ». Same message for disposable and blocked.
- Domain rules apply to: creating a dossier, changing a candidate's email (by her or by an admin). Never to signing in to an existing
  dossier or coach account.
- No secret in any URL or email except the code itself. Every candidate-facing link to her space is `${appUrl()}/acces`.
- Copy for coaches is gender-neutral from now on (« coach », not « une coach ») in the texts this plan touches.
- Migrations additive, except the last task's drop, which runs after a backup.
- Rate limits stay as today (`ratelimit.ts`), with `resume:*` buckets reused for candidate code checks and `login:*` / `verify:ip` for
  coaches.

## Review Focus

1. A visitor who refreshes the tab, or closes and reopens it, while the « Ton profil » code is pending: the code screen comes back with
   her answers, and typing the code still creates the dossier with them (Task 7 test: the payload is server-side, the code is enough).
2. Two dossiers on one mailbox, the code typed on `/acces`: the unfinished one opens; switching to the other works without a new code
   only within the same mailbox, and a hand-built switch to another person's dossier is refused as « introuvable » (Task 6 test).
3. A coach deactivated while signed in: her very next request is signed out, not at cookie expiry (Task 9 test).
4. A forged `X-Real-Ip` / first `X-Forwarded-For` entry from the client does not move the client into a fresh rate-limit bucket
   (Task 1 unit test, Task 12 live check).
5. A code for purpose `coach` typed on `/acces` (or the reverse), or a code for mailbox A typed with mailbox B: refused, counted as a try
   (Task 4 test).

---

### Task 1: The client IP cannot be forged

**Files:**
- Modify: `src/lib/ratelimit.ts` (`requestIp`), `scripts/smoke.mjs` (every `'x-real-ip': …` request header becomes `'x-forwarded-for': …`)
- Test: `tests/ratelimit-ip.test.ts` (new)

**Interfaces:**
- Produces: `requestIp(h: Headers): string` — the **last** entry of `X-Forwarded-For` (trimmed) when present, else `X-Real-Ip`, else
  `'unknown'`. (Traefik appends the address that connected to it as the last entry; anything before it is what the client sent.)

- [ ] **Step 1: Write the failing tests**

```ts
test('the last X-Forwarded-For entry wins: earlier ones come from the client', () => {
  assert.equal(requestIp(new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7' })), '203.0.113.7');
});
test('a forged X-Real-Ip does not beat X-Forwarded-For', () => {
  assert.equal(requestIp(new Headers({ 'x-real-ip': '6.6.6.6', 'x-forwarded-for': '203.0.113.7' })), '203.0.113.7');
});
test('without X-Forwarded-For, X-Real-Ip, else unknown', () => {
  assert.equal(requestIp(new Headers({ 'x-real-ip': '198.51.100.2' })), '198.51.100.2');
  assert.equal(requestIp(new Headers()), 'unknown');
});
```

- [ ] **Step 2: Run** `npm test` — Expected: the first two FAIL (today the first entry / `x-real-ip` wins).
- [ ] **Step 3: Implement** `requestIp` as in Interfaces; update `scripts/smoke.mjs` headers.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Client IP: trust only the address the proxy appends"`

### Task 2: Schema — sessions, codes, domain rules, verified emails

**Files:**
- Create: `supabase/migrations/0022_login_codes_sessions.sql`
- Test: `tests/db/migrate.test.mjs` (extend), `tests/db/verified-backfill.test.mjs` (new)

**Interfaces:**
- Produces tables / columns (house style: `integer generated always as identity`, booleans `integer not null default 0`, UTC
  `timestamp`, `enable row level security` on every new table):
  - `sessions(id, token_hash text unique not null, subject text not null check (subject in ('candidate','coach')), candidate_id integer references candidates(id) on delete cascade, coach_id integer references coaches(id) on delete cascade, created_at, last_seen_at, expires_at timestamp not null, revoked_at timestamp)`, with a check that exactly one of `candidate_id` / `coach_id` is set and matches `subject`; index on `coach_id`, `candidate_id`.
  - `login_codes(id, purpose text not null check (purpose in ('candidate','coach')), mailbox text not null, code_hash text not null, payload jsonb, expires_at, attempts integer not null default 0, used_at, created_at)`; index on `(purpose, mailbox)`.
  - `email_domain_rules(id, domain text not null unique, kind text not null check (kind in ('block','allow')), reason text, created_by integer references coaches(id) on delete set null, created_at)`.
  - `candidates.email_verified_at timestamp`, `coaches.email_verified_at timestamp`.
  - Backfill, in the same migration, between the lines `-- backfill:begin` and `-- backfill:end`: `candidates.email_verified_at` = the earliest of `proposals.answered_at` (not null) and `messages.created_at` where `author='candidate'`, for that candidate; null when neither exists.

- [ ] **Step 1: Write the failing tests** — migrate test asserts the three tables and two columns exist. Backfill test (own DB, fully
  migrated): insert 3 candidates — one with a proposal answered `2026-10-13 05:23:04` and a candidate message `2026-10-29 06:04:34`,
  one with only a candidate message `2026-11-09 11:43:00`, one with nothing —, set their `email_verified_at` to null, then run the text
  between `-- backfill:begin` and `-- backfill:end` read from the migration file (`raw.unsafe(...)`), so the statement that ships is the
  one tested; assert `2026-10-13 05:23:04`, `2026-11-09 11:43:00`, `null`.
- [ ] **Step 2: Run** `npm run test:db` — Expected: FAIL (tables missing).
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: Run** `npm run test:db` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Schema: server-side sessions, login codes, email domain rules, verified emails"`

### Task 3: Sessions

**Files:**
- Create: `src/lib/sessions.ts` (pure DB, no `next/*` import), `src/lib/session-cookies.ts` (the only cookie layer)
- Test: `tests/db/sessions.test.mjs` (new)

**Interfaces:**
- Produces (`sessions.ts`):
  - `SESSION_IDLE_DAYS = 7`, `SESSION_MAX_DAYS = 30`, `TOUCH_EVERY_MIN = 60`
  - `type SessionSubject = { subject: 'candidate'; candidateId: number } | { subject: 'coach'; coachId: number }`
  - `createSession(s: SessionSubject): Promise<string>` — returns the raw key.
  - `readSession(raw: string | undefined): Promise<(SessionSubject & { id: number }) | null>` — null when unknown, revoked, idle or
    past max; touches `last_seen_at` when older than `TOUCH_EVERY_MIN`. A coach session is also null when the coach is not `active`.
  - `revokeSession(raw: string): Promise<void>`, `revokeCoachSessions(coachId: number): Promise<void>`,
    `revokeCandidateSessions(candidateId: number): Promise<void>`
  - `purgeSessions(): Promise<number>` — deletes rows revoked or expired more than 30 days ago.
- Produces (`session-cookies.ts`, uses `cookies()` from `next/headers`):
  - `CANDIDATE_COOKIE`, `COACH_COOKIE` (names per Global Constraints), `sessionCookieOptions`
  - `getCandidateFromSession(): Promise<Candidate | undefined>` (cached per request with `react` `cache`)
  - `openCandidateSession(candidateId: number): Promise<void>` (revokes the browser's current candidate session first, sets the cookie)
  - `openCoachSession(coachId: number): Promise<void>`, `closeCandidateSession()`, `closeCoachSession()`
  - For route handlers that build a `NextResponse`: `setSessionCookie(res: NextResponse, which: 'candidate' | 'coach', raw: string)`.

- [ ] **Step 1: Write the failing tests** (`sessions.test.mjs`, own DB like `talks.test.mjs`):
  - `createSession` stores only the hash: `select token_hash from sessions` ≠ raw, = `sha256(raw)` hex.
  - `readSession(raw)` returns `{ subject: 'candidate', candidateId }`; `readSession('nope')` and `readSession(undefined)` → null.
  - idle: set `last_seen_at = now - 7 days - 1 minute` → null; `now - 6 days` → valid and `last_seen_at` moved to ~now.
  - max: `created_at = now - 30 days - 1 minute`, `last_seen_at = now`, `expires_at` accordingly → null.
  - touch throttle: two reads within the hour write `last_seen_at` once (compare values).
  - `revokeSession` → null; `revokeCoachSessions` → every session of that coach null, another coach's still valid.
  - coach set `active=0` → `readSession` null with no revoke call.
  - `purgeSessions` removes a row revoked 31 days ago, keeps one revoked yesterday.
- [ ] **Step 2: Run** — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** both files. `readSession` compares by `token_hash` lookup (unique index), not in JS.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Sessions kept server-side: hashed key, 7 idle days, 30 days at most, revocable"`

### Task 4: Login codes, their emails, and codes masked in the log

**Files:**
- Create: `src/lib/login-codes.ts`
- Modify: `src/lib/mail.ts` (new templates, `coachLogin`/`candidateAccessLinks` replaced), `src/lib/maillog.ts` (`logText` → masks
  codes; subject too), the place `sendMail` writes `email_log` (apply masking to subject and body before the insert)
- Test: `tests/db/login-codes.test.mjs` (new), `tests/maillog.test.ts` (extend)

**Interfaces:**
- Produces:
  - `CODE_TTL_MINUTES = 10`, `CODE_MAX_TRIES = 5`
  - `type CodePurpose = 'candidate' | 'coach'`
  - `issueLoginCode(i: { purpose: CodePurpose; email: string; payload?: unknown }): Promise<string>` — keyed by `mailboxKey(email)`.
  - `verifyLoginCode(i: { purpose: CodePurpose; email: string; code: string; ip: string }): Promise<{ ok: true; payload: unknown } | { wrong: true } | { retryAfterSec: number }>` — rate bucket `resume:ip` for `candidate`, `verify:ip` for `coach`; a wrong code increments `attempts` of every live code of that purpose and mailbox; at `CODE_MAX_TRIES` the code is void; success marks it used (race-safe `UPDATE … WHERE used_at IS NULL RETURNING`).
  - `codeHash(purpose, mailbox, code): string` (see Task 6 step 3 for why it is exported).
  - Mail templates: `loginCodeEmail(code: string, loc: Locale, who: 'candidate' | 'coach'): Built`. FR candidate subject « Ton code SheSpeaks : {code} » body « Tape ce code sur la page où tu l’as demandé. Il est valable 10 minutes et ne sert qu’une fois. » + « Si tu n’as rien demandé, ignore cet email. »; coach: subject « Ton code de connexion SheSpeaks : {code} », same body, footer « SheSpeaks · espace coach ». EN equivalents. No link, no button.
  - Email kinds: `candidate_code`, `coach_code`. `logText`/subject masking replaces any 6-digit run in these kinds with `••••••`.

- [ ] **Step 1: Write the failing tests:**
  - issue then verify with the right code → `{ ok: true, payload }` (payload round-trips an object); verify again → `{ wrong: true }`.
  - a second `issueLoginCode` voids the first: first code → wrong, second → ok.
  - 5 wrong tries then the right code → wrong.
  - expired (set `expires_at` in the past) → wrong.
  - purpose mismatch: issued for `coach`, verified as `candidate` → wrong. Mailbox mismatch → wrong.
  - mailbox rule: issued for `Jane.Doe+x@gmail.com`, verified with `janedoe@gmail.com` → ok (same `mailboxKey`).
  - `select code_hash` ≠ code.
  - maillog: for kinds `candidate_code` and `coach_code`, subject and text have no 6-digit run; other kinds unchanged.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run test:db` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "One-time login codes by mailbox and purpose; codes never kept in the email log"`

### Task 5: Disposable and blocked email domains

**Files:**
- Create: `src/lib/email-domains.ts`, `src/data/disposable-domains.json` (array of lowercase domains, from
  `https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf`),
  `scripts/update-disposable-domains.mjs` (downloads that file, writes the JSON sorted and deduplicated; run by hand, never at runtime)
- Modify: `src/app/admin/(panel)/settings/page.tsx` (section « Domaines email »: list of rules, add form `domain`, `kind`, `reason`,
  delete button), `src/app/admin/actions.ts` (`saveDomainRuleAction`, `deleteDomainRuleAction`, both `requireCoach()` for now),
  `src/app/admin/(panel)/candidates/page.tsx` (pill « Domaine bloqué » on rows whose email is refused by the rules)
- Test: `tests/email-domains.test.ts` (pure matcher), `tests/db/email-domains.test.mjs`

**Interfaces:**
- Produces:
  - `domainOf(email: string): string` (lowercase, IDN to ASCII as `contact.ts` does)
  - `matchesDomain(domain: string, rule: string): boolean` — equal, or `domain` ends with `.` + `rule`.
  - `pureDomainVerdict(domain: string, rules: { domain: string; kind: 'block' | 'allow' }[], disposable: ReadonlySet<string>): 'ok' | 'refused'` — an `allow` rule matching wins; else a `block` rule or a disposable entry matching (domain or a parent) → refused.
  - `emailDomainAllowed(email: string): Promise<boolean>` (loads rules, cached 60 s per process).
  - Error code `disposable_email`, copy in `src/lib/i18n.ts` / form errors per Global Constraints.

- [ ] **Step 1: Write the failing tests:** `yopmail.com` refused; `mail.yopmail.com` refused; `gmail.com` ok; admin `block`
  `example-bad.cm` refuses `x@example-bad.cm` and `x@sub.example-bad.cm`; admin `allow` `yopmail.com` makes `x@yopmail.com` ok;
  `notyopmail.com` ok (suffix must be at a dot); DB: `emailDomainAllowed` follows a rule inserted in `email_domain_rules`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the module, data file and script, the settings section and the pill. Saving a rule normalises the domain
  (lowercase, trim, strip a leading `@` or `*.`) and refuses an empty or malformed one.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Refuse disposable and blocked email domains on new sign-ups; rules managed in Paramètres"`

### Task 6: Candidates sign in with email and code; sessions everywhere

**Files:**
- Modify: `src/lib/access.ts` (`requestAccess` sends `loginCodeEmail` only, `issueLoginCode({ purpose: 'candidate', email })`; the
  « links » list goes away), `src/app/api/acces/code/route.ts` (verify → open session), every reader of `TOKEN_COOKIE` /
  `getCandidateFromCookie` / `getCandidateByToken` (list from `grep -rn "TOKEN_COOKIE\|getCandidateFromCookie\|getCandidateByToken" src`:
  `src/lib/locale.ts`, `src/app/actions.ts`, `src/app/(public)/page.tsx`, `src/app/(public)/(app)/interet/page.tsx`,
  `src/app/(public)/(app)/plan/page.tsx`, `src/app/api/diag/{save,consent,photo,photo/sign,photo/commit}/route.ts`,
  `src/app/api/espace/{message,soumis,repondre}/route.ts`, `src/app/api/photos/[id]/route.ts`), `src/app/reprendre/[token]/route.ts`
  (always redirects to `/acces?lien=ancien`, sets nothing), `src/app/(public)/acces/*` (code step, notice for `?lien=ancien`,
  dossier choice), `src/app/(public)/(app)/plan/page.tsx` (« Me déconnecter », « Changer de dossier » when the mailbox has more)
- Create: `src/app/api/acces/choisir/route.ts` (switch dossier), `src/app/api/acces/sortir/route.ts` (sign out)
- Test: `tests/db/candidate-login.test.mjs` (new), `scripts/smoke.mjs` (resume section rewritten)

**Interfaces:**
- Consumes: `issueLoginCode`, `verifyLoginCode` (Task 4), `openCandidateSession`, `getCandidateFromSession` (Task 3),
  `journeysOf`, `resumeTarget` (moved from `resume-code.ts` into `access.ts`, unchanged).
- Produces:
  - `signInCandidate(email: string, code: string, ip: string): Promise<{ ok: true; candidateId: number; next: '/plan' | '/interet'; others: number } | { wrong: true } | { retryAfterSec: number }>` in `access.ts` — opens `resumeTarget`; sets `email_verified_at` when null; `others` = how many other dossiers the mailbox has.
  - `switchDossier(currentCandidateId: number, targetId: number): Promise<boolean>` — true only when both belong to the same mailbox.
  - `POST /api/acces/code` `{ email, code }` → `{ ok, next, others }` + candidate cookie. `POST /api/acces/choisir` `{ candidateId }` (session required) → 200 + new cookie, or 404. `POST /api/acces/sortir` → revokes, clears, 303 to `/`.

- [ ] **Step 1: Write the failing tests:**
  - unknown email + any code → `{ wrong: true }`, same shape as a wrong code for a known email.
  - known email, right code → ok, opens the unfinished dossier when there is one, else the most recent; `email_verified_at` set.
  - `switchDossier` between two dossiers of `a@x.cm` → true; to a dossier of `b@x.cm` → false.
  - the `/reprendre/<token>` route handler (import and call `GET`) with a real token → redirect to `/acces?lien=ancien` and no
    `Set-Cookie`.
  - smoke: profile → planted code (Step 3) → session cookie;
    `/reprendre/x` → `/acces`; `/plan` without session → `/acces`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.** In `npm run dev` without Resend, the code appears in the server console (as `devLink` does today) and in
  a response field `devCode` **only when `NODE_ENV === 'development'`** — never in a production build, CI included. The smoke (which
  runs against production builds) gets a usable code by **planting** one: it requests a code through the API (so the real path runs),
  then inserts its own `login_codes` row for the same purpose and mailbox with the hash of `123456`, computed with the exported
  `codeHash(purpose, mailbox, code)` formula and `SESSION_SECRET`, through the `postgres` package and `DATABASE_URL`. Add
  `DATABASE_URL: postgresql://shespeaks:shespeaks@localhost:5432/shespeaks` to both smoke steps of `.github/workflows/ci.yml`.
  `login-codes.ts` exports `codeHash(purpose: CodePurpose, mailbox: string, code: string): string` (HMAC-SHA256 hex of
  `` `${purpose}:${mailbox}:${code}` `` with `secret()`).
- [ ] **Step 4: Run** unit, DB, and `node scripts/smoke.mjs` against `npm run dev` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Candidates sign in with their email and a code; their space runs on server-side sessions"`

### Task 7: The form verifies the email at the end of « Ton profil »

**Files:**
- Modify: `src/lib/diagnostic.ts` (`submitScreen`), `src/app/api/diag/save/route.ts`, `src/components/Wizard.tsx` (code step after
  profile), `src/components/ResumeCode.tsx` (posts to the new route, offers « Renvoyer un code »)
- Create: `src/app/api/diag/verify/route.ts`
- Test: `tests/db/form-code.test.mjs` (new), `tests/logic.test.ts` (adjust what still assumes a cookie set by `/api/diag/save`)

**Interfaces:**
- Consumes: Tasks 3–6.
- Produces:
  - `submitScreen(session: Candidate | undefined, screenId, values, ui, ip, startNew)` — first parameter is the session's candidate,
    no token. On `profile` **without session**: all current checks + `emailDomainAllowed` (`P4` error `disposable_email`) +
    `checkCreateEmail`; then `issueLoginCode({ purpose: 'candidate', email, payload: { answers: <profile answers>, locale: ui, startNew } })`,
    send `loginCodeEmail`, and return `{ ok: false, errors: {}, fatal: 'code_needed', canStartNew }` (`canStartNew` = the mailbox has
    dossiers and all are finished). Nothing is written to `candidates`.
  - On `profile` **with session** and a changed `P4`: domain check + `checkChangeRate`, then the same code to the **new** address with
    payload `{ answers, change: true, candidateId }`, `fatal: 'code_needed'`; the email is not changed until the code.
  - `completeProfileWithCode(email: string, code: string, ip: string, startNew: boolean): Promise<{ ok: true; candidateId: number; next: string } | { wrong: true } | { retryAfterSec: number } | { choose: true }>` — applies the payload: change → update that candidate's profile + `email_verified_at = now`; no dossier → create with the answers; an unfinished dossier → update it with the answers and open it; only finished dossiers → `startNew` creates a new one, else `{ choose: true }` (the Wizard shows « Ouvrir mon espace » / « Commencer un nouveau parcours »). Creation keeps today's side effects (coach pick, « started » email — whose link becomes `/acces`).
  - `POST /api/diag/verify` `{ email, code, startNew }` → result + candidate cookie on success.
  - Wizard keeps `{ email, awaitingCode: true }` and the profile answers in `sessionStorage` (key `ss_pending_profile`) so a refresh
    shows the code step again; cleared on success.

- [ ] **Step 1: Write the failing tests:**
  - new email: `submitScreen(undefined, 'profile', valid)` → `code_needed`, `select count(*) from candidates` unchanged;
    `completeProfileWithCode` with the code → dossier created with name, event, email; `email_verified_at` set.
  - same, but the code is typed after a second `submitScreen` (refresh then resubmit) → the latest payload wins, one dossier.
  - email with an unfinished dossier → after the code, no second dossier; the unfinished one has the new answers.
  - email with only finished dossiers → `{ choose: true }` without `startNew`; with `startNew` → a new dossier.
  - `yopmail.com` → `errors.P4 === 'disposable_email'`, no code issued (`select count(*) from login_codes` unchanged).
  - signed-in candidate changes `P4` → `code_needed`, email unchanged until `completeProfileWithCode` with the code sent to the new address.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** unit, DB, smoke — Expected: PASS. Then in the browser (dev server, Playwright like
  `scratchpad/scripts/quote85.mjs`): fill « Ton profil », reload on the code step, type the dev code, reach `diag1`.
- [ ] **Step 5: Commit** `git commit -m "Form: the email is verified by a code at the end of « Ton profil » before the dossier exists"`

### Task 8: No secret in links: emails, WhatsApp, texts

**Files:**
- Modify: `src/lib/diagnostic.ts` (two emails), `src/lib/reminders.ts` (three), `src/lib/messages.ts`, `src/lib/proposals-mailer.ts`,
  `src/lib/calendar-reminders.ts`, `src/lib/whatsapp.ts` (`finishFormWhatsApp`: `resumeUrl` → `accessUrl`, text « connecte-toi avec
  ton email sur … »), `src/app/admin/(panel)/candidates/[id]/page.tsx` (the « Envoyer son lien d’accès sur WhatsApp » button becomes
  « Lui rappeler comment se connecter (WhatsApp) » with « Bonjour {prénom}, pour retrouver ton espace SheSpeaks, connecte-toi avec ton
  email sur {appUrl}/acces : tu recevras un code. » / EN), copy in `src/lib/i18n.ts`, `src/lib/mail.ts`, `src/lib/questions.ts` that
  mentions « ton lien personnel », and the privacy copy in `i18n.ts` (how she gets back to her space)
- Test: `tests/no-secret-links.test.ts` (new), existing mail/nudge tests updated

- [ ] **Step 1: Write the failing test:** read every `src/**/*.ts(x)` file; assert none contains `/reprendre/${` nor `.token}` nor
  `TOKEN_COOKIE`; build each candidate email template with a fixture and assert its text contains `/acces` and no `/reprendre/`;
  `finishFormWhatsApp` text contains `/acces` and « email ».
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.** Keep `tests/ai-topics.test.ts` green (no AI mention in public copy).
- [ ] **Step 4: Run** `npm test`, `npm run test:db` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "No secret in any link: emails and WhatsApp point to the sign-in page"`

### Task 9: Coaches sign in with email and code

**Files:**
- Modify: `src/lib/auth.ts` (`requestLogin` issues a `coach` code and sends `loginCodeEmail(…, 'coach')`, first-start `ADMIN_EMAIL`
  bootstrap kept; `getSessionCoach` reads the coach session; `setSession`/`clearSession`/signed cookie removed; `inviteCoach` sends
  `coachInvite` without a link), `src/lib/mail.ts` (`coachInvite(name, invitedBy, loginUrl)`: « Connecte-toi sur {appUrl}/admin/login
  avec cette adresse email : tu recevras un code. », neutral wording), `src/app/admin/actions.ts` (`loginAction` returns
  `{ sent, devCode?, email }`, new `verifyCodeAction(_, f)` → session + redirect `/admin`, `logoutAction` revokes,
  `toggleCoachAction` calls `revokeCoachSessions` on deactivation), `src/app/admin/login/LoginForm.tsx` (two steps: email, then code),
  delete `src/app/admin/verify/`
- Test: `tests/db/coach-login.test.mjs` (new), smoke coach section rewritten

**Interfaces:**
- Produces: `signInCoach(email: string, code: string, ip: string): Promise<{ ok: true; coachId: number } | { wrong: true } | { retryAfterSec: number }>` in `auth.ts`; sets `coaches.email_verified_at` when null; refuses inactive coaches with the same `{ wrong: true }`.

- [ ] **Step 1: Write the failing tests:** right code → ok and a session row with `subject='coach'`; `requestLogin` for an unknown
  email → same response as for a coach, and **no** `login_codes` row created; `signInCoach` for it → wrong; inactive coach →
  wrong; `revokeCoachSessions` after `toggleCoachAction` deactivation → `readSession` null; smoke: `/admin/verify` → 404, login page
  two steps, 21st code try from one IP → limited.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** unit, DB, smoke — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Coaches sign in with their email and a code; deactivation signs them out at once"`

### Task 10: Verified email on the fiche, and the admin fixes an address

**Files:**
- Modify: `src/app/admin/(panel)/candidates/[id]/page.tsx` (under the email: « Email vérifié le {date} » or « Email non vérifié »;
  in « Suivi », a small form « Corriger son email »), `src/app/admin/actions.ts` (`changeCandidateEmailAction`)
- Test: `tests/db/candidate-email-change.test.mjs` (new)

**Interfaces:**
- Produces: `changeCandidateEmail(candidateId: number, email: string): Promise<{ ok: true } | { ok: false; msg: string }>` in
  `src/lib/data.ts` — refuses a malformed address and a refused domain (same message as Global Constraints, in French), sets
  `email`, `email_verified_at = null`, revokes her sessions.

- [ ] **Step 1: Write the failing tests:** change → email updated, `email_verified_at` null, her sessions revoked; `x@yopmail.com` → refused.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Fiche: verified email shown; an admin can fix an address, which must be verified again"`

### Task 11: Drop the plaintext keys; purge

**Files:**
- Create: `supabase/migrations/0023_drop_plaintext_tokens.sql` (`alter table candidates drop column token`, `drop table login_tokens`,
  `drop table resume_codes`)
- Modify: `src/lib/data.ts` (`createCandidate` without token, `newToken`/`getCandidateByToken` removed), delete
  `src/lib/resume-code.ts` and `src/app/reprendre/[token]/route.ts` stays as the redirect from Task 6 (it no longer reads the DB),
  `src/app/api/cron/reminders/route.ts` and the in-process scheduler call `purgeSessions()` and delete `login_codes` older than 1 day,
  every test that inserts `candidates (token, …)` (list from `grep -rln "token" tests/db`)
- Test: `tests/db/migrate.test.mjs` (column and tables gone), `tests/no-secret-links.test.ts` (no `getCandidateByToken`, no `token=` column use)

- [ ] **Step 1: Write the failing tests** (migrate: `candidates.token` absent, `login_tokens`/`resume_codes` absent; purge: an old
  `login_codes` row removed by the cron function).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**, then fix every test fixture that still inserts a `token`.
- [ ] **Step 4: Run** `npm test`, `npm run test:db`, smoke, `npx tsc --noEmit -p .` — Expected: all PASS (DB: only the known local
  failure).
- [ ] **Step 5: Commit** `git commit -m "Drop the plaintext access keys and the old code tables; purge sessions and codes"`

### Task 12: Release checks (no code)

- [ ] Before deploying: backup on the VPS (`~/backups-manuels/avant-<version>-<date>.sql`), it is the last one with plaintext tokens:
  `chmod 600`, and tell the owner it should be deleted once the release is confirmed.
- [ ] Ask the owner whether the 15 first-edition candidates get a short email saying how to sign in now (spec: to confirm at release).
- [ ] After deploying, live IP check: 11 `POST /api/acces` with `{ email: 'nobody-<random>@example.org' }`, each with a different
  forged `X-Real-Ip` and a different first `X-Forwarded-For` entry; the 11th must answer 429 (the real IP is used). Then `GET /reprendre/x`
  → `/acces`; `GET /admin/verify` → 404; sign in as a coach with a code.
- [ ] `select count(*) from candidates where email_verified_at is not null` → 12.
