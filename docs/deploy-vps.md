# SheSpeaks sur le VPS : déployer, surveiller, restaurer, basculer

Ce document est pour l'équipe qui fait tourner l'application. Il décrit ce qui
existe dans le dépôt (`docker-compose.yml`, `Dockerfile`, `ops/`,
`.github/workflows/`). Toutes les commandes se lancent **sur le VPS**
(`ssh deploy-vps`), depuis le dossier de l'environnement, sauf mention
contraire :

| Environnement | Dossier sur le VPS | Fichier d'environnement | `STACK` | Adresse |
|---|---|---|---|---|
| Production | `~/shespeaks` | `.env.production` | `shespeaks` | https://shespeaks.techiesconnect.org |
| Préproduction | `~/shespeaks-preprod` | `.env.preprod` | `shespeaks-preprod` | https://sheleads.techiesconnect.net |

Dans les exemples, `ENV` désigne le fichier d'environnement de l'environnement
visé. Pour la production, ajoutez `--profile prod` (il active `cron` et
`backup`) ; pour la préproduction, ne l'ajoutez pas.

## 1. Vue d'ensemble

### Services de `docker-compose.yml`

Un projet Compose par environnement, nommé par `STACK` (le fichier refuse de se
charger si `STACK` est vide).

| Service | Image | Rôle | Profil |
|---|---|---|---|
| `db` | `postgres:16-alpine` | Base Postgres (volume `pgdata`), réseau `internal` seulement. | toujours |
| `migrate` | `ghcr.io/iamvaln/shespeaks:<tag>` | Une fois par déploiement : vérifie l'environnement (`check-env.mjs --strict`) puis applique les migrations et le seed (`db.mjs setup`). L'application ne démarre que s'il réussit. | toujours |
| `app` | `ghcr.io/iamvaln/shespeaks:<tag>` | Le site (`node server.js`, port 3000). Photos dans le volume `uploads` (`/data/uploads`). Contrôle de santé : `/api/health`. Exposé par Traefik sur `APP_DOMAIN`. | toujours |
| `maintenance` | `nginx:1.27-alpine` | Page d'attente servie sur le même domaine avec une priorité plus basse : Traefik n'y route que lorsque `app` est arrêté ou non sain. | toujours |
| `cron` | `curlimages/curl` | Une fois par jour à `CRON_HOUR_UTC` (7 h UTC par défaut), appelle `POST http://app:3000/api/cron/reminders` avec `CRON_SECRET` (remplace le cron Vercel). | `prod` |
| `backup` | `ghcr.io/iamvaln/shespeaks-backup:<tag>` | Sauvegarde quotidienne de la base et des photos vers Cloudflare R2, plus une sauvegarde au démarrage. | `prod` |

Le réseau `web` est externe (celui de Traefik, partagé avec les autres projets
du VPS) ; `internal` est propre au projet. Les journaux sont limités à 3
fichiers de 10 Mo par service.

### Du code au serveur

| Événement GitHub | Environnement GitHub | Ce qui est déployé | Dossier |
|---|---|---|---|
| Push sur `develop` | `preprod` | images taguées `develop` | `~/shespeaks-preprod` |
| Tag `v*` (ex. `v1.0.0`) | `production` (**approbation manuelle exigée**) | images `shespeaks` et `shespeaks-backup`, taguées `v1.0.0` et `latest` | `~/shespeaks` |

`.github/workflows/deploy.yml` :

1. Le job `images` construit et pousse deux images vers `ghcr.io/iamvaln` :
   `shespeaks` (l'application) et `shespeaks-backup`.
2. Le job `deploy` se connecte en SSH au VPS, puis : `docker login ghcr.io`,
   `git fetch --tags origin` (avec un en-tête d'authentification portant le
   jeton du run, lecture seule), `git checkout --force` du tag ou de
   `origin/develop`, **garde** (le nom de projet que Compose annonce doit être
   `STACK`, sinon arrêt), `docker compose pull` (3 essais),
   `docker compose up -d --remove-orphans`, puis attente de l'état `healthy` de
   `<STACK>-app-1` (90 s au plus). Si l'application n'est pas saine, le run
   échoue et affiche les journaux de `migrate` et `app`.
3. Un seul déploiement à la fois par environnement
   (`concurrency: deploy-production` / `deploy-preprod`, sans annulation) : un
   second push attend la fin du premier.

`.github/workflows/ci.yml` tourne sur chaque PR et sur les pushs vers `develop`
et `main`. Deux jobs : tests complets contre un Postgres jetable (types, tests,
tests base, migrations deux fois, build, smoke) ; et construction des images
Docker (`shespeaks`, `shespeaks-backup`), migrations depuis l'image, démarrage
du conteneur et smoke test contre lui.

Les fichiers d'environnement du VPS ne contiennent **pas** de ligne
`IMAGE_TAG` : `deploy.yml` l'exporte à chaque déploiement.

## 2. Première installation d'un environnement

À faire une fois par environnement. Les étapes marquées **[compte]** demandent
un accès Cloudflare, Vercel, Supabase ou GitHub.

### 2.1 DNS **[compte]**

Dans Cloudflare, créer deux enregistrements `A`, en **DNS only** (nuage gris) :

- zone `techiesconnect.net` : `sheleads` → `77.237.234.91` (preprod) ;
- zone `techiesconnect.org` : `sheleads` → `77.237.234.91` (prod, au plus tard
  avant la bascule : son préflight vérifie que le domaine répond).

Vérifier :

```bash
dig +short shespeaks.techiesconnect.org @1.1.1.1
dig +short sheleads.techiesconnect.net @1.1.1.1
```

Les deux doivent répondre `77.237.234.91`.

### 2.2 Compartiment de sauvegarde **[compte]**

Dans Cloudflare R2, créer le compartiment `shespeaks-backups` et un jeton API
limité à ce compartiment (lecture et écriture d'objets). Noter l'identifiant de
compte, la clé d'accès et la clé secrète.

### 2.3 Valeurs à relever **[compte]**

- Vercel (Settings, Environment Variables, Production) : `SESSION_SECRET`,
  `CRON_SECRET`, `RESEND_API_KEY`, `MAIL_FROM`, `MAIL_REPLY_TO`,
  `ANTHROPIC_API_KEY`, `ADMIN_EMAIL`, `ADMIN_NAME`.
- Supabase : la chaîne de connexion du pooler **en mode session** (port 5432),
  `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. Elles ne servent qu'à la bascule
  (section 6).

### 2.4 Dossiers sur le VPS

Le dépôt doit être cloné en **HTTPS** : le déploiement fait son `git fetch` avec
un jeton dans un en-tête, ce qui ne marche pas avec un `origin` en SSH.

```bash
ssh deploy-vps 'for d in shespeaks shespeaks-preprod; do [ -d ~/$d ] || git clone https://github.com/iamvaln/shespeaks.git ~/$d; done'
ssh deploy-vps 'git -C ~/shespeaks remote get-url origin; git -C ~/shespeaks-preprod remote get-url origin'
```

Les deux adresses doivent commencer par `https://`. Si le dépôt est privé et
que le clone demande des identifiants, cloner avec un jeton en lecture, puis
retirer le jeton de l'adresse :
`git remote set-url origin https://github.com/iamvaln/shespeaks.git`.

### 2.5 Fichiers d'environnement

Depuis votre poste, dans le dépôt (le fichier modèle n'existe sur le VPS
qu'après la fusion de la branche) :

```bash
scp .env.compose.example deploy-vps:shespeaks/.env.production
scp .env.compose.example deploy-vps:shespeaks-preprod/.env.preprod
ssh deploy-vps 'chmod 600 ~/shespeaks/.env.production ~/shespeaks-preprod/.env.preprod'
ssh deploy-vps 'sed -i "/^IMAGE_TAG=/d" ~/shespeaks/.env.production ~/shespeaks-preprod/.env.preprod'
```

La dernière commande retire `IMAGE_TAG=local`, réservé aux essais en local.

Puis éditer chaque fichier sur le VPS (`ssh deploy-vps`, `nano
~/shespeaks/.env.production`). Générer les secrets sur le VPS :

```bash
openssl rand -hex 24   # POSTGRES_PASSWORD
openssl rand -hex 32   # SESSION_SECRET, CRON_SECRET (préproduction)
```

**Production** (`~/shespeaks/.env.production`) :

```
STACK=shespeaks
DEPLOY_ENV=production
APP_DOMAIN=shespeaks.techiesconnect.org
APP_URL=https://shespeaks.techiesconnect.org
POSTGRES_PASSWORD=<openssl rand -hex 24>
SESSION_SECRET=<la valeur de Vercel, inchangée>
CRON_SECRET=<la valeur de Vercel>
ADMIN_EMAIL=…            # valeurs de Vercel
ADMIN_NAME=…
RESEND_API_KEY=…
MAIL_FROM=…
MAIL_REPLY_TO=…
ANTHROPIC_API_KEY=…
BACKUP_R2_ACCOUNT_ID=…   # valeurs R2 (2.2)
BACKUP_R2_BUCKET=shespeaks-backups
R2_ACCESS_KEY_ID=…
R2_SECRET_ACCESS_KEY=…
```

**Préproduction** (`~/shespeaks-preprod/.env.preprod`) :

```
STACK=shespeaks-preprod
DEPLOY_ENV=preprod
APP_DOMAIN=sheleads.techiesconnect.net
APP_URL=https://sheleads.techiesconnect.net
POSTGRES_PASSWORD=<openssl rand -hex 24>
SESSION_SECRET=<neuf : openssl rand -hex 32>
CRON_SECRET=<neuf : openssl rand -hex 32>
ADMIN_EMAIL=…
ADMIN_NAME=…
RESEND_API_KEY=
ANTHROPIC_API_KEY=
```

Règles à ne pas rater (détail section 3) :

- `STACK` doit être exact dans chaque fichier : les garde-fous du déploiement et
  de la bascule comparent le projet Compose à `STACK` et s'arrêtent s'ils
  diffèrent.
- `POSTGRES_PASSWORD` en **hexadécimal** uniquement : il est inséré tel quel
  dans une URL de connexion.
- `APP_URL` ne doit pas être `localhost` : le serveur refuse de démarrer.
- Pas de ligne `IMAGE_TAG`.
- La préproduction n'envoie **aucun vrai mail** (`RESEND_API_KEY` vide) : les
  mails restent consultables dans l'espace coach, page Emails, et les codes de
  connexion s'affichent dans `docker logs`. La production, elle, refuse de
  démarrer sans `RESEND_API_KEY`. Elle ne lance
  pas non plus le cron (le profil `prod` n'y est pas activé), donc aucune
  relance automatique.

### 2.6 Clé de déploiement et secrets GitHub **[compte]**

Depuis votre poste :

```bash
ssh-keygen -t ed25519 -f ~/.ssh/shespeaks_deploy -C "github-actions-shespeaks" -N ""
ssh deploy-vps 'cat >> ~/.ssh/authorized_keys' < ~/.ssh/shespeaks_deploy.pub
gh secret set VPS_SSH_KEY < ~/.ssh/shespeaks_deploy
gh secret set VPS_HOST --body 77.237.234.91
gh secret set VPS_USER --body deploy
```

Dans GitHub (Settings, Environments), créer les environnements `preprod` et
`production`. Sur `production`, activer **Required reviewers** : chaque
déploiement de production attend une approbation manuelle.

### 2.7 Premier déploiement

Rien ne démarre avant que les images existent. Fusionner la PR
`feat/migration-vps` dans `develop`, puis suivre le run :

```bash
gh run list --workflow Deploy --limit 1
gh run watch <id> --exit-status
gh run view <id> --json conclusion
curl -s https://sheleads.techiesconnect.net/api/health
```

Attendu : conclusion `success` et `{"ok":true}`.

Pour la production, créer un tag, puis approuver le déploiement dans GitHub
(onglet Actions, le run Deploy, bouton Review deployments) :

```bash
git tag v1.0.0
git push origin v1.0.0
```

Une production fraîchement installée ne contient que le seed : les données
arrivent par la bascule (section 6), qui exige que cette pile tourne déjà.

## 3. Variables

Fichier modèle : `.env.compose.example`. Aucune valeur entre guillemets.

| Variable | Rôle | D'où vient la valeur |
|---|---|---|
| `STACK` | Nom du projet Compose (préfixe des conteneurs, volumes, réseaux et routes Traefik). `shespeaks` ou `shespeaks-preprod`. Les garde-fous de `deploy.yml` et de `ops/cutover-remote.sh` s'arrêtent si le projet annoncé diffère. | Fixe. |
| `DEPLOY_ENV` | `production` ou `preprod`. | Fixe. |
| `APP_DOMAIN` | Domaine routé par Traefik. | DNS (2.1). |
| `APP_URL` | URL publique, utilisée dans les liens des mails. Pas de `localhost` (le serveur refuse de démarrer). | `https://` + `APP_DOMAIN`. |
| `IMAGE_TAG` | Tag des images. **Absent des fichiers du VPS** : `deploy.yml` l'exporte. `IMAGE_TAG=local` du modèle est réservé aux essais en local (`docker-compose.local.yml`). | Le déploiement. |
| `POSTGRES_PASSWORD` | Mot de passe de l'utilisateur `shespeaks`. **Hexadécimal seulement** (inséré dans une URL). | `openssl rand -hex 24`, généré sur le VPS. |
| `SESSION_SECRET` | Signe les sessions des coachs **et** sert de clé aux compteurs de la table `rate_limit_hits`. | Production : **la valeur de Vercel, inchangée**. Préproduction : neuve. |
| `CRON_SECRET` | Jeton Bearer de `/api/cron/reminders`. | Production : valeur de Vercel. Préproduction : neuve. |
| `ADMIN_EMAIL`, `ADMIN_NAME` | Premier coach, créé par le seed. | Vercel. |
| `RESEND_API_KEY` | Envoi des mails. **Vide = rien n'est envoyé**, les mails restent dans l'espace coach, page Emails, et le serveur écrit leur contenu (codes de connexion compris) dans ses journaux. **Obligatoire hors préproduction** : sans elle, une version de production refuse de démarrer et n'écrit jamais le contenu d'un email dans ses journaux, sauf si elle se déclare préproduction (`DEPLOY_ENV=preprod`, comme la préprod et la CI). Un `DEPLOY_ENV` absent ou mal écrit compte comme la production. | Vercel (production) ; vide en préproduction. |
| `MAIL_FROM`, `MAIL_REPLY_TO` | Expéditeur (obligatoire et valide si `RESEND_API_KEY` est renseignée) et adresse de réponse. | Vercel. |
| `ANTHROPIC_API_KEY` | Suggestions de titres par Claude. Vide = le bouton « Suggérer avec Claude » n'apparaît pas. | Vercel (production) ; vide en préproduction. |
| `OPENAI_API_KEY` | Second fournisseur, facultatif : bouton « Suggérer avec OpenAI » (même consigne, mêmes contrôles). Vide = pas de bouton. | platform.openai.com (clé `sk-…`) ; vide en préproduction. |
| `OPENAI_MODEL` | Modèle OpenAI utilisé. Vide = `gpt-5.5`. Changer de modèle : modifier la variable puis `dcprod up -d app`. | Facultatif. |
| `VIGIE_URL`, `VIGIE_API_KEY` | Service Vigie, qui vérifie l'e-mail, le téléphone, l'IP et le nom saisis par les candidates. **Obligatoires** dans toute exécution de production, quel que soit `DEPLOY_ENV` (préprod comprise) : le serveur refuse de démarrer sans elles ; de même sur Vercel (`VERCEL_ENV=production`, et les déploiements Preview). À renseigner ensemble ; `VIGIE_URL` en `https://`. Vides en développement local = intégration désactivée ; la CI les pointe vers `https://127.0.0.1:9`, qui refuse aussitôt (le parcours sans Vigie est ainsi testé). | Vigie. À poser dans `~/shespeaks/.env.production` et `~/shespeaks-preprod/.env.preprod`. |
| `BACKUP_R2_ACCOUNT_ID`, `BACKUP_R2_BUCKET` | Compte et compartiment R2 des sauvegardes. | Cloudflare (2.2). Production seulement. |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Jeton R2 (transmis au conteneur `backup` sous les noms `AWS_*`). | Cloudflare (2.2). Production seulement. |

Le parcours de propositions (migration `0012_proposals.sql`) n'ajoute **aucune variable** : la migration passe par le service `migrate` existant (`scripts/db.mjs setup`) et le rappel de 48 h par la tâche cron des relances.

Variables facultatives, absentes du modèle (valeurs par défaut du compose) :

| Variable | Défaut | Rôle |
|---|---|---|
| `CRON_HOUR_UTC` | `7` | Heure (UTC) de l'envoi des relances. |
| `BACKUP_SCHEDULE_HOUR_UTC` | `2` | Heure (UTC) de la sauvegarde quotidienne. |
| `BACKUP_RETENTION_DAYS` | `14` | Les sauvegardes plus anciennes sont supprimées, sauf celles du dimanche, gardées 8 semaines. |
| `CERT_RESOLVER` | `le` | Résolveur de certificats de Traefik. |
| `REGISTRY` | `ghcr.io/iamvaln` | Registre des images. |

### SESSION_SECRET : ne pas le changer en production

La production reprend le `SESSION_SECRET` de Vercel. Changer sa valeur
déconnecte tous les coachs et rend illisibles les compteurs de la table
`rate_limit_hits`, copiée telle quelle lors de la bascule (leurs clés sont des
empreintes calculées avec ce secret). Ne le régénérer que volontairement.

### Modifier une variable

Éditer le fichier, puis recréer les conteneurs **avec le tag en cours**. Sans
`IMAGE_TAG`, Compose prend `latest` : en production c'est le dernier tag `v*`
(pas forcément la version qui tourne), et en préproduction ce tag n'existe pas
(les images y sont taguées `develop`). Le tag se donne **sur la commande
seulement**, jamais par `export` : une variable exportée l'emporte sur le
fichier d'environnement et fuirait vers la commande suivante de la même session
(par exemple sur l'autre environnement).

Pour ne pas retaper la lecture du tag, définir cette fonction au début de la
session (production) ; les commandes des sections 4 et 5 qui lancent des
images l'utilisent :

```bash
cd ~/shespeaks
dcprod() { IMAGE_TAG=$(docker inspect -f '{{.Config.Image}}' shespeaks-app-1 | sed 's/.*://') docker compose --env-file .env.production --profile prod "$@"; }
dcprod up -d
```

Pour la préproduction : dossier `~/shespeaks-preprod`, conteneur
`shespeaks-preprod-app-1`, fichier `.env.preprod`, sans `--profile prod`
(fonction `dcpreprod` à définir de la même façon).

## 4. Diagnostics

Production, depuis `~/shespeaks` (préproduction : `.env.preprod`, sans
`--profile prod`)  ; la fonction `dcprod` est définie en section 3 et
n'est nécessaire que pour les commandes qui lancent une image) :

```bash
# état des services
docker compose --env-file .env.production --profile prod ps

# journaux
docker compose --env-file .env.production logs --tail 200 app
docker compose --env-file .env.production logs --tail 200 migrate
docker compose --env-file .env.production --profile prod logs --tail 200 cron
docker compose --env-file .env.production --profile prod logs --tail 200 backup

# santé de l'application
curl -s https://shespeaks.techiesconnect.org/api/health

# console SQL (lecture seule par convention : ne pas modifier la base à la main)
docker compose --env-file .env.production exec db psql -U shespeaks -d shespeaks
```

Si `app` n'est pas sain, le site affiche la page d'attente (`maintenance`) ;
chercher la cause dans `logs app` et `logs migrate` (un `migrate` en échec
empêche `app` de démarrer).

### Relancer les relances à la main

Même appel que celui du service `cron`, sans attendre l'heure prévue (les
relances sont idempotentes : chaque candidate est réservée avant l'envoi) :

```bash
dcprod run --rm --entrypoint sh cron \
  -c 'curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" http://app:3000/api/cron/reminders'
```

Le journal du cron affiche `[cron] … ok` ou `FAILED` après chaque passage quotidien.

### Revenir à une version précédente

Relancer le run Deploy de la version voulue dans GitHub (onglet Actions), ou, à
la main :

```bash
IMAGE_TAG=v1.0.0 docker compose --env-file .env.production --profile prod pull
IMAGE_TAG=v1.0.0 docker compose --env-file .env.production --profile prod up -d
```

Les migrations ne reculent jamais : une version plus ancienne doit pouvoir
fonctionner avec le schéma actuel (d'où la règle « ajouter d'abord, retirer
dans une migration ultérieure »).

## 5. Sauvegardes et restauration

Le service `backup` (production seulement) :

- fait une sauvegarde au démarrage du conteneur, puis une par jour à
  `BACKUP_SCHEDULE_HOUR_UTC` ;
- envoie vers `s3://<BACKUP_R2_BUCKET>/backups/` : `shespeaks-<horodatage>.sql.gz`
  (dump complet de la base) et `shespeaks-uploads-<horodatage>.tar.gz` (photos) ;
- supprime ce qui dépasse `BACKUP_RETENTION_DAYS` (les sauvegardes du dimanche
  restent 8 semaines).

Un échec est écrit dans `logs backup` (`FAILED`) : à surveiller, par exemple
après un changement de jeton R2.

Le conteneur accepte les modes `backup`, `restore`, `restore-uploads`, `list`
et `shell`. Depuis `~/shespeaks`, avec la fonction `dcprod` de la section 3
(elle donne à Compose le tag de l'image qui tourne, sans quoi l'image
`backup` à tirer est introuvable dans une session neuve) :

```bash
# lister le contenu du compartiment (sert aussi à vérifier les identifiants R2)
dcprod run --rm backup list

# sauvegarde immédiate
dcprod run --rm backup backup

# un shell dans l'image de sauvegarde
dcprod run --rm backup shell
```

### Restaurer la base

Le dump contient `DROP … IF EXISTS` : **les tables existantes sont supprimées
et recréées**, tout ce qui a été écrit depuis la sauvegarde est perdu. La
commande demande de retaper le nom de la base (`shespeaks`).

```bash
dcprod stop app
dcprod run --rm backup restore latest
dcprod start app
```

`latest` désigne la sauvegarde de base la plus récente ; on peut aussi passer
un nom lu avec `list` (`restore shespeaks-20260604T020001Z.sql.gz`).

### Restaurer les photos

Les fichiers de l'archive sont ajoutés ou écrasés, jamais supprimés.

```bash
dcprod run --rm backup restore-uploads latest
```

Contrôler de temps en temps que `backup list` montre une sauvegarde de moins
de 24 h. Le service `backup` n'existe qu'en production : la préproduction n'est
pas sauvegardée.

## 6. Bascule depuis Vercel et Supabase

Script : `ops/cutover.sh`, lancé **depuis votre poste** (il pilote le VPS par
`ssh deploy-vps`, et utilise `dig` et `curl` en local). Les étapes sur le VPS
sont dans `ops/cutover-remote.sh`. Aucune écriture n'est faite dans Supabase :
c'est ce qui rend la marche arrière possible.

### Avant

1. La pile de production tourne (premier déploiement par tag, 2.7) et ne
   contient que le seed. Le DNS de `shespeaks.techiesconnect.org` pointe
   **encore sur Vercel** (CNAME `3274a422fa4302f2.vercel-dns-017.com`) : il ne
   change que pendant la fenêtre. Le préflight interroge donc le VPS directement
   (`curl --resolve`), sans passer par le DNS public.
2. Les migrations de l'image déployée sont **exactement** celles de la base
   Supabase (le préflight compare). Si une migration récente de `develop`
   manque côté Supabase : une fois cette branche fusionnée, les builds Vercel ne
   migrent plus. Appliquer la migration à Supabase avec `npm run db:setup`, lancé
   contre l'URL de session Supabase (`DATABASE_URL=… npm run db:setup`), ou geler
   les migrations sur `develop` jusqu'à la bascule.
3. Sur le VPS, créer `~/shespeaks/ops/.env.cutover` (ignoré par git) en
   `chmod 600`, sans guillemets :

   ```
   SUPABASE_DB_URL=postgresql://postgres.xxxx:MOTDEPASSE@aws-0-eu-west-1.pooler.supabase.com:5432/postgres
   SUPABASE_URL=https://xxxx.supabase.co
   SUPABASE_SERVICE_ROLE_KEY=…
   # SUPABASE_PHOTO_BUCKET=speaker-photos   (défaut)
   ```

   `SUPABASE_DB_URL` est la chaîne du pooler **en mode session (port 5432)**.
   Le même fichier est nécessaire dans `~/shespeaks-preprod/ops/` pour une répétition.
4. **Pendant la fenêtre de bascule, n'approuver aucun déploiement de
   production dans GitHub** (environnement `production`) : il redémarrerait
   `app` au milieu de la copie.
5. La branche `vercel-redirect` contient la petite application qui remplace
   SheSpeaks sur Vercel : pour `shespeaks.techiesconnect.org`, elle sert la page
   d'attente (503, rechargement automatique) ; pour les autres adresses Vercel
   (`shespeaks-taupe.vercel.app`…), elle redirige vers
   `https://shespeaks.techiesconnect.org`, en passant par `/reprendre/<jeton>`
   pour une candidate qui a une session. Pendant la bascule, on règle la
   **Production Branch** de Vercel sur `vercel-redirect`.

### Répétition générale sur la préproduction

```bash
ops/cutover.sh --rehearsal
```

Mêmes étapes, vers `shespeaks-preprod` / `sheleads.techiesconnect.net`,
sans l'étape Vercel. Pour remettre la préproduction à zéro ensuite (vide les
tables et le volume des photos, puis rejoue le seed) :

```bash
ssh deploy-vps 'cd ~/shespeaks-preprod && ops/cutover-remote.sh shespeaks-preprod wipe'
```

`wipe` est refusé sur la production.

### Le jour J : production, une seule fois

**Attention : `ops/cutover.sh` sans option (et `ops/cutover-remote.sh
shespeaks copy-db`) EFFACE la base de production** (`TRUNCATE … RESTART
IDENTITY CASCADE`) avant d'y recopier Supabase. À lancer une seule fois, avant
la mise en service, jamais après que le VPS a reçu des écritures : relancé plus
tard, il remplacerait les données vivantes par des données Supabase périmées.
Garde-fou : `copy-db` sur `shespeaks` refuse (code 1) si la table `candidates`
de la cible n'est pas vide. Pour passer outre, en connaissance de cause :
`CUTOVER_ALLOW_OVERWRITE=1 ops/cutover.sh`. La préproduction n'est pas
concernée (les répétitions copient plusieurs fois).

Faire d'abord la répétition (`ops/cutover.sh --rehearsal`, ci-dessus), puis :

```bash
ops/cutover.sh
```

Déroulé :

1. **Préflight** (`preflight`), s'arrête sur la première anomalie :
   `ops/.env.cutover` absent ou pas en `600` ; projet Compose différent de
   `STACK` (garde du nom de projet, code 2) ; version majeure de Postgres de
   Supabase plus récente que celle du client de dump (`PG_CLIENT`, par défaut
   `postgres:17-alpine`) ; table `schema_migrations` illisible côté source ou
   cible ; **liste des migrations différente** entre Supabase et la cible
   (la différence est affichée) ; **production qui contient déjà des
   candidatures** (refus avant l'ouverture de la fenêtre, voir le garde-fou
   ci-dessus ; `CUTOVER_ALLOW_OVERWRITE=1` pour passer outre). Il affiche l'état des services et le nombre de
   lignes de la cible (le seed seulement). Puis, depuis le poste : la
   production du VPS doit répondre pour `shespeaks.techiesconnect.org`
   (`/api/health` par `curl --resolve`, certificat pas encore exigé).
2. **Copie des photos en avance** (`sync-photos`) : tout le bucket Supabase
   `speaker-photos` vers le volume `uploads` (`ops/sync-photos.mjs`, sans
   dépendance). Les fichiers déjà présents sont ignorés : on peut relancer.
3. Le script demande de taper `GO`. Rien n'est arrêté avant.
4. **Ouverture de la fenêtre** (`stop-app`) : `app` est arrêté, la page
   d'attente est servie.
5. **Vercel arrête d'écrire** : dans Vercel → Settings → Git, régler la
   **Production Branch** sur `vercel-redirect` et enregistrer. Vercel construit
   l'application (environ une minute). Le script attend tout seul que
   `https://shespeaks.techiesconnect.org` serve la page d'attente, puis 10 s
   (les requêtes en cours côté Vercel se terminent). À partir de là, plus rien
   n'écrit dans Supabase.
6. **Copie de la base** (`copy-db`) : dump des données du schéma `public`
   (sans `schema_migrations`) dans un fichier, puis, en **une seule
   transaction**, vidage des tables de la cible et chargement. Un dump qui
   échoue ou qui est vide n'est jamais appliqué.
7. **Rattrapage des photos** (`sync-photos`) : ce qui est arrivé depuis l'étape 2.
8. **Contrôles** (`verify`) : nombre de lignes identique table par table entre
   Supabase et la cible ; chaque ligne de `photos` a son fichier dans le
   volume ; liste des adresses présentes dans les liens de `email_log`.
   Un écart arrête le script, l'application reste arrêtée.
9. **DNS** : dans Cloudflare, zone `techiesconnect.org`, remplacer
   l'enregistrement `shespeaks` (CNAME vers Vercel) par un enregistrement `A`
   → `77.237.234.91`, **proxy désactivé (DNS only)**. Le script attend que
   1.1.1.1 et 8.8.8.8 répondent l'adresse du VPS. Les visiteurs dont le
   résolveur garde l'ancienne réponse voient la page d'attente de Vercel, qui se
   recharge seule, jusqu'à expiration.
10. **Redémarrage** (`start-app`) : `docker compose start app` (même conteneur,
    même image) et attente de l'état sain. Traefik obtient alors le certificat
    Let's Encrypt (le DNS pointe enfin sur lui) ; le script attend un certificat
    valide.
11. **Test de fumée** : `/`, `/interet`, `/admin/login`, `/api/health` doivent
    répondre 200 (ou 307), en TLS strict.

### Reprendre à la main après un échec

Une fois `app` arrêté (étape 4), `ops/cutover.sh` ne se relance pas : son
préflight exige `/api/health`. Si le script s'est arrêté après l'ouverture de la
fenêtre, corriger la cause puis reprendre **à partir de l'étape qui a échoué**,
sans rejouer celles qui ont réussi (Vercel doit déjà servir la page d'attente,
et le DNS être passé sur le VPS avant `start-app`) :

```bash
ssh deploy-vps 'cd ~/shespeaks && ops/cutover-remote.sh shespeaks copy-db'
ssh deploy-vps 'cd ~/shespeaks && ops/cutover-remote.sh shespeaks sync-photos'
ssh deploy-vps 'cd ~/shespeaks && ops/cutover-remote.sh shespeaks verify'
ssh deploy-vps 'cd ~/shespeaks && ops/cutover-remote.sh shespeaks start-app'
```

Si `copy-db` a déjà réussi, le rejouer est **refusé** : la production contient
alors des candidatures et le garde-fou protège ces données. Si la copie doit
vraiment être refaite alors que `app` est toujours arrêtée (rien n'a donc été
écrit sur le VPS depuis), on peut la forcer :

```bash
ssh deploy-vps 'cd ~/shespeaks && CUTOVER_ALLOW_OVERWRITE=1 ops/cutover-remote.sh shespeaks copy-db'
```

Ne jamais utiliser `CUTOVER_ALLOW_OVERWRITE=1` une fois que le VPS a reçu des
écritures : la copie écraserait des données qui n'existent nulle part ailleurs.

Renoncer : revenir sur Vercel (voir « Marche arrière » ci-dessous), puis
laisser le VPS sur la page d'attente (`app` arrêtée) en arrêtant aussi le `cron`
de production. Si `app` doit tourner pour des vérifications (`start-app`),
arrêter le `cron` dans tous les cas, dans une session sur le VPS :

```bash
cd ~/shespeaks && dcprod stop cron
```

`stop-app` n'arrête que `app` : deux `cron` actifs (Vercel et VPS) enverraient
les relances en double.

### Marche arrière

Supabase n'est jamais modifiée. Avant la mise en service, revenir en arrière
demande : remettre l'enregistrement DNS `shespeaks` en CNAME vers
`3274a422fa4302f2.vercel-dns-017.com` (s'il a déjà été changé), et remettre la
**Production Branch** de Vercel sur `main` (Vercel redéploie l'ancienne
application).
Si le script s'est arrêté avant la fin et que vous voulez rouvrir le site sur
le VPS : `ssh deploy-vps 'cd ~/shespeaks && ops/cutover-remote.sh shespeaks start-app'`.

**Après la mise en service**, quand on revient sur Vercel (CNAME et
Production Branch comme ci-dessus),
arrêter aussi `app` et `cron` sur le VPS, sinon les relances partiraient deux
fois (Vercel et VPS). Dans une session sur le VPS, avec `dcprod` (section 3) :

```bash
cd ~/shespeaks && dcprod stop app cron
```

Attention : une fois que le VPS a reçu des écritures (nouvelles candidatures
après la bascule), revenir sur Vercel les perd.

### Après la bascule : ne pas casser la redirection

La **Production Branch** de Vercel reste sur `vercel-redirect` (réglée pendant
la bascule) : un push sur `main` ne redéploie donc plus l'ancienne application.
Ne pas la remettre sur `main`, sauf pour une marche arrière.

Ensuite : fusionner `develop` dans `main`, poser un tag `v*` pour la
production (2.7), et vérifier que la sauvegarde du lendemain apparaît avec
`backup list`.
