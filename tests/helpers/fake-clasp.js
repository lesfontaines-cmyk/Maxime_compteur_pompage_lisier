#!/usr/bin/env node
// Faux « clasp » pour tester scripts/deploy-apps-script.sh sans Google.
// L'état du projet distant (fichiers HEAD, versions, déploiements) est dans
// le fichier JSON désigné par FAKE_CLASP_STATE. FAKE_CLASP_FAIL liste les
// commandes à faire échouer (ex. "push,update-deployment").
// FAKE_CLASP_SOFTFAIL imite le vrai clasp 3.4.1, qui affiche l'erreur mais
// TERMINE AVEC LE CODE 0 (ex. refus HTTP 400 de Google) : rien sur la sortie
// standard, aucun changement. "cmd" = tous les appels, "cmd#N" = le N-ième.
"use strict";
const fs = require("fs");
const path = require("path");

const statePath = process.env.FAKE_CLASP_STATE;
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
const die = (msg) => { console.error(msg); process.exit(1); };

const [cmd, ...args] = process.argv.slice(2);
state.calls.push([cmd, ...args].join(" "));
save();

const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
if ((process.env.FAKE_CLASP_FAIL || "").split(",").includes(cmd)) die(`échec simulé de ${cmd}`);
{
  const n = state.calls.filter((c) => c.split(" ")[0] === cmd).length; // rang de cet appel
  const soft = (process.env.FAKE_CLASP_SOFTFAIL || "").split(",").filter(Boolean);
  if (soft.includes(cmd) || soft.includes(`${cmd}#${n}`)) {
    console.error(`GaxiosError: Request failed with status code 400 (échec silencieux simulé de ${cmd})`);
    process.exit(0);
  }
}

// Autorisation : fichier désigné par clasp_config_auth, JSON valide.
const auth = process.env.clasp_config_auth;
if (!auth || !fs.existsSync(auth)) die("Non connecté (clasp_config_auth)");
JSON.parse(fs.readFileSync(auth, "utf8"));
if ((fs.statSync(auth).mode & 0o077) !== 0) die("Le fichier d'autorisation est lisible par d'autres utilisateurs");

// Projet : .clasp.json dans le dossier courant.
const proj = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".clasp.json"), "utf8"));
if (proj.scriptId !== state.scriptId) die("Projet introuvable : " + proj.scriptId);

const writeFiles = (files) => {
  for (const [name, f] of Object.entries(files)) {
    const file = name === "appsscript" ? "appsscript.json" : name + ".js";
    fs.writeFileSync(path.join(process.cwd(), file), f);
  }
};
const readFiles = () => {
  const files = {};
  for (const file of fs.readdirSync(process.cwd())) {
    if (file === ".clasp.json") continue;
    const m = file.match(/^(.*)\.(js|gs|json)$/);
    if (!m) continue;
    files[m[1]] = fs.readFileSync(path.join(process.cwd(), file), "utf8");
  }
  return files;
};

switch (cmd) {
  case "list-deployments":
    console.log("Fetching deployments...");
    console.log(JSON.stringify(state.deployments, null, 2));
    break;
  case "pull": {
    const v = opt("--versionNumber");
    const files = v ? state.versions[v] : state.head;
    if (!files) die("Version inconnue " + v);
    writeFiles(files);
    console.log("Pulled " + Object.keys(files).length + " files.");
    break;
  }
  case "push": {
    const files = readFiles();
    if (!files.appsscript) die("Manifeste manquant");
    if (!args.includes("--force") && files.appsscript !== state.head.appsscript) die("Le manifeste a changé : confirmation requise");
    state.head = files;
    save();
    console.log("Pushed " + Object.keys(files).length + " files.");
    break;
  }
  case "update-deployment": {
    const id = args[0];
    const d = state.deployments.find((x) => x.deploymentId === id);
    if (!d) die("Deployment not found");
    let v = opt("--versionNumber");
    if (!v) {
      v = String(Math.max(0, ...Object.keys(state.versions).map(Number)) + 1);
      state.versions[v] = JSON.parse(JSON.stringify(state.head));
    }
    if (!state.versions[v]) die("Version inconnue " + v);
    d.versionNumber = Number(v);
    d.description = opt("--description") || "";
    save();
    if (args.includes("--json")) console.log(JSON.stringify({ deploymentId: id, versionNumber: d.versionNumber, description: d.description }, null, 2));
    else console.log(`Redeployed ${id} @${v}`);
    break;
  }
  default:
    die("Commande non simulée : " + cmd);
}
