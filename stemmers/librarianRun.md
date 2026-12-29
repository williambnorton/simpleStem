# librarianRun.md — the whole library through LALAL.AI, one song after another, on the Librarian

For a Claude session on the Librarian (Mac mini) that can run commands and work apps in the background (computer use).
Bill, 2026-12-11: "Your goal is to have Logic and LALA stems for every song in the song list. I want to see faders only for
stems that have signal ... I do not want to give up Performer for weeks ... Is this something Librarian can do?" and
"download and run the LALA desktop app for my account and take over the machine to stem the library as needed."

Read `stemmers/lalalAppRun.md` first (the app, the screen, the paths) and `stemmers/README.md`. This file changes its rules
only where it says so.

## The goal

Every song in the library has, in its own folder `STEMS/<song>/`, Logic's six stems (already there) **and** LALAL.AI's:
its own six (kept as `STEMMERS/lalal/<song>/`, shown as the LALAL box under each strip) and up to five extras
(`extra_synthesizer`, `extra_strings`, `extra_wind`, `extra_electric_guitar`, `extra_acoustic_guitar`), with `lalal_bank.json`
beside them. Mark5 shows the extras row: the six with the strongest signal, the rest greyed. Order: the band's song list
first (readiness InTheCan, Rehearse, Rehearsal, TBD), then the rest. `python3 stemmers/lalal_order.py` prints the songs
still to do, in that order, and leaves out the done ones (add `--all` to see every song).

## What is allowed (this replaces rules 1, 3 and 7 of lalalAppRun.md for this run)

- **No paid minutes.** Before every song, read "Your Balance" in the app. It must say 0 m 0 s: at 0 the app still works, on
  LALAL's free low-priority queue. If it says anything else (a new month brings Fast minutes back), **stop** and tell Bill.
- **Candidate sets and `adopt.py --bank` are allowed for every song** (Bill's goal above). They copy LALAL's extras and the
  other stemmer's six beside the stems and write `lalal_bank.json`; they change no stem a song plays. **Never** run
  `adopt.py` with a stemmer and stems (that switches what a song plays) unless Bill names the song and the stems.
- **Up to three songs in flight.** The free queue is slow (a song's twenty files take about two hours), so submit the next
  song while the earlier ones wait. Never more than three at once.
- Everything else of lalalAppRun.md holds: never press Delete in the app, never sign in or out, never buy or upgrade, never
  play a sound, never type a key or password, take a new picture after every click and stop if it is not what you expect.
  Work with the `app_` tools; use the whole screen only for the file picker, then release it.

## One song (ten stems, one pass each)

1. Pick the next song of `lalal_order.py` that is not in flight. Source file: `~/.bt-cache/SONG_SOURCES/<song>_SOURCE.m4a`.
2. In the app: Add Files, choose the file. The "1 file selected" window has the stem tiles. Pick **Vocal & Instrumental**,
   Continue. In Split Settings turn **Create preview OFF** (check it in a zoomed picture every time; on, it only makes a
   free preview and nothing downloads), then Start Processing.
3. For each further stem click the song's row, then "Select Stem" (yellow, top right), pick the tile, Continue, turn
   Create preview OFF, Start Processing. In this order: Drums, Bass, Guitars, Piano, Synthesizer, Strings, Wind,
   Electric Guitar, Acoustic Guitar. Ten passes in all. (Do not choose Voice & Noise.) The tiles sit in two columns; the
   first rows are Drums and Bass, Guitars and Acoustic, Electric and Piano, Synthesizer and Strings, Wind. Look; do not
   trust this list over the picture.
4. The app downloads each finished stem by itself into `~/Downloads/Lalal.ai/<first 52 characters of the file name>/`
   as `<name>_<stem>_split_by_lalalai.m4a` plus a `_no_` file. **A song is complete at 20 files** (ten stems, plain and
   `_no_`). Look at the count about every 20 minutes, not oftener.
5. When complete, file it (the Drive folder is `~/ClaudeDrive/simpleStem`):
   ```
   cd ~/simpleStem-code
   python3 stemmers/lalal.py "<song>" --from-dir "$HOME/Downloads/Lalal.ai/<name>" --root ~/ClaudeDrive/simpleStem --cache ~/.bt-cache/STEMS
   python3 stemmers/adopt.py "<song>" --bank
   ```
   (use `~/.venvs/mark5/bin/python` if `python3` lacks numpy). Good: six lines "+0.00 ms against the stem in use" (within
   1 ms), one line per extra ("kept as extra_..." or "silent, left out"), "candidate set written", then "lower bank: ...".
   A line starting STOPPED is given to Bill as it is; the usual cause is the wrong song's files.
6. Add one line to `~/ClaudeDrive/simpleStem/STEMMERS/lalal/library_run.log`: date and time, song, files counted, extras kept.

## Where the run starts: three songs left half done by hand

- **Carry on Wayward Son (Kansas):** all twenty files are in `~/Downloads/Lalal.ai/Carry_on_Wayward_Son_Kansas_SOURCE/`. Only step 5
  is left. (The Performer could not write it: Drive refused a write from its Linux shell.)
- **Black Water (Doobie Brothers):** every stem is there except **Guitars** (it has electric and acoustic guitar, not the
  plain guitar stem the six need). One pass: Guitars. Then step 5.
- **Everybody Wants To Rule The World (Tears For Fears):** has Bass, Drums, Guitars, Electric Guitar, Piano, Synthesizer.
  Missing: **Vocal & Instrumental, Acoustic Guitar, Strings, Wind**. Four passes, then step 5.
- American Pie and Sympathy for the Devil are filed as candidate sets already; they need only `adopt.py "<song>" --bank`.
  Songs with a set but no `lalal_bank.json` show up in `lalal_order.py` (it counts a song done only with both).

## Reporting

Every 30 minutes while it runs, one line to Bill: local time, songs done of the list, songs in flight, the next song, the
balance. Stop and tell Bill when: the balance is not 0 m 0 s, a sign-in or purchase screen shows, the app shows an error you
do not understand, a picture does not match the step, `lalal.py` says STOPPED twice in a row, or the disk has under 10 GB
free. At the end: songs done, songs skipped and why.

## Not known (2026-12-11)

How fast the free queue goes over days; whether the app keeps its history of finished songs long enough that a half-done
song can be finished from its row (if not, Add Files again with the same source file); whether the Performer's own cache
fills with the extras by itself (it does not, as far as the code shows: Bill runs
`python3 stemmers/adopt.py "<song>" --bank` there, or the Librarian's Drive copy is what the Performer plays from).

The unattended version of this run, with the loop, the filer, the caffeinate step and the failure notes, is in `stemmers/librarianLoop.md`.
