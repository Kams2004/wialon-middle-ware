#!/usr/bin/env bash
# Pull the latest code, rebuild and restart the container, then wait until it is healthy.
source "$(dirname "$0")/_common.sh"

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env from .env.example — fill in the values (nano .env) and run this again."
  exit 1
fi
grep -q '^API_KEY=..*' .env || echo "WARNING: API_KEY is empty in .env; the API is unprotected." >&2
# the dashboard needs a password and a cookie secret: create them once if missing
for var in MONITOR_PASSWORD MONITOR_SESSION_SECRET; do
  if ! grep -q "^$var=..*" .env; then
    sed -i "/^$var=/d" .env
    value=$(openssl rand -hex $([ "$var" = MONITOR_PASSWORD ] && echo 12 || echo 32))
    echo "$var=$value" >> .env
    [ "$var" = MONITOR_PASSWORD ] && echo "Created a dashboard password: MONITOR_PASSWORD=$value (in .env)"
  fi
done

git pull --ff-only
$COMPOSE up -d --build --remove-orphans
docker image prune -f >/dev/null

echo -n "Waiting for the service to become healthy"
for _ in $(seq 1 40); do
  state=$(docker inspect -f '{{.State.Health.Status}}' wialon-middleware 2>/dev/null || echo starting)
  web=$(docker inspect -f '{{.State.Health.Status}}' wialon-monitor-web 2>/dev/null || echo none)
  if [ "$state" = "healthy" ] && { [ "$web" = "healthy" ] || [ "$web" = "none" ]; }; then
    echo " ✔"; $COMPOSE ps; exit 0
  fi
  echo -n "."; sleep 3
done
echo; echo "Service is not healthy yet ($state). Recent logs:" >&2
$COMPOSE logs --tail 50 middleware monitor-web
exit 1
