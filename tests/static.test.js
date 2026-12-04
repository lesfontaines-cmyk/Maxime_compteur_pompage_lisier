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

describe("Chaîne de publication (sécurité)", () => {
  const workflows = fs.readdirSync(path.join(ROOT, ".github/workflows")).map((f) => ".github/workflows/" + f);

  test("actions GitHub verrouillées par empreinte (pas par étiquette modifiable)", () => {
    for (const f of workflows) {
      for (const m of read(f).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
        assert.match(m[1], /@[0-9a-f]{40}$/, `${f} : ${m[1]}`);
      }
    }
  });

  test("aucune expression ${{ }} dans les commandes shell (injection) : passer par env", () => {
    for (const f of workflows) {
      const lines = read(f).split("\n");
      let runIndent = -1;
      lines.forEach((line, i) => {
        const indent = line.search(/\S/);
        if (runIndent >= 0 && line.trim() && indent <= runIndent) runIndent = -1;
        const m = line.match(/^(\s*)(?:-\s*)?run:\s*(.*)$/);
        if (m) {
          if (/^[|>]/.test(m[2])) runIndent = m[1].length;
          else assert.ok(!m[2].includes("${{"), `${f}:${i + 1}`);
          return;
        }
        if (runIndent >= 0) assert.ok(!line.includes("${{"), `${f}:${i + 1} : ${line.trim()}`);
      });
    }
  });

  test("droits minimaux : contents: read par défaut", () => {
    for (const f of workflows) assert.match(read(f), /^permissions:\n\s+contents: read\s*$/m, f);
  });

  test("clasp et toutes ses dépendances figés avec empreinte d'intégrité", () => {
    const pkg = JSON.parse(read("tools/clasp/package.json"));
    assert.match(pkg.dependencies["@google/clasp"], /^\d+\.\d+\.\d+$/, "version exacte");
    const lock = JSON.parse(read("tools/clasp/package-lock.json"));
    const pkgs = Object.entries(lock.packages).filter(([k]) => k);
    assert.ok(pkgs.length > 50);
    for (const [name, p] of pkgs) {
      assert.match(p.integrity || "", /^sha512-/, name);
      assert.match(p.resolved || "", /^https:\/\/registry\.npmjs\.org\//, name);
    }
    assert.equal(lock.packages["node_modules/@google/clasp"].version, pkg.dependencies["@google/clasp"]);
  });

  test("autorisation clasp limitée à 4 droits (scripts et déploiements, pas Drive/Gmail)", () => {
    const scopes = JSON.parse(read("tools/clasp/connexion/appsscript.json")).oauthScopes;
    assert.deepEqual([...scopes].sort(), [
      "https://www.googleapis.com/auth/script.deployments",
      "https://www.googleapis.com/auth/script.projects",
      "https://www.googleapis.com/auth/script.webapp.deploy",
      "https://www.googleapis.com/auth/userinfo.email",
    ]);
    assert.match(JSON.parse(read("tools/clasp/package.json")).scripts.connexion, /--use-project-scopes/);
  });

  test("la CI publie avec le clasp figé, jamais une version téléchargée à la volée", () => {
    const ci = read(".github/workflows/ci.yml");
    assert.match(ci, /npm ci --ignore-scripts[^\n]*--prefix tools\/clasp/);
    assert.match(ci, /CLASP="\$GITHUB_WORKSPACE\/tools\/clasp\/node_modules\/\.bin\/clasp"/);
    assert.doesNotMatch(ci, /npm install --global|npx @google\/clasp/);
    assert.match(ci, /MAIN_TIP/, "garde contre la republication d'un ancien commit");
  });
});
