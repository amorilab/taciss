"""Camera sources for the camera wall (throwaway DB, no internet: the camera sites are faked)."""
import os, shutil, sys, tempfile, urllib.error
from datetime import datetime, timedelta, timezone

data = tempfile.mkdtemp(prefix="taciss-cam-")
os.environ.update(TACISS_DATA=data, TACISS_APRS="0")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app"))
import taciss as T

T.CONFIG["data_dir"] = data
fails = 0


def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra != "" and not cond else ""))
    fails += 0 if cond else 1


T.init_db()
con = T.connect()


def setting(k, v):
    con.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)", (k, v))
    con.commit()
    T.FEEDS.flush()


ago = lambda **k: (datetime.now(timezone.utc) - timedelta(**k)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
river = lambda cid, **k: {"camId": cid, "camName": cid, "lat": "35.6", "lng": "-82.57", "stateAbrv": "NC", "nwisId": "03451500",
                          "hideCam": False, "newestImageDT": ago(hours=2), **k}
USGS = [river("NC_Good"), river("NC_Old", newestImageDT=ago(days=20)), river("NC_Hidden", hideCam=True),
        river("IL_Far", lat="39.7", lng="-89.7"), river("NC_NoTime", newestImageDT=None), river("../bad"), {"camId": "NC_NoPlace"}]
road = lambda i, **k: {"attributes": {"id": i, "status": "Online", "description": f"I-65 #{i}", "county": "Simpson", "latitude": 36.64,
                                      "longitude": -86.56, "snapshot": f"http://www.trimarc.org/images/{i}.jpg", **k}}
KY = {"features": [road(1), road(2, status="Offline"), road(3, snapshot="http://192.168.1.1/x.jpg"), road(4, snapshot=None)]}
calls, down = [], set()


def fake_get(url, headers=None, raw=False, timeout=20, limit=0):
    calls.append(url)
    host = T.urlparse(url).hostname
    if host in down:
        raise urllib.error.URLError("offline")
    if raw:
        return "image/jpeg", b"\xff\xd8jpeg"
    if host == "api.waterdata.usgs.gov":
        return USGS
    if host == "services2.arcgis.com":
        return KY
    raise AssertionError("unexpected request: " + url)


T.FEEDS.get = fake_get
cams = lambda: T.FEEDS.cameras(con)
ids = lambda: {c["id"] for c in cams()["cameras"]}

got = cams()
by = {c["id"]: c for c in got["cameras"]}
check("no-key cameras listed, bad ones left out", set(by) == {"np-grsm", "np-grcd", "np-grpk", "ug-NC_Good", "ky-1"}, set(by))
check("no errors", got["error"] is None, got["error"])
check("each has a state and a position", all(c["state"] and c["lat"] and c["lon"] for c in by.values()))
check("browsers get TACISS addresses, not the source's", all(c["img"] == "/api/feeds/cam/" + c["id"] and "image" not in c for c in by.values()))
check("Kentucky images use https", T.FEEDS.cam_src["ky-1"] == "https://www.trimarc.org/images/1.jpg", T.FEEDS.cam_src["ky-1"])
check("image passes through", T.FEEDS.camera_image("ug-NC_Good") == ("image/jpeg", b"\xff\xd8jpeg"))
check("camera ids fit the image address", all(T.FEEDS.CAM_ID.fullmatch(i) for i in by))
n = len(calls)
again = cams()
check("list is cached", len(calls) == n)
check("cameras keep their images on later loads", again["cameras"] == got["cameras"])
check("Alabama's restricted feed isn't used", not any("algo" in u for u in calls))

full, tries = b"\xff\xd8 whole \xff\xd9", []


def flaky(first):
    def get(url, headers=None, raw=False, timeout=20, limit=0):
        tries.append(url)
        if len(tries) > 1:
            return "image/jpeg", full
        if isinstance(first, Exception):
            raise first
        return "image/jpeg", first
    return get


for label, first in (("stalled", TimeoutError("timed out")), ("half-written", b"\xff\xd8 half")):
    tries.clear()
    T.FEEDS.img_cache.clear()
    T.FEEDS.get = flaky(first)
    check(f"a {label} picture gets a second try", T.FEEDS.camera_image("np-grcd")[1] == full and len(tries) == 2)
tries.clear()
T.FEEDS.get = flaky(urllib.error.HTTPError("u", 404, "gone", {}, None))
T.FEEDS.img_cache.clear()
try:
    T.FEEDS.camera_image("ky-1")
    gone = False
except T.ApiError:
    gone = len(tries) == 1
check("a missing picture isn't tried again", gone)
T.FEEDS.get = fake_get

down.add("services2.arcgis.com")
T.FEEDS.flush()
got = cams()
check("a source that is down keeps its last cameras and says so", "ky-1" in {c["id"] for c in got["cameras"]} and "Kentucky" in (got["error"] or ""), got["error"])
down.clear()
KY_ok, KY = KY, {"error": {"code": 400}}
T.FEEDS.cache.clear()
check("an error answer from Kentucky is reported", "Kentucky" in (cams()["error"] or ""))
KY = KY_ok

for key, prefix in (("cams_nps", "np-"), ("cams_usgs", "ug-"), ("cams_ky", "ky-")):
    setting(key, "0")
    check(f"{key} off", not any(i.startswith(prefix) for i in ids()))
    setting(key, "1")
setting("feeds_bbox", "30,-98,33,-94")
check("a server elsewhere doesn't get Smokies or USGS cameras from here", not any(i[:2] in ("np", "ug") for i in ids()), ids())

con.close()
shutil.rmtree(data, ignore_errors=True)
print("failures:", fails)
sys.exit(1 if fails else 0)
