# Rôles et permissions — conception

Date : 2026-12-13. Deuxième de quatre chantiers : (1) connexion par code, livrée en v1.13.0 ; (2) rôles et permissions, ce document ;
(3) recrutement des coachs et des volontaires ; (4) espace des anciennes speakers.

## Intention

Aujourd'hui, toute personne connectée à l'espace coach peut tout faire : voir et modifier toutes les candidates, publier, supprimer,
gérer l'équipe, les événements, les articles, les réglages. Un seul contrôle, `requireCoach()` (`src/lib/auth.ts`), répond à la
question « est-ce un membre de l'équipe actif ? » et rien d'autre. Cela tient tant que l'équipe se réduit à la propriétaire du
programme ; le chantier 3 va faire entrer des coachs et des volontaires.

Ce que veut la propriétaire (ses mots) : « Crée un rôle admin, les coachs voient seulement leurs candidates » ; « L'admin assigne
elle-même » ; une personne peut cumuler plusieurs rôles (elle est admin **et** coach) ; « enforce RBAC at atomic level » et « least
privilege » ; le rôle de coach est ouvert aux hommes aussi.

## Objectifs

1. **Deux rôles, cumulables** : `admin` et `coach`. Une personne de l'équipe en a un, l'autre, ou les deux.
2. **Une permission par action.** Chaque action serveur, chaque page de l'admin et chaque adresse d'API réservée à l'équipe demande au
   serveur **la** permission précise dont elle a besoin, au début, avant toute lecture ou écriture. Refus par défaut : ce qui ne
   demande rien est refusé (voir « Le test qui garde »). Cacher un bouton ne suffit jamais ; on le cache **aussi**.
3. **Un périmètre par permission.** Les permissions qui portent sur une candidate valent, pour un coach, **sur ses candidates
   seulement** (celles dont `candidates.coach_id` est son id) ; pour un admin, sur toutes.
4. **Hors périmètre = introuvable.** Une candidate hors du périmètre se comporte exactement comme une candidate qui n'existe pas :
   page 404, action « Candidate introuvable », API 404. Même chose pour une page ou une action dont la personne n'a pas la
   permission : 404 / « Introuvable », jamais « interdit ».
5. **Rôles et permissions fixés dans le code.** Seule l'**attribution** des rôles aux personnes se fait dans l'admin. Aucun rôle ni
   aucune permission éditable depuis l'interface.
6. **Une nouvelle candidate reste « à attribuer »** jusqu'à ce qu'un admin choisisse son coach. L'attribution automatique au coach le
   moins chargé (`pickCoachId`, `src/lib/data.ts:126`) disparaît.
7. **Personne ne s'enferme dehors** : il reste toujours au moins un admin actif.
8. **Textes neutres** : le rôle est ouvert aux hommes ; les textes de l'admin qui parlent d'un coach ne présument pas du genre.

## Non-objectifs

- Le rôle **volontaire** et l'**examen des demandes de coachs** : chantier 3. Ce chantier construit le mécanisme pour qu'ajouter un
  rôle soit une ligne dans la table des rôles, pas une reprise.
- Le co-accompagnement (deux coachs sur une candidate) et le partage ponctuel d'une fiche.
- Un journal de toutes les actions. On garde seulement qui a donné un rôle et quand.
- La sécurité au niveau des lignes de Postgres (row-level security) : écartée, voir « Approches ».

## Anti-objectifs (échec même si « ça marche »)

- Un coach apprend quoi que ce soit d'une candidate qui n'est pas la sienne : nom, nombre, photo, message, ligne de tableau de bord,
  compteur « à traiter », email récapitulatif, aperçu de talk. Une fuite par un compteur ou un email est une fuite.
- Un admin perd l'accès à l'admin à cause d'un changement de rôle.
- Une action ou une adresse nouvelle passe en production sans contrôle de permission, sans qu'aucun test ne rougisse.
- Un texte vu par une candidate parle d'IA (`tests/ai-topics.test.ts` reste vert).

## Contraintes

- Next.js 15, App Router ; un fichier `'use server'` n'exporte que des fonctions async.
- Postgres via les aides de `src/lib/db.ts` (`all`, `get`, `run`, `insert`, `tx`, placeholders `?`). Les booléens s'écrivent en
  littéraux dans le SQL (postgres.js les sérialise mal).
- Migration suivante : `supabase/migrations/0026_…`, jouée par `scripts/db.mjs` (sommes de contrôle : ne jamais modifier une
  migration existante). Le déploiement joue les migrations avant de relancer l'application.
- Aucune nouvelle dépendance.
- La prod compte une seule personne dans l'équipe : la propriétaire. Après la migration elle doit être admin **et** coach, avec ses
  15 candidates toujours attribuées à elle, sans rien faire.

## Approches

- **A. Liste de permissions et un seul point de contrôle — retenue par la propriétaire.** Les permissions et les rôles sont une
  table dans le code ; une table en base dit qui a quel rôle ; chaque point d'entrée appelle une fonction de contrôle qui vérifie la
  permission et, pour une candidate, le périmètre ; les listes reçoivent le périmètre en filtre. Un test échoue si un point d'entrée
  n'appelle pas le contrôle. Correspond à « atomic level » et « least privilege », et le rôle volontaire du chantier 3 s'y ajoute
  sans reprise.
- **B. Deux contrôles par rôle (`requireAdmin()`, `requireCoach()`) et un filtre sur les requêtes.** Plus rapide, mais on contrôle
  des rôles et non des actions ; le rôle volontaire obligerait à tout repasser. Écartée.
- **C. Row-level security de Postgres.** La plus forte en théorie, mais elle se marie mal avec le pool postgres.js et le `tx` par
  AsyncLocalStorage, et les tâches planifiées et les pages publiques demanderaient des contournements ; risque élevé pour une petite
  équipe. Écartée.

## Ce qui est décidé

### Rôles et permissions

Les identifiants sont ceux du code. « Périmètre » : `own` = les candidates du coach ; `all` = toutes.

| Permission | Ce qu'elle couvre | coach | admin |
|---|---|---|---|
| `candidates.view` | liste, fiche, tableau de bord, photos de candidature, aperçu de son talk | own | all |
| `candidates.follow` | statut, prochain point, notes | own | all |
| `candidates.message` | messagerie, « marquer traité », relancer (email ou WhatsApp) | own | all |
| `candidates.subject` | sujet, pistes, idées générées, envoyer le choix ou le sujet, rouvrir les échanges | own | all |
| `candidates.photos` | retenir, demander, valider une photo de candidature | own | all |
| `talks.prepare` | « Sur le site » : textes, portrait, photos sur scène (ajout, ordre, retrait) | own | all |
| `talks.publish` | publier ou dépublier un talk, le mettre sur l'accueil | — | all |
| `candidates.admit_late` | « Admettre malgré la clôture » | — | all |
| `candidates.assign` | attribuer ou retirer le coach ; voir la file « À attribuer » | — | all |
| `candidates.change_email` | « Corriger son email » | — | all |
| `candidates.delete` | supprimer un dossier | — | all |
| `events.manage` | événements | — | ✓ |
| `articles.manage` | articles, leurs photos, la traduction, l'aperçu d'un article non publié | — | ✓ |
| `emails.view` | journal des emails | — | ✓ |
| `settings.manage` | paramètres, « finaliser les dossiers bloqués » | — | ✓ |
| `domains.manage` | règles de domaines email (spec de la connexion, ligne 162) | — | ✓ |
| `team.view` | page Équipe | — | ✓ |
| `team.invite` | inviter une personne | — | ✓ |
| `team.toggle` | désactiver, réactiver | — | ✓ |
| `roles.assign` | donner ou retirer un rôle | — | ✓ |

Une personne qui a les deux rôles a l'union : le périmètre le plus large l'emporte.

*Décision du rédacteur :* `candidates.change_email` est réservée aux admins (le tableau approuvé rangeait le suivi chez le coach).
Depuis le chantier 1, l'email **est** la clé du dossier : un coach qui le remplacerait par une adresse à lui ouvrirait l'espace de
la candidate et pourrait répondre à sa place. Coût si c'est faux : un coach demande à l'admin de corriger une adresse.

*Décision du rédacteur :* un coach qui modifie « Sur le site » sur un talk **déjà publié** change la page publique tout de suite.
`talks.publish` décide si un talk est en ligne, pas chaque retouche. Coût si c'est faux : une retouche maladroite en ligne avant que
l'admin la voie ; on ajouterait alors une relecture.

L'examen des demandes de coachs (dans le tableau approuvé) arrive avec sa fonction au chantier 3, avec sa permission.

### Qui a quels rôles (base)

- Nouvelle table `team_roles` : `coach_id` (référence `coaches(id)`, suppression en cascade), `role` (`'admin' | 'coach'`, contrainte
  `check`), `granted_at`, `granted_by` (id d'une personne de l'équipe, nul pour la migration et le premier démarrage) ; clé primaire
  (`coach_id`, `role`).
- La table `coaches` garde son nom (le renommer toucherait tout pour rien) ; dans l'interface on parle de l'**équipe**.
- **Migration** : chaque personne existante reçoit `coach` ; chaque personne **active** reçoit aussi `admin`. Personne ne perd un
  droit qu'il a aujourd'hui ; en prod, la propriétaire devient admin + coach. L'admin retire ensuite ce qui est de trop.
- **Premier démarrage** (`ADMIN_EMAIL`, aucune personne en base) : la personne créée reçoit `admin` et `coach`.
- **Se connecter** demande d'être actif **et** d'avoir au moins un rôle. Sinon, même réponse qu'une adresse inconnue : aucun code,
  aucune trace.
- Les rôles sont lus à **chaque requête** avec la session : un rôle retiré vaut tout de suite, sans fermer les sessions.

### Le point de contrôle

Un module (`src/lib/permissions.ts`) porte :
- la liste des permissions et la table rôle → permissions → périmètre, ci-dessus, comme constantes ;
- la lecture de la personne connectée avec ses rôles et ses permissions (une lecture par requête, partagée entre layout et page) ;
- un contrôle de permission simple (pages et actions sans candidate) : pas de session → page de connexion (comme aujourd'hui) ;
  permission absente → introuvable ;
- un contrôle de permission **sur une candidate** : même chose, plus le périmètre ; hors périmètre ou inexistante → introuvable, sans
  distinction ;
- le **périmètre** d'une permission pour les listes : « toutes » ou « celles du coach n° x », que les requêtes de liste et de compte
  appliquent (liste des candidates, tableau de bord, compteur « à traiter », réponses à traiter, notifications récentes).

`requireCoach()` et `getSessionCoach()` disparaissent : plus rien ne peut se contenter de « est connecté ». Les usages actuels
passent au contrôle :
- les **37 actions** de `src/app/admin/actions.ts` (sauf `loginAction`, `verifyCodeAction`, `logoutAction`, qui restent ouvertes) ;
- les **pages** de `src/app/admin/(panel)/` et leur layout ;
- `api/admin/talks/[id]/photos` (`talks.prepare` sur la candidate du talk), `api/admin/articles/[id]/photos` (`articles.manage`) ;
- `api/photos/[id]` : la candidate propriétaire (inchangé) **ou** `candidates.view` sur la candidate de la photo ;
- `api/talk-photos/[id]` : public si le talk est publié, sinon `candidates.view` sur sa candidate ;
- `api/article-photos/[id]` et `articles/[slug]` (aperçu d'un article non publié) : `articles.manage`.

`saveTalkAction` reçoit dans le même formulaire les textes et les cases « publié » et « sur l'accueil » : sans `talks.publish`, ces
deux cases sont **ignorées par le serveur** (on garde la valeur en base) et ne s'affichent pas. `followUpAction` porte statut, date
**et** coach : le changement de coach demande `candidates.assign`, le reste `candidates.follow` ; un coach qui enverrait quand même
un `coach_id` ne change rien.

### Le test qui garde

Un test échoue si :
- une fonction exportée d'un fichier `'use server'` de l'admin, une page ou un layout de `src/app/admin/(panel)/`, ou un gestionnaire
  d'une route d'API réservée à l'équipe n'appelle pas le contrôle **avant** tout accès aux données (liste d'exceptions explicite et
  courte : connexion, code, déconnexion ; routes candidates et publiques nommées) ;
- une permission de la liste n'est utilisée nulle part, ou une permission utilisée n'est pas dans la liste.

Et des tests de comportement, sur une vraie base : pour chaque permission réservée aux admins, un coach est refusé (introuvable) ;
pour chaque permission sur une candidate, un coach réussit sur la sienne et obtient « introuvable » sur celle d'un autre, sans que
rien ne soit écrit ; les listes et les comptes d'un coach ne contiennent que ses candidates ; un admin + coach voit tout.

### Attribution

- Une nouvelle candidate naît **sans coach** (`coach_id` nul).
- Liste des candidates : un filtre **« À attribuer »**, visible avec `candidates.assign`, et leur nombre sur le tableau de bord de
  l'admin.
- Sur la fiche, la carte « Suivi » montre le choix du coach seulement avec `candidates.assign`. On ne peut choisir qu'une personne
  **active** qui a le rôle `coach`.
- À l'attribution, la personne choisie reçoit un email « Une candidate t'a été confiée » (nom, lien vers la fiche), sauf si elle
  s'attribue la candidate elle-même. Le journal des emails le range sous « Coach · candidate confiée ».
- Une personne **désactivée**, ou qui **perd le rôle coach** : ses candidates reviennent « à attribuer » (`coach_id` nul), dans la
  même transaction.
- Un admin + coach voit toutes les candidates, avec un filtre **« Mes candidates »**.

### Notifications aux coachs

`coachRecipients` (`src/lib/diagnostic.ts:269`) décide de tous les emails de l'équipe sur une candidate (nouvel intérêt, message,
réponse à une proposition, récapitulatif des relances) :
- candidate attribuée à une personne active qui a le rôle coach → cette personne ;
- sinon (à attribuer) → **tous les admins actifs** ;
- dans les deux cas, plus les adresses du réglage `notification_email` (réglage d'admin, inchangé).

Le récapitulatif des relances, groupé par destinataire, ne liste donc à un coach que ses candidates.

### Page Équipe

- Réservée à `team.view`. Pour chaque personne : nom, email, actif ou non, **rôles** (cases admin et coach), nombre de candidates.
- Inviter (`team.invite`) : nom, email, WhatsApp et rôles (coach coché par défaut). L'invitation part comme aujourd'hui.
- Changer les rôles (`roles.assign`) : refusé s'il retirerait le rôle admin au **dernier admin actif** ; refusé aussi s'il laisserait
  une personne active sans aucun rôle (la désactiver à la place).
- Désactiver (`team.toggle`) : refusé sur soi-même (comme aujourd'hui) et sur le dernier admin actif.
- Le menu de l'admin n'affiche que les entrées que la personne peut ouvrir.

### Textes

- Les textes de l'admin qui désignent un coach sont neutres (« Inviter une personne », « coach » sans article genré quand on peut).
- **Décision de la propriétaire :** les textes vus par les candidates (pages, emails, FR et EN) qui parlent de « ta coach » /
  « your coach » disent **« l'équipe SheSpeaks » / « the SheSpeaks team »**, partout, que la candidate ait un coach ou non. Exemples :
  « L'équipe SheSpeaks t'a écrit », « L'équipe SheSpeaks attend ton choix de sujet ». Environ 26 textes dans `src/lib/i18n.ts` et
  `src/lib/mail.ts`. Aucun ne parle d'IA (`tests/ai-topics.test.ts` reste vert). Le prénom du coach n'apparaît pas côté candidate.

### Talks à publier

**Décision de la propriétaire :** le tableau de bord des personnes qui ont `talks.publish` montre une liste **« Talks à publier »** :
les talks dont « Sur le site » a été enregistré mais qui ne sont pas publiés, avec le nom de la candidate, le coach et la date du
dernier enregistrement, et un lien vers l'onglet « Sur le site » de la fiche. Pas d'email. Liste vide → la section ne s'affiche pas.

### Fuites et renvois à corriger au passage

*Décisions du rédacteur, après relecture :*
- L'email récapitulatif des relances cite aujourd'hui le nombre de propositions relancées **sur toutes les candidates**
  (`report.proposalReminders`, `src/lib/reminders.ts`). Il est compté **par destinataire**, sur ses candidates seulement.
- Les messages et liens de l'admin qui renvoient vers une page que la personne ne peut pas ouvrir (« détail dans la page Emails » dans
  `remindNowAction`, « Gérer les événements » sur le tableau de bord, etc.) sont reformulés ou cachés selon ses permissions.
- La file « À attribuer » suit la règle déjà en place des listes : seuls les dossiers qui ont un nom y figurent.
- Une route d'API de l'équipe appelée sans session répond comme aujourd'hui (403 JSON pour les envois de photos), avec permission
  absente ou hors périmètre → 404.
- Les vérifications « dernier admin actif » se font sous verrou, dans la transaction qui change le rôle ou désactive.

## Laissé au constructeur

- La forme exacte du module de permissions, de la lecture de session et du test qui garde (analyse du source ou enregistrement des
  points d'entrée), tant que le test échoue sur un point d'entrée sans contrôle.
- La mise en page des rôles sur la page Équipe et du filtre « À attribuer ».
- Le texte de l'email « Une candidate t'a été confiée ».
- Le découpage de la migration (une seule suffit a priori).
