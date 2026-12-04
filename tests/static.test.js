// Contrôles statiques : syntaxe, cohérence HTML / JS, fichiers du cache, script Google.
"use strict";
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { appShell, cacheVersion, missingBump } = require("../scripts/check-cache-version");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const html = read("index.html");
const app = read("app.js");
const sw = read("service-worker.js");
const gas = read("google-apps-script/Code.gs");

describe("Syntaxe", () => {
  for (const f of ["app.js", "service-worker.js", "google-apps-script/Code.gs"]) {
    test(f + " se compile", () => { new vm.Script(read(f), { filename: f }); });
  }
  test("manifest.webmanifest est du JSON valide et ses icônes existent", () => {
    const m = JSON.parse(read("manifest.webmanifest"));
    for (const i of m.icons || []) assert.ok(fs.existsSync(path.join(ROOT, i.src)), "icône manquante : " + i.src);
  });
});

describe("Cohérence index.html / app.js", () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  test("aucun id en double dans index.html", () => {
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    assert.deepEqual(dup, []);
  });
  test("chaque #id utilisé par app.js existe dans index.html", () => {
    const used = new Set([...app.matchAll(/\$\("#([A-Za-z0-9_-]+)"\)/g), ...app.matchAll(/getElementById\("([A-Za-z0-9_-]+)"\)/g)].map((m) => m[1]));
    const missing = [...used].filter((id) => !ids.includes(id));
    assert.deepEqual(missing, [], "ids absents de index.html");
  });
  test("l'app appelle une adresse /exec de Google Apps Script", () => {
    assert.match(app, /ENDPOINT_URL\s*=\s*"https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec"/);
  });
  test("chaque action envoyée par l'app est traitée par le script", () => {
    const sent = new Set([...app.matchAll(/action:\s*"([a-zA-Z]+)"/g)].map((m) => m[1]));
    const routed = new Set([...gas.matchAll(/action === "([a-zA-Z]+)"/g)].map((m) => m[1]));
    assert.deepEqual([...sent].filter((a) => !routed.has(a)), []);
  });
});

describe("Service worker", () => {
  test("tous les fichiers mis en cache existent", () => {
    const missing = appShell(sw).filter((f) => !fs.existsSync(path.join(ROOT, f)));
    assert.deepEqual(missing, []);
  });
  test("contrôle « CACHE_VERSION à incrémenter »", () => {
    const shell = appShell(sw);
    assert.ok(cacheVersion(sw).startsWith("lisier-v"));
    assert.deepEqual(missingBump(["app.js", "README.md"], shell, "v1", "v1"), ["app.js"]);
    assert.deepEqual(missingBump(["app.js"], shell, "v1", "v2"), []);
    assert.deepEqual(missingBump(["README.md", "tests/x.js"], shell, "v1", "v1"), []);
  });
});

describe("Script Google", () => {
  test("chaque action routée a sa fonction", () => {
    const handlers = [...gas.matchAll(/action === "[a-zA-Z]+"\) return ([a-zA-Z_]+)\(/g)].map((m) => m[1]);
    assert.ok(handlers.length >= 8);
    for (const h of handlers) assert.match(gas, new RegExp("function " + h + "\\("), "fonction manquante : " + h);
  });
  test("BUILD présent une seule fois (remplacé par la CI à la publication)", () => {
    assert.equal((gas.match(/^var BUILD = "[^"]*";$/gm) || []).length, 1);
  });
  test("en-têtes Utilisateurs : anciens en tête, sans doublon", () => {
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(gas, ctx);
    const H = [...ctx.USERS_HEADERS];
    assert.deepEqual(H.slice(0, 12), ["Email", "Statut", "Sel", "Hash", "JetonHash", "JetonExp", "Nom", "Raison", "Adresse", "Sessions", "CreeLe", "MajLe"],
      "les 12 premières colonnes ne doivent jamais bouger (comptes existants)");
    assert.equal(new Set(H).size, H.length);
  });
});
