import json, os, pathlib, subprocess, sys, time

HERE = pathlib.Path(__file__).resolve().parent
LAL = pathlib.Path(os.environ.get("DRV_LALAL", pathlib.Path.home() / "ClaudeDrive/simpleStem/STEMMERS/lalal"))
RESULTS, BEAT = LAL / "suite_results.jsonl", LAL / "suite_heartbeat.json"
# order matters: each layer runs only if the layer under it passed
LAYERS = [("offline logic", "test_offline test_loop_logic", 60, False),
          ("harness primitives (live)", "test_live", 600, True),
          ("every song has all stems", "test_songs", 400, False)]


def run(name, mods, limit, live):
    env = dict(os.environ)
    if "--goal" in sys.argv:
        env["GOAL"] = "1"
    if live and "--submit" in sys.argv:
        env["LIVE_SUBMIT"] = "1"
    t0 = time.time()
    p = subprocess.Popen([sys.executable, "-m", "unittest", "-v"] + mods.split(), cwd=HERE, env=env,
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    out = []
    while p.poll() is None:
        if time.time() - t0 > limit:
            p.kill()
            out.append("STALL: killed after %ds" % limit)
            break
        BEAT.write_text(json.dumps({"layer": name, "secs": round(time.time() - t0), "t": time.strftime("%H:%M:%S")}))
        time.sleep(2)
    text = p.stdout.read()
    code = "STALL" if out else ("PASS" if p.returncode == 0 else "FAIL")
    if "skipped" in text and code == "PASS":
        code = "PASS (some skipped)"
    row = {"t": time.strftime("%Y-%m-%d %H:%M:%S %Z"), "layer": name, "result": code, "secs": round(time.time() - t0, 1),
           "tail": [l for l in text.splitlines() if "getdata" not in l and "n = sum" not in l][-8:]}
    try:
        with open(RESULTS, "a") as f:
            f.write(json.dumps(row) + "\n")
    except OSError:
        pass
    print(time.strftime("%a %b %d %H:%M:%S %Z %Y"), "run_suite.py", name, "->", code, "in", row["secs"], "s", flush=True)
    for l in row["tail"][-6:]:
        print("    ", l)
    return code.startswith("PASS")


def main():
    skip_live = "--no-live" in sys.argv
    for name, mods, limit, live in LAYERS:
        if live and skip_live:
            print("skipping", name)
            continue
        if not run(name, mods, limit, live):
            print("stopped: fix the layer above before trusting the one below it")
            return 1
    return 0


sys.exit(main())
