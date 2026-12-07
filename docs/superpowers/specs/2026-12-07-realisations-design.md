# Réalisations : la première édition comme preuve d'activité

Date : 2026-12-07 · Demande de la propriétaire : « le bilan, c'est pour servir de preuve d'activité sur le
website : quand quelqu'un vient et lit le projet, il voit déjà les stats de ce qui a été fait ; ensuite,
on aura une page avec les témoignages des filles et les images retour de leurs présentations. »

## Intention

Une visiteuse ou un partenaire qui découvre SheSpeaks doit voir tout de suite que le programme a
déjà marché : des femmes préparées par SheSpeaks sont montées sur scène. SheSpeaks prépare à toute
scène tech (DevFest, autres conférences, TEDx) : les deux DevFests de novembre 2026 sont les deux
premiers événements, pas le périmètre du programme. Rien ne doit le présenter comme un programme DevFest.

## Les chiffres (fixés par la propriétaire)

| Chiffre | Valeur | D'où il vient |
|---|---|---|
| Événements | 2 | DevFest Yaoundé (21 nov. 2026), DevFest Douala (28 nov. 2026) |
| Postulantes | 13 | son décompte |
| Préparation du sujet finie et candidature envoyée | 8 | 6 soumissions par la plateforme + 2 hors plateforme (fiches 2 et 3) |
| Retenues | 7 | fiches 2, 3, 4, 5, 9, 10, 14 |
| Ont présenté | 6 | toutes sauf la fiche 2, désistée (école) |

Les chiffres sont **figés dans le contenu du site**, pas calculés en base : une édition terminée ne
bouge plus, la prochaine cohorte (IWD 2027) ne doit pas s'y mêler, et la base ne connaît pas les
soumissions faites hors plateforme.

Pas dans cette version : les 24 calls, et l'argument « 100 % des femmes speakers à Douala, 5 sur 7 à
Yaoundé ». Ils sont réservés à un article qui viendra plus tard (préparatifs, émotions, impact).

## Ce qu'on voit

**Accueil.** Un bandeau « Ce qu'on a déjà fait » juste après le haut de page : les cinq chiffres,
une ligne de contexte (« Première édition, novembre 2026 : DevFest Yaoundé et DevFest Douala ») et
un lien « Voir nos réalisations ».

**Page `/realisations`.** Pensée pour accueillir les éditions suivantes, une section par édition :
- « Première édition : novembre 2026 » : les chiffres, et la préparation en deux temps (calls de
  coaching pour affiner le sujet et construire la présentation, puis répétition du speech devant
  des invités) ;
- les 6 speakers : affiche officielle, nom (tel qu'il est sur l'affiche), sujet, événement. La fiche 2,
  qui n'a pas présenté, n'y figure pas (elle reste comptée parmi les 7 retenues) ;
- une place prévue pour les témoignages et les photos « retour », qui n'apparaît qu'avec du contenu ;
- une fin qui rappelle que SheSpeaks prépare à toute scène tech et annonce la suite :
  « Prochaine cohorte : IWD 2027 · Lift as you Climb » (sans bouton d'inscription tant qu'elle n'est pas ouverte).

Lien « Réalisations » dans le menu du site. FR et EN, comme le reste du site public.

## Approches envisagées

- **Chiffres figés dans le contenu du site** (retenue) : simple, juste, ne bouge pas avec la cohorte suivante.
- Chiffres calculés en base : écartée (mélange avec 2027, soumissions hors plateforme absentes).
- Écran d'admin pour gérer éditions, chiffres et témoignages : écartée pour l'instant ; à revoir
  quand les témoignages arriveront si la propriétaire veut les ajouter elle-même.

## Laissé au constructeur

Mise en page et style dans la charte existante de l'accueil (`landing.css`), compression des
affiches dans `public/`, structure du fichier de contenu des éditions.
