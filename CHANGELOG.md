# Mark5 changelog

What changed in Mark5, newest first, in the words a bandmate would use. Each entry names the commit
(`git show <hash>`). Older history is in `git log`. The rules for keeping this file are in
[docs/00_DOCS_GUIDE.md](docs/00_DOCS_GUIDE.md).

*Updated 2026-12-16. Entries through commit 31fa303; the first four lines below are in portal build V1.12131936 and later.*

## 2026-12-16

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
