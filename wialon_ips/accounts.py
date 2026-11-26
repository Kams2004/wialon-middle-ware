"""Accounts API for the dashboard: sign-in, own profile, account management (admins).

The dashboard calls these with the bridge API key. For a signed-in person it also
sends X-Monitor-User / X-Monitor-Session; app.py checks those on every request and
puts the account in `users.actor`, which `need()` uses for role checks.
"""
from __future__ import annotations

import asyncio
import time
from typing import Callable

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from .users import RANK, ROLES, UserError, Users, actor

Journal = Callable[..., None]
LOCK_AFTER = 10          # failed sign-ins for one username ...
LOCK_WINDOW = 15 * 60    # ... within this many seconds lock it for that long


class Login(BaseModel):
    username: str = Field(..., max_length=64)
    password: str = Field(..., max_length=200)


class NewUser(BaseModel):
    username: str = Field(..., max_length=32)
    name: str = Field("", max_length=80)
    role: str = Field("viewer", description=" | ".join(ROLES))
    password: str = Field(..., max_length=200)


class UserChange(BaseModel):
    name: str | None = Field(None, max_length=80)
    role: str | None = None
    active: bool | None = None
    password: str | None = Field(None, max_length=200, description="Set a new password (signs the account out)")


class PasswordChange(BaseModel):
    current: str = Field(..., max_length=200)
    new: str = Field(..., max_length=200)


def need(role: str):
    """Dependency: the dashboard user must have at least `role`. Direct API-key callers
    (scripts, curl) already hold the master key and pass."""
    def check() -> None:
        who = actor.get()
        if who is not None and RANK[who["role"]] < RANK[role]:
            raise HTTPException(403, f"This needs the {role} role (you are {who['role']})")
    return Depends(check)


def build_router(get_users: Callable[[], Users | None], journal: Journal) -> APIRouter:
    router = APIRouter(prefix="/monitor/api", tags=["accounts"])

    def users() -> Users:
        u = get_users()
        if u is None:
            raise HTTPException(503, "accounts are not ready yet")
        return u

    def me() -> dict:
        who = actor.get()
        if who is None:
            raise HTTPException(400, "only for a signed-in dashboard user")
        return who

    @router.post("/auth/login")
    async def login(body: Login):
        """Check a username and password; returns the account for the session cookie."""
        if actor.get() is not None:
            raise HTTPException(400, "already signed in")
        name, now = body.username.strip().lower()[:32], time.time()
        failures = users().failed_logins
        recent = [t for t in failures.get(name, []) if now - t < LOCK_WINDOW]
        if len(recent) >= LOCK_AFTER:
            raise HTTPException(429, "Too many failed sign-ins for this account. Try again in 15 minutes.")
        user = await asyncio.to_thread(users().authenticate, body.username, body.password)
        if user is None:
            failures[name] = recent + [now]
            if len(failures) > 10_000:          # never grows without bound
                failures.clear()
            journal("access", "warning", f"Failed sign-in as {name!r}"
                    + (" (locked for 15 minutes)" if len(recent) + 1 >= LOCK_AFTER else ""), coalesce=600)
            raise HTTPException(401, "Wrong username or password, or the account is disabled.")
        failures.pop(name, None)
        journal("access", "info", f"{user['username']} signed in ({user['role']})")
        return user

    @router.get("/me")
    async def get_me():
        return me()

    @router.put("/me/password")
    async def change_password(body: PasswordChange):
        who = me()
        try:
            user = await asyncio.to_thread(users().change_own_password, who["username"], body.current, body.new)
        except UserError as e:
            raise HTTPException(422, str(e))
        journal("access", "info", "Changed own password")
        return user

    @router.get("/users", dependencies=[need("admin")])
    async def list_users():
        return {"users": users().list(), "roles": list(ROLES)}

    @router.post("/users", status_code=201, dependencies=[need("admin")])
    async def create_user(body: NewUser):
        by = (actor.get() or {}).get("username")
        try:
            # the admin knows this password: the person is asked to choose their own
            user = await asyncio.to_thread(users().create, body.username, body.name, body.role,
                                           body.password, by, True)
        except UserError as e:
            raise HTTPException(422, str(e))
        journal("access", "info", f"Created the account {user['username']} ({user['role']})")
        return user

    @router.patch("/users/{username}", dependencies=[need("admin")])
    async def update_user(username: str, body: UserChange):
        by = (actor.get() or {}).get("username")
        try:
            user, changes = await asyncio.to_thread(
                users().update, username, by, body.name, body.role, body.active, body.password)
        except LookupError:
            raise HTTPException(404, "no such account")
        except UserError as e:
            raise HTTPException(422, str(e))
        if changes:
            level = "warning" if "disabled" in changes else "info"
            journal("access", level, f"Account {username}: {', '.join(changes)}")
        return user

    @router.delete("/users/{username}", dependencies=[need("admin")])
    async def delete_user(username: str):
        by = (actor.get() or {}).get("username")
        try:
            users().delete(username, by)
        except LookupError:
            raise HTTPException(404, "no such account")
        except UserError as e:
            raise HTTPException(422, str(e))
        journal("access", "warning", f"Deleted the account {username}")
        return {"deleted": username}

    return router
