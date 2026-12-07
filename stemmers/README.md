# Stemmers

Bill, 2026-12-03: "I want the architecture to be able to utilize different stemmers. We have a Logic Pro stem process, and
now I have https://www.lalal.ai/ and wish to plug it into the Mark5 system somehow to create and compare stems and adopt the
best stems for use." His choices that day: LALAL through its API with his license key; a pilot of 3 to 5 songs first; the
best adopted stem by stem; compared by ear and by numbers.

## The idea

A **stemmer** turns a song's source into Mark5's six stems. Mark5 plays whatever is in `STEMS/<song>/`; where those six
files came from is recorded, and any stemmer can offer a replacement for any of them.

| Stemmer | How it runs | Makes |
|---|---|---|
| `logic13` | Logic Pro's Stem Splitter, run over `LOGIC_QUEUE/` (see `CLAUDE.md`) | the six stems in use today, and the six drum-kit pieces |
| `lalal` | `stemmers/lalal.py`, LALAL.AI's API | vocals, drums, bass, guitar, piano; `other` is the source minus those five. No kit pieces. |

## What every stemmer leaves behind (the contract)

A **candidate set** in `<simpleStem root>/STEMMERS/<stemmer>/<song folder>/`:

- `vocals.m4a drums.m4a bass.m4a guitar.m4a piano.m4a other.m4a`: AAC 256k, 44.1 kHz, stereo, faststart, as the stems in use.
- On the **timeline of the stems in use**, and as long as they are. The beat grid, sections, lyrics, loops and MPL of a song
  all hang on that timeline, so a candidate that is 20 ms off is not a candidate. The adapter measures this and writes it down.
- `stemmer.json`: who made it and when, with what model, what it cost, how far the files were moved, and for each stem its
  level and how it sits against the stem it would replace.

Nothing in `STEMS/<song>/` or in `~/.bt-cache` changes when a candidate set is made.

## Adopting: `adopt.py`

Bill, 2026-12-03: "try swapping out the Logic Pro stems currently in place for these premium (paid for) stems. Would you do
that with subfolders for each stemmer solution?" Yes: every stemmer has its own folder, `STEMMERS/<stemmer>/<song>/`.

```
python3 stemmers/adopt.py "<song folder>"                      what is in use and which sets are on file
python3 stemmers/adopt.py "<song folder>" lalal                all six stems from STEMMERS/lalal/<song>/
python3 stemmers/adopt.py "<song folder>" lalal vocals guitar  only those two
python3 stemmers/adopt.py "<song folder>" logic13              back to Logic's
python3 stemmers/adopt.py "<song folder>" --bank               only LALAL's extra stems and lalal_bank.json
```

- Before a stem in use is replaced it is copied to its own stemmer's folder (the first time). Nothing is deleted, and a swap
  is turned back with the same command and the other stemmer's name.
- The new stem is copied into the cache and into `STEMS/<song>/` in Drive. Which stemmer each stem is from is written to
  `STEMS/<song>/stems_from.json`.
- The files decide what has to be done, not the note. A swap that was stopped, or that could only reach the cache, is
  finished by running the same command again. From a Cowork session a Drive file that is in the cloud only cannot be
  written: the command then says which files still hold the old stem (exit 2), and running it on the Mac finishes it.
- The drum-kit pieces stay Logic's. With another stemmer's drum stem they no longer add up to it exactly.

Still to build: the switch on each mixer strip between the stem in use and a candidate while the song plays, and the
numbers (leak between stems, what is left in `other`).

## lalal.py

```
python3 stemmers/lalal.py "<song folder>"                 the plan and its cost; spends nothing
python3 stemmers/lalal.py "<song folder>" --go            upload, split, fetch, file; SPENDS LALAL MINUTES
python3 stemmers/lalal.py "<song folder>" --from-dir DIR  take the five stems from files in DIR; no API
```

`--from-dir` reads the names LALAL's own app gives its downloads (app 2.21, 2026-12-03):
`<uploaded name>_<stem>_split_by_lalalai.m4a` for a stem and `..._no_<stem>_split_by_lalalai.m4a` for the song without
it (not used). It needs `vocals`, `drum`, `bass`, `guitar` and `piano`. A stem Mark5 has no strip for (`synthesizer`,
`acoustic_guitar` ...) is kept beside the set as `extra_<stem>` when there is something in it; its sound is in `other`.
A stem that came as AAC, already on the timeline and as long as the stems in use, is filed as delivered (re-wrapped for
faststart, not encoded a second time).

The song's source is read from `~/.bt-cache/SONG_SOURCES/` when it is there (always on the disk), otherwise from Drive.

Without the API: `stemmers/lalalAppRun.md` is the procedure for an AI that works LALAL's desktop app on Bill's Mac and
files the downloads with `--from-dir`. No key is involved.

- **Key**: `~/.config/mark5/lalal.key` (one line, `chmod 600`) or the environment variable `LALAL_LICENSE_KEY`. It is sent
  only to lalal.ai and never printed. It does not belong in this repo or in Drive.
- **Cost**: LALAL charges each stem separately, so a song costs its length times five. A 4-minute song is about 20 LALAL
  minutes; the MPB songlist (147 songs) roughly 3,000; the library (325 songs) roughly 6,500.
- **What is sent**: the song's source as FLAC. Unless `--keep-remote` is given, the upload and its results are deleted at
  LALAL after the stems are fetched.
- **Models**: `splitter: auto`, which on 2026-12-03 means LALAL's newest model (andromeda) for all five stems. One task per
  stem is LALAL's own advice when quality matters more than the number of requests.
- **Needs** on the machine: `ffmpeg`, `ffprobe`, Python 3 with `numpy` (as the other scripts here).

Facts about the API are from https://www.lalal.ai/api/v1/docs/ (v1.1.0) as read on 2026-12-03.

### State on 2026-12-03

- Proven (`--from-dir`, stand-in stems: a song's own Logic stems delayed 30 ms): the delay was found and taken out, all
  five landed at 0.00 ms against the stems in use. On that song the source file sat 36.28 ms later than the Logic stems;
  the adapter measures that for every song and corrects it.
- **First real set: "Life During Wartime"**, from Bill's download out of LALAL's app. All twelve files 44.1 kHz AAC, on
  the source's timeline and as long as the Logic stems, so the five were filed as delivered. Against Logic's stems:
  vocals, drums, bass and guitar within 0.5 dB and 0.97 to 0.99 alike; LALAL's piano is silent (Logic's holds something at
  -35 dB); `other` is 3 dB louder than Logic's. LALAL's synthesizer stem (-31.5 dB) is kept as `extra_synthesizer`.
  Adopted with `adopt.py` and played with the sound off: the player serves the new files, and in the LOOPER Logic's kick
  and snare pieces sit at 0.0 ms against LALAL's drum stem.
- **Not run yet: the calls to LALAL** (upload, split, check, fetch, delete, minutes left). They were written from the
  published API description. The first `--go` is their test.
- A stem this script encodes itself comes out about 13 ms longer than the stem in use (the encoder pads the last frame).

## The lower bank for LALAL's stems (Bill 2026-12-04)

LALAL.AI has stems the six do not (synthesizer, electric_guitar, acoustic_guitar, strings, wind) and none of Logic's kit
pieces (no kick, snare, toms, hi-hat, cymbals). `adopt.py` copies a set's `extra_<name>.m4a` files beside the six (cache and
Drive) and writes `STEMS/<song>/lalal_bank.json` (`{stemmer, kit, extras}`; `kit` is false while the drum stem is LALAL's).
`public/lalal-bank.js` reads it: the song gets a "LALAL.AI STEMS" row, one fader per extra titled with the name from its file,
and the Logic drum-kit row is not shown for it. For a song with both a Logic and a LALAL set on file, `--bank` also copies the
other stemmer's version of each of the six as `extra_logic_<stem>.m4a` / `extra_lalal_<stem>.m4a` and lists it with the extras
(Bill 2026-12-07), so the row has a fader for it. The faders start at 0% because the extras overlap the six. Not done: S, a
tone dial, the LOOPER.

## LALAL's extra instruments through the API (Bill 2026-12-06)

"I want the 6 stems for consistency ... AND any unique instruments that are available for the song ... each as a separate fader on the UI."

```
python3 stemmers/lalal.py "<song>" --go --extras auto                 five stems, then only the extras that are in the song
python3 stemmers/lalal.py "<song>" --go --extras synthesizer,wind     those two, without a probe
python3 stemmers/lalal_library.py run --limit N --extras auto --yes   the same for the library run (its costs count the most the extras can come to)
```

- LALAL cannot say which instruments a song has before it is paid for, so `auto` first sends a 45 s excerpt (15 s from a quarter, half and three quarters of the song) through synthesizer, strings, wind, electric guitar and acoustic guitar: about 3.8 minutes (Bill 2026-12-06 added the two guitars; they overlap the `guitar` stem). An extra under -50 dB there is not asked for on the whole song.
- An extra is kept as `extra_<name>.m4a` beside the six (AAC 256k, 44.1 kHz, on the timeline of the stems in use) and `stemmer.json` records the probe levels. `adopt.py` copies them and writes `lalal_bank.json`; the lower LALAL bank shows one labelled fader for each.
- `electric_guitar` and `acoustic_guitar` can be asked for by name but are not in `auto`: the `guitar` stem already holds every guitar.
- Worst case for a 3.5-minute song: five stems 17 minutes, the probe 2.3, all three extras 10.4: about 30. Most songs will have one or two extras, so 23 to 27.
- Tested against a stubbed LALAL only; the extras have not yet been asked of the real API.


### Adding extras to a song that already has a set (Bill 2026-12-06)

Chicago's set of 12-04 was made without extras, and its horns are in `other`. `--extras-only` asks LALAL for the extras
alone, puts them on the timeline the set was made with (the `moved_ms` in its `stemmer.json`), and adds
`extra_<name>.m4a` beside the six. The five stems are not asked for again and are not touched.

```
python3 stemmers/lalal.py "<song folder>" --extras auto --extras-only          the plan and its cost; spends nothing
python3 stemmers/lalal.py "<song folder>" --extras auto --extras-only --go     SPENDS LALAL MINUTES (the probe, then the extras in the song)
```
Then `python3 stemmers/adopt.py "<song folder>" --bank` for the faders.
