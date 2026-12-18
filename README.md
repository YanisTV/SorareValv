# SorareValv — V1.0

Outil de scouting Sorare (Football et NBA) qui tourne en local, en **lecture seule**. Conçu par **Skize**.

## Nouveautés de la V1

- **Page d’accueil** animée : logo SorareValv, cartes bonus interactives (survol, clic ou glisser pour les faire tourner), zone « Les nouveautés à venir ».
- **Écran de chargement** avec étapes, anneau de progression et cartes en orbite.
- **Galerie** : rareté, édition de la carte (Shiny, Holo, Four Suits, Légendaire…) et badge de bonus (+5 %, +10 %, +15 %, +30 %).
- **Score prévu** sous forme de fourchette avec un niveau de confiance (Fiable / Moyen / Incertain). C’est une estimation, pas une garantie.
- **Colonne MATCH** : logos des équipes, cotes 1 / N / 2, classement, cotes clean sheet et 3 buts.
- **L5** : barres des 5 derniers scores (AA + DS) et total L5.
- **Composition football** façon Sorare Buddy : note, L5, bonus, prédiction par carte, **capitaine +50 %**, et détail du score prédit (Base × (1 + bonus carte + capitaine)).
- **NBA** : plafond de **16 étoiles**, avec un filtre qui masque les cartes trop chères pour le budget restant.

## Nouveautés de la V1.2

- **Lineup du soir (NBA)** : les 5 joueurs qui rapportent le plus de points prévus pour un soir de match, dans le budget de 16 ★ (et le cap 120 hors MVP en option), avec le MVP choisi et la raison de chaque choix. Bouton « Appliquer à mon équipe ».
- **Lineup recommandée (football)** : le meilleur joueur par poste parmi les prochains matchs, capitaine compris.
- **Mode Noël** (1er décembre – 6 janvier) : neige, guirlande, bonnet sur le logo. `?noel=1` / `?noel=0` / `?noel=auto` pour forcer.
- La recommandation est une aide à la décision, pas une garantie.

## Lancer le site

- Node.js 20 ou plus récent.
- Une application OAuth Sorare avec l'adresse de retour `http://localhost:3210/callback`.

Dans PowerShell, ouvre le dossier `SorareValv-prototype`, configure les identifiants de l'application Sorare puis lance le serveur :

```powershell
$env:SORARE_CLIENT_ID = Read-Host 'Client ID Sorare'
$secret = Read-Host 'Client Secret Sorare' -AsSecureString
$env:SORARE_CLIENT_SECRET = [System.Net.NetworkCredential]::new('', $secret).Password
Remove-Variable secret
$env:SORARE_REDIRECT_URI = 'http://localhost:3210/callback'
node .\site.mjs
```

Garde cette fenêtre PowerShell ouverte. Dans ton navigateur, ouvre [http://localhost:3210](http://localhost:3210), clique sur **Se connecter avec Sorare**, puis autorise la connexion.

La galerie se charge par pages (50 cartes, réduites automatiquement si Sorare refuse une requête trop lourde). Sélectionne une carte pour ouvrir sa fiche, clique sur **+** ou glisse-la sur le terrain pour l’ajouter à l’équipe. Le losange ajoute un joueur aux **Suivis**. La composition et les suivis restent dans le navigateur et ne sont jamais envoyés à Sorare.

Pour arrêter le site, fais `Ctrl+C` dans la fenêtre PowerShell. Le site ne fait aucune action d'achat, de vente ou de composition.

## Sessions et sécurité

- Chaque navigateur a sa propre session : un cookie `HttpOnly` qui contient seulement un identifiant aléatoire. Le jeton Sorare reste en mémoire sur le serveur; il n'est jamais envoyé au navigateur ni écrit sur le disque.
- Une session expire après 12 h d’inactivité. **Déconnecter** la supprime tout de suite. Redémarrer le serveur efface toutes les sessions.
- La connexion OAuth est protégée par un `state` aléatoire propre à chaque navigateur.
- Les caches partagés ne contiennent que des données publiques de joueurs (scores, moyennes, calendrier). Ils sont vidés toutes les 15 minutes.
- Ne mets jamais ton Client Secret ni un jeton Sorare dans le code, dans un commit ou dans un chat.

## Mettre en ligne (Render)

1. Sur Render : **New → Web Service**, choisis le dépôt GitHub. Commande de démarrage : `npm start`.
2. Dans **Environment**, ajoute les variables de `.env.example` avec tes vraies valeurs (`SORARE_CLIENT_ID`, `SORARE_CLIENT_SECRET`, `SORARE_REDIRECT_URI`, `NODE_ENV=production`).
3. Dans ton application OAuth Sorare, ajoute l’adresse de retour en ligne, par exemple `https://ton-site.onrender.com/callback`.

En production (`NODE_ENV=production` ou sur Render), le serveur écoute sur toutes les adresses. Si l’adresse de retour est en `https://`, les cookies sont marqués `Secure`.

## Ajouter une nouveauté à venir

Dans `public/index.html`, section `#lp-roadmap` : une balise `<article>` par idée, avec son statut dans `<span class="lp-status">` (ajoute `is-wip` pour « À l’étude »).

## Vérifier un historique public

Le script `audit-player.mjs` permet de vérifier un historique public à partir du slug Sorare d'un joueur. Il récupère jusqu'à 20 apparitions terminées et ignore les scores non définitifs dans les moyennes.

- Node.js 20 ou plus récent.
- Connexion Internet.

Depuis PowerShell, dans ce dossier :

```powershell
node .\audit-player.mjs lionel-andres-messi-cuccittini 20
node .\audit-player.mjs lebron-james-19841230 20
```

Le premier argument est le slug du joueur Sorare. Le second est le nombre maximal d'apparitions terminées (1 à 20). Les requêtes se font par lots de cinq pour rester sous les limites de complexité des requêtes publiques observées.

## Indicateurs des fiches

- Football : score AA et DS moyen sur les cinq dernières apparitions terminées; indice AA pondéré sur quatre blocs de cinq apparitions quand 20 scores définitifs sont accessibles.
- Basketball : score total moyen sur les cinq dernières apparitions, statistiques détaillées et indice pondéré sur le score total quand 20 scores définitifs sont accessibles. L'API interrogée ne renvoie pas de champs AA/DS individuels pour les scores NBA; le site ne fabrique pas cette décomposition.

Les statuts de score non définitifs sont exclus des calculs. L'historique peut être incomplet selon le joueur.
