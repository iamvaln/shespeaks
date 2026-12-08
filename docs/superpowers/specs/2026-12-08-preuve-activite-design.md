# Preuve d'activité sur le site public : chiffres, témoignages, talks (livraison 1)

Date : 2026-12-07, complété le 2026-12-08 · Demande de la propriétaire : « le bilan, c'est pour servir de
preuve d'activité sur le website : quand quelqu'un vient et lit le projet, il voit déjà les stats de ce qui a
été fait ; ensuite, on aura une page avec les témoignages des filles et les images retour de leurs
présentations. » Puis : « les chiffres seront calculés depuis la BD », « sur la page, on puisse avoir les
témoignages aussi, même juste quelques-uns avec un voir plus », « un moyen de voir plus sur les
présentations déjà passées, ce qui va nous ramener à la liste des talks, et c'est à partir de celle-ci
qu'on pourra entrer dans les détails et voir les images ».

## Intention

Une visiteuse ou un partenaire qui découvre SheSpeaks voit tout de suite que le programme marche :
des femmes préparées par SheSpeaks montent sur scène, elles le racontent, on les voit. SheSpeaks prépare
à toute scène tech (DevFest, autres conférences, TEDx) : les deux DevFests de novembre 2026 sont les deux
premiers événements, pas le périmètre du programme. Rien ne doit le présenter comme un programme DevFest.

**Anti-objectifs.** Publier une fille sans son accord (nom, visage, témoignage). Laisser fuiter une
donnée privée de la plateforme (photos de candidature, contacts, texte libre d'une candidate). Des
chiffres faux ou qui se figent.

## Livraisons

1. **Cette livraison** : bandeau des chiffres, saisie « Sur le site » dans l'admin, témoignages sur
   l'accueil, pages Talks.
2. Plus tard, cadrée à part : les articles (écrits dans l'admin, publiés sur le site, carte « À lire »
   du dernier article sur l'accueil). Décidé : l'article vit sur le site, LinkedIn y renvoie.
3. Plus tard, cadrée à part : la notion de cohorte (IWD WomenTechmakers 2027, « Lift as you Climb »).

## 1. Le bandeau des chiffres (accueil)

Juste après le haut de page, **bandeau nuit** (option B validée sur maquette : fond `--lp-navy`, chiffres
en `--lp-amber`, séparateurs fins entre les chiffres, deux colonnes sur mobile). Contenu :

- surtitre « Ce qu'on a déjà fait » ; titre « {N} femmes préparées par SheSpeaks sont déjà montées sur scène » ;
- quatre chiffres avec libellé et explication : postulantes (« ont envoyé leur intérêt »), candidatures
  envoyées (« sujet préparé et soumis aux organisateurs »), retenues (« par les organisateurs »), sur scène
  (« ont présenté leur talk ») ;
- « Sur {n} événements : » suivi d'une pastille par événement.

Chiffres du **programme**, cumulés, calculés en base à chaque affichage :

| Chiffre | Règle | Au 2026-12-07 |
|---|---|---|
| Événements | événements du calendrier (`devfest_events`, rattachés par `candidates.city`) où au moins une candidate est à « Jour J » | 2 |
| Postulantes | formulaire envoyé (`completed_at` renseigné) | 14 |
| Candidatures envoyées | `subjects.application_state` ∈ {soumise, retenue}, ou statut ≥ « Candidature soumise » sur le parcours | 8 |
| Retenues | statut autre que « Non retenue », et `application_state` = retenue ou statut ≥ « Retenue » sur le parcours | 7 |
| Sur scène | statut « Jour J » | 6 |

Règles appuyées sur `STATUS_PATH` (`src/lib/status.ts`). Une retenue désistée reste à « Retenue » : comptée
retenue, pas sur scène. Une candidature partie chez les organisateurs reste « envoyée » même si la coach
rouvre ensuite les échanges (on ne reprend pas `countsAsSubmitted`). Une candidate « Autre »
(`city='autre'`) ne compte dans « Événements » que si son texte correspond à un événement du calendrier ;
son texte libre n'est jamais affiché. Les chiffres comptent toutes les fiches, publiées ou non (ce ne sont
que des nombres).

Le bandeau est absent tant qu'aucune fiche n'est à « Jour J », et si la base ne répond pas (l'accueil
s'affiche sans lui, jamais d'erreur).

**Conséquence pour l'équipe** : après chaque événement, passer à « Jour J » celles qui ont présenté.

**Limite connue** : le lien candidate → événement passe par la ville. Modifier un événement passé pour en
faire l'édition suivante (Douala 2026 → 2027) fausserait chiffres et pages ; règle d'usage d'ici le
chantier cohorte : un nouvel événement = une nouvelle fiche dans Admin → Événements.

## 2. Dans l'admin : le bloc « Sur le site »

Sur la fiche d'une candidate à « Jour J » (et seulement elle), un bloc « Sur le site », dans un onglet
de la fiche (« Sur le site »). La coach le remplit après avoir eu l'accord de la speaker.

| Champ | Détail |
|---|---|
| Publier sur le site | interrupteur, désactivé par défaut ; texte d'aide : « seulement avec son accord » |
| Nom public | prérempli avec le nom de la fiche ; ce qui s'affiche sur le site (« Sandra Macheu », pas « MACHEU TALLA SANDRA ») |
| Ligne de présentation | FR et EN (ex. « Étudiante en ingénierie réseaux et télécoms ») |
| Résumé public du talk | FR et EN ; la version FR (ou celle de la langue du talk) est préremplie avec le résumé du sujet (`subjects.abstract`) puis modifiable sans toucher à la candidature |
| Témoignage | FR et EN |
| Portrait | une photo, facultative (voir plus bas) |
| Photos sur scène | dépôt de plusieurs photos JPG/PNG, ordre modifiable, suppression |

- Le **titre du talk** est celui du sujet (`subjects.title`), dans sa langue, jamais traduit.
- **Portrait** (cartes, en-tête de la page) : un emplacement à part, une seule photo (un vrai portrait,
  comme sur les affiches), hors de la galerie ; s'il est vide, la première photo sur scène recadrée.
  Les photos de candidature (table `photos`) ne sont jamais publiées.
- Les photos sur scène ont leur propre table (elles ne comptent pas dans la limite de 3 photos de
  candidature), mêmes contrôles (type vérifié sur les octets, 10 Mo max), limite raisonnable par talk (12).
  Stockage : le même volume `uploads` (sauvegardé chaque nuit vers R2), dans un sous-dossier dédié.
- **Bilingue** : pour chaque champ FR/EN, si la version de la langue affichée est vide, le site montre l'autre.
- Repasser une fiche hors de « Jour J » la retire du site (même si l'interrupteur reste activé).
- Une fiche publiée sans témoignage apparaît dans Talks, pas dans les témoignages de l'accueil.

**Décisions prises après relecture (choix du constructeur, à vérifier par la propriétaire) :**
- **Un talk = une speaker + un événement.** Les données publiques (champs ci-dessus, portrait, photos)
  vivent dans une table de talks rattachée à la fiche *et* à l'événement (`devfest_events.id`), pas sur la
  fiche elle-même : une speaker qui revient (IWD 2027, etc.) aura un second talk, avec sa page et ses photos.
  Pour cette livraison, la fiche n'a qu'un talk, celui de son événement à « Jour J ». Les adresses portent
  l'identifiant du talk.
- **L'événement d'un talk vient du calendrier.** Un talk ne peut être publié que si son événement existe dans
  Admin → Événements (nom, date). Une scène hors calendrier (TEDx, autre conférence) s'ajoute d'abord comme
  événement. Le bloc « Sur le site » le dit à la coach quand l'événement de la fiche est introuvable.
- **Pas d'exclusion de fiches** des chiffres : la propriétaire a confirmé que son « 13 » était une estimation.
- **Langue des aperçus de partage** : celle de la visite (français par défaut pour les robots) ; pas
  d'adresse par langue dans cette livraison.

## 3. Sur l'accueil : les témoignages

Après le bandeau des chiffres : trois cartes (témoignage, portrait, nom public, titre du talk, événement),
les trois talks publiés avec témoignage les plus récents (date de l'événement, puis date de publication).
Lien « Voir tous les talks » vers `/talks`. Section absente s'il n'y a aucun témoignage publié.
Le témoignage est coupé à une longueur lisible sur la carte, entier sur la page du talk.

## 4. Pages publiques

**`/talks`** : cartes (portrait, nom public, ligne de présentation, titre, événement, date), regroupées par
événement, du plus récent au plus ancien. Chaque carte mène à la page du talk.

**`/talks/[id]`** (adresse lisible, par ex. `/talks/3-sandra-macheu`, l'identifiant du talk faisant foi) : portrait,
nom public, ligne de présentation, titre, événement et date, résumé public, témoignage, galerie des photos
sur scène (agrandissement au clic). Lien retour vers `/talks`. Une fiche non publiée ou plus à « Jour J »
donne une page introuvable (404), comme une adresse qui n'existe pas.

**Photos publiques** : servies par une route qui ne sert **que** le portrait et les photos sur scène d'un talk publié
à « Jour J » (404 sinon), avec cache. Les photos de candidature restent derrière l'admin.

Lien « Talks » dans le menu du site. FR et EN pour tous les textes de l'interface. Titres et descriptions
de page pour le partage (balises meta, image = portrait).

## Données déjà mises à jour en prod (2026-12-07)

6 fiches à « Jour J » (3, 4, 5, 9, 10, 14), la fiche 2 à « Retenue » (désistée), la fiche 7 à « Non
retenue », `application_state` = retenue pour les 7, 24 calls en notes datées.

## Approches envisagées

- **Données en base, saisie dans l'admin** (retenue) : chiffres et talks suivent le programme ; la coach
  saisit témoignages et photos qu'elle récupère déjà sur WhatsApp.
- Contenu figé dans le code du site : écartée par la propriétaire (« calculés depuis la BD »).
- Témoignage écrit par la speaker dans son espace, validé par la coach : écartée pour l'instant (plus long
  à construire) ; possible plus tard.
- Galerie par événement (salle, public, équipe) : écartée, seulement les photos de la speaker.

## Laissé au constructeur

Mise en page dans la charte de l'accueil (`landing.css` ; option B décrite en section 1, la maquette n'est pas dans le dépôt), forme exacte des tables
(une migration additive `0018`), compression ou redimensionnement des photos servies, agrandissement des
photos, tests des règles de comptage et de visibilité sur une base de test.
