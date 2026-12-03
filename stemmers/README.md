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

## Adopting (not built yet)

Planned, to be built once the pilot's candidate sets exist:

- **By ear**: a switch on each mixer strip between the stem in use and a candidate, at matched level, while the song plays.
- **By numbers**: how much of one instrument leaks into another stem, and how much is left over in `other`.
- **Adopt one stem**: the stem in use is first kept as `STEMMERS/<its stemmer>/<song>/<stem>.m4a`, then the candidate is
  copied into `STEMS/<song>/` and the cache, and `metadata.json` notes which stemmer each stem is from. Nothing is deleted.
- The drum-kit pieces stay Logic's. With another stemmer's drum stem they no longer add up to it exactly.

## lalal.py

```
python3 stemmers/lalal.py "<song folder>"                 the plan and its cost; spends nothing
python3 stemmers/lalal.py "<song folder>" --go            upload, split, fetch, file; SPENDS LALAL MINUTES
python3 stemmers/lalal.py "<song folder>" --from-dir DIR  take the five stems from files in DIR; no API
```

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

- Proven (`--from-dir`, stand-in stems: the song's own Logic stems delayed 30 ms): the delay was found and taken out, all
  five landed at 0.00 ms against the stems in use, and the set was written with `stemmer.json`. On that song the source file
  turned out to sit 36.28 ms later than the Logic stems; the adapter measures that for every song and corrects it.
- **Not run yet: the calls to LALAL** (upload, split, check, fetch, delete, minutes left). They were written from the
  published API description. The first `--go` is their test.
- A candidate file comes out about 13 ms longer than the stem in use (the encoder pads the last frame).
