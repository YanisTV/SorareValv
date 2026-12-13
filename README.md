# SorareValv — premier site local

Le site affiche ta galerie Sorare, permet de rechercher les cartes déjà chargées et ouvre une fiche avec les derniers scores du joueur sélectionné. Il fonctionne en lecture seule sur ton ordinateur.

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
& 'C:\Users\Skize\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' .\site.mjs
```

Garde cette fenêtre PowerShell ouverte. Dans ton navigateur, ouvre [http://localhost:3210](http://localhost:3210), clique sur **Se connecter avec Sorare**, puis autorise la connexion.

La galerie se charge par pages de 50 cartes. **Charger la suite** ajoute la page suivante; la recherche porte sur les cartes déjà chargées. Les moyennes des lignes visibles se chargent automatiquement, deux joueurs à la fois, pour éviter de demander tout l’historique des 1 500 cartes. Sélectionne une carte pour ouvrir sa fiche complète, ou clique sur **+** pour l’ajouter à l’équipe. Tu peux aussi glisser une carte sur un emplacement du terrain.

Clique sur le losange à côté d’un joueur pour l’ajouter à **Suivis**. Le filtre **Suivis** affiche uniquement cette sélection; elle reste enregistrée dans le navigateur et est séparée entre football et basketball.

La galerie présente le portrait du joueur, sa position, ses étoiles, la projection Sorare avec son grade et sa fiabilité, ses moyennes L5/L10 et son prochain match avec l’indication domicile/extérieur.

Le terrain affiche cinq emplacements Arcade au football (gardien, défenseur, milieu, attaquant, extra). En NBA, l’équipe affiche cinq joueurs; l’étoile choisit le MVP, dont le L10 est exclu du cap affiché. La projection additionne les moyennes L5 disponibles : AA+DS au football, score total en NBA. La composition reste locale dans le navigateur et n’est pas envoyée à Sorare.

Le logo est repris depuis le fichier fourni et intégré à l’écran de connexion et à l’en-tête.

Pour arrêter le site, fais `Ctrl+C` dans la fenêtre PowerShell. Le jeton OAuth reste en mémoire pendant que le site tourne; il n'est ni affiché, ni écrit sur le disque, ni envoyé au navigateur. Fermer le serveur efface ce jeton. Le prototype ne fait aucune action d'achat, de vente ou de composition.

Ne colle pas ton Client Secret ni un jeton Sorare dans ce chat.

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
