"""Casework server.

Serves the static site, the dataset, the public case file and the AI tutor API.
Run locally with:

    pip install -r server/requirements.txt
    uvicorn server.main:app --reload

then open http://localhost:8000 (landing page) or http://localhost:8000/app/ (workspace).
"""
from pathlib import Path

import html
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
import os

from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from server import tutor  # loads .env first
from server import accounts
from server import dispute
from server import variants
from server import sync

ROOT = Path(__file__).resolve().parent.parent

app = FastAPI(title="Casework", docs_url=None, redoc_url=None)
app.add_middleware(GZipMiddleware, minimum_size=1024)


def login_required() -> bool:
    """Beta mode: the workspace and its data need a signed-in account.
    Set CASEWORK_REQUIRE_LOGIN=0 to open the site to everyone (for example, for hiring managers)."""
    return os.environ.get("CASEWORK_REQUIRE_LOGIN", "1").strip().lower() not in ("0", "false", "no", "off")


WORKSPACE_PAGES = {"/app", "/app/", "/app/index.html"}
PRIVATE_DATA = ("/cases.json", "/pe_cases.json", "/quizzes.json", "/drills.json", "/progress.json", "/data/")


@app.middleware("http")
async def sign_in_gate(request, call_next):
    path = request.url.path
    if login_required() and (path in WORKSPACE_PAGES or path.startswith(PRIVATE_DATA)):
        if not accounts.user_for_token(request.cookies.get(accounts.COOKIE)):
            if path in WORKSPACE_PAGES:
                # The browser keeps the #case-01 part of the address across this redirect.
                return RedirectResponse("/signin/", status_code=303)
            return JSONResponse({"error": "Sign in to use Casework."}, status_code=401)
    return await call_next(request)


@app.middleware("http")
async def check_for_updates(request, call_next):
    """Browsers may keep files, but must ask whether they changed before using them.
    Without this they guess, and can show an old version for hours after a deploy."""
    resp = await call_next(request)
    resp.headers.setdefault("cache-control", "no-cache")
    return resp


@app.get("/signin")
@app.get("/signin/")
def signin_page(request: Request):
    if accounts.user_for_token(request.cookies.get(accounts.COOKIE)):
        return RedirectResponse("/app/", status_code=303)
    return FileResponse(ROOT / "site" / "signin.html", media_type="text/html", headers={"cache-control": "no-store"})


def level_locks() -> bool:
    """Level tests open the next level. Set CASEWORK_LEVEL_LOCKS=0 to keep every level open
    (the tests stay as optional checkpoints), for example for a public demo."""
    return os.environ.get("CASEWORK_LEVEL_LOCKS", "1").strip().lower() not in ("0", "false", "no", "off")


@app.get("/api/config")
def config():
    return {"loginRequired": login_required(), "levelLocks": level_locks(), "tutor": bool(tutor.os.environ.get("ANTHROPIC_API_KEY")),
            "sync": sync.enabled()}


@app.get("/api/health")
def health():
    return {"ok": True}


def visitor(request: Request) -> str:
    # Railway sits behind a proxy; the first forwarded address is the visitor.
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() or (request.client.host if request.client else "unknown")


# ---------------------------------------------------------------- accounts
def current_user(request: Request):
    return accounts.user_for_token(request.cookies.get(accounts.COOKIE))


def same_site(request: Request) -> bool:
    """State-changing requests must come from this site (blocks cross-site form posts)."""
    origin = request.headers.get("origin") or request.headers.get("referer")
    if not origin:
        return True  # non-browser clients such as curl
    host = request.headers.get("x-forwarded-host") or request.headers.get("host", "")
    return urlsplit(origin).netloc == host


def refuse(message, status):
    return JSONResponse({"error": message}, status_code=status)


def with_session(resp: JSONResponse, token: str, request: Request) -> JSONResponse:
    secure = request.headers.get("x-forwarded-proto", request.url.scheme) == "https"
    resp.set_cookie(accounts.COOKIE, token, max_age=accounts.SESSION_DAYS * 86400, httponly=True,
                    secure=secure, samesite="lax", path="/")
    return resp


@app.get("/api/me")
def me(request: Request):
    user = current_user(request)
    if not user:
        return {"user": None}
    return {"user": user, "progress": accounts.get_progress(user["id"])}


@app.post("/api/signup")
def signup(payload: dict, request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    try:
        user, token = accounts.signup(payload.get("email"), payload.get("password"), payload.get("name"),
                                      payload.get("invite"), visitor(request))
    except accounts.AccountError as e:
        return refuse(str(e), e.status)
    return with_session(JSONResponse({"user": user, "progress": None}), token, request)


@app.post("/api/login")
def login(payload: dict, request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    try:
        user, token = accounts.login(payload.get("email"), payload.get("password"), visitor(request))
    except accounts.AccountError as e:
        return refuse(str(e), e.status)
    return with_session(JSONResponse({"user": user, "progress": accounts.get_progress(user["id"])}), token, request)


@app.post("/api/logout")
def logout(request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    accounts.logout(request.cookies.get(accounts.COOKIE))
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(accounts.COOKIE, path="/")
    return resp


@app.put("/api/progress")
def put_progress(payload: dict, request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user:
        return refuse("Sign in to save progress.", 401)
    try:
        accounts.save_progress(user["id"], payload.get("progress"))
    except accounts.AccountError as e:
        return refuse(str(e), e.status)
    return {"ok": True}


@app.post("/api/progress-beacon")
def beacon_progress(payload: dict, request: Request):
    # Same as PUT /api/progress, for the last save when a tab closes (browsers send it as POST).
    return put_progress(payload, request)


@app.post("/api/feedback")
def feedback(payload: dict, request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user:
        return refuse("Sign in to send feedback.", 401)
    try:
        accounts.add_feedback(user["id"], payload.get("place"), payload.get("text"))
    except accounts.AccountError as e:
        return refuse(str(e), e.status)
    return {"ok": True}


@app.post("/api/checkin")
def checkin(payload: dict, request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user:
        return refuse("Sign in to send feedback.", 401)
    try:
        accounts.add_checkin(user["id"], payload.get("case_id"), payload.get("difficulty"), payload.get("unclear"),
                             payload.get("note"), payload.get("hints"), payload.get("runs"))
    except accounts.AccountError as e:
        return refuse(str(e), e.status)
    return {"ok": True}


# ---------------------------------------------------------------- tutor
def take_reply(user, who):
    """Count one tutor reply. Admins (CASEWORK_ADMIN_EMAILS) have no daily limit; their use is still counted."""
    if user and user.get("admin"):
        return accounts.usage_take(who, None, None)
    return tutor.LIMITS.take(who)


def replies_left(user, who):
    return None if user and user.get("admin") else tutor.LIMITS.remaining(who)


@app.get("/api/tutor")
def tutor_status(request: Request):
    user = current_user(request)
    who = f"user:{user['id']}" if user else visitor(request)
    return {"remaining": replies_left(user, who), "sample": not tutor.os.environ.get("ANTHROPIC_API_KEY"),
            "signedIn": bool(user)}


@app.post("/api/variants")
def variants_set(payload: dict, request: Request):
    """New questions like these: the tutor writes a set on a quiz's ideas; every answer is checked by running it."""
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user:
        return refuse("Sign in to get new questions from the tutor.", 401)
    who = f"user:{user['id']}"
    if not tutor.os.environ.get("ANTHROPIC_API_KEY"):
        return refuse("New question sets need the tutor, which isn't connected to Claude on this server.", 503)
    blocked = take_reply(user, who)
    if blocked:
        return JSONResponse({"error": "The tutor has used up today's replies. They reset at midnight UTC."}, status_code=429)
    try:
        data = variants.generate(payload.get("quiz_id"))
    except tutor.TutorError as e:
        tutor.LIMITS.refund(who)
        return JSONResponse({"error": str(e)}, status_code=e.status)
    accounts.save_generated(data["id"], user["id"], data["base"], data)
    sync.push_generated_later(data)
    return {"set": data, "remaining": replies_left(user, who)}


@app.post("/api/test-version")
def test_version(payload: dict, request: Request):
    """A new version of a level test, written by the tutor and checked by running each answer.
    Without the tutor (no key, no sign-in, or a failure) the test simply uses its built-in questions."""
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user or not tutor.os.environ.get("ANTHROPIC_API_KEY"):
        return {"set": None}
    who = f"user:{user['id']}"
    if take_reply(user, who):
        return {"set": None, "note": "The tutor has used up today's replies, so this try uses the built-in questions."}
    try:
        data = variants.test_version(payload.get("test_id"), payload.get("qids") or [])
    except tutor.TutorError as e:
        tutor.LIMITS.refund(who)
        return JSONResponse({"error": str(e)}, status_code=e.status)
    if not data["new"]:
        tutor.LIMITS.refund(who)
        return {"set": None, "note": "The tutor couldn't write new questions that passed the checks, so this try uses the built-in questions."}
    accounts.save_generated(data["id"], user["id"], data["base"], data)
    sync.push_generated_later(data)
    return {"set": data}


@app.get("/api/generated/{set_id}")
def generated_set(set_id: str, request: Request):
    """A tutor-written set, for reviewing or resuming it. Only its owner can read it."""
    user = current_user(request)
    data = sync.generated_for(set_id, user["id"]) if user else None
    if not data:
        return refuse("Not found.", 404)
    return {"set": data}


# ---------------------------------------------------------------- sync between computers (see server/sync.py)
def sync_user(request: Request):
    auth = request.headers.get("authorization", "")
    return accounts.user_for_sync_key(auth[7:].strip()) if auth.lower().startswith("bearer ") else None


@app.post("/api/sync/key")
def sync_key(payload: dict, request: Request):
    """Connect a computer: a sync key for its .env file, shown once."""
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user:
        return refuse("Sign in first.", 401)
    return {"key": accounts.create_sync_key(user["id"], payload.get("label")),
            "url": site_url(request)}


def site_url(request: Request) -> str:
    """This site's public address (Railway sits behind a proxy that speaks https)."""
    scheme = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    host = request.headers.get("x-forwarded-host") or request.headers.get("host", "")
    return f"{scheme}://{host}"


@app.get("/api/sync/progress")
def sync_get_progress(request: Request):
    user = sync_user(request)
    if not user:
        return refuse("Not a valid sync key.", 401)
    return {"progress": accounts.get_progress(user["id"])}


@app.put("/api/sync/progress")
def sync_put_progress(payload: dict, request: Request):
    user = sync_user(request)
    if not user:
        return refuse("Not a valid sync key.", 401)
    try:
        accounts.save_progress(user["id"], payload.get("progress"))
    except accounts.AccountError as e:
        return refuse(str(e), e.status)
    return {"ok": True}


@app.put("/api/sync/generated")
def sync_put_generated(payload: dict, request: Request):
    user = sync_user(request)
    data = payload.get("set")
    if not user:
        return refuse("Not a valid sync key.", 401)
    if not isinstance(data, dict) or not str(data.get("id", "")).startswith("gen-") or len(str(data)) > 200_000:
        return refuse("Not a quiz set.", 400)
    if not accounts.generated_exists(data["id"]):
        accounts.save_generated(data["id"], user["id"], str(data.get("base", ""))[:40], data)
    return {"ok": True}


@app.get("/api/sync/generated/{set_id}")
def sync_get_generated(set_id: str, request: Request):
    user = sync_user(request)
    data = accounts.get_generated(set_id, user["id"]) if user else None
    if not data:
        return refuse("Not found.", 404)
    return {"set": data}


# The local app's side: it asks this server, which talks to your site with the key from .env.
@app.get("/api/sync/pull")
def sync_pull(request: Request):
    if not current_user(request) or not sync.enabled():
        return refuse("Sync isn't set up on this computer.", 400)
    try:
        return {"progress": sync.pull()}
    except sync.SyncError as e:
        return refuse(str(e), 502)


@app.put("/api/sync/push")
def sync_push(payload: dict, request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    if not current_user(request) or not sync.enabled():
        return refuse("Sync isn't set up on this computer.", 400)
    try:
        sync.push(payload.get("progress") or {})
    except sync.SyncError as e:
        return refuse(str(e), 502)
    return {"ok": True}


@app.post("/api/dispute")
def dispute_reply(payload: dict, request: Request):
    """Push back on a quiz or test answer. Counts as a tutor reply; never changes a score."""
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user:
        return refuse("Sign in to talk it through with the tutor.", 401)
    who = f"user:{user['id']}"
    try:
        req = dispute.validate(payload, user["id"])
    except tutor.TutorError as e:
        return JSONResponse({"error": str(e)}, status_code=e.status)
    blocked = take_reply(user, who)
    if blocked:
        return JSONResponse({"error": "The tutor has used up today's replies. They reset at midnight UTC.", "remaining": 0}, status_code=429)
    try:
        text, flagged, off_topic = dispute.reply(req)
    except tutor.TutorError as e:
        tutor.LIMITS.refund(who)
        return JSONResponse({"error": str(e), "remaining": replies_left(user, who)}, status_code=e.status)
    if off_topic:
        tutor.LIMITS.off_topic(who)
    if flagged:
        try:
            accounts.add_feedback(user["id"], f"Flagged question: {req['quiz']['title']}, {req['q']['title']}", dispute.flag_text(req, text))
        except accounts.AccountError:
            pass  # the hourly feedback limit; the reply still goes through
    return {"reply": text, "flagged": flagged, "remaining": replies_left(user, who)}


@app.post("/api/tutor")
def tutor_reply(payload: dict, request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user:
        return refuse("Sign in to use hints and the tutor. During the beta they're for invited testers.", 401)
    who = f"user:{user['id']}"
    try:
        req = tutor.validate(payload)
    except tutor.TutorError as e:
        return JSONResponse({"error": str(e)}, status_code=e.status)
    blocked = take_reply(user, who)
    if blocked == "visitor":
        return JSONResponse({"error": f"You've used today's {tutor.HINTS_PER_VISITOR_PER_DAY} tutor replies. "
                                      "They reset at midnight UTC.", "remaining": 0}, status_code=429)
    if blocked == "server":
        return JSONResponse({"error": "The tutor has reached its daily limit for everyone. Try again tomorrow.",
                             "remaining": 0}, status_code=429)
    try:
        reply, sample, off_topic, visual = tutor.answer(req)
    except tutor.TutorError as e:
        tutor.LIMITS.refund(who)  # a failed reply doesn't count against the visitor
        return JSONResponse({"error": str(e), "remaining": replies_left(user, who)}, status_code=e.status)
    if off_topic:
        tutor.LIMITS.off_topic(who)
    out = {"reply": reply, "sample": sample, "level": req["level"], "remaining": replies_left(user, who)}
    if visual:
        out["visual"] = visual
    return out


@app.get("/cases.json")
def cases_json():
    # Only the public case file is served. cases/solutions.json stays on the server.
    return FileResponse(ROOT / "cases" / "cases.json", media_type="application/json")


@app.get("/pe_cases.json")
def pe_cases_json():
    """The Private Equity cases, the app's second subject."""
    return FileResponse(ROOT / "cases" / "pe_cases.json", media_type="application/json")


@app.get("/quizzes.json")
def quizzes_json():
    return FileResponse(ROOT / "cases" / "quizzes.json", media_type="application/json")


@app.get("/drills.json")
def drills_json():
    return FileResponse(ROOT / "cases" / "drills.json", media_type="application/json")


@app.get("/progress.json")
def progress_json():
    """Skills, plain words for each mistake, and the game's queries, for the Your progress page."""
    return FileResponse(ROOT / "cases" / "progress.json", media_type="application/json")


# ---------------------------------------------------------------- admin
ADMIN_STYLE = """body{font:15px/1.5 system-ui,-apple-system,sans-serif;color:#2F1D18;background:#FBF4EF;margin:0;padding:28px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 10px}p.sub{color:#77584C;margin:0}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #e8dcd6;border-radius:10px;overflow:hidden}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid #efe5e0;vertical-align:top;font-size:14px}
th{background:#FDF9F6;color:#77584C;font-weight:600}td.t{white-space:pre-wrap;max-width:560px}
form{display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:#fff;border:1px solid #e8dcd6;border-radius:10px;padding:12px}
input{font:inherit;padding:7px 9px;border:1px solid #d9c2ba;border-radius:7px}button{font:inherit;font-weight:600;background:#7A1F31;color:#fff;border:0;border-radius:7px;padding:8px 12px;cursor:pointer}
#msg{color:#336B48;font-weight:600}a{color:#7A1F31}"""


@app.get("/admin", response_class=HTMLResponse)
def admin(request: Request):
    user = current_user(request)
    if not user or not user["admin"]:
        return HTMLResponse("<p style='font-family:system-ui;padding:28px'>This page is only for the site owner. "
                            "<a href='/app/'>Back to the workspace</a></p>", status_code=403)
    data = accounts.admin_overview()
    e = html.escape
    users = "".join(f"<tr><td>{e(u['name'])}</td><td>{e(u['email'])}</td><td>{u['solved']}</td><td>{u['hints']}</td>"
                    f"<td>{u['tutor_today']}</td><td>{u['tutor_week']}</td><td>{u['tutor_total']}</td><td>{u['off_topic']}</td>"
                    f"<td>{e((u['created_at'] or '')[:10])}</td><td>{e((u['last_seen'] or '')[:16].replace('T', ' '))}</td></tr>"
                    for u in data["users"])
    fb = "".join(f"<tr><td>{e((f['created_at'] or '')[:16].replace('T', ' '))}</td><td>{e(f['name'] or '')}</td>"
                 f"<td>{e(f['place'] or '')}</td><td class='t'>{e(f['text'])}</td></tr>" for f in data["feedback"])
    by_case = {}
    for c in data["checkins"]:
        by_case.setdefault(c["case_id"], []).append(c)
    def avg(xs):
        xs = [x for x in xs if x is not None]
        return f"{sum(xs) / len(xs):.1f}" if xs else ""
    checkin_rows = "".join(
        f"<tr><td>{e(cid)}</td>" + "".join(f"<td>{sum(1 for r in rows if r['difficulty'] == d)}</td>" for d in accounts.DIFFICULTY)
        + f"<td>{sum(r['unclear'] for r in rows)}</td><td>{avg([r['hints'] for r in rows])}</td><td>{avg([r['runs'] for r in rows])}</td></tr>"
        for cid, rows in by_case.items())
    notes = [c for c in data["checkins"] if c["note"] or c["unclear"]]
    checkin_notes = ("<table><tr><th>Case</th><th>Who</th><th>Rating</th><th>Note</th></tr>" + "".join(
        f"<tr><td>{e(c['case_id'])}</td><td>{e(c['name'] or '')}</td><td>{e(c['difficulty'] or '')}{' · unclear' if c['unclear'] else ''}</td>"
        f"<td class='t'>{e(c['note'] or '')}</td></tr>" for c in notes) + "</table>") if notes else ""
    page = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Casework admin</title><style>{ADMIN_STYLE}</style></head><body>
<h1>Casework beta</h1><p class="sub">Only you can see this page. <a href="/app/">Back to the workspace</a></p>
<h2>Case check-ins ({len(data['checkins'])})</h2>
<p class="sub">The quick question after someone solves a case. One row per case; notes and \u201cunclear\u201d flags below it.</p>
<table><tr><th>Case</th><th>Too easy</th><th>About right</th><th>Too hard</th><th>Unclear</th><th>Avg hints</th><th>Avg runs</th></tr>{checkin_rows or '<tr><td colspan=7>No check-ins yet.</td></tr>'}</table>
{checkin_notes}
<h2>Feedback ({len(data['feedback'])})</h2>
<table><tr><th>When (UTC)</th><th>Who</th><th>Where</th><th>Note</th></tr>{fb or '<tr><td colspan=4>No feedback yet.</td></tr>'}</table>
<h2>Testers ({len(data['users'])})</h2>
<p class="sub">Tutor replies count hints, questions and walkthrough steps. Off-topic = questions the tutor declined as unrelated to SQL. Limits: {tutor.HINTS_PER_VISITOR_PER_DAY or 'no limit'} per person and {tutor.HINTS_PER_SERVER_PER_DAY or 'no limit'} for the site per day (UTC).</p>
<table><tr><th>Name</th><th>Email</th><th>Solved</th><th>Hints used</th><th>Tutor today</th><th>Last 7 days</th><th>All time</th><th>Off-topic</th><th>Joined</th><th>Last seen (UTC)</th></tr>{users}</table>
<h2>Reset a password</h2>
<form id="reset"><input name="email" type="email" placeholder="Their email" required>
<input name="password" type="text" placeholder="New temporary password (8+ characters)" minlength="8" required>
<button>Reset</button><span id="msg" role="status"></span></form>
<script>
document.getElementById('reset').addEventListener('submit', async (ev) => {{
  ev.preventDefault(); const f = new FormData(ev.target); const m = document.getElementById('msg');
  const r = await fetch('/api/admin/reset-password', {{method: 'POST', headers: {{'content-type': 'application/json'}},
    body: JSON.stringify({{email: f.get('email'), password: f.get('password')}})}});
  const d = await r.json(); m.style.color = r.ok ? '#336B48' : '#7A1F31';
  m.textContent = r.ok ? 'Done. Send them the new password; they can keep using it.' : d.error;
}});
</script></body></html>"""
    return HTMLResponse(page, headers={"cache-control": "no-store"})


@app.post("/api/admin/reset-password")
def admin_reset(payload: dict, request: Request):
    if not same_site(request):
        return refuse("Request blocked.", 403)
    user = current_user(request)
    if not user or not user["admin"]:
        return refuse("Only the site owner can do that.", 403)
    try:
        accounts.admin_reset_password(payload.get("email"), payload.get("password"))
    except accounts.AccountError as e:
        return refuse(str(e), e.status)
    return {"ok": True}


app.mount("/data", StaticFiles(directory=ROOT / "data" / "arrow"), name="data")
app.mount("/", StaticFiles(directory=ROOT / "site", html=True), name="site")
