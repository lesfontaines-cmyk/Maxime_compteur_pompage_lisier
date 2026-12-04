#!/usr/bin/env bash
# Tests de fumée sur le script Google EN LIGNE (adresse /exec appelée par l'app).
# Requêtes sans effet : faux email, faux jeton — aucun compte n'est touché,
# aucun email n'est envoyé.
#
# Usage : scripts/smoke-apps-script.sh [EXEC_URL]   (défaut : adresse d'app.js)
# EXPECT_BUILD (facultatif) : build attendu (référence de commit).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXEC_URL="${1:-${EXEC_URL:-}}"
if [ -z "$EXEC_URL" ]; then
  EXEC_URL="$(grep -oE 'https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec' "$ROOT/app.js" | head -1 || true)"
fi
[ -n "$EXEC_URL" ] || { echo "::error::Adresse /exec introuvable."; exit 1; }
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"

field() { node -e 'try{const o=JSON.parse(require("fs").readFileSync(0,"utf8"));const v=o[process.argv[1]];process.stdout.write(v===undefined?"<absent>":String(v))}catch(e){process.stdout.write("<réponse invalide>")}' "$1"; }
get()  { curl -sS -L --max-time 30 --retry 2 "$EXEC_URL" 2>/dev/null || true; }
post() { curl -sS -L --max-time 30 --retry 2 -H 'Content-Type: text/plain;charset=utf-8' --data "$1" "$EXEC_URL" 2>/dev/null || true; }

FAILED=0
check() { # check "<libellé>" "<obtenu>" "<attendu>"
  if [ "$2" = "$3" ]; then echo "✅ $1"; echo "- ✅ $1" >>"$SUMMARY"
  else echo "::error::$1 — attendu « $3 », obtenu « $2 »"; echo "- ❌ $1 (attendu « $3 », obtenu « $2 »)" >>"$SUMMARY"; FAILED=1; fi
}

R="$(get)"
check "Le script répond" "$(printf '%s' "$R" | field ok)" "true"
BUILD="$(printf '%s' "$R" | field build)"
echo "Version en ligne (build) : $BUILD"
echo "- Version en ligne (build) : \`$BUILD\`" >>"$SUMMARY"
if [ -n "${EXPECT_BUILD:-}" ]; then check "Version attendue en ligne" "$BUILD" "$EXPECT_BUILD"; fi
check "Connexion : identifiants faux refusés" "$(post '{"action":"login","email":"ci-smoke@invalid.example","password":"x"}' | field error)" "auth"
check "Lien de nouveau mot de passe : faux lien refusé" "$(post '{"action":"resetInfo","token":"ci-smoke"}' | field error)" "bad-token"
check "Mot de passe oublié : service disponible" "$(post '{"action":"forgotPassword","email":"ci-smoke@invalid.example"}' | field ok)" "true"
check "Inscription : faux lien refusé" "$(post '{"action":"signupInfo","token":"ci-smoke"}' | field ok)" "false"
# Chemins authentifiés (lecture des comptes) : un faux jeton doit être refusé
# PROPREMENT — une erreur ici veut dire que les clients connectés seraient bloqués.
S="$(post '{"action":"session","token":"ci-smoke"}')"
check "Session : faux jeton refusé" "$(printf '%s' "$S" | field ok)" "false"
check "Session : aucune erreur serveur" "$(printf '%s' "$S" | field error)" "<absent>"
check "Pompage : refusé sans session valide (rien écrit)" "$(post '{"action":"pump","token":"ci-smoke","volumeL":1}' | field error)" "unauthorized"

exit "$FAILED"
