"""Keeping progress the same on every computer.

Your Railway site is the meeting point. Each computer's local copy of Casework
can be connected to it with a sync key (made on the site, in the account menu,
under "Connect a computer"). Put two lines in that computer's .env file:

    CASEWORK_SYNC_URL=https://your-casework-site.up.railway.app
    CASEWORK_SYNC_KEY=cwsync_...

Then, on load and after every save, the local app pulls your progress from the
site, merges it with its own (the furthest state of everything wins, the same
merge used when signing in), and pushes the result back. Tutor-written quiz and
test sets travel too, so a try started on one computer can be resumed or
reviewed on the other.

The site needs nothing extra: the same code answers sync requests from any
computer that presents a valid key. Only the key's hash is stored there.
"""
from __future__ import annotations

import os
import threading

import httpx

from server import accounts

TIMEOUT = 15


def remote_url() -> str:
    return os.environ.get("CASEWORK_SYNC_URL", "").strip().rstrip("/")


def enabled() -> bool:
    """This copy syncs with a site (it's a client, not the site itself)."""
    return bool(remote_url() and os.environ.get("CASEWORK_SYNC_KEY", "").strip())


def _headers():
    return {"authorization": f"Bearer {os.environ.get('CASEWORK_SYNC_KEY', '').strip()}"}


class SyncError(Exception):
    pass


def _call(method, path, **kw):
    try:
        r = httpx.request(method, remote_url() + path, headers=_headers(), timeout=TIMEOUT, **kw)
    except httpx.HTTPError as e:
        raise SyncError(f"Couldn't reach your Casework site ({type(e).__name__}).") from e
    if r.status_code == 401:
        raise SyncError("Your Casework site didn't accept this computer's sync key. Make a new one under Connect a computer.")
    if r.status_code >= 400:
        raise SyncError(f"Your Casework site returned an error ({r.status_code}).")
    return r.json()


def pull() -> dict | None:
    return _call("GET", "/api/sync/progress").get("progress")


def push(progress: dict) -> None:
    _call("PUT", "/api/sync/progress", json={"progress": progress})


def push_generated_later(data: dict) -> None:
    """Send a tutor-written set to the site in the background, so the other computer can open it."""
    if not enabled():
        return
    def go():
        try:
            _call("PUT", "/api/sync/generated", json={"set": data})
        except SyncError:
            pass  # the other computer will fetch it later if it can
    threading.Thread(target=go, daemon=True).start()


def fetch_generated(set_id: str) -> dict | None:
    """A set this computer doesn't have: ask the site for it."""
    if not enabled():
        return None
    try:
        return _call("GET", f"/api/sync/generated/{set_id}").get("set")
    except SyncError:
        return None


def generated_for(set_id: str, user_id: int) -> dict | None:
    """A tutor-written set, from this computer or, failing that, from the site (and kept here after)."""
    data = accounts.get_generated(set_id, user_id)
    if data:
        return data
    data = fetch_generated(set_id)
    if data and data.get("id") == set_id and not accounts.generated_exists(set_id):
        accounts.save_generated(set_id, user_id, data.get("base", ""), data)
    return data
