import json, os, re, subprocess, sys, time
from pathlib import Path

HOME = Path(os.path.expanduser("~"))
DL = next(x for x in (HOME / "Downloads" / "Lalal.ai", HOME / "mnt" / "Downloads" / "Lalal.ai") if x.exists())
OUT = next(x for x in (HOME / "mnt" / "simpleStem" / "STEMMERS" / "lalal", HOME / "ClaudeDrive" / "simpleStem" / "STEMMERS" / "lalal") if x.exists())
EMPTY_DB = -55.0
STEM_RE = re.compile(r"_((?:no_)?(?:vocals|drum|bass|guitar|electric_guitar|acoustic_guitar|piano|synthesizer|strings|wind))_split_by_lalalai\.m4a$")


def level(path):
    r = subprocess.run(["ffmpeg", "-nostdin", "-i", str(path), "-ac", "1", "-ar", "8000", "-af", "volumedetect", "-f", "null", "-"],
                       capture_output=True, text=True)
    mean = re.search(r"mean_volume: (-?[\d.]+|-inf) dB", r.stderr)
    peak = re.search(r"max_volume: (-?[\d.]+|-inf) dB", r.stderr)
    f = lambda m: -99.0 if (m is None or m.group(1) == "-inf") else float(m.group(1))
    return f(mean), f(peak)


def song_report(d):
    files = sorted(d.glob("*.m4a"))
    stems = {}
    for f in files:
        m = STEM_RE.search(f.name)
        if m:
            stems[m.group(1)] = f
    rows = {}
    for k, f in stems.items():
        mean, peak = level(f)
        rows[k] = {"mean_db": mean, "peak_db": peak, "signal": mean > EMPTY_DB, "mtime": int(f.stat().st_mtime)}
    times = sorted(v["mtime"] for v in rows.values())
    return {"files": len(files), "stems": rows,
            "empty": sorted(k for k, v in rows.items() if not v["signal"]),
            "first": times[0] if times else None, "last": times[-1] if times else None}


def main():
    only = [a for a in sys.argv[1:] if not a.startswith("--")]
    budget = 140
    for a in sys.argv[1:]:
        if a.startswith("--budget="):
            budget = int(a.split("=")[1])
    cache = OUT / "eval_signal.json"
    rep = json.loads(cache.read_text()) if cache.exists() else {}
    songs = [d for d in sorted(DL.iterdir()) if d.is_dir()]
    if only:
        songs = [d for d in songs if any(o in d.name for o in only)]
    todo = [d for d in songs if d.name not in rep or len(rep[d.name]["stems"]) < 20 and len(list(d.glob("*.m4a"))) != len(rep[d.name]["stems"])]
    t0 = time.time()
    from concurrent.futures import ThreadPoolExecutor
    done = 0
    with ThreadPoolExecutor(max_workers=6) as ex:
        for i in range(0, len(todo), 6):
            if time.time() - t0 > budget:
                break
            chunk = todo[i:i + 6]
            for d, r in zip(chunk, ex.map(song_report, chunk)):
                rep[d.name] = r
                done += 1
            cache.write_text(json.dumps(rep, indent=1))
    print(time.strftime("%a %b %d %H:%M:%S %Z %Y"), "lalal_eval.py progress: scanned %d this call, %d of %d songs have a result, %d left" % (done, sum(1 for d in songs if d.name in rep), len(songs), len(todo) - done))
    full = [k for k, v in rep.items() if v["files"] == 20]
    bad = {k: v["empty"] for k, v in rep.items() if v["files"] == 20 and v["empty"]}
    counts = {}
    for k, e in bad.items():
        for st in e:
            counts[st] = counts.get(st, 0) + 1
    print("complete (20 files)", len(full), "with at least one empty stem", len(bad))
    print("empty stem counts", counts)


main()
