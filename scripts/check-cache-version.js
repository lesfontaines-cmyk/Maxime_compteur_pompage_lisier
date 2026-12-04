#!/usr/bin/env node
// Vérifie que CACHE_VERSION (service-worker.js) a été changé quand un fichier
// de l'application mis en cache a changé. Sinon, les téléphones risquent de
// garder l'ancienne version.
//
// Usage : node scripts/check-cache-version.js <commit-de-référence>
// STRICT_BASE=true (sur main) : une référence introuvable est signalée par un
// avertissement visible dans GitHub au lieu d'être ignorée en silence.
"use strict";
const { execFileSync } = require("child_process");

const SW = "service-worker.js";

/** Liste des fichiers mis en cache, lue dans le service worker. */
function appShell(swSource) {
  const m = swSource.match(/APP_SHELL\s*=\s*\[([\s\S]*?)\]/);
  if (!m) throw new Error("APP_SHELL introuvable dans " + SW);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]).filter((f) => f !== ".");
}
function cacheVersion(swSource) {
  const m = swSource.match(/CACHE_VERSION\s*=\s*"([^"]+)"/);
  if (!m) throw new Error("CACHE_VERSION introuvable dans " + SW);
  return m[1];
}
/** Renvoie la liste des fichiers en cache modifiés si la version n'a pas changé, sinon []. */
function missingBump(changedFiles, shell, oldVersion, newVersion) {
  if (oldVersion !== newVersion) return [];
  return changedFiles.filter((f) => shell.includes(f));
}

function git(...args) { return execFileSync("git", args, { encoding: "utf8" }); }

function main() {
  const baseRef = process.argv[2];
  const skip = (msg) => {
    console.log(process.env.STRICT_BASE === "true" ? `::warning::${msg} Vérifiez CACHE_VERSION à la main.` : msg);
    return 0;
  };
  if (!baseRef || /^0+$/.test(baseRef)) return skip("Pas de commit de référence : vérification CACHE_VERSION ignorée.");
  try { execFileSync("git", ["cat-file", "-e", baseRef + "^{commit}"], { stdio: "ignore" }); } catch (_) {
    return skip(`Commit de référence ${baseRef} introuvable (historique réécrit ?) : vérification CACHE_VERSION ignorée.`);
  }
  const changed = git("diff", "--name-only", baseRef, "HEAD").split("\n").filter(Boolean);
  const newSw = require("fs").readFileSync(SW, "utf8");
  let oldSw;
  try { oldSw = git("show", `${baseRef}:${SW}`); } catch (_) { oldSw = ""; }
  const oldVersion = oldSw ? cacheVersion(oldSw) : null;
  const newVersion = cacheVersion(newSw);
  const missing = missingBump(changed, appShell(newSw), oldVersion, newVersion);
  if (missing.length) {
    console.error(`::error file=${SW}::Fichiers de l'app modifiés (${missing.join(", ")}) sans changer CACHE_VERSION (« ${newVersion} »). ` +
      "Incrémentez-la pour que les téléphones prennent la nouvelle version.");
    return 1;
  }
  console.log(`CACHE_VERSION OK (${oldVersion} → ${newVersion}).`);
  return 0;
}

if (require.main === module) process.exit(main());
module.exports = { appShell, cacheVersion, missingBump };
