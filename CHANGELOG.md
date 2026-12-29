# Mark5 changelog

What changed in Mark5, newest first, in the words a bandmate would use. Each entry names the commit
(`git show <hash>`). Older history is in `git log`. The rules for keeping this file are in
[docs/00_DOCS_GUIDE.md](docs/00_DOCS_GUIDE.md).

*Updated 2026-12-17. Entries through commit 4ccb522; the first four lines below are in portal build V1.12131936 and later.*

## 2026-12-17

- **Previous gigs order.** The pull-down now lists the gigs in the order of the tabs in the Mitchell Park song-list sheet (newest first), with each gig's sets in order, instead of A-Z.

- **Previous gigs pull-down.** One flat list of every set of earlier gigs, `<gig>-<MM-DD>-set<N>`, filled from the gig tabs of the New Mitchell Park Song List sheet (ALPR, EDR, MV, NK3, May Day, tesla, LSA JSG, flock) and OPPCTR 828. A setlist whose name ends in `-set<N>` or `-encore` shows there instead of in the own-setlists pull-down. The sets are saved setlists, queued for the Sync to GDrive button; songs not in the library are left out.
- **Song lists pull-down and Gigs pull-down.** New lists computed from the library: Upbeat (BPM 120 or more), InTheCan, Rehearse, TBD (the grade letters) and Least Played (the 25 fewest plays). All song lists, the singer lists included, are in one pull-down under the setlist pull-down, and the gigs are in another. The first gig, OPPCTR 828, has three sets (`OPPCTR_828-set1` to `-set3`) linked to library songs; the songs not in the library are not in the sets.
- **SAVE is local first; Sync to GDrive.** SAVE and every song-metadata edit (mutes and levels, pitch, sections, lyric placement, singer) write only to `~/.simpleStem-catalog/config/songs/` and queue the changed keys; a cloud button with a count appears, and pressing it writes just those keys into the song's `metadata.json` on Drive (the Librarian's own fields are left alone). Disabled while a song plays, never automatic. A song loads from the local copy when Drive does not answer, and a SAVE no longer fails when Drive is slow. Setlists, gigs, grades and singers, tags and drum-pattern votes work the same way (whole file, queued in `~/.simpleStem-catalog/config/files-queue.json`): saving or deleting one never waits on Drive, the hourly Drive-to-local copy leaves a queued file alone, and the one button writes them all.
- **The hourly cache jobs no longer freeze the server while Drive is slow.** The stem, custom-loop, drum-pattern and backing-track passes asked Drive whether their folder exists with a blocking call (the `DRIVE-SYNC-VIOLATION` lines in the log). They now ask without blocking; a Drive that does not answer within 3 seconds means that pass skips this hour.
- **The server log and activity record survive a failure.** Each log line now starts with its local time; `performer.sh` keeps 20,000 log lines (was 2,000, about two days); the activity feed is also appended to `~/.simpleStem-catalog/activity.jsonl` (previous run kept as `.prev`). The 2026-12-27 park failure could not be dated because the log had no times and the activity feed lived only in memory.
- **Stem health no longer reads a slow Drive as missing files.** The Librarian table's `N/6` now looks at the local cache first, counts a stem missing only when Drive says it is not there, shows *N not checked (Drive slow)* when Drive does not answer, and re-reads titles from Drive at most once an hour (it was a Drive scan of all songs every 5 minutes, about 40 s each). Found in the 2026-12-27 park failure, where a Drive stall made present stems read as missing.
- **Performer starts itself at login.** `performer_boot.sh` and `com.simplestem.performer.plist` (install lines in the script's header) wait for Google Drive, then run `performer.sh start` unless the portal already answers on :3000. Until now the server came back after a reboot only when someone ran `performer.sh start`.
- **Rename a song from the header.** Double-click the title or artist at the top of the player, type a new name, press Enter: the song's folder, its `_SOURCE`/`_MPL` files, the cache copies, setlists, gigs, grade, singer and drum favorites all take the new name. Letters, digits, spaces and hyphens only; an existing name is refused; a failed step is undone. (`8201a7d`)
- **Browser tab title.** The tab shows the loaded song's title with the first-and-only marker (`· only`, `· #2 of 2`); the build stamp is no longer in it. (`4ccb522`)
- **Readiness spelling.** The readiness save route accepts InTheCan / Rehearse / tbd, the spelling the library and the gig and practice filters already use; before, it only accepted three other names that nothing in the page sent. (`4ccb522`)
- **Setlist HumanRightsRallyDec26.** Song 16 points at the Sympathy For The Devil lyric video that is in the library (24 of 24 cached). Data only, no commit.

## 2026-12-16

- **Stop MPL.** A red Stop on the MPL banner and in the MPL Player: every loop ends, every strip goes back to its stem, a spoken lyric stops. Row edits are kept. (`182522f`)
- **MPL with the song stopped.** Press a row's key while the song is paused and the loop plays on its own clock, at the song's speed, from the playhead. (`182522f`)
- **MPL level follows the master.** A loop now scales with the master slider like the stems do, so it sits in the mix instead of shouting over it. (`182522f`)
- **Drum spiral: In player.** A section loops in the player on the song's own timeline, drums alone; unmute a strip and it joins in time. Walks move on after the set number of trips. (`182522f`)
- **Drum machine song clock.** With a drum pattern as the source the timeline, the scrubber and the Drums strip's saved fader moves all follow song time. (`182522f`)
- **Curation panel.** Adding songs (URL paste, ingest progress, Browse) lives in its own roll-up, out of the way at a gig. System Setlists and the LoopList roll up too; the setlist starts open. (`182522f`)
- **Setlist autoplay box.** Checked: the next song starts by itself when one ends. Unchecked: it loads and waits for Play. (`182522f`)
- **SAVE keeps more.** The Show Lyrics state and any stem fader or mute you touched yourself are saved with the song. (`182522f`)
- **LALAL.AI in the library.** Queue a song for re-stemming from its menu (spends nothing until a run starts), an amber play button and a light orange console mark songs on LALAL stems, and the extras bank gets boost, solo and clear buttons. (`182522f`)
- **Space bar.** Space plays or pauses even right after clicking a fader or button; only typing in a text box keeps the key. Unnamed controls got names for screen readers. (`182522f`)
- **The four modes, in pictures.** New page docs/21_FOUR_MODES.md: one screenshot each of Performer, Librarian, MIDI and Desktop, with what each room is for and where its deep-dive doc is. The Overview front picture is filled in with the Performer view. (`618d8db`)

## 2026-12-16

- **Regression pass fixes.** The help script parses again (it had stopped loading on every page); every form control has a name; the master volume rail no longer overhangs the window on screens 2200 px and wider; `/api/health` names the calls behind `driveSyncViolations`; four documentation screenshots were added (looper, mixer, library, Librarian). The docs and the regression spec no longer mention the removed top-row tiles. (`65097c9`, `b0f4966`, `d3a53c9`, `182afc8`, `3554a4d`)

## 2026-12-14

- **Top row.** The tiles are BPM, KEY, DRUM, MPL DRUMS and BACKING. The WiFi, SOURCE, DRUMJAM, 6 STEMS and date/time tiles are gone. (`31fa303`, `1563cc5`, `90da296`)
- **Version number.** The build stamp (V1.MMDDHHMM) is larger and bold. (`90da296`)
- **PITCH FIX.** The name is on top in black, the SEMI and CENT knobs sit side by side, RESET is under them. (`90da296`, `1e037fc`)
- **Pitch is saved with the song.** SAVE keeps SEMI and CENT. Each song opens at its saved pitch, or 0 if none was saved. (`1e037fc`)

## 2026-12-13

- **A saved loop.** SAVE keeps which sections are looped and the number of cycles. When the song opens, LOOPER shows on with its green frame round the saved section ("waiting for it"). Play starts the song, enters the loop at the saved section, loops the saved number of cycles (or until you turn LOOPER off), then plays on to the end. Pressing LOOPER while it is waiting removes the saved loop. (`a14e4a7`, `258ade8`)

## 2026-12-12

- **All faders ride the timeline.** Kit pieces and the extras row get INIT, fade events and mute, like the six stems. (`32ab8ac`)
- **No signal, greyed.** A stem or kit piece with no sound in the song is greyed. (`40da3d8`)
- **Faders are renamable.** Every fader, kit pieces and extras row included, keeps its name with the song. (`f982082`)

## 2026-12-11

- **Librarian LALAL.AI run.** `librarianRun.md` walks the whole library through LALAL.AI on the free queue. (`1439d46`)
- **Extras row.** It shows the six strongest stems and greys what has no signal. (`3b25fcd`, `0e21855`)
- **Start state.** Every song has one; Play makes strips 1 and 2 audible. (`e4870d1`)
