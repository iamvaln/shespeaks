# Page « Confidentialité » — conception courte

Date : 2026-12-11. Le site recueille des données personnelles (nom, WhatsApp, email, réponses, photos) et n'a jamais eu de page qui dise lesquelles, pourquoi, combien de temps et comment les faire effacer. La loi camerounaise n° 2024/017 du 23 décembre 2024 s'applique depuis le 23 juin 2026. La question « marraine » (T5) demande en plus l'accord d'être recontactée. Livrée avec les questions de transmission, avant l'ouverture de l'appel IWD 2027.

## Décisions de l'équipe

- Conservation : le dossier complet reste **5 ans après la dernière édition** de la candidate ; ensuite nom, téléphone, email et photos sont effacés, le reste est gardé sans identité (historique, chiffres de l'accueil). Les talks publiés restent tant que la speakeuse est d'accord. Suppression sur demande à tout moment.
- Contact : **shespeaks@techiesconnect.org**, réponse sous 30 jours.
- Pas de démarche auprès de l'autorité.
- Modèles : la politique de Gabee et celle de Techies Connect.

## Ce qui est construit

1. Une page `/confidentialite`, en français et en anglais (langue du site, `?lang=fr|en` la force comme pour les articles), « Dernière mise à jour : décembre 2026 ». Sections : qui est responsable ; ce que nous recueillons ; pourquoi ; qui y a accès et où passent les données (serveur en Allemagne, sauvegardes Cloudflare R2, envoi des emails par Resend aux États-Unis, suggestions de sujets par Anthropic ou OpenAI aux États-Unis sans nom, numéro ni email) ; combien de temps (5 ans, puis effacement de l'identité ; sauvegardes effacées sous 8 semaines) ; tes droits ; cookies (langue, formulaire, connexion des coachs ; aucun cookie de mesure d'audience ni de publicité) ; loi applicable ; modifications.
2. Liens : en bas de toutes les pages (« Confidentialité » / « Privacy »), au début du formulaire (« En remplissant ce formulaire, tu acceptes que SheSpeaks utilise tes réponses pour t'accompagner. » + lien), et une aide sous la question « marraine » : « Si tu réponds oui ou peut-être, l'équipe SheSpeaks pourra te recontacter pour te proposer d'accompagner une candidate. Tu resteras libre d'accepter ou non. »

## Approches

Une seule raisonnable : une page du site comme `/articles` et `/talks`, textes dans `i18n.ts`. Écartées : un renvoi vers la politique de Techies Connect (générique, sans durée de conservation ni mention de l'IA) ; un document PDF (pas traduit avec le site, pas lié au formulaire).

## Hors chantier

L'effacement automatique après 5 ans (premières candidates : novembre 2031 ; noté dans la mémoire du projet).
