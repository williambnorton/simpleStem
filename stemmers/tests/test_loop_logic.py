import json, os, pathlib, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
tmp = tempfile.mkdtemp()
os.environ["DRV_LALAL"] = tmp
os.environ["DRV_DL"] = tmp
import lalal_loop as L


def write_log(rows):
    with open(L.LOG, "w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")


class ResumePlan(unittest.TestCase):
    def test_partial_batch_lists_submitted_stems(self):
        write_log([
            {"event": "batch_start", "batch": "b1", "songs": ["a", "b"], "t": "x"},
            {"event": "pass_submitted", "batch": "b1", "stem": "vocal_instrumental"},
            {"event": "pass_submitted", "batch": "b1", "stem": "drums"},
            {"event": "pass_failed", "batch": "b1", "stem": "bass", "error": "boom"},
        ])
        b = L.last_batch()
        self.assertEqual(b["stems"], ["vocal_instrumental", "drums"])
        self.assertFalse(b["complete"])
        self.assertEqual(b["passes"], 2)

    def test_zero_pass_batch_is_not_resumable(self):
        write_log([{"event": "batch_start", "batch": "b2", "songs": ["a"], "t": "x"},
                   {"event": "pass_failed", "batch": "b2", "stem": "vocal_instrumental", "error": "no button"}])
        self.assertEqual(L.last_batch()["passes"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
