# 🚀 Publication automatique du script Google

Une fois ce réglage fait (**une seule fois**, 10 à 15 minutes), plus de
copier-coller : à chaque modification de `main` sur GitHub, le script Google
est **testé, publié, vérifié en ligne**, et **remis automatiquement à la
version précédente** si la vérification échoue.

> Tant que ce réglage n'est pas fait, rien ne change : la CI lance les tests
> et l'étape « Publication du script Google » est simplement ignorée.

## Comment ça marche

À chaque envoi sur GitHub (toutes branches) :

1. **Tests** (≈ 1 min) : 58 tests — script Google exécuté dans un faux
   environnement Google, application testée dans un vrai navigateur, script de
   publication testé (retours arrière compris), contrôles de cohérence.
2. **Si la branche est `main` et que les tests passent** :
   - la version du script **actuellement en ligne** est comparée au code de
     GitHub : identique → rien n'est publié ;
   - sinon : envoi du code, publication d'une **nouvelle version sur le
     déploiement existant** (l'adresse appelée par l'app ne change pas) ;
   - **vérification en ligne** : la nouvelle version doit répondre, puis des
     tests sans effet (faux email, faux lien) doivent passer ;
   - **échec → retour arrière automatique** sur la version précédente, et
     GitHub vous prévient par email.

En plus, une **surveillance quotidienne** (workflow « Surveillance ») teste le
script en ligne chaque matin et vous prévient s'il ne répond plus correctement.

## Sécurité

- L'autorisation Google est stockée dans les **secrets chiffrés** de GitHub,
  réservée à l'environnement `production`, **utilisable uniquement depuis
  `main`**. Elle n'apparaît jamais dans les journaux et n'est jamais donnée à
  une proposition de modification venant de l'extérieur.
- Les outils utilisés sont figés sur des versions précises (actions GitHub
  verrouillées par empreinte, `clasp` 3.4.1, l'outil officiel de Google).
- **Quel compte Google ?** Celui qui publie **aujourd'hui** le script : dans
  l'éditeur Apps Script, *Déployer → Gérer les déploiements*, ligne
  **« Exécuter en tant que »**. Le script en ligne fonctionne au nom du compte
  qui le publie (c'est lui qui envoie les emails et écrit dans le tableur et le
  dossier Drive). Utiliser un autre compte changerait l'expéditeur des emails
  et exigerait de lui donner accès au tableur et au dossier.
- L'autorisation donnée à `clasp` permet de gérer **les scripts Apps Script**
  de ce compte (pas de lire vos emails). Elle se **révoque en un clic** :
  [myaccount.google.com/permissions](https://myaccount.google.com/permissions)
  → *clasp* → *Supprimer l'accès*.
- Coût : **gratuit** (dépôt public : GitHub Actions illimité ; API Apps Script
  gratuite).

> ⚠️ Après la mise en place, **GitHub devient la seule source du script** :
> une modification faite directement dans l'éditeur Apps Script serait écrasée
> à la publication suivante. Toute modification passe par GitHub.

## Mise en place (une seule fois)

Il faut un ordinateur avec [Node.js](https://nodejs.org) (version 22 ou plus)
et le compte Google qui publie le script (voir « Quel compte » ci-dessus).

### 1. Autoriser l'accès au script par programme

Ouvrir [script.google.com/home/usersettings](https://script.google.com/home/usersettings)
avec ce compte → **API Google Apps Script : Activé**.

### 2. Obtenir l'autorisation Google (fichier `.clasprc.json`)

Dans un terminal de l'ordinateur :

```bash
npx @google/clasp@3.4.1 login
```

Le navigateur s'ouvre : choisir **le bon compte**, accepter. Un fichier
`.clasprc.json` est créé dans le dossier personnel (Mac/Linux :
`~/.clasprc.json` ; Windows : `C:\Users\<vous>\.clasprc.json`).

> 🔒 Ce fichier est une clé : ne l'envoyez à personne, ne le mettez jamais
> dans le dépôt. Il ne sert qu'à l'étape 4, puis on le supprime.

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
