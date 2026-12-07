# Les chiffres du programme sur l'accueil : la preuve d'activité

Date : 2026-12-07 · Demande de la propriétaire : « le bilan, c'est pour servir de preuve d'activité sur le
website : quand quelqu'un vient et lit le projet, il voit déjà les stats de ce qui a été fait ; ensuite,
on aura une page avec les témoignages des filles et les images retour de leurs présentations. »
Puis : « les chiffres seront calculés depuis la BD ».

## Intention

Une visiteuse ou un partenaire qui découvre SheSpeaks doit voir tout de suite que le programme
marche : des femmes préparées par SheSpeaks montent sur scène. Ce sont les chiffres **du programme**,
cumulés : ils grandissent à chaque événement ajouté. SheSpeaks prépare à toute scène tech (DevFest,
autres conférences, TEDx). Les deux DevFests de novembre 2026 sont les deux premiers événements,
pas le périmètre du programme : rien ne doit le présenter comme un programme DevFest.

## Les chiffres, calculés en base à chaque affichage

| Chiffre | Règle | Au 2026-12-07 |
|---|---|---|
| Événements | événements du calendrier (`devfest_events`, rattachés par `candidates.city`) où au moins une candidate est à « Jour J » | 2 |
| Postulantes | formulaire envoyé (`completed_at` renseigné) | 14 |
| Candidatures envoyées | `subjects.application_state` ∈ {soumise, retenue}, ou statut ≥ « Candidature soumise » sur le parcours | 8 |
| Retenues | statut autre que « Non retenue », et `application_state` = retenue ou statut ≥ « Retenue » sur le parcours | 7 |
| Ont présenté | statut « Jour J » | 6 |

Les règles s'appuient sur `STATUS_PATH` (`src/lib/status.ts`) : « Non retenue » est hors du parcours,
une candidature soumise puis non retenue reste comptée dans « envoyées » par son `application_state`.
Une retenue qui s'est désistée reste à « Retenue » : comptée retenue, pas sur scène.

Décisions prises après relecture (choix du constructeur, à vérifier par la propriétaire) :
- « Candidatures envoyées » ne reprend pas `countsAsSubmitted` : une candidature partie chez les
  organisateurs reste envoyée même si la coach rouvre ensuite les échanges sur la plateforme.
- Une candidate « Autre » (`city='autre'`, événement tapé dans `city_other`) ne compte dans
  « Événements » que si son texte correspond à un événement du calendrier ; son texte libre n'est
  jamais affiché sur le site public. Elle compte dans les autres chiffres comme toutes.
- Limite connue : le lien candidate → événement passe par la ville. Modifier un événement passé
  pour en faire l'édition suivante (Douala 2026 → 2027) fausserait les chiffres ; règle d'usage
  d'ici là : un nouvel événement = une nouvelle fiche dans Admin → Événements. Le vrai correctif
  (candidate rattachée à un événement précis) appartient au chantier cohorte IWD 2027.

Conséquence pour l'équipe : les chiffres suivent les fiches. Après chaque événement, passer à
« Jour J » celles qui ont présenté (et poser « Retenue » quand une candidature est acceptée hors plateforme).

Données mises à jour en prod le 2026-12-07 pour que la première édition soit juste (6 à « Jour J »,
la fiche 2 à « Retenue », la fiche 7 à « Non retenue », `application_state` = retenue pour les 7).

## Ce qu'on voit

Sur l'accueil, un bandeau « Ce qu'on a déjà fait » juste après le haut de page : les cinq chiffres
avec leur libellé, et une ligne qui nomme les événements déjà passés par SheSpeaks
(« DevFest Yaoundé 2026 · DevFest Douala 2026 », tirée de la base avec la même règle). FR et EN.
Le bandeau n'apparaît pas tant que personne n'est encore à « Jour J » (rien à prouver), et pas non plus
si la base ne répond pas (l'accueil s'affiche sans lui, jamais d'erreur).

## Hors de ce chantier

- La page des témoignages et des photos « retour » (plus tard).
- L'article (préparatifs, émotions, impact ; « 100 % des femmes speakers à Douala, 5 sur 7 à
  Yaoundé », SheSpeaks indépendant des organisateurs).
- La notion de cohorte ou d'édition, nécessaire pour l'IWD 2027 (chantier suivant).

## Approches envisagées

- **Calcul en base à chaque affichage** (retenue, demande de la propriétaire) : les chiffres suivent
  le programme sans retoucher le site.
- Chiffres figés dans le contenu du site : écartée par la propriétaire.
- Écran d'admin pour saisir les chiffres : inutile, la base les connaît.

## Laissé au constructeur

Mise en page dans la charte de l'accueil (`landing.css`), requête unique et légère, test des règles
de comptage sur une base de test.
