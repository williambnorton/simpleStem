import os, pathlib, subprocess, sys, time, unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import lalal_driver as D
import lalal_harness as H

SUBMIT = os.environ.get("LIVE_SUBMIT") == "1"


class HarnessPrimitives(unittest.TestCase):
    """Run on the Librarian with LALAL open and the Mac untouched. Free queue only, no minutes spent.
    Each test leaves the app on its home screen so the next one starts from a known state."""

    @classmethod
    def setUpClass(cls):
        busy = subprocess.run(["pgrep", "-f", "lalal_driver.py"], capture_output=True, text=True).stdout.strip()
        if busy:
            raise unittest.SkipTest("lalal_driver.py is running (pid %s), stop it first" % busy)
        cls.h = H.Harness()

    def test_1_window_is_narrow_layout(self):
        self.h.window()

    def test_2_home_from_anywhere(self):
        self.h.window()
        self.h.home()
        self.assertTrue(self.h.at_home())

    def test_3_picker_opens_and_closes(self):
        self.h.window(); self.h.home()
        self.h.open_picker()
        self.assertTrue(self.h.picker_open())
        self.h.close_picker()
        self.assertFalse(self.h.picker_open())
        self.h.home()

    def test_4_home_recovers_from_file_page(self):
        if not self.h.on_file_page():
            self.skipTest("app is not on a file page right now, nothing to recover from")
        self.h.home()
        self.assertTrue(self.h.at_home())

    @unittest.skipUnless(SUBMIT, "set LIVE_SUBMIT=1 to submit one real free-queue pass")
    def test_5_canary_submit_one_pass(self):
        q = D.load_json(D.QUEUE, {"songs": []})
        song = q["songs"][-1]
        self.h.window(); self.h.home()
        self.h.add_files([song])
        self.h.submit_stem("vocal_instrumental", D.PASSES[0][1], D.PASSES[0][2])
        self.h.home()
        pathlib.Path(D.LAL / "canary.txt").write_text(song)


if __name__ == "__main__":
    unittest.main(verbosity=2)
