#!/usr/bin/env bash
# maintenance.sh on   stop the services and keep the watchdog from restarting them
# maintenance.sh off  start them again and re-enable the watchdog
source "$(dirname "$0")/_common.sh"
case "${1:-}" in
  on)  touch .maintenance; $COMPOSE stop; echo "Maintenance ON: services stopped, watchdog paused." ;;
  off) rm -f .maintenance; $COMPOSE up -d; echo "Maintenance OFF: services started, watchdog active." ;;
  *)   [ -f .maintenance ] && echo "Maintenance is ON" || echo "Maintenance is OFF"
       echo "usage: $0 on|off" ;;
esac
