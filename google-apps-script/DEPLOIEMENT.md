# Mise en place de la synchronisation Google Sheet

Ce guide explique comment relier l'application **Compteur Lisier** à un tableur
Google, pour qu'**une nouvelle ligne soit ajoutée automatiquement à chaque
pompage enregistré**, et que le **bordereau PDF signé** soit **archivé dans un
dossier Google Drive**.

> **Pourquoi un Google Sheet et pas un fichier Excel (.xlsx) ?**
> Une application web ne peut pas modifier directement un fichier `.xlsx` posé
> sur un Google Drive. En revanche, elle peut écrire dans un **Google Sheet**
> via un petit script. Un Google Sheet se comporte comme Excel et peut être
> **téléchargé en `.xlsx` à tout moment** (menu *Fichier → Télécharger →
> Microsoft Excel*). C'est la méthode recommandée, gratuite et fiable.

---

## Étape 1 — Ouvrir le tableur (déjà prêt)

Le tableur Google et le dossier des bordereaux existent déjà, et le script
[`Code.gs`](./Code.gs) est **pré-configuré avec leurs identifiants**
(`SHEET_ID` et `FOLDER_ID` en haut du fichier) — **rien à modifier dans le
code**.

1. Ouvrir le **Google Sheet** de l'exploitation (le tableur « pompage lisier »).

## Étape 2 — Coller le script

1. Dans le tableur : menu **Extensions → Apps Script**.
2. Un nouvel onglet s'ouvre avec un fichier `Code.gs` d'exemple.
3. **Tout sélectionner et supprimer**, puis **copier-coller** l'intégralité du
   fichier [`Code.gs`](./Code.gs) de ce dépôt (déjà configuré, ne rien changer).
4. Cliquer sur l'icône **💾 Enregistrer** (ou Ctrl/Cmd + S).

## Étape 3 — Déployer en application web

1. En haut à droite, cliquer sur **Déployer → Nouveau déploiement**.
2. Cliquer sur l'engrenage ⚙️ à côté de « Sélectionner le type » puis choisir
   **Application Web**.
3. Renseigner :
   - **Description** : `Compteur Lisier`
   - **Exécuter en tant que** : **Moi** (votre compte)
   - **Qui a accès** : **Tout le monde**
     *(indispensable pour que les téléphones puissent envoyer les données)*
4. Cliquer sur **Déployer**.

## Étape 4 — Autoriser (première fois seulement)

Google demande une autorisation la première fois :

1. Cliquer sur **Autoriser l'accès**, choisir votre compte Google.
2. Un écran « **Google n'a pas validé cette application** » peut apparaître
   (c'est normal, c'est *votre* script) :
   cliquer sur **Paramètres avancés**, puis
   **Accéder à « Compteur Lisier » (non sécurisé)**.
3. Cliquer sur **Autoriser**.

## Étape 5 — Copier l'adresse

Après le déploiement, Google affiche une **URL d'application Web** qui se termine
par **`/exec`**, par exemple :

```
https://script.google.com/macros/s/AKfycb.../exec
```

**Copier cette adresse.**

## Étape 6 — Inscrire l'adresse dans l'application

L'adresse du script est **écrite en dur dans le code** (l'opérateur n'a rien à
configurer). Il suffit de renseigner **une seule fois** la constante
`ENDPOINT_URL`, tout en haut du fichier [`app.js`](../app.js) :

```js
var ENDPOINT_URL = "https://script.google.com/macros/s/AKfycb.../exec";
```

Puis pousser la modification (elle se déploiera automatiquement sur le site).
En pratique : **communiquez l'adresse `/exec` à l'administrateur du projet**, qui
l'inscrira dans `app.js`.

> L'adresse `/exec` est déjà renseignée dans `app.js` (constante `ENDPOINT_URL`).

## Étape 7 — Créer les accès (comptes) et vérifier

L'application est **protégée par un login** : aucun enregistrement n'est accepté
sans compte valide. Voir la section **« Comptes & accès sécurisé »** ci-dessous
pour créer un premier accès, puis :

1. Ouvrir l'application, **se connecter** avec l'email + le mot de passe choisi.
2. Sur l'écran **Saisie**, saisir un volume et appuyer sur **Enregistrer le
   pompage**, puis signer.
3. Retourner dans le tableur Google : **une nouvelle ligne** doit être apparue
   (colonnes *Entreprise · Adresse · Intervenant* issues du **compte**, la
   *Destination* et le lien du *Bordereau* chacun dans sa colonne). C'est la
   seule preuve fiable que l'envoi est arrivé : l'application n'affiche plus de
   badge d'envoi.

---

## Comptes & accès sécurisé (login)

L'accès est **imposé côté serveur** (ce script) : le login de l'application n'est
qu'un écran, c'est le script qui vérifie l'identité avant toute écriture. Les
comptes sont stockés dans une feuille technique masquée **« Utilisateurs »**
(mots de passe **hachés + salés**, jamais en clair).

### Créer un accès pour quelqu'un — le plus simple : le menu

Un menu **« Compteur Lisier »** apparaît directement dans la barre de menus du
**tableur** (à côté de *Fichier, Édition…*). Depuis là, aucune ligne de code à
écrire :

1. Ouvrir le **tableur** (pas l'éditeur de code). *Si le menu n'apparaît pas,
   recharger la page du tableur : il se crée à l'ouverture.*
2. Menu **Compteur Lisier → ➕ Inviter un utilisateur…**
3. Taper l'**adresse email** dans la fenêtre qui s'ouvre, valider.
4. La personne reçoit **un email** avec un lien. En l'ouvrant **depuis son
   téléphone**, l'application lui propose de **choisir son mot de passe et son
   identité** (nom, raison sociale, n° et rue, code postal, ville — qui
   figureront sur ses bordereaux).

> La **première** utilisation du menu demande une autorisation Google (envoi
> d'emails) : accepter.

Le même menu propose aussi **🔑 Réinitialiser un mot de passe…**,
**✏️ Modifier un utilisateur (identité, adresse)…**, **🚫 Désactiver un accès…**
et **👥 Lister les utilisateurs** (les comptes dont il manque le code postal ou
la ville sont signalés « ⚠️ adresse incomplète »), ainsi que **🛠️ Réparer les
données (après mise à jour)** (voir « Mettre à jour le script plus tard »).

### Corriger l'identité ou l'adresse d'un utilisateur

Menu **Compteur Lisier → ✏️ Modifier un utilisateur…** : saisir l'email, puis
chaque champ s'affiche avec sa **valeur actuelle** (nom, raison sociale,
n° et rue, code postal, ville). **Laisser vide = conserver** la valeur.
Le **mot de passe n'est jamais modifiable** ici (utiliser « Réinitialiser »).
Le téléphone de l'utilisateur récupère les nouvelles informations à la
prochaine ouverture de l'application (avec réseau), sans se reconnecter.

> Les infos sont aussi visibles/modifiables directement dans la feuille masquée
> **Utilisateurs** (colonnes *Nom, Raison, Adresse, CodePostal, Ville*), mais
> le menu est plus sûr (contrôle du code postal, pas de risque de toucher aux
> colonnes de mot de passe / sessions).

### Équivalent en ligne de commande (éditeur Apps Script)

Si tu préfères l'éditeur, les mêmes actions existent en fonctions (écrire l'appel
en bas du fichier puis **Exécuter**) :

| Fonction | Effet |
|---|---|
| `inviteUser("email")` | Crée un accès (ou ré-invite) et envoie le lien d'inscription. |
| `resetUserPassword("email")` | Envoie un lien « nouveau mot de passe » (compte actif : mot de passe seul ; compte invité/désactivé : inscription complète). |
| `modifierUtilisateur("email", { codePostal: "38270", ville: "Beaufort" })` | Modifie l'identité (champs : `nom`, `raison`, `adresse`, `codePostal`, `ville`) — jamais le mot de passe. |
| `deactivateUser("email")` | Désactive l'accès et **révoque toutes ses sessions**. |
| `listUsers()` | Liste les comptes et leur statut (dans le journal d'exécution). |

> **Autorisation Gmail.** L'envoi des emails d'invitation utilise votre compte
> Google. Au **premier** `inviteUser` (ou au redéploiement après cette mise à
> jour), Google redemandera une autorisation (« Envoyer des emails en votre
> nom ») : acceptez-la.

> **Astuce.** Le lien d'inscription est aussi affiché dans le **journal
> d'exécution** d'Apps Script (utile si l'email met du temps à arriver).

---

## Mettre à jour le script plus tard

> 💡 **Publication automatique** : une fois
> [`PUBLICATION-AUTOMATIQUE.md`](PUBLICATION-AUTOMATIQUE.md) mis en place,
> plus rien à faire à la main — GitHub teste, publie et vérifie le script à
> chaque modification de `main`. La méthode manuelle ci-dessous reste valable
> en attendant.

Si le fichier `Code.gs` change :

1. Coller la nouvelle version dans l'éditeur Apps Script, **Enregistrer**.
2. **Déployer → Gérer les déploiements** → cliquer sur le déploiement dont
   l'**ID** est celui de l'adresse inscrite dans [`app.js`](../app.js)
   (`ENDPOINT_URL`, `…/macros/s/<ID>/exec` ; aujourd'hui `AKfycbwP7ZXH…`) →
   crayon ✏️ → **Version : Nouvelle version** → **Déployer**. Si Google demande
   une autorisation, l'accepter (voir Étape 4).
3. L'URL `/exec` **reste la même** : rien à modifier dans l'application.
4. **Vérifier** : ouvrir l'adresse `/exec` dans un navigateur. Elle doit
   afficher `"build":"manuel"` (code collé à la main) ou la référence GitHub.
   Sans champ `build`, c'est encore l'ancien code : l'étape 2 a visé le mauvais
   déploiement.
5. Dans le tableur : **recharger la page (F5)** pour que le menu se mette à
   jour, puis menu **Compteur Lisier → 🛠️ Réparer les données**, une fois
   (sans risque à relancer). Le compte rendu liste les comptes dont il faut
   compléter le code postal et la ville (**✏️ Modifier un utilisateur**).

> ⚠️ **Ordre important** : publier (étape 2) **avant** de réparer (étape 5),
> sinon l'ancien code continue d'écrire des lignes à corriger.

> ⚠️ **L'étape 2 est indispensable.** « Enregistrer » ne met à jour que le
> **menu du tableur**. L'application des téléphones, elle, appelle la **version
> publiée** : tant que l'étape 2 n'est pas faite, elle continue d'utiliser
> l'ancien code. Ne **jamais** utiliser « Nouveau déploiement » : cela crée une
> autre adresse que l'application n'appelle pas (c'est ce qui s'est produit le
> 10 novembre 2026 : jusqu'en décembre, les clients ont utilisé le script du
> 24 juillet). Dans « Gérer les déploiements », modifier celui qui existe déjà,
> et **archiver** les autres : chacun est une adresse publique toujours active.
>
> 🔙 **Revenir en arrière** : même écran, crayon ✏️, choisir la version
> précédente → *Déployer*. Attention : une version antérieure au 26/10/2026
> écrirait de nouveau le lien du bordereau dans la colonne « Destination ».

## Questions fréquentes

- **Faut-il un abonnement ?** Non, Apps Script et Google Sheets sont gratuits
  pour cet usage.
- **Plusieurs téléphones / utilisateurs ?** Oui : chaque personne se connecte
  avec **son propre compte**. Toutes les saisies arrivent dans le même tableur,
  avec l'identité de chaque intervenant.
- **Un pompage saisi hors ligne ?** Le téléphone le garde et l'envoie tout seul
  dès que la connexion revient. Grâce à l'anti-doublon, un même pompage n'est
  jamais compté deux fois.
- **Mot de passe oublié ?** L'utilisateur se débrouille **seul** : sur l'écran
  de connexion, lien **« Mot de passe oublié ? »** → il saisit son email → il
  reçoit un lien (valable **24 h**, utilisable **une seule fois**) qui lui demande
  **uniquement** un nouveau mot de passe (son identité est conservée). Il est
  alors connecté, et **ses autres appareils sont déconnectés**.
  - Seuls les comptes **actifs** reçoivent l'email ; un compte désactivé ou une
    inscription jamais terminée ne reçoit rien (message identique à l'écran, pour
    ne pas révéler quels emails ont un compte).
  - Anti-abus : au plus **un email toutes les 5 minutes** par compte, et
    service suspendu jusqu'au lendemain quand il ne reste que 20 emails dans le
    quota du jour du compte Google (réserve pour les invitations de
    l'administrateur).
  - Rien reçu ? Vérifier les spams, puis l'administrateur peut toujours utiliser
    **🔑 Réinitialiser un mot de passe…** (lien valable 72 h).
- **Récupérer un vrai fichier Excel ?** Dans le tableur : *Fichier → Télécharger
  → Microsoft Excel (.xlsx)*.
- **Où sont rangés les bordereaux PDF signés ?** Dans un dossier
  **« Bordereaux pompage lisier »** créé automatiquement **à côté du tableur**
  (même dossier Drive). La colonne *Bordereau* du tableur contient le lien direct
  vers chaque PDF. Pour imposer un autre dossier, collez son identifiant dans la
  variable `FOLDER_ID` en haut du script.
- **Google demande une autorisation « Voir et gérer les fichiers Google Drive » ?**
  C'est normal et nécessaire : le script doit pouvoir **enregistrer les PDF**
  dans votre Drive. Acceptez. (Si vous aviez déjà déployé la version sans PDF,
  refaites *Déployer → Gérer les déploiements → Nouvelle version* : Google
  redemandera l'autorisation Drive.)
