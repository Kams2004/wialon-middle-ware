# Tag Bridge monitor

Dashboard for the Jimi → Wialon Tag bridge (the Python service in the parent folder).
Next.js 16 (App Router), React 19, Leaflet + OpenStreetMap.

- **Overview**: health, key figures, live map of every Tag, recent activity, throughput, service controls.
- **Tags**: the registry: for every Tag what Jimi reports, whether Wialon accepts it (*linked* /
  *not in Wialon* / *not checked*) and whether it communicates; check Wialon links on demand.
- **Tag page**: track on the map (6 h – 30 days), Wialon and Jimi details, what to fix, name,
  allowlist, its own activity.
- **Activity**: the bridge's full journal with filters and search.

## How it talks to the bridge

The browser only talks to this app. Its server-side route `/api/bridge/*` forwards a fixed list of
bridge endpoints and adds the bridge's `API_KEY`, which never reaches the browser.

## Accounts

People sign in with a username and password. Accounts are stored by the bridge (salted PBKDF2
hashes in its SQLite database) and managed on the **Users** page by admins:

| Role | May |
|---|---|
| Viewer | see everything |
| Operator | also check Wialon links, recover missed data, rename Tags, change the allowlist |
| Admin | also add, disable, delete accounts, change roles and reset passwords |

The session is an HMAC-signed, httpOnly cookie valid 7 days that names the account and its
session version. Every bridge call carries them and the bridge checks them, along with the role:
resetting a password or disabling an account ends its sessions at once. Sign-ins, failed
sign-ins and account changes are in the Activity log, and every change made from the dashboard
names who made it.

The first admin is created when the bridge starts with no accounts: `MONITOR_ADMIN_USER`
(`admin`) with `MONITOR_ADMIN_PASSWORD`, or `admin1234` if that is empty; the dashboard then asks
to change it.

| Variable | Meaning |
|---|---|
| `BRIDGE_URL` | Bridge base URL (`http://middleware:8000` in Docker Compose) |
| `BRIDGE_API_KEY` | The bridge's `API_KEY` |
| `MONITOR_SESSION_SECRET` | Random secret signing the session cookie (`openssl rand -hex 32`) |

## Run

In production it runs as the `monitor-web` service of the parent `docker-compose.yml`, bound to
`127.0.0.1:3000` on the VPS. Open it through an SSH tunnel:

```bash
ssh -N -L 3000:127.0.0.1:3000 <user>@<vps>     # then http://localhost:3000
```

Development:

```bash
cp .env.example .env.local      # point BRIDGE_URL at a running bridge
npm install
npm run dev                     # http://localhost:3000
npm run typecheck && npm run build
```
