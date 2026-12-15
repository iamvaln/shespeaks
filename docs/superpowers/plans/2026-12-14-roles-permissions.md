# Rôles et permissions — plan de construction

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remplacer le contrôle unique « est connecté » (`requireCoach()`) par deux rôles cumulables (admin, coach), une permission
par action vérifiée côté serveur, un périmètre « ses candidates » pour le coach, et l'attribution des candidates par l'admin.

**Architecture:** Un catalogue pur (`src/lib/permissions.ts`) fixe rôles, permissions et portée. Une table `team_roles` dit qui a
quel rôle ; `src/lib/team.ts` la gère (règles « dernier admin », retrait des candidates). Un point de contrôle unique
(`src/lib/authz.ts`) lit la session et répond par membre, permission et candidate ; toutes les actions, pages et routes de l'équipe
l'appellent en premier, et un test de source échoue si l'une ne le fait pas.

**Tech Stack:** Next.js 15 App Router, TypeScript (node --experimental-strip-types), Postgres via postgres.js (`src/lib/db.ts`),
node:test.

**Spec:** `docs/superpowers/specs/2026-12-13-roles-permissions-design.md`

## Global Constraints

- Rôles : `admin`, `coach`, cumulables. Rôles et permissions fixés dans le code ; seule l'attribution se fait dans l'admin.
- Les 20 permissions et leur portée sont **exactement** celles du tableau « Rôles et permissions » de la spec (identifiants
  `candidates.view`, `candidates.follow`, `candidates.message`, `candidates.subject`, `candidates.photos`, `talks.prepare`,
  `talks.publish`, `candidates.admit_late`, `candidates.assign`, `candidates.change_email`, `candidates.delete`, `events.manage`,
  `articles.manage`, `emails.view`, `settings.manage`, `domains.manage`, `team.view`, `team.invite`, `team.toggle`, `roles.assign`).
  Le coach a les six premières en portée `own`, rien d'autre ; l'admin a les vingt, portée `all`.
- Refus par défaut. Hors périmètre, candidate inexistante ou permission absente : page → `notFound()` (404) ; action sur une
  candidate → `Candidate introuvable` ; autre action → `Introuvable` ; route d'API → 404. Jamais « interdit ».
- Sans session : pages et actions → `/admin/login` (comme aujourd'hui) ; routes d'envoi de photos → 403 JSON (comme aujourd'hui).
- Un membre actif **sans rôle** est traité comme sans session (pas de code de connexion, pas d'accès).
- Une nouvelle candidate naît avec `coach_id` nul ; plus aucune attribution automatique.
- Textes de l'admin neutres (le rôle est ouvert aux hommes). Textes vus par les candidates : « l'équipe SheSpeaks » / « the SheSpeaks
  team » à la place de « ta coach » / « your coach », partout.
- Rien de vu par une candidate ne parle d'IA (`tests/ai-topics.test.ts` reste vert).
- Migration suivante : `supabase/migrations/0026_team_roles.sql`. Ne jamais modifier une migration existante.
- SQL : aides de `src/lib/db.ts` (`all`, `get`, `run`, `insert`, `tx`, placeholders `?`) ; booléens en littéraux dans le SQL.
- Fichier `'use server'` : n'exporte que des fonctions async.
- Aucune nouvelle dépendance.
- Node 22 : `export PATH=/opt/homebrew/opt/node@22/bin:$PATH`. Tests unitaires `npm test` ; base :
  `DATABASE_URL=postgres://shespeaks:shespeaks@localhost:55432/shespeaks npm run test:db` (conteneur docker `ss-test-pg`) ;
  `npm run typecheck`.
- Messages de commit : ce qui a changé et pourquoi. **Jamais** de ligne `Co-Authored-By: Claude …`, ni « Generated with Claude
  Code », ni aucune autre attribution à un assistant.
- Copie exacte :
  - email d'attribution : sujet `Une candidate t'a été confiée`, kind `coach_assigned`, libellé du journal `Coach · candidate confiée` ;
  - refus « dernier admin » : `Il faut au moins un admin actif.` ;
  - refus « sans rôle » : `Une personne active a au moins un rôle : désactive-la plutôt.` ;
  - refus « coach non attribuable » : `Choisis une personne active qui a le rôle coach.` ;
  - section du tableau de bord : `Talks à publier` ; filtres de la liste : `À attribuer`, `Mes candidates`.

## Review Focus

1. **Champs cachés forgés par un coach** : `coach_id` dans le Suivi, `published` / `on_home` dans « Sur le site », `talk_id` d'un
   talk d'une autre candidate, `photo_id` d'une photo d'une autre candidate. Attendu : rien ne change hors de son périmètre.
   Tests : Task 6.
2. **Deux admins qui se retirent mutuellement le rôle admin en même temps** : il reste un admin actif. Test : Task 2.
3. **Fuite par un compte ou un email** : compteur « à traiter », notifications du tableau de bord, récapitulatif des relances et son
   nombre de propositions relancées. Attendu : un coach ne compte que ses candidates. Tests : Tasks 4 et 5.
4. **Rôle retiré ou personne désactivée pendant qu'une session est ouverte** : la requête suivante est refusée, ses candidates
   reviennent « à attribuer ». Tests : Tasks 2 et 3.
5. **Candidate attribuée à une personne qui a perdu le rôle coach** (donnée héritée ou course) : les emails vont aux admins, pas à
   elle. Test : Task 4.

---

### Task 1: Catalogue des rôles et permissions

**Files:**
- Create: `src/lib/permissions.ts`
- Test: `tests/permissions.test.ts`

**Interfaces:**
- Produces (module pur, sans import de base ni de Next) :
  - `ROLES = ['admin', 'coach'] as const`, `type Role`, `isRole(v: unknown): v is Role`
  - `PERMISSIONS` (les 20 identifiants, `as const`), `type Permission`
  - `type Reach = 'own' | 'all'`
  - `ROLE_GRANTS: Record<Role, Partial<Record<Permission, Reach>>>`
  - `reachOf(roles: readonly Role[], p: Permission): Reach | null` — la portée la plus large accordée par l'un des rôles

- [ ] **Step 1: Write the failing tests** in `tests/permissions.test.ts` :
  - `coach grants exactly the six candidate permissions, own` : `Object.entries(ROLE_GRANTS.coach)` trié égale
    `[['candidates.follow','own'],['candidates.message','own'],['candidates.photos','own'],['candidates.subject','own'],['candidates.view','own'],['talks.prepare','own']]`.
  - `admin grants every permission, all` : `PERMISSIONS.every((p) => ROLE_GRANTS.admin[p] === 'all')` et `PERMISSIONS.length === 20`.
  - `reachOf takes the widest` : `reachOf(['coach','admin'],'candidates.view') === 'all'` ; `reachOf(['coach'],'candidates.view') === 'own'` ;
    `reachOf(['coach'],'talks.publish') === null` ; `reachOf([],'candidates.view') === null`.
  - `isRole` : vrai pour `'admin'`, `'coach'` ; faux pour `'volontaire'`, `''`, `undefined`, `'__proto__'`.
- [ ] **Step 2:** `npm test` → FAIL (module absent).
- [ ] **Step 3:** Implémenter `src/lib/permissions.ts`.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `Roles and permissions catalog: admin and coach, fixed in code`.

### Task 2: Qui a quel rôle — table, règles, connexion

**Files:**
- Create: `supabase/migrations/0026_team_roles.sql`, `src/lib/team.ts`, `tests/db/team.test.mjs`
- Modify: `src/lib/auth.ts` (`requestLogin`, `signInCoach`, premier démarrage), `scripts/db.mjs:110` (seed de l'admin)

**Interfaces:**
- Consumes: `Role`, `isRole` (Task 1) ; `revokeCoachSessions` (`src/lib/sessions.ts`).
- Produces (`src/lib/team.ts`) :
  - `rolesOf(coachId: number): Promise<Role[]>`
  - `grantInitialRoles(coachId: number): Promise<void>` — admin + coach, `granted_by` nul
  - `setRoles(actorId: number, coachId: number, roles: Role[]): Promise<{ ok: true } | { ok: false; msg: string }>`
  - `setActive(actorId: number, coachId: number, active: boolean): Promise<{ ok: true } | { ok: false; msg: string }>`
  - `assignableCoaches(): Promise<Coach[]>` — actifs avec le rôle coach, par nom
  - `teamList(): Promise<(Coach & { roles: Role[]; candidate_count: number })[]>`

- [ ] **Step 1: Write the migration** `0026_team_roles.sql` :

```sql
create table if not exists team_roles (
  coach_id integer not null references coaches(id) on delete cascade,
  role text not null check (role in ('admin', 'coach')),
  granted_at timestamp not null default (now() at time zone 'utc'),
  granted_by integer references coaches(id) on delete set null,
  primary key (coach_id, role)
);
insert into team_roles (coach_id, role) select id, 'coach' from coaches on conflict do nothing;
insert into team_roles (coach_id, role) select id, 'admin' from coaches where active = 1 on conflict do nothing;
alter table team_roles enable row level security;
```

- [ ] **Step 2: Write the failing tests** in `tests/db/team.test.mjs` (même gabarit que `tests/db/coach-login.test.mjs` : base
  jetable migrée, `import './next-stub.mjs'`) :
  - `migration backfill` : dans une base migrée jusqu'à 0025 avec un coach actif et un inactif, puis 0026 → l'actif a
    `admin`+`coach`, l'inactif `coach` seul. (Migrer en deux temps comme le fait déjà `tests/db/migrate.test.mjs`, ou insérer les
    coachs puis rejouer les deux `insert … select` ; au choix.)
  - `setRoles refuses to remove the last active admin` → `{ ok: false, msg: 'Il faut au moins un admin actif.' }`, rôles inchangés.
  - `setRoles refuses an active member with no role` → `msg: 'Une personne active a au moins un rôle : désactive-la plutôt.'`.
  - `two admins removing each other's admin role at once leave one admin` : A et B admins ; `Promise.all([setRoles(A,B,['coach']), setRoles(B,A,['coach'])])`
    → exactement un succès, et `select count(*) from team_roles r join coaches c on c.id=r.coach_id where role='admin' and c.active=1` = 1.
  - `losing the coach role unassigns her candidates` : candidates de B → `coach_id` nul après `setRoles(A,B,['admin'])`.
  - `setActive(false)` : refuse soi-même (`Tu ne peux pas désactiver ton propre accès`), refuse le dernier admin actif (même message
    que ci-dessus), sinon désactive, remet ses candidates à `coach_id` nul et ferme ses sessions (`readSession` → null).
  - `requestLogin sends no code to an active member without a role` (même réponse `{}` qu'une adresse inconnue, aucune ligne
    `login_codes`) ; `signInCoach` refuse (`{ wrong: true }`) un code émis avant que ses rôles soient retirés.
  - `first start grants admin and coach` : base vide, `ADMIN_EMAIL` posé → après `requestLogin`, `rolesOf` = `['admin','coach']`.
  - `granted_by` : `setRoles(A,B,[…])` enregistre `granted_by = A` sur le rôle ajouté.
- [ ] **Step 3:** `npm run test:db` → les nouveaux tests FAIL.
- [ ] **Step 4: Implement** `src/lib/team.ts` et brancher `auth.ts` / `scripts/db.mjs`.
  - `setRoles` et `setActive` s'exécutent dans `tx`, sous `SELECT pg_advisory_xact_lock(hashtext('team_roles'))` pris en premier ;
    la règle « dernier admin actif » est évaluée après le changement, dans la transaction, et annule tout si elle échoue. Les rôles
    inconnus sont ignorés (`isRole`).
  - Perte du rôle coach ou désactivation : `UPDATE candidates SET coach_id = NULL WHERE coach_id = ?` dans la même transaction ;
    désactivation : `revokeCoachSessions` après la transaction.
  - Réactivation : sans restriction.
  - `requestLogin` et `signInCoach` exigent `active = 1` **et** une ligne `team_roles`.
  - Premier démarrage (`auth.ts`) et `scripts/db.mjs` seed : la personne créée reçoit admin + coach (dans `db.mjs`, un `insert into
    team_roles … on conflict do nothing` en SQL direct).
- [ ] **Step 5:** `npm run test:db` → PASS (hors échecs connus : « written to today … 22:59 UTC », tests de délai instables seuls).
- [ ] **Step 6:** Commit `Team roles table: last-admin rule, unassign on role loss, sign-in needs a role`.

### Task 3: Le point de contrôle et le banc de test des actions

**Files:**
- Create: `src/lib/authz.ts`, `tests/db/authz.test.mjs`
- Modify: `tests/db/next-stub.mjs`

**Interfaces:**
- Consumes: `reachOf`, `Permission`, `Role` (Task 1) ; `rolesOf` (Task 2) ; `readSession` ; `COACH_COOKIE`.
- Produces (`src/lib/authz.ts`) :
  - `type Member = Coach & { roles: Role[] }`
  - `type Scope = { kind: 'all' } | { kind: 'own'; coachId: number }`
  - `currentMember(): Promise<Member | null>` — `react` `cache()` ; session coach valide, membre actif, **au moins un rôle**, sinon null
  - `can(m: Member, p: Permission): boolean`
  - `canCandidate(m: Member, p: Permission, candidateId: number): Promise<boolean>` — faux si id invalide, candidate absente, ou
    portée `own` et `coach_id` ≠ `m.id`
  - `scopeOf(m: Member, p: Permission): Scope | null`
  - `scopeWhere(scope: Scope, alias?: string): string` — `'TRUE'` ou `` `${alias}.coach_id = ${coachId}` `` (alias par défaut `c`,
    `coachId` vérifié entier positif sinon exception)
  - Actions : `gate(p): Promise<Member | null>` et `gateCandidate(p, candidateId): Promise<Member | null>` — pas de membre →
    `redirect('/admin/login')` ; refus → `null`
  - Pages : `pageGate(p): Promise<Member>` et `pageGateCandidate(p, candidateId): Promise<Member>` — pas de membre →
    `redirect('/admin/login')` ; refus → `notFound()`
- Produces (banc de test, `tests/db/next-stub.mjs`) :
  - `next/headers` : `cookies().get(name)` lit `globalThis.__ssCookies?.[name]` (`{ value }` ou `undefined`)
  - `next/navigation` : `notFound()` lève `Error('NEXT_NOT_FOUND')` (en plus de `redirect`)
  - `next/cache` : `revalidatePath`, `revalidateTag` sans effet
  - `next/server` : `after` (inchangé) et `NextResponse` (sous-classe de `Response` avec `json(body, init)` et `redirect(url, init)`)
  - les imports `@/x` se résolvent en `src/x.ts` (ou `src/x.tsx` s'il existe)

- [ ] **Step 1: Extend the stub** comme ci-dessus ; `npm run test:db` → toujours vert (rien ne change pour les tests existants).
- [ ] **Step 2: Write the failing tests** in `tests/db/authz.test.mjs` (une session ouverte par `sessions.createSession({ subject:
  'coach', coachId })`, posée dans `globalThis.__ssCookies[COACH_COOKIE]`) :
  - sans cookie : `currentMember()` → null ; `gate('candidates.view')` lève `redirect /admin/login`.
  - coach seul C, candidates `own` (à C) et `other` (à un autre) et `none` (sans coach) :
    `canCandidate(C,'candidates.follow',own)` vrai ; `…other` faux ; `…none` faux ; `…999999` faux ; `…-1` faux ;
    `can(C,'emails.view')` faux ; `gate('emails.view')` → null ; `gateCandidate('candidates.view', other)` → null ;
    `pageGate('emails.view')` lève `NEXT_NOT_FOUND` ; `pageGateCandidate('candidates.view', own)` → C.
  - admin + coach A : `canCandidate(A,'candidates.delete',other)` vrai ; `scopeOf(A,'candidates.view')` → `{ kind: 'all' }`.
  - `scopeOf(C,'candidates.view')` → `{ kind: 'own', coachId: C.id }` ; `scopeWhere` de celui-ci → `c.coach_id = <id>` ;
    `scopeWhere({ kind: 'own', coachId: 1.5 })` lève.
  - rôles retirés pendant la session (supprimer ses lignes `team_roles`) → `currentMember()` null au prochain appel.
- [ ] **Step 3:** `npm run test:db` → FAIL.
- [ ] **Step 4: Implement** `src/lib/authz.ts`.
- [ ] **Step 5:** `npm run test:db` → PASS.
- [ ] **Step 6:** Commit `One permission check for every entry point; test bench for server actions`.

### Task 4: Attribution et emails de l'équipe

**Files:**
- Create: `src/lib/assign.ts`, `tests/db/assign.test.mjs`
- Modify: `src/lib/data.ts:126-137` (supprimer `pickCoachId`, `createCandidate` insère `coach_id` nul),
  `src/lib/diagnostic.ts:269` (`coachRecipients`), `src/lib/reminders.ts` (compte par destinataire), `src/lib/mail.ts` (email
  d'attribution, `coachStalledDigest`), `src/app/admin/(panel)/emails/page.tsx` (libellé du kind)

**Interfaces:**
- Consumes: `assignableCoaches` (Task 2).
- Produces:
  - `assignCandidate(actor: { id: number; name: string }, candidateId: number, coachId: number | null): Promise<{ ok: true } | { ok: false; msg: string }>`
    — `coachId` non nul doit être dans `assignableCoaches()` sinon `Choisis une personne active qui a le rôle coach.` ; écrit
    `coach_id` ; envoie `candidateAssignedEmail` à la personne choisie sauf si `coachId === actor.id` ou nul.
  - `candidateAssignedEmail(coachName: string, candidateName: string, url: string): Built` (`mail.ts`), sujet
    `Une candidate t'a été confiée`, envoyé avec `kind: 'coach_assigned'`, `candidateId`.
  - `coachRecipients(c)` : coach attribué **actif avec le rôle coach** → lui ; sinon tous les admins actifs ; plus
    `notification_email` dans les deux cas (dédoublonné comme aujourd'hui).
  - `remindPendingProposals(now?: Date): Promise<number[]>` — renvoie les ids des candidates relancées (au lieu d'un nombre) ;
    `report.proposalReminders` garde le total ; chaque récapitulatif reçoit le nombre de ces ids dont il est destinataire.

- [ ] **Step 1: Write the failing tests** in `tests/db/assign.test.mjs` (envoi `logged`, lu dans `email_log`) :
  - `a new candidate has no coach` : `createCandidate('fr')` → `coach_id` nul, même avec des coachs actifs.
  - `unassigned: the team emails go to every active admin` : deux admins actifs, un admin inactif, un coach seul →
    `coachRecipients` = les deux admins actifs (+ `notification_email` si posé).
  - `assigned: only her coach` → le coach seul (+ `notification_email`).
  - `assigned to someone who lost the coach role: the admins` (Review Focus 5).
  - `assignCandidate` vers un coach → `coach_id` écrit, une ligne `email_log` kind `coach_assigned` vers lui, sujet exact ;
    vers soi-même → aucune ligne ; vers un admin sans rôle coach ou un inactif → refus avec le message exact, rien d'écrit.
  - `digest counts only the recipient's proposal reminders` : deux coachs, une proposition relancée chez chacune ; chaque
    récapitulatif annonce 1, pas 2 (Review Focus 3).
- [ ] **Step 2:** `npm run test:db` → FAIL.
- [ ] **Step 3: Implement.** Ajuster `tests/db/reminders.test.mjs` et `tests/db/proposals.test.mjs` si un test attend l'ancien
  type de retour ou l'attribution automatique.
- [ ] **Step 4:** `npm run test:db` et `npm test` → PASS.
- [ ] **Step 5:** Commit `New candidates wait for the admin; team emails follow the assignment`.

### Task 5: Listes et comptes au périmètre, « Talks à publier »

**Files:**
- Modify: `src/lib/admin-data.ts`
- Test: `tests/db/admin-scope.test.mjs`

**Interfaces:**
- Consumes: `Scope`, `scopeWhere` (Task 3).
- Produces:
  - `candidateRows(scope: Scope): Promise<Row[]>`, `countToProcess(scope: Scope): Promise<number>`,
    `answersToHandle(scope: Scope): Promise<ToHandle[]>`, `recentNotices(scope: Scope, limit?: number): Promise<Notice[]>`
    (le filtre porte sur la candidate ; les propositions lues par `candidateRows` aussi)
  - `countUnassigned(): Promise<number>` — candidates nommées sans coach
  - `talksToPublish(): Promise<{ candidate_id: number; name: string; coach_name: string | null; updated_at: string }[]>` —
    `talks.published = 0`, du plus ancien au plus récent

- [ ] **Step 1: Write the failing tests** : coach C (2 candidates, dont une avec message non traité et une réponse non traitée),
  autre coach D (même chose), une sans coach. Pour `{ kind: 'own', coachId: C }` : `candidateRows` ne contient que les 2 de C ;
  `countToProcess` compte celles de C seulement ; `answersToHandle` et `recentNotices` aussi. Pour `{ kind: 'all' }` : tout.
  `countUnassigned()` = 1. `talksToPublish()` : un talk enregistré non publié y est, un publié n'y est pas.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS (`npm run test:db`, `npm run typecheck` signale les appelants à
  adapter : ils passent `{ kind: 'all' }` provisoirement jusqu'à la Task 8).
- [ ] **Step 5:** Commit `Lists and counts take a scope; talks waiting for publication`.

### Task 6: Actions sur une candidate

**Files:**
- Modify: `src/app/admin/actions.ts` (actions des lignes 88-310 et 436-530), `src/lib/photos.ts` (`selectPhoto`)
- Test: `tests/db/actions-candidates.test.mjs`

**Interfaces:**
- Consumes: `gate`, `gateCandidate`, `can` (Task 3) ; `assignCandidate` (Task 4).
- Permission de chaque action :

| Action | Permission |
|---|---|
| `followUpAction` (statut, date) / changement de coach | `candidates.follow` / `candidates.assign` en plus |
| `addNoteAction` | `candidates.follow` |
| `changeCandidateEmailAction` | `candidates.change_email` |
| `saveSubjectAction`, `suggestTracksAction`, `improveSubjectAction`, `trackAction`, `sendChoiceAction`, `sendSubjectAction`, `reopenExchangesAction` | `candidates.subject` |
| `selectPhotoAction`, `requestPhotoAction`, `validatePhotoAction` | `candidates.photos` |
| `remindNowAction`, `markHandledAction`, `messageAction` | `candidates.message` |
| `admitLateAction` | `candidates.admit_late` |
| `deleteCandidateAction` | `candidates.delete` |
| `saveTalkAction`, `talkPhotoAction` | `talks.prepare` ; `published`/`on_home` pris du formulaire seulement avec `talks.publish` |

- [ ] **Step 1: Write the failing tests** (banc de la Task 3 ; un coach seul C, un coach seul D, un admin+coach A ; candidates
  `mine` à C, `theirs` à D ; chaque action appelée avec un `FormData` minimal valide) :
  - `every candidate action refuses another coach's candidate` : pour chaque action du tableau, appelée par C sur `theirs` →
    lève `redirect /admin/candidates?err=Candidate%20introuvable`, et un instantané des tables `candidates`, `notes`, `messages`,
    `proposals`, `tracks`, `subjects`, `talks`, `talk_photos`, `email_log` est identique avant/après.
  - `admin-only candidate actions refuse a coach on her own candidate` : `changeCandidateEmailAction`, `admitLateAction`,
    `deleteCandidateAction` par C sur `mine` → même refus, rien d'écrit.
  - `a coach's forged coach_id changes nothing` : `followUpAction` par C sur `mine` avec `coach_id=<D>`, `was_coach=<C>` et un
    changement de statut valide → statut écrit, `coach_id` reste C (Review Focus 1).
  - `a coach's forged publish flags change nothing` : talk de `mine` non publié ; `saveTalkAction` par C avec `published=1`,
    `on_home=1` → textes écrits, `published = 0`, `on_home = 0` ; sur un talk déjà publié, `published` absent → reste publié.
  - `talkPhotoAction with another candidate's talk_id` → `Talk introuvable`, rien de supprimé.
  - `selectPhotoAction with another candidate's photo_id` → `Photo introuvable`, `selected_photo_id` inchangé (la vérification
    va dans `selectPhoto` : la photo doit appartenir à la candidate).
  - `admin + coach works on any candidate` : A réussit `addNoteAction` sur `theirs` et `followUpAction` qui attribue `theirs` à C
    (une ligne `coach_assigned` vers C).
  - `remindNowAction without emails.view` : pour C, les messages `logged`/`failed` ne mentionnent pas « page Emails ».
- [ ] **Step 2:** FAIL. **Step 3:** Implement : chaque action commence par `const m = await gateCandidate(p, id)` (id validé) ou
  `gate` ; `null` → `back('/admin/candidates', 'Candidate introuvable', true)`. `saveTalkAction` relit `published`/`on_home` du talk
  en base quand `!can(m, 'talks.publish')`.
- [ ] **Step 4:** `npm run test:db`, `npm test`, `npm run typecheck` → PASS.
- [ ] **Step 5:** Commit `Candidate actions check their permission and the coach's scope`.

### Task 7: Actions réservées aux admins, équipe et rôles

**Files:**
- Modify: `src/app/admin/actions.ts` (événements, équipe, paramètres, domaines, dossiers bloqués, articles)
- Test: `tests/db/actions-admin.test.mjs` ; ajuster `tests/db/coach-login.test.mjs:101` (lecture de la source de `toggleCoachAction`)

**Interfaces:**
- Consumes: `gate` (Task 3) ; `setRoles`, `setActive`, `grantInitialRoles` (Task 2).
- Produces: `setRolesAction(f: FormData)` — champs `id`, `role_admin`, `role_coach` (`'1'` si coché), permission `roles.assign`.
- Permissions : `saveEventAction` → `events.manage` ; `inviteCoachAction` → `team.invite` (nouveaux champs `role_admin`,
  `role_coach`, coach coché par défaut ; aucun rôle coché → `Coche au moins un rôle.`, personne n'est créé) ;
  `toggleCoachAction` → `team.toggle`, passe par `setActive` ; `saveSettingsAction`, `recoverStuckAction` → `settings.manage` ;
  `saveDomainRuleAction`, `deleteDomainRuleAction` → `domains.manage` ; les sept actions d'articles → `articles.manage`.
  Refus : `back('/admin', 'Introuvable', true)`.

- [ ] **Step 1: Write the failing tests** : chacune de ces actions appelée par un coach seul → lève `redirect /admin?err=Introuvable`
  et rien d'écrit (`devfest_events`, `coaches`, `team_roles`, `settings`, `email_domain_rules`, `articles`) ; un admin invite avec
  `role_admin=1` seul → la personne a `['admin']` ; `setRolesAction` qui retirerait le dernier admin → message exact ;
  `toggleCoachAction` sur soi → message actuel ; sur un coach → désactivé, ses candidates à `coach_id` nul.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `npm run test:db`, `npm run typecheck` → PASS.
- [ ] **Step 5:** Commit `Admin actions: events, team, roles, settings, domains, articles`.

### Task 8: Pages de l'admin

**Files:**
- Modify: `src/app/admin/(panel)/layout.tsx`, `src/components/AdminShell.tsx`, `page.tsx` (tableau de bord),
  `candidates/page.tsx`, `candidates/[id]/page.tsx`, `coaches/page.tsx`, `emails/page.tsx`, `events/page.tsx`,
  `articles/page.tsx`, `articles/[id]/page.tsx`, `settings/page.tsx`

**Interfaces:**
- Consumes: `currentMember`, `can`, `scopeOf`, `pageGate`, `pageGateCandidate` (Task 3) ; fonctions de la Task 5 ;
  `assignableCoaches`, `teamList` (Task 2) ; `setRolesAction` (Task 7).
- `AdminShell` reçoit `nav: { candidates: boolean; events: boolean; articles: boolean; emails: boolean; team: boolean; settings: boolean }`
  et n'affiche que les entrées vraies.

- [ ] **Step 1:** Layout : `currentMember()` → `redirect('/admin/login')` si null ; compteur `countToProcess(scopeOf(m,'candidates.view'))`.
- [ ] **Step 2:** Chaque page appelle d'abord `pageGate` : tableau de bord et liste → `candidates.view` ; fiche →
  `pageGateCandidate('candidates.view', id)` ; Équipe → `team.view` ; Emails → `emails.view` ; Événements → `events.manage` ;
  Articles → `articles.manage` ; Paramètres → `settings.manage` (section domaines affichée avec `domains.manage`).
- [ ] **Step 3:** Tableau de bord : listes et notifications au périmètre ; lien « Gérer les événements » seulement avec
  `events.manage` ; avec `candidates.assign`, le nombre `À attribuer` (lien vers `/admin/candidates?coach=none`) ; avec
  `talks.publish` et une liste non vide, la section `Talks à publier` (nom, coach, date du dernier enregistrement, lien
  `/admin/candidates/<id>?tab=site`).
- [ ] **Step 4:** Liste : lignes au périmètre ; le filtre coach (dont `coach=none`, libellé `À attribuer`, et `coach=<moi>`, libellé
  `Mes candidates`) n'apparaît qu'avec `candidates.assign`.
- [ ] **Step 5:** Fiche : choix du coach dans le Suivi seulement avec `candidates.assign`, options `assignableCoaches()` ; boutons
  « Corriger son email », « Admettre malgré la clôture », « Supprimer », cases « publié » / « sur l'accueil » cachés sans leur
  permission.
- [ ] **Step 6:** Équipe : `teamList()` avec rôles et nombre de candidates ; cases de rôle + `setRolesAction` avec `roles.assign` ;
  invitation avec cases de rôle ; textes neutres (« Inviter une personne », pas de « une coach » genré). Emails : libellé
  `coach_assigned`.
- [ ] **Step 7:** `npm run typecheck`, `npm run build` → OK.
- [ ] **Step 8:** Commit `Admin pages: per-permission access, scoped lists, assignment queue, talks to publish`.

### Task 9: Routes d'API et aperçus

**Files:**
- Modify: `src/app/api/admin/talks/[id]/photos/route.ts`, `src/app/api/admin/articles/[id]/photos/route.ts`,
  `src/app/api/photos/[id]/route.ts`, `src/app/api/talk-photos/[id]/route.ts`, `src/app/api/article-photos/[id]/route.ts`,
  `src/app/(public)/articles/[slug]/page.tsx`, `src/lib/talk-photos.ts`
- Test: `tests/db/routes-authz.test.mjs`

**Interfaces:**
- Consumes: `currentMember`, `can`, `canCandidate` (Task 3) ; stub `NextResponse` (Task 3).
- Produces: `talkCandidateId(talkId: number): Promise<number | null>` (`talk-photos.ts`).
- Règles : envoi d'une photo de talk → sans membre 403 JSON (message actuel) ; sinon `talks.prepare` sur la candidate du talk, sinon
  404 `Talk introuvable : enregistre d'abord le bloc.` ; envoi d'une photo d'article → `articles.manage` sinon 404 ; photo de
  candidature → propriétaire (cookie candidate) **ou** `candidates.view` sur sa candidate, sinon 404 ; photo de talk → publique si
  le talk l'est, sinon `candidates.view` sur sa candidate, sinon 404 ; photo d'article et aperçu d'article non publié →
  `articles.manage`.

- [ ] **Step 1: Write the failing tests** (appel direct des gestionnaires `GET`/`POST` avec `new Request(...)` et
  `{ params: Promise.resolve({ id }) }`) : coach C → 404 sur la photo de candidature de `theirs`, 200 (ou redirection signée) sur
  celle de `mine` ; 404 sur la photo d'un talk non publié de `theirs` ; envoi de photo sur le talk de `theirs` → 404 ;
  sans session → 403 JSON sur l'envoi ; admin → 200 partout.
- [ ] **Step 2:** FAIL. **Step 3:** Implement (premier `await` après la lecture des `params` : `currentMember()` ou
  `getCandidateFromSession()`). **Step 4:** PASS.
- [ ] **Step 5:** Commit `Team API routes and previews check permission and scope`.

### Task 10: « L'équipe SheSpeaks » côté candidates

**Files:**
- Modify: `src/lib/i18n.ts`, `src/lib/mail.ts` (textes vus par les candidates), tests de copie existants concernés
  (`tests/mail-proposals.test.ts`, `tests/proof-copy.test.ts`, …)
- Test: `tests/team-wording.test.ts`

- [ ] **Step 1: Write the failing test** `candidate copy names the SheSpeaks team, not a coach` : aucune occurrence de
  `/\b(ta|ton) coach\b|\byour coach\b/i` dans `src/lib/i18n.ts`, `src/lib/mail.ts`, et les fichiers de `src/app/(public)` et
  `src/components` ; et `mail.ts` contient `L'équipe SheSpeaks` (ou `L’équipe SheSpeaks`, selon l'apostrophe du fichier) et
  `The SheSpeaks team`.
- [ ] **Step 2:** `npm test` → FAIL (environ 26 occurrences).
- [ ] **Step 3:** Remplacer chaque tournure par « l'équipe SheSpeaks » / « the SheSpeaks team », en accordant la phrase
  (« L'équipe SheSpeaks t'a écrit », « L'équipe SheSpeaks attend ton choix de sujet », « The SheSpeaks team is waiting for your
  photo »). Garder l'apostrophe typographique déjà utilisée dans chaque fichier.
- [ ] **Step 4:** `npm test` → PASS, `tests/ai-topics.test.ts` compris.
- [ ] **Step 5:** Commit `Candidate copy: the SheSpeaks team, not « ta coach »`.

### Task 11: Le test qui garde, fin de `requireCoach`, smoke

**Files:**
- Create: `tests/authz-guard.test.ts`
- Modify: `src/lib/auth.ts` (supprimer `requireCoach`, `getSessionCoach`), `scripts/smoke.mjs`, `README.md` (section accès)

- [ ] **Step 1: Write the failing test** `tests/authz-guard.test.ts` (analyse de source) :
  - chaque `export async function` de `src/app/admin/actions.ts`, hors `loginAction`, `verifyCodeAction`, `logoutAction`, a pour
    premier `await` `gate(` ou `gateCandidate(`, ou l'appel d'une autre action exportée (cas de `reopenExchangesRedirectAction`) ;
  - chaque `page.tsx` et `layout.tsx` de `src/app/admin/(panel)` a pour premier `await` hors `params`/`searchParams` un
    `pageGate(`, `pageGateCandidate(` ou `currentMember(` ;
  - chaque gestionnaire exporté des routes `src/app/api/admin/**`, `api/photos`, `api/talk-photos`, `api/article-photos` a pour
    premier `await` hors `params` `currentMember(` ou `getCandidateFromSession(` ;
  - aucun fichier de `src/` n'importe `requireCoach` ni `getSessionCoach` ;
  - chaque identifiant de `PERMISSIONS` apparaît en littéral au moins une fois dans `src/app` ;
  - garde-fou du test lui-même : une action factice sans contrôle, passée à la fonction d'analyse, est signalée.
- [ ] **Step 2:** `npm test` → FAIL tant que `requireCoach`/`getSessionCoach` existent ou qu'un point d'entrée y échappe.
- [ ] **Step 3:** Supprimer `requireCoach` et `getSessionCoach` de `auth.ts` ; corriger ce que le test signale.
- [ ] **Step 4:** `scripts/smoke.mjs` : après les contrôles actuels (premier membre, admin + coach), créer un coach seul et une
  candidate attribuée à quelqu'un d'autre, ouvrir sa session (même circuit que `coachCookie()`), et vérifier : 404 sur
  `/admin/emails`, `/admin/settings`, `/admin/coaches`, et sur la fiche de cette candidate ; 200 sur `/admin` et
  `/admin/candidates` sans son nom dans la page.
- [ ] **Step 5:** `npm test`, `npm run typecheck`, `npm run test:db`, `npm run build`, puis le smoke contre un serveur local
  (`BASE=http://localhost:3005 SESSION_SECRET=local-test-secret DATABASE_URL=… node scripts/smoke.mjs`) → tout vert.
- [ ] **Step 6:** README : rôles, permissions, où les attribuer.
- [ ] **Step 7:** Commit `Guard test: every team entry point checks a permission; requireCoach is gone`.
