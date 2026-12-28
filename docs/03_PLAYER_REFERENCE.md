# Player reference

Every control on the player surface, region by region, named by its
on-screen label or tooltip. Hover any button in the portal for the same
text — the tooltips are the single source of truth and this document
follows them.

![Player overview](images/player_overview.svg)
*SCREENSHOT: full player surface with each region outlined and numbered — header row, visualizer, action bar, timeline, transport, LOOPER + pitch, mixer console, master rail*

## 1. Title and meta pills row

The top row of the player identifies the song and carries the playback-mode
pills.

- **☆ star** — favorite toggle for the loaded song. Filled ★ = favorited.
  The same star appears in the library row and the setlist sidebar; all
  three stay in sync.
- **Title — Artist** — the loaded song. **Double-click** the title or the artist to rename the song: two
  boxes open, **Enter** applies, **Esc** cancels. Only letters, digits, spaces and hyphens are accepted
  (a box turns red and says which character is refused), so no slash, colon, asterisk, quote or dot can
  reach a file name. The song's folder becomes `Title_Artist` (spaces as underscores); its `_SOURCE.m4a`,
  `_MPL.json` and `_MPL.mid` files, the cache copies, the setlists and gigs that use it, its grade and
  singer, and its drum-spiral favorites follow. A name that already exists is refused (songs are never
  merged), and if any step fails the earlier steps are undone. Not while the song is playing.
- **Drum Machine banner** — appears only while the drum machine is engaged:
  *"Drum Machine playing — press Play to switch back to the song."*
- **BPM pill** — the song's detected tempo.
- **Key pill** — detected key plus key signature.
- **Drum pill** — the drum-machine toggle. Tooltip: *"Left-click: drum
  machine ↔ backing track. Right-click: pick another pattern."* The value
  shown is the pattern file the server picked — the song's explicit
  `drum_pattern` if the band sheet set one, otherwise the metronome pattern
  closest to the song's BPM. Right-click opens the list of nearby patterns
  with the current one marked; picking one swaps it for this session
  without touching the song's saved metadata.
- **Backing pill** — plays the pre-mixed stereo backing track instead of
  the six stems. Tooltip: *"Left-click: play backing-track m4a instead of
  stems."* Enabled only when a backing track is matched to the song.
  Mutually exclusive with the drum pill.
- **Collapse player (chevrons-up)** — *"Collapse player (show more of the
  song list)."* Shrinks the whole player to just the title/BPM/key line.

The playback mode implied by the pills (stems / drum / backing) is
**remembered per song** across sessions.

![Meta pills](images/player_meta_pills.png)
*SCREENSHOT: close-up of the pill row with the drum pill engaged and its right-click alternates menu open*

## 2. Source variant picker

When a song exists in more than one form (stems plus legacy m4a variants),
a **Source:** chip row appears under the header. Click a chip to switch
which rendition is loaded. Most songs are stems-only and never show this.

## 3. Visualizer

- **SUM / STEMS toggle** (top-left of the canvas) — *"Toggle between summed
  waveform and 6 per-stem lanes (V/D/B/G/P/O top→bottom)."* SUM shows one
  combined waveform; STEMS splits the canvas into six lanes, each colored
  to its strip — much better for spotting entries and drops when teaching a
  part. The choice persists.
- **Zoom controls** (top-right overlay): **−** zoom out, **1×** badge
  (click to reset), **+** zoom in. Double-click the waveform to zoom in at
  that point; right-click resets to 1×. Sections, markers, and the
  playhead all stretch with the zoom so everything shares one time axis.
  Zoomed in, a **two-finger swipe left / right** (or **Shift + mouse wheel**)
  slides the view along the song, to look at the signals when timing section
  starts and ends (Bill 2026-12-07). The view stays where you slid it: while
  paused until you click the waveform, while playing for 4 s after the last
  slide, then it follows the playhead again. Vertical scrolling is untouched.
- **Moving the playhead** (click or drag on the waveform, or the timeline
  slider; Bill 2026-12-07) snaps to the nearest **measure** start; hold
  **Option** to snap to the closest **quarter note** (beat) instead, or
  **Shift** or **Control** to go exactly where the pointer is (needed to set SETSTART on a
  spot the grid does not know). Times before the grid's first beat or after
  its last are not snapped, so 0:00 stays reachable; a song with no beat
  grid is not snapped. Keyboard nudges are unchanged.
- **Buffering overlay** — if stems are slow to load you'll see *"Buffering
  Audio…"* with a **Play Anyway** button: *"Stop waiting; start with
  whatever has buffered."* (If you see this at all on cached songs,
  something is wrong — see [09_TROUBLESHOOTING.md](09_TROUBLESHOOTING.md).)

### Sections

Sections are the colored bands overlaid on the visualizer. While a song
plays (or is paused anywhere), press a **number key 1–9** to drop a section
divider at the playhead. Each number has a color and a default name:

| Key | Name | Key | Name | Key | Name |
|---|---|---|---|---|---|
| 1 | Intro (green) | 4 | Bridge (purple) | 7 | Outro (teal) |
| 2 | Verse (blue) | 5 | Solo (orange) | 8 | Break (gray) |
| 3 | Chorus (red) | 6 | Pre (yellow) | 9 | Tag (pink) |

- A marker always lands on the song's beat grid, so a looped section has no
  seam: placing or dragging one snaps it to the nearest downbeat (the 1 of
  a bar); zoomed in past 10× it snaps to the nearest beat instead, for
  finer placement. ← / → move a marker one bar, Shift + ← / → one beat.
- **Drag** a divider to move it, a measure at a time (Bill 2026-12-07): dragged
  left it lands on the earlier measure line, dragged right on the next one
  coming up, and it moves that way while you drag; past 10× zoom the same
  with beats. Hold **Option** while dragging to land on the nearest **quarter
  note**, or **Control** (or Shift) to land exactly where you drop it, with no
  snap (Bill 2026-12-07; the modifiers of the last mouse move count; Control
  does not delete, though it is a right-click on a Mac). **Click** a section label to rename or
  recolor it via the picker. Delete a divider with its **×** or a
  right-click; the previous section absorbs the gap.
- Sections drive the LOOPER, the **Skip to next section** transport button,
  and Cmd+J / Cmd+Shift+J jumps.

### Actions lane

The lane over the waveform also holds **action markers** — MIDI events,
clip triggers, lyric lines, and mixer changes that fire as the playhead
crosses them. Lane tooltip: *"Drag a divider to move it. Click x or
right-click a divider to delete. Use + Action below to add an action at
the playhead."*

![Visualizer and sections](images/player_visualizer_sections.png)
*SCREENSHOT: visualizer in STEMS mode with section bands, candidate ticks, and two action markers*

## 4. Action bar

The row directly under the visualizer. Left side — adding things at the
playhead:

- **+ Count-in** (next to + Clip) — puts a count-in in front of the spot the
  playhead is on, taken to the nearest beat of the song's grid. The four
  beats before the spot click, and the song, played from the top, starts at
  the first of those clicks instead of at 0:00 (the music of that bar plays
  under the count). One per song: press elsewhere to move it, press on it to
  take it away. It shows on the timeline as **4▶** and is kept by **SAVE**.
  With it, the older count-in before 0:00 does not play.
- **+ Clip** — *"Drop a Play Clip action at the playhead. Pick a clip and
  choose whether the clip STARTS at the playhead or ENDS at the playhead."*
  Opens a small picker: clip dropdown (from the Clip Library), anchor mode,
  a **Boost** menu (0 / +5 / +10 / +15 / +20 dB for quiet clips), and an
  optional label.
- **+ Action** — *"Open the Action editor pre-filled at the current
  playhead position."* The full editor: device (Helix / Logic Pro (IAC) /
  XR18), type (Program Change, CC, Note On/Off, Mute/Unmute stem, Play
  clip), channel, values, label, and a **Test send** button.
- **Place Lyrics (n) / Fetch Lyrics / Lyrics Placed** — one button, three
  states: **Fetch Lyrics** when the song has no lyrics (opens the editor),
  **Place Lyrics (n)** when n lines are waiting to be placed, and greyed
  out as **Lyrics Placed** when every line is on the lane (a click does
  nothing; right-click still opens the editor).
- **SETSTART** — for a song that does not start right away or on the beat
  (Relax). Put the playhead on the first beat of the first bar and press it;
  after a confirmation the beat grid starts there (the tracked beats from the
  nearest one on, moved so that beat sits exactly at the playhead, bar 1
  beat 1; their tempo drift is kept) and is saved to `metadata.json`
  `beat_grid` (`source: setstart`). Everything before the playhead goes:
  actions, section markers and lyric lines (INIT stays); the section that
  was playing at that spot moves to it. Times are not shifted, the audio is
  not touched. Existing markers after the spot are not moved: drag them (they
  snap measure by measure to the new bars) or nudge them with the arrow keys.
- **Auto Place** — shown when the song has lyrics text. Asks the server to
  run `lyricplace.py --one` for this song: speech recognition on the vocal
  stem (and on the SOURCE, `~/.bt-cache/SONG_SOURCES`, when the stem is
  missing or fewer than 85% of the lines are timed by one of their own
  words; the better of the two is used). The lines replace the placed ones
  (it asks first) one second before they are sung, in memory only: SAVE
  keeps them, and the toast gives the confidence. Needs `faster-whisper` and
  `numpy` for the server's python (`LYRIC_PYTHON`, `LYRIC_MODEL` override the
  python and the model, default `small.en`).
- **Clear Lyrics** — shown while lyric lines are on the lane. Takes every
  placed line off the timeline (it asks first, and saves at once); the
  lyrics text is kept, so Place Lyrics starts again from the first line.
- **Lines placed for you** — `lyricplace.py` (repo root) places a song's
  lyric lines from its vocal stem: speech recognition times the words
  heard, each line starts at its first matched word, pulled back to the
  start of the sung phrase, and shown one second early (`--lead`). It
  never touches lines placed by hand. By default it writes a song only
  when at least 85% of its lines were timed by one of their own words;
  `--min-confidence 0` writes every song with at least one such line (the
  library was done this way on 2026-11-27; each song's `lyrics_placed`
  note in `metadata.json` carries its confidence). For a song with no
  lyrics at all, `--transcribe` writes what is heard in the vocal stem as
  the song's lyrics (a new line at each pause) and places those lines the
  same way. Such lyrics are rough and are marked `lyrics_source:
  "transcribed"`: the song still counts as missing real lyrics, and lyrics
  pasted in the editor replace them. See the script's header for how to
  run it.
- Place Lyrics: *"Drop the next lyric line at the playhead. Tap
  multiple times within 2s to stack; tap after >2s to replace. Right-click
  to re-open the lyrics editor."* The first press fetches lyrics — the
  dialog offers search buttons (Google / Ultimate Guitar / AZLyrics) and a
  paste box for when the automatic lookup comes up empty. Each following
  press drops the next line at the playhead: the tap-along workflow.
- **Show Lyrics** — toggles the lyrics overlay; only visible once the song
  has lyric actions placed. (Keyboard: **Cmd+Shift+/**.)

Right side — managing the timeline as a whole:

- **counter** — how many actions are on this song's timeline; a **●** dot
  appears when there are unsaved changes.
- **INIT** — *"Capture the current mixer state as the song's initial state
  — also clears every other adjustment on the timeline; placed lyrics and
  sections stay."* Set your faders,
  mutes, and routing the way the song should start, then press INIT.
- **ACCEPT** — *"Drop a section marker at every auto-detected boundary
  (the faint ticks on the lane). Quick way to rough-in all sections;
  relabel/move/delete as needed."*
- **NEXT ▶** — *"Jump to the next library song that has zero saved
  sections — for working through the library in one sitting."*
- **Source boxes** (under M and S on each of the six stem strips; Bill 2026-12-07)
  — three checkboxes choose what the strip plays: **Logic** and **LALAL** (the
  stem from that stemmer) and **MPL** (the song's MPL part for the strip, the
  old MPL button; ticked with no stem = in place of the stem, with a stem =
  MPL+). One of Logic / LALAL is the stem in use (`stems_from.json`); the other
  is the other stemmer's version of the same stem, beside it as
  `extra_logic_<stem>.m4a` / `extra_lalal_<stem>.m4a` (put there by
  `python3 stemmers/adopt.py "<song>" --bank`, and kept in step with the song by
  `lalal-bank.js`); a box is greyed when the song has no such stem. Ticked
  sources play **at once**, summed ahead of the strip's fader, so the fader, M,
  S, tone and speaker buttons act on whatever is ticked; nothing ticked is
  silent. A song starts with the stem in use ticked; the ticks are not saved
  with the song. The visualizer follows them: the stem(s) ticked are drawn, and
  with both Logic and LALAL ticked the other version is drawn as a white
  outline over the bars of the stem in use, to see whether they line up (each
  is scaled to its own loudest moment). The extra rows below the strips stay as
  they were. The LOOPER plays the stem in use, ticks or not (it has no join with
  the other version yet). `strip-sources.js`.
- **SAVE** — *"Save all timeline actions to the song's metadata
  (auto-saves at song end)."* **SAVE writes to this computer only**
  (`~/.simpleStem-catalog/config/songs/<song>.json`), never to Google Drive,
  so it works the same with Drive slow or offline. Each song with edits not
  yet on Drive is queued, and the **Sync to GDrive** button (cloud icon with a
  count, in the mixer header) appears. Pressing it writes only the keys you
  changed (sections, mute and level settings, pitch, loop, count-in, lyric
  placement, singer ...) into that song's `metadata.json` on Drive; what the
  Librarian keeps in the same file is left alone. It never runs by itself, and
  it is disabled while a song is playing. Until you sync, what you saved here
  is what loads here. The same goes for setlists, gigs, song grades and
  singers, the tag list and the drum-pattern votes: each is saved on this
  computer and queued, and the button writes the whole file to Drive (or
  removes it there, for a deleted setlist or gig). SAVE also stores, with the song, every
  strip's settings: for the six stems and the six drum pieces the level,
  M, S, boost, tone and speaker buttons; KIT on/off; the output mode
  (Normal / All Amps / Split, Flip); and the MPL switches, MPL levels and
  MPL tracks. Loading the song puts them back. A song that has never been
  saved leaves the strips as the last song left them. Changing any of
  these lights the **●** dot. The stems' levels and mutes are also on the
  timeline (INIT and the fade markers), which goes on steering them while
  the song plays; once you move a stem fader or mute by hand, SAVE keeps
  that too (the timeline's own moves never count as yours). SAVE also
  keeps whether the lyrics overlay is shown (the **Show Lyrics** state);
  a song that never saved it opens with lyrics hidden.
  **While the LOOPER is on, nothing you change on the strips belongs to
  the song:** the dot stays as it was, SAVE stores the strips from before
  the loop, and when the LOOPER goes off (or you pause) the strips go back
  to how they were when it went on.
- **Clip pad** — the Clip Library's sixteen newest clips sit as small
  violet buttons round the edge of the transport panel. A click plays the
  clip on top of whatever is playing, without pausing it; a click on a
  sounding clip stops it. (The timeline's **+ Clip** action is different:
  it pauses the song for the clip.)
  The five steps at the end of the top row (**−20 −10 0 +10 +20**) set the
  level of every clip against the tracks, in dB; 0 is the clip as recorded,
  and a limiter keeps the louder steps from distorting. A clip plays on L/R
  and on all six amps.
  The **+** after the level steps opens the **Clips** panel: **Add files…**
  brings sound files in from the computer (wav, mp3, m4a, aiff; each becomes
  a clip), **▶** plays a clip, and a click on a clip's name puts it on the
  pad or takes it off (sixteen at most). Until you choose, the pad holds the
  sixteen newest.
- **CLEAR** — *"Remove every adjustment of this song."* Red for a
  reason. All action markers go, the INIT marker too; the faders and mutes
  are not touched (Bill 2026-12-07). The section markers and the placed lyric lines are
  kept (Bill 2026-12-07); **Clear Lyrics**, beside Place Lyrics, takes the
  lyrics off the timeline and sends Place Lyrics back to the first line.

![Action bar](images/player_action_bar.png)
*SCREENSHOT: the action bar with the + Clip picker open*

## 5. Timeline

Current time, a scrub slider spanning the song, and total duration. The
slider is aligned with the waveform above so the playhead and the thumb
track together. **Cmd+→ / Cmd+←** nudge the playhead ±5 seconds.

## 6. Transport

Left to right:

- **⏮ Go to beginning of song**
- **■ Stop**
- **▶ Play / Pause** (Space). Space works right after a click on a fader,
  a checkbox or a button too; only a box you type words or numbers into, a
  menu or a text area keeps the key. A held Space does not flip it again.
- **⏭⏭ Skip to next section** — *"bypass solos / interludes"*
- **⏭ Next song in the active setlist** (Cmd+])
- **⟳ Toggle Looping** — plain whole-song loop
- **Playback Speed** — shows the current rate (e.g. `1.00x`); opens the
  speed popover: a 0.5×–1.5× slider plus presets **0.5x · 0.75x · 0.9x ·
  1x · 1.1x · 1.25x**. Pitch follows speed (this is a practice tool, not a
  time-stretch).

## 7. LOOPER, click, count-in, and voice control

The LOOPER card sits next to the transport:

- **LOOPER** — *"Loop the current section (defined by section markers);
  click again to play through."* While engaged, the button shows the
  section's name and time range, playback wraps seamlessly at the section
  boundary, and the playhead follows the loop. **You can move the playhead
  while it loops** (the timeline, a click on the waveform, the arrow keys,
  the section keys, a section skip, a voice command): inside the looped span
  the loop goes on from that spot; in another section the loop moves to that
  section. The same holds for an armed loop with the transport stopped.
  Drag a divider of the looped section and the loop follows it.
  The loop's edges lock to the bar line when the divider is within three
  quarters of a beat of it. While the LOOPER is on (or armed), a heavy green
  frame on the timeline surrounds what is looping, and the same green frame
  (5 px, with its glow) is round the LOOPER button, round the LOOPER pane,
  round the LOOP SEAM panel, and round the LoopList button of the loop that
  is on, when that loop is in the list. With the LOOPER off all of them are
  gone. The LoopList shows the 20
  loops played for the longest (whole trips round times the loop's length,
  longest first; each button shows that time) and scrolls when they do not
  fit.
  **LoopList fades**: a LoopList button from silence fades its loop in
  over 1 second. Clicked while something is sounding, the sound fades out in
  a third of a second, the new loop's song loads, and the new loop fades in
  over 1 second (about half a second of silence between them on the
  Performer). The two loops do not sound together: the six stem players hold
  one song at a time.
- **Sections + / −** right of LOOPER (labelled) — loop this section and the
  next ones with it. The number between them is how many sections are looped
  together (**1** = this section alone, the default and the lowest: − is
  greyed out at 1). A running loop takes the new span at once, from the
  same first section, and stops at the last section of the song. A new song
  starts at 1; a LoopList button puts back the span its loop had.
- **Cycles + / −** left of LOOPER (labelled; Bill 2026-12-07) — how many times
  round the loop before the LOOPER lets go. **∞** is the default (until you turn
  LOOPER off; + is greyed out there). − goes ∞, 64, 32, 16, 8, 4, 2, 1 and is
  greyed out at 1: the loop is never zero times. + goes back up. When the
  last cycle reaches the end of the section the LOOPER switches itself off and
  the song plays on into the next section. Can be changed while looping (the
  dashboard then shows CYCLE n / N). **SAVE** keeps the count with the song
  (see **Saved loop**); a song with no saved loop starts at ∞.
- **Saved loop** — when you SAVE with the LOOPER set, the song keeps which
  sections are looped and the cycles. The next time the song opens, the
  LOOPER button is on and the green frame is round the saved section, with the
  label "saved loop … waiting for it". Play starts the song,
  enters the loop when the playhead reaches it, runs the saved cycles (all of
  them, or until you turn LOOPER off when the count is ∞), then the song plays
  on to the end. If you rewind to before the loop, it engages again. Pressing
  LOOPER while the saved loop waits removes it from the song; the count running
  out does not.
- **LOOPER dashboard** — a strip under the LOOPER card while the LOOPER is
  on: **CYCLE** (which time round is playing), **THIS CYCLE** (how far into
  it, and how long one cycle is) and **LOOPING FOR** (how long the loop has
  played since the LOOPER went on), all in MM:SS.
- **Click track** (alarm-clock icon) — *"Toggle click track (per-section:
  drives the section's click feel during playback)."* A click at song BPM
  for the current section; the count-in and click flags are stored on the
  **section**, not the whole song.
- **Count-in 4** (hash icon) — *"Count-in 4 beats for the current section
  before playback."* When engaged, pressing Play first plays four clicks
  at the song's BPM, **aligned so the fourth click lands right before the
  song's first real downbeat**. If the song has intro silence, the audio
  may start rolling under the count so the downbeat arrives exactly on
  beat 5 — trust the clicks. The setting saves with the song.
- **HOLODECK mic** — *"Click to start HOLODECK voice control."* Hands-free
  operation: with the mic engaged, say **"HOLODECK, …"** followed by a
  command — transport ("play", "stop", "next song"), mixer ("mute
  drums", "solo guitar"), sections, speed and pitch, and more. A small
  level meter under the icon confirms the room is being heard, and the
  HOLODECK Console panel shows what was recognized. Anything not prefixed
  with the wake word is ignored.

![LOOPER engaged](images/player_looper.png)
*SCREENSHOT: LOOPER engaged showing section name + range, click and count-in latched*

## 8. Pitch Fix — CENT and SEMI knobs

- **CENT** — fine pitch in cents (fractions of a half-step), **±50 cents in
  1-cent steps**. *"Drag up/down; double-click resets to 0."* The −/+
  steppers move 1 cent.
- **SEMI** — half-step pitch, **quantized to ½-step increments from −3 to
  +3** (13 stops). Drag, scroll, use the −/+ steppers, or arrow keys —
  every input snaps to the half-step grid. Double-click resets to 0.
- **RESET** — *"Zero both knobs — no pitch shift."*
- **Layout** — the name **PITCH FIX** is on top, **CENT** and **SEMI** side
  by side under it, **RESET** at the bottom.
- **Saved with the song** — SAVE keeps SEMI and CENT. Loading a song sets the
  knobs to its saved values, or to 0 if none were saved.

The combined value drives every stem's playback rate, so tempo and pitch
move together by design. The ±3 cap is deliberate: it covers the band's
vocal-range needs while keeping the dial precise; anything bigger should be
a re-render.

## 9. Stem Mixer Console

Visible when a stems song is loaded. Six channel strips — **Vocals ·
Drums · Bass · Guitar · Piano · Other** — plus a header of mixer-level
controls.

### Mixer header

- **UNSOLO** and **UNMUTE** — always in the header, dim while nothing is
  soloed or muted. *"Click to drop every solo at once."* / *"Click to drop
  every mute at once."* Both cover the six strips and the drum kit pieces.
  UNMUTE works as a click on each lit **M**, so the unmutes go on the
  timeline as they would by hand.
- **ALL FADERS 25% 50% 75% 100%** (SetAllFader) — put every fader of the
  console at that level at once: the six stems (as a click on each strip's
  preset would: heard, kept, one event per strip on the timeline) and the
  six drum kit pieces while the DRUM KIT row is on the page. A strip or
  piece that is on its MPL moves its MPL level, as its own fader does. A
  button has a green border while every one of those faders stands at its
  level, and loses it as soon as one is moved.
- The header's groups wrap when the console is narrow, and the four routing
  groups under it (OUTPUT, INSTRUMENT, INPUT ROUTING, MPL SOUND) sit side
  by side for as many as fit in a row, so the faders start higher up.
- **XR18 state badge** — live connection state from Web Audio's channel
  count: green **XR18 ACTIVE · 18 ch out** when the board is the default
  output; amber when the XR18 is connected but not the default output;
  red pulsing **XR18 ORPHANED** when the board has dropped to 2 channels.
  When the badge is not green, the routing buttons dim.
- **→ XR18** — *"Switch macOS default output to XR18 and reload the page so
  Chrome rebinds Web Audio to the new device. Does NOT touch the routing
  matrix — use this for quick A/B testing during XR18 recovery."*
- **→ Sys Out** — the same switch to *MacBook Pro Speakers*: *"use this to
  confirm the rest of the audio chain works while diagnosing an XR18
  problem."*
- **Snapshot (clipboard icon)** — *"Snapshot the full audio state (XR18
  probe, AudioContext, routing matrix, mixer state, per-strip gain) to the
  debug log so Claude can read it later. Click before AND after each
  diagnostic step so the log captures the transition."*
- **Flash Cache (hard-drive-download icon)** — *"FLASH CACHE — copy every
  song's six m4a stems from Drive into ~/.bt-cache so every song in the
  library plays end-to-end with NO wifi. Press this before leaving for a
  gig. Progress shows on the button itself; safe to repeat. Shift-click
  forces overwrite of existing cache files."*
- **Sound Check (bell icon)** — the round-the-horn channel check. It speaks
  *"Left, Right, One, Two, Three, Four, Five, Six"* onto XR18 outputs 1, 2,
  11, 12, 13, 14, 15, 16 in turn. If everything lands on the same speaker,
  the XR18's USB Sends/Returns map is sending all USB channels to Main LR —
  open X-Air → Setup → Routing → USB Sends/Returns and map USB 11–16 to six
  channel strips.
- **Restart (rotate icon)** — *"Restart the backend (performer.sh
  restart)."*
- **First aid (medical-briefcase icon)** — kicks the Mac's Core Audio
  daemon. Its tooltip IS the recovery ladder; the short form: **try a USB
  unplug/replug first**, then this button, then restart the backend, then
  power-cycle the XR18, then try a different cable/port. The full ladder,
  verbatim, is in the [Gig Day Runbook](08_GIG_DAY_RUNBOOK.md#the-first-aid-ladder).
- **Collapse (chevrons-up)** — *"Collapse mixer + visualizer; keep only
  title/BPM/key visible."*

![Mixer header](images/player_mixer_header.png)
*SCREENSHOT: mixer header with green XR18 ACTIVE badge and the seven header buttons labeled*

### Channel strips

Each strip is laid out as a compass around its fader, mirroring the stems'
positions on stage:

```
   ✱    V    🍭    (top — all amps, Vocals ch 11, swirl)
   O  [fader]  P   (corners — Other ch 16 / Piano ch 15)
   L  [fader]  R   (sides — Stereo Left ch 1 / Right ch 2)
   G  [fader]  B   (corners — Guitar ch 14 / Bass ch 13)
  +5 +10 D +20 +50 (bottom — Drums ch 12, flanked by boosts)
        M  S
   dark (tone) bright
  3 4 5 6 7 8 9 10 17 18
```

- **Fader** — the strip's level. The percentage readout sits under the
  track. This is the only volume that matters; master and boost multiply
  on top of it.
- **Routing letters (V / D / B / G / P / O / L / R)** — each button routes
  this stem to one XR18 output channel and lights when active. Tooltip
  pattern: *"Route vocals stem to Drums (ch 12)"* etc. The letters are the
  named outputs — **V**ocals 11, **D**rums 12, **B**ass 13, **G**uitar 14,
  **P**iano 15, **O**ther 16, plus stereo **L**eft 1 and **R**ight 2. A
  stem can go to several outputs at once; by default each stem is routed
  to its own home channel. Buttons beyond the current device's channel
  count are disabled (grey) until an XR18 is the output.
- **✱ (all amps)** — top left of every strip, the six kit strips included.
  Sends this strip to every amp (V, D, B, G, P, O) plus L and R; click
  again and the strip gets back the routes it had. On an MPL strip it
  sends the strip's notes to all five pitched Logic tracks instead.
- **🍭 (swirl)** — top right of every strip. Moves this strip from amp to
  amp round the ring (V→P→B→D→G→O), one step a second, starting at its own
  amp; L and R stay as they are. Click again to stop and put its amps
  back. A choice in OUTPUT ROUTING ends every strip's swirl, and starting
  one ends the OUTPUT ROUTING Swirl. On an MPL strip it hands the notes
  from Logic track to track; it is off on the Drums MPL strip and on kit
  pieces playing as MPL.
- **Tone dial** — under M and S on every strip. Centre is flat; turn right
  (drag up or right) for a brighter sound, left for less high end: a high
  shelf at 2 kHz, up to ±15 dB. Double-click for flat. Saved across
  reloads. The Drums dial also moves the six kit pieces, on top of each
  piece's own dial. Stem audio only: it does not change MPL notes played
  by Logic.
- **Numeric row (3–10, 17–18)** — the remaining XR18 outputs, for anything
  unconventional (wedges, recorder feeds).
- **Boost buttons** — four latching gain trims flanking the D button:
  - **+5 / +10** — live mix shaping. *"Boost this strip by +5 dB. Click
    again to disable; mutually exclusive with other boost buttons."*
  - **+20 / +50** — diagnostic probes, styled as "extreme". *"Boost this
    strip by +20 dB (~10x gain). DIAGNOSTIC — will clip real signal. Use
    to hear faint bleed."* Use them to answer "what's actually in this
    stem?" — e.g. hearing stem leakage buried in the noise floor.

  All four are one mutually exclusive latch per strip: off → +N → off, and
  selecting any one releases the others. Boost never moves the fader and
  is never recorded into automation.
- **Default setup** — a song that has never been saved starts from it: the
  six faders at 50%, no mute, no solo, no boost, dark/bright in the middle,
  every stem on its own speakers with the output mode Normal, and the MPL
  faders at 50% (at 0% when the song has no MPL). The drum kit pieces keep
  their levels and speaker buttons; their mutes and solos go off. A saved
  song gets its own mix instead.
- **Strip name** — double-click the name at the top of a strip to rename it
  for this song (for example **? → Organ**: the Other strip is named **?**
  until the song names it; up to 12 characters; Enter keeps it, Esc leaves
  it, an empty name puts the stem's name back). The
  name is part of the song's mix: the unsaved dot lights and **SAVE** stores
  it in the song's `metadata.json` (`mix.stems.<stem>.label`). Another song
  shows its own names.
- **M / S** — mute and solo. Solo mutes everything else; multiple solos
  are allowed; **UNSOLO** and **UNMUTE** in the header clear them all. M and S
  are stored with the song by **SAVE**, with the rest of the strip settings. Keyboard:
  **Cmd+1…6** mute, **Cmd+Shift+1…6** solo (V, D, B, G, P, O order).

![Channel strip](images/player_channel_strip.svg)
*SCREENSHOT: one channel strip annotated — routing compass, boosts, M/S, numeric row*

### INPUT ROUTING and MPL strips (2026-11-23)

The routing block has a third row, **INPUT ROUTING: MPL | STEM**. MPL puts every strip that has an MPL part
on MPL in place of its stem (MIDI to Logic Pro); STEM puts every strip back. While a song plays the switch
happens on the next bar. A strip on MPL keeps its layout and gains: a fader that sets note intensity with its
own value, the sequence controls under M and S (octave, backwards/forwards, the MPL text, an AI request box),
**Song | Exact** with the score of each version, a blue LED that lights on every note, and speaker buttons
that choose the Logic tracks the notes go to. All of it is described in
[19_MPL_LIBRARY.md](19_MPL_LIBRARY.md).

## 10. Master volume rail

The thin rail on the far right edge: a full-height vertical **MASTER**
slider with a live percentage at the top. It scales every strip
proportionally — strip gain is always `fader × master × boost` — and the
master output a second time on a square curve, so what is heard follows the
slider to the third power. The dB figure beside the percentage is that
real level (corrected 2026-11-23; it used to show the square curve only).

## 11. Odds and ends

- **Scroll-to-top button (↑)** — floats bottom-right when you've scrolled
  into the library: *"Scroll back to the visualizer."*
- **Brand chip** (top of the sidebar) — `simpleStem` plus the
  **Performer · Librarian** view toggle (Cmd+Shift+U) and the build stamp
  (`V1.MMDDHHMM`). An **Update** button appears when newer code is on disk.
- **Browser tab title** — the loaded song's title ("Mark5" when none, "Mark5 Librarian" on the
  Librarian) plus a marker: **· only** when it is the one open Mark5 tab, **· #1 of 2**, **· #2 of 2** and so on
  when several are open, oldest first. The build stamp is on the page, not in the tab title.
- **Tab bar** below the player: **Library · Setlist · Loop Library · Clip
  Library**. The Setlist tab hosts the AI Setlist Builder (describe the gig
  in prose, query chatbots, save the result as a manual setlist); the Loop
  Library and Clip Library tabs manage per-instrument loops and ad-hoc
  clips for the sampler.

## Drum kit (2026-11-21)

A song that has Logic Pro 13 kit-piece stems (`kick.m4a`, `snare.m4a`, `hihat.m4a`, `toms.m4a`,
`cymbals.m4a`, `percussion.m4a` in the song folder, beside the six stems) shows a **DRUM KIT** panel under the six strips. Songs without them
show nothing new.

- **KIT** — on (the default since 2026-11-23): the six pieces play with the whole drum stem, each on
  its own fader (until 2026-11-30 they played in its place). **M** on the Drums strip silences the whole
  stem and leaves the pieces. Off: the whole drum stem plays alone. The choice is remembered.
- **Each piece also has** the boost buttons (+5, +10, +20, +50 dB, one at a time) and an **MPL nn%** button
  that swaps the piece's audio for its MPL transcription; hold it (or Option-click) to hear both. The number
  is how much of the transcription lines up with the audio. See
  [19_MPL_LIBRARY.md](19_MPL_LIBRARY.md), "INPUT ROUTING: MPL | STEM, and MPL strips".
- **The Drums strip is the kit's master level.** Its fader, S and boost scale all six pieces. Its **M does
  not mute the pieces** (2026-11-29): mute the drum track and each piece still follows its own M and S, so
  S on Hi-Hat plays the hi-hat alone.
- **Each piece has a strip built like a stem's**, in the order Kick, Snare, Toms, Hi-Hat, Cymbals, Perc: the
  ring of buttons (L and R are the mains, V D B G P O the six amps; a lit button sends the piece there, and
  an amp gets the piece's left and right mixed to one signal), a fader with the 100/75/50/10/5 buttons,
  M and S, and a level fill. A fader rests at 80 %, which is the level the piece has in the drum stem.
  **S** on a piece is a solo like a stem's (2026-11-30): everything that is not soloed goes silent, that is
  the other pieces, the whole drum stem and the other stems; the mixer's clear-solos button drops it too.
  It counts only while the kit row is in use, so it cannot silence a song without pieces. **M** on a piece
  silences that piece only; the whole drum stem keeps playing.
- **Spread** puts one piece on each amp round the circle — kick D, snare V, toms G, hi-hat P, cymbals O,
  percussion B — and every piece on L and R. **Drum amp** puts all six back on D. **Stem → mains** puts
  the whole drum stem on L and R only and each piece on its own amp only, so the mains carry the full kit
  and nothing plays twice in one speaker.
- Output Routing **Swirl** takes the kit pieces round the amps with the stems (their own amps come back
  when it ends). All Amps, Split and Flip move the six stems, not the kit pieces.
- In the LOOPER the six pieces loop beside the whole drum stem, so their faders, M and S work
  in a loop as they do in the song, and a muted Drums strip leaves them playing. Where the app
  silences the drum stem for MPL as the drum track, the pieces are silent too.
  Every loop buffer (six stems, six pieces) starts at one set time on the audio clock, so a piece
  sits exactly on the drum stem. If the loop starts before the pieces are there (a LoopList button
  on another song) or with KIT off, the pieces join the running loop when they arrive or when KIT
  is switched on; the loop plays on from where it is.
- If a piece cannot play (still loading, missing), the whole drum stem plays instead, so the drums
  never drop out. Pieces are cached for gigs with the rest of the song's stems.

Code: `public/kit-drums.js`; the pieces come from `/api/audio/stems/<song>/<name>.m4a`, the route that serves the six stems.

### Logic 13 stems are the song's stems (2026-11-23)

The Logic Pro 13 stems (vocals, drums, bass, guitar, piano, other) replaced the earlier stems in the song
folder on 2026-11-22. Since 2026-11-23 the six kit pieces and the per-stem MPL files sit in the song folder too;
there is no `logic13/` folder. The bulk stem cache and the
cache-on-play both stop when less than 4 GB is free on the Performer (`PRECACHE_MIN_FREE_GB` in `server.js`).

**LALAL.AI stems instead of the kit (2026-12-04).** A song whose drum stem is LALAL.AI's has no kit pieces (LALAL has no kick,
snare, toms, hi-hat or cymbals), so the kit row is not shown for it. In its place is a "LALAL.AI STEMS" row (`lalal-bank.js`)
with one fader for each extra stem LALAL found beside the six (synthesizer, electric_guitar, ...), titled with the name from
its file. The extras are listed in `STEMS/<song>/lalal_bank.json`, written by `stemmers/adopt.py`. Faders start at 0% (the
extras overlap the six); M and the amp buttons work; the extras follow the Drums strip's transport. No S, tone dial or LOOPER.

**Both stemmers' stems (2026-12-07).** For a song that has both a Logic and a LALAL.AI set in `STEMMERS/`, the same row (now titled
EXTRA STEMS) also has a fader for each of the six that the other stemmer made (`logic vocals`, `lalal guitar`, ...), 0% until raised,
so the two versions of a stem can be mixed or compared by ear. `adopt.py <song> --bank` copies them beside the six as
`extra_logic_<stem>.m4a` / `extra_lalal_<stem>.m4a` and lists them in `lalal_bank.json`; songs with only one set are unchanged.
