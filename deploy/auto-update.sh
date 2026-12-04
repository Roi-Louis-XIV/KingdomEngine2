#!/usr/bin/env bash
# Mise à jour automatique depuis GitHub, lancée toutes les 5 minutes par le minuteur <NOM>-auto-update.
# - Ne fait rien si la branche suivie n'a pas bougé.
# - Attend que personne n'ait joué depuis 15 minutes (une partie en cours n'est jamais coupée).
# - Ne réessaie pas une version dont les tests ont échoué : il attend la suivante.
# - Se désactive avec KINGDOM_AUTO_UPDATE=0 dans /etc/<NOM>.env.
# - Une mise à jour demandée depuis le Studio (Administration › Serveur, fichier .maj-demandee) passe outre
#   l'attente des 15 minutes. L'état de chaque passage est écrit dans .maj-auto-etat (lu par le Studio).
# Journal : sudo journalctl -u kingdomengineNext-auto-update -n 50
set -euo pipefail

# La mise à jour peut réécrire ce fichier pendant qu'il s'exécute : on travaille sur une copie.
if [ -z "${KINGDOM_AUTO_COPY:-}" ]; then
  APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
  COPY="$(mktemp /tmp/kingdom-auto-update.XXXXXX.sh)"
  cp "$0" "$COPY"
  KINGDOM_AUTO_COPY="$COPY" KINGDOM_APP_DIR="$APP_DIR" exec bash "$COPY" "$@"
fi
trap 'rm -f "$KINGDOM_AUTO_COPY"' EXIT

APP_DIR="$KINGDOM_APP_DIR"
NAME="$(basename "$APP_DIR")"
DATA_DIR="/var/lib/$NAME"
ENV_FILE="/etc/$NAME.env"
SERVICE_USER="$(stat -c %U "$APP_DIR")"
QUIET_MINUTES="${KINGDOM_AUTO_UPDATE_QUIET_MINUTES:-15}"
as_service() { runuser -u "$SERVICE_USER" -- env HOME="$DATA_DIR" "$@"; }

REQUEST="$DATA_DIR/.maj-demandee"
STATE="$DATA_DIR/.maj-auto-etat"
etat() { printf '%s\n' "$*" >"$STATE" 2>/dev/null || true; chmod 644 "$STATE" 2>/dev/null || true; echo "$*"; }

setting() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"'"'"' ' || true; }
FORCED=0; [ -f "$REQUEST" ] && FORCED=1
if [ "$(setting KINGDOM_AUTO_UPDATE)" = "0" ] && [ "$FORCED" = "0" ]; then etat "Mise à jour automatique désactivée (KINGDOM_AUTO_UPDATE=0)."; exit 0; fi
q="$(setting KINGDOM_AUTO_UPDATE_QUIET_MINUTES)"; [ -n "$q" ] && QUIET_MINUTES="$q"

cd "$APP_DIR"
as_service git fetch --quiet origin || { etat "GitHub injoignable : nouvel essai dans 5 minutes."; exit 0; }
LOCAL="$(as_service git rev-parse HEAD)"
REMOTE="$(as_service git rev-parse '@{u}' 2>/dev/null)" || { rm -f "$REQUEST"; etat "La branche $(as_service git rev-parse --abbrev-ref HEAD) ne suit aucune branche de GitHub : Studio › Administration › Serveur › « Relier la branche à GitHub »."; exit 0; }
if [ "$LOCAL" = "$REMOTE" ]; then
  rm -f "$REQUEST"
  etat "À jour (${LOCAL:0:7})."
  exit 0
fi
SHORT="${REMOTE:0:7}"

if [ "$(cat "$DATA_DIR/.maj-auto-echec" 2>/dev/null)" = "$SHORT" ]; then
  rm -f "$REQUEST"
  etat "La version $SHORT a déjà échoué aux tests : en attente d'une version corrigée."
  exit 0
fi

# Partie en cours ? On repousse (le prochain passage réessaiera).
if [ "$FORCED" = "0" ] && command -v sqlite3 >/dev/null && [ -f "$DATA_DIR/kingdom.db" ] && [ "$QUIET_MINUTES" != "0" ]; then
  RECENT="$(sqlite3 -readonly "file:$DATA_DIR/kingdom.db?mode=ro" \
    "SELECT COUNT(*) FROM activity WHERE at > (strftime('%s','now') - $QUIET_MINUTES * 60) * 1000;" 2>/dev/null || echo 0)"
  if [ "${RECENT:-0}" -gt 0 ]; then
    etat "Nouvelle version $SHORT disponible, mais des joueurs ont joué il y a moins de $QUIET_MINUTES min : mise à jour reportée (le bouton « Mettre à jour maintenant » du Studio passe outre)."
    exit 0
  fi
fi

rm -f "$REQUEST"
etat "Mise à jour vers $SHORT en cours$([ "$FORCED" = "1" ] && echo ' (demandée depuis le Studio)')…"
if KINGDOM_AUTO=1 bash "$APP_DIR/deploy/update.sh"; then
  etat "Mise à jour vers $SHORT réussie."
else
  etat "Échec de la mise à jour vers $SHORT : l'ancienne version reste en ligne (journal : /tmp/$NAME-update.log)."
  exit 1
fi
