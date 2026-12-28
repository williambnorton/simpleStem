import json, os, pathlib, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
os.environ.setdefault("DRV_LALAL", tempfile.mkdtemp())
import lalal_songcheck as S


def fake_song(silent=(), partner_full=True, drop=(), short=()):
    stems = {}
    for s in S.EXPECT["stems"]:
        stems[s] = {"mean_db": -90.0 if s in silent else -25.0, "dur": 200.0}
        stems["no_" + s] = {"mean_db": -14.0 if (s not in silent or partner_full) else -90.0, "dur": 200.0}
    for k in drop:
        stems.pop(k)
    for k in short:
        stems[k]["dur"] = 120.0
    return {"files": len(stems), "stems": stems}


class SongJudge(unittest.TestCase):
    def test_complete(self):
        self.assertEqual(S.judge(fake_song())["status"], "COMPLETE")

    def test_missing_file_is_incomplete(self):
        j = S.judge(fake_song(drop=["no_wind"]))
        self.assertEqual(j["status"], "INCOMPLETE")
        self.assertEqual(j["missing"], ["no_wind"])

    def test_silent_stem_with_full_partner_is_legit(self):
        j = S.judge(fake_song(silent=["strings"]))
        self.assertEqual(j["status"], "COMPLETE")
        self.assertEqual(j["legit_empty"], ["strings"])

    def test_silent_stem_with_silent_partner_is_suspect(self):
        j = S.judge(fake_song(silent=["bass"], partner_full=False))
        self.assertEqual(j["status"], "SUSPECT")

    def test_truncated_file_is_suspect(self):
        j = S.judge(fake_song(short=["drum"]))
        self.assertEqual(j["status"], "SUSPECT")
        self.assertIn("drum", j["short"])

    def test_solo_instrument_track_is_legit(self):
        song = fake_song()
        song["stems"]["no_drum"]["mean_db"] = -90.0
        song["stems"]["drum"]["mean_db"] = -14.0
        self.assertEqual(S.judge(song)["status"], "COMPLETE")

    def test_expected_is_twenty(self):
        self.assertEqual(len(S.expected_keys()), S.EXPECT["files_per_song"])


class Manifest(unittest.TestCase):
    def test_substems_have_a_reason(self):
        for k, v in S.EXPECT["substems"].items():
            self.assertTrue(v, k)


class DriverDry(unittest.TestCase):
    def test_driver_compiles_and_dry_runs(self):
        import subprocess
        r = subprocess.run([sys.executable, str(HERE.parent / "lalal_driver.py"), "--dry-run"],
                           capture_output=True, text=True, env=dict(os.environ))
        self.assertEqual(r.returncode, 0, r.stderr[-400:])


if __name__ == "__main__":
    unittest.main(verbosity=2)
