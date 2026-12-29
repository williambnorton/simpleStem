import json, os, pathlib, shutil, subprocess, sys, time

HOME = pathlib.Path.home()
LAL = pathlib.Path(os.environ.get("DRV_LALAL", HOME / "ClaudeDrive/simpleStem/STEMMERS/lalal"))
SRC = pathlib.Path(os.environ.get("DRV_SRC", HOME / ".bt-cache/SONG_SOURCES"))
DL = pathlib.Path(os.environ.get("DRV_DL", HOME / "Downloads/Lalal.ai"))
BATCH_DIR = HOME / "lalal_batch"
QUEUE, TUNE, LOG, STOP = LAL / "driver_queue.json", LAL / "driver_tuning.json", LAL / "driver_log.jsonl", LAL / "driver_STOP"
DRY = "--dry-run" in sys.argv
BASE_W = 1456.0
X0, Y0, X1, Y1 = 0, 468, 440, 782

PASSES = [
    ("vocal_instrumental", (160, 626), "vi"), ("drums", (268, 626), "enh"),
    ("bass", (153, 668), "enh"), ("piano", (153, 712), "enh"),
    ("electric_guitar", (271, 668), "enh"), ("acoustic_guitar", (234, 668), "enh"),
    ("guitars", (193, 668), "simple"), ("synthesizer", (193, 712), "simple"),
    ("strings", (234, 712), "simple"), ("wind", (275, 712), "simple"),
]
SWITCH_Y = {"enh": 656, "simple": 604, "vi": 678}
DEFAULT_TUNE = {"scale": None, "batch_size": 4, "w_after_add": 2, "w_after_goto": 2, "w_after_path": 3,
                "w_after_open": 28, "w_after_tile": 14, "w_after_continue": 7, "w_after_start": 25,
                "w_between_passes": 15, "max_passes_per_run": 10}


def jlog(**kw):
    kw["t"] = time.strftime("%Y-%m-%d %H:%M:%S %Z")
    with open(LOG, "a") as f:
        f.write(json.dumps(kw) + "\n")
    print(kw, flush=True)


def load_json(p, default):
    try:
        return json.load(open(p))
    except Exception:
        return default


def osa(script, lang=None):
    if DRY:
        print("DRY osascript:", script[:120].replace("\n", " "))
        return ""
    cmd = ["osascript"] + (["-l", lang] if lang else []) + ["-e", script]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError("osascript failed: " + r.stderr.strip())
    return r.stdout.strip()


def screen_scale(t):
    if t.get("scale"):
        return float(t["scale"])
    if DRY:
        return 1.0
    b = osa('tell application "Finder" to get bounds of window of desktop').split(",")
    return float(b[2]) / BASE_W


class Mac:
    def __init__(self, scale):
        self.s = scale

    def pt(self, x, y):
        if not (X0 <= x <= X1 and Y0 <= y <= Y1):
            raise RuntimeError("click outside the LALAL area refused: %s,%s" % (x, y))
        return x * self.s, y * self.s

    def _post(self, kind, pt, state=0):
        import Quartz as Q
        e = Q.CGEventCreateMouseEvent(None, kind, pt, Q.kCGMouseButtonLeft)
        if state:
            Q.CGEventSetIntegerValueField(e, Q.kCGMouseEventClickState, state)
        Q.CGEventPost(Q.kCGHIDEventTap, e)

    def click(self, x, y, shift=False):
        self.ensure_front()
        px, py = self.pt(x, y)
        self.last = (x, y)
        if DRY:
            print("DRY click", px, py)
            return
        import Quartz as Q
        self._post(Q.kCGEventMouseMoved, (px, py)); time.sleep(0.2)
        for kind in (Q.kCGEventLeftMouseDown, Q.kCGEventLeftMouseUp):
            e = Q.CGEventCreateMouseEvent(None, kind, (px, py), Q.kCGMouseButtonLeft)
            Q.CGEventSetIntegerValueField(e, Q.kCGMouseEventClickState, 1)
            if shift:
                Q.CGEventSetFlags(e, Q.kCGEventFlagMaskShift)
            Q.CGEventPost(Q.kCGHIDEventTap, e)
            time.sleep(0.15)
        time.sleep(0.2)

    def scroll(self, x, y, lines):
        self.ensure_front()
        px, py = self.pt(x, y)
        if DRY:
            print("DRY scroll", px, py, lines)
            return
        import Quartz as Q
        self._post(Q.kCGEventMouseMoved, (px, py)); time.sleep(0.2)
        Q.CGEventPost(Q.kCGHIDEventTap, Q.CGEventCreateScrollWheelEvent(None, Q.kCGScrollEventUnitLine, 1, -lines))
        time.sleep(0.3)

    def keys(self, key, mods=""):
        self.ensure_front()
        using = (" using {" + mods + "}") if mods else ""
        osa('tell application "System Events" to keystroke "%s"%s' % (key, using))

    def type(self, text):
        self.ensure_front()
        osa('tell application "System Events" to keystroke "%s"' % text.replace('"', ""))

    def ret(self):
        self.ensure_front()
        osa('tell application "System Events" to key code 36')

    def ensure_front(self):
        if DRY:
            return
        seen = ""
        for _ in range(4):
            seen = osa('tell application "System Events" to get bundle identifier of first process whose frontmost is true')
            if seen == "com.omnisale.lalal.ai":
                return
            subprocess.run(["open", "-b", "com.omnisale.lalal.ai"])
            time.sleep(2)
        raise RuntimeError("LALAL is not the front app (front app bundle is %s), refusing to click or type" % seen)

    def shot(self, tag):
        if DRY:
            return
        d = HOME / "Downloads" / "lalal_dbg"
        d.mkdir(exist_ok=True)
        subprocess.run(["screencapture", "-x", str(d / (time.strftime("%H%M%S") + "_" + tag + ".png"))])

    def place_window(self):
        osa('tell application "Lalal.ai" to activate')
        time.sleep(0 if DRY else 2)
        osa('tell application "System Events" to set frontmost of process "Lalal.ai" to true')
        time.sleep(0 if DRY else 1)
        osa('tell application "System Events" to tell process "Lalal.ai" to set position of window 1 to {%d, %d}' % (45 * self.s, 468 * self.s))
        osa('tell application "System Events" to tell process "Lalal.ai" to set size of window 1 to {%d, %d}' % (339 * self.s, 314 * self.s))
        if DRY:
            return
        time.sleep(1)
        got = osa('tell application "System Events" to tell process "Lalal.ai" to get size of window 1').split(",")
        w, h = float(got[0]), float(got[1])
        if abs(w - 339 * self.s) > 12 * self.s or abs(h - 314 * self.s) > 12 * self.s:
            raise RuntimeError("LALAL window is %dx%d, expected about %dx%d, layout would differ" % (w, h, 339 * self.s, 314 * self.s))

    def yellow(self, x, y):
        if DRY:
            return getattr(self, 'last', None) != (x, y) or (x, y) == (214, 749)
        from PIL import Image
        px, py = self.pt(x - 12, y - 8)
        f = "/tmp/lalal_drv.png"
        subprocess.run(["screencapture", "-x", "-R", "%d,%d,%d,%d" % (px, py, 24 * self.s, 16 * self.s), f], check=True)
        im = Image.open(f).convert("RGB")
        n = sum(1 for r, g, b in im.getdata() if r > 200 and g > 160 and b < 120)
        return n > 12


def wait(t, key):
    time.sleep(0 if DRY else t[key])


def stage_batch(songs):
    if DRY:
        print("DRY stage", songs)
        return
    shutil.rmtree(BATCH_DIR, ignore_errors=True)
    BATCH_DIR.mkdir()
    for s in songs:
        shutil.copy2(SRC / (s + "_SOURCE.m4a"), BATCH_DIR / (s + "_SOURCE.m4a"))


def wait_yellow(m, x, y, limit=70):
    end = time.time() + limit
    while True:
        if m.yellow(x, y):
            return True
        if DRY or time.time() > end:
            return False
        time.sleep(5)


def one_pass(m, t, name, tile, layout, batch_id, n):
    t0 = time.time()
    for _ in range(4):
        if DRY or (m.yellow(87, 501) and not m.yellow(342, 501)):
            break
        if m.yellow(342, 501):
            m.click(66, 501)
        else:
            m.click(289, 510)
        time.sleep(2)
    m.shot(name + "_0start"); m.click(89, 502); wait(t, "w_after_add"); m.shot(name + "_1after_add")
    m.keys("g", "command down, shift down"); wait(t, "w_after_goto"); m.shot(name + "_2after_goto")
    m.keys("a", "command down"); m.type(str(BATCH_DIR) + "/"); m.ret(); wait(t, "w_after_path"); m.shot(name + "_3after_path")
    m.click(160, 569)
    if n > 1:
        m.click(160, 569 + round((n - 1) * 9.6), shift=True)
    m.shot(name + "_4selected"); m.ret(); wait(t, "w_after_open"); m.shot(name + "_5after_open")
    m.click(*tile); wait(t, "w_after_tile"); m.shot(name + "_6after_tile")
    if not wait_yellow(m, 214, 749):
        raise RuntimeError("Continue button not found, dialog layout differs")
    m.click(214, 749); wait(t, "w_after_continue"); m.shot(name + "_7after_continue")
    if layout == "vi":
        m.scroll(214, 660, 5)
    sy = SWITCH_Y[layout]
    if not m.yellow(282, sy):
        raise RuntimeError("Create preview switch not found in the expected place (layout %s)" % layout)
    m.click(282, sy)
    if m.yellow(282, sy):
        raise RuntimeError("Create preview is still ON after the click")
    if not wait_yellow(m, 214, 749):
        raise RuntimeError("Start button not found")
    m.click(214, 749); wait(t, "w_after_start")
    jlog(event="pass_submitted", batch=batch_id, stem=name, seconds=round(time.time() - t0, 1))


def main():
    LAL.mkdir(parents=True, exist_ok=True)
    t = dict(DEFAULT_TUNE); t.update(load_json(TUNE, {}))
    if not TUNE.exists() and not DRY:
        json.dump(t, open(TUNE, "w"), indent=1)
    if STOP.exists():
        jlog(event="stopped_by_file"); return
    q = load_json(QUEUE, {"songs": [], "done": []})
    todo = [s for s in q["songs"] if s not in q["done"]][: int(t["batch_size"])]
    if not todo:
        jlog(event="queue_empty"); return
    m = Mac(screen_scale(t))
    m.place_window()
    batch_id = time.strftime("%m%d%H%M")
    jlog(event="batch_start", batch=batch_id, songs=todo, tuning=t)
    already = t.get("already", {})
    for name, tile, layout in PASSES[: int(t["max_passes_per_run"])]:
        if STOP.exists():
            jlog(event="stopped_by_file"); return
        files = [x for x in todo if x not in already.get(name, [])]
        if not files:
            continue
        try:
            stage_batch(files)
            one_pass(m, t, name, tile, layout, batch_id, len(files))
        except Exception as e:
            jlog(event="pass_failed", batch=batch_id, stem=name, error=str(e))
            return
        wait(t, "w_between_passes")
    if int(t["max_passes_per_run"]) < len(PASSES):
        jlog(event="partial_run_not_marked_done", batch=batch_id, songs=todo)
        return
    q["done"] += todo
    if not DRY:
        json.dump(q, open(QUEUE, "w"), indent=1)
        if t.get("already"):
            t.pop("already")
            json.dump(t, open(TUNE, "w"), indent=1)
    jlog(event="batch_submitted", batch=batch_id, songs=todo)


if __name__ == "__main__":
    main()
