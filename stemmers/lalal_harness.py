import json, os, pathlib, subprocess, sys, time

import lalal_driver as D

HB = D.LAL / "harness_heartbeat.json"
HLOG = D.LAL / "harness_log.jsonl"
HOME_YELLOW, PAGE_YELLOW = (87, 501), (342, 501)


class HarnessError(RuntimeError):
    pass


def hlog(**kw):
    kw["t"] = time.strftime("%Y-%m-%d %H:%M:%S %Z")
    try:
        with open(HLOG, "a") as f:
            f.write(json.dumps(kw) + "\n")
    except OSError:
        pass
    print(time.strftime("%a %b %d %H:%M:%S %Z %Y"), "lalal_harness.py", {k: v for k, v in kw.items() if k != "t"}, flush=True)


def beat(step, budget):
    try:
        HB.write_text(json.dumps({"step": step, "started": time.time(), "deadline": time.time() + budget,
                                  "pid": os.getpid(), "t": time.strftime("%H:%M:%S")}))
    except OSError:
        pass


class Harness:
    def __init__(self, tune=None):
        self.t = dict(D.DEFAULT_TUNE)
        self.t.update(D.load_json(D.TUNE, {}))
        if tune:
            self.t.update(tune)
        self.m = D.Mac(D.screen_scale(self.t))

    def step(self, name, act, post, tries=3, budget=60, recover=None):
        """Run act(), then poll post() until it is true or the budget ends. Retry with recover() between tries.
        Every step is logged with its time, so the table of what is slow builds itself."""
        beat(name, budget * tries)
        for n in range(1, tries + 1):
            t0 = time.time()
            err = ""
            try:
                act()
                end = time.time() + budget
                while True:
                    if post():
                        hlog(event="step_ok", step=name, try_=n, secs=round(time.time() - t0, 1))
                        return True
                    if time.time() > end:
                        err = "postcondition not met in %ds" % budget
                        break
                    time.sleep(1)
            except Exception as e:
                err = str(e)[:160]
            hlog(event="step_fail", step=name, try_=n, error=err)
            if n < tries:
                (recover or self.go_home)()
        raise HarnessError("%s failed after %d tries: %s" % (name, tries, err))

    def yellow(self, xy):
        return self.m.yellow(*xy)

    def at_home(self):
        return self.yellow(HOME_YELLOW) and not self.yellow(PAGE_YELLOW)

    def on_file_page(self):
        return self.yellow(PAGE_YELLOW)

    def window(self):
        self.step("window", self.m.place_window, lambda: True, tries=2, budget=5, recover=lambda: time.sleep(2))

    def go_home(self):
        for _ in range(4):
            if self.at_home():
                return True
            if self.on_file_page():
                self.m.click(66, 501)
            else:
                self.m.click(289, 510)
            time.sleep(2)
        return self.at_home()

    def home(self):
        self.step("home", self.go_home, self.at_home, tries=2, budget=10, recover=lambda: time.sleep(3))

    def picker_open(self):
        out = D.osa('tell application "System Events" to tell process "Lalal.ai" to return (count of sheets of window 1) & "," & (count of windows)')
        sheets, wins = [int(x) for x in out.replace(" ", "").split(",")]
        return sheets > 0 or wins > 1

    def open_picker(self):
        self.step("open_picker", lambda: self.m.click(89, 502), self.picker_open, tries=3, budget=8,
                  recover=self.go_home)

    def close_picker(self):
        self.step("close_picker", lambda: D.osa('tell application "System Events" to key code 53'),
                  lambda: not self.picker_open(), tries=2, budget=6, recover=lambda: time.sleep(1))

    def add_files(self, files):
        D.stage_batch(files)
        self.open_picker()
        t = self.t
        self.m.keys("g", "command down, shift down"); time.sleep(t["w_after_goto"])
        self.m.keys("a", "command down"); self.m.type(str(D.BATCH_DIR) + "/"); self.m.ret(); time.sleep(t["w_after_path"])
        self.m.click(160, 569)
        if len(files) > 1:
            self.m.click(160, 569 + round((len(files) - 1) * 9.6), shift=True)
        self.m.ret()
        self.step("file_opened", lambda: None, lambda: not self.picker_open(), tries=1, budget=60)
        self.step("file_page", lambda: None, self.on_file_page, tries=1, budget=60)

    def submit_stem(self, name, tile, layout):
        m, t = self.m, self.t
        self.step("pick_stem", lambda: m.click(*tile), lambda: D.wait_yellow(m, 214, 749, 20), tries=3, budget=30,
                  recover=lambda: m.click(*tile))
        m.click(214, 749); time.sleep(t["w_after_continue"])
        if layout == "vi":
            m.scroll(214, 660, 5)
        sy = D.SWITCH_Y[layout]
        if m.yellow(282, sy):
            m.click(282, sy)
        if m.yellow(282, sy):
            raise HarnessError("Create preview is still ON")
        if not D.wait_yellow(m, 214, 749, 70):
            raise HarnessError("Start button not found")
        m.click(214, 749)
        time.sleep(t["w_after_start"])
        hlog(event="stem_submitted", stem=name)

    def downloaded(self, song):
        d = D.DL / song
        return len(list(d.glob("*.m4a"))) if d.exists() else 0
