# Articles sur le site — conception

Date : 2026-12-08. Livraison 2 du chantier « preuve d'activité » (la livraison 1, chiffres et talks, est en prod en v1.8.0 et v1.8.1).

## Intention

SheSpeaks a besoin de raconter ce qu'il fait, pas seulement de le compter. Les chiffres de l'accueil prouvent que l'activité
existe ; un article explique comment et pourquoi ça marche. Le premier sera le bilan de la première édition : les préparatifs
(24 calls de coaching et de répétition), les émotions, l'impact, et l'argument fort : à Douala, 100 % des femmes speakers venaient de
SheSpeaks, à Yaoundé 5 sur 7, alors que SheSpeaks est totalement indépendant des organisateurs.

L'article vit **sur le site** : les posts LinkedIn y renvoient au lieu de porter le texte. Le site garde ainsi le contenu, et chaque
partage amène des visiteurs sur la plateforme (où ils voient aussi les chiffres, les talks et l'appel à candidatures).

## Objectifs

- La coach écrit un article dans l'admin, dans **une** langue (français ou anglais), avec des images au fil du texte.
- L'IA propose la traduction dans l'autre langue ; la coach la relit, la corrige et l'enregistre.
- Une page publique par article, une page qui les liste, et une carte « À lire » du dernier article sur l'accueil.
- Un lien partagé sur LinkedIn ou WhatsApp affiche le titre, le chapô et une image de l'article quand il en a une.

## Hors périmètre

- Commentaires, likes, abonnement, newsletter, flux RSS.
- Plusieurs auteurs ou une signature au choix : la signature est toujours « L'équipe SheSpeaks » (« The SheSpeaks team »).
- Catégories, étiquettes, recherche dans les articles.
- Publication programmée à une date future.
- Réutiliser les photos des talks dans un article : les images d'un article sont téléversées dans l'article.

## Ce qui serait un échec, même si ça marche

- Une traduction de l'IA publiée sans que la coach l'ait relue et enregistrée.
- Un texte d'article qui peut injecter du code dans la page (le corps n'est jamais du HTML brut).
- Une image qui garde la position GPS du téléphone ou part en pleine résolution.
- Un brouillon visible du public, même par son adresse exacte.
- L'accueil ou la page Articles en erreur parce que la base ne répond pas (même règle que les talks : état vide).
- Un lien « Articles » ajouté dans l'en-tête : il a déjà cinq liens et tient de justesse à 1024 px.

## Contraintes

- Même pile que le reste : Next.js (App Router, actions serveur), Postgres via `src/lib/db.ts`, migrations additives dans
  `supabase/migrations` (la prochaine est 0019), stockage des fichiers par `src/lib/storage.ts` (sauvegardé chaque nuit).
- Les images passent par le même traitement que les photos de talks (`forPublic` dans `src/lib/talk-photos.ts` : JPEG, redressées,
  1600 px au plus, sans métadonnées, 60 Mpx décodés au plus, 10 Mo envoyés au plus) ; à mettre en commun plutôt qu'à copier.
- L'IA passe par la plomberie existante de `src/lib/ai-topics.ts` (`callClaude` / `callOpenAI`, schéma JSON strict, raisons d'échec
  `disabled | refused | truncated | empty | failed`). Ses limites actuelles (8 000 jetons, 40 s) sont faites pour des titres : une
  traduction d'article a besoin des siennes.
- Les textes de l'interface publique passent par `src/lib/i18n.ts` (fr et en), comme les pages Talks.

## Approches envisagées

1. **Champ de texte avec barre de boutons et aperçu** (choisie). Un texte par langue avec quelques marques simples ; les boutons les
   insèrent au curseur ; l'aperçu montre le rendu. Stockage simple, traduction fiable (l'IA rend le même texte avec les mêmes marques,
   et on peut vérifier qu'aucune ne s'est perdue), un brouillon écrit ailleurs se colle tel quel, aucune grosse bibliothèque ajoutée.
   Coût : la coach voit les marques dans le champ, le rendu seulement dans l'aperçu.
2. **Blocs empilés** (paragraphe, intertitre, image, citation, chacun ajouté et déplacé à part). Structure nette, mais écrire un long
   texte bloc par bloc est pénible, et le gras ou les liens dans un paragraphe demandent quand même des marques.
3. **Éditeur visuel façon Google Docs.** Le plus confortable, mais une grosse bibliothèque côté navigateur, un contenu collé à
   nettoyer, et une traduction fragile (l'IA doit rendre une structure sans la casser). Nettement plus de travail et de maintenance.

Valentine a choisi l'approche 1, en sachant que la traduction par l'IA la rend encore plus adaptée.

## Ce qui est décidé

### Un article

- **Titre**, **chapô** (2-3 lignes : carte « À lire », liste, aperçu de partage), **corps**, chacun en français et en anglais.
- **Langue d'origine** : celle dans laquelle la coach écrit (fr ou en). Pour publier, le titre, le chapô et le corps de la langue
  d'origine sont remplis. L'autre langue est facultative. **La couverture est facultative** (décidé par Valentine) : un article
  sans couverture doit se lire et se présenter aussi bien qu'un autre.
- **Image de couverture** (facultative) : une des images de l'article, marquée comme couverture (comme le portrait d'un talk). Elle
  n'apparaît pas dans le corps à moins d'y être placée aussi.
- **Sans couverture** : la page de l'article commence par la date et le titre ; les cartes (« À lire », liste) ont une variante sans
  image, conçue pour tenir seule et non comme un emplacement vide ; l'aperçu de partage prend la première image placée dans le corps,
  et s'il n'y en a pas, l'image de partage par défaut du site.
- **Images** : téléversées dans l'article, numérotées dans l'article (image 1, 2, 3… numéros stables, jamais réutilisés après une
  suppression), chacune avec une **légende** en français et en anglais (facultative ; elle sert aussi de texte alternatif).
- **Signature** fixe : « L'équipe SheSpeaks » / « The SheSpeaks team ». **Date** : celle de la première publication.
- **Brouillon** puis **publié** ; on peut dépublier. Un brouillon n'est visible que d'une coach connectée (aperçu), le public reçoit
  une 404 exactement comme pour une adresse qui n'existe pas.
- Adresse : `/articles/<id>-<mots-du-titre>` (même règle que `talkSlug` : l'id fait l'adresse, le titre de la langue d'origine la rend
  lisible, une adresse dont le titre a changé redirige vers la bonne en gardant `?lang`).
- **Un lien par langue** (décidé par Valentine) : `?lang=fr` ou `?lang=en` fixe la langue de la page et de son aperçu de partage,
  quel que soit le cookie ou le navigateur du visiteur (les robots de LinkedIn et WhatsApp n'ont pas de cookie). Sans `?lang`, la règle
  du site s'applique (cookie, puis navigateur, puis français). L'admin donne les deux liens à copier, pour un post en français et un
  post en anglais. Les balises `canonical` et `hreflang` désignent les deux versions. Une valeur de `lang` inconnue est ignorée.
- **Aperçu d'un brouillon** *(mon choix)* : la vraie page `/articles/<slug>` montre le brouillon à une coach connectée, avec un
  bandeau « Brouillon : invisible du public » et `noindex`. Seule cette page connaît les brouillons : la liste, la carte « À lire »
  et l'aperçu de partage ne montrent jamais que des articles publiés, et le public reçoit une 404.
- **Traduction devenue ancienne** *(mon choix)* : quand le texte d'origine change après l'enregistrement de la traduction, l'admin
  affiche « La traduction est peut-être à revoir » (on garde la trace du texte d'origine au moment où la traduction a été
  enregistrée). Le site continue d'afficher la traduction enregistrée.

### Les marques du corps

Un texte par langue. Ce qui est reconnu (et rien d'autre, tout le reste est du texte) :

| Écrit | Rendu |
|---|---|
| ligne vide | nouveau paragraphe |
| `## Les préparatifs` en début de ligne | intertitre |
| `**mot**` / `*mot*` | gras / italique |
| `[texte](https://…)` ou `[texte](/talks/3-…)` | lien (seulement `https://` ou un chemin du site ; sinon le texte reste tel quel) |
| `> phrase` en début de ligne | citation |
| `[image 3]` seul sur sa ligne | l'image 3 de l'article, avec sa légende dans la langue affichée |

Le rendu produit des éléments React, jamais de HTML injecté. Une `[image N]` qui n'existe pas (supprimée) n'affiche rien côté public
et un avertissement côté admin. Les liens externes s'ouvrent dans la même fenêtre *(mon choix, à revoir si elle préfère)*.

### L'éditeur (admin)

- Nouvelle entrée **Articles** dans la barre latérale de l'admin (section Programme) : liste des articles (titre, état, date) et
  bouton « Nouvel article ».
- Page d'un article : choix de la langue d'origine ; pour chaque langue, titre, chapô, corps avec la barre **Intertitre, Gras,
  Italique, Lien, Citation, Image** (Image propose les images de l'article et insère `[image N]` au curseur) ; un **aperçu** du rendu à
  côté du champ (dessous sur petit écran).
- Bloc **Images** : téléverser, choisir la couverture, légendes fr/en, supprimer (le fichier est supprimé du stockage).
- Bouton **« Proposer la traduction »** : traduit titre, chapô, corps et légendes de la langue d'origine vers l'autre, et **remplit
  les champs de l'autre langue sans enregistrer**. La coach relit, corrige, puis enregistre. Si l'autre langue a déjà du texte, une
  confirmation prévient qu'il sera remplacé.
- Après une traduction, l'admin vérifie que les marques ont survécu : mêmes `[image N]`, mêmes adresses de liens, même nombre
  d'intertitres et de citations. Tout écart est signalé avant l'enregistrement (avertissement, pas blocage).
- Interrupteur **Publier** (refusé avec un message clair si le titre, le chapô ou le corps de la langue d'origine manque) et lien « Voir l'article ».
- Supprimer un article : confirmation, puis suppression des lignes et des fichiers.

### Le site public

- **`/articles`** : les articles publiés, le plus récent d'abord, chacun en carte (couverture s'il y en a une, date, titre, chapô). État vide
  « Les premiers articles arrivent bientôt. » quand il n'y en a pas, ou quand la base ne répond pas.
- **`/articles/<slug>`** : couverture (s'il y en a une), date, titre, chapô, signature, corps. Dans la langue du visiteur si elle est écrite, sinon dans
  la langue d'origine avec la mention « Article en anglais » / « Article in French », et l'attribut `lang` sur le texte.
- **Accueil** : carte « À lire » du dernier article publié, après les témoignages ; rien si aucun article n'est publié ou si la base
  ne répond pas.
- **Pied de page** : un lien « Articles » *(mon choix ; pas dans l'en-tête, voir les échecs)*.
- **Aperçu de partage** : titre, chapô (coupé à 160 caractères entre deux mots), image en adresse absolue (même règle que
  `shareMeta` des talks) : la couverture, sinon la première image du corps, sinon l'image par défaut du site.
- **Image de partage par défaut du site** (demandée par Valentine) : une image 1200 × 630 aux couleurs de SheSpeaks (fond nuit de la
  bande des chiffres, logo, phrase d'accroche de l'accueil), en fichier statique. Elle sert à toute page qui n'a pas d'image propre :
  l'accueil, `/talks`, `/articles`, un talk sans portrait ni photo, un article sans image. Maquette à valider par Valentine avant de la
  mettre en place.
- Images servies par une route du même modèle que `/api/talk-photos/[id]` : au public seulement si l'article est publié, à une coach
  connectée toujours ; cache 5 minutes quand public, aucun cache sinon.

### La traduction

- Même choix de fournisseur que les sujets (Claude par défaut, OpenAI si c'est celui de l'admin) et mêmes raisons d'échec, avec un
  message en français pour chacune.
- La consigne demande de garder les marques à l'identique, de ne rien ajouter ni retirer, de garder le ton et les noms propres, et de
  rendre titre, chapô, corps et légendes dans un schéma JSON strict.
- Limites propres à la traduction (jetons, délai) dimensionnées pour un article d'environ 2 000 mots.
- Une ligne de journal par appel (modèle, jetons), comme pour les sujets. Rien n'est stocké d'autre que ce que la coach enregistre.

## Laissé au constructeur

- Ce qui compte comme une langue « écrite » (titre, chapô et corps ensemble, jamais un mélange champ par champ).
- Les limites de la traduction (fréquence, délai, jetons) et le téléversement par une route d'API comme les photos des talks (les
  actions serveur sont limitées à 2 Mo).
- Si la langue d'origine peut changer après la création.

- Le découpage exact des fichiers, le nom des tables et colonnes, la migration 0019.
- La mise en commun du traitement d'image entre talks et articles.
- Le détail visuel des cartes, de la page article et de l'éditeur, dans le style existant (pages Talks et admin).
- Comment l'éditeur insère les marques au curseur et rafraîchit l'aperçu.
