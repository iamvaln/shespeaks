# Vérification des coordonnées par Vigie — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Faire juger par Vigie chaque nouvelle coordonnée d'une candidate (nouveau dossier, e-mail, numéro ou nom changés, adresse corrigée par un admin) et retirer les contrôles de contact maison.

**Architecture:** Un client HTTP serveur (`vigie.ts`) qui ne lève jamais, une fonction pure de décision (`vigie-decision.ts`) qui applique les règles de domaine de l'admin et les règles propres à shespeaks à la réponse de Vigie, et des points d'appel dans `saveScreen`, `changeCandidateEmail` et `deleteCandidateAction`. Le résultat accepté est gardé sur le dossier ; les coachs voient « À vérifier ».

**Tech Stack:** Next.js 15 (App Router, server actions), TypeScript lancé par `node --experimental-strip-types`, Postgres (`postgres`), `node:test`, `libphonenumber-js`.

**Spec:** `docs/superpowers/specs/2026-12-14-integration-vigie-design.md`. API de Vigie : `README.md` et `docs/integration.md` du dépôt `iamvaln/vigie`, dans leur version d'après iamvaln/vigie#8 (`account_ref` dans `POST /v1/check`, `phone: { line_type, country }` dans sa réponse).

## Global Constraints

- **Prérequis (fait) :** le chantier des rôles est dans `develop` (#90) et `feat/vigie` est rebasée dessus : `src/lib/authz.ts` (`gate`, `gateCandidate`, `canCandidate`, `pageGateCandidate`) et `supabase/migrations/0026_team_roles.sql` existent.
- Migration de ce chantier : `supabase/migrations/0027_vigie.sql`. Ne jamais modifier une migration existante.
- Chaque action de `src/app/admin/actions.ts` lit son `id` (`num(f, 'id')`) puis a pour premier `await` le contrôle de permission, par l'aide locale `onCandidate(p, id)` comme `followUpAction` (test `tests/authz-guard.test.ts`).
- Aucun test n'appelle Vigie : `fetch` passe par `setVigieFetch`.
- `VIGIE_API_KEY` et les valeurs envoyées (e-mail, numéro, IP, nom) n'apparaissent dans aucun journal, aucune réponse HTTP, aucun composant client.
- Vigie en échec (désactivé, délai, réseau, toute réponse non 2xx, corps illisible) ne bloque jamais une candidate.
- Délai d'un appel : 5000 ms.
- Raisons montrées à la candidate : seulement `email_domain_typo`, `email_invalid_syntax`, `email_domain_no_mail`, `phone_invalid` et la raison locale `phone_not_mobile` (type de ligne). Tout autre refus : message neutre.
- Types de ligne refusés (`NOT_MOBILE`) : `fixed_line`, `toll_free`, `premium_rate`, `shared_cost`, `personal_number`, `pager`, `uan`, `voicemail`. Tout autre type, ou pas de `phone` dans la réponse : accepté.
- Textes en français et en anglais dans `src/lib/i18n.ts`, tutoiement côté candidate, adresse de contact `shespeaks@techiesconnect.org`.
- Messages de commit : ce qui change et pourquoi, **aucune** ligne d'attribution (`Co-Authored-By`, « Generated with »).

## Review Focus

1. **Un même numéro saisi autrement** (`+237677123456` puis `+237 677 12 34 56`) : pas un changement, pas d'appel à Vigie. Test : Task 4, `same number typed differently is not a change`.
2. **Un nom qui ne diffère que par des espaces** : pas un changement. Test : Task 4, `name differing only by spaces is not a change`.
3. **Vigie répond 200 avec un corps inattendu** (verdict inconnu, `reasons` absent) : traité comme une panne, pas comme `allow`. Test : Task 1, `unexpected 200 body is a failure`.
4. **« Garder mon adresse » puis l'adresse modifiée** : `keepEmail` ne vaut que pour l'adresse exacte qu'il nomme. Test : Task 2, `keepEmail only covers the exact address`.
5. **Vigie en panne pendant un changement d'e-mail d'un dossier « à vérifier »** : le code part, et le dossier reste « à vérifier » après le code. Test : Task 4, `failed re-check keeps the stored verdict`.

---

### Task 1: Client Vigie et configuration

**Files:**
- Create: `src/lib/vigie.ts`, `tests/vigie.test.ts`
- Modify: `src/lib/env.ts` (`checkEnv`), `tests/env.test.ts`, `docker-compose.yml` (`x-app-env`), `.env.example`, `.env.compose.example`, `README.md` (section variables), `docs/deploy-vps.md` (tableau des variables)

**Interfaces:**
- Produces (`src/lib/vigie.ts`) :
  - `type VigieField = 'email' | 'phone' | 'ip' | 'username' | 'display_name'`
  - `type VigieReason = { code: string; field: VigieField; severity: 'block' | 'review'; detail?: string }`
  - `type VigieCheck = { ok: true; checkId: string; verdict: 'allow' | 'review' | 'block'; reasons: VigieReason[]; lineType?: string } | { ok: false; reason: 'disabled' | 'timeout' | 'network' | 'http' | 'bad_body'; status?: number }`
  - `vigieEnabled(env?: Record<string, string | undefined>): boolean` — vrai si `VIGIE_URL` et `VIGIE_API_KEY` sont non vides ; lu à chaque appel, jamais au chargement du module
  - `toE164(raw: string): string | null` — `parsePhoneNumberFromString(raw.trim())?.number ?? null` (import `libphonenumber-js`, métadonnées `min`)
  - `checkContact(i: { email?: string; phone?: string; ip?: string; name?: string; accountRef?: number }): Promise<VigieCheck>`
  - `linkAccount(checkId: string, candidateId: number): Promise<void>`
  - `forgetAccount(candidateId: number): Promise<void>`
  - `setVigieFetch(f: typeof fetch | null): void` — pour les tests ; `null` remet `globalThis.fetch`

- [ ] **Step 1: Write the failing tests** in `tests/vigie.test.ts` (fetch simulé par `setVigieFetch`, env posé par `process.env` dans chaque test, `console.warn`/`console.error` capturés) :
  - `disabled without both variables`: sans `VIGIE_URL` ou sans `VIGIE_API_KEY` → `{ ok: false, reason: 'disabled' }` et le fetch simulé n'est jamais appelé ; `linkAccount`/`forgetAccount` n'appellent rien non plus.
  - `sends the check`: `checkContact({ email: 'a@b.cm', phone: '+237 677 12 34 56', ip: '102.244.1.10', name: 'Awa', accountRef: 42 })` → un `POST ${VIGIE_URL}/v1/check`, en-tête `Authorization: Bearer <clé>`, corps JSON exactement `{ email: 'a@b.cm', phone: '+237677123456', ip: '102.244.1.10', display_name: 'Awa', account_ref: '42' }`, et un `signal` présent.
  - `omits what is missing`: `ip: 'unknown'` et `ip: '1.2.3.4:80'` ne sont pas envoyés (`net.isIP` faux) ; `accountRef` absent → pas de `account_ref` ; nom vide → pas de `display_name`.
  - `reads a 200`: `{ check_id: 'chk_1', verdict: 'review', score: 40, reasons: [{ code: 'phone_voip', field: 'phone', severity: 'review' }], unknown: [], phone: { line_type: 'voip', country: 'CM' } }` → `{ ok: true, checkId: 'chk_1', verdict: 'review', reasons: [...], lineType: 'voip' }` ; sans `phone`, ou `phone.line_type` qui n'est pas une chaîne → `lineType` absent (pas un échec).
  - `unexpected 200 body is a failure`: `verdict: 'maybe'`, `reasons` absent, corps non JSON → `{ ok: false, reason: 'bad_body' }`.
  - `failures never throw`: fetch qui rejette `TimeoutError` → `reason: 'timeout'` ; `TypeError` → `'network'` ; 401, 422, 429, 500 → `{ ok: false, reason: 'http', status }`.
  - `logs`: 401 et 422 → `console.error` ; 429, 500, délai, réseau → `console.warn` ; aucun message journalisé ne contient la clé, l'e-mail, le numéro ni l'IP envoyés.
  - `links and forgets`: `linkAccount('chk_1', 7)` → `POST /v1/accounts` avec `{ check_id: 'chk_1', account_ref: '7' }` ; `forgetAccount(7)` → `DELETE /v1/accounts/7` ; un rejet du fetch ou un 404 ne lève pas.
  - `toE164`: `'+237 677 12 34 56'` → `'+237677123456'` ; `'abc'` → `null`.
- [ ] **Step 2: Run** `node --test --experimental-strip-types tests/vigie.test.ts` — Expected: FAIL (module absent).
- [ ] **Step 3: Implement `src/lib/vigie.ts`** selon les Interfaces. Un 2xx est valide seulement si `check_id` est une chaîne, `verdict` l'un des trois et `reasons` un tableau. Journaux : `vigie: /v1/check <status>` ou `vigie: injoignable (<reason>)`, rien d'autre.
- [ ] **Step 4: Run** `node --test --experimental-strip-types tests/vigie.test.ts` — Expected: PASS.
- [ ] **Step 5: Write the failing tests** in `tests/env.test.ts` : `vigie: required for the VPS deployments, optional elsewhere` — `DEPLOY_ENV=production` ou `preprod` sans les deux variables → une erreur qui nomme `VIGIE_URL` et `VIGIE_API_KEY` ; une seule des deux, n'importe où → erreur ; `VIGIE_URL` qui n'est pas `https://` avec `production: true` → erreur ; rien de posé sans `DEPLOY_ENV` → aucune issue Vigie.
- [ ] **Step 6: Implement** dans `checkEnv` (`src/lib/env.ts`), puis **Run** `node --test --experimental-strip-types tests/env.test.ts` — Expected: PASS.
- [ ] **Step 7: Configuration et docs.** `docker-compose.yml`, `x-app-env` : `VIGIE_URL: ${VIGIE_URL:-}` et `VIGIE_API_KEY: ${VIGIE_API_KEY:-}`. `.env.example` et `.env.compose.example` : les deux, vides, avec une ligne « vides = intégration désactivée (local, CI) ». `README.md` (liste des erreurs de `check:env`) et `docs/deploy-vps.md` (tableau des variables) : les deux variables, où elles sont posées sur le VPS (`~/shespeaks/.env.production`, `~/shespeaks-preprod/.env.preprod`).
- [ ] **Step 8: Run** `npm test && npm run typecheck` — Expected: PASS.
- [ ] **Step 9: Commit** `git add src/lib/vigie.ts src/lib/env.ts tests/vigie.test.ts tests/env.test.ts docker-compose.yml .env.example .env.compose.example README.md docs/deploy-vps.md && git commit -m "Vigie client: check, link and forget, never blocking; env and compose"`

### Task 2: Décision

**Files:**
- Create: `src/lib/vigie-decision.ts`, `tests/vigie-decision.test.ts`
- Modify: `src/lib/email-domains.ts`, `tests/email-domains.test.ts`

**Interfaces:**
- Consumes: `VigieCheck`, `VigieReason` (Task 1).
- Produces (`src/lib/email-domains.ts`) :
  - `ruleKind(domain: string, rules: readonly DomainRule[]): 'allow' | 'block' | null` — `allow` correspondant gagne, puis `block`, sinon `null` ; sous-domaines par `matchesDomain`
  - `domainRuleOf(email: string): Promise<'allow' | 'block' | null>` — `ruleKind(domainOf(email), await loadDomainRules())`
- Produces (`src/lib/vigie-decision.ts`) :
  - `type Changed = { isNew: boolean; email: boolean; phone: boolean; name: boolean }`
  - `type Own = { sameMailbox: boolean; samePhoneInMailbox: boolean }`
  - `type KeptVigie = { checkId: string; verdict: 'allow' | 'review'; reasons: { code: string; field: string }[] }`
  - `type Decision = { kind: 'accept'; vigie: KeptVigie | null } | { kind: 'field'; errors: { P3?: string; P4?: string }; suggestion?: string; keepable?: boolean } | { kind: 'refuse'; reasons: { code: string; field: string }[] }`
  - `decide(i: { check: VigieCheck; changed: Changed; domainRule: 'allow' | 'block' | null; own: Own; email: string; keepEmail?: string }): Decision`
  - `REASON_LABELS: Record<string, string>` — libellé FR pour les coachs, une entrée pour chacun des 19 codes de Vigie et pour la raison locale `phone_not_mobile` : `email_invalid_syntax`, `email_domain_no_mail`, `email_disposable_domain`, `email_domain_typo`, `email_mailbox_not_found`, `email_catch_all`, `email_role_account`, `email_alias_of_existing_account`, `phone_invalid`, `phone_not_mobile`, `phone_known_disposable`, `phone_voip`, `phone_country_mismatch_ip`, `phone_already_used`, `ip_tor`, `ip_vpn`, `ip_datacenter`, `ip_velocity`, `impersonation`, `impersonation_lookalike`
  - `reasonLabel(code: string): string` — le libellé, ou le code lui-même s'il est inconnu

`decide` suit la section « Décider » de la spec, dans cet ordre :
1. `domainRule === 'block'` → `{ kind: 'field', errors: { P4: 'disposable_email' } }`, même si `check.ok` est faux.
2. `!check.ok` → `{ kind: 'accept', vigie: null }`.
3. Garder les raisons des champs qui comptent : tout si `changed.isNew` ; sinon `email` si `changed.email`, `phone` si `changed.phone`, `display_name` si `changed.name` (jamais `ip` ni `username`). Puis, si le numéro compte (`isNew` ou `changed.phone`) et `check.lineType` ∈ `NOT_MOBILE`, ajouter `{ code: 'phone_not_mobile', field: 'phone', severity: 'block', detail: lineType }`.
4. `domainRule === 'allow'` → retirer `email_disposable_domain`, `email_domain_no_mail`, `email_domain_typo`.
5. `own.sameMailbox` → retirer `email_alias_of_existing_account` ; `own.samePhoneInMailbox` → retirer `phone_already_used`.
6. Verdict recalculé : une raison `severity: 'block'` → `block` ; sinon au moins une raison → `review` ; sinon `allow`.
7. Faute de frappe : `email_domain_typo` présent et `keepEmail !== email` → `{ kind: 'field', errors: { P4: 'email_typo' }, suggestion: <detail>, keepable: <verdict sans cette raison ≠ block> }`.
8. Verdict `block` : si **toutes** les raisons `block` sont de champ (`email_invalid_syntax` → P4 `invalid_email`, `email_domain_no_mail` → P4 `undeliverable_email`, `phone_invalid` et `phone_not_mobile` → P3 `invalid_whatsapp`) → `{ kind: 'field', errors }` ; sinon `{ kind: 'refuse', reasons }` (les raisons `block`, pour l'admin).
9. Sinon `{ kind: 'accept', vigie: { checkId, verdict, reasons: [{ code, field }] } }` (sans `detail` ni `severity`).

- [ ] **Step 1: Write the failing tests** in `tests/email-domains.test.ts` : `ruleKind: allow wins, subdomains match, none is null` (`allow` et `block` sur le même domaine → `allow` ; `sub.a.cm` avec règle `a.cm` → la règle ; aucune règle → `null`).
- [ ] **Step 2: Write the failing tests** in `tests/vigie-decision.test.ts` (une réponse de Vigie construite par test) :
  - `admin block rule refuses the field even when Vigie failed` → `field`, `P4: 'disposable_email'`.
  - `Vigie failure accepts unverified` → `accept`, `vigie: null`.
  - `a new dossier counts every field`; `a number change ignores email and ip reasons` (`email_disposable_domain` + `ip_vpn` avec `changed = { isNew: false, phone: true }` → `accept` avec verdict `allow`) ; `a name change counts display_name impersonation` → `refuse`.
  - `admin allow rule lifts domain reasons only`: `email_disposable_domain` + `impersonation` sur `display_name`, règle `allow` → `refuse` ; `email_disposable_domain` seul → `accept`, `allow`.
  - `her own dossiers are not duplicates`: `email_alias_of_existing_account` avec `sameMailbox` → retiré ; `phone_already_used` avec `samePhoneInMailbox: false` → gardé, verdict `review`.
  - `typo comes first, even when blocked`: `email_disposable_domain` + `email_domain_typo` (`detail: 'gmail.com'`) → `field`, `P4: 'email_typo'`, `suggestion: 'gmail.com'`, `keepable: false` ; typo seul → `keepable: true`.
  - `keepEmail only covers the exact address`: typo seul, `keepEmail === email` → `accept`, verdict `review` ; `keepEmail` d'une autre adresse → `field` `email_typo`.
  - `line type`: `lineType: 'fixed_line'` sur un nouveau dossier → `field`, `P3: 'invalid_whatsapp'` ; `fixed_line_or_mobile`, `voip`, `unknown`, absent → `accept` ; `fixed_line` avec `changed = { isNew: false, email: true }` → `accept`.
  - `field errors when every block reason is a typing error`: `email_domain_no_mail` + `phone_invalid` → les deux champs ; `email_domain_no_mail` + `email_disposable_domain` → `refuse`.
  - `accepted reasons keep code and field only` (pas de `detail` ni `severity` dans `vigie.reasons`).
  - `every Vigie code has a coach label`: les 20 codes ci-dessus (19 de Vigie + `phone_not_mobile`) ont une entrée non vide dans `REASON_LABELS` ; `reasonLabel('nouveau')` → `'nouveau'`.
- [ ] **Step 3: Run** `node --test --experimental-strip-types tests/vigie-decision.test.ts tests/email-domains.test.ts` — Expected: FAIL.
- [ ] **Step 4: Implement** `ruleKind`, `domainRuleOf` (`email-domains.ts`) et `src/lib/vigie-decision.ts` (sans accès base ni réseau).
- [ ] **Step 5: Run** la commande du Step 3 — Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "Vigie decision: admin domain rules, changed fields, own dossiers, what the candidate sees"` (les quatre fichiers).

### Task 3: Ce que garde le dossier

**Files:**
- Create: `supabase/migrations/0027_vigie.sql`, `src/lib/vigie-store.ts`, `tests/db/vigie.test.mjs`
- Modify: `src/lib/data.ts` (type `Candidate`)

**Interfaces:**
- Consumes: `KeptVigie` (Task 2).
- Produces :
  - colonnes `candidates.vigie_check_id text`, `vigie_verdict text CHECK (vigie_verdict IN ('allow','review'))`, `vigie_reasons jsonb`, `vigie_checked_at timestamp`, `vigie_cleared_at timestamp`, `vigie_cleared_by integer REFERENCES coaches(id) ON DELETE SET NULL` ; mêmes champs (facultatifs) sur `Candidate`
  - `saveVigieResult(candidateId: number, v: KeptVigie): Promise<void>` — remplace les quatre premières, `vigie_checked_at` = maintenant UTC, remet `vigie_cleared_*` à `NULL`
  - `clearVigieReview(candidateId: number, coachId: number): Promise<void>` — `vigie_cleared_at` = maintenant, `vigie_cleared_by` = coach, seulement si `vigie_verdict = 'review'`
  - `needsReview(c: Pick<Candidate, 'vigie_verdict' | 'vigie_cleared_at'>): boolean` — `review` et pas levé

- [ ] **Step 1: Write the failing tests** in `tests/db/vigie.test.mjs` (même banc que `tests/db/form-code.test.mjs` : base créée, `scripts/db.mjs migrate`, `next-stub.mjs`) :
  - `save then clear`: `saveVigieResult(id, { checkId: 'chk_1', verdict: 'review', reasons: [{ code: 'ip_vpn', field: 'ip' }] })` → colonnes écrites, `needsReview` vrai ; `clearVigieReview(id, coachId)` → `needsReview` faux ; un nouveau `saveVigieResult` en `review` → `needsReview` vrai de nouveau.
  - `clear does nothing on allow`.
  - `block is never stored`: un `UPDATE` direct à `'block'` est refusé par la contrainte.
- [ ] **Step 2: Run** `node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --test tests/db/vigie.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** la migration, `src/lib/vigie-store.ts`, les champs de `Candidate`.
- [ ] **Step 4: Run** la commande du Step 2, puis `node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --test tests/db/migrate.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Dossier keeps Vigie's verdict, reasons and who cleared the review"`

### Task 4: Le formulaire « Ton profil »

**Files:**
- Modify: `src/lib/diagnostic.ts` (`SubmitResult`, `PendingProfile`, `submitScreen`, `saveScreen`, `applyPendingProfile`), `src/app/api/diag/save/route.ts`
- Test: `tests/db/vigie-form.test.mjs` (Create)

**Interfaces:**
- Consumes: `checkContact`, `linkAccount`, `toE164`, `setVigieFetch` (Task 1) ; `decide`, `domainRuleOf` (Task 2) ; `saveVigieResult` (Task 3).
- Produces :
  - `submitScreen(session, screenId, values, ui, ip = 'unknown', startNew = false, keepEmail?: string)`
  - `SubmitResult` (échec) gagne `suggestion?: string; keepable?: boolean`, et `fatal` peut valoir `'signup_refused'`
  - `PendingProfile` gagne `vigie?: KeptVigie`
  - la route lit `body.keepEmail` (chaîne, sinon ignoré) et le passe ; `signup_refused` répond 409 (cas par défaut)

Dans `saveScreen`, écran `profile`, `!afterCode`, après `validateScreen` et la règle des erreurs de champ :
- `e164 = toE164(P3)` ; `null` → erreur `P3: 'invalid_phone'`, pas d'appel.
- `changed` : `isNew = !c` ; `email` = le `changing` actuel (`mailboxKey`) ; `phone` = `e164 !== toE164(c.whatsapp ?? '')` ; `name` = `P1.trim() !== (c.name ?? '').trim()`.
- Rien de changé (dossier existant) → pas d'appel, chemin actuel.
- Dossier existant et `changed.phone || changed.name || changed.email` → `checkChangeRate(ip, c.id)` d'abord (une fois par enregistrement, y compris pour un changement d'e-mail comme aujourd'hui) ; refus → `fatal: 'rate_limited'`.
- `own` : les dossiers dont `mailboxKey(email)` = celui de P4, sauf `c.id` (requête sur `id, email, whatsapp` ; `samePhoneInMailbox` compare `toE164(whatsapp)` à `e164`).
- `check = await checkContact({ email: P4, phone: e164, ip, name: P1, accountRef: c?.id })` ; `d = decide({ check, changed, domainRule: await domainRuleOf(P4), own, email: P4, keepEmail })`.
- `field` → `{ ok: false, errors: d.errors, suggestion, keepable }` ; `refuse` → `{ ok: false, errors: {}, fatal: 'signup_refused' }` ; ces deux cas ne consomment pas `checkCreateEmail`.
- `accept`, e-mail nouveau (sans session ou `changing`) → chemin du code actuel ; `pending.vigie = d.vigie ?? undefined`.
- `accept`, numéro ou nom changé seulement → enregistrement actuel ; dans la transaction, `saveVigieResult(c.id, d.vigie)` si `d.vigie` ; après la transaction, `linkAccount(d.vigie.checkId, c.id)`.
- `applyPendingProfile` : après un `saveScreen(..., afterCode = true)` réussi et si `pending.vigie` → `saveVigieResult(res.candidateId, pending.vigie)` puis `linkAccount(pending.vigie.checkId, res.candidateId)`.
- Retirer de `saveScreen` le bloc `strictContactChecks` et l'appel `emailDomainAllowed` (remplacés par ce qui précède).

- [ ] **Step 1: Write the failing tests** in `tests/db/vigie-form.test.mjs` (banc de `form-code.test.mjs` ; `VIGIE_URL`/`VIGIE_API_KEY` posés ; `setVigieFetch` répond selon le test et enregistre chaque appel) :
  - `block: no code is sent and the mailbox allowance is untouched` (`email_disposable_domain`) → `fatal: 'signup_refused'`, aucun code envoyé, 4 essais de suite toujours refusés en `signup_refused`, jamais `email_rate_limited`.
  - `review: the dossier is created marked and linked` → après le code, `vigie_verdict = 'review'`, et un `POST /v1/accounts` avec `account_ref` = l'id du dossier, envoyé **après** sa création.
  - `typo: suggestion then kept` → `errors.P4 = 'email_typo'`, `suggestion: 'gmail.com'` ; même envoi avec `keepEmail` = l'adresse → `code_needed`.
  - `fixed line: a field error` (réponse `allow` avec `phone: { line_type: 'fixed_line' }`) → `errors.P3 = 'invalid_whatsapp'`.
  - `Vigie down: the code is sent, the dossier is unverified` (fetch qui rejette) → `code_needed`, puis dossier avec `vigie_verdict` `NULL`, aucun `linkAccount`.
  - `number change: re-checked with account_ref` → appel avec `account_ref` = id du dossier, enregistré, verdict mis à jour, lien après la transaction.
  - `same number typed differently is not a change` → aucun appel.
  - `name differing only by spaces is not a change` → aucun appel.
  - `failed re-check keeps the stored verdict` : dossier en `review`, changement d'e-mail pendant une panne → code envoyé ; après le code, toujours `review`.
  - `returning candidate is not her own duplicate` : un 2e dossier (`startNew`) à la même boîte, Vigie répond `email_alias_of_existing_account` + `phone_already_used` avec le même numéro → verdict `allow`.
  - `contact changes are rate limited before Vigie` : 6 changements de numéro le même jour → le 6e `rate_limited`, et Vigie appelé 5 fois seulement.
  - `admin block rule refuses even when Vigie is down` → `errors.P4 = 'disposable_email'`.
- [ ] **Step 2: Run** `node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --test tests/db/vigie-form.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** selon le bloc ci-dessus (diagnostic.ts, route).
- [ ] **Step 4: Run** la commande du Step 2, puis `npm run test:db` — Expected: PASS. Les tests existants qui comptaient sur `strictContactChecks` ou sur la liste jetable (`tests/db/form-code.test.mjs`, `tests/db/candidate-email-change.test.mjs`) passent sans Vigie (désactivé) ; un test qui attendait `disposable_email` pour `yopmail.com` sans règle est réécrit avec une règle `block`.
- [ ] **Step 5: Commit** `git commit -m "Profile screen: new contact details judged by Vigie before any code is sent"`

### Task 5: Ce que voit la candidate

**Files:**
- Modify: `src/lib/i18n.ts`, `src/components/Wizard.tsx`
- Test: `tests/vigie-copy.test.ts` (Create)

**Interfaces:**
- Consumes: `SubmitResult.suggestion`, `.keepable`, `fatal: 'signup_refused'`, `keepEmail` de la route (Task 4).
- Produces : clés `wiz.errors.email_typo` (FR et EN, fonction de la suggestion ou texte + suggestion à côté), `wiz.fatal.refused`, `wiz.typo.use(domain)`, `wiz.typo.keep`.

- [ ] **Step 1: Write the failing test** `tests/vigie-copy.test.ts` : `copy exists in both languages` — `fr` et `en` ont `wiz.errors.email_typo`, `wiz.fatal.refused`, `wiz.typo.use`, `wiz.typo.keep` non vides ; `wiz.fatal.refused` contient `shespeaks@techiesconnect.org` dans les deux langues ; `wiz.typo.use('gmail.com')` contient `gmail.com`.
- [ ] **Step 2: Run** `node --test --experimental-strip-types tests/vigie-copy.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** i18n : `refused` FR « Nous ne pouvons pas enregistrer cette candidature. Écris-nous à shespeaks@techiesconnect.org si tu penses qu'il s'agit d'une erreur. » et son anglais. Wizard : `j.fatal === 'signup_refused'` → bannière `d.fatal.refused` ; une erreur `email_typo` sur P4 affiche sous le champ le bouton **Utiliser** (remplace le domaine de P4 par la suggestion via `set('P4', …)`) et, si `keepable`, **Garder mon adresse** (renvoie l'écran avec `keepEmail` = P4 dans le corps de `/api/diag/save`). La suggestion et `keepable` sont gardés en état local et effacés quand P4 change.
- [ ] **Step 4: Run** `node --test --experimental-strip-types tests/vigie-copy.test.ts && npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Verify in the browser.** Un faux Vigie jetable (script `node:http` dans le dossier temporaire de la session, jamais commité) sur `127.0.0.1:8787` : `/v1/check` répond `email_domain_typo` (`detail: 'gmail.com'`, `severity: 'review'`) quand l'adresse finit par `@gnail.com`, sinon `allow` sans raison ; `/v1/accounts` répond 201. `.env.local` : `VIGIE_URL=http://127.0.0.1:8787`, `VIGIE_API_KEY=vk_test`. `npm run dev` : `marie@gnail.com` → les deux boutons ; **Utiliser** remplace par `marie@gmail.com` ; **Garder mon adresse** demande le code. Retirer les deux lignes de `.env.local` ensuite.
- [ ] **Step 6: Commit** `git commit -m "Form: typo suggestion with use/keep, neutral refusal"`

### Task 6: L'espace coach

**Files:**
- Modify: `src/lib/data.ts` (`changeCandidateEmail`), `src/app/admin/actions.ts` (`changeCandidateEmailAction`, `deleteCandidateAction`, nouvelle `clearVigieReviewAction`), `src/app/admin/(panel)/candidates/page.tsx`, `src/app/admin/(panel)/candidates/[id]/page.tsx`
- Test: `tests/db/vigie-admin.test.mjs` (Create)

**Interfaces:**
- Consumes: `checkContact`, `linkAccount`, `forgetAccount`, `toE164` (Task 1) ; `decide`, `domainRuleOf`, `ruleKind`, `reasonLabel` (Task 2) ; `saveVigieResult`, `clearVigieReview`, `needsReview` (Task 3) ; `onCandidate` (local à `actions.ts`), `canCandidate` (`src/lib/authz.ts`).
- Produces : `clearVigieReviewAction(f: FormData)` — `const id = num(f, 'id'); const m = await onCandidate('candidates.follow', id);` puis `clearVigieReview(id, m.id)`.

`changeCandidateEmail(candidateId, email)` : après les contrôles actuels de format et d'identité, `checkContact({ email, phone: toE164(c.whatsapp ?? '') ?? undefined, name: c.name ?? undefined, accountRef: candidateId })` (pas d'IP) ; `decide` avec `changed = { isNew: false, email: true, phone: false, name: false }`, `own` calculé comme en Task 4. `field` ou `refuse` → `{ ok: false, msg: 'Adresse refusée : ' + libellés des raisons (reasonLabel) }` ; règle `block` → le message actuel. `accept` → transaction actuelle + `saveVigieResult` si `vigie` ; `linkAccount` après la transaction.

- [ ] **Step 1: Write the failing tests** in `tests/db/vigie-admin.test.mjs` :
  - `admin email change refused with reasons in clear` (`email_disposable_domain`) → `ok: false`, `msg` contient le libellé de `email_disposable_domain`, adresse inchangée.
  - `admin email change accepted, linked after` → adresse changée, `POST /v1/accounts` avec l'id.
  - `admin email change ignores the old number` : Vigie répond `phone: { line_type: 'fixed_line' }` et `phone_already_used` → acceptée.
  - `delete forgets the dossier in Vigie` : `deleteCandidateAction` (coach admin, `confirm=SUPPRIMER`) → `DELETE /v1/accounts/<id>` appelé après la suppression ; Vigie en panne → suppression faite quand même.
  - `clear review needs candidates.follow` : coach sans la candidate (portée `own`) → rien ne change ; coach attribué → `vigie_cleared_by` = son id.
- [ ] **Step 2: Run** `node --env-file-if-exists=.env.local --experimental-strip-types --no-warnings --test tests/db/vigie-admin.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** `changeCandidateEmail`, `forgetAccount(id)` en fin de `deleteCandidateAction` (après la transaction et la suppression des fichiers), `clearVigieReviewAction`.
- [ ] **Step 4: Implement the pages.** Liste : pastille « À vérifier » (`a-pill`, ton orange) quand `needsReview(r)` ; la pastille « Domaine bloqué » n'utilise plus que les règles (`ruleKind(domainOf(email), rules) === 'block'`), libellé de `title` « bloqué par une règle de domaine ». Fiche, sous l'e-mail : si `needsReview`, « À vérifier » + liste des `reasonLabel` + formulaire `clearVigieReviewAction` « J'ai vérifié » (affiché seulement si `await canCandidate(me, 'candidates.follow', id)`, `me` venant du `pageGateCandidate` existant de la page) ; si `vigie_cleared_at`, « Vérifié par <nom> le <date> ».
- [ ] **Step 5: Run** la commande du Step 2, `npm test` (dont `tests/authz-guard.test.ts`) et `npm run typecheck` — Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "Coach space: « À vérifier » with reasons, cleared by the coach; admin email change and deletion go through Vigie"`

### Task 7: Retrait des contrôles maison et vérification finale

**Files:**
- Modify: `src/lib/contact.ts` (ne garde que `mailboxKey`), `src/lib/email-domains.ts` (retirer `disposableDomains`, `pureDomainVerdict`, `emailDomainAllowed`), `tests/contact.test.ts`, `tests/email-domains.test.ts`, `tests/db/email-domains.test.mjs`, `docker-compose.yml` et `.env.example` (retirer `STRICT_CONTACT_CHECKS`), `README.md` (paragraphe « Contact checks »), `docs/deploy-vps.md` (lignes `DEPLOY_ENV` et `STRICT_CONTACT_CHECKS`)
- Delete: `src/data/disposable-domains.json`, `scripts/update-disposable-domains.mjs`
- Create: `docs/integration-vigie-shespeaks.md` (reprise de la note existante, non suivie, `/Users/valentine/Desktop/shespeaks/docs/integration-vigie-shespeaks.md`, avec en tête un renvoi vers la spec et la correction « Vigie remplace les contrôles maison »)

- [ ] **Step 1: Delete and trim** ; `tests/contact.test.ts` ne garde que les tests de `mailboxKey` ; `tests/email-domains.test.ts` et `tests/db/email-domains.test.mjs` portent sur `ruleKind`/`domainRuleOf` (règles `block` et `allow`, cache vidé par `clearDomainRulesCache`).
- [ ] **Step 2: Run** `grep -rn "isWhatsappNumber\|emailDomainAccepts\|strictContactChecks\|STRICT_CONTACT_CHECKS\|disposable-domains\|emailDomainAllowed\|pureDomainVerdict" src tests scripts docs README.md docker-compose.yml .env.example` — Expected: aucune ligne, hors `docs/superpowers`.
- [ ] **Step 3: README.** Remplacer le paragraphe « Contact checks » : Vigie juge chaque nouvelle coordonnée (renvoi à la spec), intégration désactivée sans les deux variables, règles de domaine de l'admin, préprod qui vérifie pour de vrai (adresses de test dans la liste autorisée de Vigie, vrai numéro mobile).
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run test:db && npm run build`, puis le smoke test (`npm run dev` dans un terminal, `BASE=http://localhost:3000 node scripts/smoke.mjs`) — Expected: tout PASS ; le smoke test passe sans Vigie (désactivé).
- [ ] **Step 5: Commit** `git commit -m "Contact checks now live in Vigie: drop the bundled disposable list, DNS and number checks"`
- [ ] **Step 6: Corps de la PR** (vers `develop`) : la liste de mise en service de la spec (Vigie déployé avec iamvaln/vigie#8 en préprod et en production ; client `shespeaks` réglé dans les deux environnements : `velocity_review_threshold: 30`, mots-clés ; adresses de test dans la liste autorisée de la préprod) et le tableau des tests manuels en préprod.
