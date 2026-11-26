#!/usr/bin/env bash
# Install the cron jobs (current user): the watchdog every 2 minutes and a daily
# database backup at 03:30. Safe to run again; other cron entries are kept.
source "$(dirname "$0")/_common.sh"
dir="$(pwd)"
watch="*/2 * * * * $dir/scripts/watchdog.sh >> $dir/watchdog.log 2>&1"
backup="30 3 * * * $dir/scripts/backup-db.sh >> $dir/backup.log 2>&1"
current="$(crontab -l 2>/dev/null || true)"          # empty when the user has no crontab yet
{ printf '%s\n' "$current" | grep -v -e 'scripts/watchdog.sh' -e 'scripts/backup-db.sh' -e '^$' || true
  echo "$watch"; echo "$backup"; } | crontab -
echo "cron installed:"
crontab -l | grep -e watchdog.sh -e backup-db.sh
