#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="/opt/luanti/luanti-md"
DATA_DIR="/var/lib/luanti-md"
SERVICE="luanti-dashboard.service"
RUN_USER="ansel"
BACKUP_ROOT="/var/backups/luanti-dashboard"
HEALTH_URL="http://127.0.0.1:8080/api/session"
LOCK="/run/lock/luanti-dashboard-update.lock"
OLD_COMMIT=""
BACKUP=""

exec 9>"$LOCK"
flock -n 9 || { echo "Another dashboard update is already running."; exit 1; }

log() { printf '[dashboard-updater] %s\n' "$*"; }
as_app() { runuser -u "$RUN_USER" -- "$@"; }
restart_old() {
  log "Rolling back dashboard code and data."
  systemctl stop "$SERVICE" || true
  if [[ -n "$BACKUP" && -d "$BACKUP" ]]; then
    [[ -f "$BACKUP/dashboard.sqlite" ]] && install -o "$RUN_USER" -g "$RUN_USER" -m 600 "$BACKUP/dashboard.sqlite" "$DATA_DIR/dashboard.sqlite"
    [[ -f "$BACKUP/encryption.key" ]] && install -o "$RUN_USER" -g "$RUN_USER" -m 600 "$BACKUP/encryption.key" "$DATA_DIR/encryption.key"
    rm -f "$DATA_DIR/dashboard.sqlite-wal" "$DATA_DIR/dashboard.sqlite-shm"
  fi
  if [[ -n "$OLD_COMMIT" ]]; then
    as_app git -C "$APP_DIR" reset --hard "$OLD_COMMIT" || true
    as_app npm --prefix "$APP_DIR" ci --omit=dev || true
  fi
  systemctl start "$SERVICE" || true
}
on_error() {
  local code=$?
  trap - ERR
  if [[ -n "$OLD_COMMIT" ]]; then restart_old; fi
  log "Update failed (exit $code). Previous dashboard version was restored where possible."
  exit "$code"
}
trap on_error ERR

[[ -d "$APP_DIR/.git" ]] || { log "Repository not found at $APP_DIR"; exit 1; }
[[ -d "$DATA_DIR" ]] || { log "Data directory not found at $DATA_DIR"; exit 1; }
id "$RUN_USER" >/dev/null 2>&1 || { log "Expected dashboard user '$RUN_USER' does not exist."; exit 1; }
command -v git >/dev/null
command -v npm >/dev/null
command -v curl >/dev/null

OLD_COMMIT="$(as_app git -C "$APP_DIR" rev-parse HEAD)"
log "Stopping only the dashboard service; Luanti worlds and Playit are left running."
systemctl stop "$SERVICE"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_ROOT"
chmod 700 "$BACKUP_ROOT"
BACKUP="$BACKUP_ROOT/$STAMP"
install -d -o root -g root -m 700 "$BACKUP"
[[ -f "$DATA_DIR/dashboard.sqlite" ]] && cp -a "$DATA_DIR/dashboard.sqlite" "$BACKUP/"
[[ -f "$DATA_DIR/encryption.key" ]] && cp -a "$DATA_DIR/encryption.key" "$BACKUP/"
log "Created data backup at $BACKUP"

as_app git -C "$APP_DIR" fetch --prune origin main
NEW_COMMIT="$(as_app git -C "$APP_DIR" rev-parse origin/main)"
if [[ "$NEW_COMMIT" == "$OLD_COMMIT" ]]; then
  log "Dashboard is already up to date."
  systemctl start "$SERVICE"
  trap - ERR
  exit 0
fi

log "Installing $NEW_COMMIT"
as_app git -C "$APP_DIR" reset --hard "$NEW_COMMIT"
as_app npm --prefix "$APP_DIR" ci --omit=dev
systemctl start "$SERVICE"

log "Waiting for dashboard health check."
healthy=0
for _ in $(seq 1 30); do
  if curl --fail --silent --show-error "$HEALTH_URL" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
if [[ "$healthy" != 1 ]]; then
  log "Health check failed after update."
  false
fi

trap - ERR
log "Update successful: $OLD_COMMIT -> $NEW_COMMIT"
log "Backup retained at $BACKUP"
