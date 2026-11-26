#!/usr/bin/env bash
# Keeps the services up: starts any that are stopped (even after a manual
# `docker stop`), restarts any that Docker reports unhealthy. Run by cron every
# 2 minutes (scripts/enable-watchdog.sh). To stop on purpose, run
# `scripts/maintenance.sh on` first: the watchdog then leaves everything alone.
source "$(dirname "$0")/_common.sh"
log() { echo "$(date -u '+%F %T UTC') $*"; }

[ -f .maintenance ] && exit 0

for name in $($COMPOSE config --format json 2>/dev/null | python3 -c '
import json, sys
for s in json.load(sys.stdin)["services"].values():
    if s.get("container_name") and not s.get("profiles"): print(s["container_name"])' 2>/dev/null \
    || echo wialon-middleware); do
  state=$(docker inspect -f '{{.State.Status}}' "$name" 2>/dev/null || echo missing)
  health=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$name" 2>/dev/null || true)
  if [ "$state" != "running" ]; then
    log "$name is $state: starting it"
    $COMPOSE up -d >/dev/null 2>&1 || log "could not start the services"
    break
  elif [ "$health" = "unhealthy" ]; then
    log "$name is unhealthy: restarting it"
    docker restart "$name" >/dev/null || log "could not restart $name"
  fi
done
