# Brancher Vigie sur le formulaire de SheSpeaks

*État : pas encore branché. Ce guide décrit l'intégration à faire.*

Vigie est le service de Techies Connect qui contrôle les inscriptions. Avant
qu'un dossier soit créé, il dit si l'e-mail, le numéro, l'IP et le nom
semblent légitimes (`allow`), douteux (`review`) ou frauduleux (`block`).
Vigie conseille ; SheSpeaks décide.

Référence complète : `docs/integration.md` du dépôt `iamvaln/vigie` (accès en
lecture à demander à Valentine).

## Ce qui est déjà fait

- Un client `shespeaks` existe dans Vigie, en production et en préprod.
- Les variables sont déjà posées sur le VPS, **inutile de les recréer** :

| Environnement | Fichier sur le VPS | `VIGIE_URL` |
|---|---|---|
| Production | `~/shespeaks/.env.production` | `https://vigie.techiesconnect.org` |
| Préprod | `~/shespeaks-preprod/.env.preprod` | `https://vigie.techiesconnect.net` |

  `VIGIE_API_KEY` (une clé `vk_…` différente par environnement) est à côté.
  Elle ne doit jamais apparaître dans le code, un journal ou le navigateur.
  En local, laissez les deux vides : l'intégration se désactive.

## 1. Faire passer les variables au conteneur

Le compose ne transmet à l'application que ce qui est listé dans
`x-app-env`. Dans `docker-compose.yml` :

```yaml
x-app-env: &app-env
  # …
  VIGIE_URL: ${VIGIE_URL:-}
  VIGIE_API_KEY: ${VIGIE_API_KEY:-}
```

Les ajouter aussi, vides, à `.env.compose.example`, et si vous le souhaitez
à `scripts/check-env.mjs` comme optionnelles. Sans cette étape,
l'application ne voit pas les variables et rien ne se passe.

## 2. Le client : `src/lib/vigie.ts`

Côté serveur uniquement. Toute erreur (délai, 5xx, 429, 422, réseau) renvoie
`{ ok: false }` : **on ne bloque jamais une candidate parce que Vigie ne
répond pas**.

```ts
const URL = process.env.VIGIE_URL;
const KEY = process.env.VIGIE_API_KEY;
export const vigieEnabled = () => !!URL && !!KEY;

export type Verdict = 'allow' | 'review' | 'block';
export interface VigieReason { code: string; field: string; severity: string; detail?: string }
export interface VigiePhone { line_type: string; country?: string }
export type VigieResult =
  | { ok: true; checkId: string; verdict: Verdict; reasons: VigieReason[]; phone?: VigiePhone }
  | { ok: false };

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
    cache: 'no-store',
  });
}

export async function checkSignup(i: {
  email?: string; phone?: string; ip?: string; name?: string; candidateId?: number;
}): Promise<VigieResult> {
  if (!vigieEnabled()) return { ok: false };
  try {
    const res = await call('POST', '/v1/check', {
      email: i.email || undefined,
      phone: i.phone || undefined,
      ip: i.ip && i.ip !== 'unknown' ? i.ip : undefined,
      display_name: i.name || undefined,
      // dossier existant qui se revérifie : exclu des recherches de doublons
      account_ref: i.candidateId === undefined ? undefined : String(i.candidateId),
    });
    if (!res.ok) { console.warn(`vigie: /v1/check ${res.status}`); return { ok: false }; } // 422 = bug d'intégration
    const d = await res.json();
    return { ok: true, checkId: d.check_id, verdict: d.verdict, reasons: d.reasons, phone: d.phone };
  } catch (e) {
    console.warn('vigie: injoignable', e);
    return { ok: false };
  }
}

export async function registerAccount(checkId: string, candidateId: number): Promise<void> {
  if (!vigieEnabled()) return;
  try { await call('POST', '/v1/accounts', { check_id: checkId, account_ref: String(candidateId) }); }
  catch (e) { console.warn('vigie: /v1/accounts échoué', e); }
}

export async function forgetAccount(candidateId: number): Promise<void> {
  if (!vigieEnabled()) return;
  try { await call('DELETE', `/v1/accounts/${candidateId}`); }
  catch (e) { console.warn('vigie: suppression échouée', e); }
}

// WhatsApp exige un mobile. `fixed_line_or_mobile` (États-Unis, Canada) est
// indécidable : on l'accepte. Les types inconnus aussi.
const NOT_WHATSAPP = new Set([
  'fixed_line', 'toll_free', 'premium_rate', 'shared_cost',
  'personal_number', 'pager', 'uan', 'voicemail',
]);

/** Erreur à afficher sur un champ (erreur de saisie de bonne foi), sinon undefined. */
export function fieldError(r: VigieResult): { P3?: string; P4?: string } | undefined {
  if (!r.ok) return undefined;
  const has = (c: string) => r.reasons.some((x) => x.code === c);
  if (has('phone_invalid')) return { P3: 'invalid_whatsapp' };
  if (r.phone && NOT_WHATSAPP.has(r.phone.line_type)) return { P3: 'not_mobile' }; // « Ce numéro n'est pas un mobile »
  if (has('email_invalid_syntax')) return { P4: 'invalid_email' };
  if (has('email_domain_no_mail')) return { P4: 'undeliverable_email' };
  return undefined;
}

/** Domaine suggéré pour une faute de frappe (jean@gmial.com -> gmail.com). */
export const emailSuggestion = (r: VigieResult) =>
  r.ok ? r.reasons.find((x) => x.code === 'email_domain_typo')?.detail : undefined;
```

`NOT_WHATSAPP` reprend exactement les types que `isWhatsappNumber` refuse
aujourd'hui (`src/lib/contact.ts`) : le comportement ne change pas.

## 3. Où l'appeler : l'écran « Ton profil »

Dans `submitScreen` (`src/lib/diagnostic.ts`), sur l'écran `profile`, **une
fois les erreurs de champs vérifiées et avant `issueLoginCode`** (le bloc
`if (screenId === 'profile' && !afterCode && newEmail && (!c || changing))`).
Ainsi, une adresse bloquée ne reçoit jamais de code.

```ts
const check = await checkSignup({
  email: newEmail,
  phone: toE164(String(merged['P3'] ?? '')),   // voir ci-dessous
  ip,                                           // requestIp(req.headers), déjà passé à submitScreen
  name: String(merged['P1'] ?? ''),
  candidateId: c?.id,                           // dossier existant : changement d'e-mail ou de numéro
});
const suggestion = emailSuggestion(check);
if (suggestion) return { ok: false, errors: { P4: 'email_typo' }, suggestion };   // « Vouliez-vous dire …@gmail.com ? »
const fieldErr = fieldError(check);
if (fieldErr) return { ok: false, errors: fieldErr };                             // sur le champ, pas le refus neutre
if (check.ok && check.verdict === 'block') return { ok: false, errors: {}, fatal: 'signup_refused' };
// sinon : continuer, et garder le résultat dans le PendingProfile
pending.vigie = check.ok ? { checkId: check.checkId, verdict: check.verdict } : undefined;
```

- **Téléphone** : Vigie veut le format international avec le `+`
  (`+237690000000`), sinon il répond 422. Envoyer
  `parsePhoneNumber(raw).number` (E.164).
- **IP** : `requestIp()` de `src/lib/ratelimit.ts` prend déjà la bonne valeur
  (dernière entrée de `X-Forwarded-For`, écrite par Traefik). Ne pas
  l'envoyer si elle vaut `'unknown'`.
- **Changement d'e-mail ou de numéro** d'un dossier existant : même appel,
  avec `candidateId`, envoyé comme `account_ref`. Sans lui, Vigie compare le
  dossier à lui-même et répond « déjà utilisé » à chaque modification.
  **Toujours envoyer l'e-mail et le numéro**, même si un seul a changé.

## 4. Relier le dossier

Quand la candidate a tapé son code et que le dossier est créé
(`createCandidate`, chemin `afterCode`), avec le `pending.vigie` gardé :

```ts
if (pending.vigie) await registerAccount(pending.vigie.checkId, candidate.id);
```

À faire **après** la transaction, sans jamais faire échouer la création si
l'appel échoue. C'est cet appel qui permet à Vigie de repérer une même
personne qui revient avec un alias (`marie+2@gmail.com`) ou un numéro déjà
utilisé.

Après un changement d'e-mail ou de numéro accepté, rappeler
`registerAccount` avec le **nouveau** `checkId`. Les empreintes du dossier
sont alors remplacées par celles de cette vérification. Un champ absent de
la vérification serait effacé, d'où la règle « toujours l'e-mail et le
numéro ».

Garder aussi `vigie_verdict` et `vigie_check_id` sur le dossier (petite
migration) : c'est utile pour expliquer une décision plus tard.

## 5. Que faire de chaque verdict

| Verdict | SheSpeaks |
|---|---|
| `allow` | Rien de spécial. |
| `review` | Créer le dossier, mais l'afficher **« à vérifier »** pour les coachs (badge dans la liste des candidates). Ne pas refuser : ce sont souvent de vraies personnes (VPN, homonyme…). |
| `block` | Refuser avec un message neutre : « Nous ne pouvons pas enregistrer cette candidature. Écris-nous si tu penses qu'il s'agit d'une erreur. » |
| Vigie injoignable | Continuer normalement, journaliser « non vérifié ». |

**Ne jamais montrer les codes ni les raisons à la candidate** : ce serait
expliquer à un fraudeur comment passer. Les seules exceptions sont les
erreurs de saisie de bonne foi, affichées sur le champ concerné (fonction
`fieldError`) :
- `phone_invalid` ;
- un type de ligne qui n'est pas un mobile ;
- `email_invalid_syntax` ;
- `email_domain_no_mail` ;
- `email_domain_typo`, à proposer **même si le verdict est `block`** :
  `marie@gmial.com` est bloqué, mais la suggestion `gmail.com` est dans la
  réponse.

Une fois l'intégration en place, `isWhatsappNumber` peut être retiré. Les
règles de domaine (`emailDomainAllowed`) restent dans l'admin de SheSpeaks.

## 6. Suppression d'un dossier

Dans `deleteCandidateAction` (`src/app/admin/actions.ts`), après la
suppression réussie :

```ts
await forgetAccount(id);
```

## Tester en préprod

Sur https://sheleads.techiesconnect.net (le domaine actuel de la préprod),
le formulaire doit donner :

| Saisie sur « Ton profil » | Résultat attendu |
|---|---|
| e-mail réel, numéro mobile réel | le code arrive, le dossier est créé |
| numéro fixe `+237 222 12 34 56` | « Ce numéro n'est pas un mobile » sur le champ |
| `x@mailinator.com` | refus neutre (`block`) |
| `marie@gmial.com` | « Vouliez-vous dire …@gmail.com ? » |
| nom `SheSpeaks Support` | refus neutre (`block`, usurpation du nom) |
| changer l'e-mail d'un dossier existant | accepté, pas de « déjà utilisé » |
| Vigie coupé (`VIGIE_URL` faux) | le code arrive quand même |

Vérifier aussi le type de ligne avec de vrais numéros **MTN, Orange, Camtel
et Nexttel** : le type est déduit des plages de numéros, et une plage toute
neuve pourrait être mal classée.

Les tests automatisés ne doivent pas appeler Vigie : simulez ses réponses
(`fetch` mocké), y compris le cas « injoignable ».

## Avant la production

- [ ] `VIGIE_URL` et `VIGIE_API_KEY` sont dans `x-app-env`, et l'appel part du serveur.
- [ ] Le téléphone est envoyé en E.164, et l'IP est celle de la candidate.
- [ ] Après quelques inscriptions en préprod, aucun 422 dans les journaux.
- [ ] Vigie injoignable : l'inscription continue.
- [ ] `block` refuse avec un message neutre ; `review` crée le dossier marqué « à vérifier ».
- [ ] Les erreurs de saisie (numéro invalide ou pas mobile, e-mail, faute de domaine) s'affichent sur le champ.
- [ ] `POST /v1/accounts` est appelé après chaque création, `DELETE` à chaque suppression.
- [ ] Un changement d'e-mail ou de numéro envoie `account_ref`, l'e-mail et le
  numéro, puis rappelle `POST /v1/accounts` avec le nouveau `check_id`.
