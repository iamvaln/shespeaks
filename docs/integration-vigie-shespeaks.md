> **Cette note est la version de départ. La conception qui fait foi est
> [`docs/superpowers/specs/2026-12-14-integration-vigie-design.md`](superpowers/specs/2026-12-14-integration-vigie-design.md).**
>
> **Correction : Vigie remplace les contrôles maison.** La vérification du numéro par libphonenumber,
> le contrôle DNS du domaine, la liste jetable embarquée (et son script de mise à jour) et le réglage de
> contrôles stricts par environnement ont été supprimés ; seules les règles de domaine de l'admin
> (`block` / `allow`) restent, par-dessus le verdict de Vigie. La phrase du § 5 sur les contrôles
> existants qui « peuvent rester » ne vaut plus.
>
> Autres écarts avec la spec, qui l'emporte :
>
> - Aucune option `phone_mobile_only` : Vigie a livré `phone.line_type`, et c'est shespeaks qui refuse
>   les types non mobiles (raison locale `phone_not_mobile`).
> - Raisons montrées à la candidate : `email_domain_typo`, `email_invalid_syntax`, `email_domain_no_mail`,
>   `phone_invalid` et `phone_not_mobile`. Tout autre refus : message neutre.
> - Les modifications de coordonnées d'un dossier existant sont revérifiées (avec `account_ref`), pas
>   seulement la création ; le seuil de rafale du client `shespeaks` dans Vigie est de 30 par heure.
> - Le § 3 décrit un schéma simplifié ; le code réel suit la spec (`src/lib/vigie.ts`,
>   `src/lib/vigie-decision.ts`).

# Brancher Vigie sur le formulaire de SheSpeaks

Vigie est le service de Techies Connect qui contrôle les inscriptions : avant
qu'un dossier soit créé, il dit si l'e-mail, le numéro, l'IP et le nom
semblent légitimes (`allow`), douteux (`review`) ou frauduleux (`block`).
Vigie conseille ; SheSpeaks décide.

Référence complète (champs, codes, exemples) : `docs/integration.md` du dépôt
`iamvaln/vigie` (demander l'accès en lecture à Valentine).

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

Les ajouter aussi à `.env.compose.example` (vides) et, si vous le souhaitez,
à `scripts/check-env.mjs` comme optionnelles. Sans cette étape, l'application
ne voit pas les variables et rien ne se passe.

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
export type VigieResult = { ok: true; checkId: string; verdict: Verdict; reasons: VigieReason[] } | { ok: false };

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
    cache: 'no-store',
  });
}

export async function checkSignup(i: { email?: string; phone?: string; ip?: string; name?: string }): Promise<VigieResult> {
  if (!vigieEnabled()) return { ok: false };
  try {
    const res = await call('POST', '/v1/check', {
      email: i.email || undefined,
      phone: i.phone || undefined,
      ip: i.ip && i.ip !== 'unknown' ? i.ip : undefined,
      display_name: i.name || undefined,
    });
    if (!res.ok) { console.warn(`vigie: /v1/check ${res.status}`); return { ok: false }; } // 422 = bug d'intégration
    const d = await res.json();
    return { ok: true, checkId: d.check_id, verdict: d.verdict, reasons: d.reasons };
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

/** Domaine suggéré pour une faute de frappe (jean@gmial.com -> gmail.com). */
export const emailSuggestion = (r: VigieResult) =>
  r.ok ? r.reasons.find((x) => x.code === 'email_domain_typo')?.detail : undefined;
```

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
});
const suggestion = emailSuggestion(check);
if (suggestion) return { ok: false, errors: { P4: 'email_typo' }, suggestion };   // « Vouliez-vous dire …@gmail.com ? »
if (check.ok && check.verdict === 'block') return { ok: false, errors: {}, fatal: 'signup_refused' };
// sinon : continuer, et garder le résultat dans le PendingProfile
pending.vigie = check.ok ? { checkId: check.checkId, verdict: check.verdict } : undefined;
```

- **Téléphone** : Vigie veut le format international avec le `+`
  (`+237690000000`), sinon il répond 422. `vigie.ts` ne fait que convertir
  P3 en E.164 (`parsePhoneNumberFromString(raw)?.number`) ; c'est Vigie qui
  juge le numéro (validité, type de ligne). Un numéro que libphonenumber ne
  sait pas lire du tout reste une erreur de champ locale, sans appel.
- **IP** : `requestIp()` de `src/lib/ratelimit.ts` prend déjà la bonne valeur
  (dernière entrée de `X-Forwarded-For`, écrite par Traefik). Ne pas
  l'envoyer si elle vaut `'unknown'`.
- **Changement d'e-mail** d'un dossier existant : même appel, même règle.

## 4. Après le code : relier le dossier

Quand la candidate a tapé son code et que le dossier est créé
(`createCandidate`, chemin `afterCode`), avec le `pending.vigie` gardé :

```ts
if (pending.vigie) await registerAccount(pending.vigie.checkId, candidate.id);
```

À faire **après** la transaction, et sans jamais faire échouer la création
si l'appel échoue. C'est cet appel qui permet à Vigie de repérer une même
personne revenant avec un alias (`marie+2@gmail.com`) ou un numéro déjà
utilisé.

Garder aussi `vigie_verdict` et `vigie_check_id` sur le dossier (petite
migration) : utile pour expliquer une décision plus tard.

## 5. Que faire de chaque verdict

| Verdict | SheSpeaks |
|---|---|
| `allow` | Rien de spécial. |
| `review` | Créer le dossier, mais l'afficher **« à vérifier »** pour les coachs (badge dans la liste des candidates). Ne pas refuser : ce sont souvent de vraies personnes (VPN, homonyme…). |
| `block` | Refuser avec un message neutre : « Nous ne pouvons pas enregistrer cette candidature. Écris-nous si tu penses qu'il s'agit d'une erreur. » |
| Vigie injoignable | Continuer normalement, journaliser « non vérifié ». |

**Ne jamais montrer les codes ni les raisons à la candidate** : ce serait
expliquer à un fraudeur comment passer. Seules exceptions, qui aident à
corriger une faute de frappe : `email_invalid_syntax`, `email_domain_no_mail`
et `email_domain_typo` (à proposer **même si le verdict est `block`** :
`jean@gmial.com` est bloqué, mais la suggestion `gmail.com` est dans la
réponse).

(Les contrôles maison d'origine n'existent plus : voir la correction en tête.)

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
| e-mail réel, numéro réel | le code arrive, dossier créé normalement |
| `x@mailinator.com` | refus neutre (`block`) |
| `marie@gmial.com` | « Vouliez-vous dire …@gmail.com ? » |
| nom `SheSpeaks Support` | refus neutre (`block`, usurpation du nom) |
| Vigie coupé (`VIGIE_URL` faux) | le code arrive quand même |

Les tests automatisés ne doivent pas appeler Vigie : simuler ses réponses
(`fetch` mocké), y compris le cas « injoignable ».

## Avant la production

- [ ] `VIGIE_URL` et `VIGIE_API_KEY` dans `x-app-env`, l'appel part du serveur.
- [ ] Le téléphone est envoyé en E.164, l'IP est celle de la candidate.
- [ ] Après quelques inscriptions en préprod, aucun 422 dans les journaux.
- [ ] Vigie injoignable : l'inscription continue.
- [ ] `block` refuse avec un message neutre ; `review` crée le dossier marqué « à vérifier ».
- [ ] La suggestion de domaine est proposée.
- [ ] `POST /v1/accounts` après chaque création, `DELETE` à chaque suppression.
