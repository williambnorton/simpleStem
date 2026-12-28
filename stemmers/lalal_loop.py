import json, os, pathlib, subprocess, sys, time

HOME = pathlib.Path.home()
HERE = pathlib.Path(__file__).resolve().parent
LAL = pathlib.Path(os.environ.get("DRV_LALAL", HOME / "ClaudeDrive/simpleStem/STEMMERS/lalal"))
DL = pathlib.Path(os.environ.get("DRV_DL", HOME / "Downloads/Lalal.ai"))
LOG, TUNE, STATE, METRICS = LAL / "driver_log.jsonl", LAL / "driver_tuning.json", LAL / "loop_state.json", LAL / "loop_metrics.jsonl"
STOP = LAL / "driver_STOP"
ONCE = "--once" in sys.argv
POLL = 300
FILES_PER_SONG = 20


def now():
    return time.strftime("%a %b %d %H:%M:%S %Z %Y")


def say(msg):
    print(now(), "lalal_loop.py", msg, flush=True)


def jread(p, default):
    try:
        return json.load(open(p))
    except Exception:
        return default


def events():
    out = []
    try:
        for line in open(LOG):
            try:
                out.append(json.loads(line))
            except Exception:
                pass
    except Exception:
        pass
    return out


def count_files(song):
    d = DL / (song + "_SOURCE")
    return min(FILES_PER_SONG, len(list(d.glob("*.m4a")))) if d.exists() else 0


def last_batch():
    ev = events()
    for i in range(len(ev) - 1, -1, -1):
        if ev[i].get("event") == "batch_start":
            bid = ev[i]["batch"]
            rest = [e for e in ev[i:] if e.get("batch") == bid]
            submitted = [e for e in rest if e["event"] == "pass_submitted"]
            done = any(e["event"] == "batch_submitted" for e in rest)
            failed = [e for e in rest if e["event"] == "pass_failed"]
            return {"id": bid, "songs": ev[i]["songs"], "start": ev[i]["t"], "passes": len(submitted),
                    "complete": done, "failed": failed, "stems": [e["stem"] for e in submitted]}
    return None


def idle_secs():
    try:
        out = subprocess.run(["ioreg", "-c", "IOHIDSystem"], capture_output=True, text=True).stdout
        for line in out.splitlines():
            if "HIDIdleTime" in line:
                return int(line.split("=")[-1]) / 1e9
    except Exception:
        pass
    return 0.0


def screen_locked():
    try:
        import Quartz as Q
        return bool(Q.CGSessionCopyCurrentDictionary().get("CGSSessionScreenIsLocked", 0))
    except Exception:
        return True


def app_running():
    return subprocess.run(["pgrep", "-x", "lalalai"], capture_output=True).returncode == 0


def save(state, note, **kw):
    d = {"updated": now(), "state": state, "note": note}
    d.update(kw)
    try:
        json.dump(d, open(STATE, "w"), indent=1)
    except Exception:
        pass
    say("%s: %s" % (state, note))


def record_metrics(b):
    seen = {e.get("batch") for e in (json.loads(l) for l in open(METRICS))} if METRICS.exists() else set()
    if b["id"] in seen:
        return
    mt = []
    for s in b["songs"]:
        d = DL / (s + "_SOURCE")
        mt += [f.stat().st_mtime for f in d.glob("*.m4a")]
    if not mt:
        return
    t0 = time.mktime(time.strptime(b["start"][:19], "%Y-%m-%d %H:%M:%S"))
    hours = (max(mt) - t0) / 3600.0
    row = {"batch": b["id"], "songs": len(b["songs"]), "hours": round(hours, 2),
           "hours_per_song": round(hours / len(b["songs"]), 2), "recorded": now()}
    with open(METRICS, "a") as f:
        f.write(json.dumps(row) + "\n")
    say("batch landed: %s" % row)


def speak(text):
    try:
        subprocess.Popen(["say", text])
    except OSError:
        pass


def notify(text):
    say("NOTICE: " + text)
    try:
        speak(text)
        subprocess.run(["osascript", "-e", 'display notification "%s" with title "LALAL loop"' % text.replace('"', "")], timeout=10)
    except Exception:
        pass


def countdown(tune):
    n = int(tune.get("countdown_secs", 60))
    notify("Taking control of the Mac in %d seconds. Please step away and keep your hands off." % n)
    t = n
    while t > 0:
        if STOP.exists():
            return
        if t in (30, 10):
            say("taking control in %d" % t)
            speak("Taking control in %d seconds" % t)
        if t <= 4:
            say("taking control in %d" % t)
            speak(str(t))
        time.sleep(1)
        t -= 1
    say("taking control now")


def step(tune):
    if STOP.exists():
        return save("stopped", "driver_STOP file present")
    b = last_batch()
    if b and (not b["complete"]) and b["passes"] > 0:
        key = "resumes_" + b["id"]
        RES = LAL / "loop_resumes.json"
        counts = jread(RES, {})
        n = int(counts.get(key, 0)) + 1
        if n > 2:
            return save("needs_human", "batch %s stopped after %d passes and two resumes also failed: %s" % (b["id"], b["passes"], [f.get("error") for f in b["failed"]]))
        t = jread(TUNE, {})
        t["already"] = {st: b["songs"] for st in b["stems"]}
        try:
            json.dump(t, open(TUNE, "w"), indent=1)
        except OSError:
            return save("needs_human", "could not write the resume list to driver_tuning.json")
        counts[key] = n
        try:
            json.dump(counts, open(RES, "w"))
        except OSError:
            pass
        save("resuming", "batch %s stopped after %d passes, resuming the other stems (resume %d of 2)" % (b["id"], b["passes"], n))
    if b and b["complete"]:
        have = sum(count_files(s) for s in b["songs"])
        need = FILES_PER_SONG * len(b["songs"])
        left = need - have
        if left == 0:
            record_metrics(b)
        if left > int(tune.get("refill_below", 30)):
            return save("waiting", "batch %s has %d of %d files still to arrive, refill threshold %s" % (b["id"], left, need, tune.get("refill_below", 30)), remaining=left)
    q = jread(LAL / "driver_queue.json", {"songs": [], "done": []})
    todo = [s for s in q["songs"] if s not in q["done"]]
    if not todo:
        return save("finished", "driver queue is empty")
    if not app_running():
        return save("blocked", "LALAL app is not running")
    if screen_locked():
        return save("blocked", "screen is locked")
    countdown(tune)
    idle = idle_secs()
    for _ in range(24):
        if idle >= int(tune.get("idle_secs", 5)):
            break
        time.sleep(5)
        idle = idle_secs()
    else:
        notify("Still waiting for you to let go of the Mac. Next try in five minutes.")
        return save("blocked", "Mac still in use after the countdown (idle %d s, need %s)" % (idle, tune.get("idle_secs", 5)))
    save("submitting", "starting driver for the next batch, %d songs left" % len(todo))
    t0 = time.time()
    r = subprocess.run([sys.executable, str(HERE / "lalal_driver.py")], capture_output=True, text=True, timeout=45 * 60)
    try:
        (LAL / "loop_driver_last.txt").write_text("exit %s\n--- stdout ---\n%s\n--- stderr ---\n%s\n" % (r.returncode, r.stdout[-3000:], r.stderr[-3000:]))
    except Exception:
        pass
    nb = last_batch()
    if nb and nb["id"] != (b or {}).get("id") and nb["complete"]:
        notify("Done. All ten passes are submitted and LALAL is processing. The Mac is yours.")
        return save("submitted", "batch %s submitted in %d s" % (nb["id"], time.time() - t0), batch=nb["id"])
    passes = nb["passes"] if nb and nb["id"] != (b or {}).get("id") else 0
    notify("The driver stopped early. The Mac is yours. Claude is looking at it.")
    if passes == 0:
        n = int(jread(STATE, {}).get("zero_fails", 0)) + 1
        if n >= 3:
            return save("needs_human", "three runs failed before any pass was submitted: %s" % ((r.stderr.strip().splitlines() or r.stdout.strip().splitlines() or [""])[-1][:200]), zero_fails=n)
        save("retry_later", "run failed before any submission (%d of 3)" % n, zero_fails=n)
        time.sleep(900)
        return
    return save("needs_human", "run stopped after %d passes. Check driver_log.jsonl. Not resubmitting." % passes)


def main():
    while True:
        tune = jread(TUNE, {})
        try:
            step(tune)
        except Exception as e:
            save("error", repr(e)[:200])
        if ONCE:
            return
        time.sleep(POLL)


if __name__ == "__main__":
    main()
