"""Sign-up requests: nobody gets in until an admin approves (throwaway DB)."""
import json, os, shutil, sqlite3, subprocess, sys, tempfile, time, urllib.request, urllib.error, http.cookiejar

APP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "taciss.py")
PORT = 8098
data = tempfile.mkdtemp(prefix="taciss-signup-")
env = dict(os.environ, TACISS_DATA=data, TACISS_APRS="0")
PW = "correct-horse-1"
# a database from before sign-ups existed: the new columns must be added to it
old = sqlite3.connect(os.path.join(data, "taciss.db"))
old.execute("""CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
    display_name TEXT, callsign TEXT, role TEXT NOT NULL DEFAULT 'viewer', password_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, last_login TEXT)""")
old.commit()
old.close()
subprocess.run([sys.executable, APP, "create-user", "admin", "--role", "admin", "--password", PW], env=env, check=True,
               capture_output=True)
LOG = open(os.path.join(data, "server.log"), "w")
srv = subprocess.Popen([sys.executable, "-u", APP, "serve", "--port", str(PORT), "--host", "127.0.0.1"], env=env,
                       stdout=LOG, stderr=subprocess.STDOUT)
time.sleep(1.5)
BASE = f"http://127.0.0.1:{PORT}/api/"
fails = 0


class Client:
    def __init__(self):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(self, method, path, body=None):
        req = urllib.request.Request(BASE + path, method=method, headers={"X-Requested-With": "TACISS"})
        if body is not None:
            req.data = json.dumps(body).encode()
            req.add_header("Content-Type", "application/json")
        try:
            with self.op.open(req) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")

    def login(self, user, pw=PW):
        return self.call("POST", "login", {"username": user, "password": pw})


def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra and not cond else ""))
    fails += 0 if cond else 1


def ask(username, **kw):
    return Client().call("POST", "signup", {"username": username, "display_name": "Some One", "email": "some.one@example.org", "password": PW, **kw})


try:
    A = Client()
    A.login("admin")
    s, r = ask("newbie", callsign="n0call", note="Davidson ARES", role="admin", active=True, pending=0)
    check("request accepted", s == 201 and r == {"ok": True, "pending": True}, r)
    s, r = Client().login("newbie")
    check("pending account can't sign in", s == 403 and "approve" in r["error"], r)
    s, r = Client().login("newbie", "wrong-password")
    check("wrong password doesn't reveal the request", s == 401, r)
    _, me = A.call("GET", "me")
    check("admin sees the waiting count", me["pending_users"] == 1, me)
    _, users = A.call("GET", "users")
    n = next(u for u in users if u["username"] == "newbie")
    check("asking for admin gets viewer", n["role"] == "viewer" and n["pending"] and not n["active"], n)
    check("note and callsign kept", n["signup_note"] == "Davidson ARES" and n["callsign"] == "N0CALL", n)
    _, people = A.call("GET", "members/people")
    check("pending user can't be picked as a member", all(p["username"] != "newbie" for p in people))
    check("taken username refused", ask("NEWBIE")[0] == 409 and ask("admin")[0] == 409)
    check("short password refused", ask("other", password="short")[0] == 400)
    check("name required", ask("other", display_name=" ")[0] == 400)
    check("email required", ask("other", email="")[0] == 400 and ask("other", email=None)[0] == 400)
    check("bad emails refused", all(ask("other", email=e)[0] == 400 for e in ("nope", "a@b", "a b@example.org", "a@example.org,b@example.org", "<a@example.org>")))
    check("email kept for the admin", n["email"] == "some.one@example.org", n)
    check("bad username refused", ask("bad name!")[0] == 400)

    s, u = A.call("PUT", f"users/{n['id']}", {"display_name": "Edited"})
    check("editing alone doesn't approve", s == 200 and u["pending"] and not u["active"], u)
    s, u = A.call("PUT", f"users/{n['id']}", {"active": True, "role": "operator"})
    check("admin approves", s == 200 and u["active"] and not u["pending"] and u["role"] == "operator", u)
    N = Client()
    check("approved user signs in", N.login("newbie")[0] == 200)
    check("only admins list or approve", N.call("GET", "users")[0] == 403 and
          N.call("PUT", f"users/{n['id']}", {"role": "admin"})[0] == 403)
    _, me = N.call("GET", "me")
    check("count hidden from others", me["pending_users"] == 0)
    check("email shown to admins only", "email" not in me["user"] and
          "example.org" not in json.dumps(A.call("GET", "members/people")[1]))
    s, u = A.call("PUT", f"users/{n['id']}", {"email": "new@example.org"})
    check("admin can change an email", s == 200 and u["email"] == "new@example.org", u)
    check("but not to a bad one", A.call("PUT", f"users/{n['id']}", {"email": "new"})[0] == 400)
    A.call("PUT", f"users/{n['id']}", {"active": False})
    check("disabled user gets the plain error", Client().login("newbie")[0] == 401)
    A.call("PUT", f"users/{n['id']}", {"active": True})

    ask("spammer")
    _, users = A.call("GET", "users")
    sid = next(u["id"] for u in users if u["username"] == "spammer")
    check("reject deletes the request", A.call("DELETE", f"users/{sid}")[0] == 200 and Client().login("spammer")[0] == 401)
    _, log = A.call("GET", "audit")
    acts = {a["action"] for a in log}
    check("audited", {"signup_request", "approve", "reject"} <= acts, acts)

    N.login("newbie")
    N.call("POST", "incidents", {"title": "Old one"})
    A.call("DELETE", f"users/{n['id']}")
    check("can't claim a deleted user's records", ask("Newbie")[0] == 409)

    check("only admins change the setting", Client().call("PUT", "settings", {"signup_enabled": "0"})[0] == 401)
    check("setting validated", A.call("PUT", "settings", {"signup_enabled": "yes"})[0] == 400)
    A.call("PUT", "settings", {"signup_enabled": "0"})
    check("sign-up can be turned off", ask("late")[0] == 403)
    A.call("PUT", "settings", {"signup_enabled": "1"})
    codes = [ask(f"flood{i}")[0] for i in range(25)]
    check("requests are rate limited", 429 in codes, codes)
finally:
    srv.terminate()
    srv.wait(5)
    LOG.close()
    shutil.rmtree(data, ignore_errors=True)

print("FAILURES:", fails)
sys.exit(1 if fails else 0)
