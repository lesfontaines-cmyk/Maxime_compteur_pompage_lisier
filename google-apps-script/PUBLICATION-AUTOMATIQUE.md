# 🚀 Publication automatique du script Google

Une fois ce réglage fait (**une seule fois**, 10 à 15 minutes), plus de
copier-coller : à chaque modification de `main` sur GitHub, le script Google
est **testé, publié, vérifié en ligne**, et **remis automatiquement à la
version précédente** si la vérification échoue.

> Tant que ce réglage n'est pas fait, rien ne change : la CI lance les tests
> et l'étape « Publication du script Google » est simplement ignorée.

## Comment ça marche

À chaque envoi sur GitHub (toutes branches) :

1. **Tests** (≈ 2 min) : 70 tests — script Google exécuté dans un faux
   environnement Google, application testée dans un vrai navigateur, script de
   publication testé (retours arrière compris), contrôles de cohérence.
2. **Si la branche est `main` et que les tests passent** :
   - la version du script **actuellement en ligne** est comparée au code de
     GitHub : identique → rien n'est publié ;
   - sinon : envoi du code, publication d'une **nouvelle version sur le
     déploiement existant** (l'adresse appelée par l'app ne change pas) ;
   - chaque étape est **revérifiée chez Google** (l'outil `clasp` peut
     annoncer un succès alors que Google a refusé) ;
   - **vérification en ligne** : la nouvelle version doit répondre, puis des
     tests sans effet (faux email, faux lien) doivent passer ;
   - **échec → retour arrière automatique** sur la version précédente (lui
     aussi revérifié), et GitHub vous prévient par email ;
   - une **ancienne CI relancée** ne republie jamais un code dépassé.

En plus, une **surveillance quotidienne** (workflow « Surveillance ») teste le
script en ligne chaque matin et vous prévient s'il ne répond plus correctement.

## Sécurité : ce qu'il faut savoir

### Ce que la clé donne (sans enjoliver)

La mise en place crée une **clé d'accès Google** (fichier `.clasprc.json`)
rangée dans GitHub. Avec la procédure ci-dessous, elle est limitée à **4
droits** : lire et modifier le code des projets Apps Script du compte, gérer
leurs déploiements, et lire l'adresse email du compte. Elle ne donne **pas**
d'accès direct à Gmail, Drive ou aux tableurs.

**Mais** : quelqu'un qui aurait cette clé pourrait modifier puis republier le
script, et le script en ligne fonctionne **au nom du compte Google** avec tous
ses droits (tableur, dossier Drive, envoi d'emails). En pratique, la clé vaut
donc presque un mot de passe de ce compte pour tout ce que fait le script — et
pour les autres projets Apps Script du compte. Elle est protégée en conséquence.

### Les protections en place

- **Droits réduits au minimum** : la connexion (étape 2) demande les 4 droits
  ci-dessus seulement, au lieu de la quinzaine (Drive, journaux…) que demande
  `clasp` par défaut.
- **Coffre-fort GitHub** : la clé est un secret chiffré, réservé à
  l'environnement `production`, **utilisable uniquement par la branche
  `main`**. Elle n'apparaît jamais dans les journaux (masquée par GitHub) et
  n'est jamais transmise à une proposition de modification venant de
  l'extérieur (*fork*). Seules les personnes ayant le droit d'écrire dans le
  dépôt peuvent déclencher une publication.
- **Outils figés** : les actions GitHub sont verrouillées par empreinte, et
  `clasp` 3.4.1 (l'outil officiel de Google) **avec ses ~300 dépendances** est
  verrouillé par `tools/clasp/package-lock.json` (empreinte vérifiée à chaque
  installation, aucun script d'installation exécuté). Une version piégée
  publiée plus tard ne peut donc pas s'inviter. Cela ne garantit pas que la
  version figée est parfaite : c'est la dernière publiée par Google (vérifiée en décembre 2026).
- **Garde-fous testés** : des tests vérifient à chaque envoi que ces
  protections sont toujours là (empreintes, droits réduits, clé non exposée
  aux commandes).
- **Facultatif, recommandé** : dans *Settings → Environments → production*,
  cocher **Required reviewers** et s'ajouter : chaque publication attendra
  alors votre clic « Approve » dans GitHub.
- **Révocation en un clic** :
  [myaccount.google.com/permissions](https://myaccount.google.com/permissions)
  → *clasp* → *Supprimer l'accès*. À faire immédiatement en cas de doute.

### Quel compte Google ?

**Celui qui publie aujourd'hui le script** : dans l'éditeur Apps Script,
*Déployer → Gérer les déploiements*, ligne **« Exécuter en tant que »**. C'est
aussi l'expéditeur des emails d'invitation et de mot de passe.

Pourquoi pas un compte Google dédié à la publication ? Parce que le script en
ligne fonctionne **au nom du compte qui le publie**. Publier depuis un autre
compte changerait l'expéditeur des emails, obligerait à donner à ce compte
l'accès au tableur et au dossier Drive, et ce compte aurait finalement les
mêmes pouvoirs : aucun gain de sécurité, plus de complexité.

### Coût

**Gratuit** : le dépôt est public, les minutes GitHub Actions sont donc
illimitées (≈ 3 min par envoi) ; l'API Apps Script est gratuite.

> ⚠️ Après la mise en place, **GitHub devient la seule source du script** :
> une modification faite directement dans l'éditeur Apps Script serait écrasée
> à la publication suivante. Toute modification passe par GitHub.

## Mise en place (une seule fois)

Il faut un ordinateur avec [Node.js](https://nodejs.org) (version 22 ou plus)
et le compte Google qui publie le script (voir « Quel compte » ci-dessus).

### 1. Autoriser l'accès au script par programme

Ouvrir [script.google.com/home/usersettings](https://script.google.com/home/usersettings)
avec ce compte → **API Google Apps Script : Activé**.

### 2. Obtenir la clé Google à droits réduits (fichier `.clasprc.json`)

Télécharger le dépôt : page GitHub du dépôt → **Code → Download ZIP**, puis
décompresser. Dans un terminal, depuis le dossier décompressé :

```bash
cd tools/clasp
```

```bash
npm ci --ignore-scripts
```

```bash
npm run connexion
```

Le navigateur s'ouvre : choisir **le bon compte**. Google affiche la liste des
droits demandés : ils doivent concerner **uniquement les projets et
déploiements Apps Script** et l'adresse email du compte. Si Drive, Gmail ou
les tableurs apparaissent, **refuser** : la commande n'a pas été lancée depuis
`tools/clasp`.

Un fichier `.clasprc.json` est créé dans le dossier personnel (Mac/Linux :
`~/.clasprc.json` ; Windows : `C:\Users\<vous>\.clasprc.json`).

> 🔒 Ce fichier est la clé décrite plus haut : ne l'envoyez à personne (ni par
> email, ni dans une discussion), ne le mettez jamais dans le dépôt. Il ne sert
> qu'à l'étape 4, puis on le supprime.

### 3. Relever les deux identifiants

Dans l'éditeur Apps Script :

- **ID du script** : ⚙️ *Paramètres du projet* → *ID du script*.
- **ID du déploiement** : *Déployer → Gérer les déploiements* → le déploiement
  actif → *ID de déploiement*. Il commence par `AKfycb` et doit être **le même**
  que dans l'adresse appelée par l'app (`ENDPOINT_URL` dans `app.js`,
  actuellement `AKfycbwP7ZXH…`). La publication refuse de démarrer sinon.

### 4. Enregistrer la configuration dans GitHub

Dépôt GitHub → **Settings → Environments → New environment** → nom :
`production` → *Configure environment* :

1. **Deployment branches and tags** → *Selected branches and tags* → ajouter
   `main`.
2. **Environment secrets → Add secret** : nom `CLASPRC_JSON`, valeur = **tout
   le contenu** du fichier `.clasprc.json`.
3. **Environment variables → Add variable** :
   - `APPS_SCRIPT_ID` = l'ID du script ;
   - `APPS_SCRIPT_DEPLOYMENT_ID` = l'ID du déploiement.

Puis **supprimer** le fichier `.clasprc.json` de l'ordinateur.

### 5. Essai à blanc (ne publie rien)

Dépôt GitHub → **Actions → CI → Run workflow** → branche `main` → cocher
**« Essai à blanc »** → *Run workflow*. Le résumé doit indiquer
« configuration Google OK ». Sinon, le message d'erreur dit quoi corriger.

C'est terminé : la prochaine modification de `main` qui touche
`google-apps-script/Code.gs` sera publiée automatiquement.

## Au quotidien

- **Voir ce qui tourne en ligne** : ouvrir l'adresse `/exec` du script dans un
  navigateur → champ `build` = référence du commit GitHub publié (`manuel` si
  le code a été collé à la main).
- **Republier sans changement** : *Actions → CI → Run workflow* → cocher
  « Republier ».
- **Revenir en arrière à la main** : *Déployer → Gérer les déploiements* → ✏️ →
  choisir une version précédente → *Déployer*.
- **Surveillance** : *Actions → Surveillance*. GitHub suspend les tâches
  planifiées d'un dépôt sans activité depuis 60 jours : il suffit alors de
  cliquer sur *Enable workflow*.
- **Tests en local** : `npm ci` puis `npm test`.
- **Limite de 200 versions** : Google limite un projet Apps Script à 200
  versions. Si la publication échoue avec ce message, supprimer d'anciennes
  versions dans l'éditeur Apps Script (*Historique du projet*), puis relancer
  la CI.
