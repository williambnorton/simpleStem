# The Sound Desktop — a drag-and-drop paradigm for Mark5

*Brainstorm, 2026-07-12. Rollback point if the experiment fails:
`git checkout snapshot-2026-07-12-pre-desktop`. Interactive prototype:
`http://localhost:3000/desktop-proto.html`.*

## The one-sentence idea

Extend the Mac desktop metaphor so that **folders are nouns, machines are
verbs, and dropping a noun on a verb applies the function** — with sound as
a first-class sense: every object can be *auditioned*, and every machine
*sounds like what it does*.

The deep insight is that Mark5 already lives this way on disk:
`INCOMING_WEBLOC/` is a hot folder, `STEMS/<song>/` is a document, the
pipeline scripts are machines. The desktop UI just makes the existing
architecture *visible and grabbable*.

## The grammar (what makes drops predictable)

The user should never have to guess what a drop does. Five rules give the
desktop deterministic physics:

1. **Noun → Verb = transform.** Dropping a folder (or URL, or selection)
   onto a machine runs that machine. The machine never destroys its input;
   the result appears as a NEW folder sliding out of the machine, or as
   new files inside the dropped folder (badged as updated).
2. **Noun → Noun = containment.** Dropping a song folder onto a setlist
   folder adds it. Dropping a setlist onto a gig binder adds the set.
   Order is position; duplicates bounce off with a thunk.
3. **Verb → Noun = install a watcher.** Dropping a machine onto a folder
   turns the folder HOT: everything that lands there afterwards is
   processed automatically (this is exactly `webloc_watch.sh` today — the
   Librarian is a machine permanently dropped on `INCOMING_WEBLOC/`).
4. **Type plates.** Every machine's intake is a shaped *plate* (slot, tray,
   turntable) and every noun carries a matching *badge* (link, waveform,
   folder-with-waveform, list). A drag that can't legally drop shows the
   plate greyed; a legal drop target glows and plays a soft "open" tone.
   The type system is iconography, not documentation.
5. **Everything auditions.** Select any object and press Space (Quick Look
   for sound): a folder plays 3 s of its mix, a stem badge plays its stem
   solo, a setlist plays 0.5 s of each song like riffling a book. Machines
   hum their idle sound on hover; while working they play their work sound
   (the Stemcutter saws, the Tagger ticks checkboxes).

## The machines (each one maps to something that already exists)

| Desktop object | Looks like | Input plate | Output | Existing code |
|---|---|---|---|---|
| **Stemcutter** | a jukebox with a saw blade | URL slot | `BackingTrack/` folder: `source.wav`, six stems, empty `metadata.json` | `webloc_watch.sh` + `stem.sh` + Logic Pro Stem Splitter |
| **Tagger** | a machine with checkboxes on its cover | folder tray | fills `metadata.json`: bpm, key, song details, empty section breaks, stem-mix trims, play count, last-played | `metadata.py` + `mpb_sync.py` + portal edits |
| **Click Forge** | an anvil with a metronome | folder tray | beat grid + click/count-in defaults into the folder | visualizer beat tracker + click actions |
| **Setlist Press** | a ring binder press | multi-folder tray | `Setlist/` folder of aliases, ordered | `SETLISTS/*.json`, Make-Gig-from-selection |
| **Gig Binder** | a road case | setlist tray | `Gig/` case; closing the lid = Flash Cache (offline contract) | `GIGS/*.json` + precache |
| **The Amp** | XR18 face with glowing valves | any playable noun | PLAYS it; its knobs are the live master/strips | the portal player itself |
| **Loop Lathe** | a lathe | section selection | `loops/` kit in the song folder | section looper + overdub |
| **Librarian** | a little robot | drop ON a folder | that folder becomes hot (rule 3) | `librarian.sh` daemons |

## The Library folder and the self-improvement loop

`Library/` is `STEMS/` seen honestly: a folder of song folders. Your
instinct about per-folder `claude.md` + git is the strongest part of this
paradigm, and it generalizes:

```
Library/
  Friend_of_the_Devil/
    vocals.m4a … other.m4a, source.wav
    metadata.json
    claude.md        ← standing instructions FOR THIS SONG ("JD sings it,
                        keep piano low, the bridge section marker tends to
                        land early — check it after re-stems")
    runlog.md        ← append-only: every machine that touched this folder
                        writes what it did, what it noticed, what to try
                        next time (self-improvement guidance for the next
                        Claude run over these files)
    .git/            ← per-song history: every metadata change, section
                        edit, and lyric pass is a commit; "go back a
                        version" works PER SONG
```

Machines read `claude.md` before acting and append to `runlog.md` after.
Reinforcement becomes tangible: the Tagger notices its last bpm guess was
hand-corrected (it's in the git history), says so in `runlog.md`, and
weighs the correction next time. This is HOLODECK's tap-training pattern
promoted to the whole pipeline.

## Sound as a desktop dimension (the genuinely new part)

- **Audible drag.** While dragging a song folder, its mix plays faintly
  *from the pointer* (pan follows x-position). Dragging vocals-badge only
  plays vocals. You can literally hear what you're holding.
- **Machines have voices.** Idle hum on hover, work sound while running,
  a completion chime in the KEY OF THE SONG they just processed (the
  Stemcutter finishing Friend of the Devil chimes in E).
- **Spatial mixing.** Objects placed left/right of the Amp pan there;
  distance from the Amp is send level. A rehearsal "mix" can be arranged
  ON THE DESK before touching a fader.
- **The desk is a soundboard.** Cmd-space on empty desktop plays the room:
  every hot folder ticks, every queued render whirs — a 5-second audio
  status report of the whole pipeline, no eyes needed.

## Two implementation paths (not exclusive)

1. **The real Finder** (data-first, zero new UI): the folders already live
   on Drive. Add per-song `claude.md`/`runlog.md`, install Folder Actions
   (or the existing watchers) so real Finder drops trigger the pipeline,
   and ship custom folder/machine icons. Weak on sound + animation, but it
   works TODAY with the two-machine split unchanged.
2. **The desk in the portal** (the prototype): a full-screen "desk" page in
   bt-construction-kit with the machines drawn as objects, real drag
   physics, sound, and the same server endpoints doing the work
   (`/api/enqueue`, `/api/song/:base/*`, `/api/gigs`). This is where the
   audible-drag and spatial ideas live.

## Prototype

`bt-construction-kit/public/desktop-proto.html` — self-contained demo of
the core loop you described. **The Stemcutter is REAL**: drop an actual
`.webloc` from Finder (or drag a YouTube link from another window) onto it
and the URL is extracted and POSTed to `/api/enqueue` — a genuine webloc
lands in `INCOMING_WEBLOC/` and the pipeline renders it. The demo chip
shows the rest of the grammar: drag the YouTube URL chip onto the
**Stemcutter** → it saws → a **BackingTrack folder** pops out (open it:
m4a stems + an empty metadata card) → drag that folder onto the **Tagger**
→ checkboxes tick → metadata card fills (bpm, key, sections, mix trims,
plays, last-played) → drag the folder into the **Library**, which shows
each song folder carrying `claude.md` + `runlog.md` + git badges. Illegal
drops bounce. Every step makes its sound. No real pipeline is wired — it's
the grammar made touchable.

## The stage rig (2026-07-15)

The desk now also draws the Performer's live audio architecture as an
animated signal-flow diagram. Four new objects — MICS 🎤, INSTRUMENTS 🎸,
MAIN L/R 🔊, AUX 1–6 📢 — join the existing XR18 and Logic Pro, wired by
an SVG layer with flowing dashed strokes: yellow XLR runs from mics and
instruments into the XR18, a green USB pair loops the 18 channels up to
Logic Pro's mixer and the mix back down, a green "stems · 18 USB returns"
run from The Amp (the portal) into the board, and orange output runs fan
to Main L/R (front of house) and AUX 1–6 (six monitor wedges — the click
routes to the drummer's wedge). Wires re-anchor when objects are dragged.
Hover any rig object for its leg of the chain; double-click opens
X-AIR-Edit, where the real inputs, main bus, and AUX sends live.

## The Object Browser (2026-07-15)

Double-click the GIG BINDER and the desk opens an object browser over
the live-use hierarchy: Gig → Setlist → Song → Sections + timeline
actions, with standalone setlists (manual and YouTube-synced) as a
second root. Everything is an OBJECT — click any node and the inspector
shows its properties (a song shows artist, bpm, key, singer, readiness,
drum pattern, favorite, and whether it honors the offline-cache
contract) and its executable methods as buttons: reveal the song folder
in Finder, toggle favorite, open the source video, precache a whole
setlist's stems, and fire a timeline MIDI action onto the real wire
right now. Song timelines load lazily and show placed sections and
actions (including lyric lines) at their timestamps. Right-clicking any
object in the tree pops the same method menu, invokable in place; the
bottom of the browser is an ALL PROPERTIES strip showing every field
the selected object carries (long values click to expand).

## Remembered layout (2026-07-15)

Every machine on the desk can be dragged anywhere and STAYS there —
positions are stored as viewport fractions in the browser
(`desk.layout.v1`), so your arrangement survives reloads and window
resizes. Right-click any machine → "↺ Reset desk layout" to go back to
the defaults.

## The surround (2026-07-15)

The desk is framed by always-on property surfaces, updated once per
minute: a right-hand RACK column with one panel per physical device
(XR18, Helix Stadium, Ditto X4, Logic Pro) showing a green border when
the device is online, its live values (console name, firmware, current
snapshot, Main LR and AUX levels over OSC), and the complete MIDI
instrumentation map from the research in docs/14_XR18_CONTROL.md; and a
bottom DOCK covering the virtual components (MacBook host, MIDI
sidecar, Librarian daemons, render queue, library/catalog/gigs). No
selection needed — the surround is the system's live spec sheet, and
clicking any panel opens the object's full card.

## Two halves, big numbers and alarms (2026-12-29)

Bill: "I want the icons and more importantly the font to be much larger. I also want to see the processs in the
two halves - the librarian and the performer. I want it to be visually clear from the living reflection of the
processes that these two halves work independently. Goal: Have big number stats that show proceeding progress to
goal", and "#songs, #songs with Logic Pro stems, # songs with all LALAL.AI stems. Give me instrumentation showing
proof of state, highlighting stuck of bad operations, all should be detected from instrumentaiton."

- **One text size, `--fs`.** Every size on the page hangs off it. The script sets it from the window: about 1.15% of
  the width, less when the window is short (1.83% of the height), so the whole desk fits one screen with no scroll.
  At 1920 x 1010 that is 18.5 px: icon names 16 px (were 11), the line under them 14 px (were 10), the big numbers
  55 px, rack and dock 12 px (were 9.5 and 10). A reload after resizing the window lays it out again.
- **Two frames.** LIBRARIAN (gold, left, a third of the width) and PERFORMER (green, right). Each has a header with
  its own pulse, a row of big-number tiles, a stage line, the stage icons on a grid (three rows; three columns left,
  five right), a row of service lights and up to three alarm lines. DRIVE sits alone in the gap: the only thing the
  two machines share. The MIDI rack is inside the Performer's frame; the dock runs along the bottom.
- **Where each icon stands**: Librarian: URL, QUEUE, LIBRARIAN / TAGGER, CATALOG, SONGLIST SHEET / LALAL.AI (new),
  DOCS. Performer: STEMCUTTER, LOGIC PRO, LIBRARY, CACHE, GIG BINDER / MACBOOK, THE AMP, XR18, MAIN L/R /
  INSTRUMENTS, HELIX, DITTO, MICS, AUX 1-6. Icons can still be dragged; positions are remembered under
  `desk.layout.v2` (the v1 positions are left in storage, unused).
- **The Librarian's numbers** come from what the Mac mini wrote itself (`/api/librarian/state`: heartbeat file,
  CATALOG.json, the sheet-sync report) plus the LALAL sets that have arrived: SONGS, ALL LALAL STEMS (n of N, bar,
  songs to go, when the last set arrived, how many in 7 days), LINKS IN. The stage line splits the library into
  "no stems yet", "Logic only", "Logic + LALAL".
- **The Performer's numbers** come from `GET /api/desktop/progress`: LOGIC PRO STEMS (n of N), CACHED FOR A GIG (the
  cache pass), RUNNER QUEUE, DISK FREE, and chips for six stems, kit pieces, source, MPL and the LALAL level file.
- **`GET /api/desktop/progress`** reads local disk only (no Drive): one readdir per song folder in
  `~/.bt-cache/STEMS` and a stat per `.m4a`, kept for 60 s; beside it the server's in-memory readings (services,
  queue snapshot, cache pass, free disk, blocking-Drive-call count). A song has Logic's stems when its six `.m4a` are
  there and at least 1 KB each; it has "all LALAL stems" when LALAL's six and Logic's six are both in the folder
  (six `extra_lalal_*.m4a`, or six `extra_logic_*.m4a` where LALAL's are in use). File names outside the convention
  and empty stems are listed.
- **Stuck and failed** (amber, then red; first guesses, in `STUCK` at the top of the block): no heartbeat for 150 s
  (the whole Librarian frame turns red and its icons grey; the Performer's frame does the same when the server stops
  answering for 20 s); a service not running; catalog older than 2 h / 6 h; sheet sync 26 h / 50 h; no new LALAL set
  for 24 h / 72 h; a song without stems for 1 d / 7 d; a link waiting 15 min; a queue job or cache pass running
  30 min; no cache pass for 2 h; cache-pass failures; disk under 20 GB / under the 4 GB caching floor; any blocking
  Drive call. An alarm outlines its own icon and is listed under its half.
- **Proof.** Click a tile, a stage, a chip or the alarm lines: a card gives the count, the songs behind it, and how
  and when it was read.
- Not built: thresholds as settings; the Librarian reporting its own LALAL progress (the count is read from this
  Mac's copy of the song folders, up to an hour behind Drive); `lalal_bank.json` is not copied by the cache pass, so
  the "LALAL level file" chip counts only the songs banked on this Mac.

## Open questions for round two

- Does the desk REPLACE the library tab or live beside it? (Suggest:
  beside — the desk is for curation days, the list for gig nights.)
- Undo semantics: is dragging out of the Library a *remove* (scary) or an
  *alias* (safe)? Suggest: everything is aliases except explicit trash.
- Do machines queue visibly (a chute of pending folders, like the render
  queue today) — and is THAT the Librarian dashboard reborn?
- How far to take spatial audio before it's a gimmick? (Audible drag:
  clearly useful. Key-of-song chimes: delightful. Distance-as-send-level:
  needs a trial.)
