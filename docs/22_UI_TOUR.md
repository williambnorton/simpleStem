# UI tour — Mark5 in pictures

*Updated 2026-12-17. Covers portal build V1.12131809 and later.*

Mark5 (called simpleStem until November 2026) is the band's backing-track system: it splits any stereo song into instrument stems and lets you blend them live, at rehearsal or on stage. This page walks through the screens in the order you meet them. Every picture is a real screenshot of the running portal; the song shown is "All Right Now" by Free. Each section links to the reference page that covers the controls in full.

All screenshots live in [`docs/screenshots/`](screenshots/).

## The portal at a glance

![The portal with a song loaded: sidebar on the left, player and Stem Mixer Console in the middle, master volume rail on the right](screenshots/overview_portal.png)
*The Performer portal with a song loaded. Left: the sidebar. Middle: the player and the Stem Mixer Console. Right: the master volume rail.*

The portal is one page in Chrome at `http://localhost:3000`, organized in three columns.

- **Sidebar (left).** The four machine buttons at the top (**Performer**, **Librarian**, **MIDI**, **Desktop**) switch between the portal's main views. Below them are the song search box, the **SYSTEM SETLISTS** picker and the open setlist with its own transport and **autoplay** switch, then the collapsible **LOOPLIST** and **CURATION** drawers, **Settings**, and the running version with an **Update** button when a newer build is waiting.
- **Player (middle).** The song title, the meta pills, the visualizer, the action bar, the transport, the **LOOPER**, **OVERDUB**, **PITCH FIX**, and the **Stem Mixer Console** with one channel strip per stem.
- **Master volume rail (right).** A full-height fader marked in percent and dB, with latching **+5** and **+10** dB boost buttons.

See [Overview](01_OVERVIEW.md), [The four modes](21_FOUR_MODES.md) and [Player reference](03_PLAYER_REFERENCE.md).

## First launch

![The portal before a song is chosen: "Select a Song to Begin Construction" above the Song Library](screenshots/getting_started_first_launch.png)
*Before a song is chosen, the player reads "Select a Song to Begin Construction" and the Song Library fills the middle column.*

Until you pick a song, the player is an empty card. Below it are the library tabs: **Song Library**, **Jam Tracks**, **Setlist**, **Loop Library**, **Clip Library** and **DrumJam**, with the **ADMIN** tools and the **SELECTED SONGS** actions on the right. See [Getting started](02_GETTING_STARTED.md).

## The Song Library

![The Song Library table with title, artist, grade, duration, tempo, key, singer, drum pattern, plays, last played, age and action columns](screenshots/library_table.png)
*The Song Library: one row per song, colour-coded by singer, with sortable columns.*

Each row has a play button, a favourite star, the title and artist, and the song's data: **GRADE**, **DUR**, **TEMPO**, **KEY**, **SINGER**, **DRUM** (the drum pattern as BPM@pattern), **PLAYS**, **LAST** and **AGE**. **SRC** plays the original stereo instead of the stems, and **⋯** opens the song's options. Click a header to sort.

![The song options modal with the Source URL, LALAL.AI re-stem and delete rows](screenshots/library_action_menu.png)
*The ⋯ button opens the song options: the source URL with Open and Re-fetch, a LALAL.AI re-stem queue, all metadata, and a two-click permanent delete.*

See [The Library](05_LIBRARY.md).

## Adding a song

![The CURATION drawer: the "Paste YouTube URL + Enter to ingest" box and the Browse for audio content button](screenshots/getting_started_ingest_tracker.png)
*The CURATION drawer in the sidebar. Paste a YouTube URL and press Enter to ingest it; the ingest tracker appears under the box while it works.*

A pasted URL is fetched, split into stems (Logic Pro's Stem Splitter, or LALAL.AI), tagged with tempo and key, and added to the library. See [Getting started](02_GETTING_STARTED.md#adding-a-song-from-youtube).

## The player

![The full player for a loaded song: title, meta pills, visualizer, action bar, transport, LOOPER, OVERDUB, PITCH FIX and the Stem Mixer Console](screenshots/getting_started_player_loaded.png)
*A loaded song, top to bottom: title and pills, visualizer, action bar, transport, LOOPER, OVERDUB, PITCH FIX, and the Stem Mixer Console.*

### Meta pills

![The pill row: 122 BPM, A major key, drum pattern 95@120, MPL drums, and the backing track](screenshots/getting_started_mode_pills.png)
*The pill row: **BPM**, **KEY**, **DRUM**, **MPL DRUMS** and **BACKING**.*

The pills show the song's tempo and key and switch playback modes. Engaging the **DRUM** pill plays a drum-machine pattern in place of the drum stem; **BACKING** plays a backing track. The mode you choose is remembered per song.

![The pill row with the drum pill's alternates hint showing the current pattern 95@120](screenshots/player_meta_pills.png)
*Right-click the DRUM pill to pick another drum pattern; the hint shows the current one.*

### Visualizer and sections

![The visualizer with coloured section bands labelled VERSE, CHORUS, OUTRO and SOLO, and lyric and action markers](screenshots/player_visualizer_sections.png)
*The visualizer in STEMS mode: the waveform of every stem, section bands (VERSE, CHORUS, SOLO, OUTRO) and the actions lane of lyric (L) and other markers.*

### Action bar

![The action bar with the Drop a Play Clip action dialog open](screenshots/player_action_bar.png)
*The action bar. **+ CLIP** opens "Drop a Play Clip action": pick a clip, anchor it to start or end at the playhead, set a boost, and drop it on the timeline.*

The action bar edits the song's timeline: **+ CLIP**, **+ COUNT-IN**, **SETSTART**, **+ ACTION**, **SKIP**, and the lyrics tools (**AUTO PLACE**, **SHOW LYRICS**, **CLEAR LYRICS**, **LYRICS PAGE**), plus **MIDI SYNC**. The grey panel on the right counts the song's actions and has **INIT**, **NEXT**, **SAVE** and **CLEAR**.

### LOOPER

![The LOOPER engaged on the Intro section, 0.75 bars, 0.00s to 1.46s, armed](screenshots/player_looper.png)
*LOOPER engaged on a section: it names the section and its range and waits for Play. **CYCLES** sets how many times it repeats (∞ by default); **SECTIONS** widens the loop to the next sections.*

See [Player reference § LOOPER](03_PLAYER_REFERENCE.md#7-looper-click-count-in-and-voice-control) and [Loop and overdub](11_LOOP_OVERDUB.md).

### Stem Mixer Console

![The mixer header: UNSOLO, UNMUTE, ALL FADERS presets, the XR18 output banner and the header buttons](screenshots/player_mixer_header.png)
*The mixer header. The banner reports the XR18's state; here the XR18 is connected but the Mac's default output is its own speakers, with **→ XR18** and **→ Sys Out** to switch.*

Below the header, each stem (**VOCALS**, **DRUMS**, **BASS**, **GUITAR**, **PIANO**, other) has its own strip: a fader with 100/75/50/10/5 presets, **L** and **R** pan, **M**ute and **S**olo, and quick-boost buttons. **OUTPUT ROUTING** sends the stems to stereo, to all amps, or splits them around the room. See [Player reference § Stem Mixer Console](03_PLAYER_REFERENCE.md#9-stem-mixer-console), [XR18 control](14_XR18_CONTROL.md) and [Synths to amps](20_SYNTHS_TO_AMPS.md).

## DrumJam

![DrumJam: a drum-kit mixer above a dark drum machine with tempo, sequence, fill and pattern choices](screenshots/tour_drumjam.png)
*DrumJam: the six drum-kit strips (kick, snare, toms, hi-hat, cymbals, percussion) above the drum machine, with tempo, sequences, fills and a library of grooves (straight, blues/swing, dotted, train, leaning, half-time).*

## Jam Tracks and the Loop Library

![The Jam Tracks tab](screenshots/tour_jam_tracks.png)
*The Jam Tracks tab (below the drum-kit strips): backing tracks to play over, kept apart from the song library, each playable as **Source** or **Stems**.*

![The Loop Library tab](screenshots/tour_loop_library.png)
*The Loop Library tab: loops cut from songs, filtered by instrument (**DRUMS**, **BASS**, **GUITAR**, **PIANO**). Click loops to build a combo, or add them to a **Sequence** that auto-advances.*

## The Librarian

![The full Librarian dashboard: Plumbing, Living Pipeline, Ingest Pipeline, Pending and Recent, Library Statistics, Active Tasks, Library and Librarian Daemons](screenshots/librarian_dashboard.png)
*The `/librarian` dashboard for the Mac mini that ingests and indexes songs: Drive and catalog health, the living pipeline of folders, the ingest queue, library statistics, background tasks with countdowns, and the daemons that keep it running.*

See [The Librarian](07_LIBRARIAN.md).

## The MIDI console

![The MIDI console: the MIDI topology diagram, Build a Song with instrument buttons, and the MPL bank](screenshots/tour_midi_console.png)
*The MIDI console, the Performer's control room: the live topology of the XR18, Ditto X4, Helix Stadium and Logic Pro, a **BUILD A SONG** row of instruments, and the **MPL BANK** of patterns.*

See [MPL language](18_MPL_LANGUAGE.md) and [MPL library](19_MPL_LIBRARY.md).

## The Sound Desktop

![The Sound Desktop: the whole rig drawn as desk objects connected by MIDI, USB and audio wires, with live status panels](screenshots/tour_sound_desktop.png)
*The Sound Desktop draws the whole rig as objects on a desk (Librarian, Drive, catalog, queue, the MacBook Pro, cache, XR18, Helix Stadium, Ditto X4, mics, instruments, amps) joined by the wires that actually carry MIDI and audio, with live status panels on the right and bottom.*

See [Sound Desktop](13_SOUND_DESKTOP.md) and [System architecture](16_SYSTEM_ARCHITECTURE.md).
