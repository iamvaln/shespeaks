# Connexion par email et code, pour tout le monde — conception

Date : 2026-12-12. Premier de quatre chantiers, dans cet ordre : (1) connexion par code, (2) rôles et permissions, (3) recrutement des
coachs et des volontaires, (4) espace des anciennes speakers. Ce document ne couvre que le premier.

## Intention

L'espace d'une candidate est un espace personnel. Aujourd'hui il s'ouvre avec une clé permanente : 24 octets aléatoires, stockés **en
clair** dans `candidates.token`, posés dans le cookie `ss_token` pour 180 jours, et mis dans chaque email sous la forme
`/reprendre/<token>`. Ce lien n'expire jamais et ne change jamais : un email transféré, un ordinateur partagé, une copie de la base ou
une sauvegarde suffisent à ouvrir n'importe quel espace. La propriétaire du programme ne l'accepte pas.

Ce qu'elle veut : un espace personnel s'ouvre avec **l'email et un code à usage unique**, et donne une session **limitée à son
périmètre**, qui **expire** (une semaine sans activité, un mois au plus). Rien de secret n'est stocké en clair ni mis dans un lien.
Les coachs passent au même mécanisme : un seul circuit à tester et à surveiller.

Elle veut aussi que les formulaires refusent les **emails jetables**, et pouvoir **bloquer elle-même des domaines**.

## Objectifs

1. **Une seule façon de se connecter**, candidates comme coachs : l'email, puis un code de 6 chiffres reçu par email, valable
   **10 minutes**, à usage unique. Le lien de connexion des coachs (`/admin/verify?token=`) disparaît.
2. **Des sessions gardées côté serveur.** Après le bon code, le serveur tire une clé aléatoire (au moins 32 octets), la met dans un
   cookie `httpOnly`, `Secure`, `SameSite=Lax`, et ne garde en base que son empreinte (SHA-256). La session dit ce qu'elle ouvre :
   une candidate et **un** dossier, ou une coach. Elle expire **7 jours après la dernière activité** et **30 jours après sa création**,
   au premier des deux termes. Elle est fermée à la déconnexion ; toutes les sessions d'une coach sont fermées quand elle est désactivée.
3. **Le formulaire de candidature vérifie l'email à la fin du premier écran.** La visiteuse remplit « Ton profil » comme aujourd'hui ;
   en enregistrant, elle reçoit un code ; une fois le code tapé, son dossier est créé (ou retrouvé, voir plus bas) et sa session
   ouverte, puis elle continue le formulaire dans le même onglet.
4. **Plus aucun secret dans un lien.** Tous les emails qui portent aujourd'hui `/reprendre/<token>` renvoient vers la page de
   connexion. Le message WhatsApp « Relancer sur WhatsApp » aussi. L'ancienne route `/reprendre/<token>` répond par une redirection vers
   la page de connexion, avec un mot qui explique de se connecter avec son email ; elle n'ouvre plus rien.
5. **Les clés en clair disparaissent de la base** : `candidates.token` est supprimée (après que plus rien ne la lit). Les anciennes
   clés qui restent dans les sauvegardes et dans `email_log.body_text` deviennent inertes, puisque plus aucune route ne les accepte.
6. **Un bouton « Me déconnecter »** dans l'espace candidate (le bouton coach existe déjà).
7. **Emails jetables refusés** sur les formulaires publics (candidature aujourd'hui ; coach et volontaire au chantier 3) et au
   changement d'email : une liste de domaines jetables rangée dans le code, plus une liste gérée par l'admin (voir « Domaines »).
8. **Limites de débit** conservées et appliquées au nouveau circuit, **par IP et par email**, y compris pour les coachs. Vérifier que
   l'IP lue ne peut pas être forgée par le visiteur (voir « Adresse IP »).

9. **Email vérifié, avec sa date.** Une colonne `candidates.email_verified_at` (et l'équivalent pour les coachs) est remplie la
   première fois qu'un code tapé prouve que la personne lit cette boîte. Elle est remise à vide quand l'adresse change, jusqu'au code
   suivant. La fiche admin l'affiche (« Email vérifié le … » ou « Email non vérifié »).
10. **Reprise des dossiers existants** (décidé par la propriétaire, 2026-12-12) : les dossiers où la candidate a déjà répondu dans
    l'application sont marqués vérifiés à la date de sa **première réponse** (le plus ancien de `proposals.answered_at` et des
    `messages` d'auteur `candidate`) ; ces réponses passaient par le lien reçu par email. Vérifié en prod le 2026-12-12 : 12 dossiers
    sur 15 ont cette preuve (le plus ancien le 2026-10-12) ; 3 n'en ont pas (un formulaire non terminé, deux « diagnostic reçu » sans
    réponse) et restent non vérifiés jusqu'à leur première connexion par code.
11. **Masquer les codes dans le journal des emails.** La page admin « Emails » montre aujourd'hui les codes des candidates en clair
    (objet « Ton code SheSpeaks : 123456 » et corps ; `maillog.ts` ne masque que le lien coach). Tous les codes, candidates et coachs,
    y sont masqués, à l'enregistrement dans `email_log` (pas seulement à l'affichage).
12. **Secours quand l'email n'arrive plus** (cas rares : elle n'a plus accès à sa boîte, ou celle-ci filtre nos emails ; une adresse
    mal tapée n'est plus possible puisque chaque dossier est vérifié à sa création) : l'admin corrige l'adresse sur la fiche, ce qui
    remet `email_verified_at` à vide ; la candidate demande un code, qui part à la nouvelle adresse, et le tape. Le bouton « Envoyer son
    lien d'accès sur WhatsApp » de la fiche (`candidates/[id]/page.tsx`) devient un message sans secret : « connecte-toi sur … avec ton
    email ». **Aucun code n'est créé ni montré par l'admin.**

## Non-objectifs

- Les rôles et permissions (chantier 2). Dans ce chantier, une session coach donne les mêmes droits qu'aujourd'hui.
- Un mot de passe, une double authentification, une connexion par Google : non.
- Une liste « mes appareils connectés » ou un bouton admin « fermer ses sessions » : non (les sessions expirent d'elles-mêmes).
- Stocker les codes autrement qu'aujourd'hui : ils sont déjà en HMAC avec le secret de l'application.

## Anti-objectifs (ce qui serait un échec même si ça marche)

- Une candidate qui perd ses réponses parce qu'on lui demande le code : le premier écran rempli doit survivre à l'attente du code
  (onglet rafraîchi, code demandé à nouveau).
- Une réponse qui dit si un email a un dossier ou un compte coach (« aucun compte avec cet email ») : la page répond pareil dans tous
  les cas, comme `/acces` aujourd'hui.
- Un secret, même temporaire, dans une URL ou dans un email autre que le code lui-même.
- Une candidate déjà accompagnée qui ne peut plus se connecter parce que son domaine a été bloqué après coup.
- Un refus d'email jetable qui dit « ton domaine est sur une liste noire » : le message reste neutre.

## Décisions prises avec la propriétaire

- **Code plutôt que lien**, pour tout le monde (2026-12-12). Raisons : le code se tape dans le même onglet au milieu du formulaire
  (un lien ouvrirait la session sur l'appareil où l'on lit l'email) ; le circuit code existe déjà pour les candidates (`/acces`,
  `resume_codes`, limites) ; les antivirus de messagerie qui ouvrent les liens ne consomment pas un code ; un seul mécanisme.
- **Code demandé à la fin du premier écran** du formulaire, pas avant.
- **Durées** : 7 jours sans activité, 30 jours au plus.
- **Domaines bloqués** : liste publique de domaines jetables dans le code + liste admin, avec exceptions ; la connexion d'un dossier
  existant n'est pas bloquée, ces dossiers sont signalés dans l'admin.
- **Rôle de coach ouvert aux hommes** (concerne le chantier 3, noté ici pour les textes de connexion coach : écriture neutre).

## Approches considérées

1. **Sessions gardées côté serveur (retenue).** Une table de sessions, un cookie qui porte une clé aléatoire, l'empreinte en base.
   Révocable à tout moment, expiration glissante et absolue faciles, même mécanisme pour candidates et coachs.
2. **Cookie signé autosuffisant** (le modèle coach actuel : `id.exp.signature`, 14 jours). Écartée : impossible de fermer une session
   avant sa date de fin, pas d'expiration glissante sans réécrire le cookie à chaque requête.
3. **Bibliothèque de connexion** (Auth.js et semblables). Écartée : bâtie autour du lien magique, dépendance de plus, et l'application a
   déjà codes, limites et emails.

## Comment ça marche

### Sessions

- Table `sessions` : `id`, `token_hash` (unique), `subject` (`candidate` | `coach`), `candidate_id` ou `coach_id` (une seule des
  deux renseignée, clés étrangères `on delete cascade`), `created_at`, `last_seen_at`, `expires_at` (création + 30 jours),
  `revoked_at`. Une session est valide si non révoquée, `expires_at` dans le futur et `last_seen_at` + 7 jours dans le futur.
- `last_seen_at` est mis à jour au plus une fois par heure par session (pas une écriture par requête).
- Deux cookies distincts, comme aujourd'hui : un pour l'espace candidate, un pour l'espace coach (une coach qui teste le formulaire ne
  perd pas sa session coach). Préfixe `__Host-` en production.
- À la connexion, la session précédente du même navigateur (même cookie) est révoquée.
- Les sessions expirées ou révoquées sont purgées par le cron existant (`/api/cron/reminders` ou une tâche voisine), après 30 jours.
- Partout où le code lit aujourd'hui le cookie `ss_token` (`getCandidateFromCookie`, une vingtaine de fichiers : formulaire, `/plan`,
  routes `espace/*`, `diag/*`, `photos/[id]`, actions publiques) ou le cookie coach (`getSessionCoach`), il passe par la session.

### Codes

- On garde `resume_codes` (HMAC avec le secret, 5 essais, usage unique) pour les candidates, en passant la durée de 15 à **10
  minutes**, et on crée l'équivalent pour les coachs (ou on généralise la table avec un sujet ; au choix du constructeur).
- Un nouveau code annule le précédent du même sujet.
- La page de connexion candidate reste `/acces` (email → code). La page coach reste `/admin/login` (email → code) ;
  `/admin/verify` disparaît.
- Les emails de code ne contiennent plus que le code (plus de liste de liens personnels).

### Formulaire de candidature, premier écran

- À l'enregistrement de « Ton profil » par une visiteuse sans session, les réponses sont gardées en attente (côté serveur, liées à un
  cookie d'attente court, ou côté navigateur ; au choix du constructeur, tant que le premier anti-objectif est tenu), et un code part à
  l'email saisi. Les vérifications actuelles s'appliquent avant l'envoi : format, domaine qui reçoit du courrier (en prod), téléphone,
  limites `create:ip` et `create:email`, et maintenant les domaines bloqués.
- Code bon → si la boîte mail (règle `mailboxKey`) a déjà un dossier **non terminé**, le code ouvre ce dossier et les réponses du
  premier écran le mettent à jour ; si elle n'a **aucun** dossier, un nouveau dossier est créé avec ces réponses. Si elle n'a que des
  dossiers **terminés**, rien n'est créé automatiquement : comme aujourd'hui (`resume_needed` / `canStartNew` et le bouton « Commencer
  un nouveau parcours (pour un autre événement) »), elle choisit entre ouvrir un dossier existant et en commencer un nouveau
  *(décision du rédacteur : on garde le comportement actuel, pour qu'une ancienne candidate venue voir son plan ne crée pas un doublon
  qui déclencherait une assignation et des emails)*. Le premier écran n'est enregistré qu'à ce moment-là.
- Une candidate qui a une session et revient sur « Ton profil » pour changer son email : nouveau code à la **nouvelle** adresse avant
  que le changement ne soit enregistré (les limites `change:*` restent).
- Les écrans suivants exigent une session ; sans session, retour à `/acces`.

### Plusieurs dossiers

Une même boîte mail peut avoir plusieurs dossiers (une candidature par événement). Après le code sur `/acces` : un seul dossier →
il s'ouvre ; plusieurs → un écran de choix (événement et date de chaque dossier), puis la session s'ouvre sur celui choisi. Une session
porte un seul dossier ; en changer passe par cet écran (lien « Changer de dossier » dans l'espace, sans nouveau code tant que la session
est valide, mais seulement vers un dossier de la même boîte mail).

### Liens dans les emails et WhatsApp

À remplacer par `${appUrl()}/acces` (sans paramètre secret ; l'email peut y être prérempli, à condition de ne pas le mettre dans l'URL —
au constructeur de choisir, sinon pas de préremplissage) : `diagnostic.ts` (confirmation, début de formulaire), `reminders.ts` (trois
emails), `messages.ts` (« Ta coach t'a écrit »), `proposals-mailer.ts`, `calendar-reminders.ts`, `access.ts`, et le message WhatsApp
de relance (`finishFormWhatsApp`). Les textes qui parlent de « ton lien personnel » (`i18n.ts`, `mail.ts`, `questions.ts`) sont
réécrits : « connecte-toi avec ton email sur … ». L'invitation coach dit de se connecter avec son email sur `/admin/login`.

### Domaines

- **Liste jetable** : la liste publique `disposable-email-domains` (GitHub, domaine public / CC0), copiée dans le dépôt (fichier de
  données) avec un script de mise à jour lancé à la main avant une release. Jamais chargée depuis Internet à l'exécution.
- **Liste admin** : table `email_domain_rules` (`domain`, `kind` = `block` | `allow`, `reason`, `created_by`, `created_at`),
  gérée dans Paramètres. Une règle sur un domaine vaut pour ses sous-domaines. `allow` l'emporte sur la liste jetable et sur `block`
  (exception pour un domaine pris à tort, une université par exemple).
- **Où ça s'applique** : création d'un dossier et changement d'email (et au chantier 3 les formulaires coach et volontaire). **Pas** à
  la connexion d'un dossier ou d'un compte existant.
- **Dossiers existants** dont le domaine devient bloqué : signalés dans l'admin (un repère sur la liste des candidates ou un compteur
  dans Paramètres ; au constructeur), rien d'autre.
- **Message** (FR/EN) : « Utilise une adresse email que tu consultes durablement. » Même message pour jetable et bloqué.
- **Permission** : réservée aux admins au chantier 2. Dans ce chantier, toute coach connectée (aujourd'hui une seule personne).

### Adresse IP

`requestIp` lit `x-real-ip`, puis `x-forwarded-for`. En prod, Traefik est devant l'application. Vérifier que Traefik **écrase**
`X-Real-Ip` venu du client (ou ne garder que ce que Traefik ajoute à `X-Forwarded-For`), et que le port de l'application n'est pas
joignable sans passer par Traefik. Toutes les limites par IP en dépendent.

*Décision du rédacteur :* Traefik est un proxy **partagé** avec d'autres projets du serveur et sa configuration n'est pas dans ce dépôt ;
on ne le modifie pas. La correction se fait **côté application** : ne croire que la dernière entrée de `X-Forwarded-For` (celle que
Traefik ajoute, l'adresse qui s'est connectée à lui) et ignorer `X-Real-Ip` s'il peut venir du client. Preuve : un test unitaire de la
lecture des en-têtes dans la CI, plus une vérification ponctuelle en prod avec un en-tête forgé sur une route sans effet. Risque
restant, noté : les conteneurs des autres projets du même réseau Docker peuvent joindre l'application sans Traefik.

### Mise en prod

- Tout le monde se reconnecte une fois : les cookies `ss_token` et coach actuels ne sont plus lus.
- Les 15 candidates de la première édition ne sont pas prévenues par un email dédié (leur prochain email leur dira comment se
  connecter) ; à confirmer avec la propriétaire au moment de la release si elle veut un mot.
- Migration additive d'abord (tables `sessions`, `email_domain_rules`, codes coach) ; suppression de `candidates.token` dans une
  migration à part, une fois le code qui la lit retiré, et après une sauvegarde.
- La page confidentialité est relue : elle parle de la façon dont on retrouve son espace.

## Laissé au constructeur

Noms exacts de tables, colonnes, fichiers et fonctions ; où garder le premier écran en attente du code ; forme de la table des codes
coach ; emplacement du repère « domaine bloqué » ; purge exacte des sessions ; détails visuels des écrans de code et de choix de
dossier, dans le style existant de `/acces`.
