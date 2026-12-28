import json, os, pathlib, time

H = pathlib.Path.home()
LAL = next(x for x in (H / "mnt/simpleStem/STEMMERS/lalal", H / "ClaudeDrive/simpleStem/STEMMERS/lalal") if x.exists())
STEMS = next(x for x in (H / "mnt/simpleStem/STEMS", H / "ClaudeDrive/simpleStem/STEMS") if x.exists())
DL = next(x for x in (H / "Downloads/Lalal.ai", H / "mnt/Downloads/Lalal.ai") if x.exists())
PER_SONG, PASSES = 20, 10


def jread(p, d):
    try:
        return json.load(open(p))
    except Exception:
        return d


def ago(sec):
    sec = int(sec)
    return "%dh %02dm" % (sec // 3600, sec % 3600 // 60) if sec >= 3600 else "%d min" % (sec // 60)


def events():
    out = []
    try:
        for line in open(LAL / "driver_log.jsonl"):
            try:
                out.append(json.loads(line))
            except Exception:
                pass
    except OSError:
        pass
    return out


def main():
    now = time.time()
    q = jread(LAL / "driver_queue.json", {"songs": [], "done": []})
    total = sum(1 for d in STEMS.iterdir() if d.is_dir() and (d / "metadata.json").exists())
    folders = [d for d in DL.iterdir() if d.is_dir()]
    files = {d.name: len(list(d.glob("*.m4a"))) for d in folders}
    filed_names = {p.parent.name for p in STEMS.glob("*/lalal_bank.json")}
    full_names = {k[:-7] if k.endswith("_SOURCE") else k for k, n in files.items() if n >= PER_SONG}
    filed = len(filed_names)
    full = len(filed_names | full_names)
    got = PER_SONG * len(filed_names) + sum(min(n, PER_SONG) for k, n in files.items() if (k[:-7] if k.endswith("_SOURCE") else k) not in filed_names)
    newest = max([f.stat().st_mtime for d in folders for f in d.glob("*.m4a")] or [0])
    ev = events()
    b = None
    for i in range(len(ev) - 1, -1, -1):
        if ev[i].get("event") == "batch_start":
            bid = ev[i]["batch"]
            rest = [e for e in ev[i:] if e.get("batch") == bid]
            b = {"id": bid, "songs": ev[i]["songs"], "subs": [e["stem"] for e in rest if e["event"] == "pass_submitted"],
                 "done": any(e["event"] == "batch_submitted" for e in rest), "fail": [e for e in rest if e["event"] == "pass_failed"],
                 "t": ev[i]["t"]}
            break
    ls = jread(LAL / "loop_state.json", {})
    lines = [time.strftime("%a %b %d %H:%M:%S %Z %Y") + "  LALAL progress"]
    lines.append("SONGS   %d of %d have all 20 LALAL stems (%.1f%%): %d filed in the library, %d downloaded and waiting to be filed" % (full, total, 100.0 * full / max(total, 1), filed, len(full_names - filed_names)))
    lines.append("STEMS   %d of %d stem files downloaded (%.1f%%)" % (got, total * PER_SONG, 100.0 * got / max(total * PER_SONG, 1)))
    if b:
        have = sum(min(files.get(s + "_SOURCE", 0), PER_SONG) for s in b["songs"])
        lines.append("BATCH   %s  %s,  files back %d of %d,  songs %s" % (
            b["id"], "all 10 passes submitted" if b["done"] else "passes submitted %d of 10" % len(b["subs"]), have, PER_SONG * len(b["songs"]), len(b["songs"])))
        for s in b["songs"]:
            lines.append("          %2d/20  %s" % (min(files.get(s + "_SOURCE", 0), PER_SONG), s[:60]))
        if b["fail"]:
            lines.append("          last failure: %s at %s (%s)" % (b["fail"][-1].get("stem"), b["fail"][-1]["t"][11:19], b["fail"][-1].get("error", "")[:70]))
    lines.append("ACTION  loop state: %s, %s" % (ls.get("state", "?"), ls.get("note", "")[:120]))
    la = jread(LAL / "loop_state.json", {}).get("updated", "")
    lines.append("CLOCK   newest stem file %s ago; loop state written: %s" % (ago(now - newest) if newest else "never", la))
    stuck = []
    if ls.get("state") == "needs_human":
        stuck.append("loop is waiting for a human")
    if b and not b["done"] and ls.get("state") == "submitting" and now - os.path.getmtime(LAL / "driver_log.jsonl") > 600:
        stuck.append("driver has logged nothing for %s while submitting" % ago(now - os.path.getmtime(LAL / "driver_log.jsonl")))
    if newest and now - newest > 3 * 3600 and ls.get("state") == "waiting":
        stuck.append("no new stem file for %s" % ago(now - newest))
    lines.append("STUCK?  " + ("YES: " + "; ".join(stuck) if stuck else "no"))
    out = "\n".join(lines)
    print(out)
    try:
        (LAL / "progress.txt").write_text(out + "\n")
    except OSError:
        pass


main()
