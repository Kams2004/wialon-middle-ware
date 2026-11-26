#!/usr/bin/env bash
# Install or update the Apache site for tagdata.camtrack.net (webhook + dashboard).
# Run with sudo from the repository:  sudo ./scripts/install-apache-site.sh
# The previous config is kept; if Apache refuses the new one it is put back and nothing changes.
set -euo pipefail
cd "$(dirname "$0")/.."

[ "$(id -u)" = 0 ] || { echo "Run it with sudo: sudo $0" >&2; exit 1; }

SITE=tagdata.camtrack.net
SRC=deploy/apache/$SITE.conf
DST=/etc/apache2/sites-available/$SITE.conf
BACKUP=$DST.bak-$(date +%Y%m%d-%H%M%S)

a2enmod -q proxy proxy_http ssl headers
[ -f "$DST" ] && cp -p "$DST" "$BACKUP" && echo "Previous config saved as $BACKUP"
cp "$SRC" "$DST"
a2ensite -q "$SITE"

if apache2ctl configtest; then
  systemctl reload apache2
  echo "Apache reloaded: https://$SITE/ is the dashboard, the Jimi webhook is unchanged."
else
  echo "Apache refused the new config: restoring the previous one." >&2
  if [ -f "$BACKUP" ]; then cp -p "$BACKUP" "$DST"; else a2dissite -q "$SITE"; rm -f "$DST"; fi
  apache2ctl configtest && systemctl reload apache2
  exit 1
fi
