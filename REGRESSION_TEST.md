# Mark5 regression test — the full regimen

> Updated 2026-11-23: the app is called Mark5; ingest no longer renders stems (Demucs is gone). A new
> song is fetched, queued for Logic Pro stemming and playable as the original stereo until that run.
> Tests I3, I4 and I6 below are reworded for that.
>
> Updated 2026-12-16: the 6 STEMS, WiFi, SOURCE, DrumJam and date/time tiles were removed from the top row on 2026-12-14. SRC1, SRC2, SRC3, SRC6, SYS3 and DJ10 are reworded for the five tiles that are left (BPM, KEY, DRUM, MPL DRUMS, BACKING). Added HLP1 and LAY1.

When Bill says **"REGRESSION TEST"**, Claude runs this end-to-end suite
against the Performer and Librarian using computer-use / Claude-in-Chrome,
and reports a PASS/FAIL table + a bug list. Results files are named
`REGRESSION_RESULTS_<date>.md`.

## Phases and rationale

The order is deliberate. Four principles:

1. **Cheapest checks first, fail fast.** Static gates take seconds and catch
   code rot before any UI work. A syntax error found in Phase 0 saves an
   hour of confused browser testing.
2. **Environment before features.** The July 2–4 wedges proved that a hung
   coreaudiod makes EVERY feature test fail with misleading symptoms. Phase
   1 must pass — especially P7 — before any playback result is meaningful.
3. **Overlap the slow path.** An ingest takes minutes. Kick ingest off
   in Phase 2, test everything else while it cooks, verify the result at
   the end (I4–I6).
4. **Mutating and system-level tests last, with restoration.** Anything that
   writes metadata gets restored (stars, singers, modes). Anything that
   recycles processes (restart round-trip) runs after the feature suites so
   a restart bug can't invalidate them. Destructive/physical tests (Wi-Fi
   radio flip, kick-coreaudiod, USB replug) are OPERATOR-ONLY — automation
   must never sever its own control channel or degrade the rig.

| Phase | Suite | Why it exists |
|---|---|---|
| 0 | ST — static gates | catch broken code before touching the app |
| 1 | P — pre-flight environment | nothing else is meaningful if this fails |
| 2 | I1–I3 — ingest kick-off | start the slow path early |
| 3 | L — library | the operator's main navigation surface |
| 4 | PB — playback core | the reason the app exists |
| 5 | SRC — playback sources & mode pills | transport must control what's sounding |
| 6 | DM — drum machine | live rehearsal workhorse |
| 7 | LC — looper & count-in | practice tools; historically skip-prone |
| 8 | SL + GR — setlists, gigs, rename | gig-night navigation |
| 9 | LB — librarian dashboard | curation visibility + pipeline truth |
| 10 | SYS — system controls | restart, snapshot, Wi-Fi, caffeinate |
| 11 | R — robustness | rapid-fire and recovery behavior |
| 12 | I4–I6 + OC — ingest completion & offline contract | the gig guarantee |

## Phase 0 — Static gates (ST)

| ID | Test | Pass criterion |
|---|---|---|
| ST1 | JS syntax | `node --check` clean on server.js, app.js, visualizer.js |
| ST2 | Shell syntax | `bash -n` clean on performer.sh, librarian.sh, queue_runner.sh, stem.sh, webloc_watch.sh, autoupdate_librarian.sh, librarian_heartbeat.sh |
| ST3 | Inline HTML JS | librarian.html script blocks parse (`new Function`) |
| ST4 | Catalog conformance | server boot log has no `[catalog-conformance] DRIFT` |
| ST5 | Git hygiene | working tree state known; no unexpected foreign edits |

## Phase 1 — Pre-flight environment (P)

| ID | Test | Pass criterion |
|---|---|---|
| P1 | Chrome connected via MCP | `list_connected_browsers` returns ≥ 1 device |
| P2 | Performer server alive | `GET /api/health` returns 200 fast |
| P3 | Build stamp is current | version chip matches newest code mtime; no Update chip pending |
| P4 | bt-cache populated | `GET /api/cache/status` running:false, done==total, failed==0 |
| P5 | Librarian portal alive | `GET /librarian` returns the page |
| P6 | Boot precaches all succeeded | perf-server.log has no `precache] failed:` line |
| P7 | Media pipeline sane | a generated WAV blob reaches `readyState ≥ 3` in < 2 s in a throwaway `Audio()`. **If this fails, STOP and run the first-aid ladder (docs/postmortem_hangs.pdf) — no playback result below is meaningful.** |
| P8 | Gig test verdict (added 2026-08-14) | `./performer.sh test` prints GIG READY (exit 0). One command covering services, health latency budget, offline cache sample, faststart, XR18, sidecar, disk, power |
| P9 | Disk headroom (added 2026-08-14) | `df -k` shows ≥ 20 GB TRULY free on the Data volume. Finder's number includes purgeable and lies: the 2026-08-09 15 GB state evicted Drive files, failed 8 renders, and wedged coreaudiod |
| P10 | XR18 audio function alive (added 2026-08-14) | `/api/audio/xr18-status`: present AND channels > 0. Present with 0 channels = the mixer's USB audio engine crashed: POWER-CYCLE THE XR18 (Mac reboot re-enumerates the same half-dead device). Absent = cable/power |

## Phase 2 — Ingest kick-off (I1–I3)

Reference playlist: `https://www.youtube.com/playlist?list=PL87YY3OyC-86tLauIcFi0T1e0kY34_nvm`.
Search the library FIRST and pick a video whose slug is NOT already present;
if all are present, pick any well-known song absent from the library.

| ID | Test | Pass criterion |
|---|---|---|
| I1 | Drop a YouTube URL (portal ingest box) | INCOMING_WEBLOC sees a new `.webloc` within 5s |
| I2 | Watcher decomposes | STEM_QUEUE gains an entry within ~90s (Drive sync included) |
| I3 | Ingest starts | `/api/queue` shows `processing` non-null (or header chip shows the job) |

## Phase 3 — Library (L)

| ID | Test | Pass criterion |
|---|---|---|
| L1 | Row count matches API | header "Found N" == `/api/library` length |
| L2 | Search filters | typing "tickets" reduces to matching rows |
| L3 | Column sort | Title asc on first click, desc on second |
| L4 | Star persists | toggle ☆, reload, still ★ — then restore |
| L5 | Singer pulldown persists | set Matt, reload, still Matt — then restore |
| L6 | Drum chip | `120@130`-style chip renders for songs that have it |
| L7 | Null-BPM visibility (added 2026-08-14) | a song with bpm null and no tempo tag stays listed with every filter checkbox checked (2026-08-10: a cache-rebuilt song vanished through both tempo buckets) |
| L8 | Filter arithmetic (added 2026-08-14) | unchecking a singer box drops "Found N" by exactly that singer's count; re-checking restores the full count |

## Phase 4 — Playback core (PB)

| ID | Test | Pass criterion |
|---|---|---|
| PB1 | Song load | 6 stems reach readyState ≥ 3 in < 2s |
| PB2 | Play | audio starts; currentTime advances |
| PB3 | Pause | freezes; position preserved |
| PB4 | Resume | continues from saved time |
| PB5 | Seek | all 6 stems land on the target, spread < 0.05s |
| PB6 | Mute | stripGain → 0 for that stem only; restores exactly |
| PB7 | Solo | isolates one stem (others → 0) |
| PB8 | Master fader | scales every strip (fader × master) |
| PB9 | SEMI/FINE | half-step quantized (2^(n/24)); FINE ±1 cent; restores |
| PB10 | Looper wrap | playhead cycles inside the section (see LC too) |
| PB11 | Routing | →XR18 probe reports isDefaultOutput true; →Sys Out restores |
| PB12 | Boosts | +5 = ×1.78, +10 = ×3.16, mutually exclusive, fader untouched |
| PB13 | Wedge watchdog self-heal (added 2026-08-14) | with a song playing, `audioCtx.suspend()` from the console: playhead resumes within ~4 s (stage-1 heal), no banner. Synthetic 5-stall drive of `audioWedgeWatchdog` raises the red banner; one moving sample clears it |
| PB14 | Readout single-format (added 2026-08-14) | while playing, #time-current stays `m:ss` across 10 samples at 200 ms; no `00:00`-style flash from a second writer |

## Phase 5 — Playback sources & mode pills (SRC) — added 2026-07-04

Rationale: the transport must control whatever is audible; the pills are the
operator's only mode indicator at a dark gig.

| ID | Test | Pass criterion |
|---|---|---|
| SRC1 | Top-row tiles | the meta row has exactly BPM, KEY, DRUM, MPL DRUMS and BACKING; no 6 STEMS, WiFi, SOURCE, DrumJam or date/time tile (removed 2026-12-14) |
| SRC2 | Stems mode indication | playing stems → neither the DRUM nor the BACKING tile is `mode-active` |
| SRC3 | Drum engage indication | the DRUM tile is `mode-active` and blinks |
| SRC4 | Transport controls drum | Play pauses/resumes the DRUM element; stems untouched |
| SRC5 | Stop on drum | pause + rewind to 0; drum stays engaged and armed |
| SRC6 | Return to stems | a second click on the engaged DRUM or BACKING tile disengages it, rehydrates the 6 stems, persists mode 'stems' (there is no 6 STEMS tile) |
| SRC7 | Single-lane visualizer | drum/backing engaged → ONE waveform lane, not six copies |
| SRC8 | Backing parity | SRC3–SRC6 hold for the backing track when the song has one |

## Phase 6 — Drum machine (DM)

| ID | Test | Pass criterion |
|---|---|---|
| DM1 | Pill always visible | shown regardless of song |
| DM2 | Engage | green glow + BPM flash + banner |
| DM3 | Drum audio flows | element playing, correct file |
| DM4 | SEMI couples | drum playbackRate follows the knob |
| DM5 | Right-click menu | alternates list with CURRENT marked |
| DM6 | Switch alternate | new file plays without dropout; session-only (metadata untouched) |
| DM7 | Disengage | pill dims; song stays stopped (explicit-gesture design) |

## Phase 7 — Looper & count-in (LC) — added 2026-07-04

| ID | Test | Pass criterion |
|---|---|---|
| LC1 | Engage no-skip | audible position continuous at engage |
| LC2 | Playhead follows loop | media currentTime wraps at section end back to start (≤0.3s drift) |
| LC3 | Disengage continuity | position right after ≈ right before (wall-clock delta only) |
| LC4 | Rate-matched loop | with SEMI ≠ 0, loop buffers play at the media rate |
| LC5 | Count-in schedule | with count-in on + fresh start: waits for onset table (log line), 4 clicks land one beat apart ending one beat before the first downbeat; audio enters on "5" |

## Phase 8 — Setlists, gigs, rename (SL + GR)

| ID | Test | Pass criterion |
|---|---|---|
| SL1 | Sidebar shows current gig | picker + title match |
| SL2 | Click setlist song | loads into player |
| SL3 | Auto-advance | song end → next setlist song plays |
| SL4 | Create manual setlist | via planner; appears under `__manual_setlists__` |
| SL5 | Ghost-add | loaded song's green + commits to the open setlist; persists via POST /api/setlists; removal persists too |
| SL6 | `__favorites__` | only starred songs |
| SL7 | `__recents__` | newest first |
| SL8 | `__round_robin__` | Bill→Matt→Dan→JD interleave, all four buckets drained |
| GR1 | Gig rename | pencil button renames; slug + picker + sidebar follow; disabled on pseudo-gigs; restore after |

## Phase 8b — Song deletion (DEL) — added 2026-08-14

Test with a sacrificial folder (ZZ_TEST_DELETE_ME pattern), never a real song.

| ID | Test | Pass criterion |
|---|---|---|
| DEL1 | Confirm guard | wrong confirm 428, missing confirm 428, unknown base with no folder and no library row 404; target song untouched after all three (2026-11-30: one handler now; the status for a bad confirm is 428) |
| DEL2 | Performer cleanup | after DELETE with correct confirm: Drive STEMS folder gone, `~/.bt-cache/STEMS/<base>` gone, `~/.bt-cache/LOOPSESS/<base>` gone, matching M4A + caches gone, library row gone immediately |
| DEL3 | No ghost resurrection | after a catalog mirror reload (stale CATALOG.json still listing the song), the deleted row stays gone (tombstone filter). Repeat DELETE on the already-deleted base returns ghostRowCleared when a stale row exists |
| DEL4 | Librarian propagation | OPERATOR: within a few minutes of Drive sync, `ls STEMS | grep <base>` on the mini is empty; the next catalog pass drops the row from CATALOG.json |

## Phase 9 — Librarian dashboard (LB)

| ID | Test | Pass criterion |
|---|---|---|
| LB1 | `/librarian` loads | renders < 2s |
| LB2 | Drive card | "Live" with low latency |
| LB3 | CATALOG.json card | canonical shape, plausible row count |
| LB4 | Pipeline folder counts | match API/disk truth |
| LB5 | Folders animate | open flap + ambient docs when non-empty |
| LB6 | Filename flights | file glyph + FULL filename travels the arrow on movement; NEWEST captions per stage |
| LB7 | Drive health tick | timestamped ✓ updates |
| LB8 | Active Tasks countdowns | mm:ss ticking |
| LB9 | Library health table | all songs with stems column; search works |
| LB10 | URL-drop enqueue | Enqueue button feeds INCOMING_WEBLOC |
| LB11 | Stems-health search | "0/6" filters to empty/partial; missing stem names match too |
| LB12 | Daemon heartbeat cards | green with "pid N on <host> · hb Ns ago" when the mini's heartbeat file is fresh; red with stale-age otherwise (added 2026-07-04) |
| LB13 | Auto-update evidence | `.code-version` marker on Drive matches origin/main after mini pull cycle (added 2026-07-04) |

## Phase 9b — Librarian daemon staleness (added 2026-08-14)

| ID | Test | Pass criterion |
|---|---|---|
| LB-S1 | Heartbeat freshness | no Librarian service heartbeat older than 24 h on the dashboard. Found 2026-08-14: entries at 4 d and 15 h while everything looked green at a glance. Stale mpbsync = sheet edits silently not landing |

## Phase 10 — System controls (SYS) — added 2026-07-04

| ID | Test | Pass criterion |
|---|---|---|
| SYS1 | Restart round-trip | POST /api/restart → server back < 30s on the correct build (this IS old R3) |
| SYS2 | Snapshot | POST fires 200 (visible feedback is a known gap) |
| SYS3 | Wi-Fi state | GET /api/system/wifi returns device + state (the pill was removed 2026-12-14). Radio FLIP is operator-only — automation must not cut its own control channel |
| SYS4 | Caffeinate service | perf-caffeinate pid alive while performer.sh runs |
| SYS5 | Diagnostics stay async (added 2026-08-14) | `/api/debug/logs` answers < 5 s AND `/api/health` stays < 100 ms during it. Its first version's sync Drive reads blocked the event loop and hung page loads (2026-08-10) |
| SYS6 | Consent-gated prune (added 2026-08-14) | `/api/cache/prune-pending` reports null or an armed plan; `prune-execute` with no plan removes 0 files; a synthetic `showPruneDialog` plan renders stats + countdown, and DEFER deletes nothing. The cache must never delete without the 30 s dialog |

## Phase 11 — Robustness (R)

| ID | Test | Pass criterion |
|---|---|---|
| R1 | 5 songs in 10s | each < 2s, no error toasts |
| R2 | Reload mid-playback | last song auto-restores; Play resumes |
| R4 | Failed-render triage | /failed-renders.html lists; retry/clear work |
| R5 | XR18 degrade/recover | ORPHANED banner on bad enumeration; recovers or SysOut fallback (observational — do NOT yank USB in automation) |
| R6 | Hostile input battery (added 2026-08-14) | path traversal on `/api/audio/stems` → 403; garbage/empty `/api/enqueue` → 400; bad song ids on favorite/singer PUTs → 404; automation GET for a nonexistent song → 404 (was 200 with fabricated defaults, found 2026-08-14) |

## Phase 12 — Ingest completion & offline contract (I4–I6 + OC)

| ID | Test | Pass criterion |
|---|---|---|
| I4 | Ingest completes | new STEMS/<slug>/ with `<slug>_SOURCE.m4a` and `metadata.json`, no wav; `LOGIC_QUEUE/<slug>.json` written; the library row has `awaitingStems: true`, shows LOGIC QUEUE, and Play gives the original stereo |
| I5 | metadata.json | title/artist/bpm/key populated |
| I6 | Health row after the Logic run | stemsPresent 6/6 within one health pass once the Logic Pro stemming run has promoted the song (0/6 before it, by design) |
| OC1 | Cache complete | /api/cache/status done==total, failed==0 (incl. the new song after precache) |
| OC2 | Hot-path audit | no sync Drive reads in /api/audio handlers; sendCachedAudio cache-first with bounded Drive race |
| OC3 | Physical offline drill | OPERATOR: `./offline_test.sh 60` on the Performer + play/advance/drum during the window |
| OC4 | Venue drill (added 2026-08-16) | OPERATOR: `./performer.sh drill` unplugged: wifi off, full gig test passes, every page-load/song-load endpoint answers < 2 s offline, reset round-trip recovers < 30 s offline, wifi restored. Born from the 2026-08-16 gig where sync Drive reads in recents + automation wedged the portal solid and reset could not save it |
| OC5 | Bounded Drive metadata I/O (added 2026-08-16) | no sync fs calls on Drive metadata in any request path: automation GET/PUT, action-sequences GET, pitch PUT go through readMetaBounded/writeMetaBounded (1.5 s read / 5 s write race), reads degrade with driveTimeout:true, writes 503. RECENTS.json lives on LOCAL disk, never Drive |

## Output

1. Markdown PASS/FAIL table, one row per ID (✅/❌/⚠/⏸), brief notes.
2. Bug list: severity (P0/P1/P2), file:line, repro steps, FIXED/OPEN status.
3. "Questions for Bill" — judgment calls needing the operator.

## Execution craft notes (learned the hard way)

- Re-query DOM elements fresh after every re-render; cached NodeLists go stale.
- Stub `window.prompt/confirm/alert` BEFORE clicking `+ CLIP`, `+ ACTION`,
  `CLEAR`, duplicate/delete — native dialogs freeze CDP automation.
- Restore every mutation: stars, singer, playback_mode, drum alternate,
  gig titles, test setlist entries.
- Never flip Wi-Fi off or kick coreaudiod from automation; never leave
  playback running between phases.
- The player collapses on load failure — a P7 re-check beats confusion.

## Added 2026-11-30 (features of the week of 2026-11-23)

| ID | Test | Pass criterion |
|---|---|---|
| L4b | Star on then off | two clicks on one row's star, no redraw between: PUT true then PUT false |
| L4c | Star through a refresh | PUT favorite true, then `/api/library?refresh=1` still says true; `/api/favorites` lists it |
| LC6 | Multi-section loop | LOOPER `+` takes in the next section: range grows, whole bars; frame round the looped sections; `−` puts it back |
| LC7 | LOOPER dashboard | cycle count and MM:SS show while the LOOPER is on, hidden when off |
| LC8 | Unsaved lane edits survive Stop | add a divider or toggle count-in, Stop, Play: the edit is still there and SAVE is still lit |
| LL1 | LoopList fetch-ahead | every LoopList song is `ready` in `stemCache` soon after page load |
| LL2 | LoopList switching time | click to sound on back-to-back LoopList buttons: median under 300 ms (2026-11-30: 150 ms) |
| LL3 | LoopList order | the buttons of `#loop-bank` are in the order of `cycles × (endT − startT)` of `GET /api/looplist`, largest first (match a button to its loop by base, start and end); each shows `<section> <start> · <m:ss> played` and its tooltip the time and the number of trips round |
| LP1 | Playhead moves while the LOOPER runs | LOOPER on a section, playing: a timeline move to 70% of the section stays there and plays on (new buffer sources, same range); a move into another section makes that section the loop within a second and the playhead plays on from the spot; an 8-step drag to before the loop lands in that section; `kbNudgePlayhead(4)` inside the loop moves 4 s on; `seekAllAudioTo` to a third section moves the loop there; a move to 1.2 s before the loop's end still wraps to its top; LOOPER armed while stopped: a move to another section changes the armed range and Play loops there; LOOPER off leaves no buffer sources |
| LP2 | Green borders | LOOPER off: no `.looper-frame`, the LOOPER button not `active`, `.looper-card` without `looper-on`, no `.loop-bank-btn.loop-playing`; a click on a LoopList button: once its loop runs, the frame on the timeline, the button (2 px border + 3 px outline), the pane, the LOOP SEAM panel and that LoopList button (5 px outline) are all `rgb(46, 204, 113)`; a move to a section that is not in the LoopList takes the border off the LoopList button only; LOOPER off or pause takes all of them away; the LoopList shows up to 20 buttons |
| LP3 | LoopList fades | `loopFadeNode.gain` sampled every 25 ms: a LoopList button from silence: 0 at once, the ramp up starts when the song runs and reaches 1 about a second later; a second LoopList button while the first loops: down to 0 in about 0.35 s, 0 while the song changes (under a second), up to 1 in about a second, the LOOPER on in the new song; the gain is 1 at the end in every case |
| CI1 | + Count-in | the button is right after + Clip; pressed with the playhead at 31.3 s it adds one `count-start` action on the nearest grid beat, with four grid beats between `countStartFrom` and it, a "4▶" mark on the timeline and the unsaved dot; from 0:00, Play starts at `countStartFrom` (about 30 s) and `clickBeatAudible` is true for exactly those four beats; pressed again on the spot it is gone; pressed at 50 s and then at 80 s there is one, at 80 s, and Play from the top starts four beats before it |
| LP4 | Loop buffers start together | KIT on, LOOPER on a section with snare hits (Runnin' Down a Dream, 268–278 s): record `stripNodes.drums.preFader` and `kitNodes.piece.snare.fader` for 20 s and cross-correlate second by second: the snare piece is 0.0 ms from the drum stem in every second with a hit (it was +21.3 ms), also after a move of the playhead inside the loop; at the hand-over from the song to the loop there is no stretch of silence |
| LP5 | Pieces join a running loop | from another song, a LoopList button on a song with kit pieces: the loop ends up with 12 buffers and `kitLooping` true (it stayed at 6 with the pieces silent); S on the kick then leaves the kick sounding at the master. LOOPER on with KIT off, then KIT on: 12 buffers within a few seconds, the loop position unchanged (0 ms), no silence in the drum stem |
| LP6 | LOOPER button, borders on every looper pane | silent page, Voices Carry playing, a real click on `#btn-section-looper`: the label names a section with real seconds (never NaN), `#looper-dash` shows numbers (`00:29` style, never `NaN:NaN`), `.looper-frame` is on the timeline, and `.looper-card`, `#loop-seam-panel` and `#looper-dash` all have class `looper-on` with a 5 px `rgb(46, 204, 113)` outline; a second click: all three classes gone. (Regression of 2026-12-04: the click event was taken for a spiral range.) |
| A11Y1 | Controls have names, targets are usable | page reload: no `button` without text, title or aria-label; every `select`, range input (six faders, timeline, speed) and `.song-checkbox` has an aria-label or title; `.sls-del` at least 26 x 26 px. Still open: gig-setlist-title-input, select-one, sampler-as-picker, clip-quick-file and the midi-f-* form fields. |
| REN1 | Rename from the header | Double-click the title: boxes open; type `a/b`, `a*b`, `a:b`, `a?b`, `a.b`, a leading hyphen: the box goes red and Enter sends nothing; `POST /api/song/<base>/rename` with the same text answers 400 with the field named. A name that exists answers 409. A good rename (use a throwaway song): folder, `_SOURCE.m4a`, `_MPL.json`/`.mid`, `AUDIO_SOURCES` and `~/.bt-cache` copies, setlist and gig entries, grade and singer and drum favorites all carry the new name; the library row and the tab title update; rename back restores everything. Refused while playing. |
| SYNC1 | Saves are local first, Sync to GDrive | Make an edit on a song and SAVE: `GET /api/config-sync/status` queued is 1 and the cloud button shows 1. With Drive slow or the song folder unreachable the SAVE still returns at once. Press the button: queued is 0 and the song's Drive `metadata.json` holds the new keys and still holds the Librarian's title and lyrics. Same for a setlist or gig save/delete, a grade, a tag and a drum vote: the queued count goes up, Drive is untouched until the button is pressed, and a pass of the Drive-to-local copy does not undo it. While a song plays the button is disabled and `POST /api/config-sync {playing:true}` is 409. |
| DATA1 | Library data hygiene | `/api/library`: no two entries for one song (Pretzel Logic twice, 2026-12-05), no uploader or channel name as artist, `readiness` only from InTheCan / Rehearse / tbd (the vocabulary the gig and practice filters read, and the only one `PUT /api/song/:base/readiness` accepts from 2026-12-17; Rehearsal and TBD spellings were still on 3 songs), `awaitingStems` and `cached === false` explained, every library entry has a table row (Easy Groove Backing Track has none). |
| KIT1 | Piece solo is a solo | S on a piece silences the six stems and the other pieces; clear-solos clears it |
| KIT2 | Piece mute | M on a piece leaves the drum stem at its level |
| KIT3 | Drums M / S with KIT on | M silences the stem and leaves the pieces; S keeps stem and pieces |
| KIT4 | Swirl with KIT | pieces move round the ring with the stems; routes back afterwards; the saved routing matrix does not change while it turns |
| MPL1 | Underline | with a strip playing its MPL, the editor underlines the sounding note and stays editable |
| MPL5 | MPL Player in the mixer console | with a song that has an MPL and a strip on its MPL, `#mpl-player-panel` is the last child of `#mixer-container`, position static, inside the console and nearly as wide; a click on its title unfolds and folds it; nothing with that id hangs on `document.body`; `mplDesk.dock(true)` then `dock(false)` puts it back in the console |
| MPL6 | MPL Player only while an MPL plays | with every strip on its stem `#mpl-player-panel` is `display: none`; `mplDrumsStripOn(false)` shows it unfolded; sounding graded rows read "playing · NN%" and those under 85% have the `mplDevFlash` animation with `--dev` yellow, orange (under 75) or red (under 65); `mplDrumsStripOff()` hides it again |
| MPL7 | MPL SOUND: Mac Music kit | the routing row has the radio pair "Mac Music kit" / "Logic DLSMusicDevice@MIDI11-16", Logic checked on a fresh machine; `GET /api/say?text=boom` is `audio/wav` and `text=boom; rm` answers 400; with Mac Music kit chosen `macKit.said.size` is 11, `mplDrumsPost` of a channel-13 note gives signal at the analyser and posts nothing to `/api/midi/send`, the note ends at its note-off, drum notes give signal on the Drums strip's outputs (`macKit.bus.drums.sig`), `macKitCancel(tag)` stops a held note; DrumJam's Mac kit plays without MIDI, its Logic sets the radio back and MIDI goes out again, its Built-in plays whatever the radio says |
| MPL8 | MPL Player plays with the song stopped; console tint | silent page (`mplDrumsPost` replaced by a recorder that returns a resolved promise), American Idiot loaded, not playing, bass strip's MPL button clicked: `#mpl-player-panel` is `display: flex`; the key `2` pressed: about 7 note_ons in 3 s on channels 10 and 13, `mplFree` set, `isPlaying` false, only the loop's notes (not the song's own bass part); pressed again: the loop ends its cycle, `mplFree` null and `mplLive.ov` empty within about 8 s, no posts after. `#mixer-container` has class `stems-lalal` (light orange `rgb(255,226,194)`) exactly when the song's `stems_from.json` names `lalal` for any stem or `lalal_bank.json` has `stemmer: lalal`, light green otherwise |
| MPL9 | MPL level follows the master | `mplDrumsLevel('drums')` with the Drums fader at 80%: 1.0 at master 100%, 0.75 at 75%, 0.5 at 50%, 0 at 0%; a strip's own part at fader 40%: half of that; always the stem's `volume x master` divided by 0.8 |
| MPL2 | Feel wheels | four wheels; a pick changes the row at once; Undo puts it back |
| MPL3 | AI and lightbulb | the request carries the row's length; no answer leaves the row alone and says so |
| CP1 | Clip pad | 16 clips, 5 levels; a clip plays and stops |
| CP2 | Clips panel | `+` lists the library; a name click takes a clip off / puts it on; a full pad refuses a 17th |
| CP3 | Bring a file in | a wav through Add files becomes an .m4a clip on the pad; a non-sound file answers 415 |
| SAVE1 | SAVE carries the mix | the PUT body has `mix` with `v, stems, kit, output, mpl` |
| SAVE2 | Strip names | a double-click on the Other strip's name ("?"), "Organ", Enter: the strip says Organ, `songMixSnapshot().stems.other.label` is "Organ" and the unsaved dot lights; Esc in the box changes nothing; a song with no saved name shows "?"; a saved mix with the label puts Organ back; the click and count-in buttons on the Other strip are still there |
| SAVE3 | UNSOLO and UNMUTE | both are in the Stem Mixer Console header, dim with nothing soloed or muted; with Bass and Other muted and Guitar soloed both are lit; UNMUTE clears the two mutes and leaves the solo; UNSOLO clears the solo; a muted kit piece lights UNMUTE and is cleared by it |
| SAVE4 | Default setup | with the strips left at 90%, a mute, a solo, a boost, tone off centre and All Amps, `songMixApply(null, <song>)` (a song never saved) gives: six faders 0.5, no mute or solo on stems and kit pieces, boost 0, tone 0, output normal and not flipped, every stem on `defaultRoutes`, Other named "?", the kit piece levels unchanged; within two seconds the MPL faders are 0.5 for a song with an MPL and 0 for one without, and the unsaved dot stays off; a saved mix still loads as saved |
| SAVE5 | SetAllFader | `#set-all-fader` in the Stem Mixer Console header holds 25%, 50%, 75%, 100%; a song with kit pieces loaded: each button puts the six `fader-<stem>` and the six kit pieces (`kitFaderLevels()`) at its level, the strip gains follow (drums `stripGain` 0.125 / 0.25 / 0.375 / 0.5 with the master at its default, kick `fader` gain 0.313 / 0.625 / 0.938 / 1.25) and six events go on the timeline; the pressed button alone has class `at-level` (border `rgb(46, 204, 113)`, the others transparent); one stem fader or one kit fader moved: no button has it; moved back: it returns; with the DRUM KIT row not on the page only the six stems count and the pieces are not changed; the kit's level-fill loop (`kitLevels`) still asks for one animation frame per display frame |
| SAVE6 | Space above the faders | at a 1728 px window with the XR18 as the output the header is one row (title, UNSOLO, UNMUTE, ALL FADERS, the XR18 block, the collapse button at the right) and `#routing-fx` is two rows of `.routing-group`s: the faders start 133 px below the top of the console (225 px before 2026-12-03); narrower, the header and the groups wrap and nothing overlaps or is cut off |
| STEM1 | Stemmer candidate set (lalal.py, no API) | in a scratch root with a song's SOURCE and six stems, five of its stems written out 30 ms late as `vocals* drum* bass* guitar* piano*`: `python3 stemmers/lalal.py <song> --root <scratch> --cache /nonexistent --from-dir <dir>` writes `STEMMERS/lalal/<song>/` with six `.m4a` (AAC, 44.1 kHz, about 256k) and `stemmer.json`; the five report `+0.00 ms against the stem in use, alike 1.00` and the levels of the stems in use; without `--from-dir` and `--go` it prints the cost (length × 5 / 60 minutes) and "nothing was sent"; `STEMS/<song>/` is unchanged |
| STEM2 | Adopting a stemmer's stems (adopt.py) | with a set in `STEMMERS/lalal/<song>/`: `adopt.py <song>` lists per stem the stemmer in use and the sets on file; `adopt.py <song> lalal` first copies each stem in use to `STEMMERS/logic13/<song>/` (same bytes), then puts the candidate into the cache and `STEMS/<song>/`, writes `STEMS/<song>/stems_from.json`, and prints `in use now:`; run again it changes nothing (`was in place`); where a place cannot be written it names the files still holding the old stem and exits 2, and the same command finishes it later; `adopt.py <song> logic13` puts Logic's back; in the player the six stems have the candidate's sizes, and in the LOOPER the kick piece is 0.0 ms from the new drum stem |
| STEM3 | LALAL extras through the API (no minutes) | stubbed LALAL (`/tmp`-style harness: fake `lalal.call` and `lalal.fetch`, a 24 s synthetic song with a synthesizer at -30 dB and silent strings and wind): `lalal.py <song> --go --extras auto` probes 45 s first (3 tasks), asks for the full song only for the synthesizer (6 tasks: five stems + synthesizer), keeps `extra_synthesizer.m4a` (AAC 44.1 kHz, same length as the six), writes `extras_asked`, `extras_probe_db` and `extras_db` to `stemmer.json`; `--extras none` is the old five-stem run; `--extras bogus` stops before any call. Plan mode prints the probe and the most the extras can cost. |
| DJ1 | DrumJam window | a real click on ⧉ Window in DrumJam's head (the DrumJam tab) opens a window (standards mode) with `#mpl-player-panel` on the left when the song has an MPL and `#drum-jam` on the right; closing it stops the drums and puts the MPL Player back, fixed and foldable. Called without a click the panel opens over the page and says so |
| DJ2 | A click starts the drums | with the song stopped, a click on Backbeat starts DrumJam: note-ons on IAC channel 10 with `at` times, kicks on the tempo's grid, the song still not playing |
| DJ3 | Tempo | the slider at 150 while playing: eighth-note hats 200 ms apart |
| DJ4 | Blues shuffle | ride in long-short eighths (267 and 133 ms at 150), no closed hat |
| DJ5 | Sequences and fills | + Sequence 2 then a beat: snare fill in the last beat, one crash on the downbeat, then the new beat; + Sequence 3 with toms down, 2 beats; a click on 1 with a 1-bar fill (16 snares, crash, sequence 1); Fill now keeps the sequence |
| DJ6 | Sliders and cymbal | Busy right: more kicks and ghost notes, left: none; Swing 0 with closed hat 16ths: hats 100 ms apart at 150 |
| DJ7 | Built-in sound and the Logic hint | a fresh DrumJam (no saved setup) is on Built-in: one click on a beat gives signal at the mixer's analyser and sends no MIDI; with Logic chosen while Logic has been quiet for over 30 s the message line says "If you hear nothing…"; back on Built-in the hint goes |
| DJ8 | Stop and memory | Stop posts `/api/midi/cancel` and nothing more is sent; `performer.drumJam.v1` holds the setup; Space in the window plays the song and leaves the drums running |
| DJ9 | The 18 beats | the hierarchy shows 18 beats in 6 groups; a click on Double kick gives kicks on 1, 1-and, 3, 3-and with the snare on 2 and 4; Kick only sends no snare; One drop sends kick and snare together on 3 only; `node drumjam_coverage/score.js` reports basic beat 71.1% and stretches made 66.1% on line C of the whole library, and `node drumjam_coverage/dm.js <cache>/DRUM_MACHINE <Drive>/STEMS` reports 105 of 110 songs, 80 exactly |
| DJ10 | DrumJam tab | the tab bar has DrumJam; a click on the DrumJam tab makes the tab active with `#drum-jam` first in `#drumjam-tab` (position static, full width) and `#drum-library` under it |
| DJ11 | Song grooves | `GET /api/drum-patterns` gives the patterns and the votes; on a row, ▶ DrumJam starts the drums with that row's kick and snare at the song's tempo, the sequence button shows the song's title and Backbeat in the hierarchy takes it back; ▶ Song plays `/api/audio/stems/<song>/drums.m4a` from the row's time and ■ Song stops it; 👍 sends `PUT /api/drum-patterns/vote {id, vote: 1}` and the Liked filter shows the row; a bad id answers 400 |
| DJ12 | Drum spiral | in the DrumJam tab `#drum-spiral` sits between `#drum-jam` and `#drum-library` with one `path` per drum section (`spiral` of `GET /api/drum-patterns`); a click on an arc loops its bars within a few seconds (`drumSpiral.state().on`), the song's arcs have a white stroke, the details name the section, tempo and loop length; a click on it again stops; → ★ Favorite sends `PUT /api/drum-patterns/favorite {f, kind, on: true}` and a ★ button appears that loops it; → DrumJam starts DrumJam with the song's name and tempo; MPB songs only redraws a smaller spiral; a bad song folder answers 400 |
| DJ13 | Spiral: play forward, backwards, reverse | nothing chosen, ▶▶ Play forward: the outermost arc (the first of the order) loops, the button is green; each next arc's `T0` is exactly 4 loop lengths after the one before (`drumSpiral.state().on`), and it is the arc after it in the order (inwards, towards the middle: Bill 2026-12-04); ◀◀ Play backwards from nothing chosen starts at the innermost arc and goes to the one before it in the order (outwards); no silence on `drumJam.bus()` across a hand-over; ▶▶ Play forward on the same arc turns the walk round without a restart; ⟲ Reverse: the envelope of the next loop length matches the loop played backwards (0.96 against 0.70 forwards) and the walk goes on, still reversed; ■ Stop stops everything; forward from the innermost arc: 4 passes, then silence and the button unlit; a click on another arc carries the walk on from there, a click on the playing arc stops it |
| DJ14 | Spiral transport and times | the first row starts: ◀◀ Play backwards, one Loop/Stop button, ▶▶ Play forward, −, N×, +, ⟲ Reverse, Bass, the Drums and Bass sliders; the middle button is a green `▶ Loop` at rest and a red `■ Stop` while a loop sounds; ▶ Loop with nothing chosen loops the outermost arc; `drumSpiral.state().passes` is 4, − down to 1 and no further, + up to 32; with 1× the next arc's `T0` is 1 loop length on, with 2× it is 2; the lit Play button again: `auto` 0, the arc still loops past its edge; ■ Stop silences drums and bass; with a section chosen the details panel has the same switch, left of → ★ Favorite: green `▶ Loop` at rest, red `■ Stop` while sounding, and it starts and stops the loop as the one in the first row does |
| DJ15 | Spiral bass, levels, sections, order, hover | Bass on, an arc played: `state().on.bass` true and the bass loop as long as the drum loop; recorded from `drumJam.bus()` and `macKitBus('bass')` and matched against the same cut of `drums.m4a` and `bass.m4a`, both sit at the same sample of the loop (correlation 1.00) at the start, after Bass off and on in the middle of a loop, in Reverse and after a walk's hand-over; Bass off: the bass bus is silent; sliders at 50% and 25%: the recorded level is 0.50 and 0.25 of the stem; − N sections +: 299, 784, 932 and 1010 arcs for 1, 3, 4 and 5 (2026-12-02 library), not below 1 or above 5; Order: Slow → fast starts with the slowest song, Key with the C major songs, Shuffle differs press to press, the chosen one is lit; the pointer on an arc shows a label with song, artist, section, bpm and key, gone when it leaves; the arcs have no `title` element |
| DJ16 | Spiral tone dial and control-click favorite | a `.tone-dial` in the spiral's first row; ArrowUp to the stop: `state().tone` 1, title "+15 dB above 2 kHz", and over one loop length the bus's sample-to-sample difference (its highs) is about 5 times the flat one while its 64-sample average (its lows) is unchanged; to the other stop: about a quarter; double-click: flat again. A `contextmenu` event on an arc (the Mac's control-click), and a click with `ctrlKey`: `PUT /api/drum-patterns/favorite {f, kind, on}`, the arc's stroke `#ffd76a` 2.6 wide, a ★ button in FAVORITES and ★ in the hover label, nothing starts playing; again: out, stroke gone; while that arc loops the loop's `T0` does not change and the stroke is yellow, 3 wide |
| DJ17 | Spiral filters, orders, over to the song | third row: All, Blues, Rock, Hard Rock, Jazzy, Unknown genre, 60's … 20's, each title starting with its number of songs (2026-12-02: 12, 209, 32, 9, 37; 47, 155, 53, 22, 11, 3, 4); Blues: 12 songs; Blues + Jazzy: 21; with 70's: 11; All: 299 and nothing lit but All; 60's + 00's: 58; Order has Default, Key, Sparse → busy, Shuffle, Play count, Newest, Oldest: Play count starts with the songs of the highest `play_count` in `songLibrary`, Newest with the latest `year`, Oldest with the earliest; the hover label and the details show year and genre; **→ Song, LOOPER on** in the details: the spiral stops at once, within a few seconds `currentSong` is that song, it plays near the section's `t`, `sectionLooperActive` is true with a range that contains `t`, and the kit pieces loop too (12 buffers) |
| DJ18 | A walk stays in the song first | of a song's arcs the first section (`k` 0) is the one nearest the outside; ▶ Loop with nothing chosen plays the outermost song's first section; 1×, a three-section song's first section chosen, ▶▶ Play forward: its sections 0, 1, 2, then sections 0, 1, 2 of the next song inwards, each `T0` exactly one loop length after the one before; ◀◀ Play backwards from a section 1: section 0, then the last section of the song before it, outwards |
| DJ19 | MPL on the spiral | silent page (master 0, `mplDrumsPost` replaced by a recorder), American Idiot section 0, Passes 2, MPL on, Together, 1×: `spiralMpl.state().log` holds only notes of pass 1 (the last), 50 notes = the vocals, bass and guitar events of the song's MPL inside the section's bars (rebuilt in the page with a neutral `mplLive`), each at `T0 + p·D + (t − a)` within 0.001 ms; MPL off: no post and the gate (`drumSpiral.gateValue()`) is 1; Bass on: no bass part is scheduled | 
| DJ21 | Spiral loop plays in the player | silent page (master 0), DrumJam tab, the first arc clicked with "In player" lit: the song is `currentSong`, `sectionLooperActive`, `sectionLooperRange` is the arc's `t..t1`, `isPlaying`, every strip muted but Drums; the Bass strip's M clicked: bass is unmuted and plays on the loop; ■ Stop: LOOPER off, song paused, every mute as before; Passes 1 and Play forward: after one trip round the LOOPER (about the loop's length) `drumSpiral.state().on` is the next arc, the range follows, the same strips stay muted; "In player" off: the spiral's own drum sound as before (DJ1–DJ19) |
| DJ22 | Spiral in the player: no stem creeps in before the loop | silent page; sample `mixerState.muted` every 20 ms while `spiralPlayerLoop('Voices_Carry_Til_Tuesday',110,118)` starts: never `isPlaying` with a non-drum strip unmuted (a song that must load loads paused, is muted, then plays); `spiralPlayerStop()` puts the strips back as they were |
| DJ20 | Take turns, Reverse, Loaded song, a walk | the same with Take turns: the drums' gate is 1 in pass 0, 0 from 15 ms before pass 1 to 20 ms before pass 2 (the bus RMS 0.087 → 0.000 → 0.087); Reverse switched on early: all 50 notes of pass 1 at `D − u − len`, none missing or doubled; source Loaded song with another song loaded and its playhead at 40 s: bar 20, its bars stretched by D / span (1.29 at 120 → 93 bpm), notes at the mapped times; Play forward with MPL on: the next section starts a whole loop later, 50 of 50 notes of the last pass before the hand-over, and the gate is back to 1 at the edge |
| LB1 | LALAL.AI stems row | silent page, a song whose `lalal_bank.json` lists `synthesizer` with `kit:false` (Life During Wartime): `#lalal-panel` shown with one strip "synthesizer" at 0%, `#kit-panel` hidden and no kit piece loaded (`kitSong` null); fader to 80%: the extra plays with the Drums element, 0 ms apart over 3 s and after a seek, level fill moves, pause stops it; a song with Logic stems (Back in Black): the kit row shown, `#lalal-panel` hidden |
| LB1b | LALAL.AI lower bank: boost, solo; library badge | Life During Wartime: each lower strip has +5 +10 D +20 +50 and M, S; `lalalBank.set(n, .8)`, +10 latched: fader gain 3.16, off again: 1; M: 0; S: `lalalBank.soloing()` true and the header's clear-solos button not idle, it clears it; a stem soloed: the extra's gain is 0; the six stems go silent when an extra is soloed. After a server restart a library row of a LALAL.AI song (`row.lalal` true in `/api/library`) has `.play-row-btn.lalal-stems` with an amber back (`#ffc46b`), others not |
| CL1 | CLEAR removes the markers only, keeps lyrics | silent page, a song with 3 `lyric-line` events, an INIT that mutes vocals and other, and 2 other actions (click-on, skip-section) in `automationEvents`, `saveAutomationForSong` echo-stubbed: CLEAR leaves the 3 lyric lines and the sections, removes the 2 actions and the INIT, the six stems keep exactly the levels and mutes they had (nothing is reset), the toast says the faders were not touched; Clear Lyrics then removes the 3 lines and the button reads Place Lyrics (n) again from the first line |
| CL2 | INIT starts from the faders, clears adjustments, keeps lyrics | silent page, a song with placed lyric lines plus a click-on and a skip-section, `saveAutomationForSong` echo-stubbed: INIT leaves the lyric lines and one `init` event at t 0 holding the current fader levels, removes the other actions, the toast names how many; nothing is written until SAVE |
| SD1 | Section marker drag goes measure by measure | silent page, a song with a beat grid, a marker on a downbeat: drag it left by a few pixels and it is on the previous downbeat, right by a few pixels on the next one, both live and on drop; a marker 0.2 s after a downbeat dragged left lands on that downbeat, dragged right on the next; no grid: the nearest, as before; dropped on another marker still removes the underlying one |
| LB2 | Other stemmer's stems in the extras row | `adopt.py --bank` on a scratch root with `lalal` and `logic13` sets (guitar in use from logic13, the rest lalal) -> `lalal_bank.json` lists the LALAL extras plus `logic_vocals logic_drums logic_bass lalal_guitar logic_piano logic_other` and the files `extra_<name>.m4a` are beside the six; a folder like `compare` is ignored. Silent page with that bank stubbed: the row is titled EXTRA STEMS, one strip per name, all at 0% unless a level was stored |
| SS2 | SETSTART makes the playhead the first downbeat | silent page, Relax loaded, `currentPlayheadSec` stubbed to 14.3, `confirm` and the PUTs stubbed: the confirm lists the actions, lyric lines and section markers before it; after yes, `songBeatGrid.beats[0]` is 14.3 with downbeat 0 and `songDownbeats()` starts 14.30, 16.39, 18.47, the PUT beat-grid body has source `setstart`, `automationEvents` keeps INIT and everything at or after 14.3 and nothing before, the section that played at 14.3 now starts at 14.3, the timeline is saved at once; on cancel nothing changes |
| PH2 | Playhead snaps to measure, Option to beat | silent page, Relax loaded (grid known): `snapPlayheadTime(20, {})` is the nearest `songDownbeats()` entry, with `{alt:true}` the nearest `songBeatGrid.beats` entry, with `{shift:true}` 20 exactly; a time before the first downbeat / beyond the last is unchanged; mousedown on `#visualizer-canvas` (and an `input` on `#player-timeline`) with `altKey` lands on the beat, without on the measure, with `shiftKey` on the pointer |
| PH4 | Section marker drag: Option = beat, Control = exact | silent page, Relax loaded: dispatch mousedown on `.automation-section-divider` (index 0), 3 mousemoves, mouseup, 7 px right: plain lands on a `songDownbeats()` entry, `altKey` on a `songBeatGrid.beats` entry that is not a downbeat, `ctrlKey` (or `shiftKey`) on a time that is on neither; a `contextmenu` event with `ctrlKey` on the divider does not delete it; on `#visualizer-canvas` with `ctrlKey` it does not reset the zoom; `snapPlayheadTime(10.3,{ctrl:true})` is 10.3 |
| PH5 | Zoomed view slides sideways | silent page, Relax loaded, `vizZoomIn()` twice: a `wheel` event on `#visualizer-canvas` with `deltaX:200` moves `visibleStartSec()` right and is default-prevented, `deltaX:-400` moves it left, `deltaY:150` with `shiftKey` moves it right, plain `deltaY:120` is not prevented and does not move it; at 1× nothing moves; repeated swipes stop at 0 and at the song end; with the playhead outside the view and the song paused the view stays where it was slid until a mousedown on the canvas |
| SB1 | Source boxes on the strips | silent page, Mad World (Logic only) loaded, `initAudioCtx()`: each strip has a `.ss-row` under M/S with Logic ticked, LALAL ticked-off and disabled; unticking Logic on vocals sets `stripSources.gates().prim.vocals.gain` to 0 and the waveform lane empties, re-ticking sets it 1; ticking MPL with Logic ticked gives `mplStripMode('vocals')` 'both' (preFader 1), unticking Logic then gives 'replace' (preFader 0) with the Logic box off, ticking MPL off restores Logic ticked (gate 1); with a stand-in `window.lalalBank` offering extras `['lalal_vocals']` the LALAL box enables, ticking it opens the alt gate (1) beside the primary (1), unticking Logic leaves only the alt (prim 0, alt 1), unticking both leaves both 0, and `altPeaks` has 1500 buckets for vocals (STEMS view draws a white outline over the lane) |
| SL1 | Dragging a song in a setlist: one orange line, drop where it shows | silent page, a manual setlist of 15 songs opened in the sidebar: a slow drag (40 `dragover` events from a row up to another, then `drop`) leaves exactly 1 `.sls-drop-indicator` while dragging and 0 after, and the song lands in front of the row the line was in front of (also to the end, down and up the list, with the list auto-scrolling); a `dragend` without a drop leaves no line; the saved `SETLISTS/<slug>.json` has the new order |
| ST1 | Start state comes back when the playhead goes back | silent page, a stemmed song loaded, fake clock on the first stem's `currentTime`/`paused`, events INIT all 5, guitar fade 0 at 7 s, vocals fade 0 at 13 s: playing past both leaves guitar and vocals muted; seeking back to 0.2 s (not via ⏮) puts both back to 5 and unmuted; seeking to 9 s leaves guitar muted and vocals at 5; with unsaved edits, `loadAutomationForSong(<same song>)` clears every `fired` flag so INIT fires again on the next play |
| IN1 | Every song has a start state | silent page, Ohio (no INIT) loaded after leaving drums muted and bass soloed: all six stems 50%, none muted, none soloed, toolbar counter ends "· no INIT" and the INIT button has `needs-init`; Bad Moon Rising (INIT saved) loads with its own start levels and no mark; the unsaved dot stays off |
| JM1 | Play in simpleStem unmutes strips 1-2 | silent page, vocals muted, drums fader 0, bass soloed, then `engageJam(<a jammed track>)`: vocals and drums unmuted (buttons off), faders 50%, every solo off, strip gains above 0, labels SRC L / SRC R |
| PH3 | Playhead drag at 2x holds its place, also before the first play | silent page, Relax loaded, never played (`window.audioElements` is undefined), `vizZoomIn()`, `seekAllAudioTo(60)` moves the playhead to 60; mousedown at 70% of the canvas with `altKey` and mousemoves down to 2%: the playhead follows the pointer onto beats, the view start stays put (no run-away when the pointer is in the left or right fifth); while paused the view recentres only if the playhead is outside it |
| PH1 | Playhead visible at 0:00 | silent page, a song loaded with autoplay false and not played: `getPlayheadPxX(canvas.width)` is 0 (not -1) and a heavy black line with a white halo shows at the left edge of the visualizer (zoom screenshot) |
| LC1 | Looper cycle count | silent page: `#looper-cycles-count` reads ∞ with + greyed out; − gives 64, 32, 16, 8, 4, 2, 1 and is greyed out at 1; + goes back up to ∞; the labels Cycles and Sections show; `#looper-extra-count` reads 1 with its − greyed out, + then − returns to 1; with the engine stubbed (`toggleSectionLooper` recorder, `isPlaying` true, loop 10-20 s, playhead 19.8) and the count at 2: nothing happens in cycle 1, in cycle 2 the looper is turned off with the hand-off at the loop's end (20 s); at ∞ it never exits; the dashboard reads `CYCLE 2 / 2` |
| AP1 | Auto Place puts the lyric lines on the timeline | silent page, a song with lyrics text, `fetch` stubbed (POST answers running, GET answers done with 3 timed `lyric-line` lines, confidence 0.9, source vocals), `confirm` true: click Auto Place -> the button reads Placing... meanwhile, then `automationEvents` holds exactly those 3 lyric-lines (others untouched, INIT first), the button row shows Lyrics Placed, the toast names the vocal stem and says SAVE, `automationDirty` is true and nothing was PUT |
| SR1 | Return plays the only match | silent page (loadSong stubbed to record the call): type a search that leaves exactly one song and press Return -> that song is loaded with autoplay true (the preferred variant), the box loses focus; a search that leaves 2+ songs or none, or an empty box: Return does nothing; Shift/Cmd+Return does nothing |
| MPL4 | A press plays | in the MPL Player, with every strip on its stem, play on a section row switches the strips the song has MPL parts for to MPL; no "No strip is playing its MPL yet" message |
| DEL2b | Throwaway delete | a made-up STEMS folder + cache folders: DELETE with confirm removes Drive folder, stems cache and loop-session cache; a second DELETE is 404 |
| HLP1 | Every page script parses | on `/`, `/librarian` and each `public/*.html`: no `SyntaxError` in the console; `help.js` loads (2026-12-16: an unescaped apostrophe stopped it everywhere) |
| LAY1 | No sideways scroll | at 1280, 1728 and 2306 px wide, `document.documentElement.scrollWidth` equals `clientWidth`, and the master rail's right edge is inside the window (2026-12-16: 14 px over from 2200 px up) |

## Added 2026-12-29 (Desktop: two halves, big numbers, alarms)

| ID | Test | Pass when |
|---|---|---|
| DESK1 | Desktop fits one screen, larger text | `/desktop-proto.html` in a 1920 x 1010 window (a same-origin iframe will do): `--fs` is 18.5px, an icon name is at least 16px, its line at least 14px, a big number at least 55px; no two `.obj` boxes overlap; `#half-lib`, `#half-perf` and `#dock` are inside the window; no console error |
| DESK2 | Song counts match the cache | `GET /api/desktop/progress`: `scan.songs` equals the number of folders in `~/.bt-cache/STEMS`; `scan.logic.complete` equals the folders holding all six stems; `scan.lalal.complete` equals the folders holding six `extra_lalal_*.m4a` or six `extra_logic_*.m4a`; `stages` add up to `songs`; no Drive path is read (0 new DRIVE-SYNC-VIOLATION); the Desktop tiles show the same numbers |
| DESK3 | Each half fails alone | in the page, without touching the server: set every `libState.librarianDaemons[*].heartbeatAgeSec` to 700 and call `renderHalves()` -> `#half-lib` has class `down`, its pulse reads NO HEARTBEAT, the Librarian icons are grey, `#half-perf` is unchanged; set `deskProgErrSince` 65 s back -> the reverse; one daemon `running:false` -> its light is red and its icon has `alarm-red`; cache-pass `failed`, an empty stem and a stopped service each add a red line and outline CACHE, LIBRARY and MACBOOK |

## Updates to this spec

When a test should have existed but didn't, append it under its phase AND
say `regression: add <ID>` in the commit message. The spec evolves with the
system.
