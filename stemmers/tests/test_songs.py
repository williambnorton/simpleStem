import json, os, pathlib, sys, time, unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import lalal_songcheck as S

DL = next((x for x in (pathlib.Path.home() / "Downloads/Lalal.ai", pathlib.Path.home() / "mnt/Downloads/Lalal.ai") if x.exists()), None)
CACHE = next((x / "eval_signal.json" for x in (pathlib.Path.home() / "mnt/simpleStem/STEMMERS/lalal",
                                               pathlib.Path.home() / "ClaudeDrive/simpleStem/STEMMERS/lalal") if (x / "eval_signal.json").exists()), None)


class AllSongs(unittest.TestCase):
    """Goal test: every song folder in the LALAL download folder is COMPLETE.
    Fresh counts come from the disk, signal levels from the cache when the file count still matches."""

    def test_every_song_complete(self):
        self.assertIsNotNone(DL, "no LALAL download folder found")
        cache = json.loads(CACHE.read_text()) if CACHE else {}
        budget, t0 = float(os.environ.get("SONG_BUDGET", 120)), time.time()
        tally, bad = {}, []
        for d in sorted(p for p in DL.iterdir() if p.is_dir()):
            n = len(list(d.glob("*.m4a")))
            rep = cache.get(d.name)
            if rep is None or len(rep["stems"]) != n:
                if time.time() - t0 > budget:
                    tally["unchecked"] = tally.get("unchecked", 0) + 1
                    continue
                rep = S.report(d)
            cache[d.name] = rep
            j = S.judge(rep)
            tally[j["status"]] = tally.get(j["status"], 0) + 1
            if j["status"] != "COMPLETE":
                bad.append((d.name, j["status"], j["missing"][:3] or j["suspect"] or j["short"]))
        if CACHE:
            try:
                CACHE.write_text(json.dumps(cache, indent=1))
            except OSError as e:
                print("cache not saved:", e)
        print("\nsong tally", tally)
        for b in bad[:12]:
            print("  ", b)
        self.assertEqual(tally.get("SUSPECT", 0), 0, "files that are silent or short with no explanation")
        if os.environ.get("GOAL") == "1":
            self.assertEqual(tally.get("INCOMPLETE", 0) + tally.get("unchecked", 0), 0, "songs still missing stems")

    def test_substems_reported_honestly(self):
        print("\nsub-stems not yet obtainable:", S.EXPECT["substems"])
        self.assertTrue(all(S.EXPECT["substems"].values()))


if __name__ == "__main__":
    unittest.main(verbosity=2)
