# DrumJam coverage — how much of the library's drumming the starter beats make

Bill, 2026-12-01: "I want 75% of the MPB song library drum patterns to be creatable from the Drum Jam categories."

Two measurements. `dm.js`: the band's own drum-machine patterns (the Drums column of the MPB songlist). `score.js`: what the
drummers on the recordings play. Run from this folder, on the Performer:

    node extract.js ~/.bt-cache/STEMS "<Drive>/ClaudeDrive/simpleStem/STEMS" "<Drive>/ClaudeDrive/simpleStem/GRADES.json"
    node score.js "" coverage.json fails
    F1ONLY=1 node score.js "" coverage_family.json
    node explore.js "" 20
    node dm.js ~/.bt-cache/DRUM_MACHINE "<Drive>/ClaudeDrive/simpleStem/STEMS"

- `extract.js` writes `bars.json`: each song's kick and snare, bar by bar, from the Logic kit stems (`kick_MPL.json`, `snare_MPL.json`);
  the song's drum rows are used where there are no kit stems. Songs not in four are left out and counted as not creatable.
- `score.js` reads DrumJam's beats from the real code (`drum-feel.js`, the TREE of `drum-jam.js`), with the Busy slider in steps
  of 5% and the Swing slider at 0, 25, 50, 75, 100%, and compares. `coverage.json` has one record per song.
- `explore.js` lists the bars that would add most, one fixed bar at a time.
- `song_tags.json`: each spiral song's original release year and genre (Blues, Rock, Hard Rock, Jazzy, or empty), filled in by Claude on
  2026-12-02 from what it knows of the songs, not looked up. `library.js` copies them into `spiral` for the filter buttons and the
  Newest / Oldest orders. Correct a song there and run `library.js` again.
- `library.js <Drive>/ClaudeDrive/simpleStem/DRUM_PATTERNS.json` writes the SONG GROOVES of the DrumJam tab from `bars.json`:
  each song's groove, with the time in the song where its drum stem plays it; and the DRUM SPIRAL (`spiral`): each song's key and up to five (three until 2026-12-02; the first three are unchanged) of its
  biggest kinds of section with drums, and the four bars of each to loop. Run `extract.js` first.
- `kit/` (git-ignored) keeps every kit-stem MPL that was read once: Drive leaves some of these files in the cloud and then
  refuses the read from here. A file that cannot be read at all can be fetched once through the Performer
  (`/api/song/<song>/mpl/kick`), which makes Drive download it.
- `dm.js` writes out one recording of each drum-machine pattern number with `drumscribe.py` (kept in `dm.json`; delete it to
  transcribe again) and compares its typical bar with DrumJam's patterns. A loop may start on any sixteenth. Pattern 110 is the
  metronome and is not counted.

What is compared: kick and snare only (cymbal kind and rate are DrumJam controls of their own; ghost snares are ignored).
A pattern is the typical bar of some bars: the hits that are in at least half of them.
"Made" = at most one kick or snare hit different per bar and at least 80% agreement (F1); with `F1ONLY=1`, 80% agreement alone.
"Basic beat" = the typical bar of the whole song. A "stretch" = 8 bars of a song.
Lines A, B, C: the bar line as measured; or starting on beat 3; or starting on any beat with the grid at half or double tempo
(the grids of some songs run at double time or start on the wrong beat, and DrumJam's tempo and start are set by ear).

## Result, 2026-12-01 (line C; 325 songs; 18 beats in the hierarchy, 11 before)

| | 11 beats | 18 beats |
|---|---|---|
| Band's drum-machine patterns: songs whose pattern DrumJam makes (110 compared) | 103 (94%) | 105 (95%) |
| the same, exactly | 59 (54%) | 80 (73%) |
| Recordings: basic beat of the song, at most one hit a bar different | 53.2% | 71.1% |
| the same, exactly | 29.8% | 47.4% |
| the same, the 147 songs of the MPB songlist only | 59.2% | 73.5% |
| the same, four hits in five agree (`F1ONLY=1`) | 74.2% | 85.5% |
| Recordings: two thirds of the song's 8-bar stretches | 37.8% | 57.2% |
| Recordings: all 4,856 stretches | 48.0% | 66.1% |

What stays out of reach of starter beats: 1,371 different bars in the 1,645 stretches not made; 13 songs whose grid slips so that
no bar is typical; about 15 songs with no kit drums (hand percussion read as snare); 6 songs in three.
