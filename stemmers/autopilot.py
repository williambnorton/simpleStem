import json, os, pathlib, subprocess, sys, time

HOME = pathlib.Path.home()
os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "/usr/bin:/bin")
DL = pathlib.Path(os.environ.get("AP_DOWNLOADS", HOME / "Downloads" / "Lalal.ai"))
LAL = pathlib.Path(os.environ.get("AP_LALAL", HOME / "ClaudeDrive/simpleStem/STEMMERS/lalal"))
CODE = pathlib.Path(os.environ.get("AP_CODE", HOME / "simpleStem-code"))
PY = os.environ.get("AP_PYTHON", str(HOME / ".venvs/mark5/bin/python3"))
STATE = LAL / "autopilot_state.json"
LOG = LAL / "autopilot.log"
NEED = 20


def log(msg):
    line = time.strftime("%a %b %d %H:%M:%S %Z %Y") + "  autopilot.py  " + msg
    print(line, flush=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def load():
    try:
        return json.load(open(STATE))
    except Exception:
        return {"filed": [], "failed": {}, "history": [], "poll": 300, "stall_min": 90}


def counts():
    return {d.name[:-7]: len(list(d.iterdir())) for d in DL.glob("*_SOURCE") if d.is_dir()}


def file_song(s):
    inc = LAL / "_incoming" / (s + "_SOURCE")
    inc.mkdir(parents=True, exist_ok=True)
    subprocess.run(["rsync", "-a", str(DL / (s + "_SOURCE")) + "/", str(inc) + "/"], check=True)
    n = len(list(inc.iterdir()))
    if n != NEED:
        return "staged %d files, need %d" % (n, NEED)
    for script, extra in (("lalal.py", ["--from-dir", str(inc)]), ("adopt.py", ["--bank"])):
        r = subprocess.run([PY, "stemmers/" + script, s] + extra, cwd=CODE, capture_output=True, text=True)
        if r.returncode:
            return script + ": " + (r.stderr.strip().splitlines() or ["failed"])[-1]
    with open(LAL / "library_run.log", "a") as f:
        f.write(time.strftime("%c") + " " + s + " 20 files filed\n")
    return None


def tune(st, total, now):
    h = st["history"]
    h.append([now, total])
    st["history"] = h[-48:]
    if len(st["history"]) >= 4:
        h = st["history"]
        hours = max((h[-1][0] - h[0][0]) / 3600, 0.01)
        rate = (h[-1][1] - h[0][1]) / hours
        st["rate_files_per_hr"] = round(rate, 1)
        st["poll"] = 120 if rate > 10 else 600
        st["stall_min"] = int(min(180, max(60, 3 * 60 * NEED / max(rate, 1))))


PAGE = """<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="15">
<title>LALAL heartbeat</title>
<style>i{display:inline-block;width:7px;height:16px;margin:1px}</style>
<body style="font-family:-apple-system,sans-serif;max-width:760px;margin:30px auto">
<div id="clk" style="position:fixed;top:8px;right:14px;font-size:15px;color:#333;background:#fff;padding:2px 8px;border-radius:6px"></div>
<div id="b" style="padding:18px;border-radius:10px;color:#fff;font-size:22px"></div>
<div style="padding:8px 18px;color:#333;font-size:16px">%(lalal)s</div>
<h2 style="margin:18px 0 6px">%(filed)d of %(total)d songs filed (%(pct).1f%%), %(waiting)d downloaded and waiting to be filed</h2>
<div style="line-height:0;word-break:break-all">%(strip)s</div>
<div style="font-size:14px;margin-top:8px;color:#333"><b>Legend:</b> <i style="background:#1a8f3c"></i> filed in library &nbsp; <i style="background:#4fb6a8"></i> downloaded, waiting to be filed &nbsp; <i style="background:#d0d0d0"></i> not done yet</div>
<p style="font-size:16px">Last action: %(last)s<br>Filer last ran: %(when)s</p>
<p style="color:#666">Refreshes every 15 s. The filer writes this page every time it files a song and at least every few minutes. Red means the filer itself has not run for 30 minutes. Amber means LALAL has returned nothing new for a while, which happens with the free queue and is not a fault.</p>
<script>
function tick(){var n=new Date();document.getElementById('clk').textContent=n.toLocaleString([], {weekday:'short',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});}tick();setInterval(tick,1000);
var u=%(now)d, age=Math.floor(Date.now()/1000)-u, b=document.getElementById('b');
if(age<1800){b.style.background='#1a8f3c';b.textContent='RUNNING: filer last ran '+Math.floor(age/60)+' min '+(age%%60)+' s ago';}
else{b.style.background='#c0281c';b.textContent='FILER STOPPED: no run for '+Math.floor(age/60)+' min';}
</script></body>"""


def heartbeat(st, c, last, out=None):
    try:
        stem = LAL.parent.parent / "STEMS"
        order = [x["song"] for x in sorted(json.load(open(LAL / "status.json"))["songs"],
                 key=lambda x: (x["position"] if x["position"] is not None else -1)) if not x["song"].startswith(".")]
        done = {p.parent.name for p in stem.glob("*/lalal_bank.json")}
        cells, nf, nw = [], 0, 0
        for n in order:
            if n in done:
                cells.append("#1a8f3c"); nf += 1
            elif c.get(n, 0) >= NEED:
                cells.append("#4fb6a8"); nw += 1
            else:
                cells.append("#d0d0d0")
        quiet = (time.time() - st.get("last_growth", time.time())) / 60
        lalal = "LALAL downloads: last new file %d min ago." % quiet
        if quiet > 60:
            lalal = "Waiting on LALAL: no new downloads for %d min (normal for the free queue)." % quiet
        now = int(time.time())
        page = PAGE % dict(lalal=lalal, filed=nf, total=len(order), pct=100.0 * nf / max(len(order), 1),
                           waiting=nw, strip="".join('<i style="background:%s"></i>' % x for x in cells),
                           last=last, when=time.strftime("%a %b %d %H:%M:%S %Z", time.localtime(now)), now=now)
        if quiet > 60:
            page = page.replace('<div style="padding:8px 18px;color:#333', '<div style="background:#f0a500;padding:8px 18px;color:#000', 1)
        (out or LAL / "lalal_heartbeat.html").write_text(page)
    except Exception as e:
        print("heartbeat skipped:", e, flush=True)


def cycle():
    LAL.mkdir(parents=True, exist_ok=True)
    st = load()
    c = counts()
    last = st.get("last_action", "started")
    heartbeat(st, c, "filer cycle started")
    for s, n in sorted(c.items()):
        if n == NEED and s not in st["filed"] and st["failed"].get(s, 0) < 3:
            if (LAL.parent.parent / "STEMS" / s / "lalal_bank.json").exists():
                st["filed"].append(s)
                continue
            err = file_song(s)
            if err:
                st["failed"][s] = st["failed"].get(s, 0) + 1
                log("FILE FAILED " + s + ": " + err)
            else:
                st["filed"].append(s)
                log("filed " + s)
                st["last_action"] = "filed " + s
                heartbeat(st, c, "filed " + s)
    now = time.time()
    total = sum(c.values())
    prev = st["history"][-1][1] if st["history"] else None
    if prev is None or total != prev:
        st["last_growth"] = now
    tune(st, total, now)
    quiet = now - st.get("last_growth", now)
    st["stalled"] = quiet > st["stall_min"] * 60
    st["total_files"] = total
    st["updated"] = time.strftime("%c")
    json.dump(st, open(STATE, "w"), indent=1)
    heartbeat(st, c, st.get("last_action", "cycle finished"))
    if st["stalled"]:
        log("STALL: no new files for %d min" % (quiet / 60))
    return st


if __name__ == "__main__":
    _st = load()
    _st["failed"] = {}
    json.dump(_st, open(STATE, "w"), indent=1)
    if "--once" in sys.argv:
        cycle()
    else:
        while True:
            time.sleep(cycle()["poll"])
