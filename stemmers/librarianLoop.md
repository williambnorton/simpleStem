# librarianLoop.md: the self-running LALAL loop on the Librarian

For anyone (Bill, or a Claude session) who needs to keep the LALAL free queue fed on the Librarian (Mac mini). This is the
unattended version of `librarianRun.md`. Read `lalalAppRun.md` for the app itself.

## The parts

| Part | File | Where it runs | Job |
|---|---|---|---|
| Driver | `lalal_driver.py` | started by the loop | Submits one batch to the LALAL desktop app: ten passes per song, one stem each. |
| Loop | `lalal_loop.py` | an iTerm tab on the Librarian | Polls every 5 minutes. When the batch is nearly done it counts down by voice, takes the Mac, runs the driver, hands the Mac back. |
| Filer | `autopilot.py` | login service `com.mark5.autopilot` | Files each finished download (exactly 20 files) with `lalal.py --from-dir`, then `adopt.py --bank`. A song counts as filed when `STEMS/<song>/lalal_bank.json` exists. |
| Status | `lalal_progress.py` | by hand | Prints songs, stems, batch, action, clock and a STUCK? line, and writes `STEMMERS/lalal/progress.txt`. |
| Checks | `lalal_harness.py`, `lalal_songcheck.py`, `lalal_eval.py`, `tests/` | by hand | Primitives, per-song check, and the suites. |

Tuning lives in Drive, not in git: `STEMMERS/lalal/driver_tuning.json`. Since 2026-12-28 `batch_size` is 10 songs and
`refill_below` is 60 files (it was 4 and 20). The old file is kept as `driver_tuning.json.before_0628`.

## Rules the loop keeps

- Free low-priority queue only. Balance must be 0 m 0 s. No paid minutes.
- Never press Delete in the app. Never sign in or out. Create preview stays OFF.
- It acts only when the screen is unlocked and the Mac has been idle for 5 seconds, after a 60 second spoken countdown.
- No Demucs and no Logic on the Librarian.

## Keeping the Mac awake

The loop cannot work a locked screen. The Librarian must not lock from idleness. Run this in a spare iTerm tab after the
loop starts (it attaches to the loop and ends with it):

```
LOOPPID=$(pgrep -f "python.*lalal_loop.py" | head -1)
nohup caffeinate -dimsu -w "$LOOPPID" > /dev/null 2>&1 &
pmset -g assertions | grep -i caffeinate
```

Run it again whenever the loop is restarted. Do not press Ctrl-C in the loop tab.

## What went wrong, and what it taught

- **Locked screen, 25 hours (Dec 26 to 27) and 10 hours (Dec 28).** The loop reports "blocked: screen is locked" and
  waits. With only 4 songs queued, LALAL ran dry. Fix: bigger batches, earlier refill, `caffeinate`.
- **Ctrl-C in the loop tab** stopped the loop for hours. It is a plain process in a tab, so a stray key ends it.
- **Filer dead for two days (Dec 25 to 27).** A Drive file (`autopilot_state.json`, later `library_run.log`,
  `autopilot.log`, `lalal_heartbeat.html`) became unreadable and unwritable ("Resource deadlock avoided", errno 11). The
  filer wrote its state without a guard and crashed on every start. Renaming the stuck file aside (`mv`, nothing deleted)
  let it recreate a fresh one. Proposed fix, not yet made: catch OSError on every Drive write in `autopilot.py`.
- **STUCK? says "no" while stuck.** `lalal_progress.py` only flags 3 hours without a new stem file. It does not look at a
  stale loop state, a blocked loop, or a filer whose log has not moved. Proposed fix, not yet made.
- **One song fails to file:** Bruce_Springsteen_-_Dancing_In_the_Dark_Official_Video_Bruce_Springsteen, "Error opening
  input files: Invalid data". One of its 20 files is damaged. The filer stops after 3 tries.
- **Results expire** on LALAL's side after about a day. A batch that finishes while nothing is filing, or a song whose
  files were never all downloaded, needs a resubmission.
- **The free queue sets the pace:** about 16 stem files an hour, about 1.2 hours per song. The only lever is never
  letting the queue run empty.

## Reading the status

```
cd ~/simpleStem-code/stemmers
~/.venvs/mark5/bin/python3 lalal_progress.py
```

If the loop line says "blocked", the screen is locked or the app is not running. If it says "needs_human", the driver
failed twice on a batch; read `STEMMERS/lalal/driver_log.jsonl`. If `autopilot_state.json` is older than 30 minutes the
filer is down: `launchctl print gui/$(id -u)/com.mark5.autopilot`, and `tail ~/autopilot.out` on the Librarian.

## Not done yet

The extra stems (lead and back vocals, de-echo, voice and noise, clear cut) need screens of the app's extra-stem options
and a change to the 20-file rule and the silence scan. Resubmission of the songs whose results expired (Black_Water,
Everybody_Wants_To_Rule_The_World, American_Pie, and the early partial banks) waits for Bill's yes.
