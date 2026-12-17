# The four modes: one portal, four rooms

*Updated 2026-12-16. Covers portal build V1.12131809 and later.*

The buttons under the Mark5 logo switch the portal between four views.
Same server, same library, same Drive. Each mode is a different room for
a different job. This page is the visual tour; each section links to the
deep-dive doc for that room.

## Performer: the stage

![The Performer view: a song loaded with its section-colored waveform and lyric clips up top, transport and LOOPER mid-page, the Stem Mixer Console with six stem channel strips and the six-piece drum kit row below, the XR18 banner, the gig sidebar on the left and the song library underneath](images/mode_performer.png)

The room the band lives in at rehearsal and on stage. Song up top with its
section-colored waveform and placed lyrics, transport and LOOPER in the
middle, and the Stem Mixer Console below: six channel strips (vocals,
drums, bass, guitar, piano, other) plus the six-piece drum kit row, every
piece with its own fader, mute, solo and MPL takeover. The XR18 banner
shows where the sound is going; the gig sidebar holds tonight's setlist;
the library is one scroll away. Every control is named in
[03_PLAYER_REFERENCE.md](03_PLAYER_REFERENCE.md).

## Librarian: the curation desk

![The Librarian view: a light-themed dashboard with Plumbing status cards (Google Drive Live, CATALOG.json 328 rows, MPB Sheet Sync fully matched), the Living Pipeline of folder stages, ingest queues, recently ingested songs, library statistics and active background tasks with countdowns](images/mode_librarian.png)

The desk where the library is kept healthy, normally the Mac mini's
dashboard, viewable from anywhere. Plumbing cards say whether Drive,
`CATALOG.json` and the band's Google Sheet are in sync. The Living
Pipeline draws every folder a song passes through on its way to becoming
stems, with live counts (here 328 songs stemmed, 59 drum-machine tracks,
17 custom loops). Below sit the ingest queues, the Logic Pro stemming
queue, recent arrivals, library statistics and every background task with
a countdown to its next run. The full tour is
[07_LIBRARIAN.md](07_LIBRARIAN.md).

## MIDI: the Performer's control room

![The MIDI view: the hardware topology map (XR18, Ditto X4, U2MIDI, Helix Stadium, Logic Pro) with wire states, the Build-a-Song instrument palette with General MIDI kits, and the MPL Bank showing rows of named MPL sequences with per-row transport, faders and a describe box wired to Claude](images/mode_midi.png)

Everything MIDI in one dark console. The topology map at the top shows the
chain (XR18, Ditto X4 looper, Helix Stadium, Logic Pro over IAC) with
live wire states and per-device CC charts. Build a Song turns the
General MIDI palette into sections one instrument at a time. The MPL
Bank holds pattern rows (drums, bass, horns, leads) you trigger from the
keyboard, capture into sections, save to the library, or conjure by
typing a plain-English request into the describe box. The language behind
the rows is specified in [18_MPL_LANGUAGE.md](18_MPL_LANGUAGE.md); the
hardware addressing in [14_XR18_CONTROL.md](14_XR18_CONTROL.md).

## Desktop: the sound desk

![The Desktop view: a spatial map of the whole rig as draggable objects, with the Librarian machine on the left, Performer laptop objects in the center (Stemcutter, Gig Binder, Library, Cache, Logic Pro, Tagger), the XR18 hub wired to Helix, Ditto, mics, amp, mains and auxes, a live rack panel on the right and the wire log along the bottom](images/mode_desktop.png)

The whole rig as a desk you can see: every machine, app, folder and piece
of hardware is an object, every signal path a wire. The rack panel on the
right reports live state (XR18 online with per-aux trims, Helix and Ditto
CC maps, Logic's clock). The wire log at the bottom shows each MIDI/OSC
message as it happens, and preflight warnings surface at the top before
they bite at the gig. Objects, wires and right-click methods are
documented in [13_SOUND_DESKTOP.md](13_SOUND_DESKTOP.md).
