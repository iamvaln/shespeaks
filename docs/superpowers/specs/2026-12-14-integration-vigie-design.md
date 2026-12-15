# Vérification des coordonnées par Vigie — conception

Date : 2026-12-14. S'appuie sur deux ajouts de Vigie livrés le 2026-12-14 (iamvaln/vigie#8) : le type de ligne du numéro dans la réponse de
`POST /v1/check` (`phone.line_type`) et le champ `account_ref` pour revérifier un compte existant et vient **après** le chantier des rôles et permissions (`feat/roles-permissions`). Références : `docs/integration.md` du dépôt `iamvaln/vigie` (guide générique) et
`docs/integration-vigie-shespeaks.md` (première note d'intégration, que ce document remplace là où ils divergent).

## Intention

Vigie est le service de Techies Connect qui juge une inscription (e-mail, téléphone, IP, nom) : `allow`, `review` ou `block`, avec
des raisons codées. La décision est de **centraliser les vérifications dans Vigie** : shespeaks ne garde plus ses propres contrôles
de contact, et Vigie décide. shespeaks ne garde que ce qui lui est propre : les règles de domaine de l'admin, et la connaissance de
ses propres dossiers.

Aujourd'hui, sur l'écran « Ton profil » (`saveScreen`, `src/lib/diagnostic.ts`), shespeaks vérifie lui-même :

| Contrôle | Où | Quand |
|---|---|---|
| numéro mobile valide (libphonenumber `max`, types fixes refusés) | `isWhatsappNumber`, `contact.ts` | production seulement, à chaque enregistrement du profil |
| domaine qui reçoit du courrier (MX, A/AAAA) | `emailDomainAccepts`, `contact.ts` | production seulement, à chaque enregistrement du profil |
| domaine jetable (liste embarquée de 190 Ko) ou bloqué par l'admin | `emailDomainAllowed`, `email-domains.ts` | nouveau dossier ou changement d'e-mail, partout |

Vigie fait tout cela (et plus : numéros SMS jetables, fautes de frappe, doublons, Tor/VPN, usurpation du nom). Pour le mobile, Vigie
ne juge pas : il donne le type de ligne (`phone.line_type`), et c'est shespeaks qui refuse ce qui ne peut pas être un mobile.

## Objectifs

1. Chaque **nouvelle coordonnée** (nouveau dossier, e-mail changé, numéro changé) passe par Vigie **avant** d'être acceptée : avant
   l'envoi du code pour un e-mail, avant l'enregistrement pour un numéro.
2. `block` refuse ; `review` accepte le dossier mais le signale **« à vérifier »** aux coachs ; `allow` ne change rien.
3. Une personne de bonne foi qui se trompe (faute de frappe, numéro fixe) voit **ce qu'elle doit corriger**, sur le champ concerné.
   Toute autre raison reste invisible pour elle : un message neutre seulement.
4. **Vigie injoignable ne bloque personne** : le dossier avance, non vérifié, et c'est journalisé.
5. Chaque dossier créé ou modifié est **relié dans Vigie** (`POST /v1/accounts`) ; chaque dossier supprimé est **oublié**
   (`DELETE /v1/accounts/{id}`).
6. Les **règles de domaine de l'admin restent** dans shespeaks et priment sur Vigie pour le domaine (voir « Décider »).
7. Le code de vérification maison disparaît : `isWhatsappNumber`, `emailDomainAccepts`, `strictContactChecks`, la liste jetable
   embarquée et son script de mise à jour.

## Non-objectifs

- Vérifier la connexion (`/acces`, connexion coach) : on ne crée rien, l'adresse est déjà connue.
- Les plafonds d'envoi de code (`ratelimit.ts`) : ils protègent l'envoi d'e-mails, ce n'est pas de la vérification. Ils restent.
- `mailboxKey` : il sert aux plafonds et aux relances. Il reste.
- Revérifier les dossiers existants (première édition) ou les relier en masse dans Vigie : ils seront reliés à leur prochaine
  modification de coordonnées. Conséquence assumée : une ancienne candidate n'est pas vue comme doublon tant qu'elle n'a rien modifié.
- Une interface pour gérer Vigie (mots-clés, liste autorisée) depuis l'admin de shespeaks : la clé admin de Vigie n'entre pas dans
  shespeaks.

## Anti-objectifs

- Une candidate refusée parce que Vigie est lent, en panne ou mal configuré (422).
- Une candidate qui lit pourquoi elle est refusée (codes, raisons) en dehors des fautes de frappe.
- Une ancienne candidate qui revient pour une nouvelle édition et se retrouve « à vérifier » parce qu'elle a déjà un dossier.
- La clé `VIGIE_API_KEY` dans un journal, une réponse, le navigateur ou le dépôt.

## Approches

1. **Vigie d'abord, puis shespeaks en une fois** (retenue). Les deux changements de Vigie sont déployés, puis shespeaks branche Vigie
   et retire ses contrôles dans la même version. Le travail n'est fait qu'une fois, sans état intermédiaire.
2. shespeaks tout de suite, en gardant provisoirement son contrôle « mobile seulement » et sans revérifier un numéro changé. Plus
   rapide, mais code de transition à retirer ensuite.
3. Vigie en plus des contrôles maison (première note d'intégration). Écartée : ce n'est pas centraliser, et deux listes divergent.

## Conception

### Le client Vigie (`src/lib/vigie.ts`)

Serveur uniquement. `VIGIE_URL` et `VIGIE_API_KEY` vides : intégration désactivée, `checkContact` renvoie `{ ok: false, reason:
'disabled' }` sans appel réseau (développement local, tests de base). La CI, qui démarre en production, les pointe vers
`https://127.0.0.1:9` : l'appel échoue aussitôt et le smoke test passe par le chemin « Vigie injoignable ».

- `checkContact({ email, phone, ip, name, accountRef? })` → `POST /v1/check` avec `email`, `phone`, `ip`, `display_name`,
  `account_ref`. Délai 5 s (`AbortSignal.timeout`). Renvoie `{ ok: true, checkId, verdict, reasons }` ou `{ ok: false, reason }`
  pour toute erreur (réseau, délai, 401, 422, 429, 5xx, corps illisible). Un 401 ou un 422 est journalisé en **erreur** (mauvaise
  clé, bug d'intégration) ; le reste en avertissement. Le journal ne contient ni la clé ni les valeurs envoyées.
- `linkAccount(checkId, candidateId)` → `POST /v1/accounts`. `forgetAccount(candidateId)` → `DELETE /v1/accounts/{id}` (404 = déjà
  oublié, normal). Ni l'un ni l'autre ne lève d'erreur : échec journalisé, l'action continue.
- **Téléphone** : envoyé en E.164 (`parsePhoneNumberFromString(raw)?.number`, libphonenumber `min` suffit). Un numéro que
  libphonenumber ne sait pas lire du tout donne l'erreur de champ `invalid_phone` **localement**, sans appel : c'est du format.
- **IP** : `requestIp()` de `ratelimit.ts`, envoyée seulement si `net.isIP()` la reconnaît (jamais `'unknown'`).
- **Nom** : `P1`, en `display_name` (usurpation du nom).
- **Toujours l'e-mail et le numéro ensemble** : `POST /v1/accounts` remplace les empreintes du compte, et un champ absent effacerait
  la sienne.

### Décider (`src/lib/vigie-decision.ts`, fonction pure)

Entrée : la réponse de Vigie, les champs qui changent, les règles de domaine de l'admin, et les « faits connus » de shespeaks.
Sortie : `accept` (avec le verdict à garder), `field` (erreurs de champ à montrer) ou `refuse` (message neutre).

0. **Seuls les champs qui changent comptent.** Pour un nouveau dossier, tout compte. Pour une modification, on ne garde que les
   raisons dont le `field` a changé (`email`, `phone` ou `display_name`) ; les raisons `ip` ne comptent que pour un nouveau dossier.
   Sans cette règle, une candidate qui change de numéro pourrait être refusée parce que son domaine, déjà prouvé par un code, est
   entré depuis dans une liste jetable.
1. **Règles de domaine de l'admin** (`email_domain_rules`, sous-domaines compris, `allow` prime sur `block` comme aujourd'hui).
   Elles ne jugent qu'une adresse qui compte (nouveau dossier ou e-mail changé, règle 0) :
   - `block` → refus, erreur de champ `disposable_email` sur P4, quoi que dise Vigie (comportement actuel conservé). Ce refus est
     fait par l'appelant **avant** l'appel à Vigie et avant le plafond des modifications, comme le faisait la validation de
     l'écran : aucun appel, rien de compté. `decide` ne reçoit donc jamais `block` (son entrée n'admet que `allow` ou rien) ;
   - `allow` → on retire les raisons de domaine : `email_disposable_domain`, `email_domain_no_mail`, `email_domain_typo`.
2. **Raisons qui sont les siennes** (anti-objectif « ancienne candidate ») : on retire `email_alias_of_existing_account` si un
   dossier shespeaks a le même `mailboxKey` que l'e-mail saisi, et `phone_already_used` si un dossier **de cette même boîte** a le
   même numéro E.164. Pour une modification, `account_ref` fait déjà ce travail côté Vigie pour le dossier lui-même ; cette règle
   couvre les autres dossiers de la même personne. C'est sûr : l'e-mail sera prouvé par le code avant que le dossier n'existe.
2bis. **Type de ligne.** Si le numéro compte (nouveau dossier ou numéro changé) et que `phone.line_type` est l'un de `fixed_line`,
   `toll_free`, `premium_rate`, `shared_cost`, `personal_number`, `pager`, `uan`, `voicemail`, shespeaks ajoute la raison locale
   `phone_not_mobile` (champ `phone`, sévérité `block`, détail = le type). `mobile`, `fixed_line_or_mobile` (États-Unis, Canada),
   `voip`, `unknown` ou l'absence de `phone` ne sont jamais refusés : c'est la liste de shespeaks d'aujourd'hui, et celle que
   recommande le guide de Vigie.
3. **Verdict recalculé** sur les raisons restantes, avec la règle de Vigie : une raison de sévérité `block` → `block` ; sinon au
   moins une raison → `review` ; sinon `allow`. (Sans retrait, il vaut le verdict de Vigie.)
4. **Ce que voit la personne**, par ordre de priorité :
   - `email_domain_typo` présent (même si le verdict est `block`) → erreur `email_typo` sur P4, avec la suggestion ;
   - `email_invalid_syntax` → `invalid_email` sur P4 ; `email_domain_no_mail` → `undeliverable_email` sur P4 ;
   - `phone_invalid` ou `phone_not_mobile` (voir « Type de ligne ») → `invalid_whatsapp` sur P3 ;
   - ces erreurs de champ sont montrées **seulement si le verdict est `block`**, sauf la faute de frappe (voir plus bas) ;
   - tout autre `block` → refus neutre (`fatal: 'signup_refused'`), sans raison.

**Faute de frappe.** `email_domain_typo` seul vaut `review` chez Vigie : le domaine existe et reçoit du courrier, il peut être
légitime. La première fois, le formulaire montre « Tu voulais dire …@gmail.com ? » avec deux boutons : **Utiliser …@gmail.com**
(remplace le domaine dans le champ) et **Garder mon adresse** (renvoie l'écran avec `keepEmail` égal à l'adresse saisie). Avec
`keepEmail`, la faute de frappe n'est plus une erreur de champ et le dossier suit son verdict (`review`). Si le domaine est aussi
jetable ou sans courrier (`block`), seul le bouton **Utiliser** est proposé.

### Où l'appeler

Tous les cas sont sur l'écran `profile`, après `validateScreen` (champs obligatoires, format), puis après la règle `block` de
l'admin quand l'adresse compte (règle 1 : erreur de champ, sans appel ni décompte). L'appel à Vigie se place **après** les
plafonds par IP et par dossier, et **avant** le plafond par boîte (`checkCreateEmail`) :

- nouveau dossier : `checkCreateIp` (30 par heure et par IP) est déjà compté dans `api/diag/save` avant `saveScreen` ;
- modification en session : `checkChangeRate` (5 par jour et par dossier, 20 par heure et par IP) est compté pour **toute**
  modification de coordonnée (e-mail, numéro ou nom), et plus seulement pour un changement d'e-mail. Sinon, une session pourrait
  enchaîner les changements de numéro et épuiser la limite de la clé Vigie (600 par minute), ce qui couperait la vérification de tout
  le monde ;
- `checkCreateEmail` vient après Vigie : une adresse refusée ne consomme pas l'allocation de la boîte visée.

| Cas | `account_ref` | Si accepté |
|---|---|---|
| nouveau dossier (pas de session) | — | le résultat (`checkId`, verdict, codes) va dans le `PendingProfile` du code ; quand le code est tapé (`applyPendingProfile`), le résultat est écrit dans la transaction qui crée le dossier (ou met à jour son dossier ouvert), puis le dossier est relié |
| e-mail changé (session) | `c.id` | idem : le résultat attend le code, il est écrit dans la transaction qui met à jour le dossier, puis le dossier est relié |
| numéro ou nom changé, même e-mail (session) | `c.id` | enregistré tout de suite, verdict mis à jour, dossier relié **après** la transaction |
| rien de tout cela | pas d'appel | rien ne change |

« Numéro changé » se compare en E.164 avec la réponse P3 déjà enregistrée ; « nom changé » compare P1 rogné. Le nom est vérifié
parce qu'il porte le contrôle d'usurpation : sans cela, on s'inscrirait sous un nom ordinaire avant de se renommer « SheSpeaks
Support ». Le lien (`linkAccount`) se fait toujours **après** la
transaction qui crée ou met à jour le dossier, jamais dedans, et ne la fait jamais échouer. Le chemin `applyPendingFromAccess`
(code tapé sur /acces) passe par `applyPendingProfile` : il est couvert.

**Admin — changer l'adresse d'un dossier** (`changeCandidateEmail`, `data.ts`, réservé aux admins par le chantier des rôles) :
même appel, sans IP (celle de l'admin ne dit rien de la candidate), `account_ref` = le dossier. Seules les raisons `email` comptent
(règle 0). Les règles de domaine s'appliquent comme au formulaire : un `block` refuse l'adresse avant l'appel à Vigie. Un `block` est refusé avec les **raisons en clair** pour
l'admin (« domaine jetable », « domaine sans courrier »…) : ce n'est pas une fraudeuse, elle doit comprendre. Pour passer outre,
elle ajoute une règle `allow` pour le domaine. Accepté → dossier relié.

### Ce que garde le dossier

Migration `0027_vigie.sql` (le chantier des rôles, livré avant, prend `0026`), colonnes de `candidates` :

| Colonne | Contenu |
|---|---|
| `vigie_check_id text` | dernier `check_id` accepté |
| `vigie_verdict text` | `allow` ou `review` (un `block` n'est jamais enregistré) ; `NULL` = non vérifié (Vigie injoignable ou désactivé) |
| `vigie_reasons jsonb` | codes et champs des raisons gardées (`[{code, field}]`), jamais de `detail` ni de donnée personnelle |
| `vigie_checked_at timestamp` | date de la vérification |
| `vigie_cleared_at timestamp`, `vigie_cleared_by integer` | une coach a levé le « à vérifier » |

Un nouveau dossier garde le résultat accepté tel quel. Pour un dossier existant (y compris le profil renvoyé sans session qui
retombe sur son dossier ouvert : l'e-mail, le numéro et le nom y sont revérifiés, pas l'`ip`), une revérification acceptée fusionne : les raisons
gardées des champs qui n'ont pas été revérifiés restent, celles des champs revérifiés sont remplacées par les nouvelles, et le verdict
vaut `review` s'il reste au moins une raison, sinon `allow` (le `check_id` et la date sont ceux de la revérification). `vigie_cleared_*`
ne revient à `NULL` que si la revérification apporte une raison qui n'était pas gardée : une nouvelle raison redemande un regard, une
simple modification du nom ne lève ni ne relance le « à vérifier ». Une revérification **qui échoue** (Vigie injoignable) ne touche à rien : un dossier « à vérifier » le reste. Seul un
nouveau dossier créé pendant une panne a `vigie_verdict = NULL`.

### Ce que voient les coachs

- **Liste des candidates** : un badge « À vérifier » quand `vigie_verdict = 'review'` et `vigie_cleared_at IS NULL`.
- **Fiche** : à côté de l'e-mail, « À vérifier » avec les raisons en mots simples (table de libellés FR par code, par exemple
  `phone_already_used` → « numéro déjà utilisé par un autre dossier », `ip_vpn` → « inscription depuis un VPN »), et un bouton
  **« J'ai vérifié »** qui remplit `vigie_cleared_*`. Un dossier non vérifié (`NULL`) n'affiche rien de plus.
- Permissions (chantier des rôles) : voir le badge et les raisons suit `candidates.view` ; « J'ai vérifié » demande
  `candidates.follow` (un coach pour ses candidates, un admin pour toutes).

### Suppression

`deleteCandidateAction` appelle `forgetAccount(id)` juste après la transaction de suppression, avant le retrait des fichiers (un
échec sur un fichier ne doit pas l'empêcher). La suppression n'échoue jamais à cause de Vigie ; si Vigie ne confirme pas l'oubli
(injoignable, réponse autre que 2xx ou 404), l'échec est journalisé en erreur et l'admin le lit dans le bandeau de retour, pour
qu'on relance l'oubli à la main. Le futur chantier d'anonymisation à 5 ans
devra faire de même (note à porter dans sa conception).

### Configuration et déploiement

- `VIGIE_URL`, `VIGIE_API_KEY` : ajoutées à `x-app-env` (`docker-compose.yml`), vides dans `.env.compose.example` et
  `.env.example`. Déjà posées sur le VPS (`~/shespeaks/.env.production`, `~/shespeaks-preprod/.env.preprod`).
- `scripts/check-env.mjs` (et le démarrage du serveur) : obligatoires dans toute exécution de production, quel que soit `DEPLOY_ENV`
  (absent, mal écrit, préprod comprise), comme la clé du fournisseur d'e-mail (#91) ; hors exécution de production, obligatoires
  quand `DEPLOY_ENV` vaut `production` ou `preprod` (casse et espaces ignorés) ou `VERCEL_ENV` vaut `production`. Sinon la
  vérification serait coupée sans bruit. Facultatives en développement local.
- README et `docs/deploy-vps.md` : les deux variables, et ce que fait l'intégration désactivée.
- **Ordre de mise en service.** Vigie rejette un champ inconnu (`deny_unknown_fields`) : sans le changement `account_ref` déployé,
  chaque modification de coordonnées recevrait un 422 et passerait non vérifiée. Donc : (1) Vigie déployé en préprod et en
  production avec `account_ref` et `phone.line_type` (#8) ; (2) client `shespeaks` réglé dans les deux environnements :
  `velocity_review_threshold: 30` (voir plus bas), mots-clés protégés vérifiés (au moins `shespeaks`) ;
  (3) shespeaks en préprod, tests ci-dessous ; (4) shespeaks en production.
- **Rafales par IP.** Par défaut, Vigie met en `review` à partir de 10 vérifications par heure depuis une IP. Une salle de DevFest
  sur un même Wi-Fi, ou des téléphones derrière la même IP d'opérateur, y arriveraient vite. shespeaks accepte déjà 30 débuts de
  formulaire par heure et par IP pour cette raison : le seuil de Vigie pour ce client est aligné sur 30.

### Préprod et tests manuels

La préprod de shespeaks parle à la préprod de Vigie, qui vérifie pour de vrai : `@example.com` (null MX) et `+237 612 345 678` sont
refusés. Les adresses de test sont ajoutées une à une à la liste autorisée du client `shespeaks` de la préprod de Vigie (cela lève
les contrôles e-mail et nom, pas le téléphone) ; les testeuses saisissent un vrai numéro mobile.

| Saisie sur « Ton profil » | Attendu |
|---|---|
| adresse de test autorisée, vrai mobile | code reçu, dossier créé, `vigie_verdict = allow` |
| `x@mailinator.com` | erreur neutre (refus) |
| `marie@gnail.com` | « Tu voulais dire …@gmail.com ? », les deux boutons |
| un fixe (`+237 222 …`) | erreur sur le numéro |
| nom « SheSpeaks Support » | refus neutre (si `shespeaks` est un mot-clé du client) |
| `VIGIE_URL` faux | code reçu quand même, `vigie_verdict` vide, avertissement dans les journaux |
| vrais numéros MTN, Orange, Camtel, Nexttel | acceptés (contrôle de la fraîcheur des tranches de Vigie) |

### Tests automatisés

Aucun ne parle à Vigie : `fetch` simulé.

- `vigie.ts` : désactivé sans variables ; 200 lu ; délai, réseau, 401, 422, 429, 500, corps non JSON → `{ ok: false }` ; la clé
  n'apparaît dans aucun journal ; IP `unknown` non envoyée ; numéro converti en E.164.
- `vigie-decision.ts` : chaque ligne de « Décider » (règle `block`, règle `allow` qui lève les raisons de domaine mais pas
  l'usurpation, raisons qui sont les siennes, verdict recalculé, priorité des erreurs de champ, `keepEmail`).
- Base (`tests/db`) : nouveau dossier `review` → dossier marqué et `linkAccount` appelé avec son id après création ; `block` → aucun
  code envoyé, aucune allocation consommée ; Vigie en panne → code envoyé, verdict `NULL` ; numéro changé → appel avec
  `account_ref` ; même numéro → aucun appel ; suppression → `forgetAccount` ; changement d'adresse par l'admin.
- Les tests existants qui portent sur les contrôles retirés (`tests/contact.test.ts`, `tests/email-domains.test.ts`,
  `tests/db/email-domains.test.mjs`) sont réduits à ce qui reste (`mailboxKey`, règles de domaine).

### Ce qui disparaît

`isWhatsappNumber`, `emailDomainAccepts`, `Resolver`, `strictContactChecks` (`contact.ts`) ; `disposableDomains`, le paramètre
jetable de `pureDomainVerdict` (`email-domains.ts`) ; `src/data/disposable-domains.json` ; `scripts/update-disposable-domains.mjs`.
La variable `STRICT_CONTACT_CHECKS`, si elle est documentée, aussi. La note `docs/integration-vigie-shespeaks.md` est mise à jour
pour renvoyer à ce document.

## Décisions du rédacteur

Prises pour combler un manque, à relire :

- seuls les champs qui changent comptent dans une revérification (règle 0) ;
- le nom est revérifié quand il change ;
- toute modification de coordonnée compte dans `checkChangeRate`, avant l'appel à Vigie ;
- une revérification qui échoue ne touche pas aux colonnes `vigie_*` ;
- une revérification acceptée fusionne avec les raisons gardées des autres champs (une modification du nom n'efface pas un
  `ip_vpn`), et ne remet la levée d'une coach à zéro que si elle apporte une raison nouvelle ;
- le seuil de rafale du client `shespeaks` dans Vigie passe à 30 par heure ;
- `email_disposable_domain` donne le refus neutre recommandé par Vigie, et non plus « Utilise une adresse email que tu consultes
  durablement » ;
- une faute de frappe peut être gardée (« Garder mon adresse ») : le dossier passe alors « à vérifier » ;
- le badge « à vérifier » se lève par un bouton « J'ai vérifié » ;
- les dossiers de la première édition ne sont pas reliés en masse.

## Laissé au constructeur

- La forme exacte des libellés FR/EN (messages, badge, raisons pour les coachs), dans le ton du reste de `i18n.ts`.
- Le rendu des deux boutons de la faute de frappe dans `Wizard.tsx` (le composant `UseInField` peut servir).
- Le découpage des commits.
