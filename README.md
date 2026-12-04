# 💧 Compteur Lisier — Charles Murgat

Application **PWA** (installable sur téléphone, fonctionne hors-ligne) pour
comptabiliser les volumes de **lisier pompés**.

> **Identité visuelle** reprise de l'application sœur *Pointage CM* : charte
> Charles Murgat (crème `#f5f0e8`, or `#7a5020`, brun `#141008`), polices
> *Cormorant Garamond* + *Jost*, et logo de marque commun.

- **Accès sécurisé par login** (email + mot de passe) — l'app est protégée
  côté serveur (voir le guide de déploiement). Les comptes sont créés par
  l'administrateur, qui envoie un lien d'inscription par email.
- **Identité de l'opérateur rattachée au compte** (nom, raison sociale,
  n° et rue, code postal, ville), choisie une fois à l'inscription, imprimée sur
  les bordereaux et **modifiable par l'administrateur** (hors mot de passe)
- Champ de saisie du **volume en litres**
- Bouton **Enregistrer**
- **Signature au doigt** (pop-up) à chaque pompage, puis génération d'un
  **bordereau PDF signé** — mise en page **inspirée du CERFA n°12571*01** —
  **archivé dans un dossier Google Drive**
- Chaque enregistrement ajoute **une ligne dans un tableur Google** (avec le lien
  vers le bordereau PDF)
- Page **Historique** conservée **en cache sur chaque téléphone**
  (pas de synchronisation de l'historique avec le tableur), avec re-téléchargement
  du bordereau

> ⚠️ **Nature du document** — le bordereau généré est un **document interne**
> dont la présentation s'inspire du CERFA n°12571*01 (Bordereau de Suivi des
> Déchets *Dangereux*). Ce n'est **pas** le formulaire officiel : pour un
> véritable déchet dangereux, la traçabilité légale passe désormais par la
> plateforme **Trackdéchets** (dématérialisation obligatoire).

---

## 🗂️ Contenu du projet

| Fichier | Rôle |
|---|---|
| `index.html`, `styles.css`, `app.js` | L'application (interface + logique) |
| `vendor/jspdf.umd.min.js` | Bibliothèque de génération PDF (embarquée, hors-ligne) |
| `manifest.webmanifest`, `service-worker.js` | Installation PWA + hors-ligne |
| `icons/` | Icônes + logo de marque (`logo-murgat.svg`) |
| `google-apps-script/Code.gs` | Script Google : ajoute la ligne + archive le PDF sur Drive |
| `google-apps-script/DEPLOIEMENT.md` | **Guide de mise en place de la synchronisation** |

---

## 🚀 Mise en route (3 étapes)

### 1. Héberger l'application (une seule fois)

L'application est faite de simples fichiers statiques. Le plus simple :
**GitHub Pages** (gratuit, adresse en `https://`, nécessaire pour une PWA).

1. Sur GitHub, ouvrir le dépôt → **Settings → Pages**.
2. **Build and deployment → Source : Deploy from a branch**.
3. Choisir la branche `claude/pwa-lisier-tracking-bzp4h1` (ou `main` après
   fusion) et le dossier **`/ (root)`**, puis **Save**.
4. Au bout d'une minute, GitHub affiche l'adresse publique, du type
   `https://<compte>.github.io/<depot>/`.

> Toute autre hébergement statique en HTTPS convient aussi (Netlify, Vercel,
> un serveur web classique…).

### 2. Relier le tableur Google

Suivre le guide **[`google-apps-script/DEPLOIEMENT.md`](google-apps-script/DEPLOIEMENT.md)**.
À la fin, l'adresse du script est inscrite **en dur** dans `app.js` (constante
`ENDPOINT_URL`) — l'opérateur n'a rien à configurer.

### 3. Installer l'application sur les téléphones

Ouvrir l'adresse du site dans le navigateur du téléphone, puis :

- **iPhone (Safari)** : bouton **Partager** → **Sur l'écran d'accueil**.
- **Android (Chrome)** : menu **⋮** → **Installer l'application** /
  **Ajouter à l'écran d'accueil**.

L'icône 💧 apparaît alors comme une vraie application.

---

## 📶 Fonctionnement hors-ligne

- L'application se lance même **sans réseau** (mise en cache).
- Un pompage saisi hors-ligne est **conservé** puis **envoyé automatiquement**
  au tableur dès que la connexion revient (badge **⏳ En attente** → **✓ Envoyé**).
- Un **anti-doublon** (identifiant unique par pompage) garantit qu'une même
  saisie n'est **jamais ajoutée deux fois** au tableur, même en cas de renvoi.

## 🔐 Accès & données

- **Mot de passe oublié** : lien sur l'écran de connexion ; l'utilisateur reçoit
  par email un lien (24 h, usage unique) pour choisir un nouveau mot de passe,
  sans intervention de l'administrateur.
- **Authentification** : l'accès est protégé par un login (email + mot de passe)
  **imposé côté serveur** (Apps Script). Les mots de passe sont **hachés et
  salés**, jamais stockés en clair. Création des comptes et gestion : voir
  [`google-apps-script/DEPLOIEMENT.md`](google-apps-script/DEPLOIEMENT.md)
  (fonction `inviteUser`).
- L'**identité de l'opérateur** est rattachée au compte (le client ne peut pas
  l'usurper : le serveur écrit l'identité du compte authentifié).
- L'**historique** est stocké **localement** sur chaque téléphone (via IndexedDB).
- Le **tableur Google** est la source centrale partagée par tous les comptes.

---

## ✅ Tests, CI et publication

- **À chaque envoi sur GitHub**, la CI (GitHub Actions) lance 58 tests : script
  Google exécuté dans un faux environnement Google, application testée dans un
  vrai navigateur (Chromium), script de publication (retours arrière compris),
  contrôles de cohérence (dont l'oubli d'incrémenter `CACHE_VERSION`).
- **Quand `main` change**, le site est republié par GitHub Pages et — une fois
  configuré — le **script Google est publié automatiquement**, vérifié en
  ligne, et remis à la version précédente en cas d'échec :
  [`google-apps-script/PUBLICATION-AUTOMATIQUE.md`](google-apps-script/PUBLICATION-AUTOMATIQUE.md).
- **Surveillance quotidienne** du script en ligne (workflow « Surveillance »).
- En local : `npm ci` puis `npm test` (ou `npm run smoke` pour tester le
  script en ligne).

## 🛠️ Développement / test en local

Servir le dossier avec n'importe quel serveur statique, par exemple :

```bash
python3 -m http.server 8080
# puis ouvrir http://localhost:8080
```

> Un service worker exige `http://localhost` ou `https://` (il ne fonctionne
> pas en `file://`).

## ✏️ Personnalisation rapide

- **Identité de l'opérateur** : choisie par chaque utilisateur lors de son
  inscription (finalisation du lien reçu par email), rattachée à son compte.
- **Changer les colonnes du tableur** : adapter `HEADERS` et l'ordre du
  `appendRow(...)` dans `google-apps-script/Code.gs`.
- **Couleurs / polices** : variables `--cream`, `--gold`, `--dark`… en haut de
  `styles.css` ; le logo de marque est dans `icons/logo-murgat.svg`.
- **Après modification des fichiers** : incrémenter `CACHE_VERSION` dans
  `service-worker.js` pour forcer la mise à jour sur les téléphones.
