# Questions de transmission — conception courte

Date : 2026-12-11. Préparation de la cohorte IWD 2027 (WomenTechmakers, thème « Lift as you Climb »).

## Intention

Le thème de l'IWD parle d'élever les autres en s'élevant. Pour les événements de ce genre, l'équipe veut savoir, dès la candidature, ce que chaque candidate transmet déjà (engagement social, communautaire, transmission) : ce qu'elle peut transmettre facilement, et dans quel cadre. Le reste du parcours ne change pas.

Elle veut aussi, pour **tous** les événements désormais, savoir qui accepterait d'accompagner à son tour une future candidate, et retrouver ces personnes ensemble dans l'admin (vivier de marraines).

## Objectifs

1. Une case sur l'événement, « Poser les questions de transmission », réglable dans l'admin (Événements). Décochée par défaut, pour les événements existants comme pour les nouveaux.
2. Si l'événement choisi par la candidate (question P2) a la case cochée, un écran « Transmission » s'insère juste après les questions sur la prise de parole (après `diag2`, avant l'écran de la branche), avec les questions T1 à T4.
3. La question T5 (marraine) est posée à toutes les candidates, quel que soit l'événement.
4. Les réponses s'affichent dans la fiche comme les autres réponses, et nourrissent les suggestions de sujets par l'IA.
5. Un filtre « Marraines » dans la liste des candidates : Toutes · Oui · Oui ou peut-être. Il se combine avec les autres filtres.

## Les questions (fr / en)

- **T1** — choix multiple, obligatoire. « Où transmets-tu déjà ce que tu sais ? » / “Where do you already share what you know?”
  Communauté tech ou association / Tech community or association · Mentorat d'une personne / Mentoring someone · Enseignement ou formation / Teaching or training · Au travail (collègues, stagiaires) / At work (colleagues, interns) · Réseaux sociaux, blog, vidéos / Social media, blog, videos · Famille, quartier, église… / Family, neighbourhood, church… · Pas encore / Not yet
  « Pas encore » ne se combine pas avec les autres choix.
- **T2** — texte libre, facultatif, 1 500 caractères. « Raconte une fois où tu as aidé quelqu'un à progresser » / “Tell us about a time you helped someone grow”. Aide : « Qui, sur quoi, comment. » / “Who, on what, how.”
- **T3** — une ligne, facultatif, 160 caractères. « Qu'est-ce que tu pourrais apprendre à quelqu'un en une heure ? » / “What could you teach someone in one hour?”
- **T4** — choix multiple, obligatoire. « Dans quel cadre te sens-tu le plus à l'aise pour transmettre ? » / “In what setting are you most comfortable sharing?”
  Un talk devant une salle / A talk in front of a room · Un atelier pratique / A hands-on workshop · Un mentorat suivi / Ongoing mentoring · Une discussion en petit groupe / A small-group discussion · Un contenu écrit ou vidéo / Written or video content
- **T5** — choix unique, obligatoire. « Après ton talk, aimerais-tu accompagner à ton tour une future candidate SheSpeaks ? » / “After your talk, would you like to support a future SheSpeaks candidate in turn?” Oui / Yes · Peut-être / Maybe · Non / No.

## Approches considérées

1. **Questions dans le code + une case sur l'événement** — retenue. Petit, s'appuie sur ce qui existe (affichage dans la fiche, validation, fr/en, contexte de l'IA). Changer le texte d'une question passe par le code.
2. Questions personnalisables par événement depuis l'admin — écartée : un vrai chantier (types, traduction, affichage), et l'IA ne lit pas des questions libres de façon fiable ; souplesse non demandée.
3. Poser T1 à T4 après l'admission, depuis l'espace de la candidate — écartée : l'équipe ne verrait pas ce qu'elle transmet au moment de travailler son sujet.

## Décisions de l'équipe

- La case par événement (et non des questions pour tout le monde, ni l'IWD en dur).
- T5 pour toutes les candidates, pour tout événement à partir de maintenant.
- Un filtre dans la liste des candidates pour retrouver les marraines.

## Mes choix (à corriger si besoin)

- **Place de T5** : à la fin de l'écran `diag2`, la dernière partie commune à toutes les candidates. Après, le formulaire se divise en quatre fins différentes (branches A à D), dont une est la grille de relecture ; y ajouter un écran commun compliquerait chaque branche pour une seule question.
- **Changement d'événement** : si la candidate revient changer d'événement (P2) pour un événement sans la case, ses réponses T1 à T4 sont effacées à l'enregistrement de l'écran du profil. (Aujourd'hui, seules les questions masquées à l'intérieur de l'écran qu'on enregistre sont effacées ; un écran entier qui disparaît ne l'est pas, il faut donc le prévoir.) Si la case est décochée après coup, les réponses déjà données restent dans la fiche.
- **Candidates déjà inscrites** : rien ne leur est redemandé. Leur fiche n'affiche rien pour T1 à T5, et le filtre « Marraines » ne les retient pas.
- **IA** : T1 à T4 sont ajoutées (T5 n'y sert pas) au contexte des suggestions de sujets quand elles sont remplies, comme A4 et A5 aujourd'hui.
- **Compteur d'étapes** : l'écran « Transmission » compte comme une étape quand il est affiché.

## Non-objectifs

- Pas de questions éditables depuis l'admin.
- Pas de changement à la sélection, au parcours, aux mails ni aux pages publiques.
- Pas de contact automatique des marraines : l'équipe les retrouve et les contacte elle-même.

## Laissé au développeur

L'endroit où la liste des événements cochés est passée au formulaire (le formulaire reçoit déjà les événements ouverts), le nom de la colonne, la forme exacte du filtre dans l'URL.
