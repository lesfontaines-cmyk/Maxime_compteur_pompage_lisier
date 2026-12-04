// Tests de l'application dans un vrai navigateur (Chromium via Playwright).
// Le script Google est simulé : chaque test décrit les réponses du serveur.
"use strict";
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };

let server, base, browser;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
    if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await new Promise((r) => server.close(r));
});

const PROFILE = { email: "client@ex.fr", nom: "Jean Dupont", raison: "EARL Dupont", adresse: "12 rue A", codePostal: "01000", ville: "Bourg" };

/**
 * Ouvre une page avec un faux script Google. `handlers` : { action: (body) => réponse }.
 * Action sans handler -> { ok:false, error:"unknown-action" } (comme le vrai script).
 */
async function openApp(handlers = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const calls = [];
  // AUCUNE requête ne sort de la machine : l'app (127.0.0.1) est servie
  // normalement, le script Google est simulé, le reste (polices Google…) reçoit
  // une réponse vide. Les tests ne dépendent donc ni du réseau ni de Google.
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") return route.continue();
    if (/(^|\.)script\.google(usercontent)?\.com$/.test(url.hostname)) {
      const body = JSON.parse(route.request().postData() || "{}");
      calls.push(body);
      const h = handlers[body.action];
      const resp = h ? await h(body) : { ok: false, error: "unknown-action" };
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(resp) });
    }
    const css = route.request().resourceType() === "stylesheet";
    return route.fulfill({ status: 200, contentType: css ? "text/css" : "application/octet-stream", body: "" });
  });
  const close = async () => {
    await context.close();
    assert.deepEqual(errors, [], "aucune erreur JavaScript dans la page");
  };
  return { page, calls, close, errors };
}
const lastCall = (calls, action) => calls.filter((c) => c.action === action).pop();

describe("Connexion", () => {
  test("écran de connexion, messages d'erreur", async () => {
    const { page, calls, close } = await openApp({ login: (b) => (b.password === "bon-mdp" ? { ok: true, token: "S", profile: PROFILE } : { ok: false, error: "auth" }) });
    await page.goto(base);
    await page.waitForSelector("#loginForm:not([hidden])");
    await page.click("#loginBtn");
    assert.match(await page.textContent("#loginErr"), /Renseignez votre email/);
    await page.fill("#loginEmail", "Client@Ex.fr");
    await page.fill("#loginPassword", "mauvais");
    await page.click("#loginBtn");
    await page.waitForSelector("#loginErr:not([hidden])");
    assert.match(await page.textContent("#loginErr"), /incorrect/);
    assert.equal(lastCall(calls, "login").email, "client@ex.fr");
    await page.fill("#loginPassword", "bon-mdp");
    await page.click("#loginBtn");
    await page.waitForSelector("#authView", { state: "hidden" });
    await close();
  });
  test("session expirée : retour à la connexion avec message", async () => {
    const { page, close } = await openApp({ session: () => ({ ok: false }) });
    await page.goto(base);
    await page.evaluate((p) => { localStorage.setItem("lisier.session", "VIEILLE"); localStorage.setItem("lisier.profile", JSON.stringify(p)); }, PROFILE);
    await page.reload();
    await page.waitForSelector("#loginErr:not([hidden])");
    assert.match(await page.textContent("#loginErr"), /session a expiré/);
    assert.equal(await page.inputValue("#loginEmail"), "client@ex.fr");
    await close();
  });
  test("panne passagère de Google au contrôle de session : l'utilisateur reste connecté", async () => {
    for (const resp of [{ ok: false, error: "busy" }, { ok: false, error: "Exception: Service Spreadsheets failed" }]) {
      const { page, calls, close } = await openApp({ session: () => resp });
      await page.goto(base);
      await page.evaluate((p) => { localStorage.setItem("lisier.session", "S"); localStorage.setItem("lisier.profile", JSON.stringify(p)); }, PROFILE);
      await page.reload();
      await page.waitForFunction(() => true);
      await page.waitForTimeout(400);
      assert.ok(lastCall(calls, "session"), "contrôle de session envoyé");
      assert.ok(await page.isHidden("#authView"), JSON.stringify(resp) + " : toujours connecté");
      assert.equal(await page.evaluate(() => localStorage.getItem("lisier.session")), "S");
      await close();
    }
  });
});

describe("Inscription (adresse éclatée)", () => {
  test("rue, code postal (5 chiffres) et ville obligatoires, envoyés séparément", async () => {
    const { page, calls, close } = await openApp({
      signupInfo: () => ({ ok: true, email: "client@ex.fr" }),
      finalizeSignup: () => ({ ok: true, token: "S", profile: PROFILE }),
    });
    await page.goto(base + "?signup=TOK");
    await page.waitForSelector("#signupForm:not([hidden])");
    for (const [sel, v] of [["#signupPassword", "motdepasse"], ["#signupPassword2", "motdepasse"], ["#signupNom", "Jean"], ["#signupRaison", "EARL"], ["#signupAdresse", "12 rue A"], ["#signupVille", "Bourg"]]) await page.fill(sel, v);
    await page.fill("#signupCp", "1000");
    await page.click("#signupBtn");
    assert.match(await page.textContent("#signupErr"), /5 chiffres/);
    assert.equal(lastCall(calls, "finalizeSignup"), undefined, "rien envoyé tant que le CP est faux");
    await page.fill("#signupCp", "01000");
    await page.click("#signupBtn");
    await page.waitForSelector("#authView", { state: "hidden" });
    const sent = lastCall(calls, "finalizeSignup");
    assert.deepEqual([sent.adresse, sent.codePostal, sent.ville, sent.token], ["12 rue A", "01000", "Bourg", "TOK"]);
    assert.ok(!page.url().includes("signup="), "le lien est retiré de l'adresse");
    await close();
  });
  test("adresse complète affichée dans les options du compte", async () => {
    const { page, close } = await openApp({ session: () => ({ ok: true, profile: PROFILE }) });
    await page.goto(base);
    await page.evaluate((p) => { localStorage.setItem("lisier.session", "S"); localStorage.setItem("lisier.profile", JSON.stringify(p)); }, PROFILE);
    await page.reload();
    await page.waitForSelector("#authView", { state: "hidden" });
    await page.click("#btnSettings");
    await page.waitForSelector("#settings:not([hidden])");
    assert.equal(await page.textContent("#accAdresse"), "12 rue A, 01000 Bourg");
    assert.equal(await page.textContent("#accNom"), "Jean Dupont");
    await close();
  });
});

describe("Mot de passe oublié", () => {
  test("demande : email prérempli, contrôles, confirmation, bouton bloqué puis débloqué si l'email change", async () => {
    let mode = "ok";
    const { page, calls, close } = await openApp({
      forgotPassword: () => (mode === "ok" ? { ok: true } : mode === "mail" ? { ok: false, error: "mail" } : { ok: false, error: "unknown-action" }),
    });
    await page.goto(base);
    await page.waitForSelector("#loginForm:not([hidden])");
    await page.fill("#loginEmail", "Client@Ex.fr");
    await page.click("#forgotLink");
    assert.ok(await page.isVisible("#forgotForm"));
    assert.equal(await page.inputValue("#forgotEmail"), "client@ex.fr");

    await page.fill("#forgotEmail", "");
    await page.click("#forgotBtn");
    assert.match(await page.textContent("#forgotErr"), /Renseignez/);

    await page.fill("#forgotEmail", "clinet@ex.fr");
    await page.click("#forgotBtn");
    await page.waitForSelector("#forgotOk:not([hidden])");
    assert.ok(await page.isDisabled("#forgotBtn"), "pas d'envois en rafale");
    assert.match(await page.textContent("#forgotOk"), /clinet@ex\.fr/);

    await page.fill("#forgotEmail", "client@ex.fr");
    assert.ok(!(await page.isDisabled("#forgotBtn")), "email corrigé : on peut redemander");
    assert.ok(await page.isHidden("#forgotOk"));
    await page.click("#forgotBtn");
    await page.waitForSelector("#forgotOk:not([hidden])");
    assert.equal(lastCall(calls, "forgotPassword").email, "client@ex.fr");

    for (const m of ["mail", "old"]) {
      mode = m;
      await page.click("#forgotBack");
      await page.click("#forgotLink");
      await page.fill("#forgotEmail", "client@ex.fr");
      await page.click("#forgotBtn");
      await page.waitForSelector("#forgotErr:not([hidden])");
      assert.match(await page.textContent("#forgotErr"), /indisponible/, `mode ${m} : pas de faux « email envoyé »`);
      assert.ok(await page.isHidden("#forgotOk"));
      assert.ok(!(await page.isDisabled("#forgotBtn")));
    }
    await page.click("#forgotBack");
    assert.ok(await page.isVisible("#loginForm"));
    await close();
  });

  test("lien reçu : nouveau mot de passe seulement, puis connecté ; lien retiré de l'adresse", async () => {
    const { page, calls, close } = await openApp({
      resetInfo: (b) => (b.token === "BON" ? { ok: true, email: "client@ex.fr" } : { ok: false, error: "bad-token" }),
      resetPassword: () => ({ ok: true, token: "SESS", profile: PROFILE }),
      session: () => ({ ok: true, profile: PROFILE }),
    });
    await page.goto(base + "?reset=BON");
    await page.waitForSelector("#resetForm:not([hidden])");
    assert.equal(await page.textContent("#resetEmail"), "client@ex.fr");
    assert.equal(await page.locator("#resetForm input:visible").count(), 2, "seulement les 2 champs mot de passe");
    await page.fill("#resetPassword", "abc");
    await page.fill("#resetPassword2", "abc");
    await page.click("#resetBtn");
    assert.match(await page.textContent("#resetErr"), /8 caractères/);
    await page.fill("#resetPassword", "nouveaumdp");
    await page.fill("#resetPassword2", "autre");
    await page.click("#resetBtn");
    assert.match(await page.textContent("#resetErr"), /correspondent/);
    await page.fill("#resetPassword2", "nouveaumdp");
    await page.click("#resetBtn");
    await page.waitForSelector("#authView", { state: "hidden" });
    const sent = lastCall(calls, "resetPassword");
    assert.deepEqual([sent.token, sent.password], ["BON", "nouveaumdp"]);
    assert.ok(!page.url().includes("reset="));
    assert.equal(await page.evaluate(() => localStorage.getItem("lisier.session")), "SESS");
    await page.reload();
    await page.waitForTimeout(300);
    assert.ok(await page.isHidden("#authView"), "rechargement : toujours connecté");
    await close();
  });

  test("lien expiré / invalide : message clair sur l'écran de connexion", async () => {
    const { page, close } = await openApp({ resetInfo: (b) => ({ ok: false, error: b.token === "VIEUX" ? "expired-token" : "bad-token" }) });
    await page.goto(base + "?reset=VIEUX");
    await page.waitForSelector("#loginErr:not([hidden])");
    assert.match(await page.textContent("#loginErr"), /expiré/);
    assert.ok(!page.url().includes("reset="));
    await page.goto(base + "?reset=FAUX");
    await page.waitForSelector("#loginErr:not([hidden])");
    assert.match(await page.textContent("#loginErr"), /plus valable/);
    await close();
  });

  test("lien déjà utilisé, page rechargée alors qu'on est connecté : l'app s'ouvre sans message trompeur", async () => {
    const { page, close } = await openApp({
      resetInfo: () => ({ ok: false, error: "bad-token" }),
      signupInfo: () => ({ ok: false }), // réponse du serveur pour un lien d'inscription déjà utilisé
      session: () => ({ ok: true, profile: PROFILE }),
    });
    await page.goto(base);
    await page.evaluate((p) => { localStorage.setItem("lisier.session", "S"); localStorage.setItem("lisier.profile", JSON.stringify(p)); }, PROFILE);
    await page.goto(base + "?reset=UTILISE&signup=UTILISE");
    await page.waitForSelector("#authView", { state: "hidden" });
    assert.ok(!page.url().includes("reset=") && !page.url().includes("signup="), "adresse nettoyée");
    await page.goto(base + "?signup=UTILISE"); // ancien lien d'invitation, déjà utilisé
    await page.waitForSelector("#authView", { state: "hidden" });
    assert.ok(!page.url().includes("signup="), "adresse nettoyée");
    await close();
  });

  test("lien expiré ouvert sur un téléphone où quelqu'un est connecté : le message s'affiche quand même", async () => {
    const { page, close } = await openApp({ resetInfo: () => ({ ok: false, error: "expired-token" }), signupInfo: () => ({ ok: false, error: "expired" }) });
    await page.goto(base);
    await page.evaluate((p) => { localStorage.setItem("lisier.session", "S"); localStorage.setItem("lisier.profile", JSON.stringify(p)); }, PROFILE);
    await page.goto(base + "?reset=VIEUX");
    await page.waitForSelector("#loginErr:not([hidden])");
    assert.match(await page.textContent("#loginErr"), /expiré/);
    await page.goto(base + "?signup=VIEUX");
    await page.waitForSelector("#loginErr:not([hidden])");
    assert.match(await page.textContent("#loginErr"), /invalide ou expiré/);
    await close();
  });

  test("panne passagère à l'ouverture d'un lien : message « indisponible », le lien est gardé pour réessayer", async () => {
    let busy = true;
    const { page, close } = await openApp({ resetInfo: () => (busy ? { ok: false, error: "busy" } : { ok: true, email: "client@ex.fr" }) });
    await page.goto(base + "?reset=BON");
    await page.waitForSelector("#loginErr:not([hidden])");
    assert.match(await page.textContent("#loginErr"), /momentanément indisponible/);
    assert.ok(page.url().includes("reset=BON"), "lien conservé");
    busy = false;
    await page.reload();
    await page.waitForSelector("#resetForm:not([hidden])");
    await close();
  });

  test("script publié encore ancien : le lien admin (?reset=X&signup=X) retombe sur l'inscription", async () => {
    const { page, close } = await openApp({ signupInfo: () => ({ ok: true, email: "client@ex.fr" }) });
    await page.goto(base + "?reset=ADM&signup=ADM");
    await page.waitForSelector("#signupForm:not([hidden])");
    assert.equal(await page.textContent("#signupEmail"), "client@ex.fr");
    assert.ok(!page.url().includes("reset=") && page.url().includes("signup=ADM"));
    await page.goto(base + "?reset=XYZ");
    await page.waitForSelector("#loginErr:not([hidden])");
    assert.match(await page.textContent("#loginErr"), /pas encore disponible/);
    await close();
  });

  test("script à jour : le lien admin donne le formulaire « mot de passe seul » et nettoie l'adresse", async () => {
    const { page, close } = await openApp({
      resetInfo: () => ({ ok: true, email: "client@ex.fr" }),
      resetPassword: () => ({ ok: true, token: "S2", profile: PROFILE }),
      session: () => ({ ok: true, profile: PROFILE }),
    });
    await page.goto(base + "?reset=ADM&signup=ADM");
    await page.waitForSelector("#resetForm:not([hidden])");
    await page.fill("#resetPassword", "nouveaumdp");
    await page.fill("#resetPassword2", "nouveaumdp");
    await page.click("#resetBtn");
    await page.waitForSelector("#authView", { state: "hidden" });
    assert.ok(!page.url().includes("reset=") && !page.url().includes("signup="));
    await close();
  });
});
