"""Incident numbers (27-001) and callsign lookup (throwaway DB, no internet: the lookup sites are faked)."""
import http.cookiejar, json, os, re, shutil, sys, tempfile, threading, urllib.error, urllib.request

data = tempfile.mkdtemp(prefix="taciss-inc-")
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
for u, role in (("admin", "admin"), ("op", "operator"), ("view", "viewer")):
    con.execute("INSERT INTO users(username, role, password_hash, created_at) VALUES (?,?,?,?)",
                (u, role, T.hash_password(PW), T.now_iso()))


def add(title, at, number=None, origin=None):
    return con.execute("INSERT INTO incidents(title, status, visibility, created_at, updated_at, created_by, number, mesh_origin) "
                       "VALUES (?,'active','open',?,?,'admin',?,?)", (title, at, at, number, origin)).lastrowid


number = lambda i: con.execute("SELECT number FROM incidents WHERE id = ?", (i,)).fetchone()[0]

# ---- incidents from before numbering
b = add("second of 26", "2026-06-02T12:00:00Z")
a = add("first of 26", "2026-06-01T12:00:00Z")
c = add("first of 25", "2025-06-01T12:00:00Z")
other = add("another node's", "2026-06-03T12:00:00Z", origin="f" * 16)
con.commit()
con.close()
T.init_db()
con = T.connect()
check("old incidents numbered by year, oldest first", (number(a), number(b), number(c)) == ("26-001", "26-002", "25-001"),
      (number(a), number(b), number(c)))
check("another node's incident is left for that node", number(other) is None)
check("new year starts again at 001", T.next_incident_number(con, "2027-06-01T12:00:00Z") == "27-001")
check("then counts up", T.next_incident_number(con, "2027-06-01T12:00:00Z") == "27-002")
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
            with self.op.open(req) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")


try:
    op, view = Client("op"), Client("view")
    _, i1 = op.call("POST", "incidents", {"title": "One", "number": "99-999"})
    check("new incident gets a number, whatever the client sends", re.fullmatch(r"\d\d-\d{3}", i1["number"]) and i1["number"] != "99-999", i1)
    _, i1b = op.call("PUT", f"incidents/{i1['id']}", {"title": "Renamed", "number": "99-999"})
    check("editing can't change it", i1b["number"] == i1["number"] and i1b["title"] == "Renamed", i1b)
    _, i2 = op.call("POST", "incidents", {"title": "Two"})
    op.call("DELETE", f"incidents/{i2['id']}")
    _, i3 = op.call("POST", "incidents", {"title": "Three"})
    seq = lambda i: int(i["number"][3:])
    check("a deleted incident's number isn't reused", seq(i3) == seq(i2) + 1 == seq(i1) + 2, (i1["number"], i2["number"], i3["number"]))
    got = []
    ts = [threading.Thread(target=lambda n=n: got.append(op.call("POST", "incidents", {"title": f"P{n}"})[1].get("number"))) for n in range(8)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    check("opened at the same moment: all different", len(set(got)) == 8 and None not in got, got)

    # ---- linked nodes
    def incoming(uid, at, num, ver, origin="e" * 16, **extra):
        d = {"title": "From peer", "status": "active", "created_at": at, "updated_at": at, "created_by": "x", **extra}
        if num is not None:
            d["number"] = num
        ev = []
        T.mesh_apply(con, {"entity": "incidents", "uid": uid, "version": ver, "origin": origin, "op": "put", "data": d}, ev)
        con.commit()
        return con.execute("SELECT * FROM incidents WHERE mesh_uid = ?", (uid,)).fetchone(), ev

    uid = "aaaaaaaa-aaaaaaaaaaaa"
    r, ev = incoming(uid, "2020-01-01T00:00:00Z", i1["number"], "1700000000000-" + "e" * 16)
    con.commit()
    check("same number on two nodes: the older one keeps it", r["number"] == i1["number"] and number(i1["id"]) == i1["number"] + "B",
          (r["number"], number(i1["id"])))
    logged = json.loads(con.execute("SELECT payload FROM mesh_log WHERE uid = (SELECT mesh_uid FROM incidents WHERE id = ?)", (i1["id"],)).fetchone()[0])
    check("the new number is shared and shown live", logged["number"] == i1["number"] + "B" and len(ev) == 2, (logged.get("number"), len(ev)))
    r, _ = incoming("bbbbbbbb-bbbbbbbbbbbb", "2099-01-01T00:00:00Z", i3["number"], "1700000000000-" + "e" * 16)
    check("the other node renames its own, not us", number(i3["id"]) == i3["number"] and r["number"] == i3["number"])
    r, _ = incoming(uid, "2020-01-01T00:00:00Z", None, "1700000000001-" + "e" * 16, title="Edited on an old version")
    check("an edit from an older version keeps the number", r["number"] == i1["number"] and r["title"] == "Edited on an old version", dict(r))
    r, _ = incoming("cccccccc-cccccccccccc", "2020-01-01T00:00:00Z", "<b>", "1700000000000-" + "e" * 16)
    check("junk number ignored", r["number"] is None)

    # ---- callsign lookup
    asked = []
    HAMDB = {"W4ABC": {"call": "W4ABC", "fname": "PAT", "mi": "Q", "name": "O'BRIEN", "addr1": "1 SECRET ST", "addr2": "OAK RIDGE",
                       "state": "TN", "grid": "EM86aa99", "lat": "36.012345", "lon": "-84.269876", "class": "G",
                       "expires": "01/02/2030", "country": "United States"}}
    CALLOOK = {"W4XYZ": {"status": "VALID", "type": "PERSON", "current": {"callsign": "W4XYZ", "operClass": "EXTRA"}, "name": "DOE, JANE R",
                         "address": {"line1": "2 SECRET ST", "line2": "KNOXVILLE, TN 37902"},
                         "location": {"latitude": "35.96", "longitude": "-83.92", "gridsquare": "EM85ax"}, "otherInfo": {"expiryDate": "03/04/2031"}}}
    down = False

    def fake(url, **kw):
        asked.append(url)
        if down:
            raise OSError("offline")
        call = re.search(r"/([A-Z0-9]+)/json", url).group(1)
        if "hamdb" in url:
            return {"hamdb": {"callsign": HAMDB.get(call, {"call": "NOT_FOUND"})}}
        return CALLOOK.get(call, {"status": "INVALID"})

    T.FEEDS.get = fake
    s, d = view.call("GET", "callsign/w4abc-9")
    check("lookup fills in name, home, grid", s == 200 and (d["call"], d["name"], d["qth"], d["grid"], d["class"]) ==
          ("W4ABC", "Pat O'Brien", "Oak Ridge, TN", "EM86aa", "General"), d)
    check("street address left out, location rounded", "SECRET" not in json.dumps(d).upper() and (d["lat"], d["lon"]) == (36.01, -84.27), d)
    n = len(asked)
    view.call("GET", "callsign/W4ABC")
    check("second lookup comes from the saved copy", len(asked) == n)
    s, d = view.call("GET", "callsign/W4XYZ")
    check("callook.info is the backup", d["found"] and (d["name"], d["qth"], d["source"]) == ("Jane R Doe", "Knoxville, TN", "callook.info"), d)
    s, d = view.call("GET", "callsign/K4ZZZ")
    check("unknown callsign", s == 200 and d == {"call": "K4ZZZ", "found": False}, d)
    n = len(asked)
    s, d = view.call("GET", "callsign/SHELTER2")
    check("not a callsign: nothing is sent out", s == 200 and not d["found"] and len(asked) == n, d)
    down = True
    check("offline: clear message", view.call("GET", "callsign/N4NEW")[0] == 502)
    con.execute("UPDATE callsigns SET fetched = 0")
    con.commit()
    check("offline: saved copy still used", view.call("GET", "callsign/W4ABC")[1].get("found") is True)
    check("sign-in required", Client().call("GET", "callsign/W4ABC")[0] == 401)
    admin = Client("admin")
    admin.call("PUT", "settings", {"callsign_lookup": "0"})
    check("can be turned off", view.call("GET", "callsign/W4ABC")[0] == 403)

    s, ci = op.call("POST", "checkins", {"incident_id": i3["id"], "callsign": "W4ABC", "qth": "Oak Ridge, TN", "grid": "EM86aa", "lat": 36.01, "lon": -84.27})
    check("check-in keeps home and location", s == 201 and (ci["qth"], ci["lat"]) == ("Oak Ridge, TN", 36.01), ci)
finally:
    srv.shutdown()
    srv.server_close()
    con.close()
    shutil.rmtree(data, ignore_errors=True)

print("FAILURES:", fails)
sys.exit(1 if fails else 0)
