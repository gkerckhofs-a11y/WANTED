# WANTED! — Western City

Version 0.8.5.0. Le jeu et son tableau organisateur utilisent le projet Firebase `wanted-9f7b9`, en région `europe-west1`. Les fiches, parties et scores des joueurs sont stockés sur Firestore. Cette archive contient les sources et les tests.

## Préparation en régie

Dans **Paramètres**, saisir la configuration et les règles, puis cliquer sur **Nouvelle partie**. Après confirmation, les réglages sont appliqués et la partie passe en préparation. Le PDF des cartes joueurs est téléchargeable dans le même onglet et dans **Contenu**, bouton **Cartes joueurs — PDF A4**. Il contient une carte par place prévue, avec le surnom et son QR, neuf par page A4. Les cartes déjà attribuées sont incluses. Dans **Live**, ouvrir, suspendre ou terminer la partie.

## Projection et animation

Le bouton **Grand écran** ouvre `/projection` dans un autre onglet. Déplacer cet onglet sur le projecteur en mode bureau étendu et appuyer sur **F**. Un autre ordinateur peut ouvrir le lien directement sans compte organisateur. **Échap** quitte le plein écran.

Le classement des bandes, les primes et les résultats des coups et duels suivent la partie. Les avis de recherche défilent par groupes de cinq. La rubrique **Annonces** diffuse un message sur les téléphones et la projection. Le palmarès nominatif des chasseurs n’est chargé qu’après clôture. L’écran utilise un compte anonyme distinct et ne s’abonne ni aux joueurs, ni aux duels, ni aux journaux privés. Les compteurs de la gazette démarrent à la mise à jour pour une partie déjà en cours et sont effacés à la partie suivante.

Dans **Live**, cliquer sur un compteur de joueurs pour ouvrir la liste filtrée. **Gérer** ouvre une fiche de modification. **Reprendre** relance le jeu après une pause. **Terminer** demande confirmation avant de figer les résultats.

## Comportements corrigés

- Les chasseurs restent anonymes pendant le jeu. Le classement nominatif est publié à la clôture. Les écrans joueurs reçoivent les tableaux par abonnement.
- La pause suspend les actions de jeu. « Terminer » fige les résultats. « Nouvelle partie » remet la session en préparation.
- Les duels affichent leurs commandes depuis chaque onglet et n’enregistrent les choix que pour la manche demandée. Les modèles et mises respectent les valeurs zéro autorisées.
- Après un sabotage, le porteur doit rendre son verdict. Un organisateur peut annuler une mission en cours. Les missions payées gardent leur résultat.
- Une fiche en duel peut être réinitialisée, son adversaire est alors libéré. Un changement de rôle ou de bande nécessite que la mission et le duel en cours soient terminés. Les brouillons de l’organisateur survivent aux inscriptions.
- Les trois types de cartes QR gardent leurs identifiants. Le décodeur est livré avec le jeu. L’impression est disponible depuis le tableau organisateur après connexion Google. L’ancienne planche publique est exclue de Hosting, même si son fichier existe encore dans un ancien dossier Cloud Shell.
- Une remise à zéro interrompue reprend avec la même opération. Les données d’autres sessions sont conservées. Les anciens journaux sans rattachement identifiable sont conservés.
- Les scripts d’initialisation et de remise à zéro du développement exigent l’émulateur local du projet `demo-wanted`.

## Rejouer les tests depuis la racine du dossier

Pour la simulation serveur, utiliser Node.js 22, npm et Java 21.

```bash
npm ci --prefix functions
npm ci --prefix scripts
GCLOUD_PROJECT=demo-wanted npx --yes firebase-tools@15.37.0 emulators:exec --project demo-wanted --only auth,firestore,hosting 'node tests/transport.mjs && node --test --test-concurrency=1 tests/*.cjs'
```

Le test HTTP utilise les véritables gestionnaires Firebase exposés sur un serveur Express local et les émulateurs Auth, Hosting et Firestore. Les autres scénarios couvrent la logique des fonctions, les règles de lecture, les courses entre actions et la reprise après interruption.

Les tests d’interface utilisent Chromium et WebKit en mode tactile à 390 × 844 et des réponses Firebase simulées. Les tests de décodage couvrent toutes les cartes imprimables.

```bash
python3 -m pip install -r tests/requirements.txt
python3 -m playwright install --with-deps chromium webkit
python3 tests/interface-audit.py
WANTED_BROWSER=webkit python3 tests/interface-audit.py
python3 tests/qr-audit.py
```

Les résultats de la vérification du 23 novembre 2026 figurent dans `recette/verification.json`. Le workflow GitHub Actions reprend les tests serveur, interface et QR. Il ne contient pas de déploiement automatique.

## Installation dans le dossier Cloud Shell existant

Le ZIP est organisé pour être décompressé directement dans `~/WANTED`. Conserver une copie du dossier existant avant de remplacer les fichiers. Comparer les fonctions, règles et index existants avec les sources reconstituées. Le client de référence provient de la version 0.8.4 et de six correctifs vérifiés sur Firebase Hosting le 23 novembre 2026.

L’interface, les fonctions et les règles fonctionnent ensemble. Pour une publication décidée par l’organisateur, effectuer d’abord un essai sur une copie de test. Pour publier la version validée depuis un compte autorisé, hors partie :

```bash
npm ci --prefix functions
firebase deploy --only firestore:rules,functions,hosting --project wanted-9f7b9
```

Recharger les pages ouvertes avant la reprise. La mise à jour conserve les cartes imprimées. Les anciens objectifs de mission déjà distribués sont nettoyés au prochain scan. Une planche déjà téléchargée reste utilisable. Aucune commande d’initialisation des données n’est nécessaire à la publication.
