#!/usr/bin/env bash
# Reset a dashboard account so its owner can sign in again (forgotten password, disabled account).
#   ./scripts/reset-admin.sh                 -> account "admin", password admin1234
#   ./scripts/reset-admin.sh alice 'S3cret-pass'
# The account becomes an active admin (it is created if missing), its sessions are signed out,
# and the dashboard asks for a new password at the next sign-in. The bridge keeps running.
source "$(dirname "$0")/_common.sh"

export ARG="${1:-admin} ${2:-admin1234}"
in_container <<'PY'
import os
from wialon_ips.store import Store
from wialon_ips.users import Users

name, password = os.environ["ARG"].split(" ", 1)
path = os.environ.get("BRIDGE_DB_PATH", "data/bridge.db")
users = Users(path)
if users.get(name):
    users.update(name, by=None, role="admin", active=True, password=password)
    what = "reset"
else:
    users.create(name, "Administrator", "admin", password, created_by="reset script", must_change=True)
    what = "created"
store = Store(path)
store.add_event("access", "warning", f"Account {name} {what} from the server (scripts/reset-admin.sh): "
                "new password, admin role, to change at next sign-in")
print(f"Account {name!r} {what}. Sign in with that password; the dashboard will ask you to change it.")
PY
