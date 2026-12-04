// Passage de la version du script réellement en production jusqu'en décembre
// 2026 (celle du 24 juillet, tests/fixtures/Code-prod-2026-07-24.gs) au nouveau
// code, sur les MÊMES données — puis réparation des données abîmées entre-temps.
"use strict";
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { jsPDF } = require("../vendor/jspdf.umd.min.js");
const { makeEnv, createActiveUser, HOUR } = require("./helpers/gas-env");

const JULY = fs.readFileSync(path.join(__dirname, "fixtures", "Code-prod-2026-07-24.gs"), "utf8");

/** Bordereau PDF construit comme dans l'app (même bibliothèque, mêmes appels). */
function bordereau(destination) {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  let y = 10;
  const box = (title, value) => {
    doc.setFont("helvetica", "bold"); doc.setFontSize(8); doc.setTextColor(120, 110, 100);
    doc.text(title.toUpperCase(), 13, y + 5);
    doc.setTextColor(20, 16, 8); doc.setFont("helvetica", "normal"); doc.setFontSize(12);
    doc.text(String(value), 14, y + 12.5);
    y += 20;
  };
  box("1 · Exploitation / producteur", "EARL Test (Épandage d'essai)");
  box("3 · Nature du produit pompé", "Lisier (effluent d'élevage)");
  box("4 · Destination du lisier", destination || "—");
  box("5 · Volume pompé", "1 000 litres");
  return Buffer.from(doc.output("arraybuffer")).toString("base64");
}

/** Lignes de « Pompages » sous forme d'objets { nom de colonne: valeur }. */
function pompages(E) {
  const s = E.ss.getSheetByName("Pompages");
  const [h, ...rows] = s.rows;
  return rows.map((r) => Object.fromEntries(h.map((name, i) => [name, r[i] === undefined ? "" : r[i]])));
}
const pump = (E, token, id, destination, pdfDest = destination) =>
  E.post({ action: "pump", token, id, volumeL: 1000, destination, pdfBase64: bordereau(pdfDest), filename: id + ".pdf" });

describe("Passage depuis la version de juillet (en production jusqu'en décembre 2026)", () => {
  test("comptes, mots de passe et sessions créés par la version de juillet restent valides", () => {
    const J = makeEnv({ code: JULY });
    const tok = createActiveUser(J, "a@ex.fr");
    assert.equal(pump(J, tok, "p1", "Épandage").ok, true);

    const N = makeEnv({ from: J }); // « Nouvelle version » publiée
    const s = N.post({ action: "session", token: tok });
    assert.equal(s.ok, true, "session de juillet toujours valide");
    assert.equal(s.profile.email, "a@ex.fr");
    assert.equal(N.post({ action: "login", email: "a@ex.fr", password: "motdepasse" }).ok, true, "mot de passe de juillet accepté");
    assert.deepEqual(N.post({ action: "pump", token: tok, id: "p1", volumeL: 1000 }), { ok: true, duplicate: true }, "envoi déjà reçu reconnu");
    assert.equal(N.post({ action: "forgotPassword", email: "a@ex.fr" }).ok, true);
    assert.equal(N.post({ action: "resetInfo", token: N.linkOf(N.lastMail()).searchParams.get("reset") }).ok, true);
  });

  test("réparation : liens de bordereau remis sous « Bordereau », destination relue sur le PDF, sans risque à relancer", () => {
    const J = makeEnv({ code: JULY });
    const tok = createActiveUser(J, "a@ex.fr");
    pump(J, tok, "p1", "Épandage");                 // juillet, tableur à 7 colonnes
    makeEnv({ from: J }).ctx.majColonnesTableur();   // l'admin crée « Destination » depuis le menu (fin octobre)
    pump(J, tok, "p2", "Méthanisation");            // juillet écrit encore 7 valeurs → décalage
    pump(J, tok, "p3", "", "");                     // bordereau sans destination (« — »)
    const N = makeEnv({ from: J });
    pump(N, tok, "p4", "Épandage");                 // nouveau code : ligne correcte

    let rows = pompages(N);
    assert.match(rows[1].Destination, /^https:\/\/drive\.google\.com\//, "état réel avant réparation : lien dans Destination");
    assert.equal(rows[1].Bordereau, "");

    const r = N.ctx.reparerDonnees();
    rows = pompages(N);
    assert.deepEqual(rows.map((x) => x.Destination), ["Épandage", "Méthanisation", "", "Épandage"]);
    rows.forEach((x, i) => assert.equal(x.Bordereau, `https://drive.google.com/file/d/FAKEFILEID000${i + 1}/view?usp=drivesdk`, "lien " + (i + 1)));
    assert.equal(r.liens, 2);
    assert.equal(r.destinations, 2);
    assert.equal(r.sansDestination, 1);
    assert.deepEqual([...r.incomplets], ["a@ex.fr"], "compte créé par juillet : code postal et ville à compléter");
    assert.match(r.texte, /Modifier un utilisateur/);

    const avant = JSON.stringify(N.ss.getSheetByName("Pompages").rows);
    const r2 = N.ctx.reparerDonnees();
    assert.equal(JSON.stringify(N.ss.getSheetByName("Pompages").rows), avant, "deuxième passage : aucun changement");
    assert.equal(r2.liens + r2.destinations, 0);
  });

  test("réparation : lien en attente d'un compte désactivé par la version de juillet annulé", () => {
    const J = makeEnv({ code: JULY });
    createActiveUser(J, "b@ex.fr");
    const link = new URL(J.ctx.resetUserPassword("b@ex.fr"));
    J.ctx.deactivateUser("b@ex.fr");                // juillet ne vide pas le lien
    const token = link.searchParams.get("signup");

    const N = makeEnv({ from: J });
    N.advance(HOUR);
    assert.equal(N.post({ action: "signupInfo", token }).ok, true, "faille héritée de juillet, avant réparation");
    const r = N.ctx.reparerDonnees();
    assert.equal(r.jetons, 1);
    assert.equal(N.post({ action: "signupInfo", token }).ok, false);
    assert.equal(N.post({ action: "finalizeSignup", token, password: "intrus123", nom: "X", raison: "X", adresse: "X", codePostal: "38000", ville: "X" }).error, "bad-token");
    assert.equal(N.usersRow("b@ex.fr").Statut, "desactive");
  });

  test("réparation interrompue par la limite de temps : signalée, puis reprise au passage suivant", () => {
    const J = makeEnv({ code: JULY });
    const tok = createActiveUser(J, "a@ex.fr");
    makeEnv({ from: J }).ctx.majColonnesTableur();
    pump(J, tok, "p1", "Méthanisation");
    const N = makeEnv({ from: J });
    const r1 = N.ctx.reparerDonnees(-1);
    assert.equal(r1.liens, 1, "le déplacement des liens est immédiat");
    assert.equal(r1.restants, 1);
    assert.match(r1.texte, /RELANCER/);
    const r2 = N.ctx.reparerDonnees();
    assert.equal(r2.destinations, 1);
    assert.equal(pompages(N)[0].Destination, "Méthanisation");
  });
});

describe("Pompages : chaque valeur sous la colonne de son nom", () => {
  test("colonnes déplacées ou ajoutées à la main dans le tableur : rien n'est décalé", () => {
    const E = makeEnv();
    const tok = createActiveUser(E, "a@ex.fr");
    pump(E, tok, "p1", "Épandage");
    const s = E.ss.getSheetByName("Pompages");
    // L'admin met « Destination » en dernier et ajoute une colonne « Remarque ».
    const move = (row) => { const r = [...row]; const [d] = r.splice(6, 1); r.splice(1, 0, row === s.rows[0] ? "Remarque" : "vu"); r.push(d); return r; };
    s.rows.splice(0, s.rows.length, ...s.rows.map(move));
    pump(E, tok, "p2", "Méthanisation");
    const last = pompages(E)[1];
    assert.equal(last.Destination, "Méthanisation");
    assert.match(last.Bordereau, /^https:\/\/drive\.google\.com\//);
    assert.equal(last.Remarque, "");
    assert.equal(last["Volume (L)"], 1000);
  });

  test("colonne supprimée par erreur : recréée en fin de ligne, la valeur n'est pas perdue", () => {
    const E = makeEnv();
    const tok = createActiveUser(E, "a@ex.fr");
    pump(E, tok, "p1", "Épandage");
    const s = E.ss.getSheetByName("Pompages");
    s.rows.forEach((r) => r.splice(5, 1)); // « Volume (L) » supprimée
    pump(E, tok, "p2", "Épandage");
    assert.equal(s.rows[0][s.rows[0].length - 1], "Volume (L)");
    assert.equal(pompages(E)[1]["Volume (L)"], 1000);
  });
});

describe("Protections ajoutées", () => {
  test("mot de passe oublié : réserve d'emails gardée pour l'administrateur, même réponse pour tous", () => {
    const E = makeEnv({ mailQuota: 21 });
    createActiveUser(E, "a@ex.fr"); // l'invitation consomme 1 email → 20 restants
    const before = E.mails.length;
    assert.deepEqual(E.post({ action: "forgotPassword", email: "a@ex.fr" }), { ok: false, error: "mail" });
    assert.deepEqual(E.post({ action: "forgotPassword", email: "inconnu@ex.fr" }), { ok: false, error: "mail" }, "ne révèle pas quels comptes existent");
    assert.equal(E.mails.length, before);
    assert.equal(E.usersRow("a@ex.fr").ResetLe, "");
    E.ctx.inviteUser("c@ex.fr");
    assert.equal(E.mails.length, before + 1, "l'administrateur peut toujours inviter");
    E.setMailQuota(50);
    assert.deepEqual(E.post({ action: "forgotPassword", email: "a@ex.fr" }), { ok: true });
  });

  test("actions de l'administrateur sous le même verrou que l'application", () => {
    const E = makeEnv();
    createActiveUser(E, "a@ex.fr");
    for (const [name, call] of [
      ["inviteUser", () => E.ctx.inviteUser("d@ex.fr")],
      ["resetUserPassword", () => E.ctx.resetUserPassword("a@ex.fr")],
      ["modifierUtilisateur", () => E.ctx.modifierUtilisateur("a@ex.fr", { ville: "Grenoble" })],
      ["deactivateUser", () => E.ctx.deactivateUser("a@ex.fr")],
      ["majColonnesTableur", () => E.ctx.majColonnesTableur()],
    ]) {
      const n = E.locks.taken;
      call();
      assert.equal(E.locks.taken, n + 1, name);
      assert.equal(E.locks.held, 0, name + " : verrou rendu");
    }
  });
});
