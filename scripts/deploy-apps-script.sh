#!/usr/bin/env bash
# Publie google-apps-script/Code.gs sur le projet Apps Script et met à jour le
# déploiement EXISTANT (même adresse /exec), avec vérification en ligne et
# retour arrière automatique en cas d'échec.
#
# Variables d'environnement :
#   CLASPRC_JSON   (obligatoire) contenu du fichier ~/.clasprc.json (autorisation Google)
#   SCRIPT_ID      (obligatoire) identifiant du projet Apps Script
#   DEPLOYMENT_ID  (obligatoire) identifiant du déploiement appelé par l'app
#   BUILD_ID       (obligatoire) référence publiée (commit GitHub)
#   EXEC_URL       (facultatif)  adresse /exec ; par défaut celle d'app.js
#   CLASP          (facultatif)  commande clasp (défaut : clasp)
#   FORCE_DEPLOY   (facultatif)  "true" = publier même si le code est identique
#   DRY_RUN        (facultatif)  "true" = vérifier la configuration sans rien publier
#   MAIN_TIP       (facultatif)  dernier commit de main : si BUILD_ID n'est plus le
#                                dernier (relance d'une ancienne CI), rien n'est publié
#   VERIFY_ATTEMPTS / VERIFY_DELAY (facultatif) attente de la nouvelle version en ligne
#
# Important : clasp 3.4.1 termine parfois avec le code 0 alors que Google a
# refusé la demande (ex. HTTP 400). Son code de sortie ne suffit donc pas :
# chaque action est revérifiée en relisant l'état du projet chez Google.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CODE_SRC="$ROOT/google-apps-script/Code.gs"
CLASP="${CLASP:-clasp}"
VERIFY_ATTEMPTS="${VERIFY_ATTEMPTS:-18}"
VERIFY_DELAY="${VERIFY_DELAY:-10}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"

log()  { echo "[publication] $*"; }
fail() { echo "::error::$*" >&2; echo "❌ $*" >>"$SUMMARY"; exit 1; }

for v in CLASPRC_JSON SCRIPT_ID DEPLOYMENT_ID BUILD_ID; do
  [ -n "${!v:-}" ] || fail "Variable $v manquante."
done
[[ "$SCRIPT_ID" =~ ^[A-Za-z0-9_-]+$ ]] || fail "SCRIPT_ID invalide."
[[ "$DEPLOYMENT_ID" =~ ^[A-Za-z0-9_-]+$ ]] || fail "DEPLOYMENT_ID invalide."
[[ "$BUILD_ID" =~ ^[A-Za-z0-9._-]+$ ]] || fail "BUILD_ID invalide."
if [ -n "${MAIN_TIP:-}" ]; then
  [[ "$MAIN_TIP" =~ ^[A-Za-z0-9._-]+$ ]] || fail "MAIN_TIP invalide."
  if [ "$MAIN_TIP" != "$BUILD_ID" ]; then
    log "Commit $BUILD_ID dépassé : main est maintenant sur $MAIN_TIP. Rien publié (la CI de $MAIN_TIP s'en charge)."
    echo "::notice::Commit dépassé (main est sur $MAIN_TIP) : rien publié."
    echo "⏭️ Commit dépassé (main est maintenant sur \`$MAIN_TIP\`) : rien publié, pour ne pas remettre en ligne un ancien code." >>"$SUMMARY"
    exit 0
  fi
fi
if [ -z "${EXEC_URL:-}" ]; then
  EXEC_URL="$(grep -oE 'https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec' "$ROOT/app.js" | head -1 || true)"
fi
[ -n "$EXEC_URL" ] || fail "Adresse /exec introuvable (EXEC_URL)."
case "$EXEC_URL" in */"$DEPLOYMENT_ID"/exec) ;; *)
  [ "${ALLOW_URL_MISMATCH:-}" = "true" ] || fail "DEPLOYMENT_ID ne correspond pas à l'adresse appelée par l'app ($EXEC_URL). Vérifiez l'identifiant du déploiement." ;;
esac

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
umask 077
printf '%s' "$CLASPRC_JSON" >"$WORK/clasprc.json"
node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$WORK/clasprc.json" 2>/dev/null \
  || fail "Le secret CLASPRC_JSON n'est pas du JSON valide."
export clasp_config_auth="$WORK/clasprc.json"

# Prépare un dossier projet clasp vide.
project_dir() {
  mkdir -p "$1"
  printf '{"scriptId":"%s","rootDir":"."}\n' "$SCRIPT_ID" >"$1/.clasp.json"
}
clasp_in() { local d="$1"; shift; (cd "$d" && $CLASP "$@"); }
# Extrait le JSON (tableau ou objet) d'une sortie clasp.
json_of() { node -e '
  const s = require("fs").readFileSync(0, "utf8");
  const i = Math.min(...["[", "{"].map(c => s.indexOf(c)).filter(i => i >= 0));
  const j = Math.max(s.lastIndexOf("]"), s.lastIndexOf("}"));
  process.stdout.write(JSON.stringify(JSON.parse(s.slice(i, j + 1))));'; }
# Fichier de code « Code » récupéré (Code.js ou Code.gs).
code_file() { for f in "$1/Code.js" "$1/Code.gs"; do [ -f "$f" ] && { echo "$f"; return 0; }; done; return 1; }
# Code sans la ligne BUILD (pour comparer deux versions).
normalized() { sed -E '/^var BUILD = "[^"]*";[[:space:]]*$/d' "$1" | tr -d '\r'; }
# Version sur laquelle pointe le déploiement, relue chez Google.
# Sortie : numéro de version, ou vide si le déploiement pointe sur HEAD.
# Code 2 : déploiement introuvable ; autre code non nul : lecture impossible.
deployed_version() {
  local json
  json="$(clasp_in "$WORK/live" list-deployments --json | json_of)" || return 1
  node -e '
    const d = JSON.parse(process.argv[1]).find(x => x.deploymentId === process.argv[2]);
    if (!d) process.exit(2);
    process.stdout.write(String(d.versionNumber || ""));' "$json" "$DEPLOYMENT_ID"
}
# Vrai si le code HEAD chez Google est le fichier $1 (ligne BUILD comprise ;
# seuls les espaces en fin de ligne et les retours chariot sont ignorés).
same_text() { sed -E 's/[[:space:]]+$//' "$1"; }
head_code_is() {
  rm -rf "$WORK/check"; project_dir "$WORK/check"
  clasp_in "$WORK/check" pull >/dev/null 2>&1 || return 1
  local f; f="$(code_file "$WORK/check")" || return 1
  [ "$(same_text "$f")" = "$(same_text "$1")" ]
}

# ---------------------------------------------------------------- état actuel
log "Lecture des déploiements…"
project_dir "$WORK/live"
rc=0; PREV="$(deployed_version)" || rc=$?
[ "$rc" != 2 ] || fail "Déploiement $DEPLOYMENT_ID introuvable dans le projet $SCRIPT_ID."
[ "$rc" = 0 ] || fail "Impossible de lire les déploiements (autorisation Google ou SCRIPT_ID ?)."
[ -n "$PREV" ] || fail "Le déploiement pointe sur HEAD (pas de version fixe) : retour arrière impossible, publication refusée."
[[ "$PREV" =~ ^[0-9]+$ ]] || fail "Numéro de version publiée illisible : « $PREV »."
log "Version actuellement publiée : $PREV"

project_dir "$WORK/deployed"
clasp_in "$WORK/deployed" pull --versionNumber "$PREV" >/dev/null || fail "Impossible de récupérer la version publiée $PREV."
DEPLOYED_CODE="$(code_file "$WORK/deployed")" || fail "Fichier « Code » introuvable dans la version publiée."

if [ "${FORCE_DEPLOY:-}" != "true" ] && [ "$(normalized "$DEPLOYED_CODE")" = "$(normalized "$CODE_SRC")" ]; then
  log "Code identique à la version publiée $PREV : rien à publier."
  echo "✅ Script Google déjà à jour (version $PREV), rien publié." >>"$SUMMARY"
  exit 0
fi

if [ "${DRY_RUN:-}" = "true" ]; then
  log "Essai à blanc : configuration OK, le code diffère de la version publiée $PREV → une publication aurait lieu."
  echo "🧪 Essai à blanc : configuration Google OK, publication nécessaire (version publiée : $PREV)." >>"$SUMMARY"
  exit 0
fi

# ---------------------------------------------------------------- envoi
clasp_in "$WORK/live" pull >/dev/null || fail "Impossible de récupérer le projet Apps Script."
LIVE_CODE="$(code_file "$WORK/live")" || fail "Fichier « Code » introuvable dans le projet Apps Script."
[ -f "$WORK/live/appsscript.json" ] || fail "Manifeste appsscript.json introuvable dans le projet."
grep -q '"webapp"' "$WORK/live/appsscript.json" || log "Attention : le manifeste ne contient pas de section webapp."
sed -E "s/^var BUILD = \"[^\"]*\";/var BUILD = \"$BUILD_ID\";/" "$CODE_SRC" >"$LIVE_CODE"
grep -q "^var BUILD = \"$BUILD_ID\";" "$LIVE_CODE" || fail "Injection de BUILD impossible (ligne « var BUILD = … » absente de Code.gs)."

# Remet le déploiement sur la version $PREV (et le code de l'éditeur comme
# cette version), puis le VÉRIFIE en relisant les déploiements.
rollback() {
  echo "::warning::Retour arrière vers la version $PREV…"
  clasp_in "$WORK/deployed" push --force >/dev/null 2>&1 || true
  clasp_in "$WORK/live" update-deployment "$DEPLOYMENT_ID" --versionNumber "$PREV" --description "Retour arrière (échec de $BUILD_ID)" >/dev/null 2>&1 || true
  local now; now="$(deployed_version 2>/dev/null || true)"
  if [ "$now" = "$PREV" ]; then
    echo "↩️ Retour arrière effectué : la version $PREV est de nouveau en ligne." >>"$SUMMARY"
    if ! head_code_is "$DEPLOYED_CODE"; then
      echo "::warning::Le code de l'éditeur Apps Script n'a pas pu être remis comme la version $PREV (sans effet sur la version en ligne)."
    fi
  else
    echo "::error::RETOUR ARRIÈRE ÉCHOUÉ (le déploiement pointe sur « ${now:-illisible} ») — remettre la version $PREV à la main (Déployer → Gérer les déploiements)."
    echo "🚨 Retour arrière échoué : remettre la version $PREV à la main (Déployer → Gérer les déploiements)." >>"$SUMMARY"
  fi
}

log "Envoi du code (HEAD)…"
clasp_in "$WORK/live" push --force >/dev/null || fail "Envoi du code refusé par Google (rien n'a été publié)."
head_code_is "$LIVE_CODE" || fail "Envoi du code non confirmé par Google (code relu différent) : rien n'a été publié."

log "Publication d'une nouvelle version sur le déploiement existant…"
if ! OUT="$(clasp_in "$WORK/live" update-deployment "$DEPLOYMENT_ID" --description "GitHub ${BUILD_ID:0:12}" --json)"; then
  rollback; fail "La mise à jour du déploiement a échoué."
fi
NEW="$(printf '%s' "$OUT" | json_of 2>/dev/null | node -e '
  try { const v = JSON.parse(require("fs").readFileSync(0, "utf8")).versionNumber;
        if (Number.isInteger(v)) process.stdout.write(String(v)); } catch (e) {}' || true)"
NOW="$(deployed_version 2>/dev/null || true)"
if ! [[ "$NEW" =~ ^[0-9]+$ ]] || [ "$NOW" != "$NEW" ] || [ "$NEW" -le "$PREV" ]; then
  rollback
  fail "Google n'a pas confirmé la nouvelle version (réponse : « ${NEW:-vide} », déploiement sur « ${NOW:-illisible} »). Cause fréquente : limite de 200 versions par projet atteinte → supprimer d'anciennes versions dans l'éditeur Apps Script (Historique du projet)."
fi
log "Nouvelle version : $NEW"

# ---------------------------------------------------------------- vérification en ligne
field() { node -e 'try{const o=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(String(o[process.argv[1]]))}catch(e){process.stdout.write("<invalide>")}' "$1"; }

log "Vérification : attente de la version $BUILD_ID sur $EXEC_URL…"
LIVE_BUILD=""
for _ in $(seq 1 "$VERIFY_ATTEMPTS"); do
  LIVE_BUILD="$(curl -sS -L --max-time 30 "$EXEC_URL" 2>/dev/null | field build || true)"
  [ "$LIVE_BUILD" = "$BUILD_ID" ] && break
  sleep "$VERIFY_DELAY"
done
if [ "$LIVE_BUILD" != "$BUILD_ID" ]; then
  rollback; fail "La nouvelle version ne répond pas en ligne (build lu : « $LIVE_BUILD »)."
fi

log "Tests de fumée sur la version en ligne…"
if ! EXPECT_BUILD="$BUILD_ID" bash "$ROOT/scripts/smoke-apps-script.sh" "$EXEC_URL"; then
  rollback; fail "Les tests de fumée ont échoué sur la version en ligne."
fi

log "✅ Script Google publié : version $NEW ($BUILD_ID)."
echo "✅ Script Google publié : version $NEW (build \`$BUILD_ID\`), vérifié en ligne." >>"$SUMMARY"
