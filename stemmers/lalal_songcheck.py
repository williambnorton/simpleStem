import json, pathlib, re, subprocess

HERE = pathlib.Path(__file__).resolve().parent
EXPECT = json.load(open(HERE / "tests" / "expected_stems.json"))
STEM_RE = re.compile(r"_((?:no_)?(?:%s))_split_by_lalalai\.m4a$" % "|".join(EXPECT["stems"]))


def expected_keys():
    return set(EXPECT["stems"]) | {"no_" + s for s in EXPECT["stems"]}


def level(path):
    r = subprocess.run(["ffmpeg", "-nostdin", "-i", str(path), "-ac", "1", "-ar", "8000", "-af", "volumedetect", "-f", "null", "-"],
                       capture_output=True, text=True)
    m = re.search(r"mean_volume: (-?[\d.]+|-inf) dB", r.stderr)
    d = re.search(r"Duration: (\d+):(\d+):([\d.]+)", r.stderr)
    mean = -99.0 if (m is None or m.group(1) == "-inf") else float(m.group(1))
    dur = int(d.group(1)) * 3600 + int(d.group(2)) * 60 + float(d.group(3)) if d else 0.0
    return mean, dur


def report(song_dir):
    rows = {}
    for f in sorted(pathlib.Path(song_dir).glob("*.m4a")):
        m = STEM_RE.search(f.name)
        if m:
            mean, dur = level(f)
            rows[m.group(1)] = {"mean_db": mean, "dur": dur}
    return {"files": len(rows), "stems": rows}


def judge(rep):
    """COMPLETE: 20 files, every silent stem explained by its no_ partner carrying the full mix.
    INCOMPLETE: files missing. SUSPECT: a silent file nothing explains (failed or truncated download)."""
    stems = rep["stems"]
    missing = sorted(expected_keys() - set(stems))
    out = {"missing": missing, "legit_empty": [], "suspect": [], "short": []}
    if missing:
        out["status"] = "INCOMPLETE"
        return out
    thr, margin = EXPECT["empty_below_db"], EXPECT["legit_empty_margin_db"]
    mix = max(stems["no_" + s]["mean_db"] for s in EXPECT["stems"])
    for s in EXPECT["stems"]:
        a, b = stems[s]["mean_db"], stems["no_" + s]["mean_db"]
        if a <= thr:
            (out["legit_empty"] if b >= mix - margin else out["suspect"]).append(s)
        if b <= thr:
            (out["legit_empty"] if a >= mix - margin else out["suspect"]).append("no_" + s)
    durs = sorted(v.get("dur", 0) for v in stems.values() if v.get("dur"))
    if durs:
        med = durs[len(durs) // 2]
        out["short"] = sorted(k for k, v in stems.items() if v.get("dur") and v["dur"] < med * 0.97)
    out["status"] = "SUSPECT" if (out["suspect"] or out["short"]) else "COMPLETE"
    return out
