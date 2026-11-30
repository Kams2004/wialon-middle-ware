# Wialon IPS middleware

Pushes positions into Wialon over the **Wialon IPS 2.0** TCP protocol, from two sources:

1. **Jimi / TrackSolid Pro Tags**: Jimi **pushes** Tag locations to our webhook (default), or we poll their Open API.
2. **HTTP API**: your own systems `POST /positions`.

Receives positions over HTTP and pushes them to Wialon using the **Wialon IPS 2.0** TCP protocol.

```
your systems ──HTTP JSON──▶ middleware ──TCP #L# / #D# / #B#──▶ 193.193.165.165:20332 (Wialon)
                                │
                                └──Remote API (token → sid)──▶ hst-api.wialon.com   (admin only)
```

## Two separate Wialon interfaces

| | IPS protocol (data in) | Remote API (admin) |
|---|---|---|
| Transport | raw TCP, port 20332 | HTTPS `ajax.html` |
| Auth | unit IMEI + optional unit password | token → `eid` (sid) |
| Used for | pushing positions/sensors | listing units/resources, registering a unit's IMEI |

IPS **does not use the sid**. A message is attached to whichever unit has the IMEI that logged
in on the TCP connection, so every unit must be configured in Wialon with
device type **Wialon IPS** (hw id `96266`) and a unique ID equal to the IMEI you send.

## Deploy on a VPS (Docker)

```bash
# once
git clone https://github.com/Kams2004/wialon-middle-ware.git && cd wialon-middle-ware
./scripts/setup-vps.sh          # installs Docker (log out/in once if it says so)
cp .env.example .env && nano .env   # fill in credentials + API_KEY (openssl rand -hex 32)
./scripts/deploy.sh             # build, start, wait until healthy

# every update
./scripts/deploy.sh             # git pull + rebuild + restart; data volume is kept
```

| Command | Purpose |
|---|---|
| `./scripts/status.sh` | Container state, Jimi poll health, one line per Tag |
| `docker compose logs -f --tail 100` | Live logs |
| `./scripts/pushes.sh` | The last 20 pushes received from Jimi (counts, IMEIs, invalid records) |
| `./scripts/webhook-url.sh` | The URL to give Jimi |
| `./scripts/poll-now.sh` | Poll Jimi immediately (poll mode only) |
| `./scripts/backup-db.sh` | Copy the outbox database to `backups/` |
| `./scripts/maintenance.sh on` / `off` | Stop / start on purpose (pauses the watchdog) |
| `./scripts/enable-watchdog.sh` | Install the watchdog and nightly backup cron jobs |
| `docker compose restart` | Restart (data is kept in the `bridge-data` volume) |

- The service listens on `127.0.0.1:8000` of the VPS only. To call it from outside, set
  `BIND_ADDRESS=0.0.0.0` in `.env` (and keep `API_KEY` set), or put a reverse proxy with HTTPS in front.
- Every endpoint except `/health` requires the header `X-API-Key: <API_KEY>`.
- Run **one** instance per Jimi account. Two copies would compete for the Jimi token and send everything twice.
- Outgoing access needed: `eu-open.tracksolidpro.com:443`, `hst-api.wialon.com:443`, `193.193.165.165:20332`.

## Monitoring dashboard (`monitor-web/`)

A separate Next.js project, deployed as the `monitor-web` service next to the bridge
(see [monitor-web/README.md](monitor-web/README.md)). It shows a live OpenStreetMap map of every
Tag, each Tag's track, the **Tag registry** (for every Tag: what Jimi reports, whether Wialon
accepts it, whether it communicates), throughput, and the bridge's **activity journal**: every Jimi
push, Jimi API check, Wialon login and delivery, refused login, network error, allowlist and name
change, start/stop, and how long the service was down. From it you can check Wialon links, recover
missed data from Jimi, name Tags, change the allowlist and resume polling.

Open **https://tagdata.camtrack.net/** (Apache forwards everything except the webhook and
`/health` to the dashboard, see below). It listens on `127.0.0.1:3000` of the VPS, so an SSH tunnel
also works: `ssh -N -L 3000:127.0.0.1:3000 <user>@<vps>`, then http://localhost:3000.

Sign in with a username and password. The first account is `admin` / `admin1234` (or
`MONITOR_ADMIN_USER` / `MONITOR_ADMIN_PASSWORD` from `.env`), created when there are no accounts
yet; change its password under **Account**. Admins add people on the **Users** page as *viewer*
(read only), *operator* (checks, recovery, names, allowlist) or *admin* (also accounts). Sign-ins
and every change are in the activity log with the name of who did it. The bridge's `API_KEY`
stays on the server: the dashboard calls the bridge's `/monitor/api/*` itself.

**Street addresses.** Positions show a short street address ("Rue Joss, Bonanjo, Douala") on the
overview, the Tag page, the positions list, map labels and the CSV export. The bridge looks them up
with OpenStreetMap's Nominatim, within its usage policy: one request per second at most, only for
positions someone is looking at, and every answer is kept in the database (positions within ~11 m
share one address). `GEOCODER_*` in `.env` set the service, the language and an optional contact
e-mail; `GEOCODER_ENABLED=false` turns it off.

## Safety nets

- **Tag registry and Wialon link check.** Every Tag has a stored Wialon link state: *linked* (Wialon
  accepted its login), *not linked* (refused: no Wialon IPS unit with this unique ID) or *not checked*.
  It is updated by every delivery and refusal, and every `BRIDGE_LINK_CHECK_HOURS` (6) the bridge
  tests each allowed Tag's login on a separate connection without sending data. Only allowlisted
  IMEIs are ever tested. When a Tag becomes linked, its waiting points are sent at once.
- **Missed-data recovery.** Jimi never re-sends a failed push. In webhook mode with Jimi API
  credentials, every `BRIDGE_RECONCILE_MINUTES` (30) and 20 s after every start the bridge compares
  each Tag's latest point in the Jimi API with what it holds and fetches the gap from the track
  history (up to 30 days), so an outage no longer loses data.
- **Health.** `/health` returns 503 when a background task died or the sender loop is stuck.
- **Watchdog.** `./scripts/enable-watchdog.sh` installs two cron jobs: every 2 minutes
  `scripts/watchdog.sh` starts any stopped service (even after a manual `docker stop`) and restarts
  any unhealthy one (log in `watchdog.log`); every night at 03:30 a database backup (14 kept).
  To stop on purpose: `./scripts/maintenance.sh on` (and `off` to restart), otherwise the
  watchdog starts everything again within 2 minutes.

History kept: delivered points `BRIDGE_KEEP_SENT_DAYS` (30), undelivered points 30 days,
journal `BRIDGE_EVENT_DAYS` (30).

## Local development

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
cp .env.example .env
.venv/bin/uvicorn app:app --port 8000
.venv/bin/pytest -q
```

## 1. Register a unit as an IPS device (once per unit)

```bash
# attach an existing unit
curl -X POST localhost:8000/wialon/units/register -H 'content-type: application/json' \
  -d '{"unit_id": 30541109, "imei": "860000000000001"}'
# or create a new one
curl -X POST localhost:8000/wialon/units/register -H 'content-type: application/json' \
  -d '{"name": "Truck 12", "imei": "860000000000002"}'
```

You can also do this in the Wialon UI: Unit properties → Device type *Wialon IPS* → Unique ID.

## 2. Push data

```bash
curl -X POST localhost:8000/positions -H 'content-type: application/json' -d '{
  "imei": "860000000000001",
  "lat": 4.0511, "lon": 9.7679, "speed": 42, "course": 90, "altitude": 15, "sats": 9,
  "params": {"battery": 87, "temp": 21.5, "driver": "Paul"}
}'
```

Also available: `POST /positions/batch` (list), `GET /devices`, `GET /wialon/units`, `GET /wialon/resources`.

Quick test without the HTTP layer: `.venv/bin/python send_position.py <imei> [lat lon]`.

## Protocol notes (IPS 2.0)

- Login `#L#2.0;IMEI;PASSWORD;CRC\r\n` → `#AL#1` ok, `0` unknown IMEI, `01` bad password, `10` CRC error
- Data `#D#DDMMYY;HHMMSS;lat;N;lon;E;speed;course;alt;sats;hdop;in;out;adc;ibutton;params;CRC`
  → `#AD#1`. Time is UTC, coordinates are `DDMM.MMMM` / `DDDMM.MMMM`, missing values are `NA`.
- Params are `name:type:value` (1 = int, 2 = float, 3 = text) and appear as sensor parameters in Wialon.
- CRC is CRC-16/ARC over the body including the last `;`, in hex. Verified against the live server.
- Failed sends are buffered per IMEI and flushed as a `#B#` black-box packet on reconnect.
  The buffer is in memory, so it is lost on restart.

## Jimi Tag webhook (default: `JIMI_MODE=webhook`)

Jimi pushes Tag positions to us (spec: <https://tracksolidprodocs.jimicloud.com/solution/tagsolution.html>):

```
POST /api/v1/tag/data/push        Content-Type: application/json
[{"gpsNum":3,"gpsTime":1758722036000,"imei":"...","lat":22.576582,"lng":113.94306,"positionType":"BEACON"}]
→ {"code":200,"msg":"success"}
```

```
Jimi ──push──▶ Apache (https://tagdata.camtrack.net/api/v1/tag/data/push) ──▶ middleware ──▶ SQLite outbox ──▶ sender ──IPS──▶ Wialon
```

- **Jimi does not retry failed pushes**, so the receiver only validates and stores (milliseconds) and answers 200.
  Delivery to Wialon happens afterwards from the outbox, with all the retry rules below.
- Records are validated: the IMEI must be digits, there must be a real fix (not `0,0`), and the time must be within the last
  30 days and no more than 1 day ahead. Invalid records are skipped and logged (`./scripts/pushes.sh`), and the rest of the push is kept.
- Duplicates (same IMEI and `gpsTime`) are ignored.
- `gpsTime` is Unix milliseconds (UTC). `positionType` becomes param `pos_type`, and `gpsNum` (accuracy for Tags) becomes param `confidence`.
- The bridge's admin API is **not** exposed publicly: only the webhook path and `/health` reach it; the rest of the
  domain is the dashboard, which needs a sign-in and forwards only a fixed list of calls.
- Jimi's spec defines no authentication. HTTPS protects the data in transit but does not identify the sender.
  `WEBHOOK_TOKEN` (empty by default) can add a secret to the URL if ever needed.

**Public entry point (Apache on the VPS):** the host's Apache serves `https://tagdata.camtrack.net` on 443 with its
own virtual host ([deploy/apache/tagdata.camtrack.net.conf](deploy/apache/tagdata.camtrack.net.conf)). It forwards
`/api/v1/tag/data/push` and `/health` to the bridge (`127.0.0.1:8000`) and everything else to the dashboard
(`127.0.0.1:3000`). No ports change, and other sites are untouched.

```bash
sudo certbot certonly --apache -d tagdata.camtrack.net          # once: certificate
sudo ./scripts/install-apache-site.sh                           # install or update the site (rolls back on error)
# reload Apache after each certificate renewal
sudo cp deploy/apache/certbot-reload-apache.sh /etc/letsencrypt/renewal-hooks/deploy/reload-apache.sh
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-apache.sh
```

Push URL: **`https://tagdata.camtrack.net/api/v1/tag/data/push`**

*Alternative without Apache:* `COMPOSE_PROFILES=proxy` starts a Caddy container on its own `PROXY_PORT`
(`CADDY_CONFIG=https` reuses a certbot certificate; `./scripts/enable-cert-reload.sh` reloads it weekly).

**What to send to Jimi (Delivery Engineer):** the URL from `./scripts/webhook-url.sh`, and **every Jimi account**
the Tags belong to (sub-account data is not pushed to the parent account).

## IMEI allowlist (only our Tags reach Wialon)

Wialon IPS logs a device in by its unique ID across the **whole Wialon hosting**, not per account, so an IMEI
that is not ours (a test IMEI, Jimi's "Verify" sample) can land in **another customer's unit**. The sender
therefore only delivers IMEIs on the allowlist:

- Every Tag seen in the Jimi account through polling is added automatically (`source: jimi`).
- `ALLOWED_IMEIS=` in `.env` (comma separated) adds more at startup (`source: config`).
- `./scripts/allow-imei.sh` lists them, `./scripts/allow-imei.sh <IMEI>` adds one (its kept positions are then
  sent), and `./scripts/allow-imei.sh --remove <IMEI>` removes one.
- Pushes for other IMEIs are still answered `success` and kept (status `not_allowed`), but never sent.
  They expire after 30 days.

## Hybrid mode (`JIMI_MODE=hybrid`): polling until the webhook goes live

Polls the Jimi API exactly like poll mode while the webhook waits on standby. The **first push that contains
one of our Tags** (an IMEI already known from polling) switches polling off automatically and permanently
(stored in the database, so it survives restarts). Test pushes with unknown IMEIs do not trigger it.
Both sources feed the same outbox, and points already received are ignored, so nothing is sent twice.

- `./scripts/status.sh` shows `polling Jimi API: ON/off` and `webhook live since`.
- To resume polling (e.g. if Jimi stops pushing): `curl -X POST -H "X-API-Key: $API_KEY" localhost:8000/bridge/polling/resume`.

## Jimi → Wialon bridge (poll mode, `JIMI_MODE=poll`)

```
            every BRIDGE_POLL_INTERVAL (180 s)
Jimi  ──jimi.user.device.location.list──▶  poller ──▶ SQLite outbox (data/bridge.db) ──▶ sender ──IPS──▶ Wialon
      ◀─jimi.device.track.list (only for Tags with new data, since last sync − 2 h)
```

**Wialon setup:** one unit per Tag, device type **Wialon IPS**, **Unique ID = the Tag's Jimi IMEI**.
A Tag without a unit is not lost: its positions wait in the outbox. The bridge retries every
10 minutes and sends the whole backlog once the unit exists.

**Robustness**

| Situation | What happens |
|---|---|
| Middleware restarts | Outbox, per-Tag sync cursor and Jimi token are in SQLite. Nothing is lost or resent twice, and no new token request is made. |
| Jimi token near expiry / rejected | Refreshed with the refresh token, and a new token is requested only if that fails. |
| Jimi rate limit (1006) / network error | Retried with backoff. A failed poll is retried sooner than the normal interval. |
| Jimi re-uploads older points late | Every sync re-reads 2 h before the cursor, and duplicates are ignored (unique IMEI + time). |
| Middleware was down for a while | The next poll fetches the gap from track history, up to 7-day windows at a time. |
| Tag has no unit in Wialon | Data is kept and the unit is retried every 10 min, without blocking other Tags. |
| Wialon unreachable | Data is kept, with a backoff of 5 s up to 5 min per Tag. |
| Wialon closed an idle connection | Reconnects and resends transparently. |
| Wialon refuses one message | Only that message is marked `rejected`, and the rest continue. |
| Housekeeping | Sent messages are deleted after 7 days. Pending messages older than 30 days are marked `expired`. |

**Data mapping** (Jimi → IPS). Times are UTC on both sides. This was verified against Jimi's Unix timestamps.

| Jimi | Wialon |
|---|---|
| `lat`, `lng` | position (a `0,0` fix is skipped) |
| `gpsTime` | message time |
| `gpsSpeed` / `speed`, `direction` | speed / course (`NA` for Tags, which report `-1`) |
| `posType` | param `pos_type` (GPS/LBS/WIFI/BEACON) |
| `confidence` | param `confidence` (1–3) |
| `gpsMode` | param `gps_mode` (0 real-time, 1 re-uploaded) |
| `batteryPowerVal` | param `battery` (latest point only) |
| `accStatus`, `status` | params `acc`, `online` (latest point only) |

**Monitoring**

- `GET /health`: returns 503 if Jimi polling keeps failing (for uptime checks).
- `GET /bridge/status`: per Tag, its Wialon unit state (`ok` / `not_in_wialon` / `network_error`), last GPS time and message counts.
- `GET /bridge/errors/{imei}`: the latest errors for one Tag.
- `POST /bridge/poll`: poll Jimi now.

**Without Docker:** a systemd unit is in [deploy/wialon-bridge.service](deploy/wialon-bridge.service). Always run a single worker.
