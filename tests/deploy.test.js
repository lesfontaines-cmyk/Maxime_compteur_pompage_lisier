// Tests de scripts/deploy-apps-script.sh avec un faux clasp et un faux /exec
// qui exécute RÉELLEMENT la version publiée du script (tests/helpers/gas-env.js).
"use strict";
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const { makeEnv, CODE_PATH } = require("./helpers/gas-env");

const ROOT = path.join(__dirname, "..");
const SCRIPT = path.join(ROOT, "scripts", "deploy-apps-script.sh");
const FAKE_CLASP = `node ${path.join(__dirname, "helpers", "fake-clasp.js")}`;
const DEP = "AKfycbTEST_deploiement";
const CODE = fs.readFileSync(CODE_PATH, "utf8");
// « Ancienne » version : sans mot de passe oublié (comme le script publié aujourd'hui).
const OLD_CODE = CODE.replace(/^\s*if \(action === "forgotPassword"\).*\n/m, "").replace(/^var BUILD = "[^"]*";/m, 'var BUILD = "ancien";');
const MANIFEST = JSON.stringify({ timeZone: "Europe/Paris", runtimeVersion: "V8", webapp: { executeAs: "USER_DEPLOYING", access: "ANYONE_ANONYMOUS" } }, null, 2);

let server, port;
let current; // { statePath, mode }
const envCache = new Map();

before(async () => {
  // Faux /exec : sert la version actuellement déployée (ou une version imposée).
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const st = JSON.parse(fs.readFileSync(current.statePath, "utf8"));
      const m = req.url.match(/^\/macros\/s\/([^/]+)\/exec/);
      const d = m && st.deployments.find((x) => x.deploymentId === m[1]);
      if (!d) { res.writeHead(404).end(); return; }
      const v = current.mode === "stale" ? st.staleVersion : d.versionNumber;
      const code = st.versions[v].Code;
      if (!envCache.has(code)) envCache.set(code, makeEnv({ code }));
      const E = envCache.get(code);
      const out = req.method === "GET" ? E.ctx.doGet() : E.ctx.doPost({ postData: { contents: body } });
      res.writeHead(200, { "Content-Type": "application/json" }).end(out.text);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});
after(() => new Promise((r) => server.close(r)));

function newState(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-test-"));
  const state = Object.assign({
    scriptId: "SCRIPT123",
    head: { Code: OLD_CODE, appsscript: MANIFEST, Autre: "// fichier ajouté dans l'éditeur\n" },
    versions: { 5: { Code: OLD_CODE, appsscript: MANIFEST, Autre: "// fichier ajouté dans l'éditeur\n" } },
    deployments: [{ deploymentId: "AKfycbAUTRE", versionNumber: 2, description: "test" }, { deploymentId: DEP, versionNumber: 5, description: "manuel" }],
    calls: [],
  }, overrides);
  const statePath = path.join(dir, "state.json");
  fs.writeFileSync(statePath, JSON.stringify(state));
  return { dir, statePath, read: () => JSON.parse(fs.readFileSync(statePath, "utf8")) };
}

function run(st, env = {}, mode = "normal") {
  current = { statePath: st.statePath, mode };
  const summary = path.join(st.dir, "summary.md");
  return new Promise((resolve) => {
    const p = spawn("bash", [SCRIPT], {
      env: Object.assign({}, process.env, {
        CLASPRC_JSON: JSON.stringify({ tokens: { default: { type: "authorized_user", refresh_token: "x" } } }),
        SCRIPT_ID: "SCRIPT123",
        DEPLOYMENT_ID: DEP,
        BUILD_ID: "abc123def456",
        EXEC_URL: `http://127.0.0.1:${port}/macros/s/${DEP}/exec`,
        CLASP: FAKE_CLASP,
        FAKE_CLASP_STATE: st.statePath,
        VERIFY_ATTEMPTS: "3",
        VERIFY_DELAY: "0.1",
        GITHUB_STEP_SUMMARY: summary,
      }, env),
    });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (out += c));
    p.on("close", (code) => resolve({ code, out, summary: fs.existsSync(summary) ? fs.readFileSync(summary, "utf8") : "" }));
  });
}

describe("Publication du script Google", () => {
  test("publication normale : nouvelle version, BUILD injecté, manifeste et autres fichiers conservés, vérifiée en ligne", async () => {
    const st = newState();
    const r = await run(st);
    assert.equal(r.code, 0, r.out);
    const s = st.read();
    const dep = s.deployments.find((d) => d.deploymentId === DEP);
    assert.equal(dep.versionNumber, 6);
    assert.equal(s.deployments.find((d) => d.deploymentId === "AKfycbAUTRE").versionNumber, 2, "autre déploiement intact");
    assert.match(s.versions[6].Code, /^var BUILD = "abc123def456";$/m);
    assert.equal(s.versions[6].Code.replace(/^var BUILD = .*$/m, ""), CODE.replace(/^var BUILD = .*$/m, ""));
    assert.equal(s.versions[6].appsscript, MANIFEST, "manifeste inchangé");
    assert.ok(s.versions[6].Autre, "fichier ajouté dans l'éditeur conservé");
    assert.match(r.summary, /publié : version 6/);
  });

  test("code identique à la version publiée : rien n'est publié", async () => {
    const st = newState();
    assert.equal((await run(st)).code, 0);
    const before = st.read();
    const r = await run(st, { BUILD_ID: "autrecommit" });
    assert.equal(r.code, 0, r.out);
    const s = st.read();
    assert.deepEqual(Object.keys(s.versions), Object.keys(before.versions), "aucune nouvelle version");
    assert.ok(!s.calls.slice(before.calls.length).some((c) => c.startsWith("push") || c.startsWith("update-deployment")));
    assert.match(r.summary, /déjà à jour/);
  });

  test("FORCE_DEPLOY publie même si le code est identique", async () => {
    const st = newState();
    await run(st);
    const r = await run(st, { BUILD_ID: "force1", FORCE_DEPLOY: "true" });
    assert.equal(r.code, 0, r.out);
    assert.equal(st.read().deployments.find((d) => d.deploymentId === DEP).versionNumber, 7);
  });

  test("essai à blanc : configuration vérifiée, rien publié", async () => {
    const st = newState();
    const r = await run(st, { DRY_RUN: "true" });
    assert.equal(r.code, 0, r.out);
    const s = st.read();
    assert.equal(s.deployments.find((d) => d.deploymentId === DEP).versionNumber, 5);
    assert.ok(!s.calls.some((c) => c.startsWith("push")));
    assert.match(r.summary, /Essai à blanc/);
  });

  test("la nouvelle version ne répond pas en ligne : retour arrière automatique (déploiement ET code)", async () => {
    const st = newState({ staleVersion: 5 });
    const r = await run(st, {}, "stale");
    assert.notEqual(r.code, 0);
    const s = st.read();
    assert.equal(s.deployments.find((d) => d.deploymentId === DEP).versionNumber, 5, "déploiement remis sur la version 5");
    assert.equal(s.head.Code, OLD_CODE, "code HEAD remis comme avant");
    assert.match(r.summary, /Retour arrière effectué/);
  });

  test("tests de fumée en échec (action manquante en ligne) : retour arrière", async () => {
    // La « nouvelle » version publiée a perdu resetInfo : la fumée doit échouer.
    const broken = CODE.replace(/^\s*if \(action === "resetInfo"\).*\n/m, "");
    assert.notEqual(broken, CODE);
    const st = newState();
    // On publie une copie du dépôt dont Code.gs est cassé.
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "repo-"));
    fs.mkdirSync(path.join(repo, "scripts"));
    fs.mkdirSync(path.join(repo, "google-apps-script"));
    fs.copyFileSync(SCRIPT, path.join(repo, "scripts", "deploy-apps-script.sh"));
    fs.copyFileSync(path.join(ROOT, "scripts", "smoke-apps-script.sh"), path.join(repo, "scripts", "smoke-apps-script.sh"));
    fs.copyFileSync(path.join(ROOT, "app.js"), path.join(repo, "app.js"));
    fs.writeFileSync(path.join(repo, "google-apps-script", "Code.gs"), broken);
    current = { statePath: st.statePath, mode: "normal" };
    const r = await new Promise((resolve) => {
      const p = spawn("bash", [path.join(repo, "scripts", "deploy-apps-script.sh")], {
        env: Object.assign({}, process.env, {
          CLASPRC_JSON: "{}", SCRIPT_ID: "SCRIPT123", DEPLOYMENT_ID: DEP, BUILD_ID: "casse1",
          EXEC_URL: `http://127.0.0.1:${port}/macros/s/${DEP}/exec`, CLASP: FAKE_CLASP, FAKE_CLASP_STATE: st.statePath,
          VERIFY_ATTEMPTS: "3", VERIFY_DELAY: "0.1",
        }),
      });
      let out = ""; p.stdout.on("data", (c) => (out += c)); p.stderr.on("data", (c) => (out += c));
      p.on("close", (code) => resolve({ code, out }));
    });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /fumée/);
    assert.equal(st.read().deployments.find((d) => d.deploymentId === DEP).versionNumber, 5);
  });

  test("échec de mise à jour du déploiement : code HEAD restauré, rien publié", async () => {
    const st = newState();
    const r = await run(st, { FAKE_CLASP_FAIL: "update-deployment" });
    assert.notEqual(r.code, 0);
    const s = st.read();
    assert.equal(s.deployments.find((d) => d.deploymentId === DEP).versionNumber, 5);
    assert.equal(s.head.Code, OLD_CODE);
  });

  test("envoi refusé par Google : erreur claire, rien publié", async () => {
    const st = newState();
    const r = await run(st, { FAKE_CLASP_FAIL: "push" });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /Envoi du code refusé/);
    assert.equal(st.read().deployments.find((d) => d.deploymentId === DEP).versionNumber, 5);
  });

  test("mauvaise configuration : refus AVANT toute modification", async () => {
    const cases = [
      [{ DEPLOYMENT_ID: "AKfycbINCONNU", EXEC_URL: `http://127.0.0.1:${port}/macros/s/AKfycbINCONNU/exec` }, /introuvable/],
      [{ DEPLOYMENT_ID: "AKfycbAUTRE" }, /ne correspond pas/],
      [{ CLASPRC_JSON: "pas du json" }, /JSON valide/],
      [{ SCRIPT_ID: "" }, /SCRIPT_ID manquante/],
      [{ SCRIPT_ID: "AUTRE" }, /déploiements/],
      [{ BUILD_ID: "x; rm -rf /" }, /BUILD_ID invalide/],
    ];
    for (const [env, re] of cases) {
      const st = newState();
      const r = await run(st, env);
      assert.notEqual(r.code, 0, JSON.stringify(env));
      assert.match(r.out, re, JSON.stringify(env));
      const s = st.read();
      assert.ok(!s.calls.some((c) => c.startsWith("push") || c.startsWith("update-deployment")), "aucune modification : " + JSON.stringify(env));
    }
  });

  test("déploiement sur HEAD (sans version) : publication refusée", async () => {
    const st = newState({ deployments: [{ deploymentId: DEP, description: "head" }] });
    const r = await run(st);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /HEAD/);
  });
});
