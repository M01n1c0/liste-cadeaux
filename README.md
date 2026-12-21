# Liste de cadeaux

Petit site de liste de cadeaux pour la famille.

- Chacun ajoute ses idées (titre, lien, prix, précisions).
- Tout le monde voit les listes des autres, peut réserver un cadeau ou le marquer comme acheté, et peut suggérer des idées pour quelqu'un.
- La personne qui reçoit ne voit ni ce qui est réservé ou acheté, ni les idées ajoutées par les autres pour elle. C'est garanti par les règles de sécurité Firestore, pas seulement par l'affichage.
- L'accès est protégé par un « code famille ».

Hébergement : GitHub Pages (le site) et Firebase (connexion + base de données), le tout gratuit.

## Mise en place (une seule fois)

### 1. Créer le projet Firebase
1. Aller sur https://console.firebase.google.com et cliquer sur « Créer un projet » (Google Analytics : inutile).
2. Dans le projet, cliquer sur l'icône Web `</>` pour ajouter une application Web. Donner un nom, ne pas cocher Firebase Hosting.
3. Copier le bloc `firebaseConfig` affiché et le coller dans `config.js` (remplacer les valeurs `A_REMPLACER`).

### 2. Activer la connexion
1. Menu « Authentication » > « Commencer ».
2. Onglet « Mode de connexion » : activer « Google » et « Adresse e-mail/Mot de passe ».
3. Onglet « Paramètres » > « Domaines autorisés » > ajouter `TON-PSEUDO-GITHUB.github.io`.

### 3. Créer la base de données
1. Menu « Firestore Database » > « Créer une base de données » > région `europe-west` > mode production.
2. Onglet « Règles » : remplacer tout le contenu par celui du fichier `firestore.rules`, puis « Publier ».
3. Onglet « Données » : créer une collection `meta`, avec un document d'ID `access` contenant un champ `code` (type string) = le code famille de ton choix.

### 4. Mettre le site en ligne
1. Dans le dépôt GitHub : Settings > Pages > Source « Deploy from a branch », branche `main`, dossier `/ (root)`.
2. Le site est disponible après une minute à l'adresse `https://TON-PSEUDO-GITHUB.github.io/NOM-DU-DEPOT/`.

### 5. Inviter la famille
Envoyer le lien du site et le code famille. Chacun se connecte (Google ou e-mail), indique son prénom et le code.
Sur téléphone, « Ajouter à l'écran d'accueil » permet de l'ouvrir comme une appli.

## Changer le code famille
Modifier le champ `code` du document `meta/access` dans Firestore. Les personnes déjà inscrites gardent leur accès.

## Retirer quelqu'un
Dans Firestore, supprimer son document dans la collection `users` (et éventuellement son compte dans Authentication).
