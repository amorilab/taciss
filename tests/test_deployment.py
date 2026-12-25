"""Deployment board (positions, who is assigned, who may place them) and the live audio relay (throwaway DB)."""
import http.cookiejar, http.server, json, os, shutil, sys, tempfile, threading, time, urllib.error, urllib.request

data = tempfile.mkdtemp(prefix="taciss-dep-")
os.environ.update(TACISS_DATA=data, TACISS_APRS="0")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app"))
import taciss as T

fails = 0


def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra != "" and not cond else ""))
    fails += 0 if cond else 1


PW = "correct-horse-1"
T.init_db()
con = T.connect()
hashed = T.hash_password(PW)
for u, role, call, name in (("admin", "admin", "", ""), ("padmin", "viewer", "W4PA", "Pat"), ("op", "operator", "", ""),
                            ("view", "viewer", "KD4ABC", "Jane Doe")):
    con.execute("INSERT INTO users(username, role, password_hash, created_at, callsign, display_name) VALUES (?,?,?,?,?,?)",
                (u, role, hashed, T.now_iso(), call, name))
con.commit()
srv = T.Server(("127.0.0.1", 0), T.Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_address[1]}/api/"


class Client:
    def __init__(self, user=None):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        if user:
            self.call("POST", "login", {"username": user, "password": PW})

    def call(self, method, path, body=None):
        req = urllib.request.Request(BASE + path, method=method, headers={"X-Requested-With": "TACISS"})
        if body is not None:
            req.data = json.dumps(body).encode()
            req.add_header("Content-Type", "application/json")
        try:
            with self.op.open(req, timeout=20) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")


# a pretend Icecast server
hits = []
on_air = True


class Radio(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        hits.append(self.path)
        self.send_response(200)
        self.send_header("Content-Type", "text/html" if self.path == "/page" else "audio/mpeg")
        self.end_headers()
        try:
            while on_air and self.path != "/page":
                self.wfile.write(b"\xff\xfb" + b"x" * 510)
                self.wfile.flush()
                time.sleep(0.02)
        except OSError:
            pass

    def log_message(self, *a):
        pass


radio = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Radio)
radio.daemon_threads = True
threading.Thread(target=radio.serve_forever, daemon=True).start()
SRC = f"http://127.0.0.1:{radio.server_address[1]}"

try:
    admin, padmin, op, view = Client("admin"), Client("padmin"), Client("op"), Client("view")
    _, prog = admin.call("POST", "programs", {"name": "Test ARES"})
    _, users = admin.call("GET", "users")
    ids = {u["username"]: u["id"] for u in users}
    admin.call("PUT", f"members/programs/{prog['id']}", {"user_ids": [ids["padmin"]], "admin_ids": [ids["padmin"]]})
    _, inc = op.call("POST", "incidents", {"title": "Marathon", "programs": [prog["id"]]})
    _, other = op.call("POST", "incidents", {"title": "Not theirs"})
    _, team = op.call("POST", "resources", {"name": "Team 1", "kind": "team"})

    # ---- who may place positions
    new = {"incident_id": inc["id"], "name": "Checkpoint 1", "lat": 36.1, "lon": -86.7,
           "people": [{"user": "VIEW", "label": "someone else"}, {"label": "N0CALL Walk-in"}], "teams": [team["id"]]}
    s, p = admin.call("POST", "positions", new)
    check("admin places a position", s == 201 and p["status"] == "planned" and p["teams"] == [team["id"]], p)
    check("name comes from the account, not the browser", p["people"][0] == {"label": "KD4ABC Jane Doe", "user": "view"}, p["people"])
    check("people without an account can be assigned", p["people"][1] == {"label": "N0CALL Walk-in"}, p["people"])
    s, p2 = padmin.call("POST", "positions", {"incident_id": inc["id"], "name": "Staging"})
    check("program admin places on their incident", s == 201, p2)
    check("but not on another one", padmin.call("POST", "positions", {"incident_id": other["id"], "name": "X"})[0] == 403)
    check("operators and viewers can't", op.call("POST", "positions", new)[0] == 403 and view.call("POST", "positions", new)[0] == 403)
    check("viewer sees the board, read only", [x["can_edit"] for x in view.call("GET", f"positions?incident_id={inc['id']}")[1]] == [False, False])
    check("viewer can't move one", view.call("PUT", f"positions/{p['id']}", {"lat": 1})[0] == 403)
    s, p = admin.call("PUT", f"positions/{p['id']}", {"status": "on_station", "lat": 36.2})
    check("move and change status", s == 200 and (p["lat"], p["status"], len(p["people"])) == (36.2, "on_station", 2), p)
    check("signed out: nothing", Client().call("GET", "positions")[0] == 401)

    # ---- bad input
    put = lambda **kw: admin.call("PUT", f"positions/{p['id']}", kw)[0]
    check("unknown user, team or status refused", put(people=[{"user": "ghost"}]) == put(teams=[999]) == put(status="lost") == 400)
    check("people must be a list of people", put(people="view") == put(people=[1]) == 400)

    # ---- picker and restricted incidents
    s, who = padmin.call("GET", f"incidents/{inc['id']}/people")
    check("program admin gets the list of users", s == 200 and {"view", "op"} <= {w["user"] for w in who} and "email" not in who[0], who)
    check("others don't", view.call("GET", f"incidents/{inc['id']}/people")[0] == 403)
    admin.call("PUT", f"incidents/{inc['id']}", {"visibility": "restricted"})
    sees = {w["user"]: w["sees"] for w in admin.call("GET", f"incidents/{inc['id']}/people")[1]}
    check("picker says who can't open a restricted incident", sees["padmin"] and sees["op"] and not sees["view"], sees)
    check("positions of a restricted incident are hidden", view.call("GET", "positions")[1] == [] and
          view.call("GET", f"positions/{p['id']}")[0] == 404 and view.call("GET", f"incidents/{inc['id']}/people")[0] == 404)

    # ---- mesh: people travel by name, and their login only means something on its own node
    row = con.execute("SELECT * FROM positions WHERE id = ?", (p["id"],)).fetchone()
    sent = T.mesh_payload(con, "positions", row)
    check("shared with the node name", sent["people"][0]["user"] == f"view@{T.NODE['name']}", sent["people"])
    check("comes back the same", T.parse_people(T.mesh_localize(con, "positions", sent)["people"]) == p["people"])
    sent["people"][0]["user"] = "view@Other EOC"
    check("another node's user isn't ours", T.parse_people(T.mesh_localize(con, "positions", sent)["people"])[0]["user"] == "view@Other EOC")

    # ---- debrief kit, deleting
    admin.call("PUT", f"incidents/{inc['id']}", {"status": "closed"})
    with admin.op.open(BASE + f"incidents/{inc['id']}/debrief.pdf") as r:
        check("debrief kit still builds", r.read(5) == b"%PDF-")
    admin.call("DELETE", f"users/{ids['view']}")
    check("deleted user keeps the name, loses the login", admin.call("GET", f"positions/{p['id']}")[1]["people"][0] == {"label": "KD4ABC Jane Doe"})
    admin.call("DELETE", f"resources/{team['id']}")
    check("deleted team comes off", admin.call("GET", f"positions/{p['id']}")[1]["teams"] == [])
    admin.call("DELETE", f"incidents/{inc['id']}")
    check("deleted with the incident", admin.call("GET", "positions")[1] == [])

    # ---- live audio
    check("no stream set up", op.call("GET", "audio")[0] == 404)
    check("only admins set it", op.call("PUT", "settings", {"audio_url": SRC})[0] == 403)
    check("bad addresses refused", all(admin.call("PUT", "settings", {"audio_url": u})[0] == 400 for u in ("file:///etc/passwd", "ftp://x/y", "http://x/a.m3u")))
    admin.call("PUT", "settings", {"audio_url": SRC + "/page"})
    s, e = op.call("GET", "audio")
    check("a web page isn't a stream", s == 502 and "MP3" in e["error"], e)
    hits.clear()
    admin.call("PUT", "settings", {"audio_url": SRC + "/live.mp3"})
    st = op.call("GET", "settings")[1]
    check("address hidden from others", st["audio_live"] is True and st["audio_url"] == "" and admin.call("GET", "settings")[1]["audio_url"], st["audio_url"])
    check("not connected until someone listens", hits == [])
    check("sign-in required to listen", Client().call("GET", "audio")[0] == 401 and hits == [])
    a, b = op.op.open(BASE + "audio", timeout=10), padmin.op.open(BASE + "audio", timeout=10)
    check("two people hear it", a.headers["Content-Type"] == "audio/mpeg" and len(a.read(4096)) == len(b.read(4096)) == 4096)
    check("over one connection to the source", hits == ["/live.mp3"], hits)
    a.close(), b.close()
    end = time.time() + 10
    while T.AUDIO.source is not None and time.time() < end:
        time.sleep(0.1)
    check("disconnects when nobody listens", T.AUDIO.source is None)
    a = op.op.open(BASE + "audio", timeout=10)
    a.read(1024)
    on_air = False
    a.read()  # returns once the server ends it
    check("ends when the source goes off the air", T.AUDIO.source is None)
finally:
    srv.shutdown()
    srv.server_close()
    radio.shutdown()
    con.close()
    shutil.rmtree(data, ignore_errors=True)

print("FAILURES:", fails)
sys.exit(1 if fails else 0)
