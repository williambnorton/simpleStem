# Mark5 DevCycle — how an AI session works on this project

Written 2026-12-03 at the end of a long build session, so that another model (or a fresh session) can carry on the same way.
`CLAUDE.md` says what the project is and what its rules are. This file says how the daily work is done: request in, change
made, change proven, change handed over. Read `CLAUDE.md` and `AGENTS.md` first, then this.

## 1. The setting

- **Bill** plays guitar in the Mitchell Park Band (MPB) and builds **Mark5** (formerly simpleStem) for it. He asks in short
  messages, often several things at once, and tries each change within minutes.
- **Performer**: his MacBook. The portal is `bt-construction-kit/` (Express `server.js` on port 3000, plain JS in `public/`, no
  build step). The server serves the working tree, so an edit is live as soon as the page is reloaded.
- **Librarian**: a Mac mini that ingests songs and autoupdates from `origin/main`.
- Data is in `~/ClaudeDrive/simpleStem` (Google Drive) and the offline cache `~/.bt-cache`. Code is in `~/simpleStem-code`.
- A Cowork session sees three folders of the Performer in a Linux VM: `$HOME/mnt/simpleStem-code`,
  `$HOME/mnt/GoogleDrive-…--ClaudeDrive--simpleStem`, `$HOME/mnt/.bt-cache`. The VM cannot reach the Mac's `localhost`; the
  running page is reached through the Chrome extension.

## 2. One request, start to finish

1. **Read the request for what it literally says.** Where it can be read two ways and the choice is his, ask (one short
   multiple-choice question). Where a sensible default exists, take it and say so in the reply.
2. **Find the code before designing.** `grep -n` for the names; read the function; check the data really holds what the
   feature needs (a count, not a guess).
3. **Change only what the request needs.** Patches are small Python scripts that replace exact strings and `assert` each
   string occurs once. Then `node --check` every changed `.js`, and bump the `?v=` of a changed script in `index.html`.
4. **Prove it in the running page, silently** (section 3). Measure the thing asked for; do not infer it from the code.
5. **Docs**: the matching `docs/NN_*.md` paragraph and one row in `REGRESSION_TEST.md` that states how it was proven.
6. **Commit** (section 4), then write the finding into the claude.ai Project as `claude/simpleStem-<topic>-<date>.md`.
7. **Reply** (section 6) with the paste-ready push command (section 5).

Not done on any change so far, and said so in every reply: `public/README.html` and the "simpleStemArchitecture" Google Doc.

## 3. Proving a change without making a sound

Bill's rule: testing never starts audible playback, and sends no MIDI to Logic or the Helix unless he has been told.

Open a tab of the Chrome extension on `http://localhost:3000/` (ask for the tab list first, with "create if empty", and pass
that tab id). Then, in the page, before anything else:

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

- That keeps the page from writing to the server (every non-GET to those routes answers `{ok:true}`) and holds the master
  gain at 0. Signals are still there to measure before the master: `analyserNode`, a strip's `preFader`, `drumJam.bus()`.
- At the end: stop playback, go to `/failed-renders.html` in the same tab, put every key of `sessionStorage.__lsAll` back
  into `localStorage`, remove keys that were not there, close the tab. The page shares `localStorage` with Bill's own tab.
- The extension's JS tool: wrap the body in `await (async () => { … })()`; about 45 s per call; the result may not contain
  `=`, `?` or `&` (end with `.replace(/[=?&]/g, ' ')`).
- A wide layout can be looked at in a narrow test window through a same-origin `<iframe>` of the page, scaled down.
- The server is restarted with `POST /api/restart` from a page on `localhost:3000`; wait about 9 s.

Ways of measuring that have settled arguments here:

- **Timing between two signals**: record both with a `ScriptProcessor` into one buffer and cross-correlate second by second
  (this found the 21.3 ms loop stagger).
- **Is it the right audio**: decode the same file in the page, cut the same span, and find where the recording sits in it.
- **A walk or a hand-over**: read the start times off the module's `state()` and check they are whole loop lengths apart.
- **A gap**: the longest run of exact zeros in the recording.
- **A level or a filter**: the recording against its reference (ratio), or highs (sample-to-sample difference) against lows.

What automation cannot judge, say so: how it sounds, feel, loudness in the room. None of this session's work was listened to.

## 4. Git, from the VM

The checked-out branch is `feature/amps-aux-routing`; `main` is moved to it after every commit. The VM may not delete files
in the folder, so git leaves lock files behind; they are moved aside and Bill's push command removes them.

```
cd $HOME/mnt/simpleStem-code
git add <each changed file by name>          # never `git add -A`; `songpartscore_report.json` stays untracked
git -c user.name="$(git log -1 --format=%an)" -c user.email="$(git log -1 --format=%ae)" commit -q -F - <<'MSG'
<what changed, with Bill's words quoted>

<the attribution lines your own session gives you>
MSG
N=$(date +%s); for f in .git/HEAD.lock .git/objects/maintenance.lock .git/index.lock; do [ -f $f ] && mv -n $f .git/stale-$(basename $f)-$N; done
git branch -f main HEAD
[ -f .git/refs/heads/main.lock ] && mv -n .git/refs/heads/main.lock .git/stale-main-$N
```

The VM has no GitHub credentials. Bill pushes, with the command block of section 5. `git rev-parse --short origin/main` tells
whether he has.

## 5. Command blocks for Bill to paste

He pastes into an interactive zsh on a named machine. Every block:

- starts with `echo "commandSet created HH:MM"; echo "CommandSet Executed on \`hostname\` on \`date\`"` (Pacific time, from
  `TZ=America/Los_Angeles date +%H:%M`);
- is headed **On the Performer:** or **On the Librarian:**;
- has no `#` comments, no `set -e`, `exit` or `exec`;
- ends each step with `&& echo "STEP n ok" || echo "STEP n FAILED"`;
- has no `\"` inside `python3 -c '…'`, and uses single quotes or a quoted heredoc around any `!`.

The usual one:

```
echo "commandSet created HH:MM"; echo "CommandSet Executed on `hostname` on `date`"
cd ~/simpleStem-code && rm -f .git/stale-* && echo "STEP 1 ok" || echo "STEP 1 FAILED"
git push origin main && echo "STEP 2 ok" || echo "STEP 2 FAILED"
git log --oneline -1 origin/main | grep -q <short hash> && echo "STEP 3 ok" || echo "STEP 3 FAILED"
```

## 6. The reply

- First sentence: what is now there and that a reload gets it. Then what each control does, in his words for things.
- State every assumption made and every way it behaves that he might not expect.
- Say what was measured, with the numbers, and what was not checked ("not listened to").
- Own a mistake in one sentence and say what fixed it.
- Polite, plain, no jargon from the code unless he used it. He prefers ambiguity surfaced to a silent guess.

## 7. Rules that are not up for discussion

- His e-mail address is private: never into a request to an outside service without his explicit yes.
- Deleting is permanent. Delete only what he asked for, and confirm first what will go.
- Lyrics are never copied from lyric sites and never reproduced in chat. Only transcription of his own stems, or text he pastes.
- Every library song's six stems are in `~/.bt-cache` at all times. No Drive reads in a hot path.
- Never start Librarian services unless `ls ~/ClaudeDrive/simpleStem/STEMS | wc -l` on the mini is above 300.
- Never type into Logic unless a text field is known to have the focus. Full-screen control only when he has said so.
- No sub-agents unless he asks.

## 8. Traps this session fell into

- **Two functions with one name.** The `public/*.js` files are plain scripts sharing one global scope. A new `function
  kitLevels` in `kit-drums.js` was silently replaced by the existing one of that name. `grep -c "function <name>\b"
  public/*.js` before naming anything.
- **"Now" is not one instant.** Audio sources started with `start(0)` one after another came out up to 21 ms apart. Start
  several sources at one explicit time a little ahead (`audioCtx.currentTime + 0.05`).
- **A feature that depends on something still loading.** A LoopList press started its loop before the kit pieces had
  arrived. Ask what happens when the user is faster than the fetch.
- **Changing a direction without its picture.** Turning the spiral's walk round sent "next" out of the song; the layout had
  to turn with it. After a change of meaning, walk through it once as the user would, from the first press.
- **He may be looking at an older page.** When his report does not match the code, ask for a reload before changing anything
  (his screenshot settled it once).
- **Numbers written before they were measured.** A table cell was wrong once. Measure, then write.
- **Drive files that are in the cloud only** fail from the VM with "Resource deadlock avoided". Reading them once through the
  server (`/api/song/<song>/mpl/<stem>`) makes Drive fetch them; scripts keep copies (`drumjam_coverage/kit/`).
- **Strip changes made while a loop runs** go back when the loop ends (`songMixLoopEnd`). That is by design.

## 9. Where the history is

- The claude.ai Project "simpleStem": one note per piece of work, `claude/simpleStem-<topic>-<date>.md`, newest first.
- `REGRESSION_TEST.md`: one row per proven behaviour; "REGRESSION TEST" from Bill means run it.
- Open offers Bill has not taken up (do not start them unprompted): the "Get down" break button; more genre buttons for
  the drum spiral; release years and genres checked against a source (`drumjam_coverage/song_tags.json` is from memory);
  swing measured from the drum stems; skins; a real key change for the stems (see the 2026-12-03 note in the Project).
