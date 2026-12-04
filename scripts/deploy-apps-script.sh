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
#   VERIFY_ATTEMPTS / VERIFY_DELAY (facultatif) attente de la nouvelle version en ligne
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

# ---------------------------------------------------------------- état actuel
log "Lecture des déploiements…"
project_dir "$WORK/live"
DEPLOYMENTS="$(clasp_in "$WORK/live" list-deployments --json | json_of)" || fail "Impossible de lire les déploiements (autorisation Google ou SCRIPT_ID ?)."
PREV="$(node -e '
  const d = JSON.parse(process.argv[1]).find(x => x.deploymentId === process.argv[2]);
  if (!d) process.exit(2);
  process.stdout.write(String(d.versionNumber || ""));' "$DEPLOYMENTS" "$DEPLOYMENT_ID")" \
  || fail "Déploiement $DEPLOYMENT_ID introuvable dans le projet $SCRIPT_ID."
[ -n "$PREV" ] || fail "Le déploiement pointe sur HEAD (pas de version fixe) : retour arrière impossible, publication refusée."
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

rollback() {
  echo "::warning::Retour arrière vers la version $PREV…"
  local ok=1
  clasp_in "$WORK/deployed" push --force >/dev/null || ok=0
  clasp_in "$WORK/live" update-deployment "$DEPLOYMENT_ID" --versionNumber "$PREV" --description "Retour arrière (échec de $BUILD_ID)" >/dev/null || ok=0
  if [ "$ok" = 1 ]; then
    echo "↩️ Retour arrière effectué : la version $PREV est de nouveau en ligne." >>"$SUMMARY"
  else
    echo "::error::RETOUR ARRIÈRE ÉCHOUÉ — remettre la version $PREV à la main (Gérer les déploiements)."
    echo "🚨 Retour arrière échoué : remettre la version $PREV à la main." >>"$SUMMARY"
  fi
}

log "Envoi du code (HEAD)…"
clasp_in "$WORK/live" push --force >/dev/null || fail "Envoi du code refusé par Google (rien n'a été publié)."

log "Publication d'une nouvelle version sur le déploiement existant…"
if ! OUT="$(clasp_in "$WORK/live" update-deployment "$DEPLOYMENT_ID" --description "GitHub ${BUILD_ID:0:12}" --json)"; then
  rollback; fail "La mise à jour du déploiement a échoué."
fi
NEW="$(printf '%s' "$OUT" | json_of | node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(0,"utf8")).versionNumber||""))')"
log "Nouvelle version : ${NEW:-?}"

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
