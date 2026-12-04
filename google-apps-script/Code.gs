/**
 * Compteur Lisier — Google Apps Script
 * ------------------------------------
 * Backend de l'application PWA. Se déploie en « Application Web ».
 *
 *  • Authentification (email + mot de passe) — l'accès est réellement protégé
 *    ICI, côté serveur : aucune écriture n'est acceptée sans jeton de session
 *    valide. Le login côté navigateur n'est qu'un écran ; c'est ce script qui
 *    fait foi.
 *  • Chaque pompage authentifié ajoute une ligne dans la feuille « Pompages »
 *    avec l'identité RATTACHÉE AU COMPTE (pas de valeurs envoyées par le client).
 *
 * Colonnes de « Pompages » :
 *   Date | Heure | Entreprise | Adresse | Intervenant | Volume (L) | Destination | Bordereau
 *
 * Création d'un accès (réservé à l'administrateur) : lancer la fonction
 *   inviteUser("email@exemple.fr")
 * depuis l'éditeur Apps Script. L'utilisateur reçoit un email avec un lien
 * pour choisir son mot de passe et son identité depuis l'application.
 *
 * Modification de l'identité d'un utilisateur (nom, raison sociale, adresse,
 * code postal, ville — jamais le mot de passe) : menu « Compteur Lisier »
 * → « Modifier un utilisateur… », ou fonction modifierUtilisateur(email, {...}).
 *
 * Mot de passe oublié : l'utilisateur le gère SEUL depuis l'écran de connexion
 * (lien « Mot de passe oublié ? ») — il reçoit un lien par email qui ne lui
 * demande QUE son nouveau mot de passe. L'administrateur peut aussi en envoyer
 * un via le menu « Réinitialiser un mot de passe… ».
 *
 * Après une mise à jour : menu « Compteur Lisier » → « Réparer les données »
 * (une fois ; sans risque à relancer). Voir reparerDonnees().
 *
 * Voir DEPLOIEMENT.md pour la mise en place pas à pas.
 */

// ------------------------------------------------------------------
//  CONFIGURATION
// ------------------------------------------------------------------
// Identifiant de la version publiée. Remplacé automatiquement par la CI
// (référence du commit GitHub) au moment de la publication ; « manuel » si le
// code a été collé à la main. Visible sur l'adresse /exec (GET) : permet de
// vérifier QUELLE version tourne réellement.
var BUILD = "manuel";

// Tableur cible (Google Sheet). Vide = tableur auquel le script est rattaché.
var SHEET_ID = "1xPk6AUAe6gHjqDAIR127QpAm0K0CP4dRLzn3XZ40XKk";

// Adresse publique de l'application (pour composer le lien d'inscription).
var APP_URL = "https://pompage-lisier.charlesmurgat.com";

var DATA_SHEET = "Pompages";       // feuille des données visibles
var ID_SHEET = "_ids";             // feuille technique masquée (anti-doublon)
var USERS_SHEET = "Utilisateurs";  // feuille technique masquée (comptes)
var HEADERS = ["Date", "Heure", "Entreprise", "Adresse", "Intervenant", "Volume (L)", "Destination", "Bordereau"];
// « Adresse » = n° + rue. « CodePostal » et « Ville » ont été ajoutées EN FIN
// de ligne pour ne pas décaler les comptes existants (migration automatique).
var USERS_HEADERS = ["Email", "Statut", "Sel", "Hash", "JetonHash", "JetonExp",
                     "Nom", "Raison", "Adresse", "Sessions", "CreeLe", "MajLe",
                     "CodePostal", "Ville", "ResetLe"];

// Dossier Drive où sont archivés les bordereaux PDF signés.
var FOLDER_NAME = "Bordereaux pompage lisier"; // utilisé seulement si FOLDER_ID est vide
var FOLDER_ID = "1aXLN6VTcW2NHr37qWolw58DRtTXmlbtE"; // dossier « bordereaux » de l'exploitation

// Paramètres de sécurité.
var SESSION_TTL_DAYS = 30;   // durée de vie d'une session
var SIGNUP_TTL_HOURS = 72;   // durée de validité d'un lien d'inscription
var RESET_TTL_HOURS = 24;    // durée de validité d'un lien « mot de passe oublié »
var RESET_COOLDOWN_MIN = 5;  // délai mini entre deux demandes « mot de passe oublié »
var RESET_PREFIX = "R:";     // marque les jetons « mot de passe oublié » (voir handleForgot_)
var HASH_ITER = 5000;        // itérations de hachage du mot de passe
var MIN_PASSWORD = 8;        // longueur minimale du mot de passe
// Emails gardés en réserve pour l'administrateur (invitations, liens) : quand le
// quota quotidien d'emails du compte Google descend à ce niveau, « mot de passe
// oublié » (appelable par n'importe qui) est suspendu jusqu'au lendemain.
var MAIL_RESERVE = 20;

// ------------------------------------------------------------------
//  POINTS D'ENTRÉE HTTP
// ------------------------------------------------------------------

/** Vérification simple depuis un navigateur. */
function doGet() {
  return json({ ok: true, service: "Compteur Lisier", build: BUILD, time: new Date().toISOString() });
}

/** Toutes les requêtes de l'application passent par ici (routées par `action`). */
function doPost(e) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (err) { return json({ ok: false, error: "busy" }); }
  try {
    if (!e || !e.postData || !e.postData.contents) return json({ ok: false, error: "no-data" });
    var data = JSON.parse(e.postData.contents);
    var action = String(data.action || "pump").trim();
    var ss = SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();

    if (action === "login") return handleLogin_(ss, data);
    if (action === "finalizeSignup") return handleFinalize_(ss, data);
    if (action === "signupInfo") return handleSignupInfo_(ss, data);
    if (action === "session") return handleSessionCheck_(ss, data);
    if (action === "forgotPassword") return handleForgot_(ss, data);
    if (action === "resetInfo") return handleResetInfo_(ss, data);
    if (action === "resetPassword") return handleReset_(ss, data);
    if (action === "pump") return handlePump_(ss, data);
    return json({ ok: false, error: "unknown-action" });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// ------------------------------------------------------------------
//  AUTHENTIFICATION
// ------------------------------------------------------------------

/** Connexion : email + mot de passe -> jeton de session + profil. */
function handleLogin_(ss, data) {
  var email = lc_(data.email);
  var pw = String(data.password || "");
  if (!email || !pw) return json({ ok: false, error: "invalid" });
  var sheet = usersSheet_(ss);
  var u = userRowByEmail_(sheet, email);
  // Réponse volontairement générique (ne révèle pas si l'email existe).
  if (!u || getField_(u.values, "Statut") !== "actif") return json({ ok: false, error: "auth" });
  var salt = getField_(u.values, "Sel"), hash = getField_(u.values, "Hash");
  if (!salt || !hash || !constantTimeEq_(hashPw_(pw, salt), hash)) return json({ ok: false, error: "auth" });
  var token = addSession_(sheet, u.row, u.values);
  return json({ ok: true, token: token, profile: profileFromRow_(u.values) });
}

/** Finalisation d'inscription : jeton du lien + mot de passe + identité. */
function handleFinalize_(ss, data) {
  var token = String(data.token || "").trim();
  var pw = String(data.password || "");
  var nom = String(data.nom || "").trim();
  var raison = String(data.raison || "").trim();
  var adresse = String(data.adresse || "").trim();
  var codePostal = String(data.codePostal || "").trim();
  var ville = String(data.ville || "").trim();
  if (!token) return json({ ok: false, error: "invalid" });
  if (pw.length < MIN_PASSWORD) return json({ ok: false, error: "weak-password" });
  if (!nom || !raison || !adresse || !ville) return json({ ok: false, error: "missing-identity" });
  if (!isCodePostal_(codePostal)) return json({ ok: false, error: "bad-postcode" });

  var sheet = usersSheet_(ss);
  var u = userRowByJeton_(sheet, sha256Hex_(token));
  if (!u) return json({ ok: false, error: "bad-token" });
  var exp = Number(getField_(u.values, "JetonExp") || 0);
  if (!exp || exp < nowMs_()) return json({ ok: false, error: "expired-token" });

  var salt = makeSalt_();
  setField_(u.values, "Sel", salt);
  setField_(u.values, "Hash", hashPw_(pw, salt));
  setField_(u.values, "Nom", nom);
  setField_(u.values, "Raison", raison);
  setField_(u.values, "Adresse", adresse);
  setField_(u.values, "CodePostal", codePostal);
  setField_(u.values, "Ville", ville);
  setField_(u.values, "Statut", "actif");
  setField_(u.values, "JetonHash", "");   // le lien d'inscription est consommé
  setField_(u.values, "JetonExp", "");
  setField_(u.values, "MajLe", new Date());
  var newToken = addSession_(sheet, u.row, u.values); // écrit la ligne + ouvre une session
  return json({ ok: true, token: newToken, profile: profileFromRow_(u.values) });
}

/** Renvoie l'email associé à un lien d'inscription encore valide. */
function handleSignupInfo_(ss, data) {
  var token = String(data.token || "").trim();
  if (!token) return json({ ok: false });
  var u = userRowByJeton_(usersSheet_(ss), sha256Hex_(token));
  if (!u) return json({ ok: false });
  var exp = Number(getField_(u.values, "JetonExp") || 0);
  if (!exp || exp < nowMs_()) return json({ ok: false, error: "expired" });
  return json({ ok: true, email: getField_(u.values, "Email") });
}

// ------------------------------------------------------------------
//  MOT DE PASSE OUBLIÉ (libre-service)
// ------------------------------------------------------------------

/**
 * Demande de lien « mot de passe oublié ». Réponse TOUJOURS identique
 * ({ ok: true }) que l'email existe ou non : on ne révèle pas quels comptes
 * existent. Seuls les comptes ACTIFS reçoivent un email (un compte désactivé
 * ne peut pas se réactiver par ce biais ; un compte invité doit utiliser son
 * lien d'invitation). Anti-abus : au plus un email toutes les
 * RESET_COOLDOWN_MIN minutes par compte.
 */
function handleForgot_(ss, data) {
  var email = lc_(data.email);
  if (!email || email.indexOf("@") < 1) return json({ ok: false, error: "invalid" });
  // Quota d'emails presque épuisé (abus ou journée chargée) : même réponse pour
  // TOUS les emails (ne révèle rien), et la réserve reste à l'administrateur.
  if (MailApp.getRemainingDailyQuota() <= MAIL_RESERVE) return json({ ok: false, error: "mail" });
  var sheet = usersSheet_(ss);
  var u = userRowByEmail_(sheet, email);
  if (!u || getField_(u.values, "Statut") !== "actif") return json({ ok: true });
  var last = Number(getField_(u.values, "ResetLe") || 0);
  if (last && nowMs_() - last < RESET_COOLDOWN_MIN * 60 * 1000) return json({ ok: true });

  // Le jeton est stocké préfixé « R: » : il ne sert QU'À changer le mot de
  // passe (l'inscription, qui réécrit l'identité, ne le reconnaît pas).
  var prev = { h: getField_(u.values, "JetonHash"), e: getField_(u.values, "JetonExp"),
               r: getField_(u.values, "ResetLe"), m: getField_(u.values, "MajLe") };
  var raw = randToken_();
  setField_(u.values, "JetonHash", RESET_PREFIX + sha256Hex_(raw));
  setField_(u.values, "JetonExp", nowMs_() + RESET_TTL_HOURS * 3600 * 1000);
  setField_(u.values, "ResetLe", new Date());
  setField_(u.values, "MajLe", new Date());
  writeRow_(sheet, u.row, u.values);
  try {
    sendResetEmail_(email, APP_URL + "?reset=" + raw, RESET_TTL_HOURS, true);
  } catch (err) {
    // Email non parti (quota, panne) : on remet l'état d'avant pour que le
    // lien précédent reste valable et qu'un nouvel essai ne soit pas bloqué.
    setField_(u.values, "JetonHash", prev.h);
    setField_(u.values, "JetonExp", prev.e);
    setField_(u.values, "ResetLe", prev.r);
    setField_(u.values, "MajLe", prev.m);
    writeRow_(sheet, u.row, u.values);
    return json({ ok: false, error: "mail" });
  }
  return json({ ok: true });
}

/**
 * Retrouve le compte ACTIF détenteur d'un lien de réinitialisation valide :
 * jeton « mot de passe oublié » (préfixé R:) ou lien envoyé par l'admin.
 */
function userByResetToken_(sheet, token) {
  if (!token) return { error: "bad-token" };
  var h = sha256Hex_(token);
  var u = userRowByJeton_(sheet, RESET_PREFIX + h) || userRowByJeton_(sheet, h);
  if (!u || getField_(u.values, "Statut") !== "actif") return { error: "bad-token" };
  var exp = Number(getField_(u.values, "JetonExp") || 0);
  if (!exp || exp < nowMs_()) return { error: "expired-token" };
  return { user: u };
}

/** Renvoie l'email associé à un lien de réinitialisation encore valide. */
function handleResetInfo_(ss, data) {
  var r = userByResetToken_(usersSheet_(ss), String(data.token || "").trim());
  if (r.error) return json({ ok: false, error: r.error });
  return json({ ok: true, email: getField_(r.user.values, "Email") });
}

/**
 * Nouveau mot de passe via le lien reçu par email. L'identité (nom, adresse…)
 * n'est PAS redemandée. Toutes les sessions existantes sont fermées (un
 * éventuel intrus est déconnecté) puis une session est ouverte sur ce téléphone.
 */
function handleReset_(ss, data) {
  var pw = String(data.password || "");
  if (pw.length < MIN_PASSWORD) return json({ ok: false, error: "weak-password" });
  var sheet = usersSheet_(ss);
  var r = userByResetToken_(sheet, String(data.token || "").trim());
  if (r.error) return json({ ok: false, error: r.error });
  var u = r.user;
  var salt = makeSalt_();
  setField_(u.values, "Sel", salt);
  setField_(u.values, "Hash", hashPw_(pw, salt));
  setField_(u.values, "JetonHash", "");   // le lien est consommé
  setField_(u.values, "JetonExp", "");
  setField_(u.values, "Sessions", "[]");  // déconnecte tous les autres appareils
  setField_(u.values, "MajLe", new Date());
  var newToken = addSession_(sheet, u.row, u.values);
  return json({ ok: true, token: newToken, profile: profileFromRow_(u.values) });
}

/** Validité d'une session (re-connexion automatique à l'ouverture de l'app). */
function handleSessionCheck_(ss, data) {
  var auth = validateSessionToken_(ss, String(data.token || "").trim());
  if (!auth) return json({ ok: false });
  return json({ ok: true, profile: profileFromRow_(auth.values) });
}

// ------------------------------------------------------------------
//  ENREGISTREMENT D'UN POMPAGE (authentifié)
// ------------------------------------------------------------------
function handlePump_(ss, data) {
  var auth = validateSessionToken_(ss, String(data.token || "").trim());
  if (!auth) return json({ ok: false, error: "unauthorized" });

  // L'identité vient du COMPTE, jamais du client (anti-usurpation).
  var prof = profileFromRow_(auth.values);
  var personne = prof.nom, entreprise = prof.raison, adresse = formatAdresse_(prof);
  var volume = Number(data.volumeL);
  var destination = String(data.destination || "").trim();
  var id = String(data.id || "").trim();
  if (!(volume > 0)) return json({ ok: false, error: "invalid" });

  // Anti-doublon
  if (id) {
    var ids = getOrCreateIdSheet_(ss);
    var last = ids.getLastRow();
    if (last > 0) {
      var found = ids.getRange(1, 1, last, 1).createTextFinder(id).matchEntireCell(true).findNext();
      if (found) return json({ ok: true, duplicate: true });
    }
    ids.appendRow([id]);
  }

  // Bordereau PDF signé -> dossier Drive
  var fileUrl = "";
  if (data.pdfBase64 && data.filename) {
    try {
      var folder = getOrCreateBordereauxFolder_(ss);
      var bytes = Utilities.base64Decode(data.pdfBase64);
      var blob = Utilities.newBlob(bytes, "application/pdf", String(data.filename));
      fileUrl = folder.createFile(blob).getUrl();
    } catch (e2) {
      fileUrl = "ERREUR PDF: " + e2;
    }
  }

  var sheet = getOrCreateDataSheet_(ss);
  var ts = data.ts ? new Date(data.ts) : new Date();
  var tz = ss.getSpreadsheetTimeZone() || "Europe/Paris";
  var dateStr = Utilities.formatDate(ts, tz, "dd/MM/yyyy");
  var heureStr = Utilities.formatDate(ts, tz, "HH:mm");

  appendByHeaders_(sheet, {
    "Date": dateStr, "Heure": heureStr, "Entreprise": entreprise, "Adresse": adresse,
    "Intervenant": personne, "Volume (L)": volume, "Destination": destination, "Bordereau": fileUrl
  });
  return json({ ok: true, fileUrl: fileUrl });
}

/**
 * Ajoute une ligne en plaçant chaque valeur sous la colonne qui porte son NOM
 * (et non selon sa position) : une colonne déplacée ou ajoutée à la main dans le
 * tableur ne décale plus rien. Une colonne absente est recréée en fin de ligne.
 */
function appendByHeaders_(sheet, values) {
  var header = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0].map(normHeader_);
  var keys = {};
  Object.keys(values).forEach(function (name) {
    var k = normHeader_(name);
    keys[k] = values[name];
    if (header.indexOf(k) === -1) {
      header.push(k);
      sheet.getRange(1, header.length).setValue(name).setFontWeight("bold");
    }
  });
  var seen = {};
  sheet.appendRow(header.map(function (h) {
    if (!h || seen[h] || !keys.hasOwnProperty(h)) return "";
    seen[h] = true; // colonne en double : valeur écrite dans la première seulement
    return keys[h];
  }));
}
/** Nom de colonne comparable : sans casse ni espaces superflus. */
function normHeader_(h) { return String(h).replace(/\s+/g, " ").trim().toLowerCase(); }

// ------------------------------------------------------------------
//  ADMINISTRATION (à lancer depuis l'éditeur Apps Script)
// ------------------------------------------------------------------

/**
 * Crée (ou ré-invite) un accès et envoie le lien d'inscription par email.
 * Usage : sélectionner cette fonction dans l'éditeur, la lancer, saisir
 * l'email OU l'appeler ainsi : inviteUser("prenom.nom@exemple.fr")
 */
function inviteUser(email) {
  return withScriptLock_(function () { return inviteUser_(email); });
}
function inviteUser_(email) {
  email = lc_(email);
  if (!email || email.indexOf("@") < 1) throw new Error("Email invalide : " + email);
  var ss = adminSS_();
  var sheet = usersSheet_(ss);
  var raw = randToken_();
  var exp = nowMs_() + SIGNUP_TTL_HOURS * 3600 * 1000;
  var u = userRowByEmail_(sheet, email);
  if (u) {
    setField_(u.values, "JetonHash", sha256Hex_(raw));
    setField_(u.values, "JetonExp", exp);
    if (getField_(u.values, "Statut") !== "actif") setField_(u.values, "Statut", "invite");
    setField_(u.values, "MajLe", new Date());
    writeRow_(sheet, u.row, u.values);
  } else {
    var vals = emptyUser_();
    setField_(vals, "Email", email);
    setField_(vals, "Statut", "invite");
    setField_(vals, "JetonHash", sha256Hex_(raw));
    setField_(vals, "JetonExp", exp);
    setField_(vals, "Sessions", "[]");
    setField_(vals, "CreeLe", new Date());
    setField_(vals, "MajLe", new Date());
    sheet.appendRow(vals);
  }
  var link = APP_URL + "?signup=" + raw;
  sendSignupEmail_(email, link, false);
  Logger.log("Invitation envoyée à " + email + "\n" + link);
  return link;
}

/**
 * Ré-émet un lien pour redéfinir le mot de passe d'un utilisateur existant.
 * Compte ACTIF : lien « nouveau mot de passe » seul (identité conservée). Le
 * lien porte aussi « signup= » : une ancienne version de l'app (ou du script
 * publié) retombe alors sur le formulaire d'inscription complet, qui marche
 * partout — le lien fonctionne quel que soit l'ordre des mises à jour.
 * Compte invité / désactivé : lien d'inscription complet (comme avant ; pour
 * un compte désactivé, cela le réactive à la finalisation).
 */
function resetUserPassword(email) {
  return withScriptLock_(function () { return resetUserPassword_(email); });
}
function resetUserPassword_(email) {
  email = lc_(email);
  var ss = adminSS_();
  var sheet = usersSheet_(ss);
  var u = userRowByEmail_(sheet, email);
  if (!u) throw new Error("Utilisateur introuvable : " + email);
  var actif = getField_(u.values, "Statut") === "actif";
  var raw = randToken_();
  setField_(u.values, "JetonHash", sha256Hex_(raw));
  setField_(u.values, "JetonExp", nowMs_() + SIGNUP_TTL_HOURS * 3600 * 1000);
  setField_(u.values, "MajLe", new Date());
  writeRow_(sheet, u.row, u.values);
  var link = APP_URL + (actif ? "?reset=" + raw + "&signup=" : "?signup=") + raw;
  if (actif) sendResetEmail_(email, link, SIGNUP_TTL_HOURS, false);
  else sendSignupEmail_(email, link, true);
  Logger.log("Lien de réinitialisation envoyé à " + email + "\n" + link);
  return link;
}

/** Désactive un accès et révoque ses sessions. */
function deactivateUser(email) {
  return withScriptLock_(function () { return deactivateUser_(email); });
}
function deactivateUser_(email) {
  email = lc_(email);
  var sheet = usersSheet_(adminSS_());
  var u = userRowByEmail_(sheet, email);
  if (!u) throw new Error("Utilisateur introuvable : " + email);
  setField_(u.values, "Statut", "desactive");
  setField_(u.values, "Sessions", "[]");
  setField_(u.values, "JetonHash", "");   // annule tout lien en attente (sinon il
  setField_(u.values, "JetonExp", "");    // pourrait réactiver le compte)
  setField_(u.values, "MajLe", new Date());
  writeRow_(sheet, u.row, u.values);
  Logger.log("Accès désactivé : " + email);
}

/**
 * Modifie l'identité d'un utilisateur (JAMAIS le mot de passe ni le statut).
 * Seuls les champs fournis sont modifiés. Exemple depuis l'éditeur :
 *   modifierUtilisateur("jean@exemple.fr", { codePostal: "38270", ville: "Beaufort" })
 * Champs possibles : nom, raison, adresse (n° + rue), codePostal, ville.
 * Le téléphone de l'utilisateur récupère les nouvelles infos à la prochaine
 * ouverture de l'application (avec réseau), sans reconnexion.
 */
function modifierUtilisateur(email, champs) {
  return withScriptLock_(function () { return modifierUtilisateur_(email, champs); });
}
function modifierUtilisateur_(email, champs) {
  email = lc_(email);
  champs = champs || {};
  var sheet = usersSheet_(adminSS_());
  var u = userRowByEmail_(sheet, email);
  if (!u) throw new Error("Utilisateur introuvable : " + email);
  var changed = [];
  EDITABLE_FIELDS.forEach(function (f) {
    if (champs[f.key] === undefined || champs[f.key] === null) return;
    var v = String(champs[f.key]).trim();
    if (!v) throw new Error("« " + f.label + " » ne peut pas être vide.");
    if (f.key === "codePostal" && !isCodePostal_(v)) throw new Error("Code postal invalide (5 chiffres attendus) : " + v);
    var cur = (f.col === "CodePostal") ? cpFromCell_(getField_(u.values, f.col)) : String(getField_(u.values, f.col) || "");
    if (cur !== v) { setField_(u.values, f.col, v); changed.push(f.label); }
  });
  if (!changed.length) { Logger.log("Aucune modification pour " + email); return profileFromRow_(u.values); }
  setField_(u.values, "MajLe", new Date());
  writeRow_(sheet, u.row, u.values);
  Logger.log("Utilisateur " + email + " modifié : " + changed.join(", "));
  return profileFromRow_(u.values);
}

// Champs d'identité modifiables par l'administrateur (hors mot de passe).
var EDITABLE_FIELDS = [
  { key: "nom", col: "Nom", label: "Nom de l'opérateur" },
  { key: "raison", col: "Raison", label: "Raison sociale" },
  { key: "adresse", col: "Adresse", label: "Adresse (n° et rue)" },
  { key: "codePostal", col: "CodePostal", label: "Code postal" },
  { key: "ville", col: "Ville", label: "Ville" }
];

/** Liste les comptes (dans le journal d'exécution). */
function listUsers() {
  var sheet = usersSheet_(adminSS_());
  var last = sheet.getLastRow();
  if (last < 2) { Logger.log("Aucun utilisateur."); return; }
  var all = sheet.getRange(2, 1, last - 1, USERS_HEADERS.length).getValues();
  all.forEach(function (v) { Logger.log(userLine_(v)); });
}

function adminSS_() {
  return SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * Exécute fn avec le même verrou que les requêtes de l'application : une action
 * de l'administrateur (ex. désactivation) ne peut plus être écrasée par une
 * connexion qui réécrit la même ligne au même moment.
 */
function withScriptLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// ------------------------------------------------------------------
//  MENU DANS LE TABLEUR (pour saisir l'email sans toucher au code)
// ------------------------------------------------------------------
/** Ajoute le menu « Compteur Lisier » à l'ouverture du tableur. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("Compteur Lisier")
    .addItem("➕ Inviter un utilisateur…", "promptInviteUser")
    .addItem("🔑 Réinitialiser un mot de passe…", "promptResetPassword")
    .addItem("✏️ Modifier un utilisateur (identité, adresse)…", "promptModifierUtilisateur")
    .addItem("🚫 Désactiver un accès…", "promptDeactivateUser")
    .addSeparator()
    .addItem("👥 Lister les utilisateurs", "menuListUsers")
    .addItem("🔧 Mettre à jour les colonnes du tableur", "promptMajColonnes")
    .addItem("🛠️ Réparer les données (après mise à jour)", "promptReparerDonnees")
    .addToUi();
}

function promptInviteUser() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt("Inviter un utilisateur",
    "Adresse email du nouvel utilisateur :", ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  try {
    inviteUser(res.getResponseText());
    ui.alert("Invitation envoyée",
      "Un email d'inscription a été envoyé à :\n" + lc_(res.getResponseText()) +
      "\n\nElle doit ouvrir le lien depuis son téléphone pour choisir son mot de passe.",
      ui.ButtonSet.OK);
  } catch (e) {
    ui.alert("Erreur", String(e), ui.ButtonSet.OK);
  }
}

function promptResetPassword() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt("Réinitialiser un mot de passe",
    "Adresse email de l'utilisateur :", ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  try {
    resetUserPassword(res.getResponseText());
    ui.alert("Lien envoyé", "Un lien de réinitialisation a été envoyé à :\n" + lc_(res.getResponseText()), ui.ButtonSet.OK);
  } catch (e) {
    ui.alert("Erreur", String(e), ui.ButtonSet.OK);
  }
}

function promptDeactivateUser() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt("Désactiver un accès",
    "Adresse email à désactiver (l'utilisateur ne pourra plus se connecter) :", ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  try {
    deactivateUser(res.getResponseText());
    ui.alert("Accès désactivé", lc_(res.getResponseText()) + " ne peut plus se connecter.", ui.ButtonSet.OK);
  } catch (e) {
    ui.alert("Erreur", String(e), ui.ButtonSet.OK);
  }
}

/**
 * Assistant de modification : demande l'email, puis chaque champ en affichant
 * sa valeur actuelle. Laisser vide = conserver la valeur actuelle.
 * Le mot de passe n'est jamais modifiable ici (voir « Réinitialiser »).
 */
function promptModifierUtilisateur() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt("Modifier un utilisateur",
    "Adresse email de l'utilisateur à modifier :", ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var email = lc_(res.getResponseText());
  try {
    var u = userRowByEmail_(usersSheet_(adminSS_()), email);
    if (!u) throw new Error("Utilisateur introuvable : " + email);
    var champs = {};
    for (var i = 0; i < EDITABLE_FIELDS.length; i++) {
      var f = EDITABLE_FIELDS[i];
      var cur = (f.col === "CodePostal") ? cpFromCell_(getField_(u.values, f.col)) : String(getField_(u.values, f.col) || "");
      var r = ui.prompt("Modifier " + email + " (" + (i + 1) + "/" + EDITABLE_FIELDS.length + ")",
        f.label + "\nValeur actuelle : " + (cur || "(vide)") +
        "\n\nNouvelle valeur (laisser vide pour conserver) :", ui.ButtonSet.OK_CANCEL);
      if (r.getSelectedButton() !== ui.Button.OK) { ui.alert("Modification annulée", "Aucun changement enregistré.", ui.ButtonSet.OK); return; }
      var v = String(r.getResponseText() || "").trim();
      if (v) champs[f.key] = v;
    }
    var p = modifierUtilisateur(email, champs);
    ui.alert("Utilisateur à jour",
      email + "\n\nNom : " + p.nom + "\nRaison sociale : " + p.raison +
      "\nAdresse : " + formatAdresse_(p) +
      "\n\nLes nouveaux bordereaux utiliseront ces informations dès la prochaine ouverture de l'application.",
      ui.ButtonSet.OK);
  } catch (e) {
    ui.alert("Erreur", String(e), ui.ButtonSet.OK);
  }
}

function menuListUsers() {
  var ui = SpreadsheetApp.getUi();
  var sheet = usersSheet_(adminSS_());
  var last = sheet.getLastRow();
  if (last < 2) { ui.alert("Utilisateurs", "Aucun utilisateur pour l'instant.", ui.ButtonSet.OK); return; }
  var all = sheet.getRange(2, 1, last - 1, USERS_HEADERS.length).getValues();
  var lines = all.map(function (v) { return "• " + userLine_(v); });
  ui.alert("Utilisateurs (" + lines.length + ")", lines.join("\n"), ui.ButtonSet.OK);
}

/**
 * Crée/complète immédiatement les colonnes de la feuille « Pompages » (utile
 * quand une nouvelle colonne, ex. « Destination », n'apparaît pas encore).
 * À lancer depuis l'éditeur : choisir « majColonnesTableur » puis ▶ Exécuter.
 */
function majColonnesTableur() {
  withScriptLock_(function () { getOrCreateDataSheet_(adminSS_()); });
  Logger.log("Colonnes du tableur à jour :\n" + HEADERS.join(" | "));
}

function promptMajColonnes() {
  var alertes = withScriptLock_(function () { return anomaliesEntete_(getOrCreateDataSheet_(adminSS_())); });
  var ui = SpreadsheetApp.getUi();
  ui.alert("Tableur à jour", "Colonnes :\n" + HEADERS.join(" | ") +
    (alertes.length ? "\n\n⚠️ " + alertes.join("\n⚠️ ") : ""), ui.ButtonSet.OK);
}

// ------------------------------------------------------------------
//  RÉPARATION DES DONNÉES (après la mise à jour de décembre 2026)
// ------------------------------------------------------------------
// De juillet à décembre 2026, l'application appelait par erreur une ANCIENNE
// version du script (celle du 24 juillet), qui :
//  • n'enregistrait pas la destination (elle figure pourtant sur le bordereau PDF) ;
//  • écrivait le lien du bordereau dans la colonne « Destination » quand cette
//    colonne avait été créée depuis le menu ;
//  • ignorait le code postal et la ville saisis à l'inscription ;
//  • ne supprimait pas le lien en attente d'un compte désactivé.
// reparerDonnees() corrige ce qui peut l'être et liste le reste. Sans risque à
// relancer (ne touche que ce qui est encore à corriger). Un pompage n'est
// jamais supprimé ni déplacé.

var LIEN_BORDEREAU_RE = /^(https:\/\/(drive|docs)\.google\.com\/|ERREUR PDF)/;
// La destination n'existe sur les bordereaux que depuis ce jour-là.
var DESTINATION_DEPUIS = new Date(2026, 9, 23);

/** Répare les données ; renvoie (et journalise) un compte rendu lisible. */
function reparerDonnees(maxMs) {
  var t0 = nowMs_();
  maxMs = maxMs || 4.5 * 60 * 1000; // une exécution Apps Script est limitée à 6 min
  var ss = adminSS_();
  var r = { liens: 0, destinations: 0, sansDestination: 0, anciens: 0, restants: 0, jetons: 0,
            incomplets: [], alertes: [] };
  var existe = !!ss.getSheetByName(DATA_SHEET);
  if (!existe || ss.getSheetByName(DATA_SHEET).getLastRow() < 2) {
    r.alertes.push("Feuille « " + DATA_SHEET + " » introuvable ou vide : vérifier son nom (onglet en bas du tableur). Pompages non réparés.");
  }

  withScriptLock_(function () {
    // 1) Liens de bordereau écrits dans « Destination » : remis sous « Bordereau ».
    var sheet = existe ? getOrCreateDataSheet_(ss) : null; // ajoute « Destination » si elle manque
    if (sheet) {
      r.alertes = r.alertes.concat(anomaliesEntete_(sheet));
      var col = headerCols_(sheet), dc = col["destination"], bc = col["bordereau"];
      var last = sheet.getLastRow();
      if (last >= 2 && dc && bc) {
        var d = sheet.getRange(2, dc, last - 1, 1).getValues();
        var b = sheet.getRange(2, bc, last - 1, 1).getValues();
        for (var i = 0; i < d.length; i++) {
          var v = String(d[i][0]).trim();
          if (!String(b[i][0]).trim() && LIEN_BORDEREAU_RE.test(v) &&
              // revérifié juste avant d'écrire (feuille triée entre-temps ?)
              String(sheet.getRange(i + 2, dc).getValue()).trim() === v &&
              !String(sheet.getRange(i + 2, bc).getValue()).trim()) {
            sheet.getRange(i + 2, bc).setValue(v);
            sheet.getRange(i + 2, dc).setValue("");
            r.liens++;
          }
        }
      }
    }
    // 2) Comptes désactivés par l'ancienne version : le lien émis AVANT la
    //    désactivation est annulé. Un lien envoyé APRÈS par l'administrateur
    //    (« Réinitialiser » sur un compte désactivé = le réactiver) est gardé.
    var us = usersSheet_(ss), ul = us.getLastRow();
    if (ul >= 2) {
      var all = us.getRange(2, 1, ul - 1, USERS_HEADERS.length).getValues();
      for (var k = 0; k < all.length; k++) {
        var jh = String(getField_(all[k], "JetonHash") || "");
        if (getField_(all[k], "Statut") === "desactive" && jh &&
            lienAvantDesactivation_(jh, getField_(all[k], "JetonExp"), getField_(all[k], "MajLe"))) {
          setField_(all[k], "JetonHash", "");
          setField_(all[k], "JetonExp", "");
          writeRow_(us, k + 2, all[k]);
          r.jetons++;
        }
      }
    }
  });

  // 3) Destination manquante : relue sur le bordereau PDF (Drive). Lecture hors
  //    verrou (lente) ; chaque écriture revérifie la ligne sous verrou.
  //    Du plus récent au plus ancien : les bordereaux à relire sont en bas.
  var sh = ss.getSheetByName(DATA_SHEET);
  var c2 = sh ? headerCols_(sh) : {}, dc2 = c2["destination"], bc2 = c2["bordereau"], tc2 = c2["date"];
  var l2 = sh ? sh.getLastRow() : 0;
  if (l2 >= 2 && dc2 && bc2) {
    var dd = sh.getRange(2, dc2, l2 - 1, 1).getValues();
    var bb = sh.getRange(2, bc2, l2 - 1, 1).getValues();
    var tt = tc2 ? sh.getRange(2, tc2, l2 - 1, 1).getValues() : null;
    for (var j = dd.length - 1; j >= 0; j--) {
      var url = String(bb[j][0]).trim();
      if (String(dd[j][0]).trim() || !/^https:\/\/(drive|docs)\.google\.com\//.test(url)) continue;
      var jour = tt ? dateCellule_(tt[j][0]) : null;
      if (jour && jour < DESTINATION_DEPUIS) { r.anciens++; continue; } // pas de destination à l'époque
      if (nowMs_() - t0 > maxMs) { r.restants++; continue; }
      var dest = destinationFromPdf_(url);
      if (!dest) { r.sansDestination++; continue; }
      withScriptLock_(function () {
        var row = j + 2;
        if (String(sh.getRange(row, bc2).getValues()[0][0]).trim() === url &&
            !String(sh.getRange(row, dc2).getValues()[0][0]).trim()) {
          sh.getRange(row, dc2).setValue(dest);
          r.destinations++;
        }
      });
    }
  }

  // 4) Comptes actifs sans code postal ou ville (à compléter par l'admin).
  var u2 = usersSheet_(ss), n2 = u2.getLastRow();
  if (n2 >= 2) {
    u2.getRange(2, 1, n2 - 1, USERS_HEADERS.length).getValues().forEach(function (v) {
      var p = profileFromRow_(v);
      if (getField_(v, "Statut") === "actif" && (!p.codePostal || !p.ville)) r.incomplets.push(p.email);
    });
  }

  var txt = (r.alertes.length ? "⚠️ " + r.alertes.join("\n⚠️ ") + "\n\n" : "") +
    "Liens de bordereau remis dans la bonne colonne : " + r.liens +
    "\nDestinations retrouvées sur les bordereaux PDF : " + r.destinations +
    "\nPompages sans destination sur le PDF : " + r.sansDestination +
    "\nPompages d'avant le 23/10/2026 (pas de destination à l'époque) : " + r.anciens +
    "\nLiens en attente annulés (comptes désactivés) : " + r.jetons +
    (r.restants ? "\n\n⏳ Temps écoulé : " + r.restants + " bordereau(x) restent à lire. RELANCER la réparation." : "") +
    "\n\nComptes à compléter (code postal / ville) : " + (r.incomplets.length
      ? r.incomplets.length + "\n• " + r.incomplets.join("\n• ") +
        "\n→ menu « Modifier un utilisateur (identité, adresse)… »"
      : "aucun");
  Logger.log(txt);
  r.texte = txt;
  return r;
}

function promptReparerDonnees() {
  var ui = SpreadsheetApp.getUi();
  try {
    var r = reparerDonnees();
    ui.alert("Réparation des données", r.texte, ui.ButtonSet.OK);
  } catch (e) {
    ui.alert("Erreur", String(e), ui.ButtonSet.OK);
  }
}

/** { nom de colonne normalisé (normHeader_): numéro (1 = A) } pour la ligne d'en-tête. */
function headerCols_(sheet) {
  var out = {}, lc = sheet.getLastColumn();
  if (lc < 1) return out;
  sheet.getRange(1, 1, 1, lc).getValues()[0].forEach(function (h, i) {
    h = normHeader_(h);
    if (h && !out[h]) out[h] = i + 1;
  });
  return out;
}

/** Colonnes attendues absentes ou en double dans la ligne d'en-tête de « Pompages ». */
function anomaliesEntete_(sheet) {
  var lc = sheet.getLastColumn(), out = [];
  var header = lc ? sheet.getRange(1, 1, 1, lc).getValues()[0].map(normHeader_) : [];
  HEADERS.forEach(function (h) {
    var n = header.filter(function (x) { return x === normHeader_(h); }).length;
    if (!n) out.push("Colonne « " + h + " » absente de la ligne 1 de « " + DATA_SHEET + " » (renommée ?) : les nouveaux pompages la recréent en fin de ligne.");
    if (n > 1) out.push("Colonne « " + h + " » présente " + n + " fois dans « " + DATA_SHEET + " » : seule la première est remplie.");
  });
  return out;
}

/** Date d'une cellule « Date » (objet Date, « jj/mm/aaaa » ou date ISO), sinon null. */
function dateCellule_(v) {
  if (Object.prototype.toString.call(v) === "[object Date]") return isNaN(v.getTime()) ? null : v;
  var s = String(v || "").trim(), m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  var t = /^\d{4}-\d{2}-\d{2}/.test(s) ? Date.parse(s) : NaN;
  return isNaN(t) ? null : new Date(t);
}

/**
 * Vrai si le lien en attente a été émis avant la dernière modification du compte
 * (sa désactivation), avec une marge d'une minute. En cas de doute : vrai
 * (annuler un lien est sans danger, l'administrateur peut en renvoyer un).
 */
function lienAvantDesactivation_(jetonHash, jetonExp, majLe) {
  var ttl = (String(jetonHash).indexOf(RESET_PREFIX) === 0 ? RESET_TTL_HOURS : SIGNUP_TTL_HOURS) * 3600 * 1000;
  var emis = Number(jetonExp) - ttl;
  var maj = majLe ? new Date(majLe).getTime() : NaN;
  if (!(emis > 0) || isNaN(maj)) return true;
  return emis < maj - 60 * 1000;
}

/**
 * Lit la destination écrite sur un bordereau PDF de l'application (texte en
 * clair juste après le libellé « DESTINATION DU LISIER »). "" si absente.
 */
function destinationFromPdf_(url) {
  var m = String(url).match(/\/d\/([A-Za-z0-9_-]{10,})/) || String(url).match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (!m) return "";
  var s;
  try { s = DriveApp.getFileById(m[1]).getBlob().getDataAsString("ISO-8859-1"); } catch (e) { return ""; }
  var i = s.indexOf("DESTINATION DU LISIER");
  if (i < 0) return "";
  var t = s.slice(i, i + 600).match(/\(((?:[^()\\]|\\.)*)\)\s*Tj/);
  if (!t) return "";
  if (/pandage/i.test(t[1])) return "Épandage";
  if (/thanisation/i.test(t[1])) return "Méthanisation";
  return "";
}

// ------------------------------------------------------------------
//  MÉTHODE SANS MENU (fonctionne toujours, y compris script indépendant)
// ------------------------------------------------------------------
// 1) Écrivez l'email entre les guillemets ci-dessous.
// 2) En haut de l'éditeur, choisissez la fonction « inviterMaintenant ».
// 3) Cliquez sur ▶ Exécuter. Le lien est envoyé par email (et affiché dans
//    le journal d'exécution). Videz le champ après usage si vous voulez.
var EMAIL_A_INVITER = "";

function inviterMaintenant() {
  if (!EMAIL_A_INVITER) throw new Error("Renseignez d'abord EMAIL_A_INVITER (en haut de cette fonction).");
  var link = inviteUser(EMAIL_A_INVITER);
  Logger.log("Invitation envoyée à " + lc_(EMAIL_A_INVITER) + "\nLien : " + link);
}

/**
 * Active le menu « Compteur Lisier » même si le script est INDÉPENDANT du
 * tableur : à lancer UNE fois depuis l'éditeur (choisir « activerMenu » puis
 * Exécuter, et autoriser). Recharger ensuite le tableur : le menu apparaît.
 */
function activerMenu() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "onOpen") ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger("onOpen").forSpreadsheet(adminSS_()).onOpen().create();
  Logger.log("Menu activé. Rechargez le tableur : « Compteur Lisier » doit apparaître.");
}

function sendSignupEmail_(email, link, isReset) {
  var subject = isReset
    ? "Réinitialisation de votre accès — Compteur Lisier"
    : "Votre accès à l'application Compteur Lisier";
  var intro = isReset
    ? "Une réinitialisation de votre mot de passe a été demandée."
    : "Un accès à l'application Compteur Lisier a été créé pour vous.";
  var verbe = isReset ? "redéfinir votre mot de passe" : "choisir votre mot de passe et finaliser votre inscription";
  var html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#141008;line-height:1.6">' +
    "<p>Bonjour,</p>" +
    "<p>" + intro + " Pour " + verbe + ", ouvrez ce lien depuis votre téléphone :</p>" +
    '<p><a href="' + link + '" style="display:inline-block;padding:12px 22px;background:#7a5020;' +
    'color:#ffffff;text-decoration:none;border-radius:4px;font-weight:bold">Finaliser mon accès</a></p>' +
    '<p style="font-size:13px;color:#5a5048">Si le bouton ne fonctionne pas, copiez ce lien :<br>' + link + "</p>" +
    '<p style="font-size:13px;color:#5a5048">Ce lien est valable ' + SIGNUP_TTL_HOURS + " heures.</p>" +
    '<p style="font-size:12px;color:#8a8378">Si vous n\'êtes pas concerné par ce message, ignorez-le.</p>' +
    "</div>";
  MailApp.sendEmail({ to: email, subject: subject, htmlBody: html, name: "Compteur Lisier" });
}

/**
 * Email « nouveau mot de passe ». byUser = true : demandé par l'utilisateur
 * depuis l'app (« Mot de passe oublié ») ; false : envoyé par l'administrateur.
 */
function sendResetEmail_(email, link, ttlHours, byUser) {
  var intro = byUser
    ? "Vous avez demandé à changer le mot de passe de votre accès à l'application Compteur Lisier."
    : "L'administrateur vous envoie un lien pour changer le mot de passe de votre accès à l'application Compteur Lisier.";
  var html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#141008;line-height:1.6">' +
    "<p>Bonjour,</p>" +
    "<p>" + intro + " Pour choisir un nouveau mot de passe, ouvrez ce lien depuis votre téléphone :</p>" +
    '<p><a href="' + link + '" style="display:inline-block;padding:12px 22px;background:#7a5020;' +
    'color:#ffffff;text-decoration:none;border-radius:4px;font-weight:bold">Choisir un nouveau mot de passe</a></p>' +
    '<p style="font-size:13px;color:#5a5048">Si le bouton ne fonctionne pas, copiez ce lien :<br>' + link + "</p>" +
    '<p style="font-size:13px;color:#5a5048">Ce lien est valable ' + ttlHours + " heures et ne sert qu'une fois.</p>" +
    '<p style="font-size:12px;color:#8a8378">Si vous n\'êtes pas à l\'origine de cette demande, ignorez ce message : ' +
    "votre mot de passe actuel reste valable.</p>" +
    "</div>";
  MailApp.sendEmail({ to: email, subject: "Nouveau mot de passe — Compteur Lisier", htmlBody: html, name: "Compteur Lisier" });
}

// ------------------------------------------------------------------
//  FEUILLE « Utilisateurs » + sessions
// ------------------------------------------------------------------
function usersSheet_(ss) {
  var s = ss.getSheetByName(USERS_SHEET);
  if (!s) {
    s = ss.insertSheet(USERS_SHEET);
    s.getRange(1, 1, 1, USERS_HEADERS.length).setValues([USERS_HEADERS]).setFontWeight("bold");
    s.setFrozenRows(1);
    s.hideSheet();
  } else {
    migrateUsersHeaders_(s);
  }
  return s;
}
/** Ajoute en fin de ligne d'en-tête les colonnes manquantes (ex. CodePostal, Ville). */
function migrateUsersHeaders_(s) {
  var lastCol = s.getLastColumn();
  if (lastCol >= USERS_HEADERS.length) return;
  var header = s.getRange(1, 1, 1, Math.max(lastCol, 1)).getValues()[0];
  for (var i = lastCol; i < USERS_HEADERS.length; i++) {
    if (header.indexOf(USERS_HEADERS[i]) === -1) s.getRange(1, i + 1).setValue(USERS_HEADERS[i]).setFontWeight("bold");
  }
}
function emptyUser_() { var a = []; for (var i = 0; i < USERS_HEADERS.length; i++) a.push(""); return a; }
function colIdx_(name) { return USERS_HEADERS.indexOf(name); }
function getField_(vals, name) { return vals[colIdx_(name)]; }
function setField_(vals, name, v) { vals[colIdx_(name)] = v; }
function writeRow_(sheet, row, vals) { sheet.getRange(row, 1, 1, USERS_HEADERS.length).setValues([vals]); }
function profileFromRow_(vals) {
  return {
    email: getField_(vals, "Email"),
    nom: getField_(vals, "Nom"),
    raison: getField_(vals, "Raison"),
    adresse: String(getField_(vals, "Adresse") || ""),
    codePostal: cpFromCell_(getField_(vals, "CodePostal")),
    ville: String(getField_(vals, "Ville") || "")
  };
}
/** Adresse complète sur une ligne : « 12 rue des Lilas, 38270 Beaufort ». */
function formatAdresse_(p) {
  var cpVille = [String(p.codePostal || "").trim(), String(p.ville || "").trim()].filter(String).join(" ");
  return [String(p.adresse || "").trim(), cpVille].filter(String).join(", ");
}
/** Google Sheets convertit « 01000 » en nombre 1000 : on remet les 5 chiffres. */
function cpFromCell_(v) {
  if (typeof v === "number") return v ? ("00000" + Math.round(v)).slice(-5) : "";
  return String(v || "").trim();
}
function isCodePostal_(v) { return /^[0-9]{5}$/.test(String(v || "").trim()); }
function userLine_(v) {
  var p = profileFromRow_(v);
  var incomplet = (getField_(v, "Statut") === "actif" && (!p.codePostal || !p.ville)) ? "  ⚠️ adresse incomplète" : "";
  return p.email + " — " + getField_(v, "Statut") + (p.nom ? " — " + p.nom : "") + incomplet;
}

function userRowByEmail_(sheet, email) {
  var last = sheet.getLastRow();
  if (last < 2) return null;
  var col = sheet.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < col.length; i++) {
    if (lc_(col[i][0]) === email) {
      var row = i + 2;
      return { row: row, values: sheet.getRange(row, 1, 1, USERS_HEADERS.length).getValues()[0] };
    }
  }
  return null;
}
function userRowByJeton_(sheet, jetonHash) {
  var last = sheet.getLastRow();
  if (last < 2 || !jetonHash) return null;
  var jc = colIdx_("JetonHash") + 1;
  var col = sheet.getRange(2, jc, last - 1, 1).getValues();
  for (var i = 0; i < col.length; i++) {
    if (String(col[i][0]) && String(col[i][0]) === jetonHash) {
      var row = i + 2;
      return { row: row, values: sheet.getRange(row, 1, 1, USERS_HEADERS.length).getValues()[0] };
    }
  }
  return null;
}

/** Ajoute une session (jeton aléatoire), purge les expirées, écrit la ligne. */
function addSession_(sheet, row, vals) {
  var raw = randToken_();
  var now = nowMs_();
  var arr = [];
  try { arr = JSON.parse(getField_(vals, "Sessions") || "[]"); } catch (_) { arr = []; }
  arr = arr.filter(function (s) { return s && s.e > now; });
  arr.push({ t: sha256Hex_(raw), e: now + SESSION_TTL_DAYS * 24 * 3600 * 1000 });
  if (arr.length > 20) arr = arr.slice(arr.length - 20);
  setField_(vals, "Sessions", JSON.stringify(arr));
  writeRow_(sheet, row, vals);
  return raw;
}

/** Retrouve l'utilisateur actif détenteur d'une session valide, sinon null. */
function validateSessionToken_(ss, token) {
  if (!token) return null;
  var hash = sha256Hex_(token);
  var sheet = usersSheet_(ss);
  var last = sheet.getLastRow();
  if (last < 2) return null;
  var all = sheet.getRange(2, 1, last - 1, USERS_HEADERS.length).getValues();
  var now = nowMs_();
  for (var i = 0; i < all.length; i++) {
    if (getField_(all[i], "Statut") !== "actif") continue;
    var arr;
    try { arr = JSON.parse(getField_(all[i], "Sessions") || "[]"); } catch (_) { arr = []; }
    for (var j = 0; j < arr.length; j++) {
      if (arr[j] && arr[j].t === hash && arr[j].e > now) return { row: i + 2, values: all[i] };
    }
  }
  return null;
}

// ------------------------------------------------------------------
//  CRYPTO / UTILITAIRES
// ------------------------------------------------------------------
function lc_(s) { return String(s || "").trim().toLowerCase(); }
function nowMs_() { return new Date().getTime(); }

function sha256Hex_(str) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(str), Utilities.Charset.UTF_8);
  var out = "";
  for (var i = 0; i < raw.length; i++) {
    var b = (raw[i] + 256) % 256;
    out += (b < 16 ? "0" : "") + b.toString(16);
  }
  return out;
}
function randToken_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ""); }
function makeSalt_() { return randToken_().substring(0, 32); }

/** Hachage salé et itéré du mot de passe (pas de bcrypt en Apps Script). */
function hashPw_(pw, salt) {
  var h = String(pw);
  for (var i = 0; i < HASH_ITER; i++) h = sha256Hex_(salt + "|" + h);
  return h;
}
function constantTimeEq_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var r = 0;
  for (var i = 0; i < a.length; i++) r |= (a.charCodeAt(i) ^ b.charCodeAt(i));
  return r === 0;
}

// ------------------------------------------------------------------
//  FEUILLE « Pompages » + anti-doublon + Drive (inchangé)
// ------------------------------------------------------------------
function getOrCreateDataSheet_(ss) {
  var sheet = ss.getSheetByName(DATA_SHEET);
  if (!sheet) {
    var first = ss.getSheets()[0];
    if (first && first.getLastRow() === 0 && ss.getSheets().length === 1) {
      first.setName(DATA_SHEET);
      sheet = first;
    } else {
      sheet = ss.insertSheet(DATA_SHEET);
    }
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight("bold");
    sheet.setFrozenRows(1);
    sheet.setColumnWidths(1, HEADERS.length, 130);
  } else {
    migrateHeaders_(sheet);
  }
  return sheet;
}

/**
 * Migration douce et idempotente des tableurs créés avant l'ajout des
 * colonnes « Entreprise » et « Adresse ». On insère chaque colonne manquante à
 * sa place et on renomme l'ancienne colonne « Personne » en « Intervenant » :
 * les lignes déjà présentes restent alignées (colonnes ajoutées laissées vides
 * pour l'historique). Peut être rejouée sans effet si tout est déjà en place.
 */
function migrateHeaders_(sheet) {
  var header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(normHeader_); // insensible aux majuscules et espaces

  var persIdx = header.indexOf("personne");
  if (persIdx !== -1) {
    sheet.getRange(1, persIdx + 1).setValue("Intervenant");
    header[persIdx] = "intervenant";
  }
  if (header.indexOf("entreprise") === -1) {
    var interIdx = header.indexOf("intervenant");
    var at = (interIdx === -1) ? header.length : interIdx;
    sheet.insertColumnBefore(at + 1);
    sheet.getRange(1, at + 1).setValue("Entreprise");
    sheet.setColumnWidth(at + 1, 150);
    header.splice(at, 0, "entreprise");
  }
  if (header.indexOf("adresse") === -1) {
    var entIdx = header.indexOf("entreprise");
    var at2 = (entIdx === -1) ? header.length : entIdx + 1;
    sheet.insertColumnBefore(at2 + 1);
    sheet.getRange(1, at2 + 1).setValue("Adresse");
    sheet.setColumnWidth(at2 + 1, 200);
    header.splice(at2, 0, "adresse");
  }
  if (header.indexOf("destination") === -1) {
    var bordIdx = header.indexOf("bordereau");
    var at3 = (bordIdx === -1) ? header.length : bordIdx; // juste avant « Bordereau »
    sheet.insertColumnBefore(at3 + 1);
    sheet.getRange(1, at3 + 1).setValue("Destination");
    sheet.setColumnWidth(at3 + 1, 140);
    header.splice(at3, 0, "destination");
  }
  sheet.getRange(1, 1, 1, sheet.getLastColumn()).setFontWeight("bold");
}

function getOrCreateIdSheet_(ss) {
  var s = ss.getSheetByName(ID_SHEET);
  if (!s) {
    s = ss.insertSheet(ID_SHEET);
    s.getRange(1, 1).setValue("id");
    s.hideSheet();
  }
  return s;
}

function getOrCreateBordereauxFolder_(ss) {
  if (FOLDER_ID) return DriveApp.getFolderById(FOLDER_ID);
  var parents = DriveApp.getFileById(ss.getId()).getParents();
  var parent = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  var it = parent.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : parent.createFolder(FOLDER_NAME);
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
