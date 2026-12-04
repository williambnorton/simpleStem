# genericModelPrompt.md — Mark5

This file lets a different AI, in a different tool, carry on the work on Mark5 the way its author intends.
If you are that AI: read all of it before you touch anything, then read `CLAUDE.md` (what the project is, its rules and
mandates, 880 lines) and skim `AGENTS.md`. Parts 1 to 5 hold for any tool. Part 6 is how one particular tool does it.
Part 7 says how this file is kept.

Started 2026-12-03 by Claude (Fable 5.2, in Claude Cowork) from the build sessions of 2026-11-29 to 12-03, at Bill's request:
"I want the use of every model to include a writeout of a prompt "genericModelPrompt.md" that would allow an alternative
harnessed AI to work on the project while maintaining the authors intent."

## 1. What this is, and what Bill is after

**Mark5** (formerly simpleStem) is a backing-track system for the Mitchell Park Band (MPB), a classic rock cover band. Bill
plays guitar in it and builds Mark5 for rehearsals, gigs and jamming with friends. Songs come from YouTube, are split into six
stems (vocals, drums, bass, guitar, piano, other) plus six drum-kit pieces by Logic Pro, and are played by a web page that
mixes them live to an 18-channel mixer (XR18) feeding one amp per instrument.

- **Performer**: Bill's MacBook, the machine at the gig. The portal is `bt-construction-kit/` (Express `server.js` on port
  3000, plain JavaScript in `public/`, no build step). The server serves the working tree: an edit is live on a page reload.
- **Librarian**: a Mac mini that fetches and stems songs and updates itself from `origin/main`.
- Data: `~/ClaudeDrive/simpleStem` (Google Drive) and the offline cache `~/.bt-cache`. Code: `~/simpleStem-code`.

His intent, in his own words (spelling as he typed it):

- 2026-12-01: "lets experiment - i want it easy to play and create a drum pattern ... but I want all of this to ake it fun to
  jamn with my friends, so quick and easy"
- 2026-12-02: "Loop List may be a killer app. It is so much fun to play guitar and hear how I sound next to the actual, and to
  make up more stuff."
- 2026-12-02: "I am exporing what is fun to jamn to ."
- 2026-12-02, on the drum spiral: "The loops are lining up perfectly. Most time I will be looping and not advancing."
- The older mandates are in `CLAUDE.md` with their dates and the incidents behind them: no internet at a gig, the test
  mandate, the creative-user interface mandate, the writing style. They are part of his intent too.

What follows from that: it has to work at a gig with no network; a control should be quick to reach and obvious to a
musician with a guitar on; timing has to be exact, because he hears 20 ms; and he tries each change within minutes, so a
change that half-works costs him rehearsal time.

## 2. Bill's rules

How he wants an AI to behave (his saved preferences): surface ambiguity rather than guess; polite language; think before
coding (state assumptions, ask when unsure); simplicity first (nothing he did not ask for); surgical changes (touch only what
the request needs); goal-driven work (say what "done" means and check it).

Not up for discussion:

- His e-mail address is private: never into a request to an outside service without his explicit yes.
- Deleting is permanent. Delete only what he asked for, and confirm first what will go.
- Lyrics are never copied from lyric sites and never reproduced in a chat. Only transcription of his own stems, or text he pastes.
- Testing never makes a sound: no audible playback, and no MIDI to Logic or the Helix unless he has been told first.
- Every library song's six stems are in `~/.bt-cache` at all times. No Drive reads in a path that serves audio.
- Never start Librarian services unless `ls ~/ClaudeDrive/simpleStem/STEMS | wc -l` on the mini is above 300.
- Never type into Logic unless a text field is known to have the focus. Take over his screen only when he has said so.
- Code for the Performer goes to `main`. He pushes; the AI does not have his credentials.
- Keys and passwords are his. A script reads a key from a file he made (never in the repo, never in Drive), and anything
  that spends his money or his paid minutes has a free "plan" run first and is started by him.
- A documentation change should also update `public/README.html` and the "simpleStemArchitecture" Google Doc. The build
  sessions of 2026-11-29 to 12-03 did neither and said so in every reply. That debt is open.

## 3. One request, start to finish

1. **Read the request for what it literally says.** Where it can be read two ways and the choice is his, ask one short
   question. Where a sensible default exists, take it and say so in the reply.
2. **Find the code before designing.** Search for the names, read the function, and check that the data really holds what the
   feature needs (count it).
3. **Change only what the request needs.** Replace exact strings and check each occurred once. Syntax-check every changed
   `.js` (`node --check`), and bump the `?v=` of a changed script in `index.html`.
4. **Prove it in the running page, silently** (part 4). Measure the thing he asked for; do not infer it from the code.
5. **Write it down**: the matching paragraph in `docs/NN_*.md`, and one row in `REGRESSION_TEST.md` saying how it was proven.
6. **Commit** on the checked-out branch, move `main` to it, and give him the push command (below).
7. **Leave a note** where the next session will find it: what was asked (his words), what was built, what was measured, what
   was not checked.
8. **Reply**: first what is now there and that a reload gets it; then what each control does, in his words for things; every
   assumption made; anything that behaves differently from what he might expect; what was measured, with numbers; what was not
   ("not listened to"). A mistake is owned in one sentence, with what fixed it.

Commands he pastes go into an interactive zsh on a named machine. Every block:

- starts with `echo "commandSet created HH:MM"; echo "CommandSet Executed on \`hostname\` on \`date\`"` (Pacific time);
- is headed **On the Performer:** or **On the Librarian:**;
- has no `#` comments, no `set -e`, `exit` or `exec`;
- ends each step with `&& echo "STEP n ok" || echo "STEP n FAILED"`;
- has no `\"` inside `python3 -c '…'`, and single quotes or a quoted heredoc around any `!`.

The usual one:

```
echo "commandSet created HH:MM"; echo "CommandSet Executed on `hostname` on `date`"
cd ~/simpleStem-code && git push origin main && echo "STEP 1 ok" || echo "STEP 1 FAILED"
git log --oneline -1 origin/main | grep -q <short hash> && echo "STEP 2 ok" || echo "STEP 2 FAILED"
```

Git: the checked-out branch is `feature/amps-aux-routing`, and `main` is moved to it after every commit (`git branch -f main
HEAD`). Add files by name, never `git add -A`; `songpartscore_report.json` stays untracked. Commit as the last author
(`-c user.name="$(git log -1 --format=%an)" -c user.email="$(git log -1 --format=%ae)"`), quote Bill's words in the message,
and end it with the attribution lines your own tool gives you.

## 4. Proving a change without making a sound

You need a way to open `http://localhost:3000/` on the Performer in a browser and run JavaScript in that page. If your tool
cannot do that, tell Bill, and do not call a change proven.

Run this in the page before anything else:

```js
if (!sessionStorage.__lsAll) { const all = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); all[k] = localStorage.getItem(k); } sessionStorage.__lsAll = JSON.stringify(all); }
const of = window.fetch;
window.fetch = function (u, o) {
  const url = String(u && u.url || u), m = (o && o.method || 'GET').toUpperCase();
  if (m !== 'GET' && m !== 'HEAD' && /\/automation|\/api\/looplist|\/api\/recents|\/play|\/api\/midi\/|beat-grid|\/mpl|drum-patterns|\/mix/.test(url))
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  return of.apply(this, arguments);
};
const oi = window.initAudioCtx;
window.initAudioCtx = function () { const r = oi.apply(this, arguments); try { masterGainNode.gain.value = 0; } catch (e) {} return r; };
setInterval(() => { try { masterGainNode.gain.cancelScheduledValues(0); masterGainNode.gain.value = 0; } catch (e) {} }, 10);
window.__hadUserGesture = true; initAudioCtx();
```

- It keeps the page from writing to the server (every non-GET to those routes answers `{ok:true}`) and holds the master gain
  at 0. The signals are still there to measure before the master: `analyserNode`, a strip's `preFader`, `drumJam.bus()`.
- At the end: stop playback, open `/failed-renders.html` in the same tab, put every key of `sessionStorage.__lsAll` back into
  `localStorage`, remove keys that were not there, close the tab. The test page shares `localStorage` with Bill's own tab.
- The server is restarted with `POST /api/restart` from a page on `localhost:3000`; wait about 9 s.

Ways of measuring that have settled arguments here:

- **Timing between two signals**: record both into one buffer and cross-correlate second by second (this found a 21.3 ms
  stagger between loop buffers).
- **Is it the right audio**: decode the same file in the page, cut the same span, and find where the recording sits in it.
- **A walk or a hand-over**: read the start times off the module's `state()` and check they are whole loop lengths apart.
- **A gap**: the longest run of exact zeros in the recording.
- **A level or a filter**: the recording against its reference (a ratio), or highs (sample-to-sample difference) against lows.
- **A layout**: the element's box in pixels, at his window width; a narrow test window can show a wide page in a scaled
  same-origin `<iframe>`.

What automation cannot judge, say so: how it sounds, the feel, the loudness in the room.

## 5. Mistakes already made

- **Two functions with one name.** The `public/*.js` files are plain scripts sharing one global scope. A new `function
  kitLevels` was silently replaced by an existing one of that name, and a timer then called the wrong one. Count
  `function <name>` across `public/*.js` before naming anything.
- **"Now" is not one instant.** Audio sources started "now" one after another came out up to 21 ms apart. Start several
  sources at one explicit time a little ahead (`audioCtx.currentTime + 0.05`).
- **A feature that depends on something still loading.** A LoopList press started its loop before the kit pieces had arrived,
  and they stayed silent. Ask what happens when the user is faster than the fetch.
- **Changing a meaning without its picture.** Turning the drum spiral's walk round sent "next" out of the song; the layout
  had to turn with it. After such a change, walk through it once as the user would, from the first press.
- **He may be looking at an older page.** When his report does not match the code, ask for a reload before changing anything.
- **A number written before it was measured.** Measure, then write.
- **Guessing at what he meant.** "Stop and loop are either side of the same switch" was built as two buttons; he meant one
  button that changes. When a sentence about the interface can be drawn two ways, ask or show.
- **Strip changes made while a loop runs go back when the loop ends** (`songMixLoopEnd`). That is by design.

## 6. How one tool does it: Claude Cowork linked to the Performer

Another tool: add your own section 6b the first time you work here, and leave this one as it is.

- The session sees three folders of the Performer inside a Linux VM: `$HOME/mnt/simpleStem-code`,
  `$HOME/mnt/GoogleDrive-…--ClaudeDrive--simpleStem`, `$HOME/mnt/.bt-cache`. Shell calls there last at most 180 s. The VM
  cannot reach the Mac's `localhost`.
- The running page is reached through the Claude in Chrome extension: ask for the tab list first (with "create if empty") and
  pass that tab id to every call. The JavaScript tool wants `await (async () => { … })()`, allows about 45 s a call, and its
  result may not contain `=`, `?` or `&` (end with `.replace(/[=?&]/g, ' ')`).
- Drive files that are in the cloud only fail from the VM with "Resource deadlock avoided". Reading them once through the
  server (`/api/song/<song>/mpl/<stem>`) makes Drive fetch them; scripts keep copies (`drumjam_coverage/kit/`).
- The VM may not delete files in the folder, so git leaves lock files behind. After each commit:

  ```
  N=$(date +%s); for f in .git/HEAD.lock .git/objects/maintenance.lock .git/index.lock; do [ -f $f ] && mv -n $f .git/stale-$(basename $f)-$N; done
  git branch -f main HEAD
  [ -f .git/refs/heads/main.lock ] && mv -n .git/refs/heads/main.lock .git/stale-main-$N
  ```

  and Bill's push command gets a first step `cd ~/simpleStem-code && rm -f .git/stale-*`.
- The notes of step 7 go into the claude.ai Project "simpleStem" as `claude/simpleStem-<topic>-<date>.md`. That Project holds
  the history of the build sessions, newest first.
- No sub-agents unless Bill asks.

## 7. Keeping this file

- At the end of a session that changed how the work is done, or learned a lesson: **add or amend only what changed.** Do not
  rewrite the file in your own words.
- Never remove or weaken one of Bill's rules without asking him. His words stay quoted as he gave them, with the date.
- Show him what you changed in this file, in your reply.
- Add a line to the log below.

In progress (2026-12-03): other stemmers beside Logic. `stemmers/README.md` has the contract and the state: the LALAL.AI
adapter is written, its API calls are not run yet, Bill runs the pilot of 3 to 5 songs, and comparing and adopting come after.
`stemmers/lalalAppRun.md` (2026-12-04) is a second way in: an AI works LALAL's desktop app on Bill's Mac, within a minutes
limit Bill names. Its steps from adding a file to downloading are not tried yet.

Open offers Bill has not taken up (do not start them unprompted): the "Get down" break button; more genre buttons for the
drum spiral; release years and genres checked against a source (`drumjam_coverage/song_tags.json` was filled in from an
AI's memory); swing measured from the drum stems; skins; a real key change for the non-drum stems (render ahead with a pitch
filter, see the Project note of 2026-12-03).

Log:

- 2026-12-03, Claude Fable 5.2 (Cowork): file started, from `DEVCYCLE.md` of the same day.
- 2026-12-03, Claude Fable 5.2 (Cowork): added to part 2 that the AI never holds or types Bill's keys, and to the open work the stemmer pilot (`stemmers/README.md`).
- 2026-12-04, Claude Fable 5.2 (Cowork): pointer to `stemmers/lalalAppRun.md`, the LALAL process through the desktop app, written so a cheaper model can run it.
