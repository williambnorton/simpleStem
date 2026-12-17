# Mark5 — project guide for Claude

Read this first. It explains what the project is, how it's split across two
machines, where everything lives, and the rules for cooperating without
stepping on the other machine.

Then read `genericModelPrompt.md`: Bill's intent in his own words, how a request
is worked through, proven in the running page without a sound, committed, and
handed to him. It is written for any AI in any tool, and every session keeps it
up to date (its part 7).

## What this is

A band backing-track system. It turns YouTube songs (and full-album/playlist
URLs) into 6-stem Logic Pro separations (plus six drum-kit pieces) served through a web studio
(`bt-construction-kit`) for rehearsal and live use. The portal mixes the
six stems client-side — no pre-baked mixdowns, no per-song loop files. End
goal: load a setlist and, live, drive the XR18 with per-stem level + routing
control.

The end-to-end flow is drawn in `ARCHITECTURE.md` and `docs/16_SYSTEM_ARCHITECTURE.md` (Mermaid). In short:

```
YouTube URL → INCOMING_WEBLOC/*.webloc → webloc_watch.sh → metadata jobs in
STEM_QUEUE → queue_runner.sh → stem.sh (yt-dlp 48k → <slug>_SOURCE.m4a +
metadata.json + LOGIC_QUEUE/<slug>.json) → Logic Pro Stem Splitter run
→ STEMS/<slug>/{vocals,drums,bass,guitar,piano,other}.m4a + six kit pieces
→ bt-construction-kit (Express :3000) mixes them client-side → XR18.
```

> **2026-06-27 — Mixdowns and loops retired.** Earlier builds also emitted
> "minus" variants (`-V`, `-V-G`, `-V-G-B`, `DO`) into `M4A/` and per-song
> loop files. Those code paths are gone. The portal's Web Audio graph mixes
> the six stems live; a future "loop construction kit" feature will be
> designed from scratch when needed. The existing `M4A/` and loops were
> moved aside on 2026-06-27; purge later with `rm -rf`.

> **2026-12-03 — more than one stemmer.** Logic Pro's Stem Splitter is no longer the only source of stems. Other
> stemmers (first: LALAL.AI) leave candidate sets in `STEMMERS/<stemmer>/<song>/`, to be compared and adopted stem by
> stem. The contract and the state of the work are in `stemmers/README.md`.

## Architecture roles (important)

The system is split by **what it does live vs what it curates offline**, not
just by hardware. Three roles share the same Drive folder
(`~/ClaudeDrive/simpleStem`):

| Role | Hardware (typical) | Drive mode | Responsibility |
|---|---|---|---|
| **Performer** — the **live App** | MacBook Pro (36 GB, travels); hostname `Performer` (formerly `doghouse`), prompt `wbn@Performer` | streams Drive, pins active jobs | The portal at gig time. Plays back the six stems (mixed client-side) plus drum patterns and clips. Drives the XR18. Fires automation events. **Must run offline** — no internet at the venue. Also runs the ingest queue and the Logic Pro stemming when home on wifi. |
| **Song Librarian** | Mac mini (8 GB, 24/7); hostname `Librarian`, prompt `wbn@Librarian` | Google Drive in Stream files mode, internal disk only (no external disk since 2026-11-29) | Curates the song library. `webloc_watch.sh` ingests YouTube URLs, `metadata.py` analyzes BPM/key, `catalog.py` keeps `CATALOG.json` consistent, `mpb_sync.py` pulls Songlist fields. Writes to `STEMS/` and `CATALOG.json`. |
| **Clip Librarian** | Any Mac with Logic Pro + BlackHole | mirrors Drive (or copy out) | Curates the clip library. Uses video downloaders, BlackHole + Logic Pro for hard-to-grab sources, ffmpeg trim. Writes to `CUSTOM_LOOPS/`. **Lives outside the App** — see `clip_librarian/README.md`. |

**Why this split:**

- **The App must be reliable at the gig.** No internet at most venues, no time
  to wait on yt-dlp 403s mid-song. So the App reads from local caches only;
  every external thing — YouTube URLs, audio capture, ffmpeg trim — moves out
  to the Librarian roles.
- **Curation is iterative and slow.** Trimming a sample, EQing it, re-rendering
  through Logic Pro happens at desk over coffee, not at the wedge. Same logic
  the song pipeline already uses (stemming happens at home, not at the gig).
- **Mac apps are powerful.** Logic Pro, BlackHole, dedicated video downloaders
  do the audio capture/cleanup work better than anything we'd ever build into
  the portal. Lean on them; the App just consumes the resulting .m4a files.

### If you are the Claude on the Performer (laptop)

Why this split (reversed from the original):

- **Stemming needs Logic Pro and RAM.** Both are on the 36 GB laptop; the
  8 GB mini only fetches and indexes.
- **The big audio file is fetched once.** The Librarian downloads `source.wav`
  into `STEMS/<base>/` (the cache); the Performer reuses it (`stem.sh` skips its
  own download). The audio crosses the network once, at home on wifi, and never
  touches the gig tether. (Previously YouTube was hit twice per song.)
- **The mini's work is light + I/O-bound** (download, slice, tag, queue, index),
  fine for 8 GB running 24/7. The library is read through Google Drive
  (Stream files); the mini keeps no mirror on an external disk (Bill
  2026-11-29: "the google drive is my backup").

### If you are the Claude on the Performer (laptop)

- Own rendering + the portal: `performer.sh start` runs `queue_runner.sh`
  (ingest → Logic stemming queue) and the `bt-construction-kit` server.
- **Do** edit `bt-construction-kit/` (server.js, public/*) and validate with
  `node --check`.
- **Don't** run the watcher/cataloger here — that's the Librarian's job.

### If you are the Claude on the Song Librarian (mini)

- Own ingest + the catalog: `librarian.sh start` runs `webloc_watch.sh` and the
  daily `catalog.py` pass; `librarian.sh catalog` runs the consistency pass now.
- **Never stem here.** No `queue_runner.sh`/`stem.sh`.
- **Don't** change the `metadata.json` schema without also updating
  `metadata.py` and `catalog.py` — see Conventions.

### If you are doing Clip Librarian work

- The App **never fetches** clips. Your job is to land `.m4a` files in
  `CUSTOM_LOOPS/`; the App auto-precaches them and surfaces them in the
  Sampler panel + the + CLIP action picker.
- For straightforward sources (YouTube et al.), use `clip_librarian/fetch_clip.sh`
  and `trim_clip.sh` — small CLI wrappers around yt-dlp + ffmpeg with the same
  naming and trim semantics the old in-app workflow used.
- For hard sources (Twitter, Instagram, sites that rate-limit yt-dlp), the
  fallback is **BlackHole + Logic Pro**: route system audio to BlackHole, record
  in Logic, bounce a region as m4a, drop into `CUSTOM_LOOPS/`. The README in
  `clip_librarian/` walks through the setup.
- The App does NOT need restarting when you add clips. Its CUSTOM_LOOPS list is
  scanned on demand via `/api/custom-loops/list`.

## Which machine runs what

Every command set Claude writes must explicitly say which machine it runs on.
The user has hit confusion in the past from "run this" with no machine hint.
Pick from this table:

| Operation | Machine | Why |
|---|---|---|
| Ingest a `.webloc` (drop into `INCOMING_WEBLOC/`) | **Librarian** | `webloc_watch.sh` runs here, downloads source.wav into the STEMS cache, writes the metadata job into `STEM_QUEUE/`. |
| Ingest an audio file (drop into `INCOMING_AUDIO/`) | **Librarian** | `audio_watch.sh` (the `audiowatch` service): normalizes to a fast-start stereo m4a in `AUDIO_SOURCES/` (the Easy Performer iPad imports), stages `STEMS/<base>/source.wav`, writes the queue job. The Performer then renders stems normally. Originals land in `INCOMING_AUDIO/_ingested/`. |
| `filter_audio.sh <dir>` (10s-preview triage: D delete, A archive) | **Either Mac** | afplay-based; deletes stage into `<dir>/.deleted/` with one purge confirm at the end. |
| Song / audio-source HARD delete (Librarian view buttons) | **Performer server** | `DELETE /api/song/:base` and `DELETE /api/audio-sources/:file`, both requiring a `{confirm}` body. Drive removal is budgeted and fails LOUD; local caches and the library cache are scrubbed only after Drive succeeds. Setlists tolerate the missing base (playback skips it) and catalogwatch rebuilds CATALOG.json on the removal event. |
| `webloc_watch.sh` | **Librarian** | Daemonized by `librarian.sh start`. |
| `metadata.py` (analyzing source.wav for BPM/key) | **Librarian** | Called by `webloc_watch.sh` after the slice is ready. |
| `mpb_sync.py` / `./librarian.sh sheet` | **Librarian** | Pulls the Google Sheet songlist and writes singer/band/drum-pattern fields. |
| `catalog.py` / `./librarian.sh catalog` | **Librarian** | **Owner of `CATALOG.json`.** Runs hourly via `librarian.sh start`; you can re-trigger by hand. Performer reads a mirror of the file. |
| `queue_runner.sh` (ingest queue consumer) | **Performer** | `performer.sh start` starts this. Pulls jobs from `STEM_QUEUE/`, runs `stem.sh`: SOURCE m4a + metadata, then an entry in `LOGIC_QUEUE/`. |
| `stem.sh` (single-job fetch + queue for Logic) | **Performer** | Called by `queue_runner.sh`. |
| `bt-construction-kit/` Express server | **Performer** | `performer.sh start` brings up the portal at `:3000`. |
| MIDI sidecar (`midi_sidecar.py`) | **Performer** | Drives the user's Helix / XR18 / Logic via macOS MIDI ports — must be on the gig laptop. |
| Logic bridge (`logic_bridge.py`, :5556) | **Performer** | Reads and writes Logic Pro's mixer by emulating a Mackie Control surface over virtual MIDI ports ("LogicBridge Virtual"). Track names, per-strip meters, fader moves. Verbs: `GET /tracks`, `POST /fader`, `POST /bank`, `POST /balance`; the portal proxies them at `/api/logic/*` and adds `POST /api/logic/balance-singers {base}` (resolves who sings the song from MPB metadata, matches Logic tracks named by singer first name). One-time Logic setup: Control Surfaces > Setup > New > Install > Mackie Control, both ports set to "LogicBridge Virtual". Keep vocal tracks in Logic's first 8 tracks so the surface can see them without banking. Fully offline (localhost MIDI + HTTP). At a gig the portal can fire these verbs with no Claude; Claude uses the same verbs conversationally at rehearsal. |
| Editing `bt-construction-kit/` source | **Performer** | The Performer is the primary editor and pushes; the Librarian pulls. |
| Editing `catalog.py` / `mpb_sync.py` / shared `.sh` | **Either, but commit + push from the Performer** | Drive sync of `.git` is unreliable; canonical writes go through GitHub. |
| `git pull` / `git push` | **Both, never simultaneously** | Drive sync corrupts `.git` if both machines `git` at the same time. |

**When a command set says "on the Performer:" run it on the laptop; "on the
Librarian:" run it on the Mac mini.** If a step has to happen on both, the
command set lists them in order (e.g. push from Performer → pull on Librarian).

## File map

Pipeline (acquisition machine):
- `studio.sh` — one control script: `start|stop|restart|status|logs`. Tracks
  PIDs/logs in `.run/`, tree-kills children (fswatch, node), clears the
  runner lock. **Start here.**
- `webloc_watch.sh` — watches `INCOMING_WEBLOC/` for `*.webloc`; a single video →
  one `STEM_QUEUE/<slug>.json`; a playlist (`list=`) or a chaptered "full album"
  video → a setlist staged in `/tmp/PENDING/<setlist>/` then moved whole into
  `STEM_QUEUE/<setlist>/`.
- `metadata.py` — per song: BPM + key (librosa), version (live/studio/…),
  lyric/chord search URLs, `clip_start/end` (album chapters), and a
  `processing` block (48 kHz download recipe). MusicBrainz year
  lookup retired 2026-06-28 — operator pastes lyrics + facts via the
  Performer's lyrics dialog (Google / UG / AZLyrics) or manual Google.
  Flags: `--clip-start`, `--duration`, `--info-json`, `--url`, `--force`.
- `queue_runner.sh` — consumes `STEM_QUEUE`, runs `stem.sh` per job (album
  chapters: download whole video, slice the clip window, then stem). Publishes
  the current job + phase to `STEM_QUEUE/.current`; moves finished jobs to
  `_done/`, failures to `_failed/`.
- `stem.sh` — yt-dlp → 48 kHz `source.wav` → `metadata.json` →
  `STEMS/<slug>/<slug>_SOURCE.m4a` → `LOGIC_QUEUE/<slug>.json`. The stems come
  from the Logic Pro Stem Splitter run over that queue (Claude runs it when
  asked; the Performer's "Logic stemming queue" panel was removed 2026-11-29).
  Earlier `loop_detect.py` / mixdown emitters were retired 2026-06-27 — see
  the Status & roadmap note about the future loop construction kit.
  The legacy Google-Sheet batch path (`mpbbatch.bash`) and the Docker bundle
  are likewise retired; `mpb_sync.py` driven by `librarian.sh sheet` is the
  only sheet-sync entry point now.

UI (studio machine):
- `bt-construction-kit/` — Express 5 server (`server.js`, port 3000) + static
  UI in `public/`. Endpoints: `GET /api/library`, `GET /api/audio/stems/:song/:file`,
  `GET /api/audio/m4a/:file`, `POST /api/enqueue` (drops a `.webloc`),
  `GET /api/queue` (live status), `POST /api/precache/...`. Reads `STEMS/`,
  `M4A/`, and each song's `metadata.json`; caches audio to `~/.bt-cache`.
- `bt-construction-kit/public/README.html` — the active infographic: how the
  system works, with live readings from `/api/librarian/state`,
  `/api/dashboard/state`, `/api/health` and `/api/identity` laid on top of each
  panel. Open `http://localhost:3000/README.html` on either machine. Same
  content is published as the "Mark5 README" artifact (static there).

Data (shared via Drive, git-ignored — see below):
- `STEMS/<slug>/` — `source.wav`, 6 stems, `metadata.json`, loops.
- `M4A/` — mixdowns `<Title>_<Artist>_<suffix>.m4a`.
- `STEM_QUEUE/`, `INCOMING_WEBLOC/` — runtime queues. `.run/` — PIDs/logs.

Docs: `ARCHITECTURE.md` (diagrams), `README.md`,
`bt-construction-kit/public/README.html` (active infographic).

## Running it

On the **mini (Librarian)**:
```
cd ~/ClaudeDrive/simpleStem
./librarian.sh start          # watcher (ingest→cache) + daily catalog poll
./librarian.sh catalog        # run the consistency pass once, now
./librarian.sh status
```

On the **laptop (Performer)** (ALWAYS from the git clone, never the Drive
copy: running the Drive copy spawns a second stack that fights the real
one for :3000/:5555; performer.sh now refuses, 2026-08-16):
```
cd ~/simpleStem-code
(cd bt-construction-kit && npm install)   # once
./performer.sh start          # queue_runner (ingest) + portal, then runs the gig test automatically
./performer.sh status         # queue depth + current render & phase
./performer.sh test           # gig readiness: prerequisites + regression pass, PASS/WARN/FAIL + verdict (start/restart run this too)
./performer.sh reset          # RECOVERY: clear stale lock/ports/pidfiles, wait for Drive, restart all, verify
./performer.sh logs runner
./performer.sh stop
```

**When a start looks wrong, run `./performer.sh reset`.** It is the retry
path, added 2026-08-28 after a reboot left a stale runner lock on Drive and
a cold CloudStorage mount silently blocked the portal for 15 hours. Reset
stops everything, clears the runner lock, port squatters on :3000 and :5555,
dead pidfiles and the `.current` marker, waits for Drive to actually answer,
restarts all five services, then runs the gig test. It prints numbered steps
so a stall is attributable to a phase instead of a blank terminal. Drive
being down never blocks it: the portal comes up on `~/.bt-cache` and reset
says so plainly.

> `studio.sh` is the legacy single-machine switch (ingest+render+serve on one
> Mac). It still works but predates the cache model and the machine flip; prefer
> `librarian.sh` / `performer.sh`.

Add a song from the portal's "Add from YouTube" box (or drop a `.webloc` into
`INCOMING_WEBLOC/`). Render phases show in the portal and in `status`:
`downloading source → analyzing (BPM/key) → encoding SOURCE m4a → queued for
Logic Pro stemming`. The song plays once the Logic stemming queue has been run
(about 3 minutes per song).

## CATALOG.json is the library API contract

The portal's library is served from `~/ClaudeDrive/simpleStem/CATALOG.json`
(via a local mirror at `~/.simpleStem-catalog/CATALOG.json` — Drive is
NEVER in the request hot path). Two row shapers produce the same
canonical row format:

- **Producer**: `catalog.py` on the Librarian
- **Consumer (fallback)**: `scanStems` / `scanM4a` in `bt-construction-kit/server.js`

Both must agree byte-for-byte on the row shape. A boot-time
`runCatalogConformanceCheck` walks one row through both shapers and
logs `[catalog-conformance] DRIFT` when they disagree.

**If you touch the row format on either side, update the other side
in the same PR.** The shape is documented in detail in
`ARCHITECTURE.md > CATALOG.json — the shared index` (and in the
matching brief `prompts/librarian_catalog_canonical_shape.md` for the
Librarian Claude).

## Gig → Setlist → Song — the live-use hierarchy

The portal organizes a performance around three nested levels. Treat
this as load-bearing; the sidebar UI mirrors it, the URLs follow it,
the file layout follows it.

```
Gig            (1)
 └─ Setlist    (typically 1–4 per gig — a guideline, not a limit; ordered, sequential in time)
     └─ Song   (1+ per setlist, ordered, sequential in time)
         └─ Stems + synchronized timeline (BPM, key, MIDI automation)
```

### Where each level lives on disk

| Level | Lives in | Owner | Editable from portal? |
|---|---|---|---|
| **Gig** (real) | `GIGS/<slug>.json` — top-level `{title, setlists:[...]}`. Setlists are EMBEDDED inside the gig file. | The user via the gig sidebar. | Yes — gig CRUD via `/api/gigs`. |
| **Setlist** (standalone) | `SETLISTS/<slug>.json` — top-level `{title, origin, songs:[...]}`. `origin` is either `'manual'` (user-created in the planner) or `'playlist'` (sync'd from a YouTube playlist by `setlist_sync.py`). | `'manual'` → the user. `'playlist'` → `setlist_sync.py`. | `'manual'`: yes via `POST /api/setlists`. `'playlist'`: NO — re-sync overwrites changes. |
| **Song** | `STEMS/<song_base>/metadata.json` + the stems/m4a files. | Pipeline (`webloc_watch` → `metadata.py` → `stem.sh`). | Per-song metadata + MIDI automation timeline editable via `/api/song/:base/automation`. |

### Two visibility surfaces for standalone setlists

The gig sidebar shows the active gig's setlists. To make standalone
setlists reachable without forcing the user to first add them to a real
gig, the portal exposes them via two **synthetic pseudo-gigs** that
live ONLY on the client (no `GIGS/` file):

- **`__youtube_sync__`** — "YouTube Sync" — aggregates every setlist
  where `origin === 'playlist'`. Read-only: editing buttons disabled,
  `scheduleGigSave` is a no-op, because `setlist_sync.py` would
  overwrite changes on the next playlist refresh.
- **`__manual_setlists__`** — "Manual Setlists" — aggregates every
  setlist where `origin === 'manual'`. Editable: per-setlist title and
  song-list edits are persisted via `POST /api/setlists` (one POST
  per modified setlist via `persistManualSetlists()` in `app.js`).

Both pseudo-gigs appear at the top of the gig picker before any real
gig. Real gigs (Joyce, Sunday_Practice, …) follow.

In addition to those two, the picker exposes seven more synthetic
pseudo-gigs, all built from `mergedLibrary` on the client (no
`GIGS/` or `SETLISTS/` files back them):

- **`__recents__`** — last 50 songs the operator loaded (read from
  `RECENTS.json` via `GET /api/recents`).
- **`__favorites__`** — every song with `meta.favorite === true`
  (read from each `metadata.json` via `GET /api/favorites`).
- **`__bill_songs__` / `__matt_songs__` / `__dan_songs__` /
  `__jd_songs__`** — singer-filtered. Each one matches stems whose
  `metadata.singer_lead` equals the singer's first name
  (case-insensitive). Songs are sorted alphabetically.
- **`__round_robin__`** — interleaves the four singer buckets.
  Each bucket is independently Fisher-Yates shuffled, then the
  setlist is built by round-robin (Bill → Matt → Dan → JD → Bill …)
  until every bucket drains. Useful when one singer needs to step
  away mid-set without leaving dead air.

All seven are read-only. To stop seeing a song in a singer
pseudo-gig, change `singer_lead` either via the sheet (canonical)
or via the new in-row pulldown (`PUT /api/song/:base/singer`).

### Song timeline + MIDI automation

A song carries a synchronized timeline in its `metadata.json` under an
`automation` array. Each event has `{t, device, type, channel, ...}`
and is fired as the playhead crosses its timestamp during playback.
The browser POSTs each event to `/api/midi/send`, which proxies to
`midi_sidecar.py` (Python daemon on `:5555`) which hits the actual
MIDI port via `mido`.

Devices supported in v1: **Helix** (channel 4 by default, USB-C),
**Logic Pro** (via IAC Driver bus), **XR18** (USB). The sidecar
matches port names by case-insensitive substring, so the substring
"helix" hits "Helix Native" / "HX Stomp" / whatever the OS calls it.

Events are stored as Program Change or Control Change for v1. Ramps
(continuous fader rides) are not implemented; each event is one-shot.
Editor is the yellow lane below the visualizer in the portal.

### MPB Songlist sync (`mpb_sync.py`)

The band already maintains the canonical song list in a Google Sheet
("New Mitchell Park Song List"). `mpb_sync.py` runs on the **Librarian** and
pulls that sheet daily, mapping each row to the matching `STEMS/<slug>/`
folder by normalized title + artist. It writes six MPB fields into each
matched `metadata.json` and never touches anything else:

- `singer_raw` — the literal Vocals column value (e.g. `"JD (Matt)"`).
- `singer_lead` — primary vocalist (first name token, e.g. `"JD"`).
- `singer_backup` — parenthesized fallback singer (e.g. `"Matt"`).
- `singer_group_vocal` — `true` when Vocals is `"All"`.
- `band_required` — list parsed from the Reqd column
  (e.g. `["Bill","Matt","Dan"]`). Lets the portal filter the library to
  songs the present roster can actually play.
- `drum_pattern` — opaque Drums column verbatim (`"120@130"`, `"95UduHop"`,
  `"ACTUAL"`, …). The portal displays it as a pill; it doesn't try to parse.
- `readiness` — State column verbatim (`"InTheCan"` / `"Rehearse"` / `"tbd"`).

For each gig tab in the sheet (May Day 26, EDR 4/24, MV 3/31, NK3 March 28),
the script also splits songs into setlists at Seq=N00 boundaries, names each
setlist from the divider row's title (`"5:50PM Mid Rally Set"`, `"Break"`,
`"Encore"`, …), matches each song to a `STEMS/<slug>/` folder, and writes
`GIGS/<gig_slug>.json`.

Unmatched rows go to `LOGS/mpb_sync_report.json` for triage. The script
never auto-creates STEMS dirs and never enqueues new renders.

**Configuration:** `mpb_sync_config.json` next to the script lists the
sheet ID, master sheet name, and gig sheet names. **The sheet must be shared
as "Anyone with the link can view"** so the gviz CSV endpoint returns data
without OAuth.

**Cadence:** the Librarian runs it every 24 h as a separate service
(`librarian.sh start` brings `mpbsync` up alongside `watcher`, `cataloger`,
and `catalogwatch`). Manual triggers: `./librarian.sh sheet` (full sync),
`./librarian.sh sheet --dry-run` (preview), `./librarian.sh sheet
--master-only` (skip the gig tabs).

### Time-of-day scheduling (planned)

Songs carry `duration_sec` in metadata. Setlist projected start/end
times are computed by summing durations from a gig-level "start time"
field. This is NOT YET WIRED — see the roadmap.

## Conventions

- **Documents move with the code, and the code is pushed once Bill says it works**
  (Bill 2026-12-16). A change a user can see gets, in the same commit, a
  `CHANGELOG.md` entry and an edit to the guide page that describes it; a new,
  renamed or removed page goes into `docs/manifest.json`. A Claude thread builds
  the Mark5 project portal from those files, so they must be true. How to write
  them: `docs/00_DOCS_GUIDE.md`. When Bill says a change works, push it
  (`git push origin HEAD:main` from the Performer); a session that cannot push
  gives him the paste block.

- **Every documentation update also updates `README.html`** (Bill
  2026-10-11). `bt-construction-kit/public/README.html` is the project's
  active infographic: an explanation of how the system works with live
  instrumentation displayed on top of it, so the reader sees what each part
  is doing while reading what it is. When a doc change alters the pipeline,
  services, folders or commands, change the matching panel and, if a new
  part has a live signal, add a meter for it. Then republish the "Mark5
  README" artifact from the same file. Offline mandate applies: no CDN,
  no remote fonts, everything inline.

- **All songs' m4a stems must be in `~/.bt-cache` at all times — there is NO
  warming phase.** Mark5's offline-gig contract is absolute: if a song
  appears in `/api/library`, its six m4a stems live in `~/.bt-cache/STEMS/<base>/`
  and are ready for end-to-end playback with no wifi. Bill plays venues with
  no internet — a "Song failed to load" dialog at downbeat is a show-stopper.

  **What this means in practice:**
  - Any code path that touches Drive in the audio-serving hot path is a bug.
    `sendCachedAudio` must serve from `~/.bt-cache` without `existsSync`/`statSync`
    on the Drive `sourcePath` (synchronous Drive reads wedge Node's event loop
    when offline; macOS CloudStorage can block 30+ seconds).
  - The boot-time `precacheAllStemsM4a` is not optional. The Flash Cache
    button (mixer header, hard-drive-download icon) lets the operator force a
    full re-precache before leaving for a gig. Shift-click = force overwrite.
  - `POST /api/cache/flash` triggers it programmatically; `GET /api/cache/status`
    returns live progress so the UI can show `done/total · copied/skipped/failed`.
  - A failed `precacheAllStemsM4a` is loud — error banner, not silent fall-through.
  - The expected library size on disk is library_count × 6 stems × ~5 MB ≈ a few GB
    for a few hundred songs. Well under the 50 GB `BT_CACHE_CAP_GB` default.
  - Test the contract: at home, play a song. Disable wifi. Reopen the app.
    EVERY song in the library must play end-to-end. Any failure is a policy violation.

- **No synchronous Drive reads in ANY hot endpoint.** Node's event loop is
  single-threaded — one `fs.existsSync()` / `fs.statSync()` / `fs.readdirSync()`
  against a Drive path will block ALL other requests until the call returns.
  When wifi is off, macOS CloudStorage Drive reads can hang for tens of
  seconds, which means a single drum-machine probe can freeze stem audio
  for every song. **Gig postmortem (2026-06-28):** Bill's laptop wedged
  mid-set because `listDrumPatterns()` did a sync `readdirSync` on the
  Drive `DRUM_MACHINE/` folder, called on every song-load. Stems were in
  cache and would have played fine — but the event loop was stuck behind
  the drum probe. Tethering to phone restored wifi, Drive responded,
  queue drained, audio resumed. Fix: precache every drum pattern into
  `~/.bt-cache/DRUM_MACHINE/` at boot + hourly + Flash Cache, and have
  `listDrumPatterns()` read the in-memory mirror, never Drive. Same
  applies to CUSTOM_LOOPS, LOOPS, and any future Drive-backed audio
  collection. Hot endpoints that touch a Drive path must go through
  `sendCachedAudio` (cache-first, 3s bounded Drive fallback) — never a
  bare `fs.existsSync`.

- **No UNBOUNDED Drive call anywhere, including background work and shell
  scripts.** The no-internet mandate hardened request handlers, but the
  background cache warmers and `performer.sh` itself were left unbounded, and
  offline they do not fail, they BLOCK. **Postmortem (2026-08-27):** Bill
  rebooted, Drive's CloudStorage mount had not come up, and both halves stalled
  at once. In the server, all four boot precaches sat in an unbounded `await`
  for 15.2 hours (`[stem precache] done ... copied 0, failed 0 (54867s)`, so
  nothing was copied and nothing failed, it was purely blocked). In the shell,
  `print_queue`'s `find` descended into `_done/` (327 folders) and never
  returned, so a `restart` printed "opened in Chrome" and then showed a blank
  terminal for 15 hours. Bill pressed Ctrl-C, which killed the server he had
  just started, because `nohup` shields SIGHUP but not SIGINT. Binding rules:
  background Drive I/O goes through `withDriveBudget()`; boot work that touches
  Drive is scheduled with `bootWhenDriveReady()`, never a bare `setImmediate`;
  every Drive touch in `performer.sh` goes through `bounded()`; any `find` over
  `STEM_QUEUE` uses `-prune` on `_done`/`_failed` rather than `-not -path`,
  which descends first and filters after; services start under `set -m` so a
  terminal Ctrl-C cannot reach them. The runner lock carries an owner stamp and
  reclaims itself when the owning pid is gone, so a reboot no longer wedges it.

- **File format policy: m4a only — AND moov-first (fast-start).** The only
  audio file format Mark5 uses going forward is **`.m4a`** (AAC in
  MPEG-4 container) with the `moov` atom written at the FRONT of the file
  (`ffmpeg -movflags +faststart`). Without `+faststart`, ffmpeg places
  `moov` at the END of the file, and Chrome's `<audio>` decoder cannot
  start playback until the entire file has been downloaded — for a 7-8 MB
  stem this stalls the media element with `networkState=2, readyState=0`
  for several seconds even on localhost. That is exactly what wedged
  Bill's gig on 2026-06-28 and showed up as "no stems responded after 3s"
  in the portal toast. **Mandatory in every producer:**
  `ffmpeg -i in.wav -c:a aac -b:a 256k -movflags +faststart out.m4a`.
  `faststart_m4a.sh` at the simpleStem root rewrites existing files in
  place. The single exception to the m4a-only rule is **`source.wav`**
  in each `STEMS/<slug>/` folder — the raw 48 kHz ingest we keep so we
  can re-stem without re-downloading from YouTube. Per-stem `.wav` files
  written by older versions of `stem.sh` should be cleaned up; see
  `cleanup_stems_wav.py` (a one-time script, since removed from the repo). **Producers**
  (`stem.sh` plus any future ingest paths) must emit fast-start m4a —
  never new `.wav` outside of `source.wav`. **Consumers**
  (`bt-construction-kit/server.js`, `catalog.py`, the portal) read m4a only.

- **Long-running scripts must emit timestamped progress with an ETA.**
  Any script or program expected to run for more than a few minutes
  (rewrites, batch precaches, large renders) MUST print a progress line
  AT LEAST every 30 minutes — more often if it doesn't burn the
  scrollback — and every line MUST include:
    1. A full local timestamp with timezone (e.g. `Mon Jun 29 11:19:45 PDT 2026`).
    2. Current `N/total` plus per-status counts (`ok`, `failed`, etc.).
    3. An estimated time remaining at the current rate.
    4. The name of the script so multiple tails can be disambiguated.
  Canonical shape:
  ```
  Mon Jun 29 11:19:45 PDT 2026  faststart_m4a.py  progress: 1650/2179 (1650 ok, 0 failed) — ETA ~1h 23m remaining
  ```
  Why: Bill watches these jobs while doing other work, and an undated
  `progress: 1650/2179` line gives him no way to tell whether the run
  is still alive or is going to finish before a gig. Per-file `ok:`
  lines are fine to keep at debug verbosity, but the periodic summary
  with timestamp + ETA is the load-bearing signal.

- **Two-machine command delivery — ALWAYS explicit, ALWAYS both machines.**
  Whenever work ends in something Bill must run, present TWO clearly
  labeled, copy-paste-ready blocks: one headed **"Paste these commands
  into Performer"** and one headed **"Paste these commands into
  Librarian"** — in that order, every time, even when one machine has
  nothing to do (then give it a harmless verification command such as
  `./librarian.sh status` and say why nothing more is needed). Each block
  must be complete and self-contained: start with the `cd`, include every
  command in sequence, no placeholders, no `#` comments (see the zsh rule
  below), and no shorthand prose like "then push to git" or "pull on the
  mini" in place of the actual commands. Bill pastes these into two iTerm
  windows verbatim; anything that isn't literally pasteable is a bug in
  the response.

- **Shell snippets pasted into zsh — NEVER use `#` comments inside the code
  block, in any form, in any position.** No same-line trailing comments
  (`git push origin main # pushes the fix`), no leading comment lines
  (`# pull first`), no separator banners. zsh defaults to
  `no_interactive_comments`, and even when the comment is on its own
  line some shells/clients trim leading whitespace strangely or the
  user mass-pastes the block and the comment lines split mid-token.
  The only safe shape for paste-targeted code blocks is plain commands.
  If the commands need explanation, put it as PROSE OUTSIDE the code
  block (above or below). This is non-negotiable — bare `bash` examples
  in the docs are fine to comment, but ANYTHING the user is meant to
  copy-paste into their terminal is comment-free.

- **Slug**: lowercase, spaces → `_`, drop anything but `[a-z0-9_-]`. Song files
  are `<slug>.json`; setlist entries are `NN_<slug>.json` (zero-padded order).
- **Stem naming (inside `STEMS/<slug>/`)**: `vocals.m4a`, `drums.m4a`,
  `bass.m4a`, `guitar.m4a`, `piano.m4a`, `other.m4a`. Plus `source.wav`
  (the 48 kHz reference, kept so we can re-stem without re-downloading)
  and `metadata.json`. The legacy `<Title>_<Artist>_<suffix>.m4a`
  mixdowns in `M4A/` (`-V`, `-V-G`, `-V-G-B`, `DO`, `FULL`) were retired
  2026-06-27 — the portal mixes the six stems client-side.
- **metadata.json** (the contract between producer and consumer): `title`,
  `artist`, `source_url`, `version`, `duration_sec`, `clip_start_sec`,
  `clip_end_sec`, `bpm`, `key`, `key_signature`, `lyrics_search_url`,
  `chords_search_url`, `processing{download,separation,mixdowns}`, optional
  `drum_pattern` (opaque string the portal displays as a pill next to
  BPM/key — e.g. `"120@96"` for "BPM 120, drum machine pattern 96"), and
  for setlist members `playlist_title` + `sequence_number`. Songs ingested
  from a local audio file (audio_watch.sh, 2026-08-28) additionally carry
  `ingest: "audio_file"` and `source_file` (the original dropped filename),
  and have an empty `source_url`; consumers must not assume a YouTube URL. Songs that have
  been touched by `mpb_sync.py` also carry the MPB Songlist fields
  `singer_raw`, `singer_lead`, `singer_backup`, `singer_group_vocal`,
  `band_required` (list, e.g. `["Bill","Matt","Dan"]`), and `readiness`
  (`"InTheCan"`/`"Rehearse"`/`"tbd"`). Portal-side editable fields are
  `favorite` (bool) + `favorited_at` (ISO timestamp) — set via
  `PUT /api/song/:base/favorite`, used by the title-row star widget and
  the `__favorites__` pseudo-gig — and `singer_lead` itself, set via
  `PUT /api/song/:base/singer` (the in-row pulldown). The next
  `mpb_sync.py` may overwrite `singer_lead` if the band sheet still
  carries an older value; in-portal edits are intentional triage, not
  the canonical source. **Producers:** `metadata.py` (audio analysis),
  `mpb_sync.py` (Songlist fields), `server.js` (portal edits via the
  two `PUT` endpoints above). **Consumer:** `bt-construction-kit/server.js`.
  Change all of them together.
- **Version stamp**: the portal's brand chip displays a build timestamp
  derived from the newest mtime across the code files, formatted
  `V1.MMDDHHMM` (e.g. `V1.06071402`). No manual bumping — when Drive syncs
  newer files to a machine, `BOOT_VERSION` advances on the next restart.

## Player UI conventions (recent additions)

These are load-bearing — if you're touching the player surface,
respect them or update this list.

- **Per-strip boost (+5 / +10 dB).** Two small latching buttons flank
  the D routing button on every channel strip. Mutually exclusive
  3-state (off → +5 → off | off → +10 → off). Backed by
  `mixerState.boost[chan]` and multiplied into `stripGain.gain.value`
  alongside `(fader * master)`. Engaging boost does NOT change the
  fader value or recorded automation — it's a pure gain trim sitting
  on top.
- **stripGain is the single source of truth for audible level.** Do
  NOT write to `audioElement.volume` to change loudness — Chrome
  double-attenuates captured `MediaElementSource` audio (element
  volume AND downstream gain both apply), which makes the LOOPER
  appear louder than normal playback. `audioElement.volume` is
  pinned at 1.0; everything routes through `stripGain`.
- **LOOPER uses per-strip `mediaMute` GainNodes, not disconnect.**
  Chrome stops advancing `currentTime` on a `MediaElement` whose
  source has no destination, so we mute via `mediaMute.gain.value = 0`
  during a LOOPER engagement instead of calling `source.disconnect()`.
  When the LOOPER disengages we hand off back to the `MediaElement`
  by restoring `mediaMute.gain.value = 1`.
- **LOOPER generation counter.** `setupSeamlessLoop` reads a generation
  on entry and re-checks after every `await`; `tearDownSeamlessLoop`
  bumps the counter. Every `AudioBufferSourceNode` that gets created
  is added to `allLoopBufferSources` so teardown can stop ANY that
  survived an interrupted setup. Don't reintroduce single-generation
  state.
- **Click + Count-in live next to LOOPER, not in the transport row.**
  Both buttons act on the current SECTION's `clickIn` flag, not the
  whole song. The `.looper-side-btn` style keeps them visually
  accessory rather than primary transport.
- **SEMI pitch knob is quantized.** Range is `[-3, +3]` in 0.5
  increments (13 stops). Drag / wheel / -/+ stepper / arrow keys
  all snap to the half-step grid. FINE remains ±50 cents in 1-cent
  steps. Combined value is fed to `playbackRate` per stem; tempo and
  pitch are intentionally coupled (Tone.PitchShift between
  MediaElementSource and stripGain stalls the decoder, so we don't
  use it).
- **Library row columns.** Set / Title (with ☆ star) / Artist /
  Duration / Tempo / Key / Singer (pulldown) / Action (⋯ menu). The
  former `-V / -V-G / -V-G-B / DO` chip column was dropped — those
  variants are EZPerformer-only now.
- **Stars on three surfaces.** Library row title, sidebar setlist
  row, and active-track title in the player. All three read/write
  `meta.favorite` through `PUT /api/song/:base/favorite` and mutate
  the in-memory `mergedLibrary` variant so the other surfaces update
  on the next render.
- **Lyrics overlay follows the playhead in BOTH directions.** During
  real playback, `fireLyricLine` pushes each `lyric-line` event onto
  `lyricsState.activeLines` as its timestamp is crossed and the render
  loop fades them after `LYRIC_LINE_LIFETIME_MS`. When the operator
  SCRUBS (clicks/drags the visualizer, calls `seekAllAudioTo`),
  `syncLyricsToPlayhead(seconds)` reconstructs what the overlay would
  show at that instant: it finds the most-recent lyric-line `replace`
  event at or before the target and stacks any `append` events between
  that `replace` and the target on top of it, then paints the overlay
  with fresh `addedAt` timestamps so the operator gets the full
  read-window before the auto-fade kicks in. Scrubbing to a time
  before the first lyric clears the overlay. The visualizer's single
  `seekAllAudioTo` choke-point is the only place that fires this — any
  new seek path must call it, not raw `currentTime =` writes.
- **Timeline actions NEVER auto-save (2026-07-10).** The song-end
  auto-save is retired. SAVE is the only commit — it persists ALL
  actions including placed lyric lines to `metadata.json`. CLEAR wipes
  every action (including lyrics) but KEEPS the `init` event and section
  markers, and persists the wipe. INIT replaces only the previous `init`
  event (never touches other actions — the old wipe-everything INIT ate
  a full lyrics pass) and is in-memory until SAVE. The count-in toggle
  also rides SAVE now. The only other persistence path is a CONFIRMED
  lyrics replace (saving new lyrics over existing ones prompts first,
  then wipes + persists the stale lyric-line placements).
- **`+ Lyric` button falls back to "Fetch Lyrics" whenever `remaining
  === 0`.** The label used to read `+ Lyric (0)` when the operator had
  placed every cached line, and clicking it popped a confirm ("All N
  lyric lines have been placed. Re-open the editor?"). Now the same
  0-remaining state — whether from an empty/all-headers lyrics file or
  from placing every line — shows the "Fetch Lyrics" label with the
  `mode-fetch` style AND clicks straight into the editor (no confirm),
  matching the visual/behavior of a song that never had lyrics at all.

## MPL notation: + and - from middle C (Bill 2026-11-14)

Locked-in simplifying assumption: every MPL note is written relative to
middle C's octave. `C` is middle C, `C-` is one octave down, `C--` two
down, `C+` one up. Never write an octave digit (`C2`, `F#3`) in MPL that a
person will read: bank files, pattern and library files, AI answers, docs
examples, the drum wheel, tap record. Bill reads the distance between
notes (octave drops, descents) from the marks, and a digit hides that.

- The parser still accepts digits as input. The MIDI console rewrites them
  on save (`mplToShifts` in `midi-console.html`, called from `mplBankSave`),
  so a pasted or typed `F#2` becomes `F#--` at the same pitch.
- Drums follow the same rule: kick is `C--`, snare `D--`, closed hat `F#--`.
- A whole phrase moves with the octave group: `-(A,B)` plays A and B one
  octave down, `++(A,B)` two up. Put a loop count BEFORE the marks:
  `4-(A,B)` is four rounds an octave down. `-4(A,B)` is NOT that: a lone
  `-` is a rest, so it means a quarter rest and then `4(A,B)` at pitch.
- Channels display by name in the bank rows: `m10` mDrum, `m11` mVoice,
  `m12` mDrum2, `m13` mBass, `m14` mGuitar, `m15` mPiano, `m16` mOther,
  `m5` mHelix. Any other channel shows its `m#`. Hover shows the coded
  `m#`, a click lists the alternatives, and the text on disk stays `m#`.
- The selected bank writes every change to its JSON file in
  `public/mpl-banks/` within a second (`PUT /api/mpl/banks/<file>`).
  Details in `docs/19_MPL_LIBRARY.md`.
- This assumes the Defaults row octave stays at 4. Changing it moves every
  bare note, so leave it alone unless Bill asks.

## Creative-user UI mandate (Bill 2026-08-18)

**The vantage point for ALL UI work is the creative user, not the
engineer.** A tool earns its place on screen by drawing the creative
person in with the effect it can produce. Tools sell themselves, their
use, and their application, the way a nurse offers instruments to a
surgeon: the right thing surfaced at the right moment, not buried in a
menu. Concretely:

1. **Never hide richness.** If a feature has depth (the + Action
   editor's event types, the skip authoring, the looper), the UI must
   ADVERTISE that depth at the point of use, not require the user to
   already know it exists. The 2026-08-18 example: skip-to-section was
   an unlabeled chevron in the transport row; its real nature (drops a
   persistent action) was invisible. Buttons that AUTHOR actions live
   with the action tools (+ Clip / + Action row), not with transport.
2. **Show, then let them choose.** Guidance appears as tips beside the
   work area, with images of what the result WOULD look like, rendered
   in an alternate plane over the navigation screen. The user can try
   the suggestion and continue, or go back. Try/continue and go-back
   are always present as GREEN and RED overlay objects.
3. **Recognize use patterns and offer the shortcut.** The app already
   instruments everything (activity log, play counts, RECENTS, action
   sequences, SS_DEBUG). A pattern the operator repeats is an offer
   waiting to be made, in this shape: name the observed flow, propose
   the macro or flow change, and quantify it ("Est savings: 5 steps,
   5 minutes"). After a few accepted runs, offer to automate it fully
   (e.g. nightly) with a report on instrumentation, resources, and
   priorities. The offer is a conversation, never a silent change.

## Business direction notes (Bill 2026-08-18)

Where this project may be headed, recorded so design choices can lean
toward it: use this exercise (a UI wrapper that makes Logic Pro easier
to exploit as a stage musician) to demonstrate AI tools applied to a
simple enterprise (perform, get paid), themed around a classic rock
band called "Tribal Spat" and their song "Glove the Smell."

The larger arc is the AI-first business: a kiosk fed only power and
resources that observes its environment (temperature, foot traffic,
buying capability), deduces the product (ice and ice water), sizes
itself to projected adoption, and continuously re-evaluates as
conditions change. A second sketch: a service bot charging $1 in
bitcoin for metered credits (priced at egress cost, $1 per GB of stem
downloads), with a non-transferable 10 cent OAuth-bound credit reloaded
nightly so the free tier hooks the habit and paying removes the
out-of-tokens message forever. Both de-risk with customers' money:
power users pre-buying larger credit blocks is market ground truth that
trumps theoretical projections and funds forward growth. When UI or
instrumentation decisions arise, prefer the option that teaches the
system to observe, quantify, offer, and adapt, because that is the
product being demonstrated.

## Writing style (Bill 2026-08-10)

Applies to everything Claude writes for this project: chat replies,
docs, commit messages, UI copy, comments, reports.

1. **Never use em-dashes.** Not "—", not "--" as punctuation. Use a
   comma, a period, a colon, or parentheses instead. (Existing files
   are full of them; do not mass-rewrite old text, just never add new
   ones.)
2. **Never use the word "delve"** in any form.
3. **Avoid stock AI phrasing and cadence** (the patterns AI detectors
   key on). Banned or suspect: "dive into", "let's dive in", "unlock",
   "unleash", "leverage" as a verb, "seamless(ly)", "robust",
   "game-changer", "elevate", "landscape", "tapestry", "crucial",
   "navigate the complexities", "in today's fast-paced world", "it's
   important to note", "in conclusion", "overall," as an opener,
   "not just X, it's Y" symmetry, "not only X but also Y". Also avoid
   the structural tells: rule-of-three lists in every sentence,
   bold-led bullet points for everything, uniform paragraph lengths,
   and closing summaries that restate what was just said. Write like
   a person who is busy: plain verbs, concrete nouns, varied sentence
   length, no filler.

## No-internet mandate (Bill 2026-08-16)

**No internet (almost guaranteed at a gig) WILL NOT IMPACT THE APP.**
The 2026-08-16 gig wedged the portal solid with no internet and the
reset button could not save it. Root cause, same as every prior wedge:
a synchronous fs call on a Drive/CloudStorage path while a request was
in flight. Offline, each such call blocks Node's event loop 30+ seconds
and EVERY request hangs behind it, including the reset that would have
fixed it. The preconditions for this failure mode must NEVER exist in
the App. Binding rules:

1. **Request paths never touch Drive synchronously.** No `existsSync` /
   `statSync` / `readFileSync` / `writeFileSync` / `readdirSync` on any
   path under `SIMPLE_STEM_ROOT` or CloudStorage inside a route handler
   or anything a route calls. ENFORCED AT RUNTIME: server.js wraps the
   sync fs functions; a Drive-path call during request handling
   increments `driveSyncViolations` (exposed on `/api/health`) and logs
   a `DRIVE-SYNC-VIOLATION` stack. The gig test FAILS on a nonzero
   count. New code that trips the counter is not done.
2. **Drive I/O a request truly needs goes through the bounded helpers**
   (`readMetaBounded` / `writeMetaBounded`: fs.promises raced against
   1.5 s read / 5 s write budgets). Reads DEGRADE (empty payload +
   `driveTimeout: true`, the song still plays); writes fail LOUD with a
   503. Never an unbounded await on a Drive path in a request.
3. **Operator-owned state lives on local disk**, not Drive
   (`~/.simpleStem-catalog/`: RECENTS.json, mirrors). Drive is for data
   shared with the Librarian, and the portal reads local mirrors of it.
4. **The pages load zero remote resources.** Every script, font, and
   icon is vendored under `public/vendor/`. No CDN tags, no favicon
   services, no runtime fetches to the internet. (lucide and Tone.js
   were already local; the AI-button favicons were the last stragglers,
   vendored 2026-08-16.)
5. **Every new feature states its offline behavior** in its PR/commit:
   what happens with no internet, and which drill check covers it.
6. **The acceptance gate is `./performer.sh drill`**: Wi-Fi off, full
   gig test, 2 s answer budgets on the page-load and song-load
   endpoints, an offline reset round-trip, Wi-Fi restored. VENUE READY
   or it does not go to a gig.

## Test mandate (Bill 2026-08-10)

Born from a practice-day cascade: frozen playback behind a happy pause
icon, silent cache eviction, and a diagnostics endpoint whose own sync
Drive reads wedged the event loop. These bugs must not reach a practice
again. **No change is "done" — and Claude must never say "all is OK" —
until the tests below have actually run.** A report that claims success
without stating what was tested and how is itself a bug.

**1. Minimal unit test — EVERY change, EVERY affected module:**

- `server.js` → `node --check`, then restart (or `/api/performer/reset`)
  and hit every touched endpoint with a real request: assert the
  response shape AND that it returns inside its time budget while
  `/api/health` stays <100 ms (event-loop liveness).
- `public/*.js` / `*.html` → `node --check` on the JS, reload the live
  page, exercise the changed feature in the running portal with DOM or
  behavior assertions, and finish with a zero-console-errors check.
- Parsers (MPL and friends) → run the parse suite: every syntax family
  plus the new construct, positive AND negative cases, in every page
  that duplicates the parser (console + desk must both pass).
- Python / shell scripts → `python3 -m py_compile` / `bash -n`, then a
  dry-run against real data before any `--go`.

**2. Regression pass — larger changes** (new subsystems, or anything
touching playback, cache, Drive I/O, timing, or a hot endpoint): before
declaring OK, re-verify the standing invariants — each one is a past
production bug:

- No sync Drive reads (`existsSync`/`statSync`/`readdirSync`/`readSync`
  against Drive paths) anywhere in the diff's hot paths. (2026-06-28 gig
  wedge; 2026-08-10 debug-logs wedge.)
- Offline contract: a library song plays end-to-end from `~/.bt-cache`.
- Playhead advances whenever the transport claims playing; the wedge
  watchdog banner appears on a forced stall and clears on recovery;
  the time readout stays single-format. (2026-08-09 00:00 flash.)
- The cache deletes NOTHING without the 30-second timed dialog.
  (2026-08-09 silent-prune mandate.)
- A song with null BPM / no tags stays visible in the library with all
  filters checked. (2026-08-10 tempo-filter vanish.)
- Every produced m4a is faststart (`moov` at front). (2026-06-28.)

**3. What automation cannot verify, say so.** Background/CDP tabs
cannot decode media or keep timers honest — playback feel, audible
timing, and micro-timing (feel marks) need Bill's ears in a foreground
tab. Never claim those verified; hand Bill a 30-second ear-check
instead, clearly labeled as the remaining step.

## Git & sync

The repo tracks **code only**; the big/transient data dirs are git-ignored (see
`.gitignore`). Recommended workflow:

1. Add a remote (e.g. GitHub) so the two machines exchange code:
   `git remote add origin <url>` and `git push -u origin main`.
2. On each machine: `git pull` before editing, commit small, `git push`.
3. The Studio Mac is the primary editor of `bt-construction-kit/`.

Caveat: the repo lives inside a Google-Drive-synced folder, so `.git` itself
syncs. To avoid corruption, **don't run git operations on both machines at the
same time**, prefer pulling from the remote over relying on Drive to sync code,
and ideally exclude `.git` from Drive sync if your client allows it.

Known friction: Drive can leave stale lock files in `.git` that block the next
git command. If you see `Unable to create '.git/index.lock': File exists` (or
similar), clear them:

```
rm -f .git/index.lock .git/HEAD.lock .git/objects/maintenance.lock
```

Most robust long-term: host the canonical repo on a remote (GitHub) and let each
machine pull from it, rather than trusting Drive to sync `.git`.

## Constraints & gotchas

- **Logic Pro 12 Stem Splitter produces 6 stems** (vocals, drums, bass, guitar,
  piano, "other") — *not* the 4 (vocals/drums/bass/other) that earlier Logic
  versions and most third-party write-ups describe. Don't assert otherwise in
  designs that hand off to Logic.

- **Memory (8 GB acquisition Mac):** don't pile heavy UI/agent work on it —
  that's what the two-machine split is for.
- **Hardcoded path:** `bt-construction-kit/server.js` sets
  `SIMPLE_STEM_ROOT = '/Users/wbn/ClaudeDrive/simpleStem'`. Verify this resolves
  on each machine; if usernames/mounts differ, this breaks. Worth refactoring to
  `os.homedir()` + `ClaudeDrive/simpleStem`.
- **One `queue_runner` at a time** (it holds `STEM_QUEUE/.runner.lock`); run it
  only on the acquisition machine.
- **Drive streaming latency:** first play of an uncached file on the Studio Mac
  is slow; the server caches to `~/.bt-cache`.

## Status & roadmap

Built and working: the webloc watcher; metadata generation (incl. clip windows
and the processing spec); the queue runner; portal enqueue + live queue
status; `studio.sh`; library cleanup + scanner hardening against ` (N)`
duplicates; client-side six-stem mix; per-stem XR18 routing; XR18 recovery
diagnostics + snapshot log; Chrome Quick Action ingest.

Deferred / future:
- **Loop construction kit.** A new feature when needed — operator picks an
  in-song range, the app slices the six stems at beat-aligned boundaries
  and stores the result in a future per-song `loops/` directory served
  through a new endpoint. The retired `loop_detect.py` from before
  2026-06-27 is not a starting point; this will be designed fresh against
  the current six-stem-only world.
- **ActionSequence model** (task #17) — replaces the freeform Action
  buttons with a typed, editable sequence.

## Push friction (Bill 2026-12-16)

Pushes that carry images can fail with RPC failed HTTP 400 on packs over
about 1 MB. Fixed permanently on both machines with git config --global
http.postBuffer 157286400. A push block written for a machine where that
may not be set includes git config http.postBuffer 157286400 before git
push; the line is harmless when already set.
