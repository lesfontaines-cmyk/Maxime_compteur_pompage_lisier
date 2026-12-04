// Tests du script Google (google-apps-script/Code.gs), exécuté dans un faux
// environnement Apps Script (tests/helpers/gas-env.js).
"use strict";
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { makeEnv, createActiveUser, MIN, HOUR } = require("./helpers/gas-env");

describe("Point d'entrée", () => {
  test("GET répond et indique la version publiée (build)", () => {
    const r = makeEnv().get();
    assert.equal(r.ok, true);
    assert.equal(r.service, "Compteur Lisier");
    assert.equal(r.build, "manuel");
  });
  test("action inconnue et requête vide refusées proprement", () => {
    const E = makeEnv();
    assert.equal(E.post({ action: "nimportequoi" }).error, "unknown-action");
    assert.equal(JSON.parse(E.ctx.doPost({}).text).error, "no-data");
  });
});

describe("Inscription", () => {
  test("inscription complète : identité et adresse éclatée enregistrées", () => {
    const E = makeEnv();
    createActiveUser(E, "Jean@Ex.fr");
    const u = E.usersRow("jean@ex.fr");
    assert.equal(u.Statut, "actif");
    assert.equal(u.Adresse, "12 rue des Lilas");
    assert.equal(u.Ville, "Beaufort");
    assert.notEqual(u.Hash, "motdepasse", "le mot de passe n'est jamais stocké en clair");
  });
  test("champs d'adresse obligatoires et code postal sur 5 chiffres", () => {
    const E = makeEnv();
    const tok = new URL(E.ctx.inviteUser("a@ex.fr")).searchParams.get("signup");
    const base = { action: "finalizeSignup", token: tok, password: "motdepasse", nom: "A", raison: "A", adresse: "1 rue", codePostal: "38270", ville: "Beaufort" };
    assert.equal(E.post({ ...base, ville: "" }).error, "missing-identity");
    assert.equal(E.post({ ...base, adresse: " " }).error, "missing-identity");
    assert.equal(E.post({ ...base, codePostal: "3827" }).error, "bad-postcode");
    assert.equal(E.post({ ...base, codePostal: "abcde" }).error, "bad-postcode");
    assert.equal(E.post({ ...base, password: "court" }).error, "weak-password");
    assert.equal(E.post({ ...base, token: "faux" }).error, "bad-token");
    assert.equal(E.post(base).ok, true);
  });
  test("lien d'inscription expiré après 72 h et à usage unique", () => {
    const E = makeEnv();
    const tok = new URL(E.ctx.inviteUser("a@ex.fr")).searchParams.get("signup");
    E.advance(73 * HOUR);
    assert.equal(E.post({ action: "signupInfo", token: tok }).error, "expired");
    const tok2 = new URL(E.ctx.inviteUser("a@ex.fr")).searchParams.get("signup");
    const body = { action: "finalizeSignup", token: tok2, password: "motdepasse", nom: "A", raison: "A", adresse: "1 rue", codePostal: "38270", ville: "B" };
    assert.equal(E.post(body).ok, true);
    assert.equal(E.post(body).error, "bad-token");
  });
});

describe("Connexion et sessions", () => {
  test("bon / mauvais mot de passe, email inconnu : même réponse générique", () => {
    const E = makeEnv();
    createActiveUser(E, "jean@ex.fr");
    assert.equal(E.post({ action: "login", email: " JEAN@ex.fr ", password: "motdepasse" }).ok, true);
    assert.equal(E.post({ action: "login", email: "jean@ex.fr", password: "mauvais!" }).error, "auth");
    assert.equal(E.post({ action: "login", email: "inconnu@ex.fr", password: "x" }).error, "auth");
  });
  test("une session expire au bout de 30 jours (comportement voulu)", () => {
    const E = makeEnv();
    const s = createActiveUser(E, "jean@ex.fr");
    E.advance(29 * 24 * HOUR);
    assert.equal(E.post({ action: "session", token: s }).ok, true);
    E.advance(2 * 24 * HOUR);
    assert.equal(E.post({ action: "session", token: s }).ok, false);
  });
  test("compte désactivé : plus de connexion ni de session", () => {
    const E = makeEnv();
    const s = createActiveUser(E, "jean@ex.fr");
    E.ctx.deactivateUser("jean@ex.fr");
    assert.equal(E.post({ action: "session", token: s }).ok, false);
    assert.equal(E.post({ action: "login", email: "jean@ex.fr", password: "motdepasse" }).ok, false);
  });
});

describe("Codes postaux et adresse", () => {
  test("« 01000 » (converti en nombre par Sheets) est relu sur 5 chiffres", () => {
    const E = makeEnv();
    const s = createActiveUser(E, "ain@ex.fr", { codePostal: "01000", ville: "Bourg-en-Bresse" });
    assert.equal(typeof E.usersRow("ain@ex.fr").CodePostal, "number", "le faux tableur imite bien Sheets");
    const p = E.post({ action: "session", token: s }).profile;
    assert.equal(p.codePostal, "01000");
    assert.equal(E.ctx.formatAdresse_(p), "12 rue des Lilas, 01000 Bourg-en-Bresse");
  });
  test("l'admin complète une adresse ; le profil renvoyé au téléphone suit", () => {
    const E = makeEnv();
    const s = createActiveUser(E, "jean@ex.fr");
    E.ctx.modifierUtilisateur("jean@ex.fr", { codePostal: "05000", ville: "Gap" });
    const p = E.post({ action: "session", token: s }).profile;
    assert.deepEqual([p.codePostal, p.ville, p.nom], ["05000", "Gap", "Jean Dupont"]);
    assert.throws(() => E.ctx.modifierUtilisateur("jean@ex.fr", { codePostal: "5000" }), /Code postal invalide/);
    assert.throws(() => E.ctx.modifierUtilisateur("jean@ex.fr", { ville: "  " }), /vide/);
    assert.throws(() => E.ctx.modifierUtilisateur("inconnu@ex.fr", { ville: "X" }), /introuvable/);
  });
  test("la modification admin ne touche ni au mot de passe ni aux sessions", () => {
    const E = makeEnv();
    const s = createActiveUser(E, "jean@ex.fr");
    const before = E.usersRow("jean@ex.fr");
    E.ctx.modifierUtilisateur("jean@ex.fr", { nom: "Jean D." });
    const after = E.usersRow("jean@ex.fr");
    assert.equal(after.Hash, before.Hash);
    assert.equal(after.Sel, before.Sel);
    assert.equal(E.post({ action: "session", token: s }).ok, true);
  });
});

describe("Comptes créés par les anciennes versions (feuille à 12 colonnes)", () => {
  function legacyEnv() {
    const E = makeEnv();
    const sh = E.ss.insertSheet("Utilisateurs");
    // Ancienne structure : pas de CodePostal / Ville / ResetLe
    sh.appendRow(["Email", "Statut", "Sel", "Hash", "JetonHash", "JetonExp", "Nom", "Raison", "Adresse", "Sessions", "CreeLe", "MajLe"]);
    const salt = "s".repeat(32);
    sh.appendRow(["old@ex.fr", "actif", salt, E.ctx.hashPw_("ancienmdp", salt), "", "", "Old", "SARL Old", "3 chemin X", "[]", "", ""]);
    return E;
  }
  test("migration : colonnes ajoutées en fin, compte existant intact", () => {
    const E = legacyEnv();
    const r = E.post({ action: "login", email: "old@ex.fr", password: "ancienmdp" });
    assert.equal(r.ok, true);
    assert.deepEqual([r.profile.adresse, r.profile.codePostal, r.profile.ville], ["3 chemin X", "", ""]);
    const hdr = E.ss.getSheetByName("Utilisateurs").rows[0];
    assert.deepEqual([...hdr.slice(12)], ["CodePostal", "Ville", "ResetLe"]);
  });
  test("mot de passe oublié fonctionne sur un ancien compte", () => {
    const E = legacyEnv();
    assert.equal(E.post({ action: "forgotPassword", email: "old@ex.fr" }).ok, true);
    const t = E.linkOf(E.lastMail()).searchParams.get("reset");
    assert.equal(E.post({ action: "resetPassword", token: t, password: "nouveaumdp" }).ok, true);
    assert.equal(E.post({ action: "login", email: "old@ex.fr", password: "nouveaumdp" }).ok, true);
  });
});

describe("Mot de passe oublié", () => {
  function setup() {
    const E = makeEnv();
    const session = createActiveUser(E, "jean@ex.fr");
    return { E, session };
  }
  const resetTokenFromLastMail = (E) => E.linkOf(E.lastMail()).searchParams.get("reset");

  test("email inconnu, compte invité ou désactivé : réponse identique, aucun email", () => {
    const { E } = setup();
    E.ctx.inviteUser("invite@ex.fr");
    createActiveUser(E, "parti@ex.fr");
    E.ctx.deactivateUser("parti@ex.fr");
    const n = E.mails.length;
    for (const email of ["inconnu@ex.fr", "invite@ex.fr", "parti@ex.fr"]) {
      assert.deepEqual(E.post({ action: "forgotPassword", email }), { ok: true });
    }
    assert.equal(E.mails.length, n);
    assert.equal(E.post({ action: "forgotPassword", email: "pasunemail" }).error, "invalid");
  });
  test("demande valide : un email avec un lien ?reset= (et pas ?signup=)", () => {
    const { E } = setup();
    assert.deepEqual(E.post({ action: "forgotPassword", email: " JEAN@ex.fr " }), { ok: true });
    const m = E.lastMail();
    assert.equal(m.to, "jean@ex.fr");
    const link = E.linkOf(m);
    assert.ok(link.searchParams.get("reset"));
    assert.equal(link.searchParams.get("signup"), null);
    assert.equal(E.post({ action: "resetInfo", token: link.searchParams.get("reset") }).email, "jean@ex.fr");
  });
  test("anti-rafale : un seul email par 5 minutes et par compte", () => {
    const { E } = setup();
    E.post({ action: "forgotPassword", email: "jean@ex.fr" });
    const t1 = resetTokenFromLastMail(E);
    const n = E.mails.length;
    E.advance(4 * MIN);
    assert.deepEqual(E.post({ action: "forgotPassword", email: "jean@ex.fr" }), { ok: true });
    assert.equal(E.mails.length, n);
    assert.equal(E.post({ action: "resetInfo", token: t1 }).ok, true, "le 1er lien reste valable");
    E.advance(2 * MIN);
    E.post({ action: "forgotPassword", email: "jean@ex.fr" });
    assert.equal(E.mails.length, n + 1);
    assert.equal(E.post({ action: "resetInfo", token: t1 }).error, "bad-token", "remplacé par le plus récent");
  });
  test("changement : identité conservée, autres sessions fermées, lien à usage unique", () => {
    const { E, session } = setup();
    E.post({ action: "forgotPassword", email: "jean@ex.fr" });
    const t = resetTokenFromLastMail(E);
    assert.equal(E.post({ action: "login", email: "jean@ex.fr", password: "motdepasse" }).ok, true, "ancien mot de passe valable tant que le lien n'est pas utilisé");
    assert.equal(E.post({ action: "resetPassword", token: t, password: "court" }).error, "weak-password");
    const r = E.post({ action: "resetPassword", token: t, password: "nouveaumdp" });
    assert.equal(r.ok, true);
    assert.deepEqual([r.profile.nom, r.profile.raison, r.profile.ville], ["Jean Dupont", "EARL Dupont", "Beaufort"]);
    assert.equal(E.post({ action: "session", token: session }).ok, false, "ancienne session fermée");
    assert.equal(E.post({ action: "session", token: r.token }).ok, true);
    assert.equal(E.post({ action: "login", email: "jean@ex.fr", password: "motdepasse" }).ok, false);
    assert.equal(E.post({ action: "login", email: "jean@ex.fr", password: "nouveaumdp" }).ok, true);
    assert.equal(E.post({ action: "resetPassword", token: t, password: "autremdp1" }).error, "bad-token");
  });
  test("lien expiré après 24 h", () => {
    const { E } = setup();
    E.post({ action: "forgotPassword", email: "jean@ex.fr" });
    const t = resetTokenFromLastMail(E);
    E.advance(25 * HOUR);
    assert.equal(E.post({ action: "resetInfo", token: t }).error, "expired-token");
    assert.equal(E.post({ action: "resetPassword", token: t, password: "nouveaumdp" }).error, "expired-token");
  });
  test("le lien « oublié » ne permet PAS de réécrire l'identité via l'inscription", () => {
    const { E, session } = setup();
    E.post({ action: "forgotPassword", email: "jean@ex.fr" });
    const t = resetTokenFromLastMail(E);
    assert.equal(E.post({ action: "signupInfo", token: t }).ok, false);
    const r = E.post({ action: "finalizeSignup", token: t, password: "pirate123", nom: "Paul", raison: "GAEC Voisin", adresse: "x", codePostal: "73000", ville: "Chambery" });
    assert.equal(r.error, "bad-token");
    assert.equal(E.post({ action: "session", token: session }).profile.raison, "EARL Dupont");
  });
  test("panne d'email : erreur renvoyée, ancien lien intact, nouvel essai possible tout de suite", () => {
    const { E } = setup();
    E.post({ action: "forgotPassword", email: "jean@ex.fr" });
    const t1 = resetTokenFromLastMail(E);
    E.advance(6 * MIN);
    E.failMail("Service invoked too many times for one day: email.");
    assert.deepEqual(E.post({ action: "forgotPassword", email: "jean@ex.fr" }), { ok: false, error: "mail" });
    assert.equal(E.post({ action: "resetInfo", token: t1 }).ok, true);
    E.failMail(null);
    const n = E.mails.length;
    assert.deepEqual(E.post({ action: "forgotPassword", email: "jean@ex.fr" }), { ok: true });
    assert.equal(E.mails.length, n + 1);
  });
  test("compte désactivé : ses liens en attente ne peuvent ni réinitialiser ni réactiver", () => {
    const { E } = setup();
    E.post({ action: "forgotPassword", email: "jean@ex.fr" });
    const t = resetTokenFromLastMail(E);
    const adminTok = new URL(E.ctx.resetUserPassword("jean@ex.fr")).searchParams.get("signup");
    E.ctx.deactivateUser("jean@ex.fr");
    assert.equal(E.post({ action: "resetPassword", token: t, password: "reactive1" }).error, "bad-token");
    const body = { action: "finalizeSignup", password: "reactive1", nom: "X", raison: "X", adresse: "X", codePostal: "38000", ville: "X" };
    assert.equal(E.post({ ...body, token: t }).error, "bad-token");
    assert.equal(E.post({ ...body, token: adminTok }).error, "bad-token");
    assert.equal(E.usersRow("jean@ex.fr").Statut, "desactive");
  });
});

describe("Réinitialisation par l'administrateur", () => {
  test("compte actif : lien ?reset=X&signup=X, utilisable dans les deux parcours", () => {
    const E = makeEnv();
    createActiveUser(E, "jean@ex.fr");
    const link = new URL(E.ctx.resetUserPassword("jean@ex.fr"));
    const t = link.searchParams.get("reset");
    assert.ok(t);
    assert.equal(link.searchParams.get("signup"), t);
    assert.match(E.lastMail().htmlBody, /Choisir un nouveau mot de passe/);
    assert.equal(E.post({ action: "resetInfo", token: t }).ok, true, "nouvelle app : mot de passe seul");
    assert.equal(E.post({ action: "signupInfo", token: t }).ok, true, "ancienne app : repli inscription");
    const r = E.post({ action: "resetPassword", token: t, password: "adminreset1" });
    assert.equal(r.ok, true);
    assert.equal(r.profile.ville, "Beaufort");
  });
  test("compte désactivé : lien d'inscription complet (réactivation voulue par l'admin)", () => {
    const E = makeEnv();
    createActiveUser(E, "jean@ex.fr");
    E.ctx.deactivateUser("jean@ex.fr");
    const link = new URL(E.ctx.resetUserPassword("jean@ex.fr"));
    assert.equal(link.searchParams.get("reset"), null);
    const r = E.post({ action: "finalizeSignup", token: link.searchParams.get("signup"), password: "motdepasse2", nom: "J", raison: "R", adresse: "A", codePostal: "38270", ville: "V" });
    assert.equal(r.ok, true);
    assert.equal(E.usersRow("jean@ex.fr").Statut, "actif");
  });
  test("utilisateur introuvable : erreur claire", () => {
    assert.throws(() => makeEnv().ctx.resetUserPassword("x@ex.fr"), /introuvable/);
  });
});

describe("Enregistrement d'un pompage", () => {
  test("identité et adresse complète prises sur le COMPTE, pas sur le téléphone", () => {
    const E = makeEnv();
    const s = createActiveUser(E, "ain@ex.fr", { codePostal: "01000", ville: "Bourg" });
    const r = E.post({ action: "pump", token: s, volumeL: 12000, destination: "Épandage", id: "p1", nom: "Usurpateur", raison: "Faux", adresse: "Faux" });
    assert.equal(r.ok, true);
    const row = E.ss.getSheetByName("Pompages").rows[1];
    assert.deepEqual([...row.slice(2, 7)], ["EARL Dupont", "12 rue des Lilas, 01000 Bourg", "Jean Dupont", 12000, "Épandage"]);
  });
  test("anti-doublon, session invalide et volume invalide", () => {
    const E = makeEnv();
    const s = createActiveUser(E, "jean@ex.fr");
    assert.equal(E.post({ action: "pump", token: s, volumeL: 10, id: "dup" }).ok, true);
    assert.equal(E.post({ action: "pump", token: s, volumeL: 10, id: "dup" }).duplicate, true);
    assert.equal(E.ss.getSheetByName("Pompages").rows.length, 2);
    assert.equal(E.post({ action: "pump", token: "faux", volumeL: 10 }).error, "unauthorized");
    assert.equal(E.post({ action: "pump", token: s, volumeL: 0 }).error, "invalid");
  });
});
