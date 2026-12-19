# ⚽🏀 SorareValv

**Outil de scouting pour [Sorare](https://sorare.com), le jeu de fantasy sport à cartes de joueurs (football et NBA) : prédiction des scores, analyse des matchs et composition d'équipe optimisée sous contrainte de budget.**

Projet personnel conçu et développé de A à Z : back-end Node.js, front-end, connexion OAuth à l'API GraphQL de Sorare et déploiement. L'outil fonctionne en **lecture seule** : il n'achète, ne vend et ne compose jamais rien à la place de l'utilisateur.

![Node.js](https://img.shields.io/badge/Node.js_20+-339933?logo=nodedotjs&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black)
![GraphQL](https://img.shields.io/badge/GraphQL-E10098?logo=graphql&logoColor=white)
![OAuth 2.0](https://img.shields.io/badge/OAuth_2.0-3C3C3C?logo=auth0&logoColor=white)
![Zéro dépendance](https://img.shields.io/badge/dépendances-0-brightgreen)

<!-- 🔗 Démo en ligne : ajouter ici le lien Render une fois le site déployé -->

---

## 📸 Aperçu

| Accueil | Galerie de cartes | Composition d'équipe |
|---|---|---|
| ![Accueil](docs/screenshots/accueil.png) | ![Galerie](docs/screenshots/galerie.png) | ![Composition](docs/screenshots/composition.png) |

---

## ✨ Fonctionnalités

**Analyse des joueurs**
- **Score prévu** sous forme de fourchette, avec un niveau de confiance (Fiable / Moyen / Incertain), calculé à partir de la projection officielle et des moyennes sur 5 et 10 matchs
- **L5** : barres des 5 derniers scores et total
- **Colonne MATCH** : logos des équipes, cotes 1 / N / 2, classement, probabilités de clean sheet et de 3 buts
- **Fiche joueur** avec historique et prochains matchs

**Galerie et équipe**
- **Galerie de cartes** de l'utilisateur : rareté, édition (Shiny, Holo, Légendaire…) et bonus (+5 % à +30 %)
- **Composition football** : note, L5, bonus, prédiction par carte et **capitaine +50 %**, avec le détail du calcul
- **NBA** : plafond de **16 étoiles**, avec un filtre qui masque automatiquement les cartes trop chères pour le budget restant
- **Suivis** : liste de joueurs à surveiller, gardée dans le navigateur

**Recommandations**
- **Lineup NBA du soir** : les 5 joueurs qui rapportent le plus de points prévus dans le budget de 16 étoiles, avec la raison de chaque choix
- **Lineup football recommandée** : le meilleur joueur par poste parmi les prochains matchs, capitaine compris

**Interface**
- Page d'accueil animée (cartes interactives à faire tourner au survol, au clic ou au glisser)
- Écran de chargement avec progression
- Version mobile
- Thème de Noël automatique du 1er décembre au 6 janvier

---

## 🛠️ Stack technique

| Côté | Technologies |
|---|---|
| Back-end | Node.js 20+ (module `http` natif, ES modules), **aucune dépendance externe** |
| Front-end | HTML, CSS, JavaScript vanilla |
| API | API GraphQL de Sorare |
| Authentification | OAuth 2.0 |
| Hébergement | Render |

---

## 🧠 Points techniques

- **Optimisation de la lineup NBA** : recherche de la meilleure combinaison de 5 joueurs sous la contrainte des 16 étoiles, par un algorithme de **séparation et évaluation** (*branch and bound*) qui élague les combinaisons ne pouvant plus battre la meilleure trouvée
- **Modèle de prédiction** : moyenne pondérée de la projection officielle et des moyennes récentes, avec une fourchette et un niveau de confiance calculés selon l'écart entre les sources
- **Gestion des limites de l'API** : nouvelle tentative automatique sur les erreurs temporaires (429, 5xx) et **taille de page adaptative** (réduite automatiquement quand Sorare refuse une requête trop complexe)
- **Chargement parallèle** de la galerie, découpée par rareté et par poste
- **Caches en mémoire** pour les données publiques (scores, calendrier, lineup du soir), vidés régulièrement pour rester frais et limiter la mémoire

---

## 🔒 Sécurité

- **Le jeton Sorare ne quitte jamais le serveur** : il est gardé en mémoire, jamais envoyé au navigateur ni écrit sur le disque
- **Sessions** par cookie `HttpOnly` et `SameSite`, qui ne contient qu'un identifiant aléatoire de 256 bits (préfixe `__Host-` et attribut `Secure` en HTTPS)
- **Protection CSRF de la connexion OAuth** par un paramètre `state` aléatoire, comparé en temps constant
- **Expiration des sessions** après 12 h d'inactivité, et déconnexion immédiate possible
- **En-têtes de sécurité** : `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`
- **Secrets** uniquement dans les variables d'environnement, jamais dans le code
- **Données partagées limitées** : les caches communs aux visiteurs ne contiennent que des données publiques de joueurs

---

## 🚀 Lancer le projet en local

**Prérequis**
- Node.js 20 ou plus récent
- Une application OAuth Sorare avec l'adresse de retour `http://localhost:3210/callback`

Dans PowerShell, à la racine du projet :

```powershell
$env:SORARE_CLIENT_ID = Read-Host 'Client ID Sorare'
$secret = Read-Host 'Client Secret Sorare' -AsSecureString
$env:SORARE_CLIENT_SECRET = [System.Net.NetworkCredential]::new('', $secret).Password
Remove-Variable secret
$env:SORARE_REDIRECT_URI = 'http://localhost:3210/callback'
npm start
```

Ouvre ensuite http://localhost:3210 puis clique sur **Se connecter avec Sorare**.

> 💡 La lineup NBA du soir, sur la page d'accueil, utilise uniquement des données publiques : elle s'affiche même sans compte.

---

## ☁️ Déploiement sur Render

1. **New → Web Service**, choisir ce dépôt, commande de démarrage `npm start`
2. Dans **Environment**, ajouter les variables de `.env.example` : `SORARE_CLIENT_ID`, `SORARE_CLIENT_SECRET`, `SORARE_REDIRECT_URI` et `NODE_ENV=production`
3. Dans l'application OAuth Sorare, ajouter l'adresse de retour en ligne (par exemple `https://ton-site.onrender.com/callback`)

En production, le serveur redirige automatiquement vers le domaine officiel, et les cookies passent en `Secure` dès que l'adresse de retour est en HTTPS.

---

## 🔎 Script d'audit d'un joueur

`audit-player.mjs` vérifie l'historique public d'un joueur à partir de son identifiant Sorare (jusqu'à 20 matchs terminés, scores non définitifs exclus) :

```bash
node audit-player.mjs lionel-andres-messi-cuccittini 20
node audit-player.mjs lebron-james-19841230 20
```

---

## 📁 Structure

```
SorareValv/
├── site.mjs            # serveur HTTP : routes, OAuth, sessions, API, caches
├── lineup.mjs          # lineup NBA du soir : prédiction et optimisation
├── oauth-gallery.mjs   # chargement de la galerie de cartes
├── audit-player.mjs    # script d'audit de l'historique d'un joueur
├── public/             # front-end (HTML, CSS, JavaScript)
└── .env.example        # variables d'environnement attendues
```

---

## ⚠️ Avertissement

Projet personnel, **non affilié à Sorare**. Les scores prévus et les compositions recommandées sont des estimations, pas des garanties.

---

## 👤 Auteur

**Yanis Amand** · [@YanisTV](https://github.com/YanisTV) · [LinkedIn](https://www.linkedin.com/in/amandyanis/)
