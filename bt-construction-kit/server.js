const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, execFileSync, spawn } = require('child_process');

// Bill 2026-12-27: every server log line carries its local time. At the park the log showed a
// Drive stall but not when it happened, because the lines had no times.
for (const m of ['log', 'warn', 'error']) {
  const orig = console[m].bind(console);
  console[m] = (...a) => orig(new Date().toLocaleString('sv-SE'), ...a);
}

const app = express();
const PORT = process.env.PORT || 3000;

// ── Boot-trace journal (initialized FIRST so it captures every later step,
// including readDiskVersion() which itself touches Drive) ─────────────────
// Append-only post-mortem log. Every potentially-blocking boot step writes a
// line BEFORE the call, so if the process hangs (e.g. Drive Stream stalls on
// fs.existsSync with no internet) the trace records exactly which phase we
// died in. Located on LOCAL disk (~/.simpleStem-catalog/) so writes never
// themselves touch Drive.
const BOOT_TRACE_PATH = path.join(os.homedir(), '.simpleStem-catalog', 'boot-trace.log');
const BOOT_T0 = Date.now();
const BOOT_PID = process.pid;
try { fs.mkdirSync(path.dirname(BOOT_TRACE_PATH), { recursive: true }); } catch (e) {}
try {
  if (fs.existsSync(BOOT_TRACE_PATH)) fs.renameSync(BOOT_TRACE_PATH, BOOT_TRACE_PATH + '.prev');
} catch (e) { /* ignore */ }
function bootTrace(phase, kind, msg) {
  try {
    const dt = Date.now() - BOOT_T0;
    const line = `${new Date().toISOString()} pid=${BOOT_PID} +${dt}ms ${kind} ${phase}${msg ? ' ' + msg : ''}\n`;
    fs.appendFileSync(BOOT_TRACE_PATH, line);
  } catch (e) { /* never let tracing crash the boot */ }
}
// bootPhase wraps a function with ENTER/EXIT and a 5 s watchdog that emits
// STILL_IN lines while async I/O is pending. Synchronous hangs that freeze
// the event loop won't fire STILL_IN, but the ENTER line is still on disk
// — that's enough to identify the offending phase post-mortem.
function bootPhase(name, fn) {
  bootTrace(name, 'ENTER');
  const t0 = Date.now();
  let resolved = false;
  const watchdog = setInterval(() => {
    if (!resolved) bootTrace(name, 'STILL_IN', `elapsed=${Date.now() - t0}ms`);
  }, 5000);
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.then(
        v => { resolved = true; clearInterval(watchdog); bootTrace(name, 'EXIT', `duration=${Date.now() - t0}ms`); return v; },
        e => { resolved = true; clearInterval(watchdog); bootTrace(name, 'ERROR', `duration=${Date.now() - t0}ms msg=${e && e.message}`); throw e; }
      );
    }
    resolved = true; clearInterval(watchdog);
    bootTrace(name, 'EXIT', `duration=${Date.now() - t0}ms`);
    return result;
  } catch (e) {
    resolved = true; clearInterval(watchdog);
    bootTrace(name, 'ERROR', `duration=${Date.now() - t0}ms msg=${e && e.message}`);
    throw e;
  }
}
bootTrace('boot', 'ENTER', `node=${process.version} pid=${BOOT_PID}`);

// ── Version / self-update ───────────────────────────────────────────────────
// VERSION (at the simpleStem root) is the single source of truth. The running
// process captures its version at boot (BOOT_VERSION). Because the repo lives on
// Google Drive, editing code on the mini eventually syncs the new VERSION to the
// laptop's disk — at which point readDiskVersion() != BOOT_VERSION means an
// update is staged and the server should be restarted to run it.
function SIMPLE_STEM_ROOT_FOR_VERSION() {
  return process.env.SIMPLE_STEM_ROOT || path.join(os.homedir(), 'ClaudeDrive', 'simpleStem');
}
// Version is a BUILD TIMESTAMP in local time, formatted V1.MMDDHHMM (8 digits
// after the dot — month, day, hour, minute) derived from the newest
// modification time across the code files. No manual bumping: when Drive
// syncs a newer file to this machine, the on-disk version advances, and the
// running process (which captured its version at boot) sees the diff.
function CODE_FILES() {
  const root = SIMPLE_STEM_ROOT_FOR_VERSION();
  return [
    path.join(__dirname, 'server.js'),
    path.join(__dirname, 'public', 'app.js'),
    path.join(__dirname, 'public', 'index.html'),
    path.join(__dirname, 'public', 'styles.css'),
    path.join(root, 'performer.sh'),
    path.join(root, 'queue_runner.sh'),
    path.join(root, 'stem.sh'),
  ];
}
function fmtVersion(d) {
  const p = n => String(n).padStart(2, '0');
  return `V1.${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}
function readDiskVersion() {
  let newest = 0;
  for (const f of CODE_FILES()) {
    try { newest = Math.max(newest, fs.statSync(f).mtimeMs); } catch (e) {}
  }
  return newest ? fmtVersion(new Date(newest)) : 'unknown';
}
// Memoized flavor for request paths (no-internet mandate): three of the
// CODE_FILES live on Drive, so the raw readDiskVersion stats Drive on
// every /api/version and dashboard poll. A 60 s ASYNC refresher keeps
// the update chip honest while keeping Drive out of every hot path.
let _verMemo = { v: null, at: 0 };
async function refreshDiskVersionMemo() {
  let newest = 0;
  for (const f of CODE_FILES()) {
    try {
      const st = await Promise.race([
        fs.promises.stat(f),
        new Promise((_, rej) => setTimeout(() => rej(new Error('drive-timeout')), 2000)),
      ]);
      newest = Math.max(newest, st.mtimeMs);
    } catch (e) {}
  }
  if (newest) _verMemo = { v: fmtVersion(new Date(newest)), at: Date.now() };
}
function readDiskVersionMemo() { return _verMemo.v || BOOT_VERSION; }
setImmediate(() => { refreshDiskVersionMemo().catch(() => {}); });
setInterval(() => { refreshDiskVersionMemo().catch(() => {}); }, 60 * 1000);
bootTrace('readDiskVersion', 'ENTER');
const BOOT_VERSION = readDiskVersion();
bootTrace('readDiskVersion', 'EXIT', `version=${BOOT_VERSION}`);

const CACHE_FILE = path.join(__dirname, 'durations.json');
let durationCache = {};

if (fs.existsSync(CACHE_FILE)) {
  try {
    durationCache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch (e) {
    console.error('Error reading duration cache:', e);
  }
}

function getAudioDuration(filePath) {
  if (durationCache[filePath]) {
    return durationCache[filePath];
  }
  try {
    const stdout = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath], { encoding: 'utf8', timeout: 8000 });
    const duration = parseFloat(stdout.trim());
    if (!isNaN(duration) && duration > 0) {
      durationCache[filePath] = duration;
      fs.writeFileSync(CACHE_FILE, JSON.stringify(durationCache, null, 2), 'utf8');
      return duration;
    }
  } catch (err) {
    // Graceful fallback
  }
  return null;
}

app.use(cors());
app.use(express.json());
// A NUL byte or an over-long name in the address can never be a real file.
// Answer 400 here; the file system would answer with a 500 that quotes a
// full path on this machine.
app.use((req, res, next) => {
  let p;
  try { p = decodeURIComponent(req.path); } catch (e) { return res.status(400).json({ error: 'bad address' }); }
  if (p.includes('\0') || p.split('/').some(seg => seg.length > 255)) {
    return res.status(400).json({ error: 'bad name in address' });
  }
  next();
});

// In-flight request counter for the no-internet mandate's Drive-sync
// guard (armed further down, after SIMPLE_STEM_ROOT is defined). Sync
// Drive fs calls are only violations while a request is being handled;
// boot-time and timer-driven code paths are exempt.
app.use((req, res, next) => {
  _inflightRequests++;
  let done = false;
  const dec = () => { if (!done) { done = true; _inflightRequests = Math.max(0, _inflightRequests - 1); } };
  res.on('finish', dec);
  res.on('close', dec);
  next();
});

// Identity — am I running on the Performer or the Librarian? The two
// machines run different daemons + have different operator workflows,
// so visiting `/` should default to the right dashboard:
//   - Performer (laptop, 36GB, drives XR18): main simpleStem app (mixer,
//     library, gigs) — i.e. index.html.
//   - Librarian (mini, 8GB, 24/7 ingest+catalog): the Librarian view —
//     librarian.html.
// The operator can still toggle to the other view by clicking the brand
// chip's [Performer | Librarian] words. Override via SIMPLESTEM_IDENTITY
// env var for testing / dual-role machines.
const MACHINE_IDENTITY = (() => {
  if (process.env.SIMPLESTEM_IDENTITY) return process.env.SIMPLESTEM_IDENTITY.toLowerCase();
  const hn = os.hostname().toLowerCase();
  // Fuzzy substring matches so casing, misspellings, hostnames like
  // "MyLibrarian-Mini" or "Bill's-Performer.local" all resolve cleanly.
  // "brari" disambiguates librarian; "erform" disambiguates performer.
  // Bill 2026-06-28: "the hostname matching should be fuzzy — contains
  // 'erform' vs 'brari'."
  if (hn.includes('brari'))  return 'librarian';
  if (hn.includes('erform')) return 'performer';
  // Fall back to performer — historically the laptop has been the only
  // machine running this server, and dropping a librarian onto an
  // unknown host would be more confusing than dropping a performer.
  return 'performer';
})();
console.log(`[identity] machine = ${MACHINE_IDENTITY} (hostname: ${os.hostname()})`);

// Identity-aware root — MUST be registered before express.static, which
// would otherwise serve index.html for every `/` regardless of machine.
// The toggle widget in either page (?view=librarian / ?view=performer)
// short-circuits this default when the operator wants the other view.
app.get('/', (req, res, next) => {
  const wantView = (req.query.view || '').toLowerCase();
  const target = (wantView === 'librarian' || wantView === 'performer')
    ? wantView
    : MACHINE_IDENTITY;
  if (target === 'librarian') {
    return res.sendFile(path.join(__dirname, 'public', 'librarian.html'));
  }
  // 'performer' or anything else → main app.
  return next();   // let express.static pick up /index.html
});

// Small endpoint the client uses to learn which machine it's talking to,
// so the brand chip can light up the correct half of the toggle.
app.get('/api/identity', (req, res) => {
  // homeUser: the basename of $HOME (usually "wbn"). Used by the
  // Librarian click-to-copy feature to expand "~/…" paths to absolute
  // "/Users/<user>/…" so pasting into Finder/iTerm/rsync always works.
  const homeUser = path.basename(os.homedir() || '');
  res.json({ machine: MACHINE_IDENTITY, hostname: os.hostname(), homeUser });
});

// ─── KEEP-ALIVE BUSTER (2026-06-28) ───────────────────────────────────────
// Bill hit a recurring "no stems responded after 3s" failure that the
// diagnostic traced to Chrome's keep-alive connection pool. When an
// audio fetch is aborted mid-stream (which happens whenever a user
// clicks a new song before the previous one finishes loading), Node
// reports EPIPE on the server side. The TCP connection enters a
// half-closed state. Chrome doesn't realize this — it reuses the
// socket for the next request, writes the request, then waits forever
// for a response that's never coming.
//
// Net effect: one EPIPE'd fetch can wedge Chrome's per-origin pool of
// 6 connections. Subsequent fetches (audio, heartbeat, prefetcher all)
// queue behind dead sockets. From the user's POV the server "stops
// responding" even though curl proves it's fine.
//
// Connection: close is HARMFUL on /api/audio/* paths. Chrome's <audio>
// element issues a Range request, gets the response, and then internally
// tries to reuse the socket for streaming buffer reads. With
// Connection: close the socket closes immediately and Chrome's media
// element stalls at networkState=2/readyState=0 for >3s — the exact
// 2026-06-28 gig failure mode. Verified 2026-06-29: fetch() reads the
// full 6.5MB in 27ms with Connection: close set, but <audio> stalls.
//
// We keep Connection: close ONLY on /api/health (where it's harmless;
// the heartbeat is short fetches) so wedged-socket recovery on that
// path remains, but the audio path stays default keep-alive.
app.use((req, res, next) => {
  const p = req.path || '';
  if (p === '/api/health') {
    res.setHeader('Connection', 'close');
  }
  next();
});

// Serve static frontend files
app.use(express.static(path.join(__dirname, 'public')));

// Paths to the media directories
// Root: ~/ClaudeDrive/simpleStem (browses the local filesystem, not the cloud).
// Derived from the home dir so it works on both Macs; override with
// SIMPLE_STEM_ROOT=/path if Drive is mounted somewhere non-default.
const SIMPLE_STEM_ROOT = process.env.SIMPLE_STEM_ROOT || path.join(os.homedir(), 'ClaudeDrive', 'simpleStem');
const STEMS_DIR = `${SIMPLE_STEM_ROOT}/STEMS`;
// M4A_DIR retired 2026-06-27 — six stems only, mixed client-side. The
// constant resolves to a path that is intentionally never created; every
// `fs.existsSync(M4A_DIR)` check downstream becomes false, every walk
// finds nothing, every cleanup loop is empty. Leaving the const defined
// (instead of deleting outright) keeps the remaining ten-or-so reference
// sites compiling without a sweeping refactor.
const M4A_DIR = `${SIMPLE_STEM_ROOT}/.M4A.retired-2026-06-27`;
// Flat per-instrument loop folder. Filenames follow
//   <inst>_<bpm-padded-3>_<song-slug>_<bars>bars.m4a
// e.g. drums_120_mary_janes_last_dance_18bars.m4a
// Sortable alphabetically = sortable by (inst, BPM, song). Migrated from
// the older per-song STEMS/<song>/*_loop*.wav layout by migrate_loops.sh
// and produced directly by stem.sh going forward.
const LOOPS_DIR = `${SIMPLE_STEM_ROOT}/LOOPS`;
// Drum-machine library: BPM@PATTERN.m4a files used by the top-of-screen
// drum machine button. metronome patterns follow the 110@<bpm> convention
// (110-series drum-machine settings) so we can synthesize a fallback when
// a song has no explicit drum_pattern.
const DRUM_MACHINE_DIR = `${SIMPLE_STEM_ROOT}/DRUM_MACHINE`;
// Backing-track alternative to the six-stem mix — a curator's folder of
// hand-picked stereo m4a files. Naming is unconstrained (Bill's history:
// "Wicked Game-Chris Isaak.m4a", "100@135 Flagpole Sitta.m4a",
// "BillWithers-AintNoSunshine-2ch.m4a", "Already Gone-Eagles-Project.m4a").
// The server fuzzy-matches each file to a STEMS folder by normalized
// title+artist and exposes the pairing via /api/backing-tracks/pick/:base.
const BACKING_TRACKS_DIR = `${SIMPLE_STEM_ROOT}/BACKING_TRACKS`;
const INCOMING_DIR = `${SIMPLE_STEM_ROOT}/INCOMING_WEBLOC`;
const QUEUE_DIR = `${SIMPLE_STEM_ROOT}/STEM_QUEUE`;
const SETLISTS_DIR = `${SIMPLE_STEM_ROOT}/SETLISTS`;
const GIGS_DIR     = `${SIMPLE_STEM_ROOT}/GIGS`;
// Local mirrors so reads work without Drive being reachable. The hot
// path (request handlers) reads from these; the Drive copies are the
// canonical store + cross-machine sync surface. Writes go to BOTH so
// either side stays current.
const SETLISTS_LOCAL_MIRROR = path.join(os.homedir(), '.simpleStem-catalog', 'SETLISTS');
const GIGS_LOCAL_MIRROR     = path.join(os.homedir(), '.simpleStem-catalog', 'GIGS');
try { fs.mkdirSync(SETLISTS_LOCAL_MIRROR, { recursive: true }); } catch (e) {}
try { fs.mkdirSync(GIGS_LOCAL_MIRROR,     { recursive: true }); } catch (e) {}

// ── Local-first files (Bill 2026-12-28) ─────────────────────────────────────
// Setlists, gigs, grades, tags and drum votes are saved on this computer only, and the file is queued
// here for Google Drive. The "Sync to GDrive" button (POST /api/config-sync) writes each queued file
// whole, or removes it, on Drive. Never automatic, refused while a song is playing. The queue is kept in
// ~/.simpleStem-catalog/config/files-queue.json so it survives a restart.
const FQ_FILE = path.join(os.homedir(), '.simpleStem-catalog', 'config', 'files-queue.json');
let _fq = {};   // Drive path -> { op: 'write' | 'delete', local: local copy, rev, at }
try { _fq = JSON.parse(fs.readFileSync(FQ_FILE, 'utf8')) || {}; } catch (e) { _fq = {}; }
function _fqSave() {
  try { fs.mkdirSync(path.dirname(FQ_FILE), { recursive: true }); fs.writeFileSync(FQ_FILE + '.tmp', JSON.stringify(_fq, null, 1)); fs.renameSync(FQ_FILE + '.tmp', FQ_FILE); }
  catch (e) { console.warn('[config-sync] queue not saved:', e.message); }
}
function fqMark(drivePath, localPath, op) { _fq[drivePath] = { op, local: localPath, rev: ((_fq[drivePath] || {}).rev | 0) + 1, at: Date.now() }; _fqSave(); }
function fqHas(drivePath) { return Object.prototype.hasOwnProperty.call(_fq, drivePath); }
function fqWriteLocal(p, txt) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p + '.tmp', txt); fs.renameSync(p + '.tmp', p); }
// Put one queued file on Drive (or remove it there). Drive being slow leaves it queued.
async function syncQueuedFile(drivePath) {
  const it = _fq[drivePath], label = path.basename(drivePath);
  if (!it) return { ok: true, file: label };
  const P = fs.promises;
  try {
    if (it.op === 'delete') {
      try { await driveRace(P.unlink(drivePath), 8000); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    } else {
      let txt;
      try { txt = await P.readFile(it.local, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') { delete _fq[drivePath]; _fqSave(); return { ok: true, file: label }; } throw e; }
      await driveRace(P.mkdir(path.dirname(drivePath), { recursive: true }), 8000);
      await driveRace(P.writeFile(drivePath + '.tmp', txt), 8000);
      await driveRace(P.rename(drivePath + '.tmp', drivePath), 8000);
    }
  } catch (e) { return { ok: false, file: label, error: (e && e.message === 'drive-timeout') ? 'Drive did not answer' : (e && e.message) || 'failed' }; }
  if (_fq[drivePath] && _fq[drivePath].rev === it.rev) { delete _fq[drivePath]; _fqSave(); }   // not re-saved meanwhile
  return { ok: true, file: label };
}
bootTrace('config', 'EXIT', `root=${SIMPLE_STEM_ROOT} version=${BOOT_VERSION}`);

// ── Activity log (Bill 2026-07-09) ──────────────────────────────────────
// In-memory ring buffer of "things happening" — surfaced in the portal's
// new Activity pane so the operator can see live signal (ingest, renders,
// precache passes, gig prune, boot, MPB sync) without tailing the log.
// Wired into a handful of existing emit sites via logActivity() — new
// features that want to appear here just call the helper.
const ACTIVITY_LOG = [];
// The same entries are also appended to a local file, so a reboot no longer erases them. The
// previous run's file is kept beside it as .prev. Local disk only, never Drive.
const ACTIVITY_FILE = path.join(os.homedir(), '.simpleStem-catalog', 'activity.jsonl');
try {
  fs.mkdirSync(path.dirname(ACTIVITY_FILE), { recursive: true });
  if (fs.existsSync(ACTIVITY_FILE)) fs.renameSync(ACTIVITY_FILE, ACTIVITY_FILE + '.prev');
} catch (e) { /* the record is best effort */ }
const ACTIVITY_LOG_MAX = 400;
let _activitySeq = 0;
function logActivity(level, category, message, meta) {
  const entry = {
    seq: ++_activitySeq,
    ts: new Date().toISOString(),
    level: level || 'info',       // 'info' | 'ok' | 'warn' | 'error'
    category: category || 'sys',  // 'boot' | 'ingest' | 'render' | 'cache' | 'gig' | 'catalog' | 'mpb' | 'sys'
    message: String(message || ''),
    meta: meta || null,
  };
  ACTIVITY_LOG.push(entry);
  fs.appendFile(ACTIVITY_FILE, JSON.stringify(entry) + '\n', () => {});
  if (ACTIVITY_LOG.length > ACTIVITY_LOG_MAX) ACTIVITY_LOG.splice(0, ACTIVITY_LOG.length - ACTIVITY_LOG_MAX);
  // Also emit to console at the matching level so the perf-server.log
  // stays the primary source of truth.
  const line = `[activity:${entry.category}] ${entry.message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  return entry;
}
logActivity('info', 'boot', `server booted version=${BOOT_VERSION}`, { version: BOOT_VERSION });
// Drive-side authoritative catalog (Librarian writes; Performer reads).
// When present + fresh, the portal uses this as the library source instead
// of walking STEMS/ and M4A/ directories, which avoids Drive stalls.
const CATALOG_DRIVE_PATH = `${SIMPLE_STEM_ROOT}/CATALOG.json`;
// Local-disk mirror — copied from CATALOG_DRIVE_PATH whenever it changes
// (fs.watch). Library serving reads ONLY this path so Drive never sits in
// the request hot path.
const CATALOG_LOCAL_MIRROR = path.join(os.homedir(), '.simpleStem-catalog', 'CATALOG.json');

// ── NO-INTERNET MANDATE ENFORCEMENT (Bill 2026-08-16) ────────────────────
// "Make sure that No Internet WILL NOT IMPACT THE APP." The precondition
// for every offline gig wedge has been the same: a synchronous fs call on
// a Drive/CloudStorage path while a request is in flight. Offline, each
// such call blocks the event loop 30+ seconds and every request (page,
// stems, health, even the reset button) hangs behind it. Code review
// keeps missing these, so the runtime now CATCHES them: the sync fs
// functions are wrapped; any call whose path resolves under the Drive
// root while requests are in flight increments driveSyncViolations and
// logs a stack trace (throttled). Behavior is unchanged (the call still
// runs), but the counter rides /api/health and the gig test FAILS when
// it is nonzero: a violation cannot reach a gig unseen.
let driveSyncViolations = 0;
const driveSyncViolationLast = [];   // the last few offenders, so /api/health says which call it was
let _inflightRequests = 0;
let _lastViolationLog = 0;
const _violationSeen = new Set();
(function armDriveSyncGuard() {
  const DRIVE_MARKERS = [SIMPLE_STEM_ROOT, 'CloudStorage', 'ClaudeDrive'];
  const GUARD_ARMED_AT = Date.now();
  const BOOT_GRACE_MS = 60 * 1000;   // boot-phase mirror code overlapping
                                     // early requests is startup noise,
                                     // not a request-path violation
  const isDrivePath = (p) => {
    if (typeof p !== 'string') return false;
    return DRIVE_MARKERS.some(m => m && p.includes(m));
  };
  const wrap = (name) => {
    const orig = fs[name];
    if (typeof orig !== 'function') return;
    fs[name] = function (...args) {
      if (Date.now() - GUARD_ARMED_AT > BOOT_GRACE_MS && _inflightRequests > 0 && isDrivePath(args[0])) {
        driveSyncViolations++;
        const stack = (new Error().stack || '').split('\n').slice(2, 5).join(' | ');
        const key = name + '@' + stack.slice(0, 120);
        const now = Date.now();
        if (!_violationSeen.has(key) || now - _lastViolationLog > 60000) {
          _violationSeen.add(key);
          _lastViolationLog = now;
          driveSyncViolationLast.push({ at: new Date().toISOString(), fn: name, path: String(args[0]).slice(0, 120), stack: stack.slice(0, 240) });
          if (driveSyncViolationLast.length > 5) driveSyncViolationLast.shift();
          console.warn(`[DRIVE-SYNC-VIOLATION] fs.${name}(${String(args[0]).slice(0, 90)}) during a request — offline this wedges the event loop. ${stack}`);
        }
      }
      return orig.apply(fs, args);
    };
  };
  for (const n of ['existsSync', 'statSync', 'readFileSync', 'writeFileSync', 'readdirSync', 'openSync', 'rmSync', 'mkdirSync', 'copyFileSync', 'unlinkSync']) wrap(n);
})();

// Comprehensive list of known artists in this library for intelligent parsing
const KNOWN_ARTISTS = [
  'Beatles', 'The Beatles', 'Grateful Dead', 'Tom Petty', 'Tom and Stevie', 'Joe Jackson', 
  'Neil Young', 'Cat Stevens', 'Aerosmith', 'Lynyrd Skynyrd', 'Lynryd Skynryd', 'Eagles', 
  'The Eagles', 'Don Henley', 'Led Zeppelin', 'Eddie Money', 'Cake', 'Black Crowes', 
  'Black Crows', 'ACDC', 'AC_DC', 'AC/DC', 'Jackson Browne', 'Steely Dan', 'David Bowie', 
  'Green Day', 'The Faces', 'Faces', 'Violent Femmes', 'Jimi Hendrix', 'Bill Withers', 
  'Bob Dylan', 'Grand Funk Railroad', 'Bad Company', 'Paul McCartney and Wings', 'Paul McCartney',
  'Rolling Stones', 'The Rolling Stones', 'Tears for Fears', 'Pink Floyd', 'Boz Scaggs', 
  'Journey', 'Zombies', 'The Zombies', 'Santana', 'Allman Brothers', 'Allman Bros', 
  'Alman Brothers', 'Chris Isaak', 'Chis Issak', 'Johnny Nash', 'Gil Scott-Heron', 
  'Talking Heads', 'The Beat', 'Pretenders', 'The Pretenders', 'Gary Numan', 'Chicago', 
  'Amy Winehouse', 'Modern English', 'Commodores', 'Simple Minds', 'Burt Bacharach', 
  'Cheap Trick', 'The Who', 'Van Morrison', 'Cream', 'Soft Cell', 'Pat Benatar', 
  'Pete Seeger', 'Johnny Cash', 'Blind Melon', 'Elvis', 'Til Tuesday', 'George Harrison', 
  'Harvey Danger', 'NEEDTOBREATHE', 'Alannah Myles', 'Dolly Parton', 'CCR', 'Jimmy Eat World', 
  'Bob seager', 'Billie Joe Armstrong', 'Bob Marley', 'The Band', 'Matt'
];

/**
 * Intelligent parser to extract song metadata (Title, Artist, BPM, Key)
 * from a filename or folder name.
 */
function parseSongMetadata(rawName, isFolder = false) {
  // Clean up extensions and leading/trailing spaces
  let name = rawName.replace(/\.(m4a|wav|mp3)$/i, '').trim();

  let practiceBpm = null;
  let originalBpm = null;
  let key = null;

  // 0. Strip iTunes / Logic-export track-number prefixes BEFORE BPM extraction
  //    so the digits don't get caught as BPM. Patterns seen:
  //      "1 01 Whole Lotta Love..."        → "Whole Lotta Love..." (disc 1, track 01)
  //      "1_01_Whole_Lotta_Love..."        → same, underscore form
  //      "01 Whole Lotta Love..."          → "Whole Lotta Love..."
  //      "01_Whole_Lotta_Love..."          → same
  //    Conservative — only strips digit-only leading tokens, not anything else.
  name = name.replace(/^\d{1,2}[_\s]+\d{1,2}[_\s]+/, '')   // disc + track
             .replace(/^\d{1,2}[_\s]+/, '')                  // track only
             .trim();

  // 1. Extract Key if specified (e.g. "Doctor My Eyes in D" or "Easy in G")
  const keyMatch = name.match(/\bin\s+([A-G][b#]?m?)\b/i);
  if (keyMatch) {
    key = keyMatch[1];
    name = name.replace(/\bin\s+[A-G][b#]?m?\b/i, '').trim();
  }

  // 2. Extract BPMs of format "120@88" or similar
  const bpmAtMatch = name.match(/(\d+)\s*@\s*(\d+)/);
  if (bpmAtMatch) {
    practiceBpm = parseInt(bpmAtMatch[1]);
    originalBpm = parseInt(bpmAtMatch[2]);
    name = name.replace(/\d+\s*@\s*\d+/, '').trim();
  } else {
    // Check for single BPM at the end of the filename
    const singleBpmMatch = name.match(/\b(\d{2,3})\b(?!.*\b\d{2,3}\b)/);
    if (singleBpmMatch) {
      practiceBpm = parseInt(singleBpmMatch[1]);
      name = name.replace(/\b\d{2,3}\b/, '').trim();
    }
  }

  // Clean double spaces and lingering characters
  name = name.replace(/\s+/g, ' ').trim();

  // 3. Separate Title and Artist
  let title = name;
  let artist = 'Unknown Artist';

  // Check for explicit hyphen separator (common in M4A files: "Title-Artist")
  if (name.includes('-')) {
    const parts = name.split('-');
    title = parts[0].trim();
    artist = parts[1].trim();
  } else if (name.includes('_')) {
    // For folders, try to match known artists first, otherwise split by last underscore
    const nameWithSpaces = name.replace(/_/g, ' ');
    let matchedArtist = null;

    for (const art of KNOWN_ARTISTS) {
      const regex = new RegExp(`\\b${art}\\b`, 'i');
      if (regex.test(nameWithSpaces)) {
        matchedArtist = art;
        break;
      }
    }

    if (matchedArtist) {
      artist = matchedArtist;
      // Extract title by removing the artist from the name
      const regex = new RegExp(`_?${artist.replace(/\s+/g, '_')}_?`, 'i');
      title = name.replace(regex, '').replace(/_/g, ' ').trim();
    } else {
      // Fallback: split by the last underscore segment
      const parts = name.split('_');
      if (parts.length > 1) {
        artist = parts[parts.length - 1];
        title = parts.slice(0, -1).join(' ');
      }
      title = title.replace(/_/g, ' ').trim();
    }
  } else {
    // If no separator, scan against known artists list
    for (const art of KNOWN_ARTISTS) {
      const regex = new RegExp(`\\b${art}\\b`, 'i');
      if (regex.test(name)) {
        artist = art;
        title = name.replace(regex, '').trim();
        break;
      }
    }
  }

  // Final polishing
  title = title.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  artist = artist.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

  // Clean trailing hyphens or commas from Title
  title = title.replace(/^[,\-\s]+|[,\-\s]+$/g, '');

  return {
    title: title || rawName,
    artist: artist,
    practiceBpm,
    originalBpm,
    key
  };
}

/**
 * Scan the STEMS directory and return metadata of available stems and loops.
 */
// Slug used to match a song to its loops in LOOPS/. The migrate_loops.sh
// script applies the same transform when naming files, so server-side
// matching is by-equality on this slug.
function songSlugForLoops(text) {
  if (!text) return '';
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// Scan the flat LOOPS/ folder. Returns Map<songSlug, Array<loopRecord>>.
// loopRecord:
//   { fileName, inst, bpm, songSlug, bars }
// inst ∈ {drums, bass, drumsbass, guitar, piano}
// Filenames not matching the convention are ignored (harmless).
async function scanLoops() {
  const bySlug = new Map();
  if (!fs.existsSync(LOOPS_DIR)) return bySlug;
  let dirents;
  try {
    dirents = await fsp.readdir(LOOPS_DIR);
  } catch (e) {
    console.warn(`[scan-loops] could not read ${LOOPS_DIR}:`, e.message);
    return bySlug;
  }
  const re = /^([a-z]+)_(\d{1,4})_(.+)_(\d+)bars\.m4a$/;
  for (const f of dirents) {
    if (/ \(\d+\)\.m4a$/i.test(f)) continue;
    const m = f.match(re);
    if (!m) continue;
    const rec = {
      fileName: f,
      inst: m[1],
      bpm: parseInt(m[2], 10),
      songSlug: m[3],
      bars: parseInt(m[4], 10),
    };
    if (!bySlug.has(rec.songSlug)) bySlug.set(rec.songSlug, []);
    bySlug.get(rec.songSlug).push(rec);
  }
  return bySlug;
}

// Logic Pro 13 songs (Bill 2026-11-23, flat layout): the six stems AND the six kit
// pieces (kick, snare, hihat, toms, cymbals, percussion) for the Performer's DRUM
// KIT faders all sit in the song folder itself, beside <folder>_SOURCE.m4a and the
// MPL/JSON files. They are served by /api/audio/stems/:song/:file and cached by
// songStemM4as like any other m4a there. There is no logic13/ subfolder any more.
const SIX_STEM_NAMES = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
// Every cacheable m4a in a song folder, relative to it (stems and kit
// pieces). `names` is the folder's readdir() the caller already has.
async function songStemM4as(folder, names) {
  // <folder>_SOURCE.m4a (the stereo original, CONTRACTS F-9) is not a stem:
  // the precache pass copies it separately into SONG_SOURCES/.
  return names.filter(f => /\.m4a$/i.test(f) && !/_SOURCE\.m4a$/i.test(f));
}
// Changes made on the Performer that the Librarian's CATALOG.json can lag
// by up to an hour; overlayCachedState re-applies them so a catalog reload
// never flips a song back.
// "Skip for all" in the fill-missing-lyrics workflow.
const recentLyricsSkips = new Map();    // folderName → true | false
const recentLibraryMoves = new Map();   // folderName → 'jam' | 'song' (PUT /api/song/:base/library)
const recentFavorites = new Map();      // folderName → { favorite, favorited_at } (PUT /api/song/:base/favorite)

async function scanStems() {
  if (!fs.existsSync(STEMS_DIR)) {
    console.warn(`Stems directory not found: ${STEMS_DIR}`);
    return [];
  }

  const results = [];
  // Async readdir + per-entry stat so Drive stalls don't lock up the
  // event loop. Each await yields, letting audio-stream requests and
  // other handlers interleave between filesystem calls.
  const dirents = await fsp.readdir(STEMS_DIR, { withFileTypes: true });
  const folders = dirents
    .filter(d => d.isDirectory() && !d.name.startsWith('.') && !/ \(\d+\)$/.test(d.name))   // '.aifolder' is the Stemmer's machinery, not a song
    .map(d => d.name);

  for (const folder of folders) {
    const folderPath = path.join(STEMS_DIR, folder);
    let filesInFolder;
    try {
      filesInFolder = await fsp.readdir(folderPath);
    } catch (e) {
      console.warn(`[scan] could not read ${folderPath}:`, e.message);
      continue;
    }

    // Identify standard stems. Prefer m4a over wav so the cache + Drive sync
    // burden stays small (m4a is ~1/6 the size and the browser plays it
    // natively). Falls back to wav for songs ingested before the m4a stem
    // step landed in stem.sh.
    const pickStem = (name) => {
      if (filesInFolder.includes(`${name}.m4a`)) return `${name}.m4a`;
      if (filesInFolder.includes(`${name}.wav`)) return `${name}.wav`;
      return null;
    };
    // Task #150: the six canonical stems only. The legacy `rhythm`
    // (bass+drums combined) and `source` (raw 48kHz wav) leaked into the
    // client's `currentSong.stems` dict and drifted the shape away from
    // ARCHITECTURE.md's contract. `source.wav` is still used internally
    // (see `representativeFile` below) — that
    // path reads the file directly from disk, not from this dict.
    const stems = {
      vocals: pickStem('vocals'),
      drums:  pickStem('drums'),
      bass:   pickStem('bass'),
      guitar: pickStem('guitar'),
      piano:  pickStem('piano'),
      other:  pickStem('other'),
    };

    // Logic Pro project bundle (.logicx is a directory). When present, the
    // library row surfaces a yellow 'Logic' chip that opens it in a fresh
    // Logic instance so you can re-mix / re-route stems to different XR18
    // outputs without disturbing whatever Logic is already doing.
    const logicProjectName = filesInFolder.find(f => f.toLowerCase().endsWith('.logicx')) || null;

    // Find loop files (e.g. drums_loop1_83bars.m4a; legacy .wav also accepted)
    const loops = [];
    const loopFiles = filesInFolder.filter(f => f.toLowerCase().includes('loop') && /\.(m4a|wav)$/i.test(f));

    // Parse loop metadata
    for (const loopFile of loopFiles) {
      // Pattern: [stem]_loop[num]_[bars]bars.(m4a|wav)
      const match = loopFile.match(/^([a-z+]+)_loop(\d+)_(\d+)bars\.(m4a|wav)$/i);
      if (match) {
        loops.push({
          fileName: loopFile,
          type: match[1].toLowerCase(), // 'drums', 'bass', 'drumsbass', etc.
          loopNum: parseInt(match[2]),
          bars: parseInt(match[3])
        });
      }
    }

    // Group loops by number for easier UI representation
    const groupedLoops = {};
    for (const l of loops) {
      if (!groupedLoops[l.loopNum]) {
        groupedLoops[l.loopNum] = {
          loopNum: l.loopNum,
          bars: l.bars,
          files: {}
        };
      }
      groupedLoops[l.loopNum].files[l.type] = l.fileName;
    }

    // Prefer pre-computed metadata.json (title/artist/duration_sec/bpm/key).
    // Falls back to filename parsing + ffprobe only when the JSON is missing.
    let title, artist, duration, practiceBpm, originalBpm, key, keySignature;
    // MPB Songlist fields (populated by mpb_sync.py). Default null so the
    // shape stays stable whether or not the importer has run.
    let singerLead = null, singerBackup = null, singerGroupVocal = null;
    let bandRequired = null, drumPattern = null, readiness = null;
    // Source URL + extracted YouTube video ID. The ingest tracker uses
    // these to match a submitted URL against the library so the row can
    // transition from "submitted" → "in library" when stems land. Without
    // them the tracker has no way to recognize completion (folderName is
    // a title/artist slug, never the video id).
    let sourceUrl = null, videoId = null;
    // Lyrics — pasted by hand in the lyrics editor (lyrics.txt + metadata).
    let lyricsText = null, lyricsChunks = null;
    const metaJsonPath = path.join(folderPath, 'metadata.json');
    let usedMetaJson = false;
    if (fs.existsSync(metaJsonPath)) {
      try {
        const mj = JSON.parse(fs.readFileSync(metaJsonPath, 'utf8'));
        title = mj.title;
        artist = mj.artist;
        duration = typeof mj.duration_sec === 'number' ? mj.duration_sec : null;
        if (typeof mj.bpm === 'number') practiceBpm = Math.round(mj.bpm);
        key = mj.key || null;
        keySignature = mj.key_signature || null;
        singerLead = mj.singer_lead || null;
        singerBackup = mj.singer_backup || null;
        singerGroupVocal = typeof mj.singer_group_vocal === 'boolean' ? mj.singer_group_vocal : null;
        bandRequired = Array.isArray(mj.band_required) ? mj.band_required : null;
        drumPattern = mj.drum_pattern || null;
        readiness = mj.readiness || null;
        sourceUrl = mj.source_url || null;
        // Only operator-pasted lyrics count (lyrics_source === 'manual').
        // Legacy Genius-fetched text is ignored.
        if (mj.lyrics_source === 'manual') {
          lyricsText = mj.lyrics || null;
          lyricsChunks = Array.isArray(mj.lyrics_chunks) ? mj.lyrics_chunks : null;
        }
        if (sourceUrl) {
          // Extract the YouTube video ID — the substring that uniquely
          // identifies a video across watch?v=, youtu.be/, and /shorts/.
          let m;
          if      ((m = sourceUrl.match(/[?&]v=([\w-]{6,})/)))      videoId = m[1];
          else if ((m = sourceUrl.match(/youtu\.be\/([\w-]{6,})/))) videoId = m[1];
          else if ((m = sourceUrl.match(/\/shorts\/([\w-]{6,})/i))) videoId = m[1];
          else if ((m = sourceUrl.match(/status\/(\d{6,})/)))       videoId = 'tw' + m[1];
        }
        // Favorite flag + timestamp — surfaced so the client renders a
        // star next to the song name and the Favorites pseudo-gig can
        // aggregate them.
        var favorite_meta = !!mj.favorite;
        var favorited_at_meta = mj.favorited_at || null;
        var play_count_meta = mj.play_count | 0;
        var last_played_at_meta = mj.last_played_at || null;
        var drum_machine_default_meta = !!mj.drum_machine_default;
        var lyrics_skip_meta = !!mj.lyrics_skip;
        // Jam page "Import as: Jam track" (Bill 2026-11-08): webloc_watch.sh
        // writes library:"jam" + lyrics_skip:true; such rows live in the Jam
        // Tracks tab, not the Song Library.
        var library_meta = (mj.library === 'jam') ? 'jam' : 'song';
        // Task #129 — last playback mode used ('stems'|'drum'|'backing').
        // Falls back to 'drum' when the legacy flag is set (for songs
        // saved before this field existed).
        var playback_mode_meta =
          (mj.playback_mode && ['stems','drum','backing'].includes(mj.playback_mode))
            ? mj.playback_mode
            : (mj.drum_machine_default ? 'drum' : null);
        var tags_meta = Array.isArray(mj.tags) ? mj.tags.map(t => String(t).trim().toLowerCase()).filter(Boolean) : [];
        // Task #132 — compact BMDJ# string encoding who's needed to play
        // the song. If not explicitly set, derive from the mpb_sync
        // band_required list so existing songs get sensible defaults.
        var band_required_compact_meta = String(mj.band_required_compact || '').toUpperCase();
        if (!band_required_compact_meta && Array.isArray(mj.band_required)) {
          const MAP = { Bill: 'B', Matt: 'M', Dan: 'D', JD: 'J', Mark: '#' };
          const chars = new Set();
          for (const name of mj.band_required) {
            const c = MAP[name];
            if (c) chars.add(c);
          }
          band_required_compact_meta = 'BMDJ#'.split('').filter(c => chars.has(c)).join('');
        }
        // Task #132 — short-form key ("F#m", "Eb", "C"). If not saved,
        // derive from the full "F# minor" / "Eb major" string.
        var key_short_meta = mj.key_short || null;
        if (!key_short_meta && typeof mj.key === 'string') {
          const m = /^([A-G](?:#|b)?)\s*(major|minor)?$/.exec(mj.key.trim());
          if (m) key_short_meta = (m[2] === 'minor') ? `${m[1]}m` : m[1];
        }
        // Fresh-stems fields (2026-07-24) — mirror catalog.py's
        // build_stems_row. stemmed_at from the vocals stem's mtime
        // (written once at render — metadata.json's own mtime moves on
        // every favorite/singer/automation save so it can't be trusted
        // as a birth date). has_init = levels have been saved.
        var has_init_meta = Array.isArray(mj.automation) && mj.automation.some(ev => ev && ev.type === 'init');
        var stemmed_at_meta = null;
        var lalal_meta = false;
        try {
          const vocalsFile = stems.vocals ? path.join(folderPath, stems.vocals) : metaJsonPath;
          stemmed_at_meta = new Date(fs.statSync(vocalsFile).mtimeMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
        } catch (e) {}
        // Premium LALAL.AI stems in use (Bill 2026-12-04): any stem of stems_from.json is LALAL's, or lalal_bank.json says so.
        try {
          const sf = JSON.parse(fs.readFileSync(path.join(folderPath, 'stems_from.json'), 'utf8'));
          lalal_meta = Object.values(sf.stems || sf).some(v => v === 'lalal');
        } catch (e) {}
        if (!lalal_meta) { try { lalal_meta = JSON.parse(fs.readFileSync(path.join(folderPath, 'lalal_bank.json'), 'utf8')).stemmer === 'lalal'; } catch (e) {} }
        usedMetaJson = true;
      } catch (e) {
        console.warn(`Bad metadata.json in ${folder}:`, e.message);
      }
    }
    if (!usedMetaJson) {
      const meta = parseSongMetadata(folder, true);
      title = meta.title;
      artist = meta.artist;
      practiceBpm = meta.practiceBpm;
      originalBpm = meta.originalBpm;
      key = meta.key;
      // Task #150: `stems` no longer carries source/rhythm — probe source.wav
      // by name here as the highest-fidelity fallback, then any actual stem.
      const filesLower = filesInFolder.map(f => f.toLowerCase());
      const sourceWav = filesInFolder[filesLower.indexOf('source.wav')] || null;
      const representativeFile = sourceWav || stems.drums || stems.bass || stems.vocals || stems.other;
      if (representativeFile) {
        duration = getAudioDuration(path.join(folderPath, representativeFile));
      }
    }

    results.push({
      id: `stem-${folder}`,
      type: 'stems',
      variantCode: 'STEMS',
      variantLabel: 'Multitrack Stems',
      folderName: folder,
      title: title,
      artist: artist,
      practiceBpm: practiceBpm || null,
      originalBpm: originalBpm || null,
      key: key,
      keySignature: keySignature || null,
      // MPB Songlist fields synced from the Google Sheet by mpb_sync.py.
      singer_lead: singerLead,
      singer_backup: singerBackup,
      singer_group_vocal: singerGroupVocal,
      band_required: bandRequired,
      drum_pattern: drumPattern,
      readiness: readiness,
      // Favorite — set via PUT /api/song/:base/favorite.
      favorite: (typeof favorite_meta !== 'undefined') ? favorite_meta : false,
      favorited_at: (typeof favorited_at_meta !== 'undefined') ? favorited_at_meta : null,
      // Fresh-stems fields — mirror catalog.py. Feed GET /api/fresh + the
      // 🆕 NEW pill; has_init flips true when SAVE writes an init event.
      has_init: (typeof has_init_meta !== 'undefined') ? has_init_meta : false,
      stemmed_at: (typeof stemmed_at_meta !== 'undefined') ? stemmed_at_meta : null,
      lalal: (typeof lalal_meta !== 'undefined') ? lalal_meta : false,   // Premium LALAL.AI stems in use
      // Play count — incremented via POST /api/song/:base/play.
      play_count: (typeof play_count_meta !== 'undefined') ? play_count_meta : 0,
      last_played_at: (typeof last_played_at_meta !== 'undefined') ? last_played_at_meta : null,
      // Drum machine as default playback mode — set via PUT
      // /api/song/:base/drum-default. Client auto-engages drum machine
      // on song-load when this is true. Kept in sync with playback_mode.
      drum_machine_default: (typeof drum_machine_default_meta !== 'undefined') ? drum_machine_default_meta : false,
      // Task #129 — last playback mode ('stems'|'drum'|'backing'). Null
      // means "no preference; use stems". Client honors this on song-load
      // to auto-engage whichever mode was last used.
      playback_mode: (typeof playback_mode_meta !== 'undefined') ? playback_mode_meta : null,
      // Task #132 — compact BMDJ# roster requirement (editable per song
      // in the Gig Builder library) + short-form key ("F#m").
      band_required_compact: (typeof band_required_compact_meta !== 'undefined') ? band_required_compact_meta : '',
      key_short: (typeof key_short_meta !== 'undefined') ? key_short_meta : null,
      // Free-form tags — set via PUT /api/song/:base/tags. Used by
      // dynamic-template pseudo-gigs (__protest_songs__, __sing_along__, …)
      // to derive their song lists at runtime.
      tags: (typeof tags_meta !== 'undefined') ? tags_meta : [],
      // Source URL + extracted videoId — used by the ingest tracker to
      // recognize when a submitted URL has finished rendering.
      source_url: sourceUrl,
      videoId: videoId,
      // Lyrics — pasted by hand in the lyrics editor.
      // Pass through for the show-lyrics action overlay; both fields
      // null when Genius had no match.
      lyrics: lyricsText,
      lyrics_chunks: lyricsChunks,
      // Fill-missing-lyrics workflow: true = "Skip for all" (instrumental
      // etc.), set via PUT /api/song/:base/lyrics-skip.
      lyrics_skip: (typeof lyrics_skip_meta !== 'undefined') ? lyrics_skip_meta : false,
      library: (typeof library_meta !== 'undefined') ? library_meta : 'song',
      stems: stems,
      cached: isStemsFolderCached(folder),
      logicProjectName: logicProjectName,
      loops: Object.values(groupedLoops).sort((a, b) => a.loopNum - b.loopNum),
      duration: duration,
      stats: {
        stemCount: Object.values(stems).filter(Boolean).length,
        loopCount: loops.length
      }
    });
  }

  return results;
}

/**
 * scanM4a / M4A_DIR / variant suffixes RETIRED 2026-06-27.
 * The portal now mixes the six stems client-side; pre-baked mixdowns and
 * `M4A/` are no longer produced or read. See stem.sh + diagram 1.
 */

// =====================================================================
// LIBRARY CACHE
// The library directory changes at most a few times per hour; scanning
// it (especially M4A on Google Drive) is slow. We cache the full scan
// result in memory and persist to library_cache.json so a server restart
// serves stale data immediately while a refresh runs in the background.
// Refresh cadence: every 60 minutes + explicit ?refresh=1 query param.
// =====================================================================
const LIBRARY_CACHE_FILE = path.join(__dirname, 'library_cache.json');
const LIBRARY_REFRESH_MS = 60 * 60 * 1000; // 1 hour
let libraryCache = null;       // { scannedAt: ISO string, data: { stats, songs } }
let _newSongPrecacheTimer = null, _lastNewSongKick = 0;
let libraryRefreshing = false; // re-entrancy guard
// Tombstones for deleted songs: base -> Date.now() at deletion. Filters
// stale CATALOG.json rows so a deleted song cannot resurrect in the
// library before the Librarian's next catalog pass. TTL comfortably
// exceeds the hourly catalog cadence.
const recentSongDeletes = new Map();
const SONG_DELETE_TOMBSTONE_MS = 2 * 60 * 60 * 1000;
// Fresh stems (2026-07-24, Bill: "fresh stemmed song is a to-do list for
// setting levels"): a song is "fresh" until its automation carries an
// 'init' event — i.e. until the operator sets levels and presses SAVE.
// Carried as `has_init` + `stemmed_at` ROW FIELDS, produced by BOTH row
// shapers (catalog.py build_stems_row on the Librarian — the production
// path — and scanStems below as the fallback), read by GET /api/fresh
// from libraryCache exactly like /api/favorites, and patched in place by
// PUT /api/song/:base/automation on save.

// Dedupe raw song entries (stems + m4a) by (title, artist) — one entry per
// unique song so stats don't double-count a song that exists in multiple
// formats / variants. Prefer the stems entry when available since its
// metadata is canonical.
function pickUniqueSongs(allSongs) {
  const norm = s => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const byKey = new Map();
  for (const s of allSongs) {
    const k = `${norm(s.title)}|${norm(s.artist)}`;
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, s);
    } else if (prev.type !== 'stems' && s.type === 'stems') {
      // Upgrade: stems entry is canonical
      byKey.set(k, s);
    }
  }
  return [...byKey.values()];
}

async function buildLibraryData() {
  const stems = await scanStems();
  // Merge in loops from the flat LOOPS/ folder. Match by songSlug computed
  // from the song's title (or the stems folder name as fallback). Loops
  // found here are grouped by loopNum and appended to / replace the per-song
  // loops[] array. This is the modern layout; the per-folder layout in
  // scanStems still works for backward compatibility (e.g. unmigrated
  // older folders).
  const loopsBySlug = await scanLoops();
  if (loopsBySlug.size > 0) {
    for (const s of stems) {
      const slug = songSlugForLoops(s.title || s.folderName);
      const flat = loopsBySlug.get(slug);
      if (!flat || !flat.length) continue;
      // Group by bars (which is the canonical loop identity in the flat
      // layout — no more numbered loopN). Within a group, each instrument
      // contributes one file.
      const byBars = new Map();
      for (const r of flat) {
        if (!byBars.has(r.bars)) byBars.set(r.bars, { loopNum: 0, bars: r.bars, files: {}, fromLoopsDir: true });
        byBars.get(r.bars).files[r.inst] = r.fileName;
      }
      const flatLoops = [...byBars.values()].sort((a, b) => a.bars - b.bars);
      flatLoops.forEach((l, i) => { l.loopNum = i + 1; });
      s.loops = flatLoops;
    }
  }
  // 2026-06-27: scanM4a + the m4a merge retired. allSongs is now stems only —
  // the variant deduplication in pickUniqueSongs is now a no-op, but we
  // leave it in place so future song-source kinds can plug in without a
  // refactor.
  const allSongs = stems;

  const uniqueSongs = pickUniqueSongs(allSongs);

  // Cache contract: count how many songs are fully cached + how many are
  // missing. The library banner surfaces uncached songs so the operator
  // can hit Flash Cache before a gig. Policy: every song in /api/library
  // MUST be cached — see CLAUDE.md "All songs' m4a stems must be in
  // ~/.bt-cache at all times".
  let cachedSongs = 0;
  for (const s of uniqueSongs) {
    if (s.cached) cachedSongs++;
  }
  const stats = {
    totalSongs:  uniqueSongs.length,
    totalFiles:  allSongs.length,
    totalStems:  stems.length,
    totalM4as:   0,                                    // kept in payload for client back-compat
    cachedSongs,
    uncachedSongs: uniqueSongs.length - cachedSongs,
    artistCount: new Set(uniqueSongs.map(s => s.artist).filter(a => a && a !== 'Unknown Artist')).size,
    bpmDistribution: {
      slow:    uniqueSongs.filter(s => s.practiceBpm && s.practiceBpm < 90).length,
      medium:  uniqueSongs.filter(s => s.practiceBpm && s.practiceBpm >= 90 && s.practiceBpm <= 125).length,
      fast:    uniqueSongs.filter(s => s.practiceBpm && s.practiceBpm > 125).length,
      unknown: uniqueSongs.filter(s => !s.practiceBpm).length
    },
    keyDistribution: uniqueSongs.reduce((acc, s) => {
      if (s.key) acc[s.key] = (acc[s.key] || 0) + 1;
      return acc;
    }, {}),
    singerDistribution: uniqueSongs.reduce((acc, s) => {
      const who = (s.singer_lead || '').trim();
      const k = who || '(unassigned)';
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {}),
  };

  return { stats, songs: allSongs };
}

// Returns mtimes (as ISO strings) of the source directories — used to detect
// whether anything was added/removed since the last scan so we can short-circuit.
function getSourceMtimes() {
  const out = { stems: null };
  try { out.stems = fs.statSync(STEMS_DIR).mtime.toISOString(); } catch (e) {}
  return out;
}

// Activity lines for a song arriving in the library and for its stems arriving
// (Bill 2026-11-29): the ingest tracker drops a row once its song is listed, and the
// Logic queue panel is gone, so the Activity report is where these are said.
function logLibraryArrivals(prevSongs, nextSongs) {
  if (!Array.isArray(prevSongs) || !prevSongs.length || !Array.isArray(nextSongs)) return;   // nothing to compare with
  const stemmed = s => !!(s.stems && Object.values(s.stems).some(Boolean));
  const prev = new Map(prevSongs.filter(s => s.type === 'stems').map(s => [s.folderName, s]));
  const lines = [];
  for (const s of nextSongs) {
    if (s.type !== 'stems') continue;
    const p = prev.get(s.folderName), name = (s.title || s.folderName) + (s.artist ? ' — ' + s.artist : '');
    if (!p) lines.push(stemmed(s) ? `new song in the library: ${name}` : `new song in the library, waiting for Logic Pro stemming: ${name}`);
    else if (!stemmed(p) && stemmed(s)) lines.push(`stems in place: ${name}`);
  }
  if (lines.length > 8) logActivity('ok', 'library', `${lines.length} songs new or newly stemmed in the library`);   // a catalog that came back after a gap
  else for (const l of lines) logActivity('ok', 'library', l);
}

function refreshLibraryCache(reason, force) {
  if (libraryRefreshing) return Promise.resolve();
  libraryRefreshing = true;
  const t0 = Date.now();
  return new Promise(resolve => {
    setImmediate(async () => {
      try {
        // Layer 2: if the Librarian's CATALOG.json is present and fresh,
        // use it as the library source instead of walking the directories.
        // Read from the LOCAL MIRROR (Layer 3) — never from Drive in the
        // request path. The mirror is kept in sync by watchCatalogMirror.
        try {
          const fromCatalog = await tryLoadFromCatalog();
          if (fromCatalog) {
            // Augment the catalog stats with singerDistribution. catalog.py
            // (Librarian) doesn't compute it yet — we derive it on the
            // Performer from the same songs[] payload so the analytics
            // sidebar shows Bill/Matt/Dan/JD counts without requiring a
            // Librarian-side change.
            try {
              if (fromCatalog.data && fromCatalog.data.songs && !fromCatalog.data.stats?.singerDistribution) {
                const dist = {};
                for (const s of fromCatalog.data.songs) {
                  if (s.type !== 'stems') continue;
                  const who = (s.singer_lead || '').trim() || '(unassigned)';
                  dist[who] = (dist[who] || 0) + 1;
                }
                fromCatalog.data.stats = fromCatalog.data.stats || {};
                fromCatalog.data.stats.singerDistribution = dist;
              }
            } catch (e) { console.warn('[lib] singerDistribution augment failed:', e.message); }
            // Augment the catalog stats with the cache contract count
            // (catalog.py doesn't know what's in ~/.bt-cache; only the
            // Performer can answer that). Recomputes the per-row `cached`
            // flag on the catalog rows so the banner reflects the actual
            // local cache state.
            try {
              if (fromCatalog.data && fromCatalog.data.songs) {
                let cachedN = 0, total = 0;
                for (const s of fromCatalog.data.songs) {
                  if (s.type !== 'stems') continue;
                  total++;
                  if (s.folderName) {
                    s.cached = isStemsFolderCached(s.folderName);
                    if (s.cached) cachedN++;
                  }
                }
                fromCatalog.data.stats = fromCatalog.data.stats || {};
                fromCatalog.data.stats.cachedSongs = cachedN;
                fromCatalog.data.stats.uncachedSongs = total - cachedN;
              }
            } catch (e) { console.warn('[lib] cachedSongs augment failed:', e.message); }
            // Keep-what-we-had guard (2026-11-24). The Librarian's catalog
            // leaves a song out when it cannot read the folder on its own
            // machine, and writes "Unknown Artist" when it cannot read the
            // metadata. If the gig cache still holds the stems and the
            // folder is still on Drive, the song is real: keep the row we
            // had. (A song deleted on purpose is covered by the tombstones.)
            try {
              const prev = libraryCache && libraryCache.data && Array.isArray(libraryCache.data.songs) ? libraryCache.data.songs : [];
              if (prev.length && fromCatalog.data && Array.isArray(fromCatalog.data.songs)) {
                const nowRows = new Map(fromCatalog.data.songs.map(x => [x.folderName, x]));
                const kept = [], healed = [];
                for (const old of prev) {
                  if (old.type !== 'stems' || !old.folderName || recentSongDeletes.has(old.folderName)) continue;
                  const cur = nowRows.get(old.folderName);
                  if (!cur) {
                    if (!isStemsFolderCached(old.folderName)) continue;
                    // Gone from Drive as well (ENOENT) means really deleted; no answer (offline) keeps it.
                    const gone = await withDriveBudget(fsp.access(path.join(STEMS_DIR, old.folderName)), 2000, 'catalog-guard')
                      .then(() => false, e => !!(e && e.code === 'ENOENT'));
                    if (gone) continue;
                    fromCatalog.data.songs.push(old);
                    kept.push(old.folderName);
                  } else if ((!cur.artist || cur.artist === 'Unknown Artist') && old.artist && old.artist !== 'Unknown Artist') {
                    const cachedNow = cur.cached;
                    Object.assign(cur, old, { cached: cachedNow });
                    healed.push(old.folderName);
                  }
                }
                if (kept.length || healed.length) {
                  const st = fromCatalog.data.stats || {};
                  if (typeof st.totalSongs === 'number') st.totalSongs += kept.length;
                  if (typeof st.totalStems === 'number') st.totalStems += kept.length;
                  console.warn(`[lib] catalog guard: kept ${kept.length} song(s) the catalog left out [${kept.join(', ')}]; kept the metadata of ${healed.length} it blanked [${healed.join(', ')}]`);
                  try { logActivity('warn', 'library', `the catalog left out ${kept.length} song(s) and blanked ${healed.length}; the earlier rows were kept`, { kept, healed }); } catch (e) {}
                }
              }
            } catch (e) { console.warn('[lib] catalog guard failed:', e.message); }
            // A song new to the library goes into the gig cache now, not at
            // the next hourly pass (at most one extra pass every 10 minutes).
            try {
              const fresh = (fromCatalog.data.songs || []).filter(x => x.type === 'stems' && x.cached === false && x.stats && x.stats.stemCount > 0);
              if (fresh.length && !_newSongPrecacheTimer && Date.now() - _lastNewSongKick > 10 * 60 * 1000) {
                _lastNewSongKick = Date.now();
                console.log(`[lib] ${fresh.length} song(s) not in the gig cache yet — stem precache in 5 s`);
                _newSongPrecacheTimer = setTimeout(() => {
                  _newSongPrecacheTimer = null;
                  precacheAllStemsM4a({ trigger: 'new-song' }).catch(e => console.warn('[stem precache] new-song pass failed:', e.message));
                }, 5000);
              }
            } catch (e) {}
            // Tombstone filter (2026-08-14): a song deleted via
            // DELETE /api/song/:base vanishes from disk instantly, but the
            // Librarian's CATALOG.json can list it for up to an hour until
            // the next catalog pass. Reloading that stale catalog here
            // resurrected the deleted row as an unplayable ghost in the
            // library (proven live with a test folder). Filter any base in
            // recentSongDeletes out of every catalog load until the TTL
            // passes, by which time the catalog itself has caught up.
            try {
              if (recentSongDeletes.size && fromCatalog.data && Array.isArray(fromCatalog.data.songs)) {
                const now = Date.now();
                for (const [b, t] of recentSongDeletes) {
                  if (now - t > SONG_DELETE_TOMBSTONE_MS) recentSongDeletes.delete(b);
                }
                if (recentSongDeletes.size) {
                  const before = fromCatalog.data.songs.length;
                  fromCatalog.data.songs = fromCatalog.data.songs.filter(
                    x => !(x.folderName && recentSongDeletes.has(x.folderName)));
                  const dropped = before - fromCatalog.data.songs.length;
                  if (dropped) console.log(`[lib] tombstone filter dropped ${dropped} recently deleted song(s) from the stale catalog`);
                }
              }
            } catch (e) { console.warn('[lib] tombstone filter failed:', e.message); }
            // Hidden folders (2026-11-06): '.aifolder' inside STEMS/ is the
            // Stemmer's machinery, not a song. A Librarian running an older
            // catalog.py still lists it, so drop dot-folder rows here too.
            try {
              if (fromCatalog.data && Array.isArray(fromCatalog.data.songs)) {
                const before = fromCatalog.data.songs.length;
                fromCatalog.data.songs = fromCatalog.data.songs.filter(
                  x => !String(x.folderName || x.base || '').startsWith('.'));
                const dropped = before - fromCatalog.data.songs.length;
                if (dropped) console.log(`[lib] hid ${dropped} dot-folder row(s) from the catalog`);
              }
            } catch (e) { console.warn('[lib] dot-folder filter failed:', e.message); }
            try { logLibraryArrivals(libraryCache && libraryCache.data && libraryCache.data.songs, fromCatalog.data.songs); } catch (e) {}
            libraryCache = {
              scannedAt: fromCatalog.scannedAt || new Date().toISOString(),
              checkedAt: new Date().toISOString(),
              sourceMtimes: fromCatalog.sourceMtimes || {},
              codeVersion: BOOT_VERSION,
              source: 'catalog',
              data: fromCatalog.data,
            };
            try { fs.writeFileSync(LIBRARY_CACHE_FILE, JSON.stringify(libraryCache)); } catch (e) {}
            console.log(`[lib] loaded from CATALOG.json (${reason}) — ${fromCatalog.data.songs.length} songs`);
            return;
          }
        } catch (e) {
          console.warn('[lib] catalog read failed, falling back to scan:', e.message);
        }

        // Catalog read failed and no catalog present. The fallback below
        // would walk STEMS/ + M4A/ directly on Drive, which is exactly what
        // we want to AVOID — every Drive readdir pulls files into Drive
        // Stream's own local cache (~/Library/Application Support/Google/
        // DriveFS/) without our control, eating disk. So unless a human has
        // explicitly opted in with SIMPLE_STEM_ALLOW_SCAN=1, keep whatever
        // libraryCache we have and return empty if nothing's hydrated.
        if (process.env.SIMPLE_STEM_ALLOW_SCAN !== '1') {
          if (libraryCache && libraryCache.data) {
            console.warn(`[lib] no CATALOG.json available (${reason}). Keeping previously-loaded cache. Set SIMPLE_STEM_ALLOW_SCAN=1 to re-enable Drive scan fallback.`);
            libraryCache.checkedAt = new Date().toISOString();
          } else {
            console.warn(`[lib] no CATALOG.json and no cache. Library is empty until the Librarian writes CATALOG.json. Set SIMPLE_STEM_ALLOW_SCAN=1 to fall back to a Drive scan.`);
            libraryCache = {
              scannedAt: new Date().toISOString(),
              checkedAt: new Date().toISOString(),
              sourceMtimes: {},
              codeVersion: BOOT_VERSION,
              source: 'empty-no-catalog',
              data: { stats: { totalSongs: 0, totalStems: 0, totalM4as: 0, artistCount: 0, bpmDistribution: { slow: 0, medium: 0, fast: 0, unknown: 0 } }, songs: [] },
            };
          }
          try { fs.writeFileSync(LIBRARY_CACHE_FILE, JSON.stringify(libraryCache)); } catch (e) {}
          return;
        }

        const currentMtimes = getSourceMtimes();
        const prevMtimes = (libraryCache && libraryCache.sourceMtimes) || {};
        const sameMtimes =
          prevMtimes.stems === currentMtimes.stems &&
          prevMtimes.m4a   === currentMtimes.m4a;
        const sameCode = libraryCache && libraryCache.codeVersion === BOOT_VERSION;
        const unchanged = libraryCache && libraryCache.data && sameMtimes && sameCode;

        if (unchanged && !force) {
          console.log(`[lib] skipped (${reason}) — source dirs unchanged since ${libraryCache.scannedAt}`);
          libraryCache.checkedAt = new Date().toISOString();
          try { fs.writeFileSync(LIBRARY_CACHE_FILE, JSON.stringify(libraryCache)); } catch (e) {}
          return;
        }

        console.warn(`[lib] SIMPLE_STEM_ALLOW_SCAN=1 — walking STEMS/ + M4A/ on Drive (${reason})`);
        const data = await buildLibraryData();
        libraryCache = {
          scannedAt: new Date().toISOString(),
          checkedAt: new Date().toISOString(),
          sourceMtimes: currentMtimes,
          codeVersion: BOOT_VERSION,
          data
        };
        try {
          fs.writeFileSync(LIBRARY_CACHE_FILE, JSON.stringify(libraryCache));
        } catch (e) { console.warn('[lib] persist failed:', e.message); }
        console.log(`[lib] rebuilt (${reason}) in ${Date.now() - t0}ms — ${data.songs.length} songs · stems mtime ${currentMtimes.stems}`);
      } catch (e) {
        console.warn('[lib] refresh failed:', e.message);
      } finally {
        libraryRefreshing = false;
        resolve();
      }
    });
  });
}

// Hydrate from persisted cache on startup so the first request is instant
try {
  if (fs.existsSync(LIBRARY_CACHE_FILE)) {
    libraryCache = JSON.parse(fs.readFileSync(LIBRARY_CACHE_FILE, 'utf8'));
    console.log(`[lib] hydrated cache from disk — ${libraryCache.data.songs.length} songs (scanned ${libraryCache.scannedAt})`);
  }
} catch (e) { console.warn('[lib] failed to hydrate cache:', e.message); }

// ── Layer 2 + 3: CATALOG.json read path + local mirror ──────────────────
// Library serving prefers a Librarian-built CATALOG.json over walking
// STEMS/ + M4A/. To keep Drive out of the request hot path entirely, we
// maintain a local mirror at CATALOG_LOCAL_MIRROR copied from
// CATALOG_DRIVE_PATH whenever it changes. The portal reads ONLY the
// local mirror.
//
// CATALOG.json shape (what the Librarian writes):
//   { "scannedAt":"…ISO…", "sourceMtimes":{…}, "data":{stats, songs:[…]} }

async function tryLoadFromCatalog() {
  if (!fs.existsSync(CATALOG_LOCAL_MIRROR)) return null;
  const raw = await fsp.readFile(CATALOG_LOCAL_MIRROR, 'utf8');
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (e) {
    console.warn(`[catalog] ⚠️  CATALOG.json present but unparseable: ${e.message}`);
    return null;
  }
  if (!parsed || !parsed.data || !Array.isArray(parsed.data.songs)) {
    // Shape drift — the producer (catalog.py on the Librarian) wrote a file
    // that doesn't match the contract documented in
    // prompts/librarian_catalog_canonical_shape.md. Loudly surface this so
    // the next person who looks at the logs knows what to fix instead of
    // silently falling back to a Drive scan (or, worse, a stale cache).
    const topKeys = parsed && typeof parsed === 'object' ? Object.keys(parsed) : [];
    console.warn(
      `[catalog] ⚠️  DRIFT: CATALOG.json shape mismatch — ` +
      `expected {data:{songs:[...]}} but got top-level keys [${topKeys.join(', ')}]. ` +
      `Update catalog.py on the Librarian to emit the canonical shape ` +
      `(see prompts/librarian_catalog_canonical_shape.md).`
    );
    return null;
  }
  return parsed;
}

// Copy CATALOG.json from Drive → local mirror. Cheap: one ~200KB file.
// Skips when sizes match to avoid pointless copies during Drive sync churn.
// Sync every .json under `srcDir` into `mirrorDir` (skip unchanged by
// size+mtime). Used for GIGS/ and SETLISTS/ -- live performance files
// that the App must serve offline. Best-effort: any Drive hiccup is
// logged and swallowed so it never blocks the boot path.
// ASYNC (no-internet mandate, 2026-08-17): these mirrors ran sync on the
// 60 s poll and blocked the event loop for the duration of every Drive
// touch, freezing any concurrent request; offline, one hung poll could
// freeze the portal for the CloudStorage timeout. All I/O is now
// fs.promises raced against a 4 s per-op budget; the mirror is
// best-effort and a timed-out pass just retries on the next poll.
const MIRROR_BUDGET_MS = 4000;
const mirrorB = (p) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error('drive-timeout')), MIRROR_BUDGET_MS)),
]);
const mirrorSynced = {};          // label → true once a pass has compared the mirror with Drive
async function mirrorJsonDirOnce(srcDir, mirrorDir, label) {
  let copied = 0, skipped = 0, removed = 0;
  try {
    let driveList;
    try { driveList = await mirrorB(fsp.readdir(srcDir)); } catch (e) { return; }
    await fsp.mkdir(mirrorDir, { recursive: true }).catch(() => {});
    const driveFiles = new Set(driveList.filter(f => f.toLowerCase().endsWith('.json')));
    for (const f of driveFiles) {
      const src = path.join(srcDir, f);
      const dst = path.join(mirrorDir, f);
      if (fqHas(src)) continue;     // saved here, not on Drive yet: Drive's copy must not overwrite it
      try {
        const srcStat = await mirrorB(fsp.stat(src));
        const dstStat = await fsp.stat(dst).catch(() => null);
        if (dstStat && dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs) {
          skipped++; continue;
        }
        await mirrorB(fsp.copyFile(src, dst));
        copied++;
      } catch (e) { /* per-file, keep going */ }
    }
    for (const f of (await fsp.readdir(mirrorDir).catch(() => [])).filter(f => f.toLowerCase().endsWith('.json'))) {
      if (!driveFiles.has(f) && !fqHas(path.join(srcDir, f))) {
        try { await fsp.unlink(path.join(mirrorDir, f)); removed++; } catch (e) {}
      }
    }
    mirrorSynced[label] = true;
    if (copied || removed) {
      console.log(`[${label} mirror] copied ${copied} skipped ${skipped} removed ${removed}`);
    }
  } catch (e) {
    console.warn(`[${label} mirror] failed: ${e.message}`);
  }
}

async function mirrorCatalogOnce(reason) {
  try {
    let srcStat;
    try { srcStat = await mirrorB(fsp.stat(CATALOG_DRIVE_PATH)); } catch (e) { return; }
    await fsp.mkdir(path.dirname(CATALOG_LOCAL_MIRROR), { recursive: true }).catch(() => {});
    const dstStat = await fsp.stat(CATALOG_LOCAL_MIRROR).catch(() => null);
    const needsCopy = !(dstStat && dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs);
    if (needsCopy) {
      await mirrorB(fsp.copyFile(CATALOG_DRIVE_PATH, CATALOG_LOCAL_MIRROR));
      console.log(`[catalog] mirror updated (${reason}) — ${Math.round(srcStat.size / 1024)} KB`);
      // Trigger a library refresh so the in-memory cache catches up.
      refreshLibraryCache('catalog-mirror-updated', true);
    }
  } catch (e) {
    console.warn('[catalog] mirror failed:', e.message);
  }
}

// Conformance check: with catalog.py producing the canonical shape and the
// portal expecting the SAME shape, drift between the Python row builder and
// the JS row builder would silently break the library. On startup we take
// one catalog row, live-scan that same folder, and compare key fields. Any
// difference logs a [catalog-conformance] warning. Lightweight (one folder
// scan). The portal still works fine even when drift is detected — the
// catalog data is served; the warning is the early signal to update either
// side. Best run after a few seconds so initial decode finishes first.
async function runCatalogConformanceCheck() {
  // The conformance check live-scans STEMS/<one-folder>/ on Drive to compare
  // against the catalog row. That's a Drive readdir + stat, which is exactly
  // what we want to avoid. Gated behind SIMPLE_STEM_ALLOW_SCAN=1.
  if (process.env.SIMPLE_STEM_ALLOW_SCAN !== '1') {
    console.log('[catalog-conformance] skipped (SIMPLE_STEM_ALLOW_SCAN not set; no Drive walks)');
    return;
  }
  setTimeout(async () => {
    try {
      const parsed = await tryLoadFromCatalog();
      if (!parsed) {
        console.log('[catalog-conformance] no CATALOG.json present; skipping check');
        return;
      }
      const catalogStems = parsed.data.songs.find(s => s.type === 'stems');
      if (!catalogStems) return;
      const liveStems = await scanStems();
      const liveEntry = liveStems.find(s => s.folderName === catalogStems.folderName);
      if (!liveEntry) {
        console.warn(`[catalog-conformance] live scan can't find ${catalogStems.folderName}`);
        return;
      }
      const fields = ['title', 'artist', 'practiceBpm', 'key', 'keySignature', 'duration', 'logicProjectName'];
      const drift = [];
      for (const f of fields) {
        const a = catalogStems[f];
        const b = liveEntry[f];
        if (a !== b && !(a == null && b == null)) {
          drift.push(`${f}: catalog="${a}" vs live="${b}"`);
        }
      }
      if (drift.length) {
        console.warn(`[catalog-conformance] DRIFT detected on ${catalogStems.folderName}:\n  ${drift.join('\n  ')}\n  → either update catalog.py or scanStems to match`);
      } else {
        console.log(`[catalog-conformance] ${catalogStems.folderName} catalog row matches live scan ✓`);
      }
    } catch (e) {
      console.warn('[catalog-conformance] check failed:', e.message);
    }
  }, 5000);
}
runCatalogConformanceCheck();

// Initial mirror + watcher. fs.watch on Drive paths is sometimes flaky
// (the platform may not fire events from the Drive client), so we also
// poll every 60 seconds as a belt-and-suspenders backup. Both are cheap.
//
// IMPORTANT: every Drive-touching call here is deferred via setImmediate
// so the HTTP server comes up FIRST. With Drive Stream and no internet,
// fs.existsSync/fs.copyFileSync against Drive can block indefinitely
// (Drive tries to resolve the path). Previously that hang ate the whole
// boot and the portal never came up at the gig. The local mirror at
// ~/.simpleStem-catalog/CATALOG.json is what the request path actually
// reads from -- it persists across runs and is sufficient for offline
// performance. Drive-sync to it is best-effort.
setImmediate(() => {
  try { bootPhase('mirror.catalog.startup', () => mirrorCatalogOnce('startup')); } catch (e) {
    console.warn('[catalog] startup mirror skipped:', e.message);
  }
  try { bootPhase('mirror.gigs.startup',     () => mirrorJsonDirOnce(GIGS_DIR,     GIGS_LOCAL_MIRROR,     'gigs'));     } catch (e) {}
  try { bootPhase('mirror.setlists.startup', () => mirrorJsonDirOnce(SETLISTS_DIR, SETLISTS_LOCAL_MIRROR, 'setlists')); } catch (e) {}
  try {
    bootPhase('fs.watch.catalog', () => {
      if (fs.existsSync(path.dirname(CATALOG_DRIVE_PATH))) {
        fs.watch(path.dirname(CATALOG_DRIVE_PATH), (event, fname) => {
          if (fname === 'CATALOG.json') mirrorCatalogOnce('fs.watch');
        });
      }
    });
  } catch (e) {
    console.warn('[catalog] fs.watch setup failed:', e.message);
  }
});
setInterval(() => mirrorCatalogOnce('poll'), 60 * 1000);
// Refresh the GIGS + SETLISTS mirrors every 60s too, so a write on the
// other side (Librarian) lands here within a minute.
setInterval(() => {
  mirrorJsonDirOnce(GIGS_DIR,     GIGS_LOCAL_MIRROR,     'gigs');
  mirrorJsonDirOnce(SETLISTS_DIR, SETLISTS_LOCAL_MIRROR, 'setlists');
}, 60 * 1000);

// Kick off a refresh on startup (background, deferred) and every hour after.
// The first request that comes in before this completes serves from a
// disk-resident cache (libraryCache rehydrated from LIBRARY_CACHE_FILE on
// initial require) so it's fine if this takes a while.
setImmediate(() => { try { bootPhase('library.refresh.startup', () => refreshLibraryCache('startup')); } catch (e) {
  console.warn('[library] startup refresh skipped:', e.message);
}});
setInterval(() => refreshLibraryCache('hourly'), LIBRARY_REFRESH_MS);

// Safety net (Bill 2026-11-23): the Librarian's CATALOG.json can list a stem as
// missing while the Librarian's copy of Drive is still catching up. After the
// Logic stems replaced the earlier ones, 299 of 337 songs lost strips this way
// although every file was on the Performer. The gig cache holds every song's
// stems (the offline contract), so a stem the catalog row lacks is taken from
// ~/.bt-cache when it is there. A stem that is in neither place stays missing.
function healStemsFromCache(s) {
  if (!s.folderName) return;
  if (!s.stems) s.stems = {};
  for (const n of SIX_STEM_NAMES) {
    if (s.stems[n]) continue;
    try {
      if (fs.statSync(path.join(AUDIO_CACHE_STEMS, s.folderName, `${n}.m4a`)).size > 0) {
        s.stems[n] = `${n}.m4a`;
      }
    } catch (e) {}
  }
}

// Overlay fresh `cached` state on every song in a library payload. The
// cached state changes frequently (every precache completion) but the
// library cache only rebuilds when source dirs change — so we update
// this field on every request rather than baking it into the cache.
function overlayCachedState(data) {
  if (!data || !data.songs) return data;
  for (const s of data.songs) {
    if (s.type === 'stems' && s.folderName) {
      if (recentLyricsSkips.has(s.folderName)) s.lyrics_skip = recentLyricsSkips.get(s.folderName);
      if (recentLibraryMoves.has(s.folderName)) s.library = recentLibraryMoves.get(s.folderName);
      if (recentFavorites.has(s.folderName)) Object.assign(s, recentFavorites.get(s.folderName));
      healStemsFromCache(s);
      s.cached = isStemsFolderCached(s.folderName);
      // fetched, SOURCE in place, no stems yet: the song is waiting for Logic Pro stemming (bug sweep 2026-11-23)
      s.awaitingStems = !SIX_STEM_NAMES.some(n => s.stems && s.stems[n]);
      if (s.awaitingStems) { s.cached = false; s.stemmed_at = null; }
    } else if (s.type === 'm4a' && s.fileName) {
      s.cached = isM4aCached(s.fileName);
    }
  }
  return data;
}

// Endpoint to retrieve the entire library and stats
app.get('/api/library', async (req, res) => {
  // ?refresh=1 forces a synchronous rescan
  if (req.query.refresh === '1') {
    await refreshLibraryCache('manual');
  }

  // Serve cached if we have it (even if stale — the background refresh updates it)
  if (libraryCache && libraryCache.data) {
    const data = overlayCachedState(libraryCache.data);
    return res.json({
      ...data,
      scannedAt: libraryCache.scannedAt,
      checkedAt: libraryCache.checkedAt,
      sourceMtimes: libraryCache.sourceMtimes,
      cached: true
    });
  }

  // First-ever startup with no persisted cache: do a synchronous scan
  try {
    await refreshLibraryCache('cold');
    if (libraryCache) {
      const data = overlayCachedState(libraryCache.data);
      return res.json({
        ...data,
        scannedAt: libraryCache.scannedAt,
        checkedAt: libraryCache.checkedAt,
        sourceMtimes: libraryCache.sourceMtimes,
        cached: false
      });
    }
    res.status(503).json({ error: 'Library not ready' });
  } catch (error) {
    console.error('Error scanning library:', error);
    res.status(500).json({ error: 'Failed to scan music library' });
  }
});

// (legacy /api/library__old handler removed 2026-06-27 — it referenced
// scanM4a, which retired along with the mixdown variants. The real
// /api/library handler above is the only library endpoint now.)

// =====================================================================
// LOCAL DISK CACHE for audio files
// Google Drive (~/ClaudeDrive) streams on-demand and can take a minute+
// to download a stem on first access. We mirror requested files into
// ~/.bt-cache and serve from there afterward — fast on repeat plays and
// resilient to Drive evictions. Cache grows monotonically; the user can
// nuke ~/.bt-cache to reclaim disk.
// =====================================================================
const AUDIO_CACHE_DIR = path.join(require('os').homedir(), '.bt-cache');
const AUDIO_CACHE_STEMS = path.join(AUDIO_CACHE_DIR, 'STEMS');
const AUDIO_CACHE_M4A   = path.join(AUDIO_CACHE_DIR, 'M4A');
try {
  fs.mkdirSync(AUDIO_CACHE_STEMS, { recursive: true });
  fs.mkdirSync(AUDIO_CACHE_M4A,   { recursive: true });
} catch (e) { console.warn('cache mkdir:', e.message); }

// LRU cap — applies ONLY to the STEMS cache (the big WAV stems). M4A mixdowns
// are tiny (~3 MB each; the whole library is ~1 GB) so they're cached
// permanently and never pruned — every backing track stays instantly playable.
// Only the multi-hundred-MB stem WAVs are bounded: when the STEMS cache exceeds
// CACHE_CAP_BYTES, evict least-recently-used files until under cap. Never
// touches source data on Drive — only the ~/.bt-cache mirror.
// Cache cap applied to the WHOLE ~/.bt-cache tree (STEMS/, M4A/, LOOPS/).
// Default raised to 50 GB to match Bill's preferred ceiling — with the new
// "no WAV, no mixdown caching" policy, real usage should plateau ~5–8 GB,
// so the cap is a safety net, not a daily limit.
const CACHE_CAP_BYTES = Number(process.env.BT_CACHE_CAP_GB || 50) * 1024 * 1024 * 1024;
function pruneCache() {
  try {
    const files = [];
    const walk = dir => {
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name !== '.cached') {
          try { const st = fs.statSync(p); files.push({ p, size: st.size, used: st.atimeMs || st.mtimeMs }); }
          catch (e) {}
        }
      }
    };
    // Walk the whole cache, not just STEMS — every cached byte counts toward
    // the cap now that there's a single ceiling.
    walk(AUDIO_CACHE_DIR);
    let total = files.reduce((a, f) => a + f.size, 0);
    if (total <= CACHE_CAP_BYTES) return;
    files.sort((a, b) => a.used - b.used);   // oldest-used first
    let removed = 0;
    for (const f of files) {
      if (total <= CACHE_CAP_BYTES) break;
      try { fs.unlinkSync(f.p); total -= f.size; removed++; } catch (e) {}
    }
    // invalidate any .cached sentinels whose folder we evicted stems from
    if (removed) {
      cleanupCacheSentinels();
      console.log(`[cache] pruned ${removed} file(s) to keep total cache under ${Math.round(CACHE_CAP_BYTES/1e9)}GB`);
    }
  } catch (e) { console.warn('[cache] prune failed:', e.message); }
}
// pruneCache() is RETAINED but no longer on a timer — the consent-gated
// checker below replaces the silent 10-minute prune (Bill 2026-08-09:
// "I do not wish the library cache to silently delete cache entries").

// ── Consent-gated cache pruning ──────────────────────────────────────────
// The cache NEVER silently deletes. When the tree exceeds the cap the
// checker only ARMS an eviction plan (oldest-untouched files first) and
// surfaces it at GET /api/cache/prune-pending together with live disk
// stats. The portal shows a 30-second timed dialog: on timeout or
// "Clean now" it POSTs /api/cache/prune-execute (hands-free at a gig —
// informed first, then oldest-unused removal proceeds); "I'll free space
// myself" POSTs /api/cache/prune-defer, which deletes NOTHING and
// suppresses re-arming for 24 h so the operator can manage files on
// their own terms.
let cachePrunePending = null;
let pruneDeferredUntil = 0;

function cacheWalkFiles() {
  const files = [];
  const walk = dir => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== '.cached') {
        try { const st = fs.statSync(p); files.push({ p, size: st.size, used: st.atimeMs || st.mtimeMs }); }
        catch (e) {}
      }
    }
  };
  walk(AUDIO_CACHE_DIR);
  return files;
}

function cleanupCacheSentinels() {
  if (!fs.existsSync(AUDIO_CACHE_STEMS)) return;
  for (const d of fs.readdirSync(AUDIO_CACHE_STEMS)) {
    const folder = path.join(AUDIO_CACHE_STEMS, d);
    try {
      const stems = fs.readdirSync(folder).filter(f => /\.m4a$/i.test(f));
      if (stems.length === 0) fs.rmSync(path.join(folder, '.cached'), { force: true });
    } catch (e) {}
  }
}

function pruneCacheCheck() {
  try {
    if (Date.now() < pruneDeferredUntil) return;
    if (cachePrunePending) return;   // already armed; waiting on the portal
    const files = cacheWalkFiles();
    const total = files.reduce((a, f) => a + f.size, 0);
    if (total <= CACHE_CAP_BYTES) return;
    files.sort((a, b) => a.used - b.used);   // oldest-used first
    let need = total - CACHE_CAP_BYTES;
    const plan = [];
    for (const f of files) {
      if (need <= 0) break;
      plan.push(f); need -= f.size;
    }
    const bySong = {};
    for (const f of plan) {
      const rel = path.relative(AUDIO_CACHE_DIR, f.p);
      const parts = rel.split(path.sep);
      const song = parts.length > 1 ? parts.slice(0, 2).join('/') : parts[0];
      const g = bySong[song] || (bySong[song] = { song, bytes: 0, files: 0, oldestUsed: f.used });
      g.bytes += f.size; g.files++;
      g.oldestUsed = Math.min(g.oldestUsed, f.used);
    }
    const { execFile } = require('child_process');
    execFile('df', ['-k', AUDIO_CACHE_DIR], (dfErr, dfOut) => {
      let disk = null;
      if (!dfErr && dfOut) {
        const cols = (dfOut.split('\n')[1] || '').trim().split(/\s+/);
        if (cols.length >= 5) {
          disk = { totalBytes: +cols[1] * 1024, usedBytes: +cols[2] * 1024, freeBytes: +cols[3] * 1024, capacity: cols[4] };
        }
      }
      cachePrunePending = {
        createdAt: new Date().toISOString(),
        totalBytes: total,
        capBytes: CACHE_CAP_BYTES,
        overBytes: total - CACHE_CAP_BYTES,
        planBytes: plan.reduce((a, f) => a + f.size, 0),
        planFiles: plan.length,
        planPaths: plan.map(f => f.p),
        songs: Object.values(bySong).sort((a, b) => a.oldestUsed - b.oldestUsed),
        disk,
      };
      console.log(`[cache] over cap by ${((total - CACHE_CAP_BYTES) / 1e9).toFixed(1)}GB — eviction plan armed (${plan.length} files, ${Object.keys(bySong).length} songs); awaiting portal confirmation`);
    });
  } catch (e) { console.warn('[cache] prune check failed:', e.message); }
}
setInterval(pruneCacheCheck, 10 * 60 * 1000);   // every 10 min

app.get('/api/cache/prune-pending', (req, res) => {
  const p = cachePrunePending
    ? { ...cachePrunePending, planPaths: undefined, songs: cachePrunePending.songs.slice(0, 40) }
    : null;
  res.json({ ok: true, pending: p, deferredUntil: pruneDeferredUntil || null });
});

app.post('/api/cache/prune-execute', (req, res) => {
  const plan = cachePrunePending;
  cachePrunePending = null;
  if (!plan) return res.json({ ok: true, removed: 0, freedBytes: 0, note: 'no pending plan' });
  let removed = 0, freed = 0;
  for (const p of plan.planPaths) {
    try { const sz = fs.statSync(p).size; fs.unlinkSync(p); removed++; freed += sz; } catch (e) {}
  }
  try { cleanupCacheSentinels(); } catch (e) {}
  console.log(`[cache] prune EXECUTED via portal — removed ${removed} file(s), freed ${(freed / 1e9).toFixed(1)}GB`);
  try { logActivity('warn', 'cache', `cache prune executed: removed ${removed} files, freed ${(freed / 1e9).toFixed(1)}GB`); } catch (e) {}
  res.json({ ok: true, removed, freedBytes: freed });
});

app.post('/api/cache/prune-defer', (req, res) => {
  cachePrunePending = null;
  pruneDeferredUntil = Date.now() + 24 * 3600 * 1000;
  console.log('[cache] prune DEFERRED by operator — nothing deleted, re-check suppressed 24h');
  res.json({ ok: true, deferredUntil: pruneDeferredUntil });
});

// SYNC version — used by the on-demand audio request handler when the
// file isn't cached yet. Blocks the request until the copy is done, since
// the response can't be sent until we have the file.
function ensureCached(sourcePath, cachePath) {
  try {
    if (fs.existsSync(cachePath)) {
      const csz = fs.statSync(cachePath).size;
      const ssz = fs.statSync(sourcePath).size;
      if (csz === ssz && csz > 0) return cachePath;
    }
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.copyFileSync(sourcePath, cachePath);
    return cachePath;
  } catch (e) {
    console.warn('cache copy failed:', sourcePath, '->', cachePath, e.message);
    return sourcePath;
  }
}

// ASYNC version — used by the background precache so it doesn't block the
// event loop. The user can play an M4A *while* large stems are streaming
// in from Google Drive in parallel. Uses fs.promises (async I/O) and
// awaits each file so we yield to incoming requests between copies.
const fsp = fs.promises;

// ── Drive budgets for BACKGROUND work (2026-08-28) ──────────────────────────
// The no-internet mandate hardened REQUEST handlers (readMetaBounded and
// friends) but left the background cache warmers unbounded. That gap cost
// Bill 15 hours on 2026-08-27: he rebooted, Google Drive's CloudStorage mount
// had not finished coming up, and all four boot precaches sat in an unbounded
// await instead of failing. The log tells the story plainly:
//   [clip precache] done — copied 0, skipped 16, failed 0 (54770s)
//   [stem precache] done — 369 folders, copied 0, skipped 2305, failed 0 (54867s)
// Nothing was copied and nothing failed. They were purely blocked, for 15.2
// hours, and they kept the process busy enough that /api/health could not
// answer inside the gig test's 3s budget the next morning.
//
// Rule from here: no background task awaits a Drive path without a budget.
// Like readMetaBounded, this does not cancel the underlying fs call, it just
// stops waiting on it — which is the whole point.
const DRIVE_OP_BUDGET_MS = Number(process.env.SS_DRIVE_OP_BUDGET_MS || 10000);
const DRIVE_COPY_BUDGET_MS = Number(process.env.SS_DRIVE_COPY_BUDGET_MS || 30000);

function withDriveBudget(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error('drive-timeout:' + (label || 'op'))), ms || DRIVE_OP_BUDGET_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function ensureCachedAsync(sourcePath, cachePath, opts) {
  const force = !!(opts && opts.force);
  try {
    if (!force) {
      try {
        const [csz, ssz] = await Promise.all([
          fsp.stat(cachePath).then(s => s.size).catch(() => -1),
          withDriveBudget(fsp.stat(sourcePath), DRIVE_OP_BUDGET_MS, 'stat')
            .then(s => s.size).catch(() => -2)
        ]);
        if (csz > 0 && csz === ssz) return cachePath; // good cache hit
      } catch (e) {}
    }
    await fsp.mkdir(path.dirname(cachePath), { recursive: true });
    await withDriveBudget(fsp.copyFile(sourcePath, cachePath), DRIVE_COPY_BUDGET_MS, 'copy');
    return cachePath;
  } catch (e) {
    console.warn('cache copy failed (async):', sourcePath, '->', cachePath, e.message);
    return sourcePath;
  }
}

// ── Boot gate: never start Drive-backed work before Drive answers ───────────
// Probes with a budget and backs off, then gives up after ~8 minutes with a
// loud line. Giving up is safe BY DESIGN: the portal serves audio from
// ~/.bt-cache and the offline contract says a gig runs with no Drive at all.
// What must never happen again is starting the work and blocking forever.
let driveReadyAnnounced = false;

async function driveIsReachable() {
  try {
    await withDriveBudget(fsp.readdir(SIMPLE_STEM_ROOT), 4000, 'probe');
    return true;
  } catch (e) {
    return false;
  }
}

async function whenDriveReady(label) {
  const delays = [0, 2000, 5000, 10000, 15000, 30000, 30000, 60000, 60000, 60000, 120000, 120000];
  for (let i = 0; i < delays.length; i++) {
    if (delays[i]) await new Promise(r => setTimeout(r, delays[i]));
    if (await driveIsReachable()) {
      if (!driveReadyAnnounced) {
        driveReadyAnnounced = true;
        console.log('[boot] Drive is responding — background cache work starting');
      }
      return true;
    }
    if (i === 1) console.log('[boot] waiting for Google Drive to mount before background cache work…');
  }
  console.warn('[boot] Drive never answered — SKIPPING ' + label +
    '. Cached playback is unaffected. Run ./performer.sh reset once Drive is up.');
  return false;
}

// Replaces a bare setImmediate(fn) for anything that touches Drive at boot.
function bootWhenDriveReady(label, fn) {
  setImmediate(async () => {
    if (!(await whenDriveReady(label))) return;
    try { await fn(); }
    catch (e) { console.warn('[boot] ' + label + ' failed:', e.message); }
  });
}

// Audio streaming endpoints — supports HTTP Range via res.sendFile.
// Hot-cache path: if `cachePath` already has the file at full size, serve
// from local SSD (fast, no Drive in the request loop).
// Cold-cache path: serve DIRECTLY from `sourcePath` (which lives on Drive
// Stream) — DO NOT block waiting for a copy. Kick off the cache copy in
// the background so the NEXT play of this file is hot. This eliminates
// the multi-second "spinning disc" the user saw on first play of any song
// in a cold cache: 6 stems would previously serialize through a blocking
// fs.copyFileSync each ~2s = 12s before the audio could even start.
// CACHE-FIRST audio serving. Pre-2026-06-27 this called
// fs.existsSync(sourcePath) and fs.statSync(sourcePath) on every request
// to decide whether a cached copy was valid (by size match). Those are
// synchronous Drive reads, and macOS's CloudStorage layer can block them
// for 30+ seconds when offline — which wedges Node's WHOLE event loop
// (no parallelism: every other request, including the heartbeat poll,
// stalls behind it). The "SERVER NOT RESPONDING" yellow banner Bill saw
// during the offline test was the heartbeat poll losing this race.
//
// New rule: if the cache file exists with non-zero size, serve it
// IMMEDIATELY without touching Drive. The size-equality check is
// abandoned — once a stem is written to cache by ensureCachedAsync it's
// the same byte-for-byte content forever (stems are immutable; we don't
// re-render and overwrite in place). On cold cache, we still need to
// touch Drive, but with an async stat + a 3-second timeout so the
// event loop never wedges.
async function sendCachedAudio(req, res, sourcePath, cachePath) {
  // 1) Cache hit — local FS only, no Drive interaction.
  if (cachePath) {
    try {
      const cs = fs.statSync(cachePath);
      if (cs.isFile() && cs.size > 0) {
        return res.sendFile(cachePath, { dotfiles: 'allow' }, (err) => {
          if (err) console.warn('[audio sendFile err - cache]', cachePath, err.message);
        });
      }
    } catch (e) { /* cache miss — fall through to Drive */ }
  }

  // 2) Cold cache. Probe Drive but bound the wait so a wedged Drive
  //    layer can't block the event loop. Fail fast with 503 if Drive
  //    isn't responsive — the client greys out the song and the
  //    operator can pick a different one instead of staring at a spinner.
  let sourceStat = null;
  try {
    sourceStat = await Promise.race([
      fsp.stat(sourcePath),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 3000)),
    ]);
  } catch (e) {
    if (e && e.message === 'drive-stall') {
      console.warn('[audio 503] drive stalled (>3s) for', sourcePath);
      return res.status(503).type('text')
        .send('Drive read timed out — audio not in local cache and Drive is unreachable.');
    }
    if (e && e.code === 'ENOENT') {
      return res.status(404).send('Audio file not found');
    }
    console.warn('[audio 500] stat error:', sourcePath, e.message);
    return res.status(500).send('Audio stat failed');
  }
  if (!sourceStat || !sourceStat.isFile()) {
    return res.status(404).send('Audio file not found');
  }
  res.sendFile(sourcePath, { dotfiles: 'allow' }, (err) => {
    if (err) console.warn('[audio sendFile err - source]', sourcePath, err.message);
  });
  // Schedule background cache copy so NEXT play is hot.
  if (cachePath) {
    setImmediate(async () => {
      if (await precacheHasRoom()) ensureCachedAsync(sourcePath, cachePath).catch(() => {});
    });
  }
}

app.get('/api/audio/stems/:song/:file', async (req, res) => {
  const { song, file } = req.params;
  if (song.includes('..') || file.includes('..')) return res.status(403).send('Forbidden');
  const sourcePath = path.join(STEMS_DIR, song, file);
  // WAV requests are not cached — stems are always served as m4a in the
  // browser-side mixer. The legacy WAV path was kept for one-off debugging
  // only. Bounded with the same 3-second Drive probe so an offline gig
  // doesn't wedge the event loop here either.
  if (/\.wav$/i.test(file)) {
    try {
      const st = await Promise.race([
        fsp.stat(sourcePath),
        new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 3000)),
      ]);
      if (!st.isFile()) return res.status(404).send('Audio file not found');
    } catch (e) {
      if (e && e.message === 'drive-stall') return res.status(503).send('Drive read timed out');
      return res.status(404).send('Audio file not found');
    }
    return res.sendFile(sourcePath, { dotfiles: 'allow' });
  }
  const cachePath = path.join(AUDIO_CACHE_STEMS, song, file);
  return sendCachedAudio(req, res, sourcePath, cachePath);
});

// Loops catalog — surfaces every loop file the portal can play, drawn from
// two sources merged together:
//   1) LOOPS/ flat folder (modern). Filename:
//      <inst>_<bpm-padded-3>_<song-slug>_<bars>bars.m4a
//      Each row exposes inst (drums|bass|drumsbass|guitar|piano), bpm, bars.
//   2) M4A/<base>_DO_loop<N>_<bars>bars.m4a (legacy). Drums-only mixdown
//      that pre-dates the per-instrument layout. Treated as inst='drums'
//      and retained so old songs keep working in the UI.
// Sort: alphabetical by filename (so inst, BPM, song all sort naturally).
app.get('/api/drum-loops', async (req, res) => {
  const stems = (libraryCache && libraryCache.data && libraryCache.data.songs || [])
    .filter(s => s.type === 'stems');
  const stemsBySlug = new Map();
  for (const s of stems) {
    const slug = songSlugForLoops(s.title || s.folderName);
    if (slug) stemsBySlug.set(slug, s);
  }
  const stemsByBase = new Map(stems.map(s => [s.folderName, s]));
  const loops = [];

  // Bounded async listings (no-internet mandate): LOOPS/ and M4A/ live on
  // Drive; offline this handler used to wedge the event loop.
  let loopsList = [];
  let m4aList = [];
  try { loopsList = await driveRace(fsp.readdir(LOOPS_DIR)); } catch (e) {}
  try { m4aList = await driveRace(fsp.readdir(M4A_DIR)); } catch (e) {}

  {
    const newRe = /^([a-z]+)_(\d{1,4})_(.+)_(\d+)bars\.m4a$/;
    try {
      for (const f of loopsList) {
        if (/ \(\d+\)\.m4a$/i.test(f)) continue;
        const m = f.match(newRe);
        if (!m) continue;
        const inst       = m[1];
        const bpm        = Number(m[2]);
        const songSlug   = m[3];
        const bars       = Number(m[4]);
        const parent     = stemsBySlug.get(songSlug);
        loops.push({
          id:        `loop-${f}`,
          source:    'loops',
          fileName:  f,
          inst,
          bpm,
          bars,
          songSlug,
          songBase:  (parent && parent.folderName) || songSlug,
          title:     (parent && parent.title)  || songSlug.replace(/_/g, ' '),
          artist:    (parent && parent.artist) || '',
          key:       parent && parent.key       || null,
        });
      }
    } catch (e) {
      console.warn('[drum-loops] LOOPS/ read failed:', e.message);
    }
  }

  {
    const legacyRe = /^(.+?)_DO_loop(\d+)_(\d+)bars\.m4a$/i;
    try {
      for (const f of m4aList) {
        if (/ \(\d+\)\.m4a$/i.test(f)) continue;
        const m = f.match(legacyRe);
        if (!m) continue;
        const songBase  = m[1];
        const loopNumber = Number(m[2]);
        const bars       = Number(m[3]);
        const parent     = stemsByBase.get(songBase);
        loops.push({
          id:        `drumloop-${f}`,
          source:    'm4a-legacy',
          fileName:  f,
          inst:      'drums',
          songBase,
          loopNumber,
          bars,
          bpm:       parent && parent.practiceBpm || null,
          title:     (parent && parent.title)  || songBase.replace(/_/g, ' '),
          artist:    (parent && parent.artist) || '',
          key:       parent && parent.key       || null,
          cached:    isM4aCached(f),
        });
      }
    } catch (e) {
      console.warn('[drum-loops] M4A/ read failed:', e.message);
    }
  }

  loops.sort((a, b) => a.fileName.localeCompare(b.fileName));
  res.json({ loops, count: loops.length });
});

// /api/audio/m4a/:file retired 2026-06-27 — see stem.sh + diagram 1.
// If any old client code still hits this URL, fail loud with 410 so we
// can grep the access log and find the caller.
app.get('/api/audio/m4a/:file', (req, res) => {
  res.status(410).type('text').send(
    'Gone. M4A mixdowns retired 2026-06-27 — the portal mixes the six stems client-side. ' +
    'Use /api/audio/stems/:song/:file instead.'
  );
});

// ---------- DRUM MACHINE ---------------------------------------------------
// DRUM_MACHINE/<bpm>@<pattern>.m4a holds one short loopable .m4a per pattern.
// The portal calls /api/drum-machine/pick on song-load to decide which file
// to use for the top-of-screen Drum Machine button:
//   1. If the song's metadata.drum_pattern is set AND that file exists, use it.
//   2. Else fall back to the metronome series 110@<bpm>.m4a; if exact is
//      missing, pick the closest 110@N.m4a by BPM distance.
//   3. Else (no DRUM_MACHINE/ files at all) return null.
// /api/drum-machine/list returns the whole sorted list so the right-click
// context menu can render an override picker.
const AUDIO_CACHE_DRUM = path.join(AUDIO_CACHE_DIR, 'DRUM_MACHINE');
try { fs.mkdirSync(AUDIO_CACHE_DRUM, { recursive: true }); } catch (e) {}
const AUDIO_CACHE_BACKING = path.join(AUDIO_CACHE_DIR, 'BACKING_TRACKS');
try { fs.mkdirSync(AUDIO_CACHE_BACKING, { recursive: true }); } catch (e) {}

// In-memory mirror of every drum pattern filename. Populated by
// precacheAllDrumPatterns() at boot + hourly + Flash Cache; the audio
// endpoints read THIS, never Drive. Offline-gig contract: Drive is never
// in the audio request path. If the cache hasn't been warmed yet at boot
// (cold start, fresh machine), the array starts empty and the first
// precache cycle fills it. Audio requests during that gap fall through
// sendCachedAudio's bounded 3s Drive probe and either serve or 503.
let drumPatternList = [];
function refreshDrumPatternListFromCache() {
  try {
    drumPatternList = fs.readdirSync(AUDIO_CACHE_DRUM)
      .filter(f => f.toLowerCase().endsWith('.m4a'))
      .sort();
  } catch (e) { drumPatternList = []; }
}
refreshDrumPatternListFromCache();

function listDrumPatterns() {
  // Local-cache only. NEVER touch DRUM_MACHINE_DIR (Drive) here — this
  // is called by /api/drum-machine/pick on every song load, and a single
  // sync Drive read with no wifi wedges Node's event loop and freezes
  // ALL audio (including stems). 2026-06-28 gig postmortem.
  return drumPatternList;
}

// Parse <bpm>@<pattern>.m4a -> { bpm, pattern }. Returns null on shape miss.
function parseDrumName(filename) {
  const m = /^(\d+)@(\d+)\.m4a$/i.exec(filename);
  if (!m) return null;
  return { bpm: Number(m[1]), pattern: Number(m[2]), filename };
}

// Pick a drum file for the current song. Query params:
//   ?drum_pattern=120@130  (from metadata.json; optional)
//   ?bpm=92                 (fallback metronome target; optional but desired)
// Response: { file, url, source: 'exact'|'metronome-exact'|'metronome-near'|null,
//             alternates: [<filename>, ...]  -- 110@<near> options }
app.get('/api/drum-machine/pick', (req, res) => {
  const all = listDrumPatterns();
  if (all.length === 0) return res.json({ file: null, url: null, source: null, alternates: [] });

  const want = (req.query.drum_pattern || '').toString().trim();
  const bpm  = Number(req.query.bpm) || null;

  // Index everything as parsed {bpm, pattern, filename}; ignore non-conforming.
  const parsed = all.map(parseDrumName).filter(Boolean);

  // Pre-compute groups by BPM for fast nearest-pattern-in-family lookup.
  const byBpm = {};
  for (const d of parsed) {
    (byBpm[d.bpm] = byBpm[d.bpm] || []).push(d);
  }

  // Helper: pick the entry in `group` whose pattern is closest to target.
  function nearestInGroup(group, target) {
    if (!group || !group.length) return null;
    let best = group[0];
    let bestDist = Math.abs(best.pattern - target);
    for (const d of group) {
      const dist = Math.abs(d.pattern - target);
      if (dist < bestDist) { best = d; bestDist = dist; }
    }
    return best;
  }

  let chosen = null;
  let source = null;

  // 1. Explicit metadata.drum_pattern: try exact first, then nearest pattern
  //    in the SAME BPM family. e.g. drum_pattern = "114@95":
  //      a) try 114@95.m4a
  //      b) if missing, look at every 114@*.m4a and pick the closest N to 95
  //    This keeps the song's intended kit; only falls through to the
  //    110@ metronome family if no same-BPM pattern exists at all.
  if (want) {
    const wantFile = `${want}.m4a`;
    if (all.includes(wantFile)) {
      chosen = wantFile;
      source = 'exact';
    } else {
      const m = /^(\d+)@(\d+)$/.exec(want);
      if (m) {
        const familyBpm = Number(m[1]);
        const familyPat = Number(m[2]);
        const near = nearestInGroup(byBpm[familyBpm], familyPat);
        if (near) {
          chosen = near.filename;
          source = 'family-near';
        }
      }
    }
  }

  // 2. Metronome fallback: 110@<bpm>.m4a, then nearest 110@N to song bpm.
  if (!chosen && bpm) {
    const metronomes = byBpm[110];
    if (metronomes && metronomes.length) {
      const exact = metronomes.find(d => d.pattern === bpm);
      if (exact) {
        chosen = exact.filename; source = 'metronome-exact';
      } else {
        const near = nearestInGroup(metronomes, bpm);
        chosen = near.filename; source = 'metronome-near';
      }
    }
  }

  // 3. Last-ditch: just the first pattern. Better than silence.
  if (!chosen) {
    chosen = all[0];
    source = 'first-available';
  }

  // Right-click override menu. Show, in order:
  //   - the chosen file (top, marked as current)
  //   - every entry in the SAME BPM family as the chosen file, sorted by
  //     pattern distance from the requested pattern (or the song BPM)
  //   - then the 110@ metronome row
  // Capped to 12 total.
  const chosenParsed = parsed.find(d => d.filename === chosen) || null;
  const familyBpm = chosenParsed ? chosenParsed.bpm : (bpm || 110);
  const familyPat = chosenParsed ? chosenParsed.pattern : (bpm || 100);

  const familyAlts = (byBpm[familyBpm] || [])
    .slice()
    .sort((a, b) => Math.abs(a.pattern - familyPat) - Math.abs(b.pattern - familyPat));
  const metronomeAlts = (familyBpm === 110 ? [] : (byBpm[110] || []))
    .slice()
    .sort((a, b) => Math.abs(a.pattern - (bpm || 100)) - Math.abs(b.pattern - (bpm || 100)));

  const altsOrdered = [];
  const seen = new Set();
  for (const d of [...familyAlts, ...metronomeAlts]) {
    if (seen.has(d.filename)) continue;
    seen.add(d.filename);
    altsOrdered.push(d.filename);
    if (altsOrdered.length >= 12) break;
  }
  if (chosen && !altsOrdered.includes(chosen)) altsOrdered.unshift(chosen);

  res.json({
    file: chosen,
    url: `/api/audio/drum-machine/${encodeURIComponent(chosen)}`,
    source,
    alternates: altsOrdered,
  });
});

app.get('/api/audio/drum-machine/:file', (req, res) => {
  const { file } = req.params;
  if (file.includes('..')) return res.status(403).send('Forbidden');
  const sourcePath = path.join(DRUM_MACHINE_DIR, file);
  const cachePath  = path.join(AUDIO_CACHE_DRUM, file);
  // NO sync existsSync on sourcePath — that path is Drive, and a probe
  // wedges the event loop offline. sendCachedAudio serves from local
  // cache, and only falls back to Drive behind a bounded 3s timeout.
  sendCachedAudio(req, res, sourcePath, cachePath);
});

// New endpoint — returns every drum pattern grouped by BPM family so the
// UI can show ALL patterns in a pulldown (task #128). Client picks the
// auto-matched pattern by default but can select any pattern from any
// family. Non-conforming filenames end up in the "other" bucket.
app.get('/api/drum-machine/all-grouped', (req, res) => {
  const all = listDrumPatterns();
  const groups = {};
  const other = [];
  for (const f of all) {
    const p = parseDrumName(f);
    if (!p) { other.push({ filename: f, label: f.replace(/\.m4a$/i, '') }); continue; }
    const key = String(p.bpm);
    (groups[key] = groups[key] || []).push({
      filename: f, bpm: p.bpm, pattern: p.pattern,
      label: `${p.bpm}@${p.pattern}`,
    });
  }
  // Sort each family by drum pattern number ascending; sort families by BPM.
  for (const k of Object.keys(groups)) {
    groups[k].sort((a, b) => a.pattern - b.pattern);
  }
  const orderedFamilies = Object.keys(groups)
    .map(Number).sort((a, b) => a - b).map(String);
  res.json({
    families: orderedFamilies.map(bpm => ({
      bpm: Number(bpm),
      label: `${bpm} BPM`,
      patterns: groups[bpm],
    })),
    other: other.length ? other : undefined,
    total: all.length,
  });
});

// ─── BACKING-TRACK MODULE ─────────────────────────────────────────────
// A curator's folder of hand-picked stereo m4a files that plays INSTEAD
// of the six-stem mix. Naming is unconstrained (Bill's history includes
// "Wicked Game-Chris Isaak.m4a", "100@135 Flagpole Sitta.m4a",
// "BillWithers-AintNoSunshine-2ch.m4a", "Already Gone-Eagles-Project.m4a").
// The server fuzzy-matches each file to a STEMS folder by normalized
// title+artist and exposes the pairing via /api/backing-tracks/pick/:base.
// Same offline-gig contract as the drum machine: precached to
// ~/.bt-cache/BACKING_TRACKS/ at boot + hourly, and served from local
// cache only.
let backingTrackList = [];          // filenames present in local cache
let backingTrackAssignments = {};   // song_base → { file, score, source }
function refreshBackingTrackListFromCache() {
  try {
    backingTrackList = fs.readdirSync(AUDIO_CACHE_BACKING)
      .filter(f => /\.(m4a|mp3)$/i.test(f))
      .sort();
  } catch (e) { backingTrackList = []; }
}
refreshBackingTrackListFromCache();

// Filename / library-title normalization. Strips extension, common
// suffixes, tempo markers, live-version / remaster / venue markers, and
// "BackingTrack" prefix; returns a bag of lowercase alphanumeric tokens
// for matching. Live versions ("Sweet Home Alabama - 7/2/1977 - Oakland
// Coliseum Stadium Lynyrd Skynyrd") normalize to the same token bag as
// the studio version so they share backing-track pairings.
function normalizeForMatch(s) {
  if (!s) return [];
  let x = String(s);
  x = x.replace(/\.(m4a|mp3|wav|aac|m4b)$/i, '');
  // Strip the "BackingTrack" or "Backing Tracks" prefix.
  x = x.replace(/^\s*Backing\s*Tracks?\s*/i, '');
  // Strip Logic-Pro / curator suffixes that don't identify the song.
  x = x.replace(/[-_\s]+(2ch|CountIn|Actual|Project|Matt|DrumsLeft|tight|remaster(ed)?|remastered?\s*20\d\d)$/i, '');
  x = x.replace(/[-_\s]+(V(-G(-B)?)?|DO|FULL|vocalsonly)$/i, '');
  // Strip "- <date> - <venue words>" style live markers. Two shapes are
  // common in the library:
  //   "Song - 7/2/1977 - Oakland Coliseum Stadium ..."
  //   "Song_-_7_2_1977_-_Oakland_Coliseum_Stadium_..."
  // The first regex handles the slash-date form; the second handles the
  // underscore-date form that STEMS folder slugs use.
  x = x.replace(/\s*[-_]\s*\d+[\/_]\d+[\/_]\d+\s*[-_]\s*[^-_]+?(?=[-_]{2,}|$)/g, '');
  x = x.replace(/\s*[\(\[]Live[^\)\]]*[\)\]]/gi, '');
  x = x.replace(/\s*[\(\[]Remaster(ed)?[^\)\]]*[\)\]]/gi, '');
  x = x.replace(/\s*[\(\[](Official|HD|HQ)[^\)\]]*[\)\]]/gi, '');
  // Strip leading OR trailing tempo markers like "100@135" or "-100".
  x = x.replace(/^\s*\d+@\d+\s+/, '');
  x = x.replace(/\s+\d+@\d+\s*$/, '');
  x = x.replace(/[-_\s]+\d+@\d+$/, '');
  x = x.replace(/[-_\s]+\d{2,3}$/, '');    // trailing "-110"
  // Tokenize on non-alphanumerics; drop empties + noise words.
  const NOISE = new Set([
    'the','a','an','of','in','on','at','to','for','and','&','with',
    'official','audio','video','music','hd','hq','remastered','remaster',
    'live','concert','cover','tribute','karaoke','feat','ft','featuring',
    'song','songs','track','tracks','backing','from','by','edit','version',
    // Venue words (strip common live-recording locations so the studio
    // and live forms of a song normalize to the same token bag).
    'coliseum','stadium','arena','garden','centre','center','hall',
    'auditorium','amphitheatre','amphitheater','pavilion','park',
    'oakland','wembley','madison','fillmore','budokan','forum',
  ]);
  return x.toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t && t.length >= 2 && !NOISE.has(t) && !/^\d+$/.test(t));
}
function dice(a, b) {
  if (!a.length || !b.length) return 0;
  const bSet = new Set(b);
  let hit = 0;
  for (const t of a) if (bSet.has(t)) hit++;
  return (2 * hit) / (a.length + b.length);
}
// Manifest file for persistent manual overrides. Shape:
//   { "Sweet_Home_Alabama_Lynyrd_Skynyrd": "Sweet Home Alabama-Lynryd Skynyd-Project.m4a", ... }
// Auto-matcher fills in the rest; manifest wins on conflict. Survives
// server restart, unlike the in-memory-only assignments.
const BACKING_MANIFEST_PATH = path.join(BACKING_TRACKS_DIR, 'manifest.json');
function readBackingManifest() {
  try {
    if (fs.existsSync(BACKING_MANIFEST_PATH)) {
      const raw = fs.readFileSync(BACKING_MANIFEST_PATH, 'utf8');
      const j = JSON.parse(raw);
      return (j && typeof j === 'object' && !Array.isArray(j)) ? j : {};
    }
  } catch (e) { console.warn('[backing-tracks] manifest read failed:', e.message); }
  return {};
}

// Rebuild the song_base → filename assignment. Runs on boot + hourly
// (after precache) + on demand. Two changes from the first draft:
//   1. Files can be SHARED across songs — the studio and live versions
//      of "Sweet Home Alabama" both point at the same backing track.
//   2. Manual overrides from manifest.json win over auto-matches.
function rebuildBackingTrackAssignments() {
  const assignments = {};
  const songs = (libraryCache && libraryCache.data && Array.isArray(libraryCache.data.songs))
    ? libraryCache.data.songs : [];
  const stems = songs.filter(s => s.type === 'stems');
  if (!stems.length || !backingTrackList.length) {
    // Still honor manifest overrides even without library.
    const manifest = readBackingManifest();
    for (const base of Object.keys(manifest)) {
      if (backingTrackList.includes(manifest[base])) {
        assignments[base] = { file: manifest[base], score: 1, source: 'manifest' };
      }
    }
    backingTrackAssignments = assignments;
    return;
  }
  const btNorm = backingTrackList.map(f => ({ file: f, tokens: normalizeForMatch(f) }));
  let autoCount = 0;
  for (const s of stems) {
    const base = s.folderName;
    if (!base) continue;
    const libTokens = normalizeForMatch(`${s.title || ''} ${s.artist || ''}`);
    if (!libTokens.length) continue;
    let best = null;
    let bestScore = 0.45;   // slightly lower threshold now that noise is stripped
    for (const bt of btNorm) {
      if (!bt.tokens.length) continue;
      const score = dice(libTokens, bt.tokens);
      if (score > bestScore) { best = bt; bestScore = score; }
    }
    if (best) {
      assignments[base] = { file: best.file, score: Number(bestScore.toFixed(3)), source: 'auto' };
      autoCount++;
    }
  }
  // Layer manifest overrides on top (manifest wins). Only accept entries
  // whose target file actually exists in the cache; skip stale references.
  const manifest = readBackingManifest();
  let manifestCount = 0;
  for (const base of Object.keys(manifest)) {
    const file = manifest[base];
    if (!backingTrackList.includes(file)) continue;
    assignments[base] = { file, score: 1, source: 'manifest' };
    manifestCount++;
  }
  backingTrackAssignments = assignments;
  console.log(`[backing-tracks] rebuilt assignments: ${Object.keys(assignments).length} songs matched (${autoCount} auto, ${manifestCount} manifest), ${backingTrackList.length} files available`);
}

// Pairing for a specific song. Returns { file, url, score, source } or 404.
app.get('/api/backing-tracks/pick/:base', (req, res) => {
  const base = req.params.base;
  const a = backingTrackAssignments[base];
  if (!a) return res.status(404).json({ error: 'no backing track matched for this song' });
  res.json({
    file: a.file,
    url: `/api/audio/backing/${encodeURIComponent(a.file)}`,
    score: a.score,
    source: a.source,
  });
});

app.get('/api/audio/backing/:file', (req, res) => {
  const { file } = req.params;
  if (file.includes('..')) return res.status(403).send('Forbidden');
  const sourcePath = path.join(BACKING_TRACKS_DIR, file);
  const cachePath  = path.join(AUDIO_CACHE_BACKING, file);
  sendCachedAudio(req, res, sourcePath, cachePath);
});

// ---------- CUSTOM LOOPS FROM URL ------------------------------------------
// User pastes a YouTube URL with a t=<seconds> anchor and says "grab the
// next N seconds". We shell out to yt-dlp with --download-sections to
// pull just that slice of audio, transcode to m4a, and drop it into
// CUSTOM_LOOPS/ where the portal can list + play it.
//
// File naming: <videoid>_t<start>_d<dur>.m4a (or with optional --name
// the user supplied as a prefix).
const CUSTOM_LOOPS_DIR = `${SIMPLE_STEM_ROOT}/CUSTOM_LOOPS`;
try { fs.mkdirSync(CUSTOM_LOOPS_DIR, { recursive: true }); } catch (e) {}
const AUDIO_CACHE_CUSTOM_LOOPS = path.join(AUDIO_CACHE_DIR, 'CUSTOM_LOOPS');
try { fs.mkdirSync(AUDIO_CACHE_CUSTOM_LOOPS, { recursive: true }); } catch (e) {}

// (Previously here: in-memory job table + newJobId for the /api/loops/
// from-url async fetcher. Both removed when clip curation moved to the
// standalone Clip Librarian on 2026-06-21.)

// Parse a video URL from ANY yt-dlp-supported source. Returns
// { videoId, startSec } where videoId is a short tag we use to name
// the raw capture file, and startSec is 0 unless the URL has a t= /
// #t= / ?start= anchor.
//
// Supported video-id extraction (used only for naming the local m4a):
//   YouTube         ?v=, youtu.be/, /shorts/
//   Twitter / X     /status/<id>            -> "tw<id>"
//   Vimeo           vimeo.com/<id>          -> "vm<id>"
//   SoundCloud      soundcloud.com/<user>/<track> -> "sc<user>-<track>"
//   Reddit          /comments/<id>/...      -> "rd<id>"
//   TikTok          /video/<id>             -> "tt<id>"
//   Instagram       /reel/<id>, /p/<id>     -> "ig<id>"
//   Fallback        last path segment, sanitized
//
// yt-dlp itself does the actual fetching; this is just for filename.
function parseSourceUrl(url) {
  const u = String(url || '').trim();
  if (!u) return { videoId: null, startSec: 0 };
  let videoId = null;
  let m;
  // YouTube
  if      ((m = u.match(/[?&]v=([\w-]{6,})/)))           videoId = m[1];
  else if ((m = u.match(/youtu\.be\/([\w-]{6,})/)))      videoId = m[1];
  else if ((m = u.match(/youtube\.com\/shorts\/([\w-]{6,})/i))) videoId = m[1];
  // Twitter / X
  else if ((m = u.match(/(?:twitter|x)\.com\/[^/]+\/status\/(\d{6,})/i))) videoId = 'tw' + m[1];
  // Vimeo
  else if ((m = u.match(/vimeo\.com\/(\d{4,})/i)))       videoId = 'vm' + m[1];
  // SoundCloud
  else if ((m = u.match(/soundcloud\.com\/([\w-]+)\/([\w-]+)/i))) videoId = ('sc' + m[1] + '-' + m[2]).slice(0, 30);
  // Reddit
  else if ((m = u.match(/reddit\.com\/r\/[^/]+\/comments\/(\w+)/i))) videoId = 'rd' + m[1];
  // TikTok
  else if ((m = u.match(/tiktok\.com\/[^/]+\/video\/(\d+)/i))) videoId = 'tt' + m[1];
  // Instagram
  else if ((m = u.match(/instagram\.com\/(?:reel|p|tv)\/([\w-]+)/i))) videoId = 'ig' + m[1];
  // Fallback: last meaningful path segment.
  else {
    try {
      const parts = new URL(u).pathname.split('/').filter(Boolean);
      const last = parts[parts.length - 1] || 'src';
      videoId = last.replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 24) || 'src';
    } catch (e) { videoId = 'src'; }
  }

  // t= / start= / #t= start-time anchor. Forms: t=20, t=20s, t=1m20s,
  // t=1h2m3s. Twitter doesn't use t=; that's fine, start stays 0.
  let startSec = 0;
  const tm = u.match(/[?&#]t=([0-9hms]+)|[?&]start=(\d+)/i);
  if (tm) {
    if (tm[2]) {
      startSec = Number(tm[2]);
    } else {
      const t = tm[1];
      if (/^\d+$/.test(t)) startSec = Number(t);
      else {
        const hm = t.match(/(\d+)h/i);
        const mm = t.match(/(\d+)m/i);
        const sm = t.match(/(\d+)s/i);
        startSec = (hm ? +hm[1] : 0) * 3600 + (mm ? +mm[1] : 0) * 60 + (sm ? +sm[1] : 0);
      }
    }
  }
  return { videoId, startSec };
}
// Back-compat alias — other places still call parseYoutubeUrl.
const parseYoutubeUrl = parseSourceUrl;

function sanitizeName(s) {
  return String(s || '').toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

// /api/loops/from-url, /api/loops/from-url/poll/:job_id and
// /api/custom-loops/trim were removed 2026-06-21. Clip fetching + trimming
// moved out to the standalone Clip Librarian (clip_librarian/README.md at
// the simpleStem root). The App keeps only the read endpoints below.

app.get('/api/custom-loops/list', (req, res) => {
  // Read from local cache, NOT Drive. CUSTOM_LOOPS_DIR sits on Drive and
  // a sync readdirSync there freezes the event loop when offline.
  // precacheAllCustomLoops keeps AUDIO_CACHE_CUSTOM_LOOPS in sync.
  let files = [];
  try {
    files = fs.readdirSync(AUDIO_CACHE_CUSTOM_LOOPS)
      .filter(f => f.toLowerCase().endsWith('.m4a'))
      .map(f => {
        let size = 0; let mtime = 0;
        try { const st = fs.statSync(path.join(AUDIO_CACHE_CUSTOM_LOOPS, f));
              size = st.size; mtime = st.mtimeMs; } catch (e) {}
        return {
          file: f,
          url:  `/api/audio/custom-loop/${encodeURIComponent(f)}`,
          size, mtime,
        };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch (e) {}
  res.json({ loops: files, count: files.length });
});

// Bring a clip in from a sound file (Bill 2026-11-30: "a way for all of those little sound clips to be
// brought in or swapped out"). The body is the file as it is; ffmpeg makes the .m4a the pad plays. It
// lands in the local cache, where the pad reads, and is then copied to Drive.
app.post('/api/custom-loops/upload', express.raw({ type: () => true, limit: '60mb' }), (req, res) => {
  const name = sanitizeName(String(req.query.name || '').replace(/\.[a-z0-9]{1,5}$/i, ''));
  if (!name) return res.status(400).json({ error: 'need a name' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'empty file' });
  let file = name + '.m4a';
  for (let i = 2; fs.existsSync(path.join(AUDIO_CACHE_CUSTOM_LOOPS, file)); i++) file = `${name}_${i}.m4a`;
  const tmp = path.join(require('os').tmpdir(), `clip_in_${Date.now()}_${process.pid}`);
  const out = path.join(AUDIO_CACHE_CUSTOM_LOOPS, file);
  fs.writeFile(tmp, req.body, (e) => {
    if (e) return res.status(500).json({ error: e.message });
    require('child_process').execFile('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out], { timeout: 60000 }, (err) => {
      fs.unlink(tmp, () => {});
      if (err) { fs.unlink(out, () => {}); return res.status(415).json({ error: 'not a sound file ffmpeg can read' }); }
      fs.copyFile(out, path.join(CUSTOM_LOOPS_DIR, file), (e2) => { if (e2) console.warn('[clip upload] Drive copy failed:', e2.message); });
      res.json({ ok: true, file });
    });
  });
});

app.delete('/api/custom-loops/:file', (req, res) => {
  const { file } = req.params;
  if (file.includes('..')) return res.status(403).json({ error: 'bad name' });
  const p = path.join(CUSTOM_LOOPS_DIR, file);
  const cp = path.join(AUDIO_CACHE_CUSTOM_LOOPS, file);
  try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
  try { if (fs.existsSync(cp)) fs.unlinkSync(cp); } catch (e) {}
  res.json({ ok: true });
});

app.get('/api/audio/custom-loop/:file', (req, res) => {
  const { file } = req.params;
  if (file.includes('..')) return res.status(403).send('Forbidden');
  const sourcePath = path.join(CUSTOM_LOOPS_DIR, file);
  const cachePath  = path.join(AUDIO_CACHE_CUSTOM_LOOPS, file);
  // No sync Drive probe — same reasoning as drum-machine endpoint.
  sendCachedAudio(req, res, sourcePath, cachePath);
});

// Trim a previously-captured raw_*.m4a down to a named final loop.
// POST body: { source: 'raw_...m4a', start_sec, end_sec, name, deleteSource? }
// ffmpeg with -c copy is a stream-copy at keyframe boundaries — very fast,
// no re-encode. Good enough for snipping practice loops; if the start point
// lands between keyframes you may hear a ~0.1s pad at the front.

// Serve loop files from the flat LOOPS/ folder. Mirrors the m4a endpoint.
// Cache key: file basename. Files like
//   drums_120_mary_janes_last_dance_18bars.m4a
// land in ~/.bt-cache/LOOPS/<filename> after first play, served from cache
// thereafter.
const AUDIO_CACHE_LOOPS = path.join(AUDIO_CACHE_DIR, 'LOOPS');
try { fs.mkdirSync(AUDIO_CACHE_LOOPS, { recursive: true }); } catch (e) {}
app.get('/api/audio/loop/:file', (req, res) => {
  const { file } = req.params;
  if (file.includes('..')) return res.status(403).send('Forbidden');
  const sourcePath = path.join(LOOPS_DIR, file);
  const cachePath  = path.join(AUDIO_CACHE_LOOPS, file);
  sendCachedAudio(req, res, sourcePath, cachePath);
});

// Force-populate the local cache for a single loop file. Returns 202 fast;
// copying runs in the background. Used by the client when a loop is added
// to the sequence so playback never blocks on a Drive fetch mid-jam.
app.post('/api/precache/loop/:file', (req, res) => {
  const { file } = req.params;
  if (file.includes('..')) return res.status(403).send('Forbidden');
  const sourcePath = path.join(LOOPS_DIR, file);
  const cachePath  = path.join(AUDIO_CACHE_LOOPS, file);
  // Local cache only on the sync path — never probe Drive here.
  if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 0) {
    return res.json({ ok: true, cached: true, alreadyCached: true });
  }
  res.json({ ok: true, cached: false, queued: true });
  (async () => {
    try {
      await ensureCachedAsync(sourcePath, cachePath);
      console.log(`[precache-loop] ${file} done`);
    } catch (e) {
      console.warn(`[precache-loop] ${file} failed:`, e.message);
    }
  })();
});

// Returns the cache state for a list of loop filenames. Body: { files: [...] }.
// Used by the client to mark pills as cached / not-cached at render time
// without doing one HEAD per pill.
// 5 MB limit accommodates the worst-case payload (every loop in the catalog
// in a single POST). Default express.json() is 100 KB which 413s on libraries
// with thousands of loop files.
app.post('/api/loop-cache-status', express.json({ limit: '5mb' }), (req, res) => {
  const files = Array.isArray(req.body && req.body.files) ? req.body.files : [];
  const status = {};
  for (const f of files) {
    if (typeof f !== 'string' || f.includes('..')) { status[f] = false; continue; }
    const cachePath = path.join(AUDIO_CACHE_LOOPS, f);
    try {
      status[f] = fs.existsSync(cachePath) && fs.statSync(cachePath).size > 0;
    } catch (e) { status[f] = false; }
  }
  res.json({ status });
});

// Returns true when every wav file we expect for a stems song is present
// in the local cache with non-zero size. Two-tier fast path:
//   1. .cached sentinel (written by the bulk precache POST) → instant true.
//   2. Otherwise, read the song's expected file list from the in-memory
//      library cache (built from the source folder's stems + loops) and
//      verify each is in the local cache. All stats are against the local
//      SSD; no Google Drive calls.
function isStemsFolderCached(folderName) {
  const sentinel = path.join(AUDIO_CACHE_STEMS, folderName, '.cached');
  // Look up the expected file list from the library cache (already in memory)
  const data = libraryCache && libraryCache.data;
  const entry = data && data.songs.find(s => s.type === 'stems' && s.folderName === folderName);
  if (fs.existsSync(sentinel)) return true;
  if (!entry) return false;

  // Only the main mixable stems count toward "ready". Loops + source.wav
  // are auxiliary — the user can mix without them.
  const MAIN_STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
  const expected = [];
  if (entry.stems) {
    for (const k of MAIN_STEMS) {
      if (entry.stems[k]) expected.push(entry.stems[k]);
    }
  }
  if (expected.length === 0) return false;

  for (const f of expected) {
    try {
      const cp = path.join(AUDIO_CACHE_STEMS, folderName, f);
      const st = fs.statSync(cp);
      if (!st.size) return false;
    } catch (e) {
      return false; // missing
    }
  }
  return true;
}

// Returns true if a single m4a file is mirrored in the cache with matching
// size. Used to mark instantly-playable songs in the library.
function isM4aCached(fileName) {
  try {
    const cachePath = path.join(AUDIO_CACHE_M4A, fileName);
    if (!fs.existsSync(cachePath)) return false;
    const srcPath = path.join(M4A_DIR, fileName);
    const csz = fs.statSync(cachePath).size;
    const ssz = fs.statSync(srcPath).size;
    return csz > 0 && csz === ssz;
  } catch (e) {
    return false;
  }
}

// Background pre-fetch of every M4A file at startup. M4As are small
// (~5-10MB each) so caching all of them uses modest disk (~2GB for 230
// files). This makes the user's primary play mode (M4A backing track)
// instant for every song without ever touching Google Drive at click time.
// WAV stems are NOT precached — they're huge (~50MB each × 6 per song
// × 89 folders ≈ 25GB), so they only enter the cache on explicit request.
// Process many files concurrently in capped-parallel batches. Pure serial
// was ~5s/file × 230 = 20+ minutes on Google Drive. Eight concurrent fetches
// keeps disk + network busy without thrashing.
async function runWithConcurrency(items, limit, worker) {
  const results = [];
  let i = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { results[idx] = await worker(items[idx], idx); }
      catch (e) { results[idx] = { error: e }; }
    }
  });
  await Promise.all(runners);
  return results;
}

async function precacheAllM4as() {
  if (!fs.existsSync(M4A_DIR)) return;
  const t0 = Date.now();
  let copied = 0, skipped = 0, failed = 0;
  try {
    const files = (await fsp.readdir(M4A_DIR)).filter(f => f.toLowerCase().endsWith('.m4a'));
    console.log(`[m4a precache] starting — ${files.length} files (8 in parallel)`);
    await runWithConcurrency(files, 8, async (f) => {
      try {
        const sourcePath = path.join(M4A_DIR, f);
        const cachePath  = path.join(AUDIO_CACHE_M4A, f);
        // Cheap test: cache file already exists AND non-zero size → skip without statting source
        if (fs.existsSync(cachePath)) {
          const csz = fs.statSync(cachePath).size;
          if (csz > 0) { skipped++; return; }
        }
        await ensureCachedAsync(sourcePath, cachePath);
        copied++;
        if ((copied + skipped) % 25 === 0) {
          console.log(`[m4a precache] progress: ${copied + skipped}/${files.length}`);
        }
      } catch (e) { failed++; }
    });
    console.log(`[m4a precache] done — copied ${copied}, already cached ${skipped}, failed ${failed} (${Math.round((Date.now()-t0)/1000)}s)`);
  } catch (e) {
    console.warn('[m4a precache] failed:', e.message);
  }
}
// Boot-time bulk precache passes are DISABLED. They forced Drive Stream to
// readdir() every M4A/ and STEMS/ folder on startup which then pulled the
// touched files into Drive's own local cache (~/Library/Application
// Support/Google/DriveFS/), burning disk space outside our control.
//
// Current policy: cache is filled on demand only.
//   - First play of any file:  sendCachedAudio() copies that single file
//     from Drive into ~/.bt-cache/ as a side effect of serving.
//   - Gig Mode:                explicit per-song precache calls run when
//     the user enters Gig Mode (already implemented; touches only the
//     active gig's files, not the whole library).
//   - Loops added to sequence: precache-on-add hits /api/precache/loop/.
//
// Re-enable by setting SIMPLE_STEM_PRECACHE_ALL=1 in the environment — it's
// here for the original full-library precache use case but off by default.
if (process.env.SIMPLE_STEM_PRECACHE_ALL === '1') {
  console.log('[boot] SIMPLE_STEM_PRECACHE_ALL=1 — enabling library-wide precache passes');
  setImmediate(precacheAllM4as);
  setInterval(precacheAllM4as, 60 * 60 * 1000);
} else {
  console.log('[boot] precacheAllM4as DISABLED (default). Cache fills on demand.');
}

// Walk every STEMS/<song>/ folder and pull each .m4a stem onto local disk so
// stem playback never waits on Drive during a gig. Mirrors precacheAllM4as
// but for the per-stem files. WAV stems are skipped — we only need the
// playback-ready m4a copies for the portal. A .cached sentinel is written
// per folder so the UI can mark rows ready and Gig Mode can hide uncached
// rows accurately.
// Module-level state for the flash-cache UI button. Exposed via
// /api/cache/status so the client can poll progress. Reset on each
// fresh run (boot, hourly tick, or button press).
let cacheJobState = {
  running: false,
  startedAt: null,
  finishedAt: null,
  total: 0,
  done: 0,
  copied: 0,
  skipped: 0,
  failed: 0,
  trigger: null,    // 'boot' | 'hourly' | 'manual' | 'manual-force'
  forceMode: false, // when true, overwrite cached files (bytes don't change but mtime refreshes)
};

const PRECACHE_MIN_FREE_GB = 4;
let _precacheRoom = { at: 0, ok: true };
async function precacheHasRoom() {
  if (Date.now() - _precacheRoom.at < 15000) return _precacheRoom.ok;
  let ok = true;
  try {
    const st = await fsp.statfs(AUDIO_CACHE_DIR);
    ok = st.bavail * st.bsize >= PRECACHE_MIN_FREE_GB * 1024 ** 3;
    if (!ok && _precacheRoom.ok) console.warn(`[stem precache] less than ${PRECACHE_MIN_FREE_GB} GB free — not caching more`);
  } catch (e) {}
  _precacheRoom = { at: Date.now(), ok };
  return ok;
}
async function precacheAllStemsM4a(opts) {
  const force = !!(opts && opts.force);
  const trigger = (opts && opts.trigger) || 'auto';
  if (cacheJobState.running) {
    console.log(`[stem precache] already running — ignoring ${trigger} request`);
    return cacheJobState;
  }
  if (!(await driveDirExists(STEMS_DIR))) return cacheJobState;
  cacheJobState = {
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: 0, done: 0, copied: 0, skipped: 0, failed: 0,
    trigger, forceMode: force,
  };
  const t0 = Date.now();
  try {
    const songFolders = (await fsp.readdir(STEMS_DIR, { withFileTypes: true }))
      .filter(d => d.isDirectory() && !d.name.startsWith('.'))
      .map(d => d.name);
    cacheJobState.total = songFolders.length;
    console.log(`[stem precache] starting (${trigger}${force ? ', FORCE' : ''}) — ${songFolders.length} song folders (4 in parallel)`);
    await runWithConcurrency(songFolders, 4, async (song) => {
      try {
        const src = path.join(STEMS_DIR, song);
        const dst = path.join(AUDIO_CACHE_STEMS, song);
        await fsp.mkdir(dst, { recursive: true });
        const names = await fsp.readdir(src);
        const files = await songStemM4as(src, names);
        // The song's MPL file rides along (CONTRACTS F-11) so MPL DRUMS works with no Drive.
        if (names.includes(song + '_MPL.json')) files.push(song + '_MPL.json');
        let localCopied = 0;
        for (const f of files) {
          const cachePath = path.join(dst, f);
          if (!force && fs.existsSync(cachePath) && fs.statSync(cachePath).size > 0) {
            cacheJobState.skipped++;
            continue;
          }
          // Never fill the disk (Bill 2026-11-21: the Logic 13 stems add ~20 GB): stop copying
          // when less than PRECACHE_MIN_FREE_GB is left. What is already cached still plays.
          if (!(await precacheHasRoom())) { cacheJobState.noRoom = (cacheJobState.noRoom || 0) + 1; continue; }
          try {
            await ensureCachedAsync(path.join(src, f), cachePath, { force });
            cacheJobState.copied++;
            localCopied++;
          } catch (e) { cacheJobState.failed++; }
        }
        // The original stereo too (Bill 2026-11-24: "Cache all SOURCE"), so the
        // SOURCE input plays with no Drive. It goes where /api/audio/song-source
        // looks: SONG_SOURCES/. Stems come first; the free-space floor still holds.
        const srcName = song + '_SOURCE.m4a';
        if (names.includes(srcName)) {
          const srcDir = path.join(AUDIO_CACHE_DIR, 'SONG_SOURCES'), srcCache = path.join(srcDir, srcName);
          const sizeOf = (f) => fsp.stat(f).then(s => s.size, () => -1);
          if (!force && (await sizeOf(srcCache)) > 0) cacheJobState.skipped++;
          else if (!(await precacheHasRoom())) cacheJobState.noRoom = (cacheJobState.noRoom || 0) + 1;
          else {
            try {
              // A copy already beside the cached stems is reused when it is the same size as Drive's.
              const beside = path.join(dst, srcName);
              const bs = force ? -1 : await sizeOf(beside);
              if (bs > 0 && bs === (await sizeOf(path.join(src, srcName)))) {
                await fsp.mkdir(srcDir, { recursive: true });
                await fsp.copyFile(beside, srcCache);
              } else {
                await ensureCachedAsync(path.join(src, srcName), srcCache, { force });
              }
              cacheJobState.copied++;
              cacheJobState.sources = (cacheJobState.sources || 0) + 1;
            } catch (e) { cacheJobState.failed++; }
          }
        }
        try {
          await fsp.writeFile(
            path.join(dst, '.cached'),
            JSON.stringify({ at: new Date().toISOString(), files: localCopied })
          );
        } catch (e) {}
        cacheJobState.done++;
        if (cacheJobState.done % 25 === 0) {
          console.log(`[stem precache] progress: ${cacheJobState.done}/${cacheJobState.total} folders`);
        }
      } catch (e) { cacheJobState.failed++; }
    });
    const dur = Math.round((Date.now()-t0)/1000);
    console.log(`[stem precache] done — ${cacheJobState.done} folders, copied ${cacheJobState.copied}, skipped ${cacheJobState.skipped}, failed ${cacheJobState.failed} (${dur}s)`);
    logActivity(cacheJobState.failed ? 'warn' : 'ok', 'cache',
      `stem precache (${opts && opts.trigger || 'run'}): ${cacheJobState.done}/${cacheJobState.total} folders, copied ${cacheJobState.copied}, skipped ${cacheJobState.skipped}, failed ${cacheJobState.failed} in ${dur}s`,
      { trigger: opts && opts.trigger, done: cacheJobState.done, total: cacheJobState.total, copied: cacheJobState.copied, skipped: cacheJobState.skipped, failed: cacheJobState.failed, durationSec: dur });
  } catch (e) {
    console.warn('[stem precache] failed:', e.message);
    logActivity('error', 'cache', `stem precache failed: ${e.message}`);
  } finally {
    cacheJobState.running = false;
    cacheJobState.finishedAt = new Date().toISOString();
  }
  return cacheJobState;
}

// Manual Flash Cache trigger — the operator-facing "make sure every song
// is offline-ready" button. Idempotent; returns immediately with the
// current state. Client polls /api/cache/status to track progress.
// Memory: "all songs' m4a stems must be in the cache always" (CLAUDE.md).
app.post('/api/cache/flash', (req, res) => {
  const force = !!(req.body && req.body.force);
  if (cacheJobState.running) {
    return res.json({ ok: true, alreadyRunning: true, state: cacheJobState });
  }
  // Fire and don't await — endpoint returns immediately, work happens in
  // background. Client polls /status. Flash fires the stems pass (the
  // big one) plus drum patterns and custom loops so a "prep for gig"
  // click warms EVERYTHING that's on the audio request path.
  setImmediate(() => precacheAllStemsM4a({
    force,
    trigger: force ? 'manual-force' : 'manual',
  }));
  setImmediate(precacheAllDrumPatterns);
  setImmediate(precacheAllCustomLoops);
  res.json({ ok: true, started: true, force });
});
app.get('/api/cache/status', (req, res) => {
  res.json({ ok: true, state: cacheJobState });
});

// =====================================================================
// OPERATIONS STATE (/api/dashboard/state)
// Read by the live summary on README.html. Bounded with per-section
// timeouts so any one stalled probe (Drive in particular) can't wedge
// the whole response.
// =====================================================================
// ── Drive dashboard snapshot (no-internet mandate, 2026-08-17) ───────────
// The dashboard/queue endpoints are POLLED every few seconds and used to
// readdir Drive inside every request: the violation counter measured
// 24,601 sync Drive calls in a day, each one an offline wedge waiting to
// happen. ALL Drive-derived dashboard state is now computed here on a
// 10-second timer with fs.promises and per-op budgets; request handlers
// read this in-memory snapshot and never touch Drive.
const SNAP_BUDGET_MS = 2500;
const snapB = (p) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error('drive-timeout')), SNAP_BUDGET_MS)),
]);
let driveSnap = {
  at: 0,
  queueApi: { incoming: [], failed: [], queued: [], processing: null, failedRenders: 0 },
  ingest: { incoming: [], failed: [], queued: [], processing: null, failedRenders: 0, recentDone: [] },
  catalog: {}, mpbSync: {}, recentRenders: [], daemons: {}, folders: {},
};
let _driveSnapRunning = false;
async function refreshDriveSnap() {
  if (_driveSnapRunning) return;
  _driveSnapRunning = true;
  const next = {
    at: Date.now(),
    queueApi: { incoming: [], failed: [], queued: [], processing: null, failedRenders: 0 },
    ingest: { incoming: [], failed: [], queued: [], processing: null, failedRenders: 0, recentDone: [] },
    catalog: {}, mpbSync: {}, recentRenders: [], daemons: {}, folders: {},
  };
  const snapCount = async (dir, filterFn) => {
    try {
      const entries = await snapB(fsp.readdir(dir));
      const filtered = filterFn ? entries.filter(filterFn) : entries;
      let mtime = null;
      try { mtime = (await snapB(fsp.stat(dir))).mtime.toISOString(); } catch (e) {}
      return { count: filtered.length, mtime };
    } catch (e) { return e.message === 'drive-timeout' ? { count: 0, error: 'drive-timeout' } : null; }
  };
  next.folders.INCOMING_WEBLOC = await snapCount(INCOMING_DIR, f => f.endsWith('.webloc'));
  next.folders.STEM_QUEUE      = await snapCount(QUEUE_DIR, f => f.endsWith('.json') || (!f.startsWith('.') && !['_done','_failed'].includes(f)));
  next.folders.STEMS           = await snapCount(STEMS_DIR);
  next.folders.GIGS            = await snapCount(GIGS_DIR, f => f.endsWith('.json'));
  next.folders.SETLISTS        = await snapCount(SETLISTS_DIR, f => f.endsWith('.json'));
  next.folders.CUSTOM_LOOPS    = await snapCount(CUSTOM_LOOPS_DIR, f => f.endsWith('.m4a'));
  try {
    const entries = await snapB(fsp.readdir(INCOMING_DIR)).catch(() => []);
    next.queueApi.incoming = entries.filter(f => f.endsWith('.webloc')).sort();
    next.queueApi.failed = entries.filter(f => f.endsWith('.failed')).sort();
    next.ingest.incoming = next.queueApi.incoming;
    next.ingest.failed = next.queueApi.failed;
  } catch (e) {}
  try {
    const entries = await snapB(fsp.readdir(QUEUE_DIR)).catch(() => []);
    for (const entry of entries) {
      if (entry.startsWith('.') || entry === '_done' || entry === '_failed') continue;
      const p2 = path.join(QUEUE_DIR, entry);
      try {
        const st = await snapB(fsp.stat(p2));
        if (st.isDirectory()) {
          const inner = await snapB(fsp.readdir(p2)).catch(() => []);
          next.queueApi.queued.push({ name: entry, type: 'setlist', songs: inner.filter(f => f.endsWith('.json')).length });
        } else if (entry.endsWith('.json')) {
          next.queueApi.queued.push({ name: entry, type: 'single', songs: 1 });
        }
      } catch (e) {}
    }
    next.ingest.queued = next.queueApi.queued.map(q => q.name);
    const failedList = await snapB(fsp.readdir(path.join(QUEUE_DIR, '_failed'))).catch(() => []);
    next.queueApi.failedRenders = failedList.filter(f => f.endsWith('.json')).length;
    next.ingest.failedRenders = next.queueApi.failedRenders;
    try {
      const raw = await snapB(fsp.readFile(path.join(QUEUE_DIR, '.current'), 'utf8'));
      try { next.queueApi.processing = JSON.parse(raw); } catch (e) { next.queueApi.processing = { song: raw.trim() }; }
      next.ingest.processing = next.queueApi.processing;
    } catch (e) {}
    const doneList = await snapB(fsp.readdir(path.join(QUEUE_DIR, '_done'))).catch(() => []);
    const doneStats = [];
    for (const f of doneList.filter(f => f.endsWith('.json')).slice(-40)) {
      try {
        const st = await snapB(fsp.stat(path.join(QUEUE_DIR, '_done', f)));
        doneStats.push({ name: f, mtime: st.mtime.toISOString(), mtimeMs: st.mtimeMs });
      } catch (e) {}
    }
    next.ingest.recentDone = doneStats.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 10)
      .map(({ name, mtime }) => ({ name, mtime }));
  } catch (e) {}
  try {
    const catPath = path.join(SIMPLE_STEM_ROOT, 'CATALOG.json');
    const st = await snapB(fsp.stat(catPath));
    next.catalog.exists = true;
    next.catalog.ageSec = Math.round((Date.now() - st.mtimeMs) / 1000);
    const j = JSON.parse(await snapB(fsp.readFile(catPath, 'utf8')));
    if (j.data && Array.isArray(j.data.songs)) {
      next.catalog.shape = 'canonical';
      next.catalog.songCount = j.data.songs.length;
      next.catalog.scannedAt = j.scannedAt || null;
      const songsWithMeta = j.data.songs.filter(s => s.title && s.artist && s.artist !== 'Unknown Artist');
      // Song folders this machine can see that the catalog does not list.
      const inCat = new Set(j.data.songs.map(s => s.folderName));
      const notInCatalog = ((_stemsHealthCache && _stemsHealthCache.rows) || [])
        .filter(r => r && r.base && !inCat.has(r.base) && (r.stemsPresent === undefined || r.stemsPresent > 0)).map(r => r.base);
      next.catalog.libraryStats = {
        songs: j.data.songs.length,
        artistCount: new Set(j.data.songs.map(s => s.artist).filter(Boolean)).size,
        withLyrics: j.data.songs.filter(s => s.lyrics && String(s.lyrics).trim()).length,
        missingMetadata: j.data.songs.length - songsWithMeta.length,
        notInCatalog,
      };
    } else if (Array.isArray(j.songs)) {
      next.catalog.shape = 'legacy';
      next.catalog.songCount = j.songs.length;
      next.catalog.scannedAt = j.generated_at || null;
    } else next.catalog.shape = 'unknown';
  } catch (e) { if (!isDriveTimeoutName(e)) next.catalog.exists = false; }
  try {
    const reportPath = path.join(SIMPLE_STEM_ROOT, 'LOGS', 'mpb_sync_report.json');
    const st = await snapB(fsp.stat(reportPath));
    next.mpbSync.reportExists = true;
    next.mpbSync.ageSec = Math.round((Date.now() - st.mtimeMs) / 1000);
    try {
      const j = JSON.parse(await snapB(fsp.readFile(reportPath, 'utf8')));
      next.mpbSync.unmatched = Array.isArray(j.unmatched) ? j.unmatched.length : (typeof j.unmatched === 'number' ? j.unmatched : 0);
      next.mpbSync.recentChanges = Array.isArray(j.changed) ? j.changed.length : (typeof j.changed === 'number' ? j.changed : 0);
      next.mpbSync.runs = j.runs || null;
    } catch (e) { next.mpbSync.parseError = e.message; }
  } catch (e) {}
  try {
    const dirents = await snapB(fsp.readdir(STEMS_DIR, { withFileTypes: true })).catch(() => []);
    const stats = [];
    for (const d of dirents.filter(d => d.isDirectory() && !d.name.startsWith('.'))) {
      try {
        const st = await snapB(fsp.stat(path.join(STEMS_DIR, d.name)));
        stats.push({ name: d.name, mtime: st.mtime.toISOString(), mtimeMs: st.mtimeMs });
      } catch (e) {}
    }
    next.recentRenders = stats.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 10)
      .map(({ name, mtime }) => ({ name, mtime }));
  } catch (e) {}
  try {
    const dotRun = path.join(SIMPLE_STEM_ROOT, '.run');
    const codeDotRun = path.join(__dirname, '..', '.run');
    const PID_NAMES = ['perf-runner', 'perf-server', 'perf-midi', 'perf-logic',
                       'lib-watcher', 'lib-cataloger', 'lib-catalogwatch', 'lib-mpbsync'];
    for (const name of PID_NAMES) {
      // Read BOTH .run dirs and prefer whichever pid is ALIVE. The old
      // Drive-first preference reported live services as down whenever a
      // stale pidfile from the retired Drive stack shadowed the real one.
      let best = null;
      for (const dir of [codeDotRun, dotRun]) {
        try {
          const pidRaw = await snapB(fsp.readFile(path.join(dir, name + '.pid'), 'utf8'));
          const pid = parseInt(pidRaw.trim(), 10);
          let alive = false;
          try { process.kill(pid, 0); alive = true; } catch (e) {}
          const cand = { running: alive, pid, pidPath: path.join(dir, name + '.pid') };
          if (alive) { best = cand; break; }
          if (!best) best = cand;
        } catch (e) {}
      }
      next.daemons[name] = best || { running: false, pid: null, reason: 'no pid file' };
    }
  } catch (e) {}
  driveSnap = next;
  _driveSnapRunning = false;
}
function isDriveTimeoutName(e) { return e && e.message === 'drive-timeout'; }
setImmediate(() => { refreshDriveSnap().catch(() => { _driveSnapRunning = false; }); });
setInterval(() => { refreshDriveSnap().catch(() => { _driveSnapRunning = false; }); }, 10 * 1000);

async function probeDashboardState() {
  const t0 = Date.now();
  const state = {
    when: new Date().toISOString(),
    root: SIMPLE_STEM_ROOT,
    drive: { accessible: false, latencyMs: null, error: null },
    folders: {},
    catalog: { exists: false, shape: null, songCount: null, scannedAt: null, ageSec: null },
    cache: { totalSongs: null, cached: null, uncached: null, jobState: cacheJobState },
    daemons: {},
    xr18: null,
    queue: { incoming: 0, queued: 0, processing: null, failedWeblocs: 0, failedRenders: 0 },
  };

  // Drive accessibility — bounded with a 1.5s timeout so a hung Drive
  // can't block the entire dashboard refresh.
  try {
    const driveT0 = Date.now();
    const st = await Promise.race([
      fsp.stat(SIMPLE_STEM_ROOT),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
    ]);
    state.drive.accessible = !!(st && st.isDirectory());
    state.drive.latencyMs = Date.now() - driveT0;
  } catch (e) {
    state.drive.accessible = false;
    state.drive.error = (e && e.message) || String(e);
  }

  // Folder counts + catalog — from the driveSnap in-memory snapshot
  // (no-internet mandate; these blocks used to readdir/stat Drive on
  // every dashboard poll, 21 sync calls per request).
  state.folders = { ...driveSnap.folders };
  state.catalog = { ...state.catalog, ...driveSnap.catalog };

  // Cache contract.
  try {
    const libStats = libraryCache && libraryCache.data && libraryCache.data.stats;
    if (libStats) {
      state.cache.totalSongs = libStats.totalSongs || 0;
      state.cache.cached = (typeof libStats.cachedSongs === 'number') ? libStats.cachedSongs : null;
      state.cache.uncached = (typeof libStats.uncachedSongs === 'number') ? libStats.uncachedSongs : null;
    }
  } catch (e) {}

  // Queue state — served from the driveSnap in-memory snapshot (10 s
  // refresh cadence). No Drive I/O in this request path (no-internet
  // mandate; this block used to readdir Drive on every dashboard poll).
  state.queue.incoming = driveSnap.queueApi.incoming.length;
  state.queue.failedWeblocs = driveSnap.queueApi.failed.length;
  state.queue.queued = driveSnap.queueApi.queued.length;
  state.queue.failedRenders = driveSnap.queueApi.failedRenders;
  state.queue.processing = driveSnap.queueApi.processing;
  state.queue.snapshotAgeMs = driveSnap.at ? Date.now() - driveSnap.at : null;

  // Daemons — same snapshot (PID files live on Drive-side .run too).
  state.daemons = { ...driveSnap.daemons };

  // XR18 — reuse the cached probe written by /api/audio/xr18-status. The
  // dashboard polling cadence (3-5s) is slower than the XR18 cache TTL
  // (1.5s) so we should usually have fresh data without re-probing. If
  // the cache is cold we still skip the inline probe — the dashboard
  // will see xr18.unknown:true for one poll, then fresh data after the
  // client also polls the XR18 endpoint.
  state.xr18 = _xr18Cache || { unknown: true };

  state.totalProbeMs = Date.now() - t0;
  return state;
}

app.get('/api/dashboard/state', async (req, res) => {
  try {
    const state = await probeDashboardState();
    res.json({ ok: true, state });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// =====================================================================
// LIBRARIAN DASHBOARD — separate from the Performer.
// Bill: "I want the Librarian UI to be distinct from the simpleStem UI —
// it shows the librarian activities with minimal overlap with Performer."
// Focused on: ingest pipeline, catalog health + drift, MPB Sheet sync,
// recent renders, Librarian-side daemons. No XR18, no mixer, no cache
// contract (those are Performer concerns).
// =====================================================================
async function probeLibrarianState() {
  const t0 = Date.now();
  const state = {
    when: new Date().toISOString(),
    root: SIMPLE_STEM_ROOT,
    drive: { accessible: false, latencyMs: null, error: null },
    ingest: {
      incoming:    [],   // list of .webloc filenames awaiting watcher
      failed:      [],   // .failed files (yt-dlp couldn't process)
      processing:  null, // current STEM_QUEUE/.current payload
      queued:      [],   // pending render jobs
      failedRenders: 0,  // STEM_QUEUE/_failed/*.json count
      recentDone:  [],   // last 10 successful render jobs
    },
    catalog: {
      exists: false, shape: null, songCount: null,
      scannedAt: null, ageSec: null, drift: null,
    },
    mpbSync: {
      reportExists: false, ageSec: null,
      unmatched: 0, recentChanges: 0, runs: null,
    },
    recentRenders: [],   // last 10 STEMS/<dir>/ by mtime
    librarianDaemons: {},
    libraryStats: { songs: null, artistCount: null, withLyrics: null, missingMetadata: null },
  };

  // Drive access (timed).
  try {
    const driveT0 = Date.now();
    const st = await Promise.race([
      fsp.stat(SIMPLE_STEM_ROOT),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
    ]);
    state.drive.accessible = !!(st && st.isDirectory());
    state.drive.latencyMs = Date.now() - driveT0;
  } catch (e) {
    state.drive.accessible = false;
    state.drive.error = (e && e.message) || String(e);
  }

  // Ingest / catalog / MPB sync / recent renders — all served from the
  // driveSnap in-memory snapshot (10 s refresh, async + bounded). These
  // blocks used to do dozens of sync Drive fs calls per dashboard poll,
  // the bulk of the 24,601 violations the no-internet guard counted.
  state.ingest = { ...state.ingest, ...driveSnap.ingest, snapshotAgeMs: driveSnap.at ? Date.now() - driveSnap.at : null };
  state.catalog = { ...state.catalog, ...driveSnap.catalog };
  if (driveSnap.catalog && driveSnap.catalog.libraryStats) {
    state.libraryStats = { ...state.libraryStats, ...driveSnap.catalog.libraryStats };
  }
  state.mpbSync = { ...state.mpbSync, ...driveSnap.mpbSync };
  state.recentRenders = driveSnap.recentRenders;

  // Newest artifact per pipeline stage — powers the Living Pipeline's
  // per-folder "now processing" caption + flight labels on /librarian.
  // ADDITIVE field: nothing pre-existing reads it. All probes here are
  // ASYNC fs with a bounded Promise.race timeout (same rule as the SSE
  // reconciler below — these dirs sit on Drive, and one sync readdir/stat
  // would wedge the event loop when Drive stalls). On a timeout the stage
  // reports null for this poll and the next poll heals.
  state.pipelineNewest = { incoming: null, queued: null, stems: null, drums: null, clips: null };
  const newestInDir = async (dir, match, wantDir) => {
    const entries = await Promise.race([
      fsp.readdir(dir, { withFileTypes: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
    ]);
    const names = entries
      .filter(d => (wantDir ? d.isDirectory() : d.isFile()))
      .map(d => d.name)
      .filter(match);
    if (!names.length) return null;
    const stats = await Promise.race([
      Promise.all(names.map(async n => {
        try { const st = await fsp.stat(path.join(dir, n)); return { name: n, mtimeMs: st.mtimeMs }; }
        catch (e) { return null; }
      })),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
    ]);
    const best = stats.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    return best ? { name: best.name, ageSec: Math.round((Date.now() - best.mtimeMs) / 1000) } : null;
  };
  try {
    const newestStages = [
      ['incoming', INCOMING_DIR,     f => f.endsWith('.webloc'),                      false],
      ['queued',   QUEUE_DIR,        f => f.endsWith('.json') && !f.startsWith('.'),  false],
      ['drums',    DRUM_MACHINE_DIR, f => /\.m4a$/i.test(f),                          false],
      ['clips',    CUSTOM_LOOPS_DIR, f => /\.m4a$/i.test(f),                          false],
    ];
    await Promise.all(newestStages.map(async ([key, dir, match, wantDir]) => {
      try { state.pipelineNewest[key] = await newestInDir(dir, match, wantDir); } catch (e) {}
    }));
    // STEMS is a few hundred song dirs — re-statting them all here would be
    // wasteful when the recentRenders block above already found the newest
    // one. Reuse its answer.
    if (state.recentRenders && state.recentRenders.length) {
      const newest = state.recentRenders[0];
      state.pipelineNewest.stems = {
        name: newest.name,
        ageSec: Math.round((Date.now() - new Date(newest.mtime).getTime()) / 1000),
      };
    }
  } catch (e) {}

  // Librarian-only daemons. AUTHORITATIVE SOURCE (2026-07-04): the mini's
  // heartbeat service writes $DATA/.run-status/librarian.json every ~20s
  // with pid + alive per service. That file is on Drive, so BOTH machines'
  // dashboards show truth with real PIDs — the old local-pid-file check
  // read "stopped · no pid file" whenever the dashboard wasn't served by
  // the same machine that runs the daemons. Local pid files remain as a
  // fallback when the heartbeat file is missing or stale (>90s).
  const LIB_DAEMONS = ['lib-watcher', 'lib-cataloger', 'lib-catalogwatch', 'lib-mpbsync', 'lib-portal', 'lib-autoupdate', 'lib-heartbeat'];
  let hb = null;
  try {
    const raw = await Promise.race([
      fsp.readFile(path.join(SIMPLE_STEM_ROOT, '.run-status', 'librarian.json'), 'utf8'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
    ]);
    hb = JSON.parse(raw);
  } catch (e) { /* no heartbeat file yet — fall back below */ }
  const hbAgeSec = hb && hb.epoch ? Math.round(Date.now() / 1000 - hb.epoch) : null;
  const hbFresh = hbAgeSec !== null && hbAgeSec < 90;

  const dotRun = path.join(SIMPLE_STEM_ROOT, '.run');
  const codeDotRun = path.join(__dirname, '..', '.run');
  for (const name of LIB_DAEMONS) {
    if (hb && hb.services && hb.services[name] !== undefined) {
      const svc = hb.services[name] || {};
      state.librarianDaemons[name] = {
        running: hbFresh && !!svc.alive,
        pid: svc.pid || null,
        host: hb.hostname || null,
        heartbeatAgeSec: hbAgeSec,
        source: 'heartbeat',
        reason: hbFresh ? undefined : `heartbeat stale (${hbAgeSec}s)`,
      };
      continue;
    }
    // Fallback: local pid files (only truthful on the machine that runs them).
    const pidPath1 = path.join(dotRun, `${name}.pid`);
    const pidPath2 = path.join(codeDotRun, `${name}.pid`);
    // Async and bounded: these sit on Drive, and this route is polled.
    const pidThere = (f) => withDriveBudget(fsp.access(f), 1500, 'pid-access').then(() => true, () => false);
    const pidPath = (await pidThere(pidPath1)) ? pidPath1 :
                    (await pidThere(pidPath2)) ? pidPath2 : null;
    if (!pidPath) {
      state.librarianDaemons[name] = { running: false, pid: null, reason: 'no pid file / no heartbeat' };
      continue;
    }
    try {
      const pid = parseInt((await withDriveBudget(fsp.readFile(pidPath, 'utf8'), 1500, 'pid-read')).trim(), 10);
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch (e) {}
      state.librarianDaemons[name] = { running: alive, pid, pidPath, source: 'local-pid' };
    } catch (e) {
      state.librarianDaemons[name] = { running: false, pid: null, reason: e.message };
    }
  }

  state.totalProbeMs = Date.now() - t0;
  return state;
}
app.get('/api/librarian/state', async (req, res) => {
  try {
    const state = await probeLibrarianState();
    res.json({ ok: true, state });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});
app.get('/librarian', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'librarian.html'));
});

// ---------- LIVING LIBRARIAN — SSE FEED + AUX ENDPOINTS ------------------
// The /librarian page renders as a "living document": folders open/close
// based on contents, files animate moving between folders, health checks
// tick visibly. Backed by:
//   * GET /api/librarian/events  — Server-Sent Events; emits 'file-added',
//     'file-removed', 'snapshot' (every 5s), 'health' (drive probe every
//     60s), 'phase' (when STEM_QUEUE/.current changes).
//   * GET /api/librarian/stems-health — per-song stem completeness (6/6,
//     5/6, missing[]) so the Library view can flag incomplete renders.
//   * POST /api/librarian/enqueue-url — Librarian-side URL drop, writes a
//     .webloc into INCOMING_WEBLOC just like dragging a Chrome tab.
//
// fs.watch on Drive paths is known-flaky under heavy sync, so we ALSO
// send a full snapshot every 5s as a reconciliation safety net. Missed
// events get healed on the next snapshot tick.

const LIB_WATCH_FOLDERS = [
  { key: 'incoming',  dir: INCOMING_DIR,                                  match: f => f.endsWith('.webloc') },
  { key: 'queued',    dir: QUEUE_DIR,                                     match: f => f.endsWith('.json') && !f.startsWith('.') },
  { key: 'done',      dir: path.join(QUEUE_DIR, '_done'),                 match: f => f.endsWith('.json') },
  { key: 'failed',    dir: path.join(QUEUE_DIR, '_failed'),               match: f => f.endsWith('.json') },
  { key: 'stems',     dir: STEMS_DIR,                                     match: f => !f.startsWith('.'), isDir: true },
  { key: 'drums',     dir: DRUM_MACHINE_DIR,                              match: f => /\.m4a$/i.test(f) },
  { key: 'clips',     dir: CUSTOM_LOOPS_DIR,                              match: f => /\.m4a$/i.test(f) },
];

// SSE subscriber list. Each entry is the Express res object.
const librarianClients = new Set();
function librarianBroadcast(eventName, payload) {
  const line = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of librarianClients) {
    try { res.write(line); } catch (e) { /* socket closed; cleanup on next write */ }
  }
}

// Per-folder snapshot of filenames. fs.watch tells us SOMETHING changed
// but not what — we diff the new readdir against this snapshot to detect
// add/remove events.
//
// IMPORTANT — all folder probes use ASYNC fs (fsp.readdir) with a 1.5s
// Promise.race timeout, NEVER synchronous fs. These folders sit on Drive
// and a sync readdirSync wedges Node's event loop when Drive is slow,
// which freezes EVERY request including stems audio. This is the same
// rule documented in CLAUDE.md "no synchronous Drive reads in any hot
// endpoint" — reconcile counts as hot because it runs every 5s and on
// every fs.watch event. (Self-inflicted bug 2026-06-29 — caught before
// it reached a gig but the cost would have been silent dropouts.)
const librarianFolderSnapshot = {};
async function snapshotFolder(folder) {
  if (!folder || !folder.dir) return [];
  try {
    const entries = await Promise.race([
      fsp.readdir(folder.dir, { withFileTypes: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
    ]);
    return entries
      .filter(d => folder.isDir ? d.isDirectory() : d.isFile())
      .map(d => d.name)
      .filter(folder.match);
  } catch (e) {
    // ENOENT (folder missing) AND drive-stall both fall through to
    // "treat as empty for this tick". The next reconcile heals if the
    // folder reappears.
    return [];
  }
}

// Reconciliation tick. Reads every watched folder IN PARALLEL with a
// per-folder 1.5s budget, then diffs against the saved snapshot and
// emits add/remove events. A slow Drive on one folder can't block the
// others (parallel) and can't wedge the server (bounded timeout).
let _reconcileInFlight = false;
async function reconcileLibrarianFolders() {
  if (_reconcileInFlight) return;     // skip overlapping ticks
  _reconcileInFlight = true;
  try {
    const results = await Promise.all(LIB_WATCH_FOLDERS.map(folder =>
      snapshotFolder(folder).then(cur => ({ folder, cur }))
    ));
    for (const { folder, cur } of results) {
      const prev = librarianFolderSnapshot[folder.key] || [];
      const prevSet = new Set(prev);
      const curSet  = new Set(cur);
      for (const name of cur)  if (!prevSet.has(name)) librarianBroadcast('file-added',   { folder: folder.key, name, at: Date.now() });
      for (const name of prev) if (!curSet.has(name))  librarianBroadcast('file-removed', { folder: folder.key, name, at: Date.now() });
      librarianFolderSnapshot[folder.key] = cur;
    }
    // Also push a snapshot event so newly-connected SSE clients see
    // the full table without waiting for individual deltas.
    librarianBroadcast('snapshot', { folders: librarianFolderSnapshot, at: Date.now() });
  } catch (e) {
    /* per-folder timeouts already caught inside snapshotFolder; this
       is just a safety net for Promise.all weirdness. */
  } finally {
    _reconcileInFlight = false;
  }
}

// Seed snapshots ASYNCHRONOUSLY so boot is never blocked by Drive.
// Fire-and-forget; clients connecting before this finishes get an
// empty snapshot followed by per-folder updates as data arrives.
setImmediate(() => { reconcileLibrarianFolders().catch(() => {}); });

// ---- Stems-artifact reconciler --------------------------------------
// Emits 'artifact-created' when a source.wav or a stem *.m4a appears
// inside a STEMS/<song>/ folder. This is what powers the Librarian's
// "wav flow" (blue) and "m4a flow" (green) visualizations — the two
// key creation events in the pipeline:
//   • source.wav → webloc_watch just finished the YouTube download.
//   • *.m4a      → a stem file just arrived.
// Snapshot per song is a Set of artifact filenames; deltas broadcast.
const STEMS_ARTIFACT_NAMES = new Set([
  'source.wav', 'vocals.m4a', 'drums.m4a', 'bass.m4a',
  'guitar.m4a', 'piano.m4a',  'other.m4a', 'metadata.json',
]);
const stemsArtifactSnapshot = {};   // song → Set(artifact names present)
let _stemsArtifactSeeded = false;
let _artifactReconcileInFlight = false;
async function reconcileStemsArtifacts() {
  if (_artifactReconcileInFlight) return;
  _artifactReconcileInFlight = true;
  try {
    let songDirs;
    try {
      songDirs = await Promise.race([
        fsp.readdir(STEMS_DIR, { withFileTypes: true }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 2000)),
      ]);
    } catch (e) { return; }
    for (const d of songDirs) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const song = d.name;
      const songDir = path.join(STEMS_DIR, song);
      let files;
      try {
        files = await Promise.race([
          fsp.readdir(songDir),
          new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1200)),
        ]);
      } catch (e) { continue; }
      const cur = new Set();
      for (const f of files) if (STEMS_ARTIFACT_NAMES.has(f)) cur.add(f);
      const prev = stemsArtifactSnapshot[song] || new Set();
      // Only broadcast deltas AFTER the first seed pass — otherwise the
      // whole library floods the SSE channel on server boot.
      if (_stemsArtifactSeeded) {
        for (const name of cur) {
          if (!prev.has(name)) {
            const kind = name === 'source.wav'    ? 'source.wav'
                       : name === 'metadata.json' ? 'metadata.json'
                       : 'stem.m4a';
            librarianBroadcast('artifact-created', {
              kind, song, file: name, at: Date.now(),
            });
          }
        }
      }
      stemsArtifactSnapshot[song] = cur;
    }
    _stemsArtifactSeeded = true;
  } finally {
    _artifactReconcileInFlight = false;
  }
}
setImmediate(() => { reconcileStemsArtifacts().catch(() => {}); });
setInterval(() => { reconcileStemsArtifacts().catch(() => {}); }, 8000);

// fs.watch on each folder; debounce a quick reconcile after any event
// (Drive sync can fire many events for one logical change). fs.watch
// itself is async (callback-based) — only the readdir inside reconcile
// could have been the offender, and that's async now too.
let _libReconcileTimer = null;
function scheduleReconcile(delay = 250) {
  if (_libReconcileTimer) return;
  _libReconcileTimer = setTimeout(() => {
    _libReconcileTimer = null;
    reconcileLibrarianFolders().catch(() => {});
  }, delay);
}
for (const folder of LIB_WATCH_FOLDERS) {
  try {
    // mkdirSync is OK here — runs once at boot for missing folders,
    // typically a local path (Drive folders already exist).
    try { fs.mkdirSync(folder.dir, { recursive: true }); } catch (e) {}
    fs.watch(folder.dir, { persistent: false }, () => scheduleReconcile());
  } catch (e) {
    console.warn(`[librarian-watch] could not watch ${folder.dir}:`, e.message);
  }
}

// Background ticks:
//   * Reconcile every 5s as a safety net for missed fs.watch events on Drive.
//   * Drive health probe every 60s — emits a 'health' event the page uses
//     to tick a visible checkmark animation. Bill: "show a check mark
//     once a minute as it is being checked."
//   * Phase poll every 2s for STEM_QUEUE/.current (the active render).
setInterval(() => { reconcileLibrarianFolders().catch(() => {}); }, 5000);
let _lastQueuePhase = '';
let _phasePollInFlight = false;
setInterval(async () => {
  if (_phasePollInFlight) return;
  _phasePollInFlight = true;
  try {
    const cur = path.join(QUEUE_DIR, '.current');
    // Bounded async read — STEM_QUEUE sits on Drive. NEVER sync here.
    let raw = null;
    try {
      raw = await Promise.race([
        fsp.readFile(cur, 'utf8'),
        new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
      ]);
    } catch (e) { /* ENOENT or stall — treat as no current job */ }
    let payload = null;
    if (raw != null) {
      try { payload = JSON.parse(raw); } catch (e) { payload = { song: String(raw).trim() }; }
    }
    const key = payload ? JSON.stringify(payload) : '';
    if (key !== _lastQueuePhase) {
      _lastQueuePhase = key;
      librarianBroadcast('phase', { current: payload, at: Date.now() });
    }
  } catch (e) {}
  finally { _phasePollInFlight = false; }
}, 2000);

// =====================================================================
// SCHEDULED-TASK TRACKER — every time-driven background job registers
// itself here so the Librarian's living document can show countdown
// timers ("next drum precache in 47:12") and animate runs as they fire.
// The /api/librarian/timers endpoint returns the full table; SSE
// broadcasts 'task-fired' on each completion + 'timer-tick' once a
// second so countdowns animate smoothly client-side.
// =====================================================================
const scheduledTasks = {};
function registerTrackedInterval(name, intervalMs, fn, opts) {
  opts = opts || {};
  scheduledTasks[name] = {
    name,
    label: opts.label || name,
    folder: opts.folder || null,    // pipeline folder this task affects (for badge placement)
    intervalMs,
    lastRunAt: null,
    lastRunOk: null,
    lastRunMs: null,
    runCount: 0,
    nextRunAt: Date.now() + intervalMs,
    running: false,
  };
  const tick = async () => {
    const t = scheduledTasks[name];
    if (!t || t.running) return;
    t.running = true;
    const t0 = Date.now();
    let ok = true;
    try { await fn(); }
    catch (e) { ok = false; }
    const ms = Date.now() - t0;
    t.lastRunAt = Date.now();
    t.lastRunOk = ok;
    t.lastRunMs = ms;
    t.runCount += 1;
    t.nextRunAt = Date.now() + intervalMs;
    t.running = false;
    librarianBroadcast('task-fired', { name, ok, durationMs: ms, at: t.lastRunAt, nextRunAt: t.nextRunAt });
  };
  setInterval(tick, intervalMs);
  // Fire once shortly after boot so the countdown starts from a real
  // baseline instead of "never run yet".
  setTimeout(tick, (opts.initialDelayMs == null ? 1000 : opts.initialDelayMs));
}

// Drive health probe — bounded 1.5s stat, every 60s. Broadcasts both a
// 'health' event (the checkmark) and 'task-fired' via the tracker.
registerTrackedInterval('drive-health', 60 * 1000, async () => {
  const t0 = Date.now();
  let ok = false, latencyMs = null, error = null;
  try {
    const st = await Promise.race([
      fsp.stat(SIMPLE_STEM_ROOT),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
    ]);
    ok = !!(st && st.isDirectory());
    latencyMs = Date.now() - t0;
  } catch (e) { error = (e && e.message) || String(e); }
  _driveHealth = { ok, at: Date.now() };
  librarianBroadcast('health', { check: 'drive', ok, latencyMs, error, at: Date.now() });
  if (!ok) throw new Error(error || 'drive-stall');
}, { label: 'Drive availability', folder: null, initialDelayMs: 800 });

// 1Hz tick broadcaster so client countdowns animate. Light payload —
// only the current Date.now() — clients use their cached task table
// (refreshed via /api/librarian/timers) to draw bars + mm:ss labels.
setInterval(() => {
  librarianBroadcast('timer-tick', { now: Date.now() });
}, 1000);

app.get('/api/librarian/timers', (req, res) => {
  res.json({ ok: true, now: Date.now(), tasks: scheduledTasks });
});

app.get('/api/librarian/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders && res.flushHeaders();
  // Initial snapshot so the page can render full state without waiting
  // for the next reconciliation tick.
  res.write(`event: hello\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);
  res.write(`event: snapshot\ndata: ${JSON.stringify({
    folders: librarianFolderSnapshot,
    at: Date.now(),
  })}\n\n`);
  librarianClients.add(res);
  const keepalive = setInterval(() => {
    try { res.write(`: keepalive ${Date.now()}\n\n`); } catch (e) {}
  }, 25000);
  req.on('close', () => {
    clearInterval(keepalive);
    librarianClients.delete(res);
  });
});

// Per-song stem health. Walks STEMS/<base>/ counting which of the six
// expected stem files exist and are non-empty. Returns rows shaped:
//   { base, title, artist, bpm, key, stemsPresent, stemsTotal: 6,
//     missing: ['piano.m4a', ...], sizeBytes }
// The Library view in /librarian renders this list with a Stems Health
// column so Bill can spot incomplete renders.
const EXPECTED_STEMS = ['vocals.m4a','drums.m4a','bass.m4a','guitar.m4a','piano.m4a','other.m4a'];
// Cached stems-health snapshot. Refreshed in the background by
// recomputeStemsHealth() — never on the request hot path. ~350 songs
// × 7 stat calls = ~2500 Drive ops; doing that synchronously inside
// the request handler would wedge the event loop for several seconds
// when Drive is slow and break every concurrent stems audio fetch.
let _stemsHealthCache = { rows: [], computedAt: 0 };
let _stemsHealthInFlight = false;

async function recomputeStemsHealth() {
  if (_stemsHealthInFlight) return;
  _stemsHealthInFlight = true;
  const t0 = Date.now();
  const rows = [];
  try {
    let dirents;
    try {
      dirents = await Promise.race([
        fsp.readdir(STEMS_DIR, { withFileTypes: true }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 3000)),
      ]);
    } catch (e) { _stemsHealthInFlight = false; return; }
    const dirs = dirents.filter(d => d.isDirectory() && !d.name.startsWith('.'));
    // Bill 2026-12-27: at the park a stalled Drive made every stat time out, and a timeout was
    // counted as "missing". Now the local cache answers first, only a definite ENOENT counts as
    // missing, and a song's title/BPM/key are re-read from Drive at most once an hour.
    const prevByBase = new Map((_stemsHealthCache.rows || []).map(r => [r.base, r]));
    const refreshMeta = !_stemsHealthCache.metaAt || Date.now() - _stemsHealthCache.metaAt > 60 * 60 * 1000;
    // Walk songs in parallel batches so one slow folder doesn't gate
    // the whole list. 8-way concurrency is gentle on Drive.
    const queue = dirs.slice();
    async function worker() {
      while (queue.length) {
        const d = queue.shift();
        if (!d) break;
        const dir = path.join(STEMS_DIR, d.name);
        let present = 0;
        const missing = [];
        let totalSize = 0;
        let unverified = 0;   // Drive did not answer: not known to be missing
        await Promise.all(EXPECTED_STEMS.map(async s => {
          try {
            const ls = await fsp.stat(path.join(AUDIO_CACHE_STEMS, d.name, s));
            if (ls.isFile() && ls.size > 1024) { present++; totalSize += ls.size; return; }
          } catch (e) {}
          try {
            const st = await Promise.race([
              fsp.stat(path.join(dir, s)),
              new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
            ]);
            if (st.isFile() && st.size > 1024) { present++; totalSize += st.size; }
            else missing.push(s);
          } catch (e) {
            if (e && e.code === 'ENOENT') missing.push(s);
            else unverified++;
          }
        }));
        const prev = prevByBase.get(d.name);
        let title = '', artist = '', bpm = null, key = '', singer = '';
        if (prev && !refreshMeta) {
          ({ title, artist, bpm, key, singer } = prev);
        } else {
          try {
            const raw = await Promise.race([
              fsp.readFile(path.join(dir, 'metadata.json'), 'utf8'),
              new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 1500)),
            ]);
            const meta = JSON.parse(raw);
            title  = meta.title  || '';
            artist = meta.artist || '';
            bpm    = meta.bpm    || null;
            key    = meta.key    || '';
            singer = meta.singer_lead || '';
          } catch (e) {
            if (prev) ({ title, artist, bpm, key, singer } = prev);
          }
        }
        rows.push({
          base: d.name, title, artist, bpm, key, singer,
          stemsPresent: present, stemsTotal: EXPECTED_STEMS.length,
          missing, unverified, sizeBytes: totalSize,
        });
      }
    }
    await Promise.all(Array.from({ length: 8 }, () => worker()));
    rows.sort((a, b) => (a.title || a.base).localeCompare(b.title || b.base));
    _stemsHealthCache = { rows, computedAt: Date.now(), durationMs: Date.now() - t0, metaAt: refreshMeta ? Date.now() : _stemsHealthCache.metaAt };
    console.log(`[stems-health] recomputed ${rows.length} rows in ${_stemsHealthCache.durationMs}ms`);
  } catch (e) {
    console.warn('[stems-health] recompute failed:', e.message);
  } finally {
    _stemsHealthInFlight = false;
  }
}
// Compute at boot (delayed so audio precaches go first), then every
// 5 minutes. The Library view refreshes from the cache every 30s
// client-side; the cache itself refreshes every 5 min server-side.
// Gated too: on a cold Drive this walked 369 songs x 7 files, each hitting
// its own 1.5s timeout, and logged "recomputed 369 rows in 97662ms".
bootWhenDriveReady('stems-health', () => recomputeStemsHealth().catch(() => {}));
setInterval(() => { recomputeStemsHealth().catch(() => {}); }, 5 * 60 * 1000);

app.get('/api/librarian/stems-health', (req, res) => {
  // Cache-first read — never touches Drive on the request path. If
  // ?force=1 the operator can trigger a background recompute.
  if (req.query.force === '1') {
    setImmediate(() => { recomputeStemsHealth().catch(() => {}); });
  }
  res.json({
    ok: true,
    rows: _stemsHealthCache.rows,
    computedAt: _stemsHealthCache.computedAt,
    stale: Date.now() - _stemsHealthCache.computedAt > 10 * 60 * 1000,
  });
});

// Librarian-side URL drop. Writes a .webloc file into INCOMING_WEBLOC,
// which the watcher picks up the same as a Chrome drop.
app.post('/api/librarian/enqueue-url', express.json(), (req, res) => {
  const url = (req.body && req.body.url || '').toString().trim();
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).json({ ok: false, error: 'url must start with http(s)://' });
  }
  try { fs.mkdirSync(INCOMING_DIR, { recursive: true }); } catch (e) {}
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `librarian_${stamp}.webloc`;
  const file = path.join(INCOMING_DIR, name);
  // Minimal .webloc (Apple binary plist would be nicer; the watcher's
  // parser accepts a simple text fallback containing the URL).
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>URL</key><string>${url.replace(/&/g,'&amp;').replace(/</g,'&lt;')}</string></dict></plist>
`;
  try {
    fs.writeFileSync(file, body, 'utf8');
    res.json({ ok: true, file: name, queuedAt: Date.now() });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Full-library stem precache is the DEFAULT now. The portal pulls every
// m4a stem in STEMS/ into ~/.bt-cache/STEMS/ at boot and then again every
// hour. Result: any song plays instantly with no Drive fetch. Total
// footprint ~3 GB for ~180 songs (well under the 50 GB cache cap).
//
// The boot pass is async — it doesn't block the HTTP server; the server
// starts answering requests immediately and the cache fills in the
// background. The hourly tick picks up any newly-added songs and skips
// already-cached files cheaply (mtime+size check).
// Boot run fires immediately; the tracker handles the hourly cadence
// AND records lastRunAt/durationMs for the Librarian countdown badge.
bootWhenDriveReady('stem precache', () => precacheAllStemsM4a({ trigger: 'boot' }));
registerTrackedInterval('stem-precache', 60 * 60 * 1000,
  () => precacheAllStemsM4a({ trigger: 'hourly' }),
  { label: 'Stem precache', folder: 'stems', initialDelayMs: 60 * 60 * 1000 });

// Walk every CUSTOM_LOOPS/*.m4a into ~/.bt-cache/CUSTOM_LOOPS/ so play-clip
// actions fire instantly during a gig with no Drive latency. Clips are
// curated by the Clip Librarian (see clip_librarian/README.md); the App
// just needs them pre-warmed locally.
async function precacheAllCustomLoops() {
  if (!(await driveDirExists(CUSTOM_LOOPS_DIR))) return;
  const t0 = Date.now();
  let copied = 0, skipped = 0, failed = 0;
  try {
    const files = (await fsp.readdir(CUSTOM_LOOPS_DIR))
      .filter(f => /\.m4a$/i.test(f) && !f.startsWith('raw_'));
    if (files.length === 0) {
      console.log('[clip precache] nothing in CUSTOM_LOOPS/');
      return;
    }
    console.log(`[clip precache] starting — ${files.length} clip(s)`);
    await runWithConcurrency(files, 4, async (f) => {
      const src = path.join(CUSTOM_LOOPS_DIR, f);
      const dst = path.join(AUDIO_CACHE_CUSTOM_LOOPS, f);
      if (fs.existsSync(dst) && fs.statSync(dst).size > 0) { skipped++; return; }
      try { await ensureCachedAsync(src, dst); copied++; }
      catch (e) { failed++; }
    });
    console.log(`[clip precache] done — copied ${copied}, skipped ${skipped}, failed ${failed} (${Math.round((Date.now()-t0)/1000)}s)`);
  } catch (e) {
    console.warn('[clip precache] failed:', e.message);
  }
}
bootWhenDriveReady('clip precache', precacheAllCustomLoops);
registerTrackedInterval('clip-precache', 60 * 60 * 1000,
  precacheAllCustomLoops,
  { label: 'Clip precache', folder: 'clips', initialDelayMs: 60 * 60 * 1000 });

// Walk every DRUM_MACHINE/*.m4a into ~/.bt-cache/DRUM_MACHINE/ so
// /api/drum-machine/pick + /api/audio/drum-machine/:file fire instantly
// with NO Drive interaction. Same shape as precacheAllCustomLoops above.
// Without this, every song-load would trigger a sync readdir on Drive
// inside listDrumPatterns(), wedging the event loop offline and breaking
// stems for every song. (2026-06-28 gig postmortem.)
async function precacheAllDrumPatterns() {
  if (!(await driveDirExists(DRUM_MACHINE_DIR))) return;
  const t0 = Date.now();
  let copied = 0, skipped = 0, failed = 0;
  try {
    const files = (await fsp.readdir(DRUM_MACHINE_DIR))
      .filter(f => /\.m4a$/i.test(f));
    if (files.length === 0) {
      console.log('[drum precache] nothing in DRUM_MACHINE/');
      return;
    }
    console.log(`[drum precache] starting — ${files.length} pattern(s)`);
    await runWithConcurrency(files, 4, async (f) => {
      const src = path.join(DRUM_MACHINE_DIR, f);
      const dst = path.join(AUDIO_CACHE_DRUM, f);
      if (fs.existsSync(dst) && fs.statSync(dst).size > 0) { skipped++; return; }
      try { await ensureCachedAsync(src, dst); copied++; }
      catch (e) { failed++; }
    });
    refreshDrumPatternListFromCache();
    console.log(`[drum precache] done — copied ${copied}, skipped ${skipped}, failed ${failed} (${Math.round((Date.now()-t0)/1000)}s, ${drumPatternList.length} cached)`);
  } catch (e) {
    console.warn('[drum precache] failed:', e.message);
  }
}
bootWhenDriveReady('drum precache', precacheAllDrumPatterns);
registerTrackedInterval('drum-precache', 60 * 60 * 1000,
  precacheAllDrumPatterns,
  { label: 'Drum precache', folder: 'drums', initialDelayMs: 60 * 60 * 1000 });

// Backing-track precache — same pattern as drum patterns. Copies every
// m4a/mp3 from BACKING_TRACKS/ into ~/.bt-cache/BACKING_TRACKS/ so the
// player can toggle "stems ↔ backing" at a gig with no wifi. On success
// rebuilds the song-base→file assignment map.
async function precacheAllBackingTracks() {
  if (!(await driveDirExists(BACKING_TRACKS_DIR))) return;
  const t0 = Date.now();
  let copied = 0, skipped = 0, failed = 0;
  try {
    const files = (await fsp.readdir(BACKING_TRACKS_DIR))
      .filter(f => /\.(m4a|mp3)$/i.test(f));
    if (files.length === 0) {
      console.log('[backing precache] nothing in BACKING_TRACKS/');
      refreshBackingTrackListFromCache();
      rebuildBackingTrackAssignments();
      return;
    }
    console.log(`[backing precache] starting — ${files.length} track(s)`);
    await runWithConcurrency(files, 4, async (f) => {
      const src = path.join(BACKING_TRACKS_DIR, f);
      const dst = path.join(AUDIO_CACHE_BACKING, f);
      if (fs.existsSync(dst) && fs.statSync(dst).size > 0) { skipped++; return; }
      try { await ensureCachedAsync(src, dst); copied++; }
      catch (e) { failed++; }
    });
    refreshBackingTrackListFromCache();
    rebuildBackingTrackAssignments();
    console.log(`[backing precache] done — copied ${copied}, skipped ${skipped}, failed ${failed} (${Math.round((Date.now()-t0)/1000)}s, ${backingTrackList.length} cached, ${Object.keys(backingTrackAssignments).length} matched)`);
  } catch (e) {
    console.warn('[backing precache] failed:', e.message);
  }
}
bootWhenDriveReady('backing precache', precacheAllBackingTracks);
registerTrackedInterval('backing-precache', 60 * 60 * 1000,
  precacheAllBackingTracks,
  { label: 'Backing precache', folder: 'clips', initialDelayMs: 60 * 60 * 1000 });

// ── AUDIO_SOURCES: stereo source files (Bill 2026-08-28) ────────────────
// audio_watch.sh on the Librarian ingests dropped audio files: each becomes
// a fast-start stereo m4a in AUDIO_SOURCES/<base>.m4a on Drive (so Easy
// Performer on the iPad can import it) plus a queued stem render. The
// portal precaches them like clips and drums, serves them cache-first for
// the Librarian view's listen-check, and offers hard deletes with an
// explicit confirm handshake. Reads DEGRADE, deletes fail LOUD, per the
// no-internet mandate.
const AUDIO_SOURCES_DIR = `${SIMPLE_STEM_ROOT}/AUDIO_SOURCES`;
const AUDIO_CACHE_SOURCES = path.join(AUDIO_CACHE_DIR, 'AUDIO_SOURCES');

async function precacheAllAudioSources() {
  const t0 = Date.now();
  let copied = 0, skipped = 0, failed = 0;
  try {
    let files;
    try {
      files = (await withDriveBudget(fsp.readdir(AUDIO_SOURCES_DIR), DRIVE_OP_BUDGET_MS, 'audio-sources'))
        .filter(f => /\.m4a$/i.test(f));
    } catch (e) { return; }
    if (!files.length) return;
    await fsp.mkdir(AUDIO_CACHE_SOURCES, { recursive: true });
    console.log(`[audio-source precache] starting — ${files.length} file(s)`);
    await runWithConcurrency(files, 4, async (f) => {
      const dst = path.join(AUDIO_CACHE_SOURCES, f);
      try {
        const st = await fsp.stat(dst).catch(() => null);
        if (st && st.size > 0) { skipped++; return; }
        await ensureCachedAsync(path.join(AUDIO_SOURCES_DIR, f), dst);
        copied++;
      } catch (e) { failed++; }
    });
    console.log(`[audio-source precache] done — copied ${copied}, skipped ${skipped}, failed ${failed} (${Math.round((Date.now()-t0)/1000)}s)`);
  } catch (e) {
    console.warn('[audio-source precache] failed:', e.message);
  }
}
bootWhenDriveReady('audio-source precache', precacheAllAudioSources);
registerTrackedInterval('audio-source-precache', 60 * 60 * 1000,
  precacheAllAudioSources,
  { label: 'Audio sources', folder: 'stems', initialDelayMs: 60 * 60 * 1000 });

function safeSourceFile(name) {
  const f = path.basename(String(name || ''));
  if (!/\.m4a$/i.test(f) || f.startsWith('.')) return null;
  return f;
}

// List the stereo sources from the LOCAL cache (never Drive on a request),
// with a bounded Drive listing merged in so a file the cache has not pulled
// yet still appears (flagged uncached). Each row says whether the library
// already has a rendered stems folder for that base.
app.get('/api/audio-sources', async (req, res) => {
  try {
    const rows = new Map();
    try {
      for (const f of await fsp.readdir(AUDIO_CACHE_SOURCES)) {
        if (!/\.m4a$/i.test(f)) continue;
        const st = await fsp.stat(path.join(AUDIO_CACHE_SOURCES, f)).catch(() => null);
        rows.set(f, { file: f, base: f.replace(/\.m4a$/i, ''), sizeBytes: st ? st.size : 0, cached: true });
      }
    } catch (e) {}
    let driveTimeout = false;
    try {
      for (const f of await driveRace(fsp.readdir(AUDIO_SOURCES_DIR))) {
        if (!/\.m4a$/i.test(f) || rows.has(f)) continue;
        rows.set(f, { file: f, base: f.replace(/\.m4a$/i, ''), sizeBytes: 0, cached: false });
      }
    } catch (e) { if (isDriveTimeout(e)) driveTimeout = true; }
    const inLib = new Set(
      (libraryCache && libraryCache.data && libraryCache.data.songs || [])
        .map(s => s.folderName).filter(Boolean));
    const out = [...rows.values()].map(r => ({ ...r, inLibrary: inLib.has(r.base) }))
      .sort((a, b) => a.file.localeCompare(b.file));
    res.json({ ok: true, sources: out, driveTimeout });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Stream one stereo source, cache-first (same contract as stems).
app.get('/api/audio/source/:file', (req, res) => {
  const f = safeSourceFile(req.params.file);
  if (!f) return res.status(400).send('bad file');
  return sendCachedAudio(req, res, path.join(AUDIO_SOURCES_DIR, f), path.join(AUDIO_CACHE_SOURCES, f));
});

// A song's original stereo for the player's SOURCE pill (Bill 2026-11-01):
// STEMS/<base>/<base>_SOURCE.m4a (CONTRACTS F-9), else the older
// AUDIO_SOURCES/<base>.m4a. Cache-first like stems, from
// ~/.bt-cache/SONG_SOURCES/. The stem precache pass fills that folder for
// every song (Bill 2026-11-24: "Cache all SOURCE").
const AUDIO_CACHE_SONG_SOURCES = path.join(AUDIO_CACHE_DIR, 'SONG_SOURCES');
app.get('/api/audio/song-source/:base', async (req, res) => {
  const base = path.basename(String(req.params.base || ''));
  if (!base || base.startsWith('.') || base.includes('..')) return res.status(400).send('bad song');
  const file = `${base}_SOURCE.m4a`;
  const main = path.join(STEMS_DIR, base, file);
  const mainCache = path.join(AUDIO_CACHE_SONG_SOURCES, file);
  const alt = path.join(AUDIO_SOURCES_DIR, `${base}.m4a`);
  const altCache = path.join(AUDIO_CACHE_SOURCES, `${base}.m4a`);
  const cached = (p) => { try { const st = fs.statSync(p); return st.isFile() && st.size > 0; } catch (e) { return false; } };
  if (cached(mainCache)) return sendCachedAudio(req, res, main, mainCache);
  if (cached(altCache)) return sendCachedAudio(req, res, alt, altCache);
  let onDrive = false;
  try { onDrive = (await driveRace(fsp.stat(main), 3000)).isFile(); } catch (e) {}
  return onDrive ? sendCachedAudio(req, res, main, mainCache) : sendCachedAudio(req, res, alt, altCache);
});

// The song's MPL file (2026-11-17): STEMS/<base>/<base>_MPL.json, for the Performer's MPL DRUMS
// source. Drive first, on a short budget; every good read is copied to ~/.bt-cache so the same
// song still answers with no Drive at all (the offline contract). 404 = the song has no MPL yet.
app.get('/api/song/:base/mpl', async (req, res) => {
  const base = path.basename(String(req.params.base || ''));
  if (!base || base.startsWith('.') || base.includes('..')) return res.status(400).json({ error: 'bad song' });
  const file = `${base}_MPL.json`;
  const main = path.join(STEMS_DIR, base, file), cache = path.join(AUDIO_CACHE_STEMS, base, file);
  let txt = null, from = '', missing = false;
  try { txt = await driveRace(fsp.readFile(main, 'utf8'), 5000); from = 'drive'; } catch (e) { missing = !!(e && e.code === 'ENOENT'); }
  if (txt != null) {
    fsp.mkdir(path.dirname(cache), { recursive: true }).then(() => fsp.writeFile(cache, txt)).catch(() => {});
  } else {
    try { txt = await fsp.readFile(cache, 'utf8'); from = 'cache'; } catch (e) {}
  }
  // 404 = the song has no MPL file; 503 = Drive has not handed it over yet (the Performer asks again)
  if (txt == null) return res.status(missing ? 404 : 503).json({ error: missing ? 'no MPL file for this song' : 'Drive did not answer in time' });
  let bank;
  try { bank = JSON.parse(txt); } catch (e) { return res.status(500).json({ error: 'the MPL file is not valid JSON' }); }
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, from, bank });
});

// One stem's exact transcription (Bill 2026-11-23): STEMS/<base>/<stem>_MPL.json, written by stemscribe.py
// for each of the six stems and the six kit pieces (every note where it was found, no loops), so the
// Performer can play it against the stem's audio. Drive first, on a short budget; a good read is copied
// to ~/.bt-cache so the same song still answers with no Drive (the cache copy answers first and is
// refreshed from Drive behind the reply). 404 = that stem has no transcription.
const MPL_STEM_NAMES = new Set(['vocals', 'bass', 'guitar', 'piano', 'other', 'kick', 'snare', 'hihat', 'toms', 'cymbals', 'percussion']);
app.get('/api/song/:base/mpl/:stem', async (req, res) => {
  const base = path.basename(String(req.params.base || '')), stem = String(req.params.stem || '');
  if (!base || base.startsWith('.') || base.includes('..') || !MPL_STEM_NAMES.has(stem)) return res.status(400).json({ error: 'bad song or stem' });
  const file = `${stem}_MPL.json`;
  const main = path.join(STEMS_DIR, base, file), cache = path.join(AUDIO_CACHE_STEMS, base, file);
  let txt = null, from = '', missing = false;
  try { txt = await fsp.readFile(cache, 'utf8'); from = 'cache'; } catch (e) {}
  if (txt != null) {                                         // answer from the cache now; pick up a newer Drive copy for the next time
    const had = txt;
    driveRace(fsp.readFile(main, 'utf8'), 5000).then(t => { if (t && t !== had) return fsp.writeFile(cache, t); }).catch(() => {});
  } else {
    try { txt = await driveRace(fsp.readFile(main, 'utf8'), 5000); from = 'drive'; } catch (e) { missing = !!(e && e.code === 'ENOENT'); }
    if (txt != null) fsp.mkdir(path.dirname(cache), { recursive: true }).then(() => fsp.writeFile(cache, txt)).catch(() => {});
  }
  if (txt == null) return res.status(missing ? 404 : 503).json({ error: missing ? 'no transcription for this stem' : 'Drive did not answer in time' });
  let bank;
  try { bank = JSON.parse(txt); } catch (e) { return res.status(500).json({ error: 'the transcription file is not valid JSON' }); }
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, from, bank });
});

// Save rows edited in the Performer's MPL Player panel (Bill 2026-11-23). Body: { rows: [{ name, src }] }.
// Only the `src` of the named rows changes (and the matching `text` lines); everything else in the
// file stays as it is. The first save of a song keeps the file as it was in <base>_MPL.orig.json.
// Drive is written first, through a temp file and a rename (an online-only Drive file cannot be
// overwritten in place), then the gig cache copy. Nothing is written when Drive does not answer.
app.put('/api/song/:base/mpl', express.json({ limit: '2mb' }), async (req, res) => {
  const base = path.basename(String(req.params.base || ''));
  if (!base || base.startsWith('.') || base.includes('..')) return res.status(400).json({ error: 'bad song' });
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows.filter(x => x && typeof x.name === 'string' && typeof x.src === 'string') : [];
  if (!rows.length || rows.length > 400 || rows.some(x => !x.src.trim() || x.src.length > 20000)) {
    return res.status(400).json({ error: 'rows must be [{ name, src }] with MPL in every src' });
  }
  const file = `${base}_MPL.json`, dir = path.join(STEMS_DIR, base);
  const main = path.join(dir, file), cache = path.join(AUDIO_CACHE_STEMS, base, file), orig = path.join(dir, `${base}_MPL.orig.json`);
  let txt = null;
  try { txt = await driveRace(fsp.readFile(main, 'utf8'), 8000); }
  catch (e) { return res.status(e && e.code === 'ENOENT' ? 404 : 503).json({ error: e && e.code === 'ENOENT' ? 'no MPL file for this song' : 'Drive did not answer in time — nothing was saved' }); }
  let bank;
  try { bank = JSON.parse(txt); } catch (e) { return res.status(500).json({ error: 'the MPL file is not valid JSON' }); }
  const slots = Array.isArray(bank.slots) ? bank.slots : [];
  const lineOf = (x) => `${x.name}=${x.src};`;
  const textInStep = Array.isArray(bank.text) && bank.text.length === slots.length && slots.every((x, i) => bank.text[i] === lineOf(x));
  const byName = new Map(slots.map((x, i) => [String((x && x.name) || '').toLowerCase(), i]));
  const now = new Date().toISOString(), changed = [];
  for (const x of rows) {
    const i = byName.get(x.name.toLowerCase());
    if (i == null) return res.status(400).json({ error: `no row named "${x.name}" in this song` });
    if (slots[i].src !== x.src) { slots[i].src = x.src; slots[i].edited_at = now; changed.push(slots[i].name); }
  }
  if (!changed.length) return res.json({ ok: true, changed: [] });
  if (textInStep) bank.text = slots.map(lineOf);
  bank.edited_at = now;
  const out = JSON.stringify(bank, null, 1) + '\n';
  let keptOriginal = false;
  try {
    let haveOrig = true;
    try { await driveRace(fsp.access(orig), 5000); } catch (e) { if (e && e.code === 'ENOENT') haveOrig = false; else throw e; }
    if (!haveOrig) { await driveRace(fsp.writeFile(orig, txt), 10000); keptOriginal = true; }
    const tmp = main + '.tmp';
    await driveRace(fsp.writeFile(tmp, out).then(() => fsp.rename(tmp, main)), 12000);
  } catch (e) {
    return res.status(503).json({ error: 'could not write the song file on Drive (' + ((e && e.message) || e) + ') — nothing was saved' });
  }
  try { await fsp.mkdir(path.dirname(cache), { recursive: true }); await fsp.writeFile(cache, out); } catch (e) {}
  try { logActivity('info', 'midi', `MPL saved for ${base}: ${changed.join(', ')}`); } catch (e) {}
  res.json({ ok: true, changed, edited_at: now, original: path.basename(orig), keptOriginal });
});

// The catalog as MPL (2026-11-17): one entry per song for the MIDI console's song list — title, drum grade
// and the song's top row. Read from the local copies in ~/.bt-cache (every song's MPL file is kept there),
// so it answers with no Drive; parsed again only when a file there changes.
let mplSongIndex = { sig: null, songs: [] };
app.get('/api/mpl/songs', async (req, res) => {
  try {
    const dirs = await fsp.readdir(AUDIO_CACHE_STEMS).catch(() => []);
    const files = [];
    await Promise.all(dirs.map(async (d) => {
      if (d.startsWith('.')) return;
      const f = path.join(AUDIO_CACHE_STEMS, d, d + '_MPL.json');
      try { const st = await fsp.stat(f); files.push({ d, f, m: st.mtimeMs, s: st.size }); } catch (e) {}
    }));
    files.sort((a, b) => (a.d < b.d ? -1 : 1));
    const sig = files.map(x => x.d + ':' + x.m + ':' + x.s).join('|');
    if (sig !== mplSongIndex.sig) {
      const songs = [];
      for (const x of files) {
        try {
          const b = JSON.parse(await fsp.readFile(x.f, 'utf8'));
          const row = (b.slots || [])[0] || {}, g = b.grade || row.grade || {};
          songs.push({ folder: x.d, title: String(b.song || b.name || x.d), artist: String(b.artist || ''), version: +b.version || 1,
                       letter: String(g.letter || '-'), pct: g.pct == null ? null : +g.pct, rows: (b.slots || []).length, bpm: +b.bpm || 0, key: String(b.key || ''),
                       name: String(row.name || ''), src: +b.version >= 2 ? String(row.src || '').slice(0, 400) : '' });
        } catch (e) {}
      }
      mplSongIndex = { sig, songs };
    }
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, songs: mplSongIndex.songs });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// HARD delete one stereo source file (Bill chose hard delete + confirm).
// The confirm handshake: the body must repeat the exact filename. Drive
// unlink is budgeted and fails LOUD; on failure nothing local is touched,
// so a retry sees a consistent world.
app.delete('/api/audio-sources/:file', async (req, res) => {
  const f = safeSourceFile(req.params.file);
  if (!f) return res.status(400).json({ error: 'bad file' });
  if (!req.body || req.body.confirm !== f) {
    return res.status(428).json({ error: 'confirm required: resend with body {"confirm":"' + f + '"}' });
  }
  try {
    await withDriveBudget(fsp.rm(path.join(AUDIO_SOURCES_DIR, f), { force: true }), 8000, 'rm-source');
  } catch (e) {
    return res.status(503).json({ error: 'Drive did not answer — nothing was deleted. Try again when Drive is up.' });
  }
  try { fs.rmSync(path.join(AUDIO_CACHE_SOURCES, f), { force: true }); } catch (e) {}
  logActivity('warn', 'library', `audio source deleted: ${f}`);
  res.json({ ok: true, deleted: f });
});

// HARD delete a whole song: the STEMS folder on Drive, its stereo source
// file if one exists, and every local cache copy. Requires the confirm
// handshake (body.confirm === base). Order matters for consistency:
// Drive first and LOUD on failure, local cleanup only after Drive
// succeeded, library caches scrubbed last so no surface dangles.
//
// Downstream tolerance (verified): setlist playback skips a missing
// song_base with a console warning; the catalogwatch fswatch on STEMS/
// sees the removal and rebuilds CATALOG.json on the Librarian within
// seconds, so both machines converge without manual steps.
// Hard delete of one song folder + its caches (shared by DELETE
// /api/song/:base and the Prune page, 2026-11-01). Throws on a Drive stall
// so the caller can say the song was NOT fully deleted.
async function hardDeleteSong(s) {
  await withDriveBudget(fsp.rm(s.dir, { recursive: true, force: true }), 20000, 'rm-song');
  await withDriveBudget(fsp.rm(path.join(AUDIO_SOURCES_DIR, s.b + '.m4a'), { force: true }), 8000, 'rm-song-source');
  try { fs.rmSync(path.join(AUDIO_CACHE_STEMS, s.b), { recursive: true, force: true }); } catch (e) {}
  try { fs.rmSync(path.join(AUDIO_CACHE_SOURCES, s.b + '.m4a'), { force: true }); } catch (e) {}
  try { fs.rmSync(path.join(AUDIO_CACHE_SONG_SOURCES, s.b + '_SOURCE.m4a'), { force: true }); } catch (e) {}
  try { fs.rmSync(path.join(AUDIO_CACHE_LOOPSESS, s.b), { recursive: true, force: true }); } catch (e) {}
  recentSongDeletes.set(s.b, Date.now());   // a stale CATALOG.json must not bring the row back
  cfgDrop(s.b);                             // and its queued local edits have nothing to go to
  if (libraryCache && libraryCache.data && Array.isArray(libraryCache.data.songs)) {
    libraryCache.data.songs = libraryCache.data.songs.filter(x => x.folderName !== s.b);
    try { fs.writeFileSync(LIBRARY_CACHE_FILE, JSON.stringify(libraryCache)); } catch (e) {}
  }
  _stemsHealthCache.rows = (_stemsHealthCache.rows || []).filter(r => r.base !== s.b);
}

app.delete('/api/song/:base', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  if (!req.body || req.body.confirm !== s.b) {
    return res.status(428).json({ error: 'confirm required: resend with body {"confirm":"' + s.b + '"}' });
  }
  let onDrive;
  try {
    onDrive = await withDriveBudget(fsp.access(s.dir).then(() => true, () => false), 3000, 'stat-song');
  } catch (e) {
    return res.status(503).json({ error: 'Drive did not answer — nothing was deleted. Try again when Drive is up.' });
  }
  const hasRow = !!(libraryCache && libraryCache.data && Array.isArray(libraryCache.data.songs) &&
                    libraryCache.data.songs.some(x => x.type === 'stems' && x.folderName === s.b));
  if (!onDrive && !hasRow) return res.status(404).json({ error: 'nothing to delete: no such song' });
  try {
    await hardDeleteSong(s);
  } catch (e) {
    return res.status(503).json({ error: 'Drive did not answer — the song was NOT fully deleted. Try again when Drive is up.' });
  }
  setImmediate(() => { recomputeStemsHealth().catch(() => {}); });
  logActivity('warn', 'library', `song deleted: ${s.b} (stems + source + caches)`);
  res.json({ ok: true, deleted: s.b, ghostRowCleared: !onDrive });
});

// ── Rename a song from the player's title (Bill 2026-12-17) ──────────────
// POST /api/song/:base/rename  { title, artist }
// The folder becomes <Title>_<Artist> (spaces → underscores). Text is checked here as well as in the
// page: letters, digits, single spaces and hyphens only, so no slash, backslash, colon, asterisk, quote,
// question mark, angle bracket, pipe, dot or control character can reach a file name. The rename never
// merges: a folder that already exists is refused. Every step is journaled; if one fails the earlier
// steps are undone. Renamed: the STEMS folder, its <old>_* files (_SOURCE.m4a, _MPL.json, _MPL.mid),
// AUDIO_SOURCES/<old>.m4a and the .bt-cache copies. Re-pointed: GIGS and SETLISTS entries, GRADES.json,
// the drum spiral's favorites and "f" in DRUM_PATTERNS.json. metadata.json gets the new title and artist.
const SONG_NAME_PART = /^[\p{L}\p{N}](?:[\p{L}\p{N} -]*[\p{L}\p{N}])?$/u;
function songNamePart(raw, label) {
  if (typeof raw !== 'string') return { error: label + ' must be text' };
  const v = raw.normalize('NFC').replace(/ {2,}/g, ' ').trim();
  if (!v) return { error: label + ' is empty' };
  if (v.length > 80) return { error: label + ' is longer than 80 characters' };
  if (!SONG_NAME_PART.test(v)) {
    const bad = [...new Set(v.match(/[^\p{L}\p{N} -]/gu) || [])].map(c => (/[\u0000-\u001f\u007f-\u009f]/.test(c) ? 'a control character' : '"' + c + '"'));
    return { error: label + ': only letters, digits, spaces and hyphens are allowed' + (bad.length ? ' (not ' + bad.join(', ') + ')' : ' (no leading or trailing hyphen)') };
  }
  return { v };
}
let songRenameBusy = false;
app.post('/api/song/:base/rename', express.json(), async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s || s.b !== req.params.base || s.b.startsWith('.') || s.b.startsWith('_')) return res.status(400).json({ error: 'bad song id' });
  const t = songNamePart(req.body && req.body.title, 'Title'), a = songNamePart(req.body && req.body.artist, 'Artist');
  if (t.error) return res.status(400).json({ error: t.error, field: 'title' });
  if (a.error) return res.status(400).json({ error: a.error, field: 'artist' });
  const nb = (t.v + '_' + a.v).replace(/ /g, '_');
  if (nb.length > 170 || !/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(nb)) return res.status(400).json({ error: 'The combined name is too long or not valid (170 characters at most)' });
  if (songRenameBusy) return res.status(409).json({ error: 'another rename is still running' });
  songRenameBusy = true;
  const undo = [];       // functions that put one step back, newest last
  const old = s.b, newDir = path.join(STEMS_DIR, nb);
  try {
    let names;
    try { names = await driveRace(fsp.readdir(STEMS_DIR), 15000); }
    catch (e) { return res.status(503).json({ error: 'Drive did not answer, nothing was changed. Try again when Drive is up.' }); }
    if (!names.includes(old)) return res.status(404).json({ error: 'no such song' });
    const sameFolder = nb === old;
    if (!sameFolder && names.some(n => n !== old && n.toLowerCase() === nb.toLowerCase())) return res.status(409).json({ error: 'A song folder named ' + nb + ' already exists. Nothing was changed.' });
    const mp = path.join(sameFolder ? s.dir : newDir, 'metadata.json');
    const srcExists = await fsp.access(path.join(AUDIO_SOURCES_DIR, old + '.m4a')).then(() => true, () => false);
    if (!sameFolder && srcExists && await fsp.access(path.join(AUDIO_SOURCES_DIR, nb + '.m4a')).then(() => true, () => false)) return res.status(409).json({ error: 'An audio source named ' + nb + '.m4a already exists. Nothing was changed.' });
    let metaOld = null;
    try { metaOld = await driveRace(fsp.readFile(path.join(s.dir, 'metadata.json'), 'utf8'), 5000); JSON.parse(metaOld); }
    catch (e) { return res.status(e && e.code === 'ENOENT' ? 404 : 503).json({ error: 'The song\'s metadata.json could not be read, nothing was changed.' }); }
    let repointed = 0;
    try {
      if (!sameFolder) {
        await withDriveBudget(fsp.rename(s.dir, newDir), 20000, 'rename-song');
        undo.push(() => fsp.rename(newDir, s.dir));
        for (const f of await driveRace(fsp.readdir(newDir), 10000)) {
          if (!f.startsWith(old + '_')) continue;
          const to = nb + f.slice(old.length);
          await withDriveBudget(fsp.rename(path.join(newDir, f), path.join(newDir, to)), 10000, 'rename-file');
          undo.push(() => fsp.rename(path.join(newDir, to), path.join(newDir, f)));
        }
        if (srcExists) {
          await withDriveBudget(fsp.rename(path.join(AUDIO_SOURCES_DIR, old + '.m4a'), path.join(AUDIO_SOURCES_DIR, nb + '.m4a')), 10000, 'rename-source');
          undo.push(() => fsp.rename(path.join(AUDIO_SOURCES_DIR, nb + '.m4a'), path.join(AUDIO_SOURCES_DIR, old + '.m4a')));
        }
      }
      const meta = JSON.parse(metaOld);
      meta.title = t.v; meta.artist = a.v;
      await driveRace(fsp.writeFile(mp, JSON.stringify(meta, null, 2) + '\n'), 8000);
      undo.push(() => fsp.writeFile(mp, metaOld));
      const metaWas = JSON.parse(metaOld);
      cfgRename(old, sameFolder ? old : nb, t.v, a.v);   // its queued local edits follow the song
      undo.push(() => cfgRename(sameFolder ? old : nb, old, metaWas.title, metaWas.artist));
      if (!sameFolder) {
        repointed = await pruneRepoint(old, nb);
        undo.push(() => pruneRepoint(nb, old));
        if (grades.songs && grades.songs[old]) {
          const prev = grades.songs[old];
          grades.songs[nb] = prev; delete grades.songs[old]; grades.updated_at = new Date().toISOString(); gradesEdited = true; gradesPersist();
          undo.push(() => { grades.songs[old] = prev; delete grades.songs[nb]; grades.updated_at = new Date().toISOString(); gradesPersist(); });
        }
        await drumVotesLoad();
        if (drumFavs.some(x => x.f === old)) {
          const before = drumFavs;
          drumFavs = drumFavs.map(x => (x.f === old ? { ...x, f: nb } : x));
          await drumVotesStore();
          undo.push(() => { drumFavs = before; return drumVotesStore(); });
        }
      }
    } catch (e) {
      const failed = [];
      for (const u of undo.reverse()) { try { await u(); } catch (e2) { failed.push(e2.message); } }
      logActivity('error', 'library', `rename ${old} → ${nb} failed (${e.message}); ${failed.length ? 'UNDO INCOMPLETE: ' + failed.join('; ') : 'everything put back'}`);
      return res.status(503).json({ error: 'The rename failed (' + e.message + '); ' + (failed.length ? 'some steps could NOT be undone: ' + failed.join('; ') : 'everything was put back as it was') + '.' });
    }
    // Best-effort, after the point of no return: derived data and the in-memory library.
    if (!sameFolder) {
      const soft = async (fn) => { try { await fn(); } catch (e) {} };
      await soft(() => fsp.rename(path.join(AUDIO_CACHE_STEMS, old), path.join(AUDIO_CACHE_STEMS, nb)));
      await soft(() => fsp.rename(path.join(AUDIO_CACHE_SOURCES, old + '.m4a'), path.join(AUDIO_CACHE_SOURCES, nb + '.m4a')));
      await soft(() => fsp.rename(path.join(AUDIO_CACHE_SONG_SOURCES, old + '_SOURCE.m4a'), path.join(AUDIO_CACHE_SONG_SOURCES, nb + '_SOURCE.m4a')));
      await soft(() => fsp.rename(path.join(AUDIO_CACHE_LOOPSESS, old), path.join(AUDIO_CACHE_LOOPSESS, nb)));
      await soft(async () => {
        const raw = await driveRace(fsp.readFile(DRUM_PATTERNS_PATH, 'utf8'), 8000);
        const needle = '"f":"' + old + '"';
        if (!raw.includes(needle)) return;
        await driveRace(fsp.writeFile(DRUM_PATTERNS_PATH + '.tmp', raw.split(needle).join('"f":"' + nb + '"')), 8000);
        await driveRace(fsp.rename(DRUM_PATTERNS_PATH + '.tmp', DRUM_PATTERNS_PATH), 8000);
      });
      recentSongDeletes.set(old, Date.now());   // a stale CATALOG.json must not bring the old row back
      _stemsHealthCache.rows = (_stemsHealthCache.rows || []).map(r => (r.base === old ? { ...r, base: nb } : r));
    }
    if (libraryCache && libraryCache.data && Array.isArray(libraryCache.data.songs)) {
      for (const x of libraryCache.data.songs) {
        if (x.folderName === old) { x.folderName = nb; x.id = 'stem-' + nb; x.title = t.v; x.artist = a.v; }
      }
      try { fs.writeFileSync(LIBRARY_CACHE_FILE, JSON.stringify(libraryCache)); } catch (e) {}
    }
    logActivity('info', 'library', `song renamed: ${old} → ${nb} (${repointed} setlist/gig entries re-pointed)`);
    res.json({ ok: true, old, base: nb, title: t.v, artist: a.v, repointed });
  } finally { songRenameBusy = false; }
});

// ── Prune the library (Bill 2026-11-01) ──────────────────────────────────
// public/prune.html: one page to thin the library fast.
//   GET  /api/prune/candidates → duplicate-version groups (with a suggested
//        keeper), live tracks, and rarely played songs (≤ 1 play), each with
//        the setlists/gigs that use it.
//   POST /api/prune/apply      → merges each duplicate group into its keeper
//        and hard-deletes the rest (Bill chose delete-for-good; Drive keeps
//        its trash for 30 days). Body: { merges: [{keep, remove: [...]}],
//        remove: [...], confirm: <total songs deleted> }.
// Merging a removed version into the keeper: play counts add up, last
// played = the latest, favorite/tags carry over, lyrics text is copied when
// the keeper has none, and setlist/gig entries are re-pointed at the keeper.
// Timed data (markers, automation, timed lyrics) is copied only when both
// folders hold the same YouTube video — another recording's timings would
// land in the wrong places.
const PRUNE_STOP = new Set(('the a an of and official music video audio lyrics lyric hd hq remastered ' +
  'remaster version feat ft with by 4k mv full album edit radio single mono stereo band group visualizer').split(' '));
function pruneTokens(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter(w => w && !PRUNE_STOP.has(w) && !/^(19|20)\d\d$/.test(w));
}
function pruneVideoId(u) {
  const m = String(u || '').match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}
function pruneHasLyrics(m) {
  return !!((m.lyrics && String(m.lyrics).trim()) || (Array.isArray(m.lyrics_chunks) && m.lyrics_chunks.length));
}
function pruneHasMarkers(m) {
  return (Array.isArray(m.automation) && m.automation.length > 0) || (Array.isArray(m.sections) && m.sections.length > 0);
}

// song_base → ["Gig › Setlist", "Setlist title", …] from GIGS/ and SETLISTS/.
async function pruneReferences() {
  const refs = new Map();
  const add = (base, where) => {
    if (!base) return;
    if (!refs.has(base)) refs.set(base, new Set());
    refs.get(base).add(where);
  };
  for (const [dir, kind] of [[GIGS_DIR, 'gig'], [SETLISTS_DIR, 'setlist']]) {
    let files = [];
    try { files = (await driveRace(fsp.readdir(dir))).filter(f => f.endsWith('.json') && f !== 'registry.json'); } catch (e) { continue; }
    for (const f of files) {
      let j;
      try { j = JSON.parse(await driveRace(fsp.readFile(path.join(dir, f), 'utf8'))); } catch (e) { continue; }
      const fileName = f.replace(/\.json$/, '');
      // Gig files hold setlists[].songs[]; setlist files hold songs[]. Any
      // object with a title and a songs list names the place a song is used.
      const walk = (o, label) => {
        if (Array.isArray(o)) return o.forEach(x => walk(x, label));
        if (!o || typeof o !== 'object') return;
        if (typeof o.song_base === 'string') add(o.song_base, label || fileName);
        const here = (typeof o.title === 'string' && Array.isArray(o.songs))
          ? (label ? `${label} › ${o.title}` : o.title) : label;
        for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v, here);
      };
      walk(j, kind === 'gig' ? ((j && j.title) || fileName) : '');
    }
  }
  return refs;
}

// Re-point every song_base === from → to in GIGS/*.json and SETLISTS/*.json
// (dropping a duplicate entry if the setlist already had the keeper).
async function pruneRepoint(from, to) {
  let changed = 0;
  for (const dir of [GIGS_DIR, SETLISTS_DIR]) {
    let files = [];
    try { files = (await driveRace(fsp.readdir(dir))).filter(f => f.endsWith('.json')); } catch (e) { continue; }
    for (const f of files) {
      const p = path.join(dir, f);
      let raw;
      try { raw = await driveRace(fsp.readFile(p, 'utf8')); } catch (e) { continue; }
      if (!raw.includes(`"${from}"`)) continue;
      let j;
      try { j = JSON.parse(raw); } catch (e) { continue; }
      const fix = (o) => {
        if (Array.isArray(o)) {
          o.forEach(fix);
          // A list of song entries that now names the keeper twice: keep the first.
          if (o.some(x => x && x.song_base === to)) {
            let seen = false;
            for (let i = 0; i < o.length; i++) {
              if (o[i] && o[i].song_base === to) { if (seen) { o.splice(i, 1); i--; } else seen = true; }
            }
          }
          return;
        }
        if (!o || typeof o !== 'object') return;
        if (o.song_base === from) { o.song_base = to; changed++; }
        Object.values(o).forEach(v => { if (v && typeof v === 'object') fix(v); });
      };
      fix(j);
      await driveRace(fsp.writeFile(p, JSON.stringify(j, null, 2) + '\n'), 5000);
    }
  }
  return changed;
}

app.get('/api/prune/candidates', async (req, res) => {
  try {
    const rare = Math.max(0, parseInt(req.query.maxPlays, 10) || 1);
    let folders;
    try {
      folders = (await driveRace(fsp.readdir(STEMS_DIR, { withFileTypes: true }), 15000))
        .filter(d => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_')).map(d => d.name);
    } catch (e) {
      return res.status(503).json({ ok: false, error: 'Drive did not answer — try again in a moment.' });
    }
    const songs = (await runWithConcurrency(folders, 8, async (b) => {
      const m = await readMetaBounded(path.join(STEMS_DIR, b, 'metadata.json')).catch(() => null);
      if (!m) return null;
      return {
        base: b, title: m.title || b, artist: m.artist || '', version: m.version || '',
        youtube_title: m.youtube_title || '', source_url: m.source_url || '', videoId: pruneVideoId(m.source_url),
        clip: (typeof m.clip_start_sec === 'number') ? [m.clip_start_sec, m.clip_end_sec] : null,
        duration: m.duration_sec || null, play_count: m.play_count | 0, last_played_at: m.last_played_at || null,
        favorite: !!m.favorite, lyrics: pruneHasLyrics(m), markers: pruneHasMarkers(m),
      };
    })).filter(x => x && !x.error);
    const refs = await pruneReferences();
    songs.forEach(x => { x.usedIn = [...(refs.get(x.base) || [])]; });

    // Group duplicates: same video (but not different chapters of one
    // video), same title + a shared artist word, or the same words overall.
    const parent = songs.map((_, i) => i);
    const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const why = new Map();
    const join = (a, b, reason) => {
      const ra = find(a), rb = find(b);
      if (ra === rb) return;
      parent[ra] = rb;
      why.set(rb, new Set([...(why.get(rb) || []), ...(why.get(ra) || []), reason]));
    };
    const bucket = (keyFn) => {
      const m = new Map();
      songs.forEach((x, i) => { const k = keyFn(x); if (!k) return; if (!m.has(k)) m.set(k, []); m.get(k).push(i); });
      return [...m.values()].filter(v => v.length > 1);
    };
    const sameClip = (a, b) => JSON.stringify(a.clip) === JSON.stringify(b.clip);
    for (const v of bucket(x => x.videoId)) for (const a of v) for (const b of v) if (a < b && sameClip(songs[a], songs[b])) join(a, b, 'same YouTube video');
    for (const v of bucket(x => pruneTokens(x.title).join(' '))) {
      for (const a of v) for (const b of v) {
        if (a >= b) continue;
        const aa = new Set(pruneTokens(songs[a].artist));
        if (pruneTokens(songs[b].artist).some(w => aa.has(w))) join(a, b, 'same title and artist');
      }
    }
    for (const v of bucket(x => { const t = [...new Set([...pruneTokens(x.title), ...pruneTokens(x.artist)])].sort(); return t.length > 1 ? t.join(' ') : null; })) {
      for (const b of v.slice(1)) join(v[0], b, 'same words');
    }
    const groupsMap = new Map();
    songs.forEach((x, i) => { const r = find(i); if (!groupsMap.has(r)) groupsMap.set(r, []); groupsMap.get(r).push(x); });
    const rank = (x) => [x.play_count, x.usedIn.length > 0 ? 1 : 0, x.lyrics ? 1 : 0, x.markers ? 1 : 0,
                         x.version === 'live' ? 0 : 1, x.favorite ? 1 : 0, -x.base.length];
    const better = (a, b) => { const ra = rank(a), rb = rank(b); for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i]; return false; };
    const duplicates = [...groupsMap.entries()].filter(([, v]) => v.length > 1).map(([r, v]) => {
      const keep = v.reduce((best, x) => (better(x, best) ? x : best), v[0]);
      return { reason: [...(why.get(r) || [])].join(', '), keep: keep.base, songs: v.sort((a, b) => b.play_count - a.play_count) };
    }).sort((a, b) => a.songs[0].title.localeCompare(b.songs[0].title));

    const isLive = x => x.version === 'live' || /\blive\b/i.test(`${x.title} ${x.youtube_title}`);
    res.json({
      ok: true, total: songs.length, maxPlays: rare, duplicates,
      live: songs.filter(isLive).sort((a, b) => a.title.localeCompare(b.title)),
      rare: songs.filter(x => x.play_count <= rare).sort((a, b) => a.play_count - b.play_count || a.title.localeCompare(b.title)),
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

async function pruneMergeInto(keep, gone) {
  const mk = path.join(keep.dir, 'metadata.json');
  const km = await readMetaBounded(mk);
  const gm = await readMetaBounded(path.join(gone.dir, 'metadata.json')).catch(() => null);
  if (!km || !gm) return { repointed: await pruneRepoint(gone.b, keep.b) };
  km.play_count = (km.play_count | 0) + (gm.play_count | 0);
  if (gm.last_played_at && (!km.last_played_at || gm.last_played_at > km.last_played_at)) km.last_played_at = gm.last_played_at;
  if (gm.favorite && !km.favorite) { km.favorite = true; km.favorited_at = gm.favorited_at || new Date().toISOString(); }
  if (Array.isArray(gm.tags) && gm.tags.length) km.tags = [...new Set([...(km.tags || []), ...gm.tags])];
  const sameAudio = pruneVideoId(km.source_url) && pruneVideoId(km.source_url) === pruneVideoId(gm.source_url)
                    && JSON.stringify([km.clip_start_sec, km.clip_end_sec]) === JSON.stringify([gm.clip_start_sec, gm.clip_end_sec]);
  if (!pruneHasLyrics(km) && pruneHasLyrics(gm)) {
    for (const k of ['lyrics', 'lyrics_source', 'lyrics_fetched_at', 'lyrics_search_url']) if (gm[k] !== undefined) km[k] = gm[k];
    if (sameAudio && gm.lyrics_chunks) km.lyrics_chunks = gm.lyrics_chunks;
    const lt = path.join(gone.dir, 'lyrics.txt'), kt = path.join(keep.dir, 'lyrics.txt');
    try { if (fs.existsSync(lt) && !fs.existsSync(kt)) fs.copyFileSync(lt, kt); } catch (e) {}
  }
  if (sameAudio && !pruneHasMarkers(km) && pruneHasMarkers(gm)) {
    for (const k of ['automation', 'sections', 'countIn', 'beat_grid']) if (gm[k] !== undefined) km[k] = gm[k];
  }
  km.merged_from = [...new Set([...(km.merged_from || []), gone.b])];
  await writeMetaBounded(mk, km);
  // Keep the in-memory library row in step so the Performer shows it now.
  const row = libraryCache && libraryCache.data && Array.isArray(libraryCache.data.songs)
    && libraryCache.data.songs.find(x => x.type === 'stems' && x.folderName === keep.b);
  if (row) { row.play_count = km.play_count; row.last_played_at = km.last_played_at; row.favorite = !!km.favorite; if (km.tags) row.tags = km.tags; }
  return { repointed: await pruneRepoint(gone.b, keep.b) };
}

app.post('/api/prune/apply', async (req, res) => {
  const body = req.body || {};
  const merges = Array.isArray(body.merges) ? body.merges : [];
  const plain = Array.isArray(body.remove) ? body.remove : [];
  const jobs = [];
  const seen = new Set();
  for (const m of merges) {
    const keep = safeSongDir(m && m.keep);
    if (!keep) return res.status(400).json({ ok: false, error: 'bad keeper' });
    for (const r of (m.remove || [])) {
      const gone = safeSongDir(r);
      if (!gone || gone.b === keep.b || seen.has(gone.b)) continue;
      seen.add(gone.b); jobs.push({ gone, keep });
    }
  }
  for (const r of plain) {
    const gone = safeSongDir(r);
    if (!gone || seen.has(gone.b)) continue;
    seen.add(gone.b); jobs.push({ gone, keep: null });
  }
  const keepers = new Set(jobs.filter(j => j.keep).map(j => j.keep.b));
  if (jobs.some(j => keepers.has(j.gone.b))) {
    return res.status(400).json({ ok: false, error: 'a keeper is also marked for deletion — untick it first' });
  }
  if (Number(body.confirm) !== jobs.length) {
    return res.status(428).json({ ok: false, error: `confirm required: resend with confirm: ${jobs.length}` });
  }
  // Merges run one at a time (they rewrite shared setlist files); the
  // deletes themselves run 4 at a time.
  const results = [];
  for (const j of jobs) {
    if (!j.keep) continue;
    try { const r = await pruneMergeInto(j.keep, j.gone); j.repointed = r.repointed; }
    catch (e) { j.mergeError = e.message; }
  }
  await runWithConcurrency(jobs, 4, async (j) => {
    if (j.mergeError) { results.push({ base: j.gone.b, ok: false, error: `merge failed: ${j.mergeError} — not deleted` }); return; }
    try {
      await hardDeleteSong(j.gone);
      results.push({ base: j.gone.b, ok: true, keptAs: j.keep ? j.keep.b : null, repointed: j.repointed || 0 });
    } catch (e) {
      results.push({ base: j.gone.b, ok: false, error: 'Drive did not answer — not fully deleted' });
    }
  });
  setImmediate(() => { recomputeStemsHealth().catch(() => {}); });
  const ok = results.filter(r => r.ok).length;
  logActivity('warn', 'library', `prune: deleted ${ok} song(s)${results.length - ok ? `, ${results.length - ok} failed` : ''}`);
  res.json({ ok: true, deleted: ok, failed: results.length - ok, results });
});

// Auto-prune stale gigs (Bill 2026-07-09). GIGS/*.json files whose file
// mtime is older than 72 hours get moved to GIGS/_pruned/<slug>.json so
// the sidebar isn't crowded with old drafts, gig aftermath, and forgotten
// mpb_sync outputs. The move is REVERSIBLE — Bill can `mv` back from
// _pruned/ any time; nothing is destroyed.
//
// EXCEPTION: gigs whose title starts with '*' are permanent — used to
// pin long-running gigs (e.g. "*Sunday Practice") that Bill wants to
// keep around regardless of edit age.
//
// Interpretation note: "older than 72 hours" here means file mtime. If
// Bill re-orders a gig or saves any edit, mtime resets and the 72h
// clock starts over. A gig that hasn't been touched in 3 days gets
// tidied.
const GIG_STALE_MS = 72 * 60 * 60 * 1000;
const GIGS_PRUNED_DIR = path.join(GIGS_DIR, '_pruned');
async function pruneStaleGigs({ trigger } = {}) {
  const t0 = Date.now();
  let scanned = 0, pinned = 0, moved = 0, kept = 0, errs = 0;
  const movedSlugs = [];
  try {
    let names;
    try { names = await fsp.readdir(GIGS_DIR); } catch (e) { return; }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      scanned++;
      const src = path.join(GIGS_DIR, name);
      let stat = null;
      try { stat = await fsp.stat(src); } catch (e) { errs++; continue; }
      if (!stat.isFile()) continue;
      const ageMs = Date.now() - stat.mtimeMs;
      if (ageMs < GIG_STALE_MS) { kept++; continue; }
      // Check the '*'-prefix exemption. Read the gig JSON just for its
      // title — cheap, and we already have a hardened async reader.
      let title = '';
      try {
        const txt = await fsp.readFile(src, 'utf8');
        const gig = JSON.parse(txt);
        title = String(gig && gig.title || '');
      } catch (e) { errs++; continue; }
      if (title.trim().startsWith('*')) { pinned++; continue; }
      try {
        await fsp.mkdir(GIGS_PRUNED_DIR, { recursive: true });
        const dst = path.join(GIGS_PRUNED_DIR, name);
        await fsp.rename(src, dst);
        moved++;
        movedSlugs.push(name.replace(/\.json$/, ''));
        try { invalidateCachedFile(src); } catch (e) {}
      } catch (e) {
        console.warn(`[gig-prune] rename failed for ${name}:`, e.message);
        errs++;
      }
    }
  } finally {
    const ms = Date.now() - t0;
    if (moved || errs) {
      const msg = `${trigger || 'run'}: scanned=${scanned} kept=${kept} pinned=${pinned} moved=${moved} errs=${errs} (${ms}ms)`;
      logActivity(errs ? 'warn' : 'info', 'gig',
        movedSlugs.length ? `gig prune ${msg} → ${movedSlugs.join(', ')}` : `gig prune ${msg}`,
        { trigger, scanned, kept, pinned, moved, errs, movedSlugs });
    }
  }
}
setImmediate(() => pruneStaleGigs({ trigger: 'boot' }));
registerTrackedInterval('gig-prune', 6 * 60 * 60 * 1000,
  () => pruneStaleGigs({ trigger: '6h' }),
  { label: 'Prune stale gigs', folder: 'gigs', initialDelayMs: 6 * 60 * 60 * 1000 });
// Clip-only trigger documented in clip_librarian/README.md.
app.post('/api/precache/custom-loops', (req, res) => {
  res.status(202).json({ status: 'started' });
  setImmediate(precacheAllCustomLoops);
});

// Background pre-fetch — kicks off cache fill for every file in a stems
// folder without blocking the request. Writes a `.cached` sentinel on
// success so the library can advertise the folder as ready-to-play.
app.post('/api/precache/stems/:song', async (req, res) => {
  const { song } = req.params;
  if (song.includes('..')) return res.status(403).send('Forbidden');
  const folder = path.join(STEMS_DIR, song);
  // Was fs.existsSync(folder) — a sync Drive stat in a request handler,
  // one of the 4 standing DRIVE-SYNC-VIOLATION sites (61 hits by
  // 2026-08-28). Bounded async instead; per the no-internet mandate reads
  // DEGRADE: on a Drive timeout we don't know whether the folder exists,
  // so we proceed (the background copy is itself budget-bounded now and
  // fails harmlessly) rather than 404ing a real song while offline.
  let folderKnownMissing = false, driveTimeout = false;
  try {
    await driveRace(fsp.stat(folder));
  } catch (e) {
    if (e && e.code === 'ENOENT') folderKnownMissing = true;
    else if (isDriveTimeout(e)) driveTimeout = true;
  }
  if (folderKnownMissing) return res.status(404).send('Not found');

  // Respond immediately; the actual copying runs async so other HTTP
  // requests (in particular the user's M4A audio fetch) interleave with it.
  res.json({ status: 'precaching', song, alreadyCached: isStemsFolderCached(song), driveTimeout });
  if (isStemsFolderCached(song)) return;

  (async () => {
    const t0 = Date.now();
    try {
      let copied = 0;
      // Cache only m4a stems. WAVs stream directly per the audio endpoint
      // policy — caching them would balloon ~/.bt-cache by 6x.
      const files = await songStemM4as(folder, await fsp.readdir(folder));
      for (const f of files) {
        // Awaiting each copy yields to other handlers between files. For
        // even more concurrency we could Promise.all, but serial keeps
        // disk + network pressure predictable on Google Drive.
        await ensureCachedAsync(path.join(folder, f), path.join(AUDIO_CACHE_STEMS, song, f));
        copied++;
      }
      await fsp.writeFile(
        path.join(AUDIO_CACHE_STEMS, song, '.cached'),
        JSON.stringify({ at: new Date().toISOString(), files: copied })
      );
      console.log(`[precache] ${song} done (${copied} files, ${Math.round((Date.now() - t0) / 1000)}s)`);
    } catch (e) {
      console.warn('[precache] failed for', song, '-', e.message);
    }
  })();
});

// Precache a whole SetList: pull every song's m4a + stems into the local cache
// in the background, so loading a setlist before a gig makes its songs instant.
// Honors the LRU cap afterward. Body/param: setlist slug.
app.post('/api/precache/setlist/:slug', async (req, res) => {
  const slug = path.basename(req.params.slug).replace(/\.json$/i, '');
  const file = path.join(SETLISTS_DIR, `${slug}.json`);
  if (!file.startsWith(SETLISTS_DIR)) {
    return res.status(404).json({ error: 'setlist not found' });
  }
  // Was existsSync + readFileSync against the Drive path — 2 of the 4
  // standing DRIVE-SYNC-VIOLATION sites. Mirror-first (local disk, always
  // safe), bounded Drive fallback for a setlist the mirror hasn't picked
  // up yet. On a Drive timeout: degrade with 503 + driveTimeout so the UI
  // can say "Drive is slow" instead of the request wedging the loop.
  let sl = null;
  const mirrorFile = path.join(SETLISTS_LOCAL_MIRROR, `${slug}.json`);
  try { sl = JSON.parse(fs.readFileSync(mirrorFile, 'utf8')); } catch (e) {}
  if (!sl) {
    try {
      sl = JSON.parse(await driveRace(fsp.readFile(file, 'utf8')));
    } catch (e) {
      if (e && e.code === 'ENOENT') return res.status(404).json({ error: 'setlist not found' });
      if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive not answering', driveTimeout: true });
      return res.status(500).json({ error: e.message });
    }
  }

  const bases = (sl.songs || []).map(s => s.song_base).filter(Boolean);
  res.json({ status: 'precaching', setlist: slug, songs: bases.length });

  (async () => {
    for (const base of bases) {
      // Cache only m4a stems — WAVs and mixdowns stream directly per the
      // audio endpoint policy. Mixdowns are an offline backup that lives on
      // Drive (EZPerformer reads them there); the portal uses stems.
      const folder = path.join(STEMS_DIR, base);
      try {
        // Was fs.existsSync(folder) — the 4th DRIVE-SYNC-VIOLATION site.
        // The bounded readdir doubles as the existence check: ENOENT and
        // drive-timeout both land in the catch and we move on.
        const names = await withDriveBudget(fsp.readdir(folder), DRIVE_OP_BUDGET_MS, 'setlist-precache');
        for (const f of await songStemM4as(folder, names)) {
          await ensureCachedAsync(path.join(folder, f), path.join(AUDIO_CACHE_STEMS, base, f));
        }
      } catch (e) {}
    }
    pruneCache();
    console.log(`[precache setlist] ${slug} done (${bases.length} songs, m4a stems only)`);
  })();
});

// Lightweight endpoint: returns which stems folders and m4a files are cached.
// Used by the frontend to refresh chips without re-scanning the full library.
app.get('/api/cache-status', (req, res) => {
  try {
    const stems = {};
    if (fs.existsSync(AUDIO_CACHE_STEMS)) {
      for (const d of fs.readdirSync(AUDIO_CACHE_STEMS)) {
        if (isStemsFolderCached(d)) stems[d] = true;
      }
    }
    const m4a = {};
    if (fs.existsSync(AUDIO_CACHE_M4A)) {
      for (const f of fs.readdirSync(AUDIO_CACHE_M4A)) {
        if (f.toLowerCase().endsWith('.m4a') && isM4aCached(f)) m4a[f] = true;
      }
    }
    // Back-compat shape: `cached` still holds stems; new field `m4a` holds m4a files.
    res.json({ cached: stems, m4a });
  } catch (e) {
    res.json({ cached: {}, m4a: {}, error: e.message });
  }
});

// ── Queue: submit a YouTube URL → drop a .webloc into INCOMING_WEBLOC ──────
// webloc_watch.sh turns it into metadata jobs in STEM_QUEUE; queue_runner.sh
// renders each into STEMS/ + M4A/. This endpoint only creates the .webloc.
function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
app.post('/api/enqueue', async (req, res) => {
  let url = ((req.body && req.body.url) || '').trim();
  if (!/^https?:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\//i.test(url)) {
    return res.status(400).json({ error: 'Please paste a YouTube video or playlist URL.' });
  }
  // A phone's share link (m.youtube.com) is the same video.
  url = url.replace(/^(https?:\/\/)m\.youtube\.com\//i, '$1www.youtube.com/');
  const m = url.match(/[?&]v=([\w-]{6,})/) || url.match(/youtu\.be\/([\w-]{6,})/) ||
            url.match(/youtube\.com\/(?:shorts|live|embed)\/([\w-]{6,})/) || url.match(/[?&]list=([\w-]+)/);
  if (!m) {
    return res.status(400).json({ error: 'That link has no video or playlist in it. Paste the link of one video or one playlist.' });
  }
  try {
    await withDriveBudget(fsp.mkdir(INCOMING_DIR, { recursive: true }), 8000, 'enqueue-mkdir');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tag = m[1].slice(0, 20);
    const file = path.join(INCOMING_DIR, `portal_${stamp}_${tag}.webloc`);
    const plist = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0">\n<dict>\n\t<key>URL</key>\n\t<string>' + xmlEscape(url) + '</string>\n</dict>\n</plist>\n';
    await withDriveBudget(fsp.writeFile(file, plist), 8000, 'enqueue-write');
    logActivity('info', 'ingest', `webloc queued: ${path.basename(file)}`, { url });
    res.json({ ok: true, queued: path.basename(file) });
  } catch (e) {
    logActivity('error', 'ingest', `enqueue failed: ${e.message}`, { url });
    res.status(500).json({ error: e.message });
  }
});

// ── Logic Pro stemming queue (Bill 2026-11-23) ─────────────────────────────
// New songs are stem-split in Logic Pro. stem.sh makes the song
// folder with <folder>_SOURCE.m4a and drops LOGIC_QUEUE/<folder>.json. Claude
// drives Logic Pro's Stem Splitter over the queued folders once Bill hands the
// Mac over (POST /api/logic-queue/handover; the Performer's own panel and button were removed 2026-11-29). The
// handover is a flag file, LOGIC_QUEUE/_handover.json, plus a caffeinate that
// keeps the screen from sleeping or locking while Claude works. A finished
// song's entry moves to LOGIC_QUEUE/_done/.
const LOGIC_QUEUE_DIR = `${SIMPLE_STEM_ROOT}/LOGIC_QUEUE`;
const LOGIC_HANDOVER_HOURS = 4;
let logicHandoverCaffeinate = null;
async function readLogicQueue() {
  const out = { pending: [], handover: null };
  let names = [];
  try { names = await driveRace(fsp.readdir(LOGIC_QUEUE_DIR), 4000); } catch (e) { return out; }
  for (const f of names.sort()) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue;
    let j = {};
    try { j = JSON.parse(await driveRace(fsp.readFile(path.join(LOGIC_QUEUE_DIR, f), 'utf8'), 4000)); } catch (e) {}
    if (f === '_handover.json') { out.handover = j; continue; }
    out.pending.push({ folder: j.folder || f.slice(0, -5), title: j.title || null, artist: j.artist || null, queued_at: j.queued_at || null });
  }
  return out;
}
app.get('/api/logic-queue', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, ...(await readLogicQueue()) });
});
app.post('/api/logic-queue/handover', async (req, res) => {
  try {
    await fsp.mkdir(LOGIC_QUEUE_DIR, { recursive: true });
    const flag = { requested_at: new Date().toISOString(), hours: LOGIC_HANDOVER_HOURS, note: 'Bill handed the Mac to Claude for Logic Pro stemming' };
    await fsp.writeFile(path.join(LOGIC_QUEUE_DIR, '_handover.json'), JSON.stringify(flag, null, 1) + '\n');
    try { if (logicHandoverCaffeinate) logicHandoverCaffeinate.kill(); } catch (e) {}
    try {
      logicHandoverCaffeinate = spawn('caffeinate', ['-dimsu', '-t', String(LOGIC_HANDOVER_HOURS * 3600)], { stdio: 'ignore' });
      logicHandoverCaffeinate.on('error', () => {});
    } catch (e) {}
    logActivity('info', 'logic-queue', 'Mac handed to Claude for Logic Pro stemming');
    res.json({ ok: true, handover: flag });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/logic-queue/handover', async (req, res) => {
  try { if (logicHandoverCaffeinate) logicHandoverCaffeinate.kill(); } catch (e) {}
  logicHandoverCaffeinate = null;
  try { await fsp.rm(path.join(LOGIC_QUEUE_DIR, '_handover.json'), { force: true }); } catch (e) {}
  logActivity('info', 'logic-queue', 'Mac taken back from Claude');
  res.json({ ok: true });
});

// ─── Jam: YouTube backing-track finder (Bill 2026-10-31) ────────────────────
// public/jam.html searches YouTube (yt-dlp, no API key), previews in a normal
// YouTube player, and on "Play in simpleStem" asks this server to fetch the
// audio only (a few seconds) into ~/.bt-cache/JAM/. The Performer plays that
// file as-is through strips 1–2 (SRC L / SRC R). Backing tracks are already
// mixed to play along with, so nothing is queued for stemming (2026-11-02).
const JAM_DIR = path.join(AUDIO_CACHE_DIR, 'JAM');
try { fs.mkdirSync(JAM_DIR, { recursive: true }); } catch (e) {}
const jamJobs = new Map();   // videoId → { id, url, state, file, title, channel, duration, error, inLibrary }

function ytDlpBin() {
  for (const p of ['/opt/homebrew/bin/yt-dlp', '/usr/local/bin/yt-dlp', path.join(os.homedir(), '.local/bin/yt-dlp')]) {
    try { if (fs.existsSync(p)) return p; } catch (e) {}
  }
  return 'yt-dlp';
}
function ytVideoId(url) {
  const m = String(url || '').match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/embed\/)([\w-]{11})/);
  return m ? m[1] : null;
}
function runYtDlp(args, timeoutMs) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    let child;
    try {
      child = spawn(ytDlpBin(), args, { env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}` } });
    } catch (e) { resolve({ code: -1, stdout: '', stderr: e.message }); return; }
    const timer = setTimeout(() => { if (!done) { try { child.kill('SIGKILL'); } catch (e) {} } }, timeoutMs);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => { err += e.message; });
    child.on('close', code => { done = true; clearTimeout(timer); resolve({ code, stdout: out, stderr: err }); });
  });
}
// 'jam' | 'song' for a stemmed base, honouring moves made since the last
// CATALOG.json rebuild (PUT /api/song/:base/library).
function libraryRowLibrary(base) {
  if (recentLibraryMoves.has(base)) return recentLibraryMoves.get(base);
  const songs = (libraryCache && libraryCache.data && libraryCache.data.songs) || [];
  const row = songs.find(s => s.type === 'stems' && s.folderName === base);
  return (row && row.library === 'jam') ? 'jam' : 'song';
}
// Library rows (Performer's in-memory catalog) that came from this video.
function libraryBaseForVideo(id) {
  const songs = (libraryCache && libraryCache.data && libraryCache.data.songs) || [];
  const row = songs.find(s => s.type === 'stems' && (s.videoId === id || String(s.source_url || '').includes(id)));
  return row ? row.folderName : null;
}

app.get('/api/jam/search', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 200);
  if (!q) return res.status(400).json({ error: 'type something to search for' });
  const n = Math.max(5, Math.min(30, parseInt(req.query.n, 10) || 20));
  const r = await runYtDlp(['--flat-playlist', '-J', '--no-warnings', `ytsearch${n}:${q}`], 30000);
  if (r.code !== 0) {
    return res.status(502).json({ error: 'YouTube search failed (is yt-dlp installed and the Mac online?)', detail: r.stderr.slice(-400) });
  }
  try {
    const j = JSON.parse(r.stdout);
    const results = (j.entries || []).filter(e => e && e.id && String(e.id).length === 11).map(e => ({
      id: e.id,
      url: `https://www.youtube.com/watch?v=${e.id}`,
      title: e.title || e.id,
      channel: e.channel || e.uploader || '',
      duration: typeof e.duration === 'number' ? e.duration : null,
      views: typeof e.view_count === 'number' ? e.view_count : null,
      inLibrary: libraryBaseForVideo(e.id),
    }));
    res.json({ ok: true, q, results });
  } catch (e) { res.status(500).json({ error: 'could not read the search results', detail: e.message }); }
});

function jamJobFromDisk(id) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(JAM_DIR, `${id}.json`), 'utf8'));
    if (meta.file && fs.existsSync(path.join(JAM_DIR, meta.file))) return { ...meta, id, state: 'ready' };
  } catch (e) {}
  return null;
}
function jamPublic(job) {
  return { ...job, inLibrary: libraryBaseForVideo(job.id) || job.inLibrary || null };
}

// Newly fetched jam tracks are also queued for stemming (Bill 2026-11-05):
// a .webloc in INCOMING_WEBLOC/ feeds the normal ingest pipeline. Skipped
// when that video is already stemmed in the library.
// Guess whether a YouTube pick is an instrumental backing track ('jam') or
// a song with lyrics ('song') from its title + channel (Bill 2026-11-08:
// "I will make the mistake of not selecting correctly"). Conservative: only
// clear backing-track wording says jam; anything else is a song, and a wrong
// guess is one click to fix (Move to Song Library / Move to Jam Tracks).
const JAM_WORDS = /backing[\s-]*tra(?:ck|x)|jam[\s-]*track|instrumental|karaoke|play[\s-]*along|minus[\s-]*one|guitar[\s-]*jam|no[\s-]*vocals?|vocal[\s-]*less|drum[\s-]*less|bass[\s-]*less|\bbacking\b|\bjam\s+in\s+[A-G]\b|\bin\s+[A-G](?:#|b)?\s*(?:major|minor|m|maj|min|mixolydian|dorian|blues)\b/i;
function guessJamKind(title, channel) {
  return JAM_WORDS.test(`${title || ''} ${channel || ''}`) ? 'jam' : 'song';
}

// kind: 'song' (default — a song with lyrics, goes to the Song Library) or
// 'jam' (instrumental backing track — webloc_watch.sh reads the jam_ prefix
// and tags it library:"jam" + lyrics_skip:true so it lands in the Jam Tracks
// tab and never asks for lyrics). Bill 2026-11-08.
function queueJamStemming(id, canonical, kind) {
  if (libraryBaseForVideo(id)) return null;
  fs.mkdirSync(INCOMING_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const prefix = (kind === 'jam') ? 'jam' : 'song';
  const file = path.join(INCOMING_DIR, `${prefix}_${stamp}_${id}.webloc`);
  fs.writeFileSync(file, '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n<dict>\n\t<key>URL</key>\n\t<string>' + xmlEscape(canonical) + '</string>\n</dict>\n</plist>\n');
  logActivity('info', 'ingest', `jam: queued ${id} for stemming as ${prefix}`, { url: canonical });
  return new Date().toISOString();
}

// Body: { url, kind }. kind = 'song' | 'jam' | 'auto' (default; guessed
// from yt-dlp's title + channel once the audio is in — see guessJamKind).
// Responds at once; poll /api/jam/status/:id. The job carries the resolved
// `kind` and `kind_guessed`.
app.post('/api/jam/fetch', (req, res) => {
  const url = String((req.body && req.body.url) || '').trim();
  const askedKind = (req.body && req.body.kind);
  const kindMode = (askedKind === 'jam' || askedKind === 'song') ? askedKind : 'auto';
  const id = ytVideoId(url);
  if (!id) return res.status(400).json({ error: 'need a YouTube video URL' });
  // The pick plays as-is at once; a new one is also queued for stemming
  // (Bill 2026-11-05). A video already stemmed in the library is not re-queued.
  let job = jamJobs.get(id) || jamJobFromDisk(id);
  if (job && (job.state === 'ready' || job.state === 'downloading')) {
    jamJobs.set(id, job);
    return res.json(jamPublic(job));
  }
  const canonical = `https://www.youtube.com/watch?v=${id}`;
  job = { id, url: canonical, state: 'downloading', startedAt: Date.now(), file: null, title: null, channel: null, duration: null, error: null };
  jamJobs.set(id, job);
  res.json(jamPublic(job));
  // Audio only: YouTube's own m4a when offered (no transcode = fastest).
  runYtDlp(['-f', 'bestaudio[ext=m4a]/bestaudio', '--no-playlist', '--no-progress', '--no-warnings',
            '--no-simulate', '-o', path.join(JAM_DIR, `${id}.%(ext)s`),
            '--print', 'after_move:%(filepath)s\t%(title)s\t%(channel)s\t%(duration)s', canonical], 180000)
    .then(r => {
      const line = r.stdout.trim().split('\n').filter(Boolean).pop() || '';
      const [fp, title, channel, dur] = line.split('\t');
      if (r.code !== 0 || !fp || !fs.existsSync(fp)) {
        job.state = 'failed';
        job.error = (r.stderr || 'download failed').trim().split('\n').pop().slice(0, 300);
        logActivity('error', 'ingest', `jam: audio fetch failed for ${id}: ${job.error}`, { url: canonical });
        return;
      }
      job.file = path.basename(fp);
      job.title = title || id;
      job.channel = channel || '';
      job.duration = Number(dur) || null;
      job.state = 'ready';
      job.readyMs = Date.now() - job.startedAt;
      const kind = (kindMode === 'auto') ? guessJamKind(job.title, job.channel) : kindMode;
      job.kind = kind;
      job.kind_guessed = (kindMode === 'auto');
      let stemQueuedAt = null;
      try { stemQueuedAt = queueJamStemming(id, canonical, kind); } catch (e) {
        logActivity('error', 'ingest', `jam: could not queue ${id} for stemming: ${e.message}`, { url: canonical });
      }
      job.stem_queued_at = stemQueuedAt;
      try {
        fs.writeFileSync(path.join(JAM_DIR, `${id}.json`), JSON.stringify({
          file: job.file, title: job.title, channel: job.channel, duration: job.duration, url: canonical,
          fetched_at: new Date().toISOString(), stem_queued_at: stemQueuedAt, kind, kind_guessed: job.kind_guessed }, null, 2));
      } catch (e) {}
      logActivity('info', 'ingest', `jam: audio ready for "${job.title}" in ${Math.round(job.readyMs / 1000)}s`, { url: canonical });
    });
});

// "YT Jamn Tracks" in the Jam tab: every backing track already pulled in
// through Jam (~/.bt-cache/JAM/<id>.json + audio), newest first, filtered
// by ?q= (all words must appear in title or channel). Works offline.
app.get('/api/jam/jammed', (req, res) => {
  const words = String(req.query.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  let names = [];
  try { names = fs.readdirSync(JAM_DIR).filter(f => /^[\w-]{11}\.json$/.test(f)); } catch (e) {}
  for (const f of names) {
    const id = f.slice(0, 11);
    const job = jamJobFromDisk(id);
    if (!job) continue;
    const hay = `${job.title || ''} ${job.channel || ''}`.toLowerCase();
    if (words.length && !words.every(w => hay.includes(w))) continue;
    const inLibrary = libraryBaseForVideo(id);
    // Once stemmed, the Song Library / Jam Tracks split is decided by the
    // song's `library` flag (Bill 2026-11-08): a fetched track that was
    // stemmed as a song has graduated to the Song Library and leaves this
    // list; one flagged jam stays.
    if (inLibrary && libraryRowLibrary(inLibrary) !== 'jam') continue;
    out.push({ id, file: job.file, url: job.url || `https://www.youtube.com/watch?v=${id}`, title: job.title || id,
               channel: job.channel || '', duration: job.duration || null, fetched_at: job.fetched_at || null, stemQueuedAt: job.stem_queued_at || null,
               kind: job.kind || null, kind_guessed: !!job.kind_guessed, inLibrary });
  }
  // Songs flagged library:"jam" that never came through the Jam page (moved
  // from the Song Library): list them too, keyed by video id when known.
  const seen = new Set(out.map(t => t.id));
  const songs = (libraryCache && libraryCache.data && libraryCache.data.songs) || [];
  for (const srow of songs) {
    if (srow.type !== 'stems' || libraryRowLibrary(srow.folderName) !== 'jam') continue;
    const vid = srow.videoId || ytVideoId(srow.source_url) || null;
    const key = vid || srow.folderName;
    if (seen.has(key)) continue;
    seen.add(key);
    const hay = `${srow.title || ''} ${srow.artist || ''}`.toLowerCase();
    if (words.length && !words.every(w => hay.includes(w))) continue;
    out.push({ id: key, file: null, url: srow.source_url || (vid ? `https://www.youtube.com/watch?v=${vid}` : null), title: srow.title || srow.folderName,
               channel: srow.artist || '', duration: srow.duration || null, fetched_at: srow.stemmed_at || null, stemQueuedAt: null,
               kind: 'jam', kind_guessed: false, inLibrary: srow.folderName, fromLibrary: true });
  }
  out.sort((a, b) => String(b.fetched_at || '').localeCompare(String(a.fetched_at || '')));
  res.json({ ok: true, results: out });
});

// Delete a jam track for good (Bill 2026-11-08: Jam Tracks tab batch
// delete). Removes ~/.bt-cache/JAM/<id>.{json,audio}, any jam_/song_
// .webloc for it still waiting in INCOMING_WEBLOC, and — when the video was
// stemmed — its song folder + caches, the same way DELETE /api/song/:base
// does. Body: { confirm: "<id>" }. NOT reversible.
app.delete('/api/jam/:id', async (req, res) => {
  const id = String(req.params.id || '');
  const isVideoId = /^[\w-]{11}$/.test(id);
  if (!isVideoId && !safeSongDir(id)) return res.status(400).json({ error: 'bad id' });
  if (!req.body || req.body.confirm !== id) {
    return res.status(428).json({ error: 'confirm required: resend with body {"confirm":"' + id + '"}' });
  }
  // A library-only jam row (moved over from the Song Library, no JAM/<id>
  // audio) is keyed by its song base instead of a video id.
  const base = isVideoId ? libraryBaseForVideo(id) : id;
  if (base) {
    const s = safeSongDir(base);
    if (!s) return res.status(500).json({ error: 'stemmed song has an unsafe folder name: ' + base });
    try { await hardDeleteSong(s); }
    catch (e) { return res.status(503).json({ error: 'Drive did not answer — the stemmed song was NOT deleted; jam track left in place. Try again when Drive is up.' }); }
    setImmediate(() => { recomputeStemsHealth().catch(() => {}); });
  }
  const job = jamJobs.get(id) || jamJobFromDisk(id) || {};
  const removed = [];
  for (const f of [job.file, `${id}.json`]) {
    if (!f) continue;
    try { fs.rmSync(path.join(JAM_DIR, path.basename(f)), { force: true }); removed.push(f); } catch (e) {}
  }
  try {
    for (const f of fs.readdirSync(JAM_DIR)) if (f.startsWith(id + '.')) { try { fs.rmSync(path.join(JAM_DIR, f), { force: true }); removed.push(f); } catch (e) {} }
  } catch (e) {}
  try {
    for (const f of fs.readdirSync(INCOMING_DIR)) if (f.endsWith(`_${id}.webloc`)) { try { fs.rmSync(path.join(INCOMING_DIR, f), { force: true }); removed.push(f); } catch (e) {} }
  } catch (e) {}
  jamJobs.delete(id);
  logActivity('warn', 'library', `jam track deleted: ${id}${base ? ' (+ stemmed song ' + base + ')' : ''}`);
  res.json({ ok: true, deleted: id, song: base || null, removed });
});

app.get('/api/jam/status/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[\w-]{11}$/.test(id)) return res.status(400).json({ error: 'bad id' });
  const job = jamJobs.get(id) || jamJobFromDisk(id);
  if (!job) return res.status(404).json({ error: 'unknown jam', id });
  res.json(jamPublic(job));
});

app.get('/api/audio/jam/:file', (req, res) => {
  const f = path.basename(String(req.params.file || ''));
  if (!/^[\w-]{11}\.\w{2,5}$/.test(f)) return res.status(400).send('bad file');
  const p = path.join(JAM_DIR, f);
  if (!fs.existsSync(p)) return res.status(404).send('not found');
  res.sendFile(p, { dotfiles: 'allow' });   // ~/.bt-cache is a dot-folder
});

// Title + channel for a YouTube URL (ingest tracker). oEmbed, 4 s budget;
// offline → nulls, and the tracker just shows the video id.
app.get('/api/yt/title', async (req, res) => {
  const url = String(req.query.url || '');
  const id = ytVideoId(url);
  if (!id) return res.json({ ok: false, title: null, channel: null });
  const job = jamJobs.get(id) || jamJobFromDisk(id);
  if (job && job.title) return res.json({ ok: true, title: job.title, channel: job.channel || null });
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`, { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return res.json({ ok: false, title: null, channel: null });
    const j = await r.json();
    res.json({ ok: true, title: j.title || null, channel: j.author_name || null });
  } catch (e) { res.json({ ok: false, title: null, channel: null }); }
});

// Activity feed (Bill 2026-07-09) — see logActivity() near BOOT_VERSION.
// Client polls with ?since=<seq> to get only new entries; returns the full
// tail (up to 200 rows) when since is omitted or 0.
app.get('/api/activity', (req, res) => {
  const since = Math.max(0, parseInt(req.query.since, 10) || 0);
  const entries = since > 0
    ? ACTIVITY_LOG.filter(e => e.seq > since)
    : ACTIVITY_LOG.slice(-200);
  const latestSeq = ACTIVITY_LOG.length ? ACTIVITY_LOG[ACTIVITY_LOG.length - 1].seq : 0;
  res.json({ ok: true, entries, latestSeq, bufferSize: ACTIVITY_LOG.length });
});

// ── Failed-renders triage ──────────────────────────────────────────────────
// Bill's Q2: clear current failures now; new failures get a UI page with
// a table (timestamp, details, retry/clear per row + retry-all / clear-all
// at the top). The page lives at /failed-renders.html; this endpoint is
// the JSON behind it.
app.get('/api/failed-renders', async (req, res) => {
  const items = [];
  const failedDir = path.join(QUEUE_DIR, '_failed');
  try {
    const entries = await fsp.readdir(failedDir).catch(() => []);
    for (const f of entries) {
      if (!f.endsWith('.json')) continue;
      const p = path.join(failedDir, f);
      let mtime = null;
      let body = null;
      try {
        const st = await fsp.stat(p);
        mtime = st.mtime.toISOString();
      } catch (e) {}
      try {
        const raw = await fsp.readFile(p, 'utf8');
        body = JSON.parse(raw);
      } catch (e) {
        body = { _parseError: (e && e.message) || String(e) };
      }
      items.push({ file: f, mtime, body });
    }
    // Links the watcher could not fetch stay in INCOMING_WEBLOC as
    // *.webloc.failed (the "N webloc failed" chip counts these).
    const dropped = await fsp.readdir(INCOMING_DIR).catch(() => []);
    for (const f of dropped) {
      if (!f.endsWith('.webloc.failed')) continue;
      const p = path.join(INCOMING_DIR, f);
      let mtime = null, url = '';
      try { mtime = (await fsp.stat(p)).mtime.toISOString(); } catch (e) {}
      try {
        const mm = /<string>([^<]+)<\/string>/.exec(await fsp.readFile(p, 'utf8'));
        if (mm) url = mm[1].replace(/&amp;/g, '&');
      } catch (e) {}
      items.push({ file: f, mtime, body: { title: 'YouTube link', source_url: url, error: 'The link could not be fetched' } });
    }
    items.sort((a, b) => (b.mtime || '').localeCompare(a.mtime || ''));
  } catch (e) {}
  res.json({ ok: true, count: items.length, items });
});
const isFailedWebloc = (f) => typeof f === 'string' && !f.includes('..') && !f.includes('/') && f.endsWith('.webloc.failed');
// Retry one — moves the JSON back to STEM_QUEUE/ so the runner picks it up.
app.post('/api/failed-renders/retry/:file', (req, res) => {
  const f = req.params.file;
  if (isFailedWebloc(f)) {     // a link: give it back to the watcher
    return fsp.rename(path.join(INCOMING_DIR, f), path.join(INCOMING_DIR, f.replace(/\.failed$/, '')))
      .then(() => res.json({ ok: true, file: f }))
      .catch(e => res.status(e.code === 'ENOENT' ? 404 : 500).json({ ok: false, error: e.code === 'ENOENT' ? 'not found' : e.message }));
  }
  if (!f || f.includes('..') || !f.endsWith('.json')) return res.status(400).json({ ok: false, error: 'bad name' });
  const src = path.join(QUEUE_DIR, '_failed', f);
  const dst = path.join(QUEUE_DIR, f);
  try {
    fs.renameSync(src, dst);
    res.json({ ok: true, file: f });
  } catch (e) {
    // ENOENT = the failed job was already cleared by another tab/admin;
    // return 404 so the UI can resync instead of showing "Failed: ENOENT"
    if (e.code === 'ENOENT') return res.status(404).json({ ok: false, error: 'not found' });
    res.status(500).json({ ok: false, error: e.message });
  }
});
// Clear one.
app.delete('/api/failed-renders/:file', (req, res) => {
  const f = req.params.file;
  if (isFailedWebloc(f)) {
    return fsp.unlink(path.join(INCOMING_DIR, f))
      .then(() => res.json({ ok: true, file: f }))
      .catch(e => res.status(e.code === 'ENOENT' ? 404 : 500).json({ ok: false, error: e.code === 'ENOENT' ? 'not found' : e.message }));
  }
  if (!f || f.includes('..') || !f.endsWith('.json')) return res.status(400).json({ ok: false, error: 'bad name' });
  const p = path.join(QUEUE_DIR, '_failed', f);
  try {
    fs.unlinkSync(p);
    res.json({ ok: true, file: f });
  } catch (e) {
    if (e.code === 'ENOENT') return res.status(404).json({ ok: false, error: 'not found' });
    res.status(500).json({ ok: false, error: e.message });
  }
});
// Bulk: retry all, clear all.
app.post('/api/failed-renders/retry-all', (req, res) => {
  const dir = path.join(QUEUE_DIR, '_failed');
  let moved = 0, failed = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try { fs.renameSync(path.join(dir, f), path.join(QUEUE_DIR, f)); moved++; }
      catch (e) { failed++; }
    }
  } catch (e) {}
  try {
    for (const f of fs.readdirSync(INCOMING_DIR)) {
      if (!isFailedWebloc(f)) continue;
      try { fs.renameSync(path.join(INCOMING_DIR, f), path.join(INCOMING_DIR, f.replace(/\.failed$/, ''))); moved++; }
      catch (e) { failed++; }
    }
  } catch (e) {}
  res.json({ ok: true, moved, failed });
});
app.delete('/api/failed-renders', (req, res) => {
  const dir = path.join(QUEUE_DIR, '_failed');
  let deleted = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try { fs.unlinkSync(path.join(dir, f)); deleted++; } catch (e) {}
    }
  } catch (e) {}
  try {
    for (const f of fs.readdirSync(INCOMING_DIR)) {
      if (!isFailedWebloc(f)) continue;
      try { fs.unlinkSync(path.join(INCOMING_DIR, f)); deleted++; } catch (e) {}
    }
  } catch (e) {}
  res.json({ ok: true, deleted });
});

// ── Queue status for the portal (derived from the filesystem) ──────────────
// Shows the three stages: dropped .webloc (awaiting metadata) → STEM_QUEUE
// jobs (awaiting render) → the one currently rendering (.current marker).
// Served from the driveSnap in-memory snapshot: no Drive I/O in this
// request path (no-internet mandate). The snapshot refreshes every 10 s;
// snapshotAgeMs lets clients show staleness if they care. The `_failed`
// housekeeping subfolder is excluded from `queued` at snapshot build time
// (pre-2026-07 it rendered as a queued setlist named `_failed (N)` which
// terrified the operator).
app.get('/api/queue', (req, res) => {
  res.json({
    ...driveSnap.queueApi,
    snapshotAgeMs: driveSnap.at ? Date.now() - driveSnap.at : null,
  });
});

// =====================================================================
// SETLISTS — persistent ordered song collections maintained by the
// Librarian (setlist_sync.py). Two kinds, distinguished by `origin`:
//   "playlist" — synced from a YouTube playlist (sync owns the file)
//   "manual"   — curated here in the portal (sync never touches it)
// Each setlist file is SETLISTS/<slug>.json. registry.json is internal
// (playlist URLs) and is not served as a setlist.
// =====================================================================

// Reads come from the LOCAL MIRROR so Drive being offline never breaks
// the request path. Writes still go to Drive (the canonical store) AND
// are also dropped into the mirror so the next read sees them without
// waiting for the 60s poll. If the mirror is empty (first boot before
// any sync), fall back to Drive read just for that one request.
// A mirror with no files in it is still the mirror once it has been synced:
// "no gigs" and "no setlists" are valid states (Bill cleared them all on
// 2026-11-27), and falling back to Drive then put sync Drive reads in the
// request path on every call.
function bestSetlistsDir() {
  try {
    if (fs.existsSync(SETLISTS_LOCAL_MIRROR) &&
        (mirrorSynced.setlists || fs.readdirSync(SETLISTS_LOCAL_MIRROR).some(f => f.endsWith('.json')))) {
      return SETLISTS_LOCAL_MIRROR;
    }
  } catch (e) {}
  return SETLISTS_DIR;
}
function bestGigsDir() {
  try {
    if (fs.existsSync(GIGS_LOCAL_MIRROR) &&
        (mirrorSynced.gigs || fs.readdirSync(GIGS_LOCAL_MIRROR).some(f => f.endsWith('.json')))) {
      return GIGS_LOCAL_MIRROR;
    }
  } catch (e) {}
  return GIGS_DIR;
}
// Helper used by write paths to keep the mirror in lockstep with Drive.
// Local first (Bill 2026-12-28): these write only the local mirror and queue the Drive copy for the
// Sync to GDrive button, so a setlist or gig save never waits on Google Drive.
function writeBothJson(driveDir, mirrorDir, filename, jsonStr) {
  fqWriteLocal(path.join(mirrorDir, filename), jsonStr);
  fqMark(path.join(driveDir, filename), path.join(mirrorDir, filename), 'write');
}
function unlinkBoth(driveDir, mirrorDir, filename) {
  try { fs.unlinkSync(path.join(mirrorDir, filename)); } catch (e) {}
  fqMark(path.join(driveDir, filename), path.join(mirrorDir, filename), 'delete');
}

// List all setlists (summaries only — title, origin, count, synced_at).
app.get('/api/setlists', (req, res) => {
  try {
    const dir = bestSetlistsDir();
    if (!fs.existsSync(dir)) return res.json({ setlists: [] });
    const out = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json') || f === 'registry.json') continue;
      try {
        const d = readJsonCached(path.join(dir, f));
        if (!d) continue;
        // Cache-ready count: how many of this setlist's songs have a fully
        // cached stems folder on local disk. Drives the 'ready/total' badge
        // in the saved-setlists panel so the user can see at a glance which
        // setlists are gig-safe (no Drive fetches needed).
        const songBases = Array.isArray(d.songs) ? d.songs.map(s => s.song_base).filter(Boolean) : [];
        let cachedCount = 0;
        for (const b of songBases) {
          if (isStemsFolderCached(b)) cachedCount++;
        }
        out.push({
          slug: f.replace(/\.json$/i, ''),
          title: d.title || f.replace(/\.json$/i, ''),
          origin: d.origin || 'manual',
          count: Array.isArray(d.songs) ? d.songs.length : (d.count || 0),
          cached_count: cachedCount,
          synced_at: d.synced_at || d.created_at || null,
          source_url: d.source_url || null,
        });
      } catch (e) { /* skip unreadable */ }
    }
    out.sort((a, b) => a.title.localeCompare(b.title));
    res.json({ setlists: out });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Full setlist by slug (the ordered songs).
app.get('/api/setlists/:slug', (req, res) => {
  const slug = path.basename(req.params.slug).replace(/\.json$/i, '');
  if (slug === 'registry') return res.status(404).json({ error: 'not a setlist' });
  const dir = bestSetlistsDir();
  const file = path.join(dir, `${slug}.json`);
  if (!file.startsWith(dir) || !fs.existsSync(file)) {
    return res.status(404).json({ error: 'setlist not found' });
  }
  const d = readJsonCached(file);
  if (!d) return res.status(500).json({ error: 'parse failed' });
  res.json(d);
});

// Delete a MANUAL setlist. Refuses to delete a playlist-origin one — those are
// owned by setlist_sync.py and would just re-sync on next pass.
app.delete('/api/setlists/:slug', (req, res) => {
  const slug = path.basename(req.params.slug).replace(/\.json$/i, '');
  if (slug === 'registry') return res.status(400).json({ error: 'not a setlist' });
  const file = path.join(SETLISTS_DIR, `${slug}.json`);
  const mirrorOf = path.join(SETLISTS_LOCAL_MIRROR, `${slug}.json`);
  const readFrom = fs.existsSync(mirrorOf) ? mirrorOf : file;
  if (!file.startsWith(SETLISTS_DIR) || !fs.existsSync(readFrom)) {
    return res.status(404).json({ error: 'setlist not found' });
  }
  try {
    const existing = JSON.parse(fs.readFileSync(readFrom, 'utf8'));
    if (existing.origin === 'playlist') {
      return res.status(409).json({ error: 'that setlist is playlist-synced; delete its source playlist instead' });
    }
    // Delete from BOTH Drive and the local mirror so the next GET
    // doesn't resurrect the file via fallback.
    unlinkBoth(SETLISTS_DIR, SETLISTS_LOCAL_MIRROR, `${slug}.json`);
    invalidateCachedFile(file);
    res.json({ ok: true, slug });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Save a MANUAL setlist (create or replace). Body: { title, songs:[song_base...] }.
// Refuses to overwrite a playlist-origin file — those belong to setlist_sync.py.
app.post('/api/setlists', (req, res) => {
  const { title, songs } = req.body || {};
  if (!title || !Array.isArray(songs)) {
    return res.status(400).json({ error: 'need { title, songs: [...] }' });
  }
  const slug = String(title).replace(/[^A-Za-z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!slug) return res.status(400).json({ error: 'title produced an empty slug' });
  // registry.json in the same folder is the playlist registry, not a setlist.
  if (slug === 'registry') return res.status(400).json({ error: 'that name is reserved; pick another' });
  const file = path.join(SETLISTS_DIR, `${slug}.json`);
  if (!file.startsWith(SETLISTS_DIR)) return res.status(400).json({ error: 'bad slug' });
  try {
    // Existing-check reads from the mirror first.
    const mirrorFile = path.join(SETLISTS_LOCAL_MIRROR, `${slug}.json`);
    const checkFile = fs.existsSync(mirrorFile) ? mirrorFile : file;
    let createdAt = null;
    if (fs.existsSync(checkFile)) {
      const existing = JSON.parse(fs.readFileSync(checkFile, 'utf8'));
      if (existing.origin === 'playlist') {
        return res.status(409).json({ error: 'that name is a playlist-synced setlist; pick another' });
      }
      // { create: true } means "make a new setlist": never replace one
      // that is already there (it used to be emptied without a word).
      if (req.body.create) {
        return res.status(409).json({ error: `a setlist named "${existing.title || slug}" already exists; pick another name`, exists: true, slug });
      }
      createdAt = existing.created_at || null;
    }
    const payload = {
      origin: 'manual',
      title,
      created_at: createdAt || new Date().toISOString(),
      count: songs.length,
      songs: songs.map((sb, i) => ({ position: i + 1, song_base: sb })),
    };
    const jsonStr = JSON.stringify(payload, null, 2) + '\n';
    writeBothJson(SETLISTS_DIR, SETLISTS_LOCAL_MIRROR, `${slug}.json`, jsonStr);
    invalidateCachedFile(file);
    res.json({ ok: true, slug });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── AI setlist builder (file + KBM bridge to claude.ai chat) ──────────────
// We do NOT call Anthropic's API directly. Bill already has a Claude.ai
// subscription and prefers driving the browser to spend that quota
// instead of paying per-call for API tokens. The flow:
//
//   1. POST /api/setlist/ai-generate  -- write prompt.txt + library.json
//      under SIMPLE_STEM_ROOT/AI_SETLIST/<job_id>/, kick off the bash
//      bridge script that triggers a Keyboard Maestro macro, and return
//      { job_id } immediately so the browser can poll.
//   2. The KBM macro reads prompt.txt, pastes it into a Claude.ai chat
//      tab in Chrome, waits for the reply, copies it back into
//      response.txt under the same job folder. (Macro lives on the
//      operator's mac; Bill builds it from the contract documented in
//      AI_SETLIST/README.md alongside this codebase.)
//   3. GET /api/setlist/ai-generate/poll/:job_id  -- when response.txt
//      appears, parse the JSON out of it, cross-check song_base values
//      against the library, return the setlist + rationale.
//
// 5-minute soft timeout. The browser polls every 4 s and shows elapsed
// seconds + 'still waiting…' so the operator can see progress.

const AI_SETLIST_DIR = path.join(SIMPLE_STEM_ROOT, 'AI_SETLIST');
try { if (!fs.existsSync(AI_SETLIST_DIR)) fs.mkdirSync(AI_SETLIST_DIR, { recursive: true }); } catch (e) {}

// Shared system prompt + library packaging used by both the API path
// (kept around as a fallback) and the file+KBM bridge.
function aiSetlistBuildPrompt(description, corpus) {
  const SYS = `You are a setlist planner for a working cover band called the Mitchell Park Band. The band's working singers are Bill, Matt, Dan, and JD; other songs may be marked "All" for group vocals or "(unassigned)" if no lead has been chosen yet.

You will receive:
1. The band's full available library as a JSON array. Each song has: song_base (the canonical identifier you MUST return), title, artist, singer_lead, key, bpm, duration_sec, drum_pattern.
2. A free-form description of an upcoming gig with timing, mood, and constraints.

Build a timed, ordered setlist drawing songs ONLY from the supplied library. Respect the user's constraints (time of day, energy arc, genre, singer rotation rules, specific song requests, finishing songs). Compute each song's start time as the gig start time plus the cumulative duration of preceding songs plus ~20 seconds of changeover.

What we care about is the FLOW — the sequence as a single aesthetic object. We do NOT want a per-song justification; we want one substantive rationale that explains the arc.`;

  const SCHEMA = `Return ONLY valid JSON, no prose outside the JSON. Use exactly this schema:

{
  "flow_rationale": "4 to 8 sentences explaining the SHAPE of the setlist as a sequence: how the energy arc moves over time, how keys flow between consecutive songs, how the singer rotation is paced, and what overall aesthetic you went for (e.g. 'classic-rock-that-pulls-you-in-then-keeps-you-dancing'). Call out any constraint you couldn't fully meet and why.",
  "setlist": [
    {
      "time": "6:30 PM",
      "song_base": "exact song_base from the library",
      "title": "exact title from the library",
      "artist": "exact artist from the library",
      "singer": "singer_lead from the library",
      "key": "key from the library",
      "bpm": 124,
      "duration_min": 4
    }
  ]
}

Hard rules:
- song_base MUST appear verbatim in the library JSON. Do not invent songs.
- If the user says "no more than N <singer> songs in a row", enforce that.
- If the user names a specific song that is not in the library, omit it and call it out in flow_rationale.
- Do NOT add per-song "reason" fields. The flow_rationale covers the whole sequence.`;

  const user =
    `Band library (JSON array, ${corpus.length} songs):\n` +
    '```json\n' + JSON.stringify(corpus) + '\n```\n\n' +
    `Gig description from the band leader:\n${description}\n\n` +
    SCHEMA +
    `\n\nReply with the JSON object only — no preamble, no postscript.`;

  return { system: SYS, user };
}

function aiSetlistCollectCorpus() {
  const songs = (libraryCache && libraryCache.data && libraryCache.data.songs) || [];
  return songs
    .filter(s => s.type === 'stems')
    .map(s => ({
      song_base:    s.folderName,
      title:        s.title,
      artist:       s.artist,
      singer_lead:  s.singer_lead || '(unassigned)',
      key:          s.key || '?',
      bpm:          s.practiceBpm || null,
      duration_sec: s.duration || null,
      drum_pattern: s.drum_pattern || null,
    }));
}

// Canonical list of supported chatbots. The IDs are used in URLs, file
// paths, and localStorage keys -- they MUST stay lowercase, ASCII, and
// stable. Display names are operator-facing.
const AI_SETLIST_BOTS = [
  { id: 'claude',     name: 'Claude',     url: 'https://claude.ai/new' },
  { id: 'chatgpt',    name: 'ChatGPT',    url: 'https://chatgpt.com/' },
  { id: 'gemini',     name: 'Gemini',     url: 'https://gemini.google.com/' },
  { id: 'deepseek',   name: 'DeepSeek',   url: 'https://chat.deepseek.com/' },
  { id: 'perplexity', name: 'Perplexity', url: 'https://www.perplexity.ai/' },
  { id: 'grok',       name: 'Grok 3',     url: 'https://grok.com/' },
];
const AI_SETLIST_BOT_IDS = new Set(AI_SETLIST_BOTS.map(b => b.id));

// Helper: parse a raw chatbot reply (may be wrapped in prose) into the
// expected { flow_rationale, setlist } shape. Cross-checks song_base
// values against the live library and drops hallucinations. Returns
// { ok: true, setlist, rationale, total_minutes, dropped_unknown_count }
// or { ok: false, error, raw }.
function aiSetlistParseReply(raw, corpus) {
  const trimmed = String(raw || '').trim();
  let parsed = null;
  try { parsed = JSON.parse(trimmed); }
  catch (e) {
    const first = trimmed.indexOf('{');
    const last  = trimmed.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try { parsed = JSON.parse(trimmed.slice(first, last + 1)); } catch (e2) {}
    }
  }
  if (!parsed || !Array.isArray(parsed.setlist)) {
    return { ok: false, error: 'no JSON setlist found in reply', raw: trimmed.slice(0, 800) };
  }
  const known = new Set(corpus.map(c => c.song_base));
  const cleaned = parsed.setlist.filter(s => s && typeof s.song_base === 'string' && known.has(s.song_base));
  const dropped = parsed.setlist.length - cleaned.length;
  const totalMin = cleaned.reduce((acc, s) => acc + (Number(s.duration_min) || 0), 0);
  return {
    ok: true,
    setlist: cleaned,
    rationale: parsed.flow_rationale || parsed.rationale || '',
    total_minutes: Math.round(totalMin),
    dropped_unknown_count: dropped,
  };
}

app.post('/api/setlist/ai-generate', (req, res) => {
  const description = (req.body && req.body.description || '').toString().trim();
  if (!description) return res.status(400).json({ error: 'need { description }' });
  if (description.length > 6000) return res.status(400).json({ error: 'description too long (cap 6000 chars)' });
  // Bot list: client sends an array of chosen bot ids. Default to all.
  let bots = Array.isArray(req.body && req.body.bots) ? req.body.bots : null;
  if (!bots || !bots.length) bots = AI_SETLIST_BOTS.map(b => b.id);
  bots = bots.filter(b => AI_SETLIST_BOT_IDS.has(b));
  if (!bots.length) return res.status(400).json({ error: 'no valid bots selected' });

  const corpus = aiSetlistCollectCorpus();
  if (corpus.length === 0) return res.status(503).json({ error: 'library is empty; nothing to plan against' });

  const jobId = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14) + '_' + Math.random().toString(36).slice(2, 6);
  const jobDir = path.join(AI_SETLIST_DIR, jobId);
  try { fs.mkdirSync(jobDir, { recursive: true }); }
  catch (e) { return res.status(500).json({ error: 'mkdir failed: ' + e.message }); }

  const { system, user } = aiSetlistBuildPrompt(description, corpus);
  // One prompt file shared across all bots, since every bot gets the
  // same question. The KBM macro (or the operator copy-pasting by hand)
  // reads prompt.txt and pastes the contents into each selected bot.
  const fullPrompt = `${system}\n\n---\n\n${user}\n`;
  try {
    fs.writeFileSync(path.join(jobDir, 'prompt.txt'), fullPrompt);
    fs.writeFileSync(path.join(jobDir, 'library.json'), JSON.stringify(corpus, null, 2));
    fs.writeFileSync(path.join(jobDir, 'meta.json'), JSON.stringify({
      job_id: jobId,
      created_at: new Date().toISOString(),
      description,
      library_size: corpus.length,
      bots,
      status: 'pending',
    }, null, 2));
    // Per-bot subdirs. The KBM macro writes <bot>/response.txt as each
    // bot completes; the poll endpoint reads from these.
    for (const b of bots) {
      const dir = path.join(jobDir, b);
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
    }
  } catch (e) {
    return res.status(500).json({ error: 'write failed: ' + e.message });
  }

  // Kick off the bridge (detached, fire-and-forget). The bridge script
  // gets the job_dir and the comma-separated bot list as its args. The
  // KBM macro can read meta.json directly OR use those args.
  const bridgeScript = path.join(__dirname, '..', 'bin', 'ai_setlist_kbm.sh');
  const fallbackScript = path.join(__dirname, '..', 'ai_setlist_kbm.sh');
  const scriptPath = fs.existsSync(bridgeScript) ? bridgeScript : fallbackScript;
  if (fs.existsSync(scriptPath)) {
    const { spawn } = require('child_process');
    try {
      const child = spawn('bash', [scriptPath, jobDir, bots.join(',')], { detached: true, stdio: 'ignore' });
      child.unref();
      console.log(`[ai-setlist] spawned ${path.basename(scriptPath)} for job ${jobId} (bots: ${bots.join(', ')})`);
    } catch (e) {
      console.warn('[ai-setlist] bridge spawn failed:', e.message);
    }
  } else {
    console.warn(`[ai-setlist] bridge script not found at ${scriptPath} -- per-bot responses must be pasted manually`);
  }

  res.json({
    ok: true,
    job_id: jobId,
    job_dir: jobDir,
    bots,
    library_size: corpus.length,
    poll_url: `/api/setlist/ai-generate/poll/${jobId}`,
  });
});

// Poll endpoint: returns per-bot status. Each bot is one of:
//   pending — no <bot>/response.txt yet
//   ready   — response parsed cleanly, includes setlist + rationale
//   error   — response present but unparseable; includes raw text
// The overall job is "ready" once at least one bot has produced a
// parseable reply (the operator can still wait for more).
app.get('/api/setlist/ai-generate/poll/:job_id', (req, res) => {
  const jobId = String(req.params.job_id).replace(/[^A-Za-z0-9_]/g, '');
  if (!jobId) return res.status(400).json({ error: 'bad job_id' });
  const jobDir = path.join(AI_SETLIST_DIR, jobId);
  if (!fs.existsSync(jobDir)) return res.status(404).json({ error: 'unknown job_id' });
  const metaFile = path.join(jobDir, 'meta.json');
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (e) {}
  const createdAt = meta.created_at ? Date.parse(meta.created_at) : Date.now();
  const elapsedSec = Math.round((Date.now() - createdAt) / 1000);
  const botIds = Array.isArray(meta.bots) ? meta.bots : AI_SETLIST_BOTS.map(b => b.id);

  const corpus = aiSetlistCollectCorpus();
  const bots = {};
  let anyReady = false;
  let allDone  = true;

  for (const id of botIds) {
    const botDir = path.join(jobDir, id);
    const responseFile = path.join(botDir, 'response.txt');
    if (!fs.existsSync(responseFile)) {
      bots[id] = { status: 'pending' };
      allDone = false;
      continue;
    }
    let raw = '';
    try { raw = fs.readFileSync(responseFile, 'utf8'); }
    catch (e) { bots[id] = { status: 'error', error: 'read failed: ' + e.message }; continue; }
    const parsed = aiSetlistParseReply(raw, corpus);
    if (!parsed.ok) {
      bots[id] = { status: 'error', error: parsed.error, raw: parsed.raw };
      continue;
    }
    bots[id] = {
      status: 'ready',
      setlist: parsed.setlist,
      rationale: parsed.rationale,
      total_minutes: parsed.total_minutes,
      dropped_unknown_count: parsed.dropped_unknown_count,
    };
    anyReady = true;
  }

  res.json({
    job_id: jobId,
    elapsed_sec: elapsedSec,
    overall: anyReady ? (allDone ? 'ready' : 'partial') : 'pending',
    bots,
    library_size: corpus.length,
  });
});

// Manual paste endpoint: the operator runs a chatbot themselves
// (because they don't have a KBM macro for it, or the macro failed)
// and pastes the reply into the per-bot card in the portal. This
// writes the text to <jobDir>/<bot>/response.txt so the next poll
// picks it up alongside any other bot replies.
app.post('/api/setlist/ai-generate/paste/:job_id/:bot', (req, res) => {
  const jobId = String(req.params.job_id).replace(/[^A-Za-z0-9_]/g, '');
  const bot   = String(req.params.bot).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!jobId || !AI_SETLIST_BOT_IDS.has(bot)) return res.status(400).json({ error: 'bad job_id or bot' });
  const jobDir = path.join(AI_SETLIST_DIR, jobId);
  const botDir = path.join(jobDir, bot);
  if (!fs.existsSync(jobDir)) return res.status(404).json({ error: 'unknown job_id' });
  const text = (req.body && req.body.text || '').toString();
  if (!text.trim()) return res.status(400).json({ error: 'need { text }' });
  try {
    if (!fs.existsSync(botDir)) fs.mkdirSync(botDir, { recursive: true });
    fs.writeFileSync(path.join(botDir, 'response.txt'), text);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Expose the supported bot list to the client so the checkboxes stay
// in sync with the server's allow-list without hard-coding it on both
// sides.
app.get('/api/setlist/ai-bots', (req, res) => {
  res.json({ bots: AI_SETLIST_BOTS });
});

// Version status: what the running process booted with, what's on disk now, and
// whether they differ (→ an update is staged and a restart will pick it up).
app.get('/api/version', (req, res) => {
  // Memoized disk version (no-internet mandate): the raw read stats
  // Drive files. The 60 s async refresher keeps this current enough.
  const disk = readDiskVersionMemo();
  res.json({
    running: BOOT_VERSION,
    available: disk,
    updateAvailable: disk !== 'unknown' && disk !== BOOT_VERSION,
  });
});

// Restart-script resolution (bug fix 2026-07-02): /api/restart used to run
// performer.sh from the DATA root (~/ClaudeDrive/simpleStem) — a stale Drive
// copy, NOT the git clone this server was launched from. Result observed in
// regression: the endpoint killed the server and nothing came back up.
// Prefer the performer.sh sitting next to this code (…/bt-construction-kit/..),
// fall back to the data root only if the clone copy is missing.
function resolveRestartScript() {
  const codeRoot = path.join(__dirname, '..');
  const candidates = [
    { root: codeRoot, script: path.join(codeRoot, 'performer.sh') },
    { root: SIMPLE_STEM_ROOT_FOR_VERSION(), script: path.join(SIMPLE_STEM_ROOT_FOR_VERSION(), 'performer.sh') },
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c.script)) return c; } catch (e) {}
  }
  return { root: null, script: null };
}

// Apply a staged update: relaunch via performer.sh so the new code runs. The
// restart is spawned DETACHED — it must outlive this very process (which it's
// about to kill + restart). We reply first, then trigger it a moment later.
app.post('/api/update', (req, res) => {
  const { root, script } = resolveRestartScript();
  if (!script) {
    return res.status(500).json({ error: 'performer.sh not found (code clone or data root)' });
  }
  res.json({ ok: true, restarting: true, to: readDiskVersion() });
  // Give the response time to flush, then restart out-of-band.
  setTimeout(() => {
    try {
      const child = spawn('bash', [script, 'restart'], {
        cwd: root, detached: true, stdio: 'ignore',
        env: { ...process.env, PORT: String(PORT) },
      });
      child.unref();   // don't let it tie to this dying process
    } catch (e) {
      console.error('[update] restart spawn failed:', e.message);
    }
  }, 300);
});

// Unconditional restart — same dispatch as /api/update but with no version
// guard. The sidebar Restart button posts here when the operator wants to
// recycle the server (e.g. after editing code, or when the portal feels
// stuck). The new process is double-forked so the parent dying mid-script
// won't take it down.
app.post('/api/restart', (req, res) => {
  const { root, script } = resolveRestartScript();
  if (!script) {
    return res.status(500).json({ error: 'performer.sh not found (code clone or data root)' });
  }
  res.json({ ok: true, restarting: true });
  setTimeout(() => {
    try {
      const child = spawn('bash', [script, 'restart'], {
        cwd: root, detached: true, stdio: 'ignore',
        env: { ...process.env, PORT: String(PORT) },
      });
      child.unref();
    } catch (e) { console.error('[restart] spawn failed:', e.message); }
  }, 300);
});

// Kick coreaudiod — software equivalent of unplugging the XR18 USB cable.
// macOS launchd respawns the daemon immediately; Core Audio re-binds to the
// XR18's still-running USB endpoint, breaking the stale handshake that
// silently swallows audio when app-switching between Logic and Chrome.
// REQUIRES a one-time passwordless sudoers entry so the server (running as
// the operator's user, not root) can issue the kill without an interactive
// password prompt mid-gig:
//
//   sudo visudo -f /etc/sudoers.d/simplestem-coreaudio
//
// Then add ONE line, replacing wbn with your username:
//
//   wbn ALL=(root) NOPASSWD: /usr/bin/killall coreaudiod
//
// `sudo -n` ("non-interactive") then succeeds; missing entry => exit 1
// with "a password is required" on stderr, which we surface to the UI.
// ── LOOP OVERDUB SESSIONS (Bill 2026-07-05) ───────────────────────────────
// The portal's overdub looper records takes (WAV, from the browser's capture
// of BlackHole / an XR18 pair) and persists them per song + section:
//   STEMS/<base>/loops/<sessionId>/layerN_<name>_<stamp>.m4a   (fast-start)
//   STEMS/<base>/loops/<sessionId>/loop.json                    (manifest)
// WAV arrives raw (express.raw) to dodge JSON size limits; ffmpeg transcodes
// to the house format (AAC 256k, +faststart, brand mp42). Layer audio is
// served cache-first like every other hot audio path.
const AUDIO_CACHE_LOOPSESS = path.join(AUDIO_CACHE_DIR, 'LOOPSESS');
try { fs.mkdirSync(AUDIO_CACHE_LOOPSESS, { recursive: true }); } catch (e) {}

function loopSessDir(base, sessionId) {
  const s1 = safeSongDir(base);
  if (!s1) return null;
  if (!/^[A-Za-z0-9_\-]+$/.test(sessionId || '')) return null;
  return { songDir: s1.dir, base: s1.b, dir: path.join(s1.dir, 'loops', sessionId) };
}

async function readLoopManifest(dir) {
  try { return JSON.parse(await fsp.readFile(path.join(dir, 'loop.json'), 'utf8')); }
  catch (e) { return null; }
}

// Save one layer. Metadata rides in query params; body is the raw WAV.
app.post('/api/loop-session/:base/:sessionId/layer',
  express.raw({ type: 'application/octet-stream', limit: '128mb' }),
  async (req, res) => {
    const t0 = Date.now();
    const ls = loopSessDir(req.params.base, req.params.sessionId);
    if (!ls) return res.status(400).json({ ok: false, error: 'bad base/session id' });
    const name = String(req.query.name || 'layer').replace(/[^A-Za-z0-9_\-]/g, '_').slice(0, 40) || 'layer';
    const meta = {
      sectionStart: Number(req.query.sectionStart) || 0,
      sectionEnd: Number(req.query.sectionEnd) || 0,
      bpm: Number(req.query.bpm) || null,
      cycles: Number(req.query.cycles) || 1,
      rate: Number(req.query.rate) || 1,
      latencyMs: Number(req.query.latencyMs) || 0,
    };
    if (!req.body || !req.body.length) return res.status(400).json({ ok: false, error: 'empty body' });
    try {
      await fsp.mkdir(ls.dir, { recursive: true });
      const manifest = (await readLoopManifest(ls.dir)) || {
        base: ls.base, sessionId: req.params.sessionId,
        createdAt: new Date().toISOString(),
        sectionStart: meta.sectionStart, sectionEnd: meta.sectionEnd,
        bpm: meta.bpm, layers: [],
      };
      const n = manifest.layers.length + 1;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileBase = `layer${n}_${name}_${stamp}`;
      // WAV to LOCAL scratch first (never encode against the Drive mount —
      // a Drive-sync race).
      const os2 = require('os');
      const scratchWav = path.join(os2.tmpdir(), `simplestem_od_${process.pid}_${Date.now()}.wav`);
      const scratchM4a = scratchWav.replace(/\.wav$/, '.m4a');
      await fsp.writeFile(scratchWav, req.body);
      const { execFile } = require('child_process');
      await new Promise((resolve, reject) => {
        execFile('ffmpeg', ['-y', '-loglevel', 'error', '-i', scratchWav,
          '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', '-brand', 'mp42',
          scratchM4a], { timeout: 60000 }, (err) => err ? reject(err) : resolve());
      });
      const outFile = `${fileBase}.m4a`;
      await fsp.copyFile(scratchM4a, path.join(ls.dir, outFile));
      try { await fsp.unlink(scratchWav); } catch (e) {}
      try { await fsp.unlink(scratchM4a); } catch (e) {}
      const layer = { n, name, file: outFile, addedAt: new Date().toISOString(),
                      cycles: meta.cycles, rate: meta.rate, latencyMs: meta.latencyMs, gain: 1 };
      manifest.layers.push(layer);
      await fsp.writeFile(path.join(ls.dir, 'loop.json'), JSON.stringify(manifest, null, 2) + '\n');
      console.log(`[loop-session] ${ls.base}/${req.params.sessionId} += ${outFile} (${req.body.length} bytes wav, ${Date.now() - t0}ms)`);
      res.json({ ok: true, layer, manifest });
    } catch (e) {
      console.warn('[loop-session] save failed:', e.message);
      res.status(500).json({ ok: false, error: e.message });
    }
  });

// List sessions for a song (newest first), with manifests.
app.get('/api/loop-session/:base', async (req, res) => {
  const s1 = safeSongDir(req.params.base);
  if (!s1) return res.status(400).json({ ok: false, error: 'bad base' });
  const loopsDir = path.join(s1.dir, 'loops');
  try {
    const entries = await Promise.race([
      fsp.readdir(loopsDir, { withFileTypes: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-stall')), 3000)),
    ]).catch(() => []);
    const sessions = [];
    for (const d of entries) {
      if (!d.isDirectory()) continue;
      const m = await readLoopManifest(path.join(loopsDir, d.name));
      if (m) sessions.push(m);
    }
    sessions.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    res.json({ ok: true, sessions });
  } catch (e) { res.json({ ok: true, sessions: [] }); }
});

// Serve a layer's audio — cache-first like every hot audio path.
app.get('/api/audio/loop-layer/:base/:sessionId/:file', async (req, res) => {
  const ls = loopSessDir(req.params.base, req.params.sessionId);
  const f = req.params.file;
  if (!ls || !/^[A-Za-z0-9_\-]+\.m4a$/.test(f)) return res.status(400).send('bad path');
  const sourcePath = path.join(ls.dir, f);
  const cachePath = path.join(AUDIO_CACHE_LOOPSESS, ls.base, req.params.sessionId, f);
  try { fs.mkdirSync(path.dirname(cachePath), { recursive: true }); } catch (e) {}
  return sendCachedAudio(req, res, sourcePath, cachePath);
});

// Remove a layer (UNDO). Deletes the m4a + manifest entry.
app.delete('/api/loop-session/:base/:sessionId/layer/:file', async (req, res) => {
  const ls = loopSessDir(req.params.base, req.params.sessionId);
  const f = req.params.file;
  if (!ls || !/^[A-Za-z0-9_\-]+\.m4a$/.test(f)) return res.status(400).json({ ok: false, error: 'bad path' });
  try {
    const manifest = await readLoopManifest(ls.dir);
    if (!manifest) return res.status(404).json({ ok: false, error: 'no manifest' });
    manifest.layers = manifest.layers.filter(l => l.file !== f);
    await fsp.unlink(path.join(ls.dir, f)).catch(() => {});
    await fsp.unlink(path.join(AUDIO_CACHE_LOOPSESS, ls.base, req.params.sessionId, f)).catch(() => {});
    await fsp.writeFile(path.join(ls.dir, 'loop.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`[loop-session] ${ls.base}/${req.params.sessionId} -= ${f}`);
    res.json({ ok: true, manifest });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Wi-Fi radio control (Bill 2026-07-04) ──────────────────────────────────
// At gigs the rig is offline by design: the portal is localhost, stems live
// in ~/.bt-cache, and XR18 control rides Ethernet. Killing the radio removes
// a whole class of network churn (mDNS, Drive sync retries, captive-portal
// probing) implicated in audio trouble, and forces link-local addressing.
// The header WIFI pill calls these; localhost-only server, no auth needed.
let _wifiDevice = null;
function wifiDevice(cb) {
  if (_wifiDevice) return cb(null, _wifiDevice);
  const { execFile } = require('child_process');
  execFile('networksetup', ['-listallhardwareports'], { timeout: 4000 }, (err, out) => {
    if (err) return cb(err);
    const m = /Hardware Port: Wi-Fi\nDevice: (\S+)/.exec(String(out));
    if (!m) return cb(new Error('no Wi-Fi hardware port found'));
    _wifiDevice = m[1];
    cb(null, _wifiDevice);
  });
}
app.get('/api/system/wifi', (req, res) => {
  const { execFile } = require('child_process');
  wifiDevice((err, dev) => {
    if (err) return res.status(500).json({ ok: false, error: err.message });
    execFile('networksetup', ['-getairportpower', dev], { timeout: 4000 }, (e2, out) => {
      if (e2) return res.status(500).json({ ok: false, error: e2.message });
      res.json({ ok: true, device: dev, on: /:\s*On/i.test(String(out)) });
    });
  });
});
app.post('/api/system/wifi', (req, res) => {
  const { execFile } = require('child_process');
  const want = !!(req.body && req.body.on);
  wifiDevice((err, dev) => {
    if (err) return res.status(500).json({ ok: false, error: err.message });
    execFile('networksetup', ['-setairportpower', dev, want ? 'on' : 'off'], { timeout: 6000 }, (e2) => {
      if (e2) return res.status(500).json({ ok: false, error: e2.message });
      console.log(`[wifi] radio switched ${want ? 'ON' : 'OFF'} (${dev})`);
      res.json({ ok: true, device: dev, on: want });
    });
  });
});

app.post('/api/audio/kick-coreaudio', (req, res) => {
  const { spawn } = require('child_process');
  logDebugEvent('kick-coreaudio-start', {});
  const child = spawn('sudo', ['-n', '/usr/bin/killall', 'coreaudiod']);
  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  child.on('close', code => {
    if (code === 0) {
      logDebugEvent('kick-coreaudio-ok', {});
      res.json({ ok: true });
    } else {
      const msg = stderr.trim() || `sudo killall coreaudiod exited ${code}`;
      logDebugEvent('kick-coreaudio-fail', { code, stderr: msg });
      res.status(500).json({
        error: msg,
        hint: 'Add a passwordless sudoers entry: see /api/audio/kick-coreaudio source for the one-line config.',
      });
    }
  });
  child.on('error', e => {
    logDebugEvent('kick-coreaudio-spawn-error', { error: e.message });
    res.status(500).json({ error: `spawn failed: ${e.message}` });
  });
});

// Debug snapshot log — append-only JSON-lines file. The client's "Snapshot"
// button POSTs the full audio state here before/after each step in the
// XR18 recovery protocol so Claude can read it later via the Read tool.
// One line per snapshot, no rotation (file is small per session and
// gig-tagged transitions are the interesting parts).
const DEBUG_SNAPSHOT_PATH = path.join(os.homedir(), '.simpleStem-catalog', 'debug-snapshots.log');
app.post('/api/debug/snapshot', (req, res) => {
  try {
    const dir = path.dirname(DEBUG_SNAPSHOT_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const payload = { server_when: new Date().toISOString(), ...req.body };
    fs.appendFileSync(DEBUG_SNAPSHOT_PATH, JSON.stringify(payload) + '\n');
    res.json({ ok: true, path: DEBUG_SNAPSHOT_PATH });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Helper: append a server-side diagnostic event to the same log so the
// client-side snapshots and server-side actions interleave on disk.
function logDebugEvent(label, details) {
  try {
    const dir = path.dirname(DEBUG_SNAPSHOT_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const payload = { server_when: new Date().toISOString(), source: 'server', label, ...details };
    fs.appendFileSync(DEBUG_SNAPSHOT_PATH, JSON.stringify(payload) + '\n');
  } catch (e) {}
}

// Spoken sound-check words. macOS `say` renders each label to an .aiff,
// ffmpeg transcodes to .m4a, both cached on disk per-word. First request
// for a given word is ~600 ms (synthesis + transcode); subsequent requests
// stream from cache. Used by the upgraded Sound Check button to play
// "Left", "Right", "Voice", "Drums", "Bass", "Guitar", "Piano", "Other"
// on each of the eight named XR18 outputs so the operator can verify by
// ear that the right stem is on the right channel.
const SC_WORD_CACHE_DIR = path.join(os.homedir(), '.simpleStem-cache', 'soundcheck');
const SC_WORDS = {
  left: 'Left', right: 'Right',
  one: 'One', two: 'Two', three: 'Three',
  four: 'Four', five: 'Five', six: 'Six',
  // Kept for backward-compat with any old cached request:
  voice: 'Voice', drums: 'Drums', bass: 'Bass',
  guitar: 'Guitar', piano: 'Piano', other: 'Other',
  test: 'Test',
};
app.get('/api/audio/soundcheck-word/:word', (req, res) => {
  const word = String(req.params.word || '').toLowerCase();
  const text = SC_WORDS[word];
  if (!text) return res.status(404).send('unknown word');
  const out = path.join(SC_WORD_CACHE_DIR, `${word}.m4a`);
  const serve = () => {
    res.set('Content-Type', 'audio/mp4');
    res.set('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(out).pipe(res);
  };
  if (fs.existsSync(out) && fs.statSync(out).size > 0) return serve();
  try { fs.mkdirSync(SC_WORD_CACHE_DIR, { recursive: true }); } catch (e) {}
  const aiff = path.join(SC_WORD_CACHE_DIR, `${word}.aiff`);
  const { execFile } = require('child_process');
  // `say -r 180` is moderately fast — clear without dragging out the
  // sound check. `-v` left default (system voice) so users hear the
  // voice their Mac already uses.
  execFile('say', ['-r', '180', '-o', aiff, text], (err) => {
    if (err) return res.status(500).send(`say failed: ${err.message}`);
    execFile('ffmpeg', ['-y', '-i', aiff, '-c:a', 'aac', '-b:a', '64k', out], (err2) => {
      try { fs.unlinkSync(aiff); } catch (e) {}
      if (err2) return res.status(500).send(`ffmpeg failed: ${err2.message}`);
      serve();
    });
  });
});

// Set macOS default audio output device by name. Used by the "Preset:
// Stereo" / "Preset: Spread to 6 Stems" buttons so the operator can
// flip the entire rig (Chrome → speakers vs Chrome → XR18) with one
// click instead of trudging through System Settings → Sound. Requires
// the switchaudio-osx Homebrew package:
//
//   brew install switchaudio-osx
//
// If SwitchAudioSource isn't on PATH we return a structured 200 with
// `switched: false` so the client can surface a clean "install this"
// hint without treating it as a hard failure.
app.post('/api/audio/set-output', (req, res) => {
  const { spawn, spawnSync } = require('child_process');
  const name = (req.body && req.body.name && String(req.body.name).trim()) || '';
  if (!name) return res.status(400).json({ ok: false, error: 'name required (e.g. "XR18" or "MacBook Pro Speakers")' });
  // PATH on a GUI-launched Node misses /usr/local/bin and /opt/homebrew/bin
  // by default; check both explicitly. Take the first one that exists.
  const fs = require('fs');
  const candidates = ['/opt/homebrew/bin/SwitchAudioSource', '/usr/local/bin/SwitchAudioSource'];
  const bin = candidates.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
  if (!bin) {
    return res.json({
      ok: false,
      switched: false,
      error: 'SwitchAudioSource is not installed.',
      hint: 'Install on the Performer with: brew install switchaudio-osx',
    });
  }
  // -s <name> sets the default output device; -t output limits to outputs
  // so a same-named INPUT (rare) can't be picked instead.
  const child = spawn(bin, ['-s', name, '-t', 'output']);
  let stderr = '', stdout = '';
  child.stdout.on('data', d => { stdout += d.toString(); });
  child.stderr.on('data', d => { stderr += d.toString(); });
  child.on('close', code => {
    if (code === 0) {
      // Confirm by asking SwitchAudioSource what the current default
      // output is now. Lets the client display the truth instead of
      // assuming the requested device took.
      let current = null;
      try {
        const r = spawnSync(bin, ['-c', '-t', 'output'], { encoding: 'utf8' });
        if (r.status === 0) current = (r.stdout || '').trim();
      } catch (e) {}
      logDebugEvent('set-output-ok', { requested: name, current });
      res.json({ ok: true, switched: true, requested: name, current });
    } else {
      const msg = (stderr || stdout || '').trim() || `SwitchAudioSource exited ${code}`;
      logDebugEvent('set-output-fail', { requested: name, error: msg });
      res.status(500).json({
        ok: false,
        switched: false,
        error: msg,
        hint: msg.match(/could not find an audio device/i)
          ? `No output device named "${name}" was found. Check the spelling (case-sensitive) or list devices on the Performer: SwitchAudioSource -a -t output`
          : undefined,
      });
    }
  });
  child.on('error', e => {
    res.status(500).json({ ok: false, switched: false, error: `spawn failed: ${e.message}` });
  });
});

// XR18 device status — interrogates macOS via system_profiler so we can
// truthfully say "XR18 is connected" on page load, BEFORE the user has
// triggered the Web Audio context with a click. Web Audio can't tell us
// the device channel count until the AudioContext is resumed by a
// gesture; system_profiler can, with no user interaction.
//
// Returns:
//   { ok: true, present, isDefaultOutput, deviceName, channels }
//
// `present` — XR18 hardware visible to macOS.
// `isDefaultOutput` — XR18 is the macOS default output device.
// `channels` — number of output channels the device exposes (18 for XR18).
//
// On non-macOS or system_profiler failure, returns { ok: false, error } and
// the client falls back to the Web Audio probe.
// Two-stage probe. Stage 1 (ioreg) is FAST (~50-100ms) and tells us
// whether the XR18 is on a USB bus — no parsing of nested JSON. Stage 2
// (system_profiler) is SLOW (1-3 sec) and tells us which output device
// macOS has selected by default. We run them in parallel and cache for
// 1.5 sec server-side so multiple clients (or the 2-sec poll on this
// one) don't slam the system.
let _xr18CacheAt = 0;
let _xr18Cache = null;
app.get('/api/audio/xr18-status', (req, res) => {
  if (_xr18Cache && (Date.now() - _xr18CacheAt) < 1500) {
    return res.json({ ..._xr18Cache, cached: true });
  }
  const { execFile } = require('child_process');
  const runIoreg = new Promise(resolve => {
    execFile('/bin/sh', ['-c', 'ioreg -p IOUSB -l 2>/dev/null'], { timeout: 2500 }, (err, stdout) => {
      if (err) return resolve({ ok: false, err: err.message });
      // Look for "USB Product Name" = "XR18" / "BEHRINGER ..." lines.
      const hit = /(XR18|BEHRINGER)/i.test(stdout || '');
      resolve({ ok: true, present: hit });
    });
  });
  const runProfiler = new Promise(resolve => {
    execFile('/usr/sbin/system_profiler', ['SPAudioDataType', '-json'], { timeout: 6000 }, (err, stdout) => {
      if (err) return resolve({ ok: false, err: err.message });
      let data;
      try { data = JSON.parse(stdout); }
      catch (e) { return resolve({ ok: false, err: 'unparseable system_profiler output: ' + e.message }); }
      // The structure varies by macOS version; walk every nested _items
      // array and look for the XR18 + the default-output flag wherever
      // they appear.
      let xr18 = null, defaultOutputName = null;
      // macOS reports TWO defaults: the audio-output device (where playback
      // goes) and the system device (alerts/UI sounds). Keys observed on
      // macOS 14/15:
      //   coreaudio_default_audio_output_device = spaudio_yes  <-- this one
      //   coreaudio_default_audio_system_device = spaudio_yes  <-- NOT this
      // We must require BOTH "default" AND "output" in the key — matching on
      // "audio" alone bleeds the system-device flag onto whatever device
      // owns it (often the laptop speakers) and overwrites the real answer.
      const looksLikeYes = (v) => {
        if (v == null) return false;
        if (v === true) return true;
        if (typeof v === 'number' && v) return true;
        const s = String(v).toLowerCase();
        return s === 'spaudio_yes' || s === 'yes' || s === 'true' || s === '1';
      };
      const walk = (node) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        const name = node._name || '';
        if (/xr18|behringer/i.test(name)) xr18 = xr18 || node;
        for (const k of Object.keys(node)) {
          const lk = k.toLowerCase();
          if (lk.includes('default') && lk.includes('output')) {
            if (looksLikeYes(node[k]) && name) defaultOutputName = name;
          }
          if (k === '_items' || k === 'SPAudioDataType' || k === 'items') walk(node[k]);
        }
      };
      walk(data);
      // Channel count — modern macOS uses `coreaudio_device_output` (a bare
      // integer, no "channels" suffix). Older versions used
      // `coreaudio_device_output_channels`. Try the known keys first, then
      // fall back to any output-ish key that isn't actually input/source.
      let channels = 0;
      if (xr18) {
        for (const k of ['coreaudio_device_output', 'coreaudio_device_output_channels']) {
          if (xr18[k] != null) {
            const n = parseInt(xr18[k], 10);
            if (n > 0) { channels = n; break; }
          }
        }
        if (!channels) {
          for (const k of Object.keys(xr18)) {
            const lk = k.toLowerCase();
            if (lk.includes('output') && !lk.includes('input') &&
                !lk.includes('source') && !lk.includes('default')) {
              const n = parseInt(xr18[k], 10);
              if (n > 0) { channels = n; break; }
            }
          }
        }
      }
      resolve({
        ok: true,
        present: !!xr18,
        deviceName: xr18 ? xr18._name : null,
        defaultOutputName,
        channels,
        isDefaultOutput: !!(xr18 && defaultOutputName && /xr18|behringer/i.test(defaultOutputName)),
      });
    });
  });
  Promise.all([runIoreg, runProfiler]).then(([ioreg, prof]) => {
    // Prefer system_profiler's data because it has channel count + default
    // output info. Use ioreg as a fast confirmation OR fallback when
    // system_profiler is dead. If both fail, report ok:false with both
    // errors so the client can surface them.
    let payload;
    if (prof.ok) {
      payload = {
        ok: true,
        present: prof.present || (ioreg.ok && ioreg.present),
        deviceName: prof.deviceName,
        defaultOutputName: prof.defaultOutputName,
        channels: prof.channels,
        isDefaultOutput: prof.isDefaultOutput,
        source: 'system_profiler',
      };
    } else if (ioreg.ok) {
      payload = {
        ok: true,
        present: ioreg.present,
        deviceName: ioreg.present ? 'BEHRINGER XR18 (via ioreg)' : null,
        defaultOutputName: null,
        channels: ioreg.present ? 18 : 0,
        // We don't know if XR18 is the default output without system_profiler;
        // assume it IS if it's connected so the operator doesn't get a
        // false alarm.
        isDefaultOutput: ioreg.present,
        source: 'ioreg-fallback',
        warning: 'system_profiler failed: ' + (prof.err || 'unknown'),
      };
    } else {
      payload = {
        ok: false,
        error: 'Both probes failed',
        ioregError: ioreg.err,
        profilerError: prof.err,
      };
    }
    _xr18Cache = payload;
    _xr18CacheAt = Date.now();
    res.json(payload);
  });
});

// Health probe — extremely cheap, no Drive, no FS scan. The client spinner
// uses it to distinguish "server is up but library is still loading" from
// "server itself is not answering". Useful during boot when /api/library is
// still warming the cache.
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    pid: BOOT_PID,
    bootVersion: BOOT_VERSION,
    uptimeMs: Date.now() - BOOT_T0,
    libraryReady: !!(libraryCache && libraryCache.data && Array.isArray(libraryCache.data.songs) && libraryCache.data.songs.length > 0),
    librarySongs: (libraryCache && libraryCache.data && libraryCache.data.songs) ? libraryCache.data.songs.length : 0,
    // No-internet mandate: count of sync Drive fs calls observed during
    // request handling since boot. MUST be 0; the gig test fails otherwise.
    driveSyncViolations,
    driveSyncViolationLast,
  });
});

// =====================================================================
// PER-SONG management: metadata / delete / re-fetch.
// :base is the STEMS folder name (the canonical song_base, e.g.
// Valerie_Amy_Winehouse). All paths are validated to stay inside the
// library — no traversal, no touching anything but this song's own files.
// =====================================================================
function safeSongDir(base) {
  const b = path.basename(base);                 // strip any path components
  const dir = path.join(STEMS_DIR, b);
  if (!dir.startsWith(STEMS_DIR + path.sep)) return null;   // guard traversal
  return { b, dir };
}

// Full metadata for one song, and what is in its folder: the six stems, the six kit pieces and the
// original stereo, all m4a (bug sweep 2026-11-23: this looked for the retired .wav stems, the retired
// M4A mixdowns and source.wav, so the song modal said "stems: none" for every song). Drive is read
// async on a short budget; the gig cache answers for the audio files when Drive does not.
app.get('/api/song/:base/metadata', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  let txt = null, missing = false;
  try { txt = await driveRace(fsp.readFile(mp, 'utf8'), 5000); } catch (e) { missing = !!(e && e.code === 'ENOENT'); }
  if (txt == null) return res.status(missing ? 404 : 503).json({ error: missing ? 'no metadata.json for this song' : 'Drive did not answer in time' });
  try {
    const meta = JSON.parse(txt);
    const size = async (p) => { try { return (await driveRace(fsp.stat(p), 1500)).size; } catch (e) { return -1; } };
    const have = async (name) => (await size(path.join(AUDIO_CACHE_STEMS, s.b, `${name}.m4a`))) > 0 || (await size(path.join(s.dir, `${name}.m4a`))) > 0;
    const stems = [], kit = [];
    for (const x of SIX_STEM_NAMES) if (await have(x)) stems.push(x);
    for (const x of ['kick', 'snare', 'toms', 'hihat', 'cymbals', 'percussion']) if (await have(x)) kit.push(x);
    let sourceBytes = await size(path.join(s.dir, `${s.b}_SOURCE.m4a`));
    if (sourceBytes < 0) sourceBytes = await size(path.join(AUDIO_CACHE_SONG_SOURCES, `${s.b}_SOURCE.m4a`));
    res.json({ base: s.b, metadata: meta, artifacts: { stems, kit, hasSource: sourceBytes >= 0, sourceBytes: sourceBytes >= 0 ? sourceBytes : null } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Per-song MIDI automation ────────────────────────────────────────────────
// The portal lets the user click on a song's waveform to drop MIDI events at
// specific times (Program Changes to the Helix, fader CCs to the XR18, etc.).
// Events live inside the song's metadata.json under an `automation` array
// sorted by timestamp. Stored shape (per event):
//   { t: <seconds>, device: "helix"|"logic"|"xr18", type: "pc"|"cc",
//     channel: 1..16, program: 0..127, controller: 0..127, value: 0..127,
//     label: "Big Lead" }
// ── Bounded Drive metadata I/O (2026-08-16 gig wedge) ────────────────────
// At the venue there is no internet, and a sync fs call on a CloudStorage
// path can block Node's single thread for 30+ seconds. The song-load path
// did exactly that (automation GET + recents), so the portal froze solid
// and even the reset button's requests queued behind the block. Every
// metadata touch in a request path now uses fs.promises (threadpool, the
// event loop stays free) raced against a hard budget. Reads degrade to
// empty payloads with driveTimeout:true; writes fail loud with a 503.
const DRIVE_IO_BUDGET_MS = 1500;
function driveRace(p, ms) {
  return Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error('drive-timeout')), ms || DRIVE_IO_BUDGET_MS)),
  ]);
}
// Bill 2026-12-27: the hourly cache jobs used fs.existsSync on a Drive folder, which freezes the
// whole server while Drive is slow (the DRIVE-SYNC-VIOLATION lines in the log). This asks the same
// question without blocking; a Drive that does not answer in 3 s counts as "not there" and the job
// skips this hour.
async function driveDirExists(p) {
  try { await driveRace(fsp.access(p), 3000); return true; } catch (e) { return false; }
}
// ── Local-first song config (Bill 2026-12-28) ─────────────────────────────────────────────────────
// "SAVE to local disk, queue it for Google Drive, and a Sync button writes it, but not during a gig."
// Every edit to a song's metadata.json (mutes and levels, pitch, sections, lyric placement, singer ...)
// goes through writeMetaBounded. It now writes ONLY a local file, ~/.simpleStem-catalog/config/songs/<base>.json
// {base, meta: the whole last-known metadata, dirty: [the keys edited here and not yet on Drive]}, and never
// touches Drive. readMetaBounded gives back Drive's copy with the dirty keys laid over it; when Drive does not
// answer it gives the local copy instead of failing. POST /api/config-sync writes the dirty keys, and only
// those, into the song's metadata.json on Drive, so what the Librarian wrote there stays.
const CFG_SONG_DIR = path.join(os.homedir(), '.simpleStem-catalog', 'config', 'songs');
try { fs.mkdirSync(CFG_SONG_DIR, { recursive: true }); } catch (e) {}
const _cfgDirty = new Set();   // bases with edits not yet on Drive
try {
  for (const f of fs.readdirSync(CFG_SONG_DIR)) {
    if (!f.endsWith('.json')) continue;
    try { const j = JSON.parse(fs.readFileSync(path.join(CFG_SONG_DIR, f), 'utf8')); if (j && Array.isArray(j.dirty) && j.dirty.length) _cfgDirty.add(j.base); } catch (e) {}
  }
} catch (e) {}
const _cfgClone = (o) => JSON.parse(JSON.stringify(o));
const _cfgSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function cfgBaseOf(mp) {
  const d = path.dirname(mp);
  if (path.basename(mp) !== 'metadata.json' || path.resolve(path.dirname(d)) !== path.resolve(STEMS_DIR)) return null;
  const b = path.basename(d);
  return /^[^/\\.][^/\\]*$/.test(b) ? b : null;
}
function cfgLoad(base) { try { return JSON.parse(fs.readFileSync(path.join(CFG_SONG_DIR, base + '.json'), 'utf8')); } catch (e) { return null; } }
function cfgSave(rec) {
  const f = path.join(CFG_SONG_DIR, rec.base + '.json'), tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rec));
  fs.renameSync(tmp, f);
  if (rec.dirty && rec.dirty.length) _cfgDirty.add(rec.base); else _cfgDirty.delete(rec.base);
}
function cfgDrop(base) { try { fs.rmSync(path.join(CFG_SONG_DIR, base + '.json'), { force: true }); } catch (e) {} _cfgDirty.delete(base); }
// A song renamed: its local record follows it (title and artist updated when given).
function cfgRename(from, to, title, artist) {
  const rec = cfgLoad(from);
  if (!rec) return;
  if (from !== to) cfgDrop(from);
  rec.base = to;
  if (rec.meta) { if (title != null) rec.meta.title = title; if (artist != null) rec.meta.artist = artist; }
  cfgSave(rec);
}
function cfgOverlay(meta, rec) {
  if (rec && Array.isArray(rec.dirty) && rec.meta) for (const k of rec.dirty) { if (k in rec.meta) meta[k] = _cfgClone(rec.meta[k]); else delete meta[k]; }
  return meta;
}
let _driveHealth = { ok: true, at: 0 };   // set by the 60 s 'drive-health' probe
let _driveStallAt = 0;                    // the last time a Drive read here timed out
function driveLooksDown() { return Date.now() - _driveStallAt < 60000 || (!_driveHealth.ok && Date.now() - _driveHealth.at < 180000); }
async function readMetaBounded(mp) {
  const base = cfgBaseOf(mp);
  const rec = base ? cfgLoad(base) : null;
  if (rec && rec.meta && driveLooksDown()) return cfgOverlay(_cfgClone(rec.meta), rec);   // Drive is not answering: do not wait for it
  try {
    const raw = await driveRace(fsp.readFile(mp, 'utf8'));
    const meta = JSON.parse(raw) || {};
    if (base) {
      const merged = cfgOverlay(_cfgClone(meta), rec);
      if (!rec || !_cfgSame(rec.meta, merged)) { try { cfgSave({ base, at: Date.now(), meta: merged, dirty: (rec && rec.dirty) || [] }); } catch (e) {} }
      return merged;
    }
    return meta;
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    if (isDriveTimeout(e)) _driveStallAt = Date.now();
    if (rec && rec.meta) return cfgOverlay(_cfgClone(rec.meta), rec);
    throw e;
  }
}
async function writeMetaBounded(mp, meta) {
  const base = cfgBaseOf(mp);
  if (!base) { await driveRace(fsp.writeFile(mp, JSON.stringify(meta, null, 2) + '\n'), 5000); return; }
  const rec = cfgLoad(base) || { base, meta: {}, dirty: [] };
  const prior = rec.meta || {};
  const dirty = new Set(rec.dirty || []);
  for (const k of new Set([...Object.keys(prior), ...Object.keys(meta)])) if (!_cfgSame(prior[k], meta[k])) dirty.add(k);
  cfgSave({ base, at: Date.now(), meta: _cfgClone(meta), dirty: [...dirty] });
}
// Write one song's queued keys into its metadata.json on Drive. Only the dirty keys are touched.
async function syncSongConfig(base) {
  const rec = cfgLoad(base);
  if (!rec || !rec.dirty || !rec.dirty.length) return { base, ok: true, keys: 0 };
  const mp = path.join(STEMS_DIR, base, 'metadata.json');
  let drive;
  try { drive = JSON.parse(await driveRace(fsp.readFile(mp, 'utf8'), 5000)) || {}; }
  catch (e) { return { base, ok: false, error: e && e.code === 'ENOENT' ? 'the song is not on Drive (renamed or deleted?)' : 'Drive did not answer' }; }
  for (const k of rec.dirty) { if (k in rec.meta) drive[k] = _cfgClone(rec.meta[k]); else delete drive[k]; }
  try { await driveRace(fsp.writeFile(mp, JSON.stringify(drive, null, 2) + '\n'), 8000); }
  catch (e) { return { base, ok: false, error: 'Drive did not accept the write' }; }
  const now = cfgLoad(base);   // a save may have landed meanwhile: keep a key dirty if its value changed since
  if (now) { now.dirty = (now.dirty || []).filter(k => !_cfgSame(now.meta[k], rec.meta[k])); cfgSave(now); }
  return { base, ok: true, keys: rec.dirty.length };
}
let _cfgSyncBusy = false;
app.get('/api/config-sync/status', (req, res) => {
  res.json({ ok: true, queued: _cfgDirty.size + Object.keys(_fq).length, songs: [..._cfgDirty].slice(0, 100), files: Object.keys(_fq).map(p => path.basename(p)).slice(0, 100), driveLooksDown: driveLooksDown() });
});
app.post('/api/config-sync', express.json(), async (req, res) => {
  if (req.body && req.body.playing) return res.status(409).json({ ok: false, error: 'A song is playing. Sync after the set.' });
  if (_cfgSyncBusy) return res.status(409).json({ ok: false, error: 'A sync is already running.' });
  _cfgSyncBusy = true;
  const t0 = Date.now(), done = [], failed = [];
  try {
    for (const base of [..._cfgDirty]) {
      if (Date.now() - t0 > 90000) break;
      const r = await syncSongConfig(base);
      (r.ok ? done : failed).push(r);
    }
    for (const dp of Object.keys(_fq)) {
      if (Date.now() - t0 > 90000) break;
      const r = await syncQueuedFile(dp);
      (r.ok ? done : failed).push(r);
    }
    const left = _cfgDirty.size + Object.keys(_fq).length;
    logActivity(failed.length ? 'warn' : 'ok', 'sys', `config sync: ${done.length} item(s) written to Drive, ${failed.length} failed, ${left} still queued`);
    res.json({ ok: failed.length === 0, synced: done.length, failed, queued: left });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message, queued: _cfgDirty.size + Object.keys(_fq).length });
  } finally { _cfgSyncBusy = false; }
});
function isDriveTimeout(e) { return e && e.message === 'drive-timeout'; }

// Per-song mix (Bill 2026-11-29): "The most valuable Intellectual Property is the settings for
// each of these channels." SAVE stores every strip's settings with the song, in metadata.json
// `mix`, beside the timeline: the six stems and the six kit pieces (level, M, S, boost, tone,
// speaker buttons), KIT on/off, the output mode, and the MPL switches, levels and tracks. The
// Performer applies it when the song loads (public/song-mix.js). Rebuilt field by field here,
// so only known keys with sane values reach the file.
// The loop saved with the song (Bill 2026-12-12): {startT, endT, extra: sections looped with the first, cycles: 0 = until LOOPER is turned off}.
function cleanSongLoop(l) {
  if (!l || typeof l !== 'object') return null;
  const a = Number(l.startT), b = Number(l.endT);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b <= a) return null;
  const extra = parseInt(l.extra, 10), cyc = parseInt(l.cycles, 10);
  return { startT: Math.round(a * 1000) / 1000, endT: Math.round(b * 1000) / 1000,
    extra: Number.isFinite(extra) ? Math.max(0, Math.min(32, extra)) : 0,
    cycles: [1, 2, 4, 8, 16, 32, 64].includes(cyc) ? cyc : 0 };
}
function cleanSongMix(m) {
  if (!m || typeof m !== 'object') return null;
  const STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
  const PIECES = ['kick', 'snare', 'toms', 'hihat', 'cymbals', 'percussion'];
  const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v)) ? Math.max(lo, Math.min(hi, v)) : d;
  const outs = (a) => Array.isArray(a) ? [...new Set(a.filter(x => Number.isInteger(x) && x >= 0 && x < 18))].sort((x, y) => x - y) : [];
  const letters = (a, ok) => Array.isArray(a) ? [...new Set(a.filter(x => typeof x === 'string' && x.length === 1 && ok.includes(x)))] : [];
  const mode = (v) => (v === 'replace' || v === 'both') ? v : 'off';
  const o = (x) => (x && typeof x === 'object') ? x : {};
  const name = (v) => typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 12) : '';
  const kit = o(m.kit), mpl = o(m.mpl), output = o(m.output);
  const out = {
    v: 1, saved_at: new Date().toISOString(), stems: {}, kit: { on: !!kit.on, pieces: {} },
    output: { mode: ['normal', 'all', 'split'].includes(output.mode) ? output.mode : 'normal', flipped: !!output.flipped },
    mpl: { strips: {}, pieces: {}, src: {}, vol: {}, route: {} },
    lyrics: { show: !!o(m.lyrics).show },      // the Show/Hide Lyrics button: SAVE keeps it per song (missing = hidden)
  };
  for (const s of STEMS) {
    const x = o(o(m.stems)[s]);
    out.stems[s] = { vol: num(x.vol, 0, 1, 0.8), mute: !!x.mute, solo: !!x.solo, boost: num(x.boost, 0, 50, 0), tone: num(x.tone, -1, 1, 0), routes: outs(x.routes),
      label: typeof x.label === 'string' ? x.label.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 12) : '' };      // the song's own name for the strip (Other → Organ)
    out.mpl.strips[s] = mode(o(mpl.strips)[s]);
    out.mpl.src[s] = o(mpl.src)[s] === 'exact' ? 'exact' : 'song';
    out.mpl.vol[s] = num(o(mpl.vol)[s], 0, 1, 0.8);
    out.mpl.route[s] = letters(o(mpl.route)[s], 'VDBGPO');
  }
  for (const p of PIECES) {
    const x = o(o(kit.pieces)[p]);
    out.kit.pieces[p] = {
      vol: num(x.vol, 0, 1, 0.8), mute: !!x.mute, solo: !!x.solo, boost: num(x.boost, 0, 50, 0), tone: num(x.tone, -1, 1, 0),
      routes: letters(x.routes, 'LRVDBGPO'), mplVol: num(x.mplVol, 0, 1, 0.8), mplRoute: letters(x.mplRoute, 'VDBGPO'),
      label: name(x.label),                      // the song's own name for the piece
    };
    out.mpl.pieces[p] = mode(o(mpl.pieces)[p]);
  }
  // The extras row (LALAL.AI's and the other stemmer's stems beside the six): each strip's settings and name, kept with the song.
  out.extras = {};
  for (const n of Object.keys(o(m.extras)).filter(k => /^[a-z0-9_]{1,40}$/.test(k)).sort().slice(0, 24)) {
    if (!m.extras[n] || typeof m.extras[n] !== 'object') continue;
    const x = m.extras[n];
    out.extras[n] = { vol: num(x.vol, 0, 1, 0), mute: !!x.mute, solo: !!x.solo, boost: num(x.boost, 0, 50, 0), routes: letters(x.routes, 'LRVDBGPO'), label: name(x.label) };
  }
  return out;
}

app.get('/api/song/:base/automation', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) {
      // A folder mid-render legitimately has no metadata yet: empty automation.
      // A folder that does not exist at all is a caller bug (typo'd base) and
      // must 404 instead of fabricating a valid-looking song (found 2026-08-14).
      const dirExists = await driveRace(
        fsp.stat(s.dir).then(() => true).catch(err => { if (err.code === 'ENOENT') return false; throw err; }));
      if (!dirExists) return res.status(404).json({ error: 'no such song', base: s.b });
      return res.json({ base: s.b, automation: [] });
    }
    res.json({
      base: s.b,
      automation: Array.isArray(meta.automation) ? meta.automation : [],
      sections:   Array.isArray(meta.sections)   ? meta.sections   : [],
      // Cached drum-stem beat grid (PUT /api/song/:base/beat-grid).
      beat_grid: (meta.beat_grid && Array.isArray(meta.beat_grid.beats)) ? meta.beat_grid : null,
      countIn:    !!meta.countIn,
      // Per-song pitch shift settings — half-steps and cents. Default to 0
      // when absent so the client can always render the knobs at neutral.
      pitch_semis: typeof meta.pitch_semis === 'number' ? meta.pitch_semis : 0,
      pitch_cents: typeof meta.pitch_cents === 'number' ? meta.pitch_cents : 0,
      mix: (meta.mix && meta.mix.v === 1) ? meta.mix : null,
      loop: cleanSongLoop(meta.loop),
    });
  } catch (e) {
    if (isDriveTimeout(e)) {
      console.warn(`[automation] Drive read timed out for ${s.b} — serving empty automation (offline?)`);
      return res.json({ base: s.b, automation: [], sections: [],
        countIn: false, pitch_semis: 0, pitch_cents: 0, driveTimeout: true });
    }
    res.status(500).json({ error: e.message });
  }
});

// Save the per-song pitch shift values into metadata.json. Small, focused
// endpoint so the client can debounce-save on knob change without touching
// the much-larger automation array.
app.put('/api/song/:base/pitch', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  const semis = Math.max(-12, Math.min(12, parseInt((req.body || {}).semis, 10) || 0));
  const cents = Math.max(-50, Math.min(50, parseInt((req.body || {}).cents, 10) || 0));
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json for this song' });
    meta.pitch_semis = semis;
    meta.pitch_cents = cents;
    await writeMetaBounded(mp, meta);
    res.json({ ok: true, pitch_semis: semis, pitch_cents: cents });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable — pitch not saved (offline?)' });
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/song/:base/automation', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const events   = req.body && req.body.automation;
  const sections = (req.body && req.body.sections) || [];
  const countIn  = !!(req.body && req.body.countIn);
  if (!Array.isArray(events)) return res.status(400).json({ error: 'need { automation: [...] }' });
  const mp = path.join(s.dir, 'metadata.json');
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json for this song' });
    // Sort by timestamp so the dispatcher can walk forward without sorting
    // each tick. Clamp + validate basic fields; reject obviously bad rows.
    const VALID_STEMS = new Set(['vocals','drums','bass','guitar','piano','other']);
    // Every fader rides the timeline (Bill 2026-12-11: "all faders should be the same"): the six stems, the six kit pieces and the
    // extras row (extra_<name>).
    const FADERS = new Set([...VALID_STEMS, 'kick', 'snare', 'toms', 'hihat', 'cymbals', 'percussion']);
    const faderOk = (s) => FADERS.has(s) || /^extra_[a-z0-9_]{1,40}$/.test(String(s));
    const clean = events
      .filter(e => e && typeof e.t === 'number' && e.t >= 0 && typeof e.type === 'string')
      .map(e => {
        const base = {
          t: Math.round(e.t * 1000) / 1000,
          type: String(e.type).slice(0, 16),
          label: String(e.label || '').slice(0, 60),
        };
        if (e.type === 'pc' || e.type === 'cc') {
          base.device  = String(e.device || '').slice(0, 32);
          base.channel = Math.max(1, Math.min(16, parseInt(e.channel, 10) || 1));
          if (e.type === 'pc') {
            base.program = Math.max(0, Math.min(127, parseInt(e.program, 10) || 0));
          } else {
            base.controller = Math.max(0, Math.min(127, parseInt(e.controller, 10) || 0));
            base.value      = Math.max(0, Math.min(127, parseInt(e.value, 10) || 0));
          }
        } else if (e.type === 'mute' || e.type === 'unmute') {
          base.stem = faderOk(e.stem) ? e.stem : 'vocals';
        } else if (e.type === 'play-clip') {
          // Plays a CUSTOM_LOOPS sample in parallel with the backing
          // track at this point in the timeline. Stored as `clip`, the
          // m4a filename. `boost` is the additional gain in dB (0-20)
          // applied via a GainNode in the clip's audio chain so soft
          // captures can sit on top of a loud backing track.
          const clip = String(e.clip || '');
          base.clip = clip.includes('..') ? '' : clip.slice(0, 200);
          const boost = Number(e.boost);
          base.boost = (Number.isFinite(boost) && boost >= -20 && boost <= 20)
            ? Math.round(boost * 10) / 10 : 0;
        } else if (e.type === 'fade') {
          base.stem = faderOk(e.stem) ? e.stem : 'vocals';
          base.level = Math.max(0, Math.min(10, parseInt(e.level, 10) || 0));
        } else if (e.type === 'init') {
          // INIT carries a snapshot of every stem's level at t=0.
          const state = {};
          if (e.state && typeof e.state === 'object') {
            for (const [stem, lvl] of Object.entries(e.state)) {
              if (faderOk(stem)) {
                state[stem] = Math.max(0, Math.min(10, parseInt(lvl, 10) || 0));
              }
            }
          }
          base.state = state;
          base.t = 0;
        } else if (e.type === 'lyric-line') {
          // Lyric overlay action. `text` is the lyric body (empty string
          // is a valid value — the L0 escape-clear). `mode` is 'replace'
          // (resets the overlay to this line) or 'append' (stacks under
          // whatever is already showing). Whitelist clamps text length
          // so a runaway paste can't bloat metadata.json.
          base.text = String(e.text == null ? '' : e.text).slice(0, 240);
          base.mode = (e.mode === 'append') ? 'append' : 'replace';
        } else if (e.type === 'skip-section') {
          // No extra fields — t alone defines the skip's firing time.
          // The target is computed dynamically at fire time from the
          // current section list, so editing sections doesn't break
          // saved skips.
        } else if (e.type === 'amp-program') {
          // Put the six XR18 monitor wedges into a named program. `program` is
          // an id from the sidecar's registry (GET /api/xr18/amp-programs); it
          // is NOT whitelisted here on purpose — the registry lives in the
          // sidecar, and duplicating the list in this file is exactly the
          // drift D-2 exists to prevent. The sidecar rejects unknown ids with
          // a 400, so a bad id fails loudly at fire time rather than being
          // silently rewritten to something that moves the wedges.
          base.program = String(e.program || '').slice(0, 32);
          const st = parseInt(e.step, 10);
          base.step = Number.isFinite(st) ? Math.max(-5, Math.min(5, st)) : 0;
        } else if (e.type === 'amp-rotate-on') {
          // Start rotating a program. Paired with an 'amp-rotate-off'; the
          // scheduler derives the live step from song time, so these two are
          // ordinary one-shot events and scrubbing stays correct with no state
          // machine (same construction as the click track's on/off regions).
          base.program = String(e.program || 'split-by-stem').slice(0, 32);
          base.dir = (e.dir === 'right') ? 'right' : 'left';
          const per = Number(e.period);
          // Floor of 0.25 s: each tick is 48 UDP writes, and below a quarter
          // second the wedges are chattering rather than rotating.
          base.period = (Number.isFinite(per) && per >= 0.25 && per <= 30)
            ? Math.round(per * 100) / 100 : 1;
        } else if (e.type === 'amp-rotate-off') {
          // No extra fields — t alone ends the rotation region. The wedges
          // settle into the rotating program at step 0. To end somewhere else,
          // drop an ordinary 'amp-program' event just after the rotate-off:
          // more explicit, visible on the lane, and no new field to carry.
        }
        return base;
      })
      .sort((a, b) => a.t - b.t);
    // Sections: {t, color: 1..9}. Sort by t. Dedup with 0.3s tolerance is
    // handled client-side, so accept whatever the client sent.
    const cleanSections = Array.isArray(sections)
      ? sections
          .filter(x => x && typeof x.t === 'number' && x.t >= 0)
          .map(x => ({
            t: Math.round(x.t * 1000) / 1000,
            color: Math.max(1, Math.min(9, parseInt(x.color, 10) || 1)),
            // Click-track flags (2026-07-07 rebuild):
            //   click   — metronome audible for this whole section
            //   countIn — 4 grid beats audible just before this section
            //             (first section = the song-start count-in)
            //   clickIn — legacy alias for countIn; kept so old saves and
            //             old clients round-trip unchanged
            ...(x.click ? { click: true } : {}),
            ...((x.countIn || x.clickIn) ? { countIn: true } : {}),
            ...(x.clickIn ? { clickIn: true } : {}),
          }))
          .sort((a, b) => a.t - b.t)
      : [];
    meta.automation = clean;
    meta.sections   = cleanSections;
    meta.countIn    = countIn;
    // The pitch knobs go with the song (SEMI in half steps, CENT whole); an older page that sends none leaves the stored pitch alone.
    if (req.body && 'pitch_semis' in req.body) {
      meta.pitch_semis = Math.max(-12, Math.min(12, Math.round((Number(req.body.pitch_semis) || 0) * 2) / 2));
      meta.pitch_cents = Math.max(-50, Math.min(50, Math.round(Number(req.body.pitch_cents) || 0)));
    }
    // A save that carries no mix (an older page) leaves the stored one alone.
    const mix = cleanSongMix(req.body.mix);
    if (mix) meta.mix = mix;
    // The loop goes with the song; a save from an older page (no loop field) leaves it alone, an empty one clears it.
    if (req.body && 'loop' in req.body) { const lp = cleanSongLoop(req.body.loop); if (lp) meta.loop = lp; else delete meta.loop; }
    await writeMetaBounded(mp, meta);
    // Fresh-stems graduation: an init event = levels have been set — patch
    // the libraryCache row in place (same pattern as favorites/lyrics) so
    // the song leaves the 🆕 to-do list immediately, no catalog pass needed.
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === path.basename(s.dir));
        if (row) row.has_init = clean.some(ev => ev.type === 'init');
      }
    } catch (e) {}
    res.json({ ok: true, automation: clean, sections: cleanSections, countIn, loop: cleanSongLoop(meta.loop) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── ActionSequences per song ────────────────────────────────────────────
// Sketch (metadata.json):
//   actionSequences: [
//     { id, label, armed, items: [
//         { id, t, kind: 'play-sample', label, spec: { loopFile, mode,
//           stopAt? }, trigger: 'auto' | 'manual' },
//         ...
//     ]},
//     ...
//   ]
// Sequences are toggled on/off ('armed') before a gig. Only armed
// sequences contribute buttons and auto-fires during playback.
app.get('/api/song/:base/action-sequences', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  let metaBounded = null;
  try {
    metaBounded = await readMetaBounded(mp);
  } catch (e) {
    if (isDriveTimeout(e)) return res.json({ base: s.b, actionSequences: [], driveTimeout: true });
    return res.status(500).json({ error: e.message });
  }
  if (metaBounded === null) return res.json({ base: s.b, actionSequences: [] });
  res.json({
    base: s.b,
    actionSequences: Array.isArray(metaBounded.actionSequences) ? metaBounded.actionSequences : [],
  });
});

app.put('/api/song/:base/action-sequences', (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const seqs = (req.body && req.body.actionSequences) || [];
  if (!Array.isArray(seqs)) return res.status(400).json({ error: 'need { actionSequences: [...] }' });
  const mp = path.join(s.dir, 'metadata.json');
  if (!fs.existsSync(mp)) return res.status(404).json({ error: 'no metadata.json for this song' });

  // Sanitize. Each sequence: {id, label, armed, items:[]}. Each item:
  // {id, t, kind, label, spec, trigger}. Anything unknown is dropped.
  const VALID_KINDS = new Set(['play-sample']);
  const VALID_MODES = new Set(['overlay', 'replace', 'loop-until-t', 'one-shot']);
  const cleanSeqs = seqs.filter(s => s && typeof s === 'object').map(seq => {
    const items = Array.isArray(seq.items) ? seq.items : [];
    const cleanItems = items.filter(it => it && VALID_KINDS.has(it.kind)).map(it => {
      const out = {
        id:    String(it.id || ('it_' + Date.now() + '_' + Math.random().toString(36).slice(2,6))).slice(0,40),
        kind:  it.kind,
        label: String(it.label || '').slice(0, 80),
        trigger: it.trigger === 'manual' ? 'manual' : 'auto',
      };
      if (typeof it.t === 'number' && it.t >= 0) out.t = Math.round(it.t * 1000) / 1000;
      if (it.kind === 'play-sample') {
        const spec = it.spec || {};
        out.spec = {
          loopFile: String(spec.loopFile || '').slice(0, 200),
          mode: VALID_MODES.has(spec.mode) ? spec.mode : 'overlay',
        };
        if (typeof spec.stopAt === 'number' && spec.stopAt > 0) {
          out.spec.stopAt = Math.round(spec.stopAt * 1000) / 1000;
        }
      }
      return out;
    });
    // Sort items by anchor time (manual-trigger items go at the end with t=null)
    cleanItems.sort((a, b) => {
      const ta = (typeof a.t === 'number') ? a.t : Infinity;
      const tb = (typeof b.t === 'number') ? b.t : Infinity;
      return ta - tb;
    });
    return {
      id:    String(seq.id || ('as_' + Date.now() + '_' + Math.random().toString(36).slice(2,6))).slice(0,40),
      label: String(seq.label || 'Untitled').slice(0, 80),
      armed: seq.armed !== false,   // default armed
      items: cleanItems,
    };
  });

  try {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8')) || {};
    meta.actionSequences = cleanSeqs;
    fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
    res.json({ ok: true, actionSequences: cleanSeqs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Per-song favorite flag ─────────────────────────────────────────────────
// Toggles meta.favorite (bool). The library scanner surfaces it in each
// stems row; the client renders a yellow star next to the song name and
// a synthetic Favorites pseudo-gig aggregates all songs where the flag
// is true. No restem / no audio change — purely a marker.
// Lyrics auto-lookup retired 2026-06-27. Bill curates lyrics by hand for
// the handful of songs he wants them on; the modal's Google / UG / AZLyrics
// buttons + per-song lyrics.txt cover that workflow. This endpoint stays
// reachable so the legacy "Fetch from Genius" UI button doesn't 404 — it
// just returns a friendly 410 explaining the new policy.
app.post('/api/song/:base/fetch-lyrics', (req, res) => {
  res.status(410).json({
    ok: false,
    retired: true,
    error: 'Auto-fetch retired. Paste lyrics into the editor (or STEMS/<base>/lyrics.txt).',
    hint: 'Use the Google / Ultimate Guitar / AZLyrics buttons on the left side of the editor to open a search in a new window, then copy-paste.',
  });
});

// ── Per-song lyrics.txt — the operator-curated source of truth ──────────
// Lives next to source.wav at STEMS/<base>/lyrics.txt. Plain text, one
// displayed line per row. Bill paste-curates in TextEdit (or any editor)
// from Google search results; simpleStem reads the file on demand. This
// route checks for the file FIRST in the lyrics-fetch fall-through chain
// — only when it doesn't exist does the modal's paste dialog get used.
//
// Three endpoints:
//   GET    /api/song/:base/lyrics-file        — read text content
//   PUT    /api/song/:base/lyrics-file        — write text content
//   POST   /api/song/:base/lyrics-file/open   — create-if-empty + open in
//                                               TextEdit (macOS `open`),
//                                               returns the path + the
//                                               Google search URL for
//                                               the song title + artist
function lyricsTxtPath(songDir) { return path.join(songDir, 'lyrics.txt'); }
app.get('/api/song/:base/lyrics-file', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const lp = lyricsTxtPath(s.dir);
  try {
    const text = await driveRace(fsp.readFile(lp, 'utf8'), 4000);
    res.json({ ok: true, text, path: lp, size: Buffer.byteLength(text, 'utf8') });
  } catch (e) {
    if (e && e.code === 'ENOENT') return res.status(404).json({ error: 'no lyrics.txt' });
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable' });
    res.status(500).json({ error: e.message });
  }
});
app.put('/api/song/:base/lyrics-file', (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const text = (req.body && typeof req.body.text === 'string') ? req.body.text : '';
  try {
    fs.writeFileSync(lyricsTxtPath(s.dir), text, 'utf8');
    res.json({ ok: true, path: lyricsTxtPath(s.dir), size: Buffer.byteLength(text, 'utf8') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/song/:base/lyrics-file/open', (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const lp = lyricsTxtPath(s.dir);
  // Create empty file if it doesn't exist so `open -t` has something to
  // open. Pre-existing files are preserved.
  try { if (!fs.existsSync(lp)) fs.writeFileSync(lp, '', 'utf8'); }
  catch (e) { return res.status(500).json({ error: e.message }); }
  // `-t` opens in the default text editor (TextEdit on a clean Mac, or
  // whatever the user has registered as the .txt handler — VS Code,
  // BBEdit, etc.). Fire-and-forget; spawn is detached so it survives
  // this request.
  try {
    spawn('open', ['-t', lp], { detached: true, stdio: 'ignore' }).unref();
  } catch (e) {
    return res.status(500).json({ error: `open failed: ${e.message}` });
  }
  // Build the Google search URL using the song's metadata.json title +
  // artist (whatever the client has — pass them in body to override).
  let title = (req.body && req.body.title) || '';
  let artist = (req.body && req.body.artist) || '';
  if (!title || !artist) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'metadata.json'), 'utf8'));
      title  = title  || meta.title  || '';
      artist = artist || meta.artist || '';
    } catch (e) {}
  }
  const q = encodeURIComponent(`Lyrics ${title} ${artist}`.trim());
  res.json({
    ok: true,
    path: lp,
    googleUrl: `https://www.google.com/search?q=${q}`,
  });
});

// Read the current lyrics for ONE song straight from metadata.json on
// disk. Bypasses libraryCache / CATALOG.json — those rehydrate from
// catalog.py output which lags whenever the Performer edits a song
// locally. When the client's currentSong.lyrics is missing but the
// file actually has them, this endpoint serves as the self-heal path
// so + Lyric stops launching the editor.
// ASYNC + bounded (no-internet mandate): this endpoint fires on SONG LOAD
// and was the last sync-Drive reader on that path (caught live by the
// violation counter when Bill loaded a song on 2026-08-17). Offline it
// degrades: lyrics come back null with driveTimeout:true and the song
// plays without the overlay.
app.get('/api/song/:base/lyrics', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
    // Prefer lyrics.txt next to source.wav if it exists AND has content.
    // That's the operator-curated file Bill paste-edits in TextEdit. Falls
    // back to whatever's stored in metadata.json (legacy / Genius fetch).
    let lyrics = null;
    let source = meta.lyrics_source || null;
    const lp = lyricsTxtPath(s.dir);
    try {
      const txt = (await driveRace(fsp.readFile(lp, 'utf8'))).trim();
      if (txt) { lyrics = txt; source = 'lyrics.txt'; }
    } catch (e) {}
    if (!lyrics) lyrics = meta.lyrics || null;
    // While we're here, patch libraryCache in place so subsequent
    // GET /api/library responses include lyrics for this song.
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) { row.lyrics = lyrics; row.lyrics_chunks = meta.lyrics_chunks || null; }
      }
    } catch (e) {}
    res.json({
      ok: true,
      lyrics,
      lyrics_chunks: Array.isArray(meta.lyrics_chunks) ? meta.lyrics_chunks : null,
      source,
      fetchedAt: meta.lyrics_fetched_at || null,
    });
  } catch (e) {
    if (isDriveTimeout(e)) return res.json({ ok: true, lyrics: null, lyrics_chunks: null, source: null, driveTimeout: true });
    res.status(500).json({ error: e.message });
  }
});

// Manual-paste lyrics. Saves whatever the operator pasted from Google /
// AZLyrics / a tab site directly into the song's metadata.json so the
// next + Lyric tap can use them. No Genius involvement; this is the
// escape hatch for songs Genius doesn't have.
app.put('/api/song/:base/lyrics', (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  if (!fs.existsSync(mp)) return res.status(404).json({ error: 'no metadata.json' });
  const text = (req.body && typeof req.body.lyrics === 'string') ? req.body.lyrics : '';
  if (!text.trim()) return res.status(400).json({ error: 'lyrics body is empty' });
  try {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8')) || {};
    meta.lyrics = text.trim();
    meta.lyrics_source = 'manual';
    meta.lyrics_fetched_at = new Date().toISOString();
    // Build lyrics_chunks the same way lyrics_fetch.py does: split on
    // bracketed section markers, keep the body in each chunk. Falls back
    // to a single "Lyrics" chunk if no markers found.
    const re = /^\s*\[([^\]]+)\]\s*$/gm;
    const matches = [];
    let m;
    while ((m = re.exec(text)) !== null) matches.push({ label: m[1].trim(), idx: m.index, end: re.lastIndex });
    let chunks;
    if (!matches.length) {
      chunks = [{ label: 'Lyrics', text: text.trim() }];
    } else {
      chunks = [];
      if (matches[0].idx > 0) {
        const pre = text.slice(0, matches[0].idx).trim();
        if (pre) chunks.push({ label: 'Intro', text: pre });
      }
      for (let i = 0; i < matches.length; i++) {
        const start = matches[i].end;
        const end   = i + 1 < matches.length ? matches[i + 1].idx : text.length;
        const body  = text.slice(start, end).trim();
        if (body) chunks.push({ label: matches[i].label, text: body });
      }
    }
    meta.lyrics_chunks = chunks;
    fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
    // Patch libraryCache in place.
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) { row.lyrics = meta.lyrics; row.lyrics_chunks = chunks; }
      }
    } catch (e) {}
    res.json({ ok: true, lyrics: meta.lyrics, lyrics_chunks: chunks, chunkCount: chunks.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Beat grid cache (Bill 2026-10-28). The Performer's visualizer beat-tracks
// the drums stem (beats + which beat is the 1, from the kick); the first
// load saves it here so the looper, markers and click always use the same
// grid. Body: { beats: [sec…], downbeat: 0..3, bpm, source, fit }.
app.put('/api/song/:base/beat-grid', express.json({ limit: '1mb' }), async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const b = req.body || {};
  const beats = Array.isArray(b.beats) ? b.beats.map(Number) : [];
  if (beats.length < 8 || beats.length > 20000 || beats.some((t, i) => !isFinite(t) || t < 0 || (i && t <= beats[i - 1]))) {
    return res.status(400).json({ error: 'beats must be 8+ increasing seconds' });
  }
  const mp = path.join(s.dir, 'metadata.json');
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
    meta.beat_grid = {
      v: 1,
      beats: beats.map(t => Math.round(t * 1000) / 1000),
      downbeat: ((parseInt(b.downbeat, 10) || 0) % 4 + 4) % 4,
      bpm: Number(b.bpm) || null,
      source: String(b.source || ''),
      fit: String(b.fit || ''),
      saved_at: new Date().toISOString(),
    };
    await writeMetaBounded(mp, meta);
    res.json({ ok: true, beats: meta.beat_grid.beats.length, downbeat: meta.beat_grid.downbeat });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable — not saved (offline)' });
    res.status(500).json({ error: e.message });
  }
});

// Fill-missing-lyrics workflow (Bill 2026-10-23): "Skip for all" marks a
// song (an instrumental, say) so later runs leave it out. Saved as
// metadata.json `lyrics_skip`. Body: { skip: true | false }.
app.put('/api/song/:base/lyrics-skip', express.json(), async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  const skip = !!(req.body && req.body.skip);
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
    if (skip) meta.lyrics_skip = true; else delete meta.lyrics_skip;
    await writeMetaBounded(mp, meta);
    recentLyricsSkips.set(s.b, skip);
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      const row = Array.isArray(songs) ? songs.find(x => x.type === 'stems' && x.folderName === s.b) : null;
      if (row) row.lyrics_skip = skip;
    } catch (e) {}
    res.json({ ok: true, lyrics_skip: skip });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable — not saved (offline)' });
    res.status(500).json({ error: e.message });
  }
});

// Move a stemmed song between the Song Library and the Jam Tracks tab
// (Bill 2026-11-08). Body: { library: 'jam' | 'song' }. 'jam' also sets
// lyrics_skip (an instrumental is never asked for lyrics); 'song' clears
// the library flag only. Used to backfill jam tracks stemmed before the
// Jam page's Import-as switch existed.
app.put('/api/song/:base/library', express.json(), async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  const lib = ((req.body && req.body.library) === 'jam') ? 'jam' : 'song';
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
    if (lib === 'jam') { meta.library = 'jam'; meta.lyrics_skip = true; } else { delete meta.library; delete meta.lyrics_skip; }
    await writeMetaBounded(mp, meta);
    recentLibraryMoves.set(s.b, lib);
    recentLyricsSkips.set(s.b, lib === 'jam');
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      const row = Array.isArray(songs) ? songs.find(x => x.type === 'stems' && x.folderName === s.b) : null;
      if (row) { row.library = lib; row.lyrics_skip = (lib === 'jam'); }
    } catch (e) {}
    res.json({ ok: true, library: lib });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable — not saved (offline)' });
    res.status(500).json({ error: e.message });
  }
});

// Fill-missing-lyrics queue, read from disk (Bill 2026-11-02). The library
// list comes from the Librarian's CATALOG.json, which lags behind saves and
// skips made here — so skipped instrumentals kept coming back. A song needs
// lyrics when it has no lyrics.txt, no pasted (lyrics_source 'manual')
// lyrics in metadata.json, and isn't marked lyrics_skip. Old auto-fetched
// lyrics don't count.
app.get('/api/lyrics/missing', async (req, res) => {
  let folders;
  try {
    folders = (await driveRace(fsp.readdir(STEMS_DIR, { withFileTypes: true }), 15000))
      .filter(d => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_')).map(d => d.name);
  } catch (e) {
    return res.status(503).json({ ok: false, error: 'Drive did not answer — try again in a moment.' });
  }
  const out = await runWithConcurrency(folders, 8, async (b) => {
    const dir = path.join(STEMS_DIR, b);
    const m = await readMetaBounded(path.join(dir, 'metadata.json')).catch(() => null);
    if (!m || m.lyrics_skip || recentLyricsSkips.get(b)) return null;
    if (m.lyrics && String(m.lyrics).trim() && m.lyrics_source === 'manual') return null;
    try { if ((await driveRace(fsp.readFile(lyricsTxtPath(dir), 'utf8'))).trim()) return null; } catch (e) {}
    return b;
  });
  res.json({ ok: true, bases: out.filter(x => typeof x === 'string') });
});

app.put('/api/song/:base/favorite', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  const flag = !!(req.body && req.body.favorite);
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
    meta.favorite = flag;
    const at = flag ? new Date().toISOString() : null;
    if (flag) meta.favorited_at = at;
    else      delete meta.favorited_at;
    await writeMetaBounded(mp, meta);
    recentFavorites.set(s.b, { favorite: flag, favorited_at: at });
    // Patch libraryCache in place so GET /api/favorites returns the new
    // state immediately. Without this, the song stays at favorite: false
    // in the cached songs[] until the next CATALOG.json rebuild (could be
    // hours), and the Favorites pseudo-gig appears not to reflect the star.
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) {
          row.favorite = flag;
          row.favorited_at = at;
        }
      }
    } catch (e) { console.warn('[favorite] cache patch failed:', e.message); }
    res.json({ ok: true, favorite: flag, favorited_at: at });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable — favorite not saved (offline?)' });
    res.status(500).json({ error: e.message });
  }
});

// Playback-state recorder for offline-test verification. The client
// POSTs current playback state on every transition so an external bash
// script can read it via GET and assert "the second song is now playing".
// State lives in memory only — a fresh server restart wipes it. The
// script reads it via a curl one-liner that needs no JSON parsing if
// the body fields are stable. Bill's offline test scenarios depend on
// this for verifying playback through a wifi-off window.
const _playbackState = { base: null, isPlaying: false, paused: true, currentTime: 0, duration: 0, at: 0 };
app.post('/api/debug/playback-state', express.json(), (req, res) => {
  try {
    const b = req.body || {};
    _playbackState.base       = b.base || null;
    _playbackState.isPlaying  = !!b.isPlaying;
    _playbackState.paused     = !!b.paused;
    _playbackState.currentTime = Number(b.currentTime) || 0;
    _playbackState.duration   = Number(b.duration) || 0;
    _playbackState.at         = Date.now();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/debug/playback-state', (req, res) => {
  res.json({ ok: true, state: _playbackState, ageMs: _playbackState.at ? Date.now() - _playbackState.at : null });
});

// Read-only diagnostics bundle (2026-08-09). One GET returns everything a
// remote debugging session needs: disk headroom (answers "did the cache
// run out of space?"), tails of the local debug/boot logs, tails of the
// .run service logs, and the STEM_QUEUE failure folder listing. Bounded
// reads only — tail bytes, never whole files; never blocks on Drive for
// more than the two bounded dir listings.
// FULLY ASYNC + time-budgeted (rewritten 2026-08-10). The first version
// used existsSync/statSync/readSync on Drive paths (.run, STEM_QUEUE) —
// a violation of the no-sync-Drive-reads rule that blocked the ENTIRE
// event loop whenever Drive was slow, hanging every request including
// page loads. Now every read is fs.promises (libuv threadpool, event
// loop stays free) and raced against a per-op timeout so the response
// always returns, marking slow sources '(timeout — Drive slow)'.
app.get('/api/debug/logs', async (req, res) => {
  const lines = Math.min(500, Math.max(10, parseInt(req.query.lines, 10) || 120));
  const BUDGET_MS = 3000;
  const T = (p, fallback) => Promise.race([
    p.catch(e => '(error: ' + e.message + ')'),
    new Promise(r => setTimeout(() => r(fallback), BUDGET_MS)),
  ]);
  const tailAsync = async (p) => {
    const st = await fsp.stat(p);
    const want = Math.min(st.size, 64 * 1024);
    const fh = await fsp.open(p, 'r');
    try {
      const buf = Buffer.alloc(want);
      await fh.read(buf, 0, want, st.size - want);
      return buf.toString('utf8').split('\n').slice(-lines).join('\n');
    } finally { await fh.close().catch(() => {}); }
  };
  const dfP = new Promise(resolve => {
    const { execFile } = require('child_process');
    execFile('df', ['-k', os.homedir(), SIMPLE_STEM_ROOT], { timeout: BUDGET_MS },
      (err, out) => resolve(err ? ('df failed: ' + err.message) : out));
  });
  // Read BOTH .run dirs (2026-08-16). SIMPLE_STEM_ROOT/.run belongs to a
  // performer.sh whose BASE is the Drive folder (a competing stack, itself
  // a finding); the LIVE stack writes its logs next to the code at
  // <clone>/.run. Reading only the Drive side hid the real gig logs.
  const runDirs = [
    ['drive', path.join(SIMPLE_STEM_ROOT, '.run')],
    ['code', path.join(__dirname, '..', '.run')],
  ];
  const runLogsP = (async () => {
    const out = {};
    for (const [tag, runDir] of runDirs) {
      try {
        const names = await fsp.readdir(runDir);
        await Promise.all(names.filter(f => f.endsWith('.log')).map(async f => {
          const st = await fsp.stat(path.join(runDir, f)).catch(() => null);
          const key = tag + ':' + f + (st ? ' (mtime ' + st.mtime.toISOString() + ')' : '');
          out[key] = await T(tailAsync(path.join(runDir, f)), '(timeout — Drive slow)');
        }));
      } catch (e) { out[tag + ':error'] = e.message; }
    }
    return out;
  })();
  const listP = (p) => fsp.readdir(p).then(a => a.slice(0, 50));
  const [disk, debugSnapshots, bootTrace, runLogs, queueFailed, queueDoneArr] = await Promise.all([
    T(dfP, '(df timeout)'),
    T(tailAsync(DEBUG_SNAPSHOT_PATH), '(timeout)'),
    T(tailAsync(BOOT_TRACE_PATH), '(timeout)'),
    T(runLogsP, { note: '(timeout — Drive slow)' }),
    T(listP(path.join(SIMPLE_STEM_ROOT, 'STEM_QUEUE', '_failed')), ['(timeout — Drive slow)']),
    T(listP(path.join(SIMPLE_STEM_ROOT, 'STEM_QUEUE', '_done')), []),
  ]);
  res.json({
    ok: true,
    when: new Date().toISOString(),
    disk, debugSnapshots, bootTrace, runLogs, queueFailed,
    queueDone: Array.isArray(queueDoneArr) ? queueDoneArr.length : 0,
  });
});

// Play-count tracker. POST /api/song/:base/play increments the count
// and updates last_played_at. Client calls this on the FIRST 'playing'
// event per song-load (debounced — six stems firing 'playing' must not
// produce six increments). Returns the new count.
// ASYNC + bounded (no-internet mandate): fires on every song's first
// 'playing' event, so it is squarely on the song-load path. Offline the
// count silently does not increment (503) instead of wedging the loop.
app.post('/api/song/:base/play', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
    meta.play_count = (meta.play_count | 0) + 1;
    meta.last_played_at = new Date().toISOString();
    await writeMetaBounded(mp, meta);
    // Patch libraryCache so /api/library reflects the new count without
    // waiting for the next CATALOG.json rebuild.
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) {
          row.play_count = meta.play_count;
          row.last_played_at = meta.last_played_at;
        }
      }
    } catch (e) {}
    res.json({ ok: true, play_count: meta.play_count, last_played_at: meta.last_played_at });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable — play count not recorded (offline)' });
    res.status(500).json({ error: e.message });
  }
});

// Global tag registry. The library cell pulldown shows checkboxes for
// every registered tag, plus an "Add tag…" item that appends to this
// list and persists it across server restarts. Stored at the simpleStem
// root as TAGS.json so it syncs with the rest of the library.
const TAGS_REGISTRY_PATH = path.join(SIMPLE_STEM_ROOT, 'TAGS.json');
const DEFAULT_TAGS = ['Protest', 'Bill&Matt'];
let _tagRegistry = null;   // read once at boot; requests are answered from memory (no Drive read)
const TAGS_LOCAL = path.join(os.homedir(), '.simpleStem-catalog', 'TAGS.json');   // saved here first, queued for Drive (Bill 2026-12-28)
function loadTagRegistry() {
  if (_tagRegistry) return _tagRegistry.slice();
  let tags = DEFAULT_TAGS.slice();
  try {
    const tagsFrom = fs.existsSync(TAGS_LOCAL) ? TAGS_LOCAL : TAGS_REGISTRY_PATH;   // Drive only the first time, at boot
    if (fs.existsSync(tagsFrom)) {
      const j = JSON.parse(fs.readFileSync(tagsFrom, 'utf8'));
      if (Array.isArray(j.tags)) tags = j.tags.map(t => String(t).trim()).filter(Boolean);
    }
  } catch (e) { console.warn('[tags] registry read failed:', e.message); }
  _tagRegistry = tags;
  if (!fs.existsSync(TAGS_LOCAL)) { try { fqWriteLocal(TAGS_LOCAL, JSON.stringify({ tags }, null, 2) + '\n'); } catch (e) {} }
  return tags.slice();
}
function saveTagRegistry(tags) {
  _tagRegistry = tags.slice();
  try {
    fqWriteLocal(TAGS_LOCAL, JSON.stringify({ tags }, null, 2) + '\n');
    fqMark(TAGS_REGISTRY_PATH, TAGS_LOCAL, 'write');
  } catch (e) { console.warn('[tags] registry write failed:', e.message); }
}
// Boot: the first call to GET /api/tags is never blank (the defaults, or the saved list).
loadTagRegistry();

// ── Song grade and singer (Bill 2026-11-28) ───────────────────────────────
// Every song has two one-character fields in the library: a grade
// (A = InTheCan, B = InRehearsal, C = TBD) and a singer (B = Bill, M = Matt,
// D = Dan, J = JD); empty = none. They live in ONE file, GRADES.json at the
// simpleStem root — not in each song's metadata.json, which the Librarian's
// catalog and the band-sheet sync own. Requests are answered from memory; a
// local mirror carries the file across a restart with no Drive, and the
// Drive copy is written behind the reply.
const GRADES_PATH = path.join(SIMPLE_STEM_ROOT, 'GRADES.json');
const GRADES_MIRROR = path.join(os.homedir(), '.simpleStem-catalog', 'GRADES.json');
const GRADE_LETTERS = 'ABC', SINGER_LETTERS = 'BMDJ';
const oneOf = (letters, v) => (typeof v === 'string' && v.length === 1 && letters.includes(v) ? v : '');
let grades = { songs: {}, updated_at: null };
let gradesDirty = false, gradesSaving = false, gradesEdited = false;
function gradesClean(j) {
  if (!j || typeof j.songs !== 'object' || !j.songs) return null;
  const songs = {};
  for (const [base, e] of Object.entries(j.songs)) {
    const g = oneOf(GRADE_LETTERS, e && e.g), sg = oneOf(SINGER_LETTERS, e && e.s);
    if (g || sg) songs[base] = { g, s: sg };
  }
  return { songs, updated_at: j.updated_at || null };
}
async function gradesLoad() {
  const read = async (p, bounded) => {
    try { return gradesClean(JSON.parse(bounded ? await driveRace(fsp.readFile(p, 'utf8'), 5000) : await fsp.readFile(p, 'utf8'))); } catch (e) { return null; }
  };
  const local = await read(GRADES_MIRROR, false), drive = await read(GRADES_PATH, true);
  const newest = (fqHas(GRADES_PATH) && local) ? local : [local, drive].filter(Boolean).sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0];   // saved here, not on Drive yet: local wins
  if (newest && !gradesEdited) grades = newest;      // an edit made while this was loading wins
  // Whichever copy is behind catches up: Drive missed a save, or (new machine,
  // or the file was written on Drive) the mirror has not seen Drive's copy.
  if (newest && (!local || !drive || local.updated_at !== drive.updated_at)) gradesPersist(!!(drive && local && newest === local && !fqHas(GRADES_PATH)));   // only a local copy newer than a Drive copy we could read goes in the queue
}
async function gradesPersist(queue = true) {
  if (gradesSaving) { gradesDirty = true; return; }
  gradesSaving = true;
  do {
    gradesDirty = false;
    const txt = JSON.stringify(grades, null, 1) + '\n';
    try { await fsp.mkdir(path.dirname(GRADES_MIRROR), { recursive: true }); await fsp.writeFile(GRADES_MIRROR, txt); if (queue) fqMark(GRADES_PATH, GRADES_MIRROR, 'write'); }   // Drive gets it from the Sync to GDrive button
    catch (e) { console.warn('[grades] local copy not written:', e.message); }
  } while (gradesDirty);
  gradesSaving = false;
}
gradesLoad();

// SPOKEN SYLLABLES for the Mac Music kit (Bill 2026-12-02, public/mac-kit.js): one word in the Mac's speech voice, as a WAV.
// `say` is run without a shell, on letters only; each word is made once and kept in the temp folder.
const SAY_DIR = path.join(os.tmpdir(), 'mark5-say');
app.get('/api/say', async (req, res) => {
  const text = String(req.query.text || '').trim(), voice = String(req.query.voice || '').trim();
  if (!/^[A-Za-z ]{1,40}$/.test(text) || (voice && !/^[A-Za-z ]{1,40}$/.test(voice))) return res.status(400).json({ error: 'text (and voice): letters and spaces, up to 40' });
  const file = path.join(SAY_DIR, (voice || 'default').replace(/ /g, '_') + '-' + text.replace(/ /g, '_') + '.wav');
  try {
    await fsp.mkdir(SAY_DIR, { recursive: true });
    const have = await fsp.stat(file).then(st => st.size > 1000, () => false);
    if (!have) await new Promise((ok, no) => require('child_process').execFile('say', [...(voice ? ['-v', voice] : []), '-o', file, '--data-format=LEI16@44100', text], { timeout: 15000 }, (err) => (err ? no(err) : ok())));
    res.set('Cache-Control', 'max-age=86400');
    res.type('audio/wav').send(await fsp.readFile(file));
  } catch (e) { res.status(503).json({ error: 'the Mac could not say it: ' + e.message }); }
});

// DRUM PATTERN LIBRARY (Bill 2026-12-01): "a library of drum patterns from all of the songs - I would like to audition
// the sections, give you thumbs up, thumbs down". DRUM_PATTERNS.json at the simpleStem root is written by
// drumjam_coverage/library.js; the thumbs live beside it, in DRUM_PATTERN_VOTES.json: { votes: { <pattern id>: 1 | -1 } }.
const DRUM_PATTERNS_PATH = path.join(SIMPLE_STEM_ROOT, 'DRUM_PATTERNS.json');
const DRUM_VOTES_PATH = path.join(SIMPLE_STEM_ROOT, 'DRUM_PATTERN_VOTES.json');
let drumVotes = null, drumFavs = [], drumVotesWrite = Promise.resolve();      // drumFavs: the DRUM SPIRAL's favorites, [{ f: song folder, kind: section }]
const DRUM_VOTES_LOCAL = path.join(os.homedir(), '.simpleStem-catalog', 'DRUM_PATTERN_VOTES.json');   // saved here first, queued for Drive (Bill 2026-12-28)
async function drumVotesLoad() {
  if (drumVotes) return drumVotes;
  try { const j = JSON.parse(await fsp.readFile(DRUM_VOTES_LOCAL, 'utf8')); drumFavs = (j && Array.isArray(j.favorites)) ? j.favorites.filter(x => x && typeof x.f === 'string' && typeof x.kind === 'string') : []; drumVotes = (j && typeof j.votes === 'object' && j.votes) || {}; return drumVotes; }
  catch (e) { if (e.code !== 'ENOENT') throw e; }       // no local copy yet: the first time, ask Drive
  try { const j = JSON.parse(await driveRace(fsp.readFile(DRUM_VOTES_PATH, 'utf8'), 5000)); drumFavs = (j && Array.isArray(j.favorites)) ? j.favorites.filter(x => x && typeof x.f === 'string' && typeof x.kind === 'string') : []; drumVotes = (j && typeof j.votes === 'object' && j.votes) || {}; }
  catch (e) { if (e.code === 'ENOENT') drumVotes = {}; else throw e; }       // Drive not answering: not the same as no votes
  return drumVotes;
}
app.get('/api/drum-patterns', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const lib = JSON.parse(await driveRace(fsp.readFile(DRUM_PATTERNS_PATH, 'utf8'), 8000));
    res.json({ ok: true, made_at: lib.made_at, patterns: lib.patterns || [], spiral: lib.spiral || [], votes: await drumVotesLoad(), favorites: drumFavs });
  } catch (e) {
    res.status(e.code === 'ENOENT' ? 404 : 503).json({ error: e.code === 'ENOENT' ? 'DRUM_PATTERNS.json is not there yet: run extract.js and library.js in drumjam_coverage/' : 'the drum patterns could not be read: ' + e.message });
  }
});
function drumVotesStore() {
  const txt = JSON.stringify({ updated_at: new Date().toISOString(), votes: drumVotes, favorites: drumFavs }, null, 1) + '\n';
  drumVotesWrite = drumVotesWrite.catch(() => {}).then(async () => { await fsp.mkdir(path.dirname(DRUM_VOTES_LOCAL), { recursive: true }); await fsp.writeFile(DRUM_VOTES_LOCAL + '.tmp', txt); await fsp.rename(DRUM_VOTES_LOCAL + '.tmp', DRUM_VOTES_LOCAL); fqMark(DRUM_VOTES_PATH, DRUM_VOTES_LOCAL, 'write'); });
  return drumVotesWrite;
}
// A favorite of the DRUM SPIRAL: one section of one song's drums. Body: { f: <song folder>, kind: "Verse" | ..., on: true | false }.
app.put('/api/drum-patterns/favorite', async (req, res) => {
  const b = req.body || {}, f = typeof b.f === 'string' && b.f && b.f.length < 300 && !/[\\/]/.test(b.f) && !b.f.startsWith('.') ? b.f : null;
  const kind = typeof b.kind === 'string' && b.kind && b.kind.length < 40 ? b.kind : null;
  if (!f || !kind) return res.status(400).json({ error: 'f (a song folder) and kind (a section) are needed' });
  try {
    await drumVotesLoad();
    drumFavs = drumFavs.filter(x => !(x.f === f && x.kind === kind));
    if (b.on) drumFavs.push({ f, kind });
    await drumVotesStore();
    res.json({ ok: true, favorites: drumFavs });
  } catch (e) { res.status(503).json({ error: 'the favorite was not stored: ' + e.message }); }
});
// One thumb. Body: { id: <pattern id>, vote: 1 | -1 | 0 } (0 takes the thumb away).
app.put('/api/drum-patterns/vote', async (req, res) => {
  const b = req.body || {}, id = typeof b.id === 'string' && b.id.length < 400 && /^[0-9,|]+$/.test(b.id) ? b.id : null, v = b.vote === 1 || b.vote === -1 ? b.vote : 0;
  if (!id) return res.status(400).json({ error: 'id (a pattern id) is needed' });
  try {
    const votes = await drumVotesLoad();
    if (v) votes[id] = v; else delete votes[id];
    await drumVotesStore();
    res.json({ ok: true, votes });
  } catch (e) { res.status(503).json({ error: 'the thumb was not stored: ' + e.message }); }
});

app.get('/api/grades', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, songs: grades.songs, updated_at: grades.updated_at });
});
// Set the grade or the singer of one song or many. Body: { bases: [song
// folders], grade: "A"|"B"|"C"|"" } or { bases, singer: "B"|"M"|"D"|"J"|"" }.
app.put('/api/grades', (req, res) => {
  const b = req.body || {};
  const bases = (Array.isArray(b.bases) ? b.bases : []).map(x => String(x)).filter(x => x && x.length < 300 && !x.includes('/') && !x.includes('\\') && !x.startsWith('.'));
  const field = typeof b.grade === 'string' ? 'g' : (typeof b.singer === 'string' ? 's' : null);
  const raw = field === 'g' ? b.grade : b.singer;
  const val = field === 'g' ? oneOf(GRADE_LETTERS, raw) : oneOf(SINGER_LETTERS, raw);
  if (!bases.length || !field || ('grade' in b && 'singer' in b) || (raw !== '' && !val)) {
    return res.status(400).json({ ok: false, error: 'need { bases: [...], grade: A|B|C or empty } or { bases: [...], singer: B|M|D|J or empty }' });
  }
  for (const base of bases) {
    const e = grades.songs[base] || (grades.songs[base] = { g: '', s: '' });
    e[field] = val;
    if (!e.g && !e.s) delete grades.songs[base];
  }
  gradesEdited = true;
  grades.updated_at = new Date().toISOString();
  gradesPersist();
  res.json({ ok: true, changed: bases.length });
});

app.get('/api/tags', (req, res) => {
  res.json({ ok: true, tags: loadTagRegistry() });
});
// Add a tag to the global registry. De-duped case-insensitive.
app.post('/api/tags', express.json(), (req, res) => {
  const name = String((req.body && req.body.name) || '').trim();
  if (!name) return res.status(400).json({ ok: false, error: 'name required' });
  const tags = loadTagRegistry();
  if (tags.some(t => t.toLowerCase() === name.toLowerCase())) {
    return res.json({ ok: true, tags, alreadyExists: true });
  }
  tags.push(name);
  saveTagRegistry(tags);
  res.json({ ok: true, tags });
});

// Readiness — "InTheCan" / "Rehearse" / "tbd" (the vocabulary the library and the gig/practice filters use).
// Persisted to metadata.readiness alongside the existing MPB-synced
// values. Bill's per-row spec 2026-06-30.
const READINESS_VALUES = new Set(['InTheCan', 'Rehearse', 'tbd']);
app.put('/api/song/:base/readiness', express.json(), (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  if (!fs.existsSync(mp)) return res.status(404).json({ error: 'no metadata.json' });
  const v = String((req.body && req.body.readiness) || '').trim();
  if (!READINESS_VALUES.has(v)) return res.status(400).json({ error: 'bad readiness value' });
  try {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8')) || {};
    meta.readiness = v;
    fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) row.readiness = v;
      }
    } catch (e) {}
    res.json({ ok: true, readiness: v });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Per-song tags. Free-form labels the operator attaches in-portal so
// dynamic templates ("Protest Songs", "Slow Jams", "Singalongs") can
// pull a query-based list. Body: { tags: ['protest', 'sing-along'] }
// — array of strings, lowercased + trimmed on write. Empty array allowed.
app.put('/api/song/:base/tags', express.json(), (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  if (!fs.existsSync(mp)) return res.status(404).json({ error: 'no metadata.json' });
  let tags = (req.body && req.body.tags) || [];
  if (!Array.isArray(tags)) tags = [];
  tags = tags.map(t => String(t || '').trim().toLowerCase()).filter(Boolean);
  // De-dupe while preserving order.
  tags = [...new Set(tags)];
  try {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8')) || {};
    meta.tags = tags;
    fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) row.tags = tags;
      }
    } catch (e) {}
    res.json({ ok: true, tags });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Per-song "who's needed to play this" — a compact string over the alphabet
// {B, M, D, J, #} (Bill, Matt, Dan, JD, drums-role). The Gig Builder's roster
// filter reads this to decide whether tonight's musicians can play the song
// (with # optionally supplied by drum-machine or backing-track compensation).
// Body: { requires: "BMD#" }. Case-insensitive on write, uppercased on save.
// Task #132.
const REQUIRES_ALPHABET = /^[BMDJ#]*$/;
app.put('/api/song/:base/requires', express.json(), (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  if (!fs.existsSync(mp)) return res.status(404).json({ error: 'no metadata.json' });
  let val = String((req.body && req.body.requires) || '').toUpperCase().trim();
  if (!REQUIRES_ALPHABET.test(val)) {
    return res.status(400).json({ error: 'requires must be a subset of B/M/D/J/# only' });
  }
  // Preserve BMDJ# canonical order rather than user-typed order; makes
  // downstream string-equality checks work without normalization.
  const ORDER = 'BMDJ#';
  val = ORDER.split('').filter(c => val.includes(c)).join('');
  try {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8')) || {};
    meta.band_required_compact = val;
    fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) row.band_required_compact = val;
      }
    } catch (e) {}
    res.json({ ok: true, requires: val });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Per-song key override. metadata.py sets this from librosa on ingest;
// the operator can correct it in the row-level Key dropdown. Body:
// { key: "F#m" } — short form (major implied, "m" suffix = minor).
// Task #132.
const KEY_PATTERN = /^[A-G](#|b)?m?$/;
app.put('/api/song/:base/key', express.json(), (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  if (!fs.existsSync(mp)) return res.status(404).json({ error: 'no metadata.json' });
  const val = String((req.body && req.body.key) || '').trim();
  if (!KEY_PATTERN.test(val)) {
    return res.status(400).json({ error: 'key must match [A-G](#|b)?m? — e.g. F#m, C, Eb' });
  }
  const isMinor = val.endsWith('m');
  try {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8')) || {};
    meta.key = isMinor
      ? `${val.slice(0, -1)} minor`
      : `${val} major`;
    meta.key_short = val;
    fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) { row.key = meta.key; row.key_short = val; }
      }
    } catch (e) {}
    res.json({ ok: true, key: meta.key, key_short: val });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Drum-machine-as-default-per-song. Some songs the band plays without the
// backing track — drum machine only. PUT this endpoint to remember that
// choice. On next song-load the client checks metadata.drum_machine_default
// and auto-engages the drum machine if true. Body: { drumDefault: bool }.
app.put('/api/song/:base/drum-default', express.json(), (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  if (!fs.existsSync(mp)) return res.status(404).json({ error: 'no metadata.json' });
  try {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8')) || {};
    const flag = !!(req.body && req.body.drumDefault);
    meta.drum_machine_default = flag;
    fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
    // Patch libraryCache so the next /api/library call reflects the flag.
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) row.drum_machine_default = flag;
      }
    } catch (e) {}
    res.json({ ok: true, drum_machine_default: flag });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Per-song playback mode (task #129). Modes: 'stems' | 'drum' | 'backing'.
// Client persists whichever mode was last used; loadSong reads this on
// next open and auto-engages. Backward compat: drum_machine_default is
// kept in sync (drum=true, stems/backing=false) so any legacy consumer
// still sees the correct flag.
const PLAYBACK_MODES = new Set(['stems', 'drum', 'backing']);
app.put('/api/song/:base/playback-mode', express.json(), (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  if (!fs.existsSync(mp)) return res.status(404).json({ error: 'no metadata.json' });
  const mode = (req.body && req.body.mode);
  if (!PLAYBACK_MODES.has(mode)) {
    return res.status(400).json({ error: `mode must be one of ${[...PLAYBACK_MODES].join(', ')}` });
  }
  try {
    const meta = JSON.parse(fs.readFileSync(mp, 'utf8')) || {};
    meta.playback_mode = mode;
    // Sync the legacy flag so anything still reading drum_machine_default
    // stays consistent.
    meta.drum_machine_default = (mode === 'drum');
    fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) {
          row.playback_mode = mode;
          row.drum_machine_default = (mode === 'drum');
        }
      }
    } catch (e) {}
    res.json({ ok: true, playback_mode: mode, drum_machine_default: mode === 'drum' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Local singer_lead override. The Mitchell Park Band Google Sheet is the
// authoritative source for singer assignments, and the next mpb_sync run
// will overwrite this field. This endpoint is for in-portal quick edits
// when the sheet is behind or wrong.
app.put('/api/song/:base/singer', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  const raw = (req.body && req.body.singer_lead);
  const singer = (typeof raw === 'string' ? raw : '').trim();
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
    if (singer) meta.singer_lead = singer;
    else        delete meta.singer_lead;
    await writeMetaBounded(mp, meta);
    // Same in-place cache patch as the favorite handler — without it the
    // singer pseudo-gigs (Bill / Matt / Dan / JD Songs) keep showing the
    // stale assignment until the next CATALOG.json rebuild.
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) row.singer_lead = singer || null;
      }
    } catch (e) { console.warn('[singer] cache patch failed:', e.message); }
    res.json({ ok: true, singer_lead: singer || null });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable — singer not saved (offline?)' });
    res.status(500).json({ error: e.message });
  }
});

// Per-song drum-machine pattern (Bill 2026-08-17: "alter the drum machine
// pattern for any song, selecting from the existing drum patterns").
// Writes metadata.drum_pattern, the same field the sheet's Drums column
// populates and /api/drum-machine/pick prefers, so the next drum-machine
// engage uses the selection with no other changes. Same caveat as the
// singer pulldown: the next mpb_sync may overwrite it if the sheet still
// carries an older value; in-portal edits are triage, the sheet is
// canonical. Empty pattern clears the field (back to BPM auto-match).
app.put('/api/song/:base/drum-pattern', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  const mp = path.join(s.dir, 'metadata.json');
  const raw = (req.body && req.body.drum_pattern);
  const pattern = (typeof raw === 'string' ? raw : '').trim().slice(0, 40);
  try {
    const meta = await readMetaBounded(mp);
    if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
    if (pattern) meta.drum_pattern = pattern;
    else         delete meta.drum_pattern;
    await writeMetaBounded(mp, meta);
    try {
      const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
      if (Array.isArray(songs)) {
        const row = songs.find(x => x.type === 'stems' && x.folderName === s.b);
        if (row) row.drum_pattern = pattern || null;
      }
    } catch (e) { console.warn('[drum-pattern] cache patch failed:', e.message); }
    res.json({ ok: true, drum_pattern: pattern || null });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive unreachable — drum pattern not saved (offline?)' });
    res.status(500).json({ error: e.message });
  }
});

// ── Recents: rolling log of the last 50 songs the operator loaded ──────────
// { entries: [{ base, at }, ...] }. Performer-owned, NOT git-tracked.
// MOVED TO LOCAL DISK 2026-08-16: it lived on Drive, and the GET fires at
// every page load — offline at the gig, that sync Drive read blocked the
// event loop and the portal never came up. Nothing but this laptop reads
// recents, so it now lives in ~/.simpleStem-catalog (never in the request
// path to Drive). One-time boot migration pulls the old Drive copy over,
// async and bounded so a dead Drive cannot delay boot.
const RECENTS_PATH = path.join(os.homedir(), '.simpleStem-catalog', 'RECENTS.json');
const RECENTS_DRIVE_LEGACY = path.join(SIMPLE_STEM_ROOT, 'RECENTS.json');
const RECENTS_CAP  = 50;
(async () => {
  try {
    if (fs.existsSync(RECENTS_PATH)) return;   // local path: sync is fine
    const raw = await Promise.race([
      fsp.readFile(RECENTS_DRIVE_LEGACY, 'utf8'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('drive-timeout')), 5000)),
    ]);
    await fsp.mkdir(path.dirname(RECENTS_PATH), { recursive: true });
    await fsp.writeFile(RECENTS_PATH, raw);
    console.log('[recents] migrated RECENTS.json from Drive to local disk');
  } catch (e) { /* no legacy file, or Drive slow: start fresh locally */ }
})();

function loadRecents() {
  try {
    if (!fs.existsSync(RECENTS_PATH)) return { entries: [] };
    const raw = JSON.parse(fs.readFileSync(RECENTS_PATH, 'utf8'));
    return { entries: Array.isArray(raw?.entries) ? raw.entries : [] };
  } catch (e) { return { entries: [] }; }
}
function saveRecents(r) {
  try {
    fs.mkdirSync(path.dirname(RECENTS_PATH), { recursive: true });
    fs.writeFileSync(RECENTS_PATH, JSON.stringify(r, null, 2) + '\n');
  }
  catch (e) { console.warn('[recents] save failed:', e.message); }
}

app.get('/api/recents', (req, res) => {
  res.json(loadRecents());
});

app.post('/api/recents', (req, res) => {
  const base = (req.body && req.body.base) || '';
  if (!base || typeof base !== 'string') {
    return res.status(400).json({ error: 'need { base: "<song_folder>" }' });
  }
  const r = loadRecents();
  // Dedupe: drop any prior entries with the same base — most-recent wins.
  const entries = r.entries.filter(e => e.base !== base);
  entries.unshift({ base, at: new Date().toISOString() });
  // Cap at RECENTS_CAP.
  r.entries = entries.slice(0, RECENTS_CAP);
  saveRecents(r);
  res.json({ ok: true, count: r.entries.length });
});

// ── LoopList (Bill 2026-11-29) ─────────────────────────────────────────
// How many times each looped section has gone round, so the Performer can
// offer the ten most-looped sections as a warm-up list. One entry per song
// + section (start and end within half a second, as the loop overdubs match
// theirs). Local to the Performer, like RECENTS.json.
const LOOPS_PATH = path.join(os.homedir(), '.simpleStem-catalog', 'LOOPS.json');
function loadLoops() {
  try {
    const raw = JSON.parse(fs.readFileSync(LOOPS_PATH, 'utf8'));
    return { loops: Array.isArray(raw?.loops) ? raw.loops : [] };
  } catch (e) { return { loops: [] }; }
}
app.get('/api/looplist', (req, res) => {
  // longest played first: whole trips round times the loop's length (Bill 2026-12-04; the page sorts the same way)
  const played = (l) => (+l.cycles || 0) * Math.max(0, l.endT - l.startT);
  res.json({ loops: loadLoops().loops.sort((a, b) => played(b) - played(a)) });
});
app.post('/api/looplist', (req, res) => {
  const b = req.body || {};
  const startT = Number(b.startT), endT = Number(b.endT), cycles = Number(b.cycles);
  if (typeof b.base !== 'string' || !(startT >= 0) || !(endT > startT) || !Number.isInteger(cycles) || cycles < 1 || cycles > 100) {
    return res.status(400).json({ error: 'need { base, startT, endT, cycles }' });
  }
  const songs = libraryCache && libraryCache.data && libraryCache.data.songs;
  if (!Array.isArray(songs) || !songs.some(x => x.type === 'stems' && x.folderName === b.base)) {
    return res.status(404).json({ error: 'no such song' });
  }
  const r = loadLoops();
  let e = r.loops.find(l => l.base === b.base && Math.abs(l.startT - startT) < 0.5 && Math.abs(l.endT - endT) < 0.5);
  if (!e) { e = { base: b.base, cycles: 0 }; r.loops.push(e); }
  Object.assign(e, {
    startT, endT, markT: Number(b.markT) >= 0 ? Number(b.markT) : startT,
    name: String(b.name || '').slice(0, 40), bars: Number(b.bars) || null,
    cycles: e.cycles + cycles, at: new Date().toISOString(),
  });
  try {
    fs.mkdirSync(path.dirname(LOOPS_PATH), { recursive: true });
    fs.writeFileSync(LOOPS_PATH, JSON.stringify(r, null, 1) + '\n');
  } catch (err) { return res.status(500).json({ error: err.message }); }
  res.json({ ok: true, cycles: e.cycles });
});

// Favorites listing — walks the library cache and returns the bases of
// every song with meta.favorite === true. Caps at RECENTS_CAP so the
// client's synthetic gig stays manageable.
app.get('/api/favorites', (req, res) => {
  try {
    const songs = ((libraryCache && libraryCache.data && libraryCache.data.songs) || [])
      .map(s => recentFavorites.has(s.folderName) ? { ...s, ...recentFavorites.get(s.folderName) } : s);
    const favs = songs
      .filter(s => s.type === 'stems' && s.favorite === true)
      .map(s => ({ base: s.folderName, title: s.title, artist: s.artist, favorited_at: s.favorited_at || null }))
      .sort((a, b) => (b.favorited_at || '').localeCompare(a.favorited_at || ''))
      .slice(0, RECENTS_CAP);
    res.json({ entries: favs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Fresh stems — the operator's to-do list. Every song whose automation has
// never carried an 'init' event (levels never saved), newest render first.
// Feeds the 🆕 Fresh Stems pseudo-gig and the NEW pill on library rows.
// Reads libraryCache rows like /api/favorites; `has_init === false`
// STRICTLY, so a pre-freshness CATALOG.json (field absent) yields an
// empty list instead of flagging the whole library as new. A song
// graduates the moment SAVE writes an init (see PUT automation).
app.get('/api/fresh', (req, res) => {
  try {
    const songs = (libraryCache && libraryCache.data && libraryCache.data.songs) || [];
    const entries = songs
      .filter(s => s.type === 'stems' && s.has_init === false)
      .map(s => ({ base: s.folderName, title: s.title, artist: s.artist, stemmed_at: s.stemmed_at || null }))
      .sort((a, b) => (b.stemmed_at || '').localeCompare(a.stemmed_at || ''))
      .slice(0, 50);
    res.json({ entries });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── HOLODECK named snapshots ────────────────────────────────────────────────
// A snapshot is a complete copy of every editable file in the portal's state
// — GIGS/, SETLISTS/, RECENTS.json, and each song's metadata.json (which
// holds singer assignment, automation events, sections, favorite flag). It
// also carries a JSON blob of the client's localStorage + in-memory mixer
// state so the audible mix is reproducible on restore. Triggered by voice
// (HOLODECK, save this as 'before joyce setlist') or button. The folder is
// SNAPSHOTS/<name>/ alongside the rest of the project. Designed so a
// non-technical operator can experiment freely; every change is reversible.
const SNAPSHOTS_DIR = path.join(SIMPLE_STEM_ROOT, 'SNAPSHOTS');
try { if (!fs.existsSync(SNAPSHOTS_DIR)) fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true }); } catch (e) {}

function safeSnapshotName(raw) {
  const s = String(raw || '').replace(/[^a-z0-9 _-]/gi, '').trim().slice(0, 64).replace(/\s+/g, '_');
  return s || null;
}
function copyDirSync(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDirSync(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

app.post('/api/snapshot/save', (req, res) => {
  const name = safeSnapshotName(req.body && req.body.name);
  if (!name) return res.status(400).json({ error: 'invalid name' });
  const snapDir = path.join(SNAPSHOTS_DIR, name);
  try {
    if (fs.existsSync(snapDir)) {
      // Overwrite an existing snapshot by archiving it first.
      fs.renameSync(snapDir, snapDir + '.bak_' + Date.now());
    }
    fs.mkdirSync(snapDir, { recursive: true });
    copyDirSync(path.join(SIMPLE_STEM_ROOT, 'GIGS'),     path.join(snapDir, 'GIGS'));
    copyDirSync(path.join(SIMPLE_STEM_ROOT, 'SETLISTS'), path.join(snapDir, 'SETLISTS'));
    const recents = path.join(SIMPLE_STEM_ROOT, 'RECENTS.json');
    if (fs.existsSync(recents)) fs.copyFileSync(recents, path.join(snapDir, 'RECENTS.json'));
    // Snapshot every song's metadata.json (small JSON files; the audio is
    // not duplicated — the audio is content-addressed by folder name).
    const metaDir = path.join(snapDir, 'STEMS_META');
    fs.mkdirSync(metaDir, { recursive: true });
    try {
      for (const folder of fs.readdirSync(STEMS_DIR)) {
        const meta = path.join(STEMS_DIR, folder, 'metadata.json');
        if (fs.existsSync(meta)) fs.copyFileSync(meta, path.join(metaDir, folder + '.json'));
      }
    } catch (e) { console.warn('[snapshot] meta scan partial:', e.message); }
    const manifest = {
      name,
      created_at: new Date().toISOString(),
      version: BOOT_VERSION,
      client_state: req.body.client_state || null,
    };
    fs.writeFileSync(path.join(snapDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    console.log(`[snapshot] saved "${name}"`);
    res.json({ ok: true, name, created_at: manifest.created_at });
  } catch (e) {
    console.error('[snapshot] save failed:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/snapshot/list', async (req, res) => {
  try {
    const list = [];
    const scan = (async () => {
      let entries = [];
      try { entries = await fs.promises.readdir(SNAPSHOTS_DIR, { withFileTypes: true }); } catch (e) { return; }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.includes('.bak_')) continue;
        try {
          const m = JSON.parse(await fs.promises.readFile(path.join(SNAPSHOTS_DIR, e.name, 'manifest.json'), 'utf8'));
          list.push({ name: m.name, created_at: m.created_at, version: m.version });
        } catch (err) {}
      }
    })();
    await Promise.race([scan, new Promise(r => setTimeout(r, 3000))]);
    list.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    res.json({ snapshots: list });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/snapshot/restore/:name', (req, res) => {
  const name = safeSnapshotName(req.params.name);
  if (!name) return res.status(400).json({ error: 'invalid name' });
  const snapDir = path.join(SNAPSHOTS_DIR, name);
  if (!fs.existsSync(snapDir)) return res.status(404).json({ error: 'snapshot not found' });
  try {
    const gigs = path.join(snapDir, 'GIGS');
    if (fs.existsSync(gigs)) {
      const target = path.join(SIMPLE_STEM_ROOT, 'GIGS');
      if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
      copyDirSync(gigs, target);
    }
    const setlists = path.join(snapDir, 'SETLISTS');
    if (fs.existsSync(setlists)) {
      const target = path.join(SIMPLE_STEM_ROOT, 'SETLISTS');
      if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
      copyDirSync(setlists, target);
    }
    const recents = path.join(snapDir, 'RECENTS.json');
    if (fs.existsSync(recents)) fs.copyFileSync(recents, path.join(SIMPLE_STEM_ROOT, 'RECENTS.json'));
    const metaDir = path.join(snapDir, 'STEMS_META');
    if (fs.existsSync(metaDir)) {
      for (const f of fs.readdirSync(metaDir)) {
        if (!f.endsWith('.json')) continue;
        const folder = f.slice(0, -5);
        const target = path.join(STEMS_DIR, folder, 'metadata.json');
        if (fs.existsSync(path.dirname(target))) {
          try { fs.copyFileSync(path.join(metaDir, f), target); } catch (e) {}
        }
      }
    }
    let clientState = null;
    const manifestPath = path.join(snapDir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        clientState = m.client_state;
      } catch (e) {}
    }
    // Force a library refresh on the next read.
    libraryCache = null;
    try { refreshLibraryCache('snapshot-restore', true); } catch (e) {}
    console.log(`[snapshot] restored "${name}"`);
    res.json({ ok: true, name, client_state: clientState });
  } catch (e) {
    console.error('[snapshot] restore failed:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/snapshot/diff/:name', (req, res) => {
  const name = safeSnapshotName(req.params.name);
  if (!name) return res.status(400).json({ error: 'invalid name' });
  const snapDir = path.join(SNAPSHOTS_DIR, name);
  if (!fs.existsSync(snapDir)) return res.status(404).json({ error: 'snapshot not found' });
  const changes = [];
  function diffOne(snapSub, liveSub, prefix) {
    const a = path.join(snapDir, snapSub);
    const b = path.join(SIMPLE_STEM_ROOT, liveSub);
    const aF = fs.existsSync(a) ? fs.readdirSync(a) : [];
    const bF = fs.existsSync(b) ? fs.readdirSync(b) : [];
    const all = new Set([...aF, ...bF]);
    for (const f of all) {
      const aP = path.join(a, f);
      const bP = path.join(b, f);
      if (!fs.existsSync(aP)) { changes.push(prefix + f + ' (added)');   continue; }
      if (!fs.existsSync(bP)) { changes.push(prefix + f + ' (removed)'); continue; }
      try {
        const aS = fs.readFileSync(aP, 'utf8');
        const bS = fs.readFileSync(bP, 'utf8');
        if (aS !== bS) changes.push(prefix + f + ' (modified)');
      } catch (e) {}
    }
  }
  try {
    diffOne('GIGS',     'GIGS',     'GIGS/');
    diffOne('SETLISTS', 'SETLISTS', 'SETLISTS/');
    res.json({ name, changes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── MIDI sidecar proxy ──────────────────────────────────────────────────────
// The sidecar (midi_sidecar.py) runs on :5555. We proxy here so the client
// stays same-origin and gets a friendly error when the sidecar is down.
const MIDI_SIDECAR_URL = process.env.MIDI_SIDECAR_URL || 'http://127.0.0.1:5555';

async function sidecarFetch(path, init, timeoutMs = 2000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${MIDI_SIDECAR_URL}${path}`, { ...init, signal: ctrl.signal });
    const body = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, body };
  } finally { clearTimeout(t); }
}

// ── Logic Pro mixer bridge proxy (Bill 2026-08-30) ──────────────────────
// logic_bridge.py on :5556 emulates a Mackie Control surface: it reads
// Logic's track names, per-strip meters and fader echoes, and writes
// fader moves. These proxies keep the client same-origin, exactly like
// the midi sidecar proxies above. Offline behavior: localhost only, no
// Drive, no internet; with the bridge down every route answers 503 fast.
const LOGIC_BRIDGE_URL = process.env.LOGIC_BRIDGE_URL || 'http://127.0.0.1:5556';

async function logicFetch(path, init, timeoutMs = 3000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${LOGIC_BRIDGE_URL}${path}`, { ...init, signal: ctrl.signal });
    const body = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, body };
  } finally { clearTimeout(t); }
}

function logicPost(route, bridgePath, timeoutMs) {
  app.post(route, async (req, res) => {
    try {
      const r = await logicFetch(bridgePath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body || {}),
      }, timeoutMs);
      res.status(r.status).json(r.body);
    } catch (e) {
      res.status(503).json({ ok: false, error: 'logic bridge unreachable', detail: e.message });
    }
  });
}

app.get('/api/logic/health', async (req, res) => {
  try {
    const r = await logicFetch('/health');
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'logic bridge unreachable', detail: e.message });
  }
});

app.get('/api/logic/tracks', async (req, res) => {
  try {
    const r = await logicFetch('/tracks');
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'logic bridge unreachable', detail: e.message });
  }
});

logicPost('/api/logic/fader', '/fader', 4000);
logicPost('/api/logic/bank', '/bank', 4000);
// balance samples meters for up to 30s before answering
logicPost('/api/logic/balance', '/balance', 36000);

// Balance the singers of a song: resolve who sings it from the song's
// MPB metadata (singer_lead/singer_backup, or all four on a group
// vocal), then hand those names to the bridge, which matches them
// against Logic's track names (convention: vocal tracks named by
// singer first name). Metadata read is bounded per the no-internet
// mandate; a Drive timeout degrades to 503, never a hang.
app.post('/api/logic/balance-singers', async (req, res) => {
  const base = String((req.body && req.body.base) || '');
  const s = safeSongDir(base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  let meta;
  try {
    meta = await readMetaBounded(path.join(s.dir, 'metadata.json'));
  } catch (e) {
    return res.status(503).json({ ok: false, error: 'metadata read timed out', detail: e.message });
  }
  if (meta === null) return res.status(404).json({ error: 'no metadata.json' });
  let names;
  if (meta.singer_group_vocal) {
    names = ['Bill', 'Matt', 'Dan', 'JD'];
  } else {
    names = [...new Set([meta.singer_lead, meta.singer_backup].filter(Boolean))];
  }
  if (names.length < 2) {
    return res.status(400).json({
      ok: false,
      error: `song has ${names.length} singer(s) in metadata — nothing to balance. POST /api/logic/balance with explicit names instead.`,
      singers: names,
    });
  }
  try {
    const r = await logicFetch('/balance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        names,
        window_sec: (req.body && req.body.window_sec) || 10,
        max_db: (req.body && req.body.max_db) || 6,
        apply: (req.body && req.body.apply) !== false,
      }),
    }, 36000);
    res.status(r.status).json({ ...r.body, singers: names, base });
  } catch (e) {
    res.status(503).json({ ok: false, error: 'logic bridge unreachable', detail: e.message });
  }
});

// ── XR18 OSC bridge (Bill 2026-07-15) ──────────────────────────────────
// The sidecar owns a UDP OSC client to the XR18 on :10024. info = deep
// probe (xinfo/snapshot/main LR/aux buses — many round trips, so a long
// bound); query/set are single-parameter reads/writes on the OSC tree.
app.get('/api/xr18/info', async (req, res) => {
  try {
    const r = await sidecarFetch('/xr18/info', undefined, 15000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

app.get('/api/xr18/query', async (req, res) => {
  try {
    const r = await sidecarFetch('/xr18/query?path=' + encodeURIComponent(String(req.query.path || '')), undefined, 4000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

app.post('/api/xr18/ip', async (req, res) => {
  try {
    const r = await sidecarFetch('/xr18/ip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    }, 6000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

app.post('/api/xr18/set', async (req, res) => {
  try {
    const r = await sidecarFetch('/xr18/set', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    }, 5000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

// Amp programs (Bill 2026-07-30). A program is a COMPLETE state of the wedge
// send matrix — all 8 sources (Main L/R on ch 1-2, six stems on ch 11-16) against
// all 6 aux buses — so programs are mutually exclusive and switching between them
// can't leave stray sends in a wedge. The registry, the 48 writes and their
// readback verification all live in the sidecar; these are pure proxies.
//   GET  /amp-programs  → the registry (what the UI offers)
//   GET  /amp-program   → what program the BOARD is in (reconciliation)
//   POST /amp-program   → {program, step?, fast?}; fast skips verification and is
//                         ONLY for rotation ticks (48 verified writes = 96 round
//                         trips, far too slow for a 1 Hz rotation)
//   GET  /preflight     → console link settings that would silently defeat a
//                         program (see CONTRACTS EX-10)
app.get('/api/xr18/amp-programs', async (req, res) => {
  try {
    const r = await sidecarFetch('/xr18/amp-programs', undefined, 4000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

app.get('/api/xr18/amp-program', async (req, res) => {
  try {
    const r = await sidecarFetch('/xr18/amp-program', undefined, 40000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

app.post('/api/xr18/amp-program', async (req, res) => {
  // Rotation ticks must return well inside one tick, so they get a tight
  // timeout; a verified 48-write walk needs a generous one.
  const fast = !!(req.body && req.body.fast);
  try {
    const r = await sidecarFetch('/xr18/amp-program', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    }, fast ? 3000 : 60000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

app.get('/api/xr18/preflight', async (req, res) => {
  try {
    const r = await sidecarFetch('/xr18/preflight', undefined, 8000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

// ── Logic Pro key-command bridge (Bill 2026-07-17) ─────────────────────
// Drives Logic's transport by sending its own key commands via
// AppleScript (osascript): activate Logic Pro, then System Events
// keystroke/key-code. Whitelisted: named actions, or a single
// alphanumeric key / known key code + modifier set, so the desk can
// grow new methods without new server code. NOTE: macOS Accessibility
// permission must be granted to the process running node (System
// Settings > Privacy & Security > Accessibility) or keystrokes are
// silently swallowed.
const LOGIC_KEY_ACTIONS = {
  record:       { key: 'r' },
  playstop:     { code: 49 },   // space: play/stop toggle
  stop:         { code: 49 },
  rtz:          { code: 36 },   // return: go to beginning
  cycle:        { key: 'c' },
  metronome:    { key: 'k' },
  countin:      { key: 'k', mods: ['shift'] },
  undo:         { key: 'z', mods: ['command'] },
  save:         { key: 's', mods: ['command'] },
};
const LOGIC_ALLOWED_CODES = new Set([36, 48, 49, 51, 53, 123, 124, 125, 126]);
const LOGIC_ALLOWED_MODS = new Set(['command', 'shift', 'option', 'control']);
function logicKeystrokeArgs(body) {
  let spec = body.action && LOGIC_KEY_ACTIONS[String(body.action)] ? LOGIC_KEY_ACTIONS[String(body.action)] : null;
  if (!spec) {
    const key = body.key != null ? String(body.key) : null;
    const code = body.code != null ? parseInt(body.code, 10) : null;
    if (key && /^[a-z0-9]$/i.test(key)) spec = { key: key.toLowerCase(), mods: body.mods };
    else if (code != null && LOGIC_ALLOWED_CODES.has(code)) spec = { code, mods: body.mods };
    else return null;
  }
  const mods = (spec.mods || body.mods || []).map(m => String(m).toLowerCase()).filter(m => LOGIC_ALLOWED_MODS.has(m));
  const using = mods.length ? ` using {${mods.map(m => m + ' down').join(', ')}}` : '';
  const line = spec.key != null
    ? `tell application "System Events" to keystroke "${spec.key}"${using}`
    : `tell application "System Events" to key code ${spec.code}${using}`;
  return ['-e', 'tell application "Logic Pro" to activate', '-e', 'delay 0.15', '-e', line];
}

app.post('/api/desktop/logic-key', express.json(), (req, res) => {
  const args = logicKeystrokeArgs(req.body || {});
  if (!args) return res.status(400).json({ error: 'unsupported key spec', allowed_actions: Object.keys(LOGIC_KEY_ACTIONS) });
  try {
    require('child_process').spawn('osascript', args, { detached: true, stdio: 'ignore' }).unref();
    res.json({ ok: true, sent: args[args.length - 1] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── One-button Performer reset (Bill 2026-07-27) ────────────────────────
// Relaunches the MIDI sidecar + this server via `performer.sh start` —
// the SAFE reset: an active ingest job is deliberately left alone
// (performer.sh start never kills the runner). The child is detached and
// delayed so it survives this very process dying mid-restart. The repo
// root (where performer.sh lives) is one level above bt-construction-kit.
app.post('/api/performer/reset', (req, res) => {
  try {
    const repoRoot = path.join(__dirname, '..');
    const child = require('child_process').spawn('/bin/sh',
      ['-c', 'sleep 1; exec ./performer.sh start'],
      { cwd: repoRoot, detached: true, stdio: 'ignore' });
    child.unref();
    res.json({ ok: true, msg: 'restarting sidecar + server — back in ~10s (active render untouched)' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Keyboard Maestro macros (Bill 2026-07-24): the PORTALS strip's
// ChatGPT/Perplexity buttons fire KM voice-mode macros instead of opening
// browser tabs. Whitelisted ids → exact macro names (rename here if the
// macros are renamed in KM). osascript arg-array form — no string
// interpolation into the script, same injection-safe pattern as logic-key.
const KM_MACROS = {
  chatgpt:    'ChatGPT Voice Mode',
  perplexity: 'Perplexity Voice Mode',
  claude:     'Claude Voice Mode',
};
app.post('/api/desktop/km-macro', express.json(), (req, res) => {
  const name = KM_MACROS[(req.body && req.body.macro) || ''];
  if (!name) return res.status(400).json({ error: 'unknown macro id', allowed: Object.keys(KM_MACROS) });
  try {
    const p = require('child_process').spawn('osascript',
      ['-e', 'on run argv', '-e', 'tell application "Keyboard Maestro Engine" to do script (item 1 of argv)', '-e', 'end run', name]);
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('close', (code) => {
      if (code === 0) return res.json({ ok: true, macro: name });
      res.status(500).json({ error: (err.trim() || 'osascript failed') +
        ` — is Keyboard Maestro running with a macro named "${name}"?` });
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── docs browser (Bill 2026-07-18): the full project documentation,
// readable inside the UI. Lists every tracked .md; serves one bounded
// file at a time. Restricted to the repo's md files — never a free
// path read.
const DOCS_ROOT = path.join(__dirname, '..');
async function listDocs() {
  const out = [];
  const addDir = async (rel) => {
    const dir = path.join(DOCS_ROOT, rel);
    try {
      for (const f of await fs.promises.readdir(dir)) {
        if (f.toLowerCase().endsWith('.md')) out.push((rel ? rel + '/' : '') + f);
      }
    } catch (e) {}
  };
  await addDir('');
  await addDir('docs');
  await addDir('desktop');
  return out.sort();
}
app.get('/api/docs/list', async (req, res) => {
  try {
    res.json({ ok: true, docs: await listDocs() });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/docs/get', async (req, res) => {
  try {
    const name = String(req.query.name || '');
    const all = await listDocs();
    if (!all.includes(name)) return res.status(404).json({ ok: false, error: 'unknown doc' });
    const text = await fs.promises.readFile(path.join(DOCS_ROOT, name), 'utf8');
    res.json({ ok: true, name, text: text.slice(0, 400000) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/midi/monitor', async (req, res) => {
  try {
    const r = await sidecarFetch('/monitor', undefined, 3000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

// ── MPL AI (Bill 2026-11-10) ───────────────────────────────────────────────
// The MIDI page's AI song buttons and chat box write MPL into the bank.
// Bill chose the Claude Code CLI on the Performer (`claude -p`, his Claude
// subscription — no API key). The prompt carries the MPL grammar
// (docs/18_MPL_LANGUAGE.md), the current bank and the request; the answer
// must be one JSON object: { reply, bpm, slots: [{ i, name, src }], start }.
// The page validates every slot with its own parser before using it.
function mplClaudeBin() {
  const home = os.homedir();
  const cands = [process.env.CLAUDE_BIN, path.join(home, '.local/bin/claude'), path.join(home, '.claude/local/claude'),
                 '/opt/homebrew/bin/claude', '/usr/local/bin/claude', path.join(home, '.npm-global/bin/claude')];
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch (e) {} }
  try {
    const out = execFileSync('/bin/zsh', ['-lc', 'command -v claude'], { timeout: 4000, encoding: 'utf8' }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch (e) {}
  return null;
}
let mplAiBusy = false;
app.get('/api/mpl/ai/status', (req, res) => {
  const bin = mplClaudeBin();
  res.json({ ok: !!bin, bin, busy: mplAiBusy });
});
function mplAiPrompt(body) {
  let grammar = '';
  try { grammar = fs.readFileSync(path.join(__dirname, '..', 'docs', '18_MPL_LANGUAGE.md'), 'utf8'); } catch (e) {}
  const keyOf = (i) => i < 10 ? String(i) : String.fromCharCode(55 + i);
  const bank = (Array.isArray(body.bank) ? body.bank : []).slice(0, 36)
    .map((b, i) => ({ i, key: keyOf(i), name: String((b && b.name) || '').slice(0, 48), src: String((b && b.src) || '').slice(0, 4096) }))
    .filter(b => b.name || b.src.trim());
  const si = Math.max(0, Math.min(35, Math.round(+body.slot || 0)));
  const q = (x, n) => JSON.stringify(String(x == null ? '' : x).slice(0, n));
  const ask = body.mode === 'row'
    /* the Performer's MPL Player panel (2026-11-23): rewrite one row of a song file as the musician asks */
    ? `Rewrite ONE row of a song file: slot 0, the ${String(body.strip || 'instrument').replace(/[^a-z]/gi, '').slice(0, 12)} part named ${q(body.name, 48)}. ` +
      `It holds now: ${q(body.current, 4096)}. The musician wants: ${q(body.hint, 1000)}. ` +
      `Rules for this row: one line; it must be EXACTLY ${Math.max(1, Math.min(4096, +body.beats || 16))} beats long — count them before answering; ` +
      'keep its m# channel token at the start (and its p# if it has one); do not call or launch other slots. ' +
      (body.strip === 'drums'
        ? 'It is the whole drum kit on one row, so drums that sound together are written as a stack between bars with commas: |C,F#| is kick and ' +
          'closed hat together. A stack takes one step; its length comes from the group or goes after the closing bar, as in 4e(|C,F#|,F#,|D,F#|,F#). '
        : 'It plays one note at a time. ') +
      `The song is in ${q(body.key, 24)} at ${Math.round(+body.bpm || 120)} bpm. Rows that play at the same time, for context only (do not change ` +
      `them): ${JSON.stringify((Array.isArray(body.with) ? body.with : []).slice(0, 8).map(x => ({ name: String((x && x.name) || '').slice(0, 48), src: String((x && x.src) || '').slice(0, 1500) })))}. ` +
      'Answer with exactly one entry in "slots": i = 0, the same name, the new MPL in "src". Leave "start" empty and keep the tempo.'
    : body.mode === 'slot'
    ? `Recommend ONE sequence for slot ${si} (key ${keyOf(si)}` + (body.name ? `, named "${String(body.name).slice(0, 16)}"` : '') + '). ' +
      (String(body.hint || '').trim() ? `The musician wants: "${String(body.hint).slice(0, 1000)}". ` : 'The musician left it to you: write something that would sound good with the bank. ') +
      (String(body.current || '').trim() ? `The slot holds now: ${JSON.stringify(String(body.current).slice(0, 2000))} — use it as a starting point if it helps. ` : '') +
      `Slots playing right now: ${JSON.stringify(body.running || [])}. It must fit with them (key, feel, register, channel) and its length must be ` +
      `a whole number of bars that lines up with theirs. ` +
      `If the request is ONE instrument part, answer with exactly one entry in "slots", i = ${si}` + (body.name ? ' and the same name' : ' and a short name') + '. ' +
      `If it asks for SEVERAL parts played together (e.g. "drums and slap bass"), make a GROUP: slot ${si} becomes the group — launches only, ` +
      `e.g. "@drums${keyOf(si)}&,@slap${keyOf(si)}&" — and each part goes in its own slot chosen from these EMPTY slots, in this order: ` +
      `${JSON.stringify((Array.isArray(body.free) ? body.free : []).slice(0, 12))}. Give every part a unique name (letter first, letters/digits, max 16 ` +
      `characters, ending with ${keyOf(si)} so it cannot clash with other slots), make every part EXACTLY the same number of beats (whole bars), ` +
      `drums on m10 (split kick/snare and hats into two parts if needed — a part plays one note at a time), and follow the channel convention ` +
      `(lead m11, bass m13, guitar m14, keys/pad m15, strings/FX m16; set the sound with p#, e.g. p36 slap bass). ` +
      'Never write any other slot; leave "start" empty and keep the tempo.'
    : body.mode === 'song'
    ? `Write a new ${String(body.style || 'rock').slice(0, 60)} song groove in ${String(body.key || 'E').slice(0, 12)} at ${+body.bpm || 120} bpm, ` +
      `${Math.max(1, Math.min(16, +body.bars || 4))} bars per pass, using the song layout below. Fill slots 0-4 and list them all in "start".`
    : `The musician says: "${String(body.message || '').slice(0, 2000)}". Change the bank to do that. ` +
      `Slots playing right now: ${JSON.stringify(body.running || [])} (changed playing slots switch over at their next pass; ` +
      `only put slots in "start" if the musician asks to start or restart playback — those slots will be restarted together on beat 1).`;
  return [
    'You write MPL, the MIDI Programming Language of the simpleStem MIDI console. A bank has 36 slots (i 0-35; their keys are 0-9 then A-Z,',
    'so i 10 = key A); each slot is an MPL',
    'program that loops. The console plays them to Logic Pro over MIDI. Answer with ONE JSON object and nothing else (no prose,',
    'no code fences):',
    '{"reply": "one or two plain sentences for the musician", "bpm": <number>, "slots": [{"i": <0-35>, "name": "<= 16 chars", "src": "<MPL>"}], "start": [<slot numbers>]}',
    'Include only the slots you add or change. Do not use any tools; just answer.',
    '',
    'MIDI channel convention (fixed): channels match the amps / backing-track outputs: 11 V lead; 10 drums (General MIDI drum',
    'notes, p# picks the kit; Logic plays them through the D amp); 13 B bass; 14 G guitar sounds; 15 P keys/organ/pad;',
    '16 O strings/brass/FX. Use only 10, 11 and 13-16 for notes. Channel 12 is empty; channel 5 is reserved for the Helix (never send',
    'notes on 5); 1-4 and 6-9 are unused. One channel plays one sound at a time: the last p# sent on it wins, so parts sharing a channel share its sound.',
    'Notes are CAPITAL letters A-G; lowercase b after a note is a flat (Bb2), lowercase',
    'w/q/e/s are durations. Song layout: slot 0 "kick" kick + snare on m10; slot 4 "hats" hi-hat/ride/crash on m10;',
    'slot 1 "bass" m13 p38; slot 2 "pad" m15 p89; slot 3 "lead" m11 p81. m# and p# are optional: a slot without m# plays on the',
    'default channel (11); give a part its m# (and p# for its sound) when it needs another channel or sound — drums always m10.',
    'A slot sounds one note at a time (chords are only ! major and m! minor triads), which is why drums are split over two slots.',
    'GM drums: B1 kick 2 (35), C2 kick (36), C#2 side stick (37), D2 snare (38), D#2 clap (39), E2 electric snare (40),',
    'F2 low floor tom (41), F#2 closed hat (42), G2 high floor tom (43), G#2 pedal hat (44), A2 low tom (45), A#2 open hat (46),',
    'B2 low-mid tom (47), C3 hi-mid tom (48), C#3 crash (49), D3 high tom (50), D#3 ride (51), F3 ride bell (53), F#3 tambourine (54),',
    'G3 splash (55), G#3 cowbell (56). Pitch: MIDI = 12*(octave+1) + semitone. NOTATION: write notes WITHOUT octave digits, as',
    '+ / - marks relative to the C that plays the bass drum (MIDI 36): on m10 C = kick, D = snare, F# = closed hat, A# = open hat,',
    'C#+ = crash, D#+ = ride. Pitched parts count from the same C: bass mostly C to C+, middle C = C++, leads around C+++. Move a',
    'whole phrase with an octave group instead of marking each note: ++(C,E,G); with a loop the count goes first: 4++(C,E,G).',
    'TIMING IS CRITICAL: the slots start together on beat 1 and loop independently, so every slot in a song must last exactly the',
    'same number of beats per pass: bars x 4 quarter beats. Durations: w = 4 beats, q = 1, e = 0.5, s = 0.25; rests count',
    '(R, Re, Rs; and each extra comma is a quarter rest). Count each slot before answering. Prefer N( ) loops to keep it short;',
    'avoid ... trajectories and .. ranges.',
    'DEFAULTS FIRST: a bare note is in the bass drum\'s octave (C = MIDI 36), a quarter note, at 120 bpm, so write only what differs. Never write',
    'q (A not Aq, R not Rq). A run of notes with one length takes it once on the group head: 4e(E,F,G,A) = 4(Ee,Fe,Ge,Ae) — the count,',
    'then the length, then any octave marks, then "(": 2e-(C,E). A note\'s own letter still wins inside the group.',
    'STARTING SEQUENCES: a slot that no other slot calls starts with its m# (m11,... / m10,... for drums). Subroutines (slots other',
    'slots call) usually have no m#: they play on the caller\'s channel, and they may but usually do not change program.',
    'DYNAMICS: ^ ^^ ^^^ after a note make that one note louder (a little, a lot, max); v vv vvv softer (vvv = a ghost note).',
    'TEMPO: 88T sets the tempo of the whole bank to 88 bpm from that point (30T-300T, capital T). Use it only when asked for a tempo change inside the MPL; otherwise set "bpm" in the reply.',
    'STACKS: |C,F#| plays the notes between the bars TOGETHER on one step (kick + hat); each note inside may take ^ or v; the length letter goes after the closing bar: |C,F#|e. Use stacks so one drum row can carry kick, snare and hats.',
    'Use them for accents and ghost notes: D--^ snare accent, D--svvv ghost, Ee^ a pushed melody note.',
    '',
    'MPL reference:',
    grammar,
    '',
    'Current bank (JSON, filled slots only): ' + JSON.stringify(bank),
    'Current tempo: ' + (+body.bpm || 120) + ' bpm. Keep it unless asked to change it.',
    '',
    'Request: ' + ask,
  ].join('\n');
}
function mplAiExtract(text) {
  const t = String(text || '');
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const cand = fence ? fence[1] : t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1);
  const j = JSON.parse(cand);
  const slots = (Array.isArray(j.slots) ? j.slots : [])
    .filter(x => x && Number.isInteger(+x.i) && +x.i >= 0 && +x.i <= 35 && typeof x.src === 'string')
    .map(x => ({ i: +x.i, name: String(x.name || '').slice(0, 48), src: x.src.slice(0, 4096) }));
  const start = (Array.isArray(j.start) ? j.start : []).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 35);
  const bpm = Math.max(30, Math.min(300, Math.round(+j.bpm || 0))) || null;
  return { reply: String(j.reply || '').slice(0, 600), bpm, slots, start };
}
app.post('/api/mpl/ai', express.json({ limit: '200kb' }), async (req, res) => {
  const bin = mplClaudeBin();
  if (!bin) return res.status(503).json({ ok: false, error: 'Claude Code is not installed on this Mac (no `claude` command found).' });
  if (mplAiBusy) return res.status(429).json({ ok: false, error: 'The AI is still working on the last request.' });
  mplAiBusy = true;
  const t0 = Date.now();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mpl-ai-'));
  try {
    const out = await new Promise((resolve, reject) => {
      const env = { ...process.env, PATH: `${path.dirname(bin)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}` };
      const p = spawn(bin, ['-p', 'Follow the instructions in the input exactly and answer with the JSON object only.'], { cwd, env });
      let so = '', se = '';
      const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) {} reject(new Error('the AI took longer than 150 s')); }, 150000);
      p.stdout.on('data', d => { so += d; });
      p.stderr.on('data', d => { se += d; });
      p.on('error', e => { clearTimeout(timer); reject(e); });
      p.on('close', code => {
        clearTimeout(timer);
        if (code !== 0 && !so.trim()) reject(new Error((se || `claude exited ${code}`).trim().split('\n').pop().slice(0, 300)));
        else resolve(so);
      });
      /* If claude exits before reading its input (e.g. signed out) the
         write fails with EPIPE — without this handler that error crashed
         the whole server (found 2026-11-11). */
      p.stdin.on('error', () => {});
      p.stdin.end(mplAiPrompt(req.body || {}));
    });
    let result;
    try { result = mplAiExtract(out); }
    catch (e) {
      /* Say what Claude Code actually said (2026-11-11: an expired login
         showed up only as "did not answer with valid JSON"). */
      const said = String(out || '').trim();
      const first = said.split('\n').find(l => l.trim()) || '(no output)';
      const auth = /authenticat|oauth|log ?in|api key|credential|unauthori[sz]ed/i.test(said);
      const error = auth
        ? 'Claude Code on the Performer is not signed in — it said: "' + first.slice(0, 200) + '". Open Terminal on the Performer, run `claude`, type /login, sign in, then /exit and try again.'
        : (said.indexOf('{') < 0 ? 'Claude Code answered without any JSON — it said: "' + first.slice(0, 200) + '"' : 'The AI did not answer with valid JSON (' + e.message + ').');
      logActivity('warn', 'midi', 'MPL AI failed: ' + error);
      return res.status(502).json({ ok: false, error, raw: said.slice(0, 1500) });
    }
    logActivity('info', 'midi', `MPL AI (${(req.body && req.body.mode) || 'chat'}): ${result.slots.length} slot(s) in ${Math.round((Date.now() - t0) / 1000)}s`);
    res.json({ ok: true, ms: Date.now() - t0, result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  } finally {
    mplAiBusy = false;
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch (e) {}
  }
});

// ── MPL BANK FILES (2026-11-14) ─────────────────────────────────────────
// The MIDI console writes every change of the selected bank straight back
// to its file in public/mpl-banks/. That folder is local disk in the code
// clone, never Drive, so this works with no internet. Only a bank file that
// already exists can be written; index.json cannot. Write is tmp + rename.
const MPL_BANK_DIR = path.join(__dirname, 'public', 'mpl-banks');
const MPL_BANK_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.json$/;
app.put('/api/mpl/banks/:file', async (req, res) => {
  const file = String(req.params.file || '');
  const b = req.body || {};
  if (!MPL_BANK_FILE_RE.test(file) || file === 'index.json') return res.status(400).json({ ok: false, error: 'bad bank file name' });
  if (b.format !== 'simplestem-mpl-bank' || !Array.isArray(b.slots) || b.slots.length > 5000 ||
      b.slots.some(x => !x || typeof x.src !== 'string' || x.src.length > 4096)) {
    return res.status(400).json({ ok: false, error: 'not a bank (format simplestem-mpl-bank with a slots list)' });
  }
  const dest = path.join(MPL_BANK_DIR, file), tmp = dest + '.tmp';
  try {
    await fsp.access(dest);
    await fsp.writeFile(tmp, JSON.stringify(b, null, 2) + '\n');
    await fsp.rename(tmp, dest);
    res.json({ ok: true, file, slots: b.slots.length });
  } catch (e) {
    res.status(e.code === 'ENOENT' ? 404 : 500).json({ ok: false, error: e.code === 'ENOENT' ? 'no such bank file' : e.message });
  }
});

// ── MPL LIBRARY (2026-11-11) ────────────────────────────────────────────
// One JSON file per MPL set: <SIMPLE_STEM_ROOT>/MPL_LIBRARY/<id>.mpl.json
// (a sibling of STEMS, so song scans never see it; Drive syncs it to the
// Librarian). A set is a program: `main` (or `start`, for AI songs whose
// parts start together) is the entry point and `parts` are its named
// subroutines. Metadata says who made it — the user, or an AI with the
// prompt it was given. Deleting moves the file to MPL_LIBRARY/_trash/.
// Format: docs/19_MPL_LIBRARY.md.
const MPL_LIB_DIR = path.join(SIMPLE_STEM_ROOT, 'MPL_LIBRARY');
const MPL_SET_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const MPL_PART_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const mplSetPath = (id) => path.join(MPL_LIB_DIR, id + '.mpl.json');
function mplSlug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'set';
}
function mplStamp(d) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}
function mplSetProblem(b) {
  if (!b || typeof b !== 'object') return 'no set in the request';
  if (!String(b.name || '').trim()) return 'the set needs a name';
  if (!Array.isArray(b.parts) || !b.parts.length) return 'the set needs at least one part';
  if (b.parts.length > 64) return 'too many parts (max 64)';
  const names = new Set();
  for (const pt of b.parts) {
    if (!pt || !MPL_PART_NAME_RE.test(String(pt.name || ''))) return 'bad part name "' + (pt && pt.name) + '" (letter first, then letters/digits/_ , max 48)';
    const k = pt.name.toLowerCase();
    if (names.has(k)) return 'two parts are named "' + pt.name + '"';
    names.add(k);
    if (typeof pt.src !== 'string' || !pt.src.trim() || pt.src.length > 20000) return 'part "' + pt.name + '" has no MPL text (or over 20000 chars)';
  }
  if (b.main && !names.has(String(b.main).toLowerCase())) return 'main "' + b.main + '" is not one of the parts';
  if (b.start && (!Array.isArray(b.start) || b.start.some(n => !names.has(String(n).toLowerCase())))) return 'start lists a part that is not in the set';
  if (!b.main && !(b.start && b.start.length)) return 'the set needs a main part (or a start list)';
  const by = b.created_by && b.created_by.kind;
  if (by && by !== 'user' && by !== 'ai') return 'created_by.kind must be "user" or "ai"';
  return null;
}
async function mplWriteSet(set) {
  await fsp.mkdir(MPL_LIB_DIR, { recursive: true });
  const fp = mplSetPath(set.id), tmp = fp + '.tmp-' + process.pid;
  await fsp.writeFile(tmp, JSON.stringify(set, null, 2) + '\n');
  await fsp.rename(tmp, fp);
}
const mplSetSummary = (s) => ({
  id: s.id, name: s.name, description: s.description || '', created_by: s.created_by || null,
  prompt: s.prompt || '', created_at: s.created_at || '', modified_at: s.modified_at || '',
  bpm: s.bpm || 0, key: s.key || '', tags: s.tags || [], main: s.main || '', start: s.start || [],
  parts: (s.parts || []).length,
});
app.get('/api/mpl/library', async (req, res) => {
  try {
    let files = [];
    try { files = await withDriveBudget(fsp.readdir(MPL_LIB_DIR), 6000, 'mpl-library'); }
    catch (e) { if (e.code === 'ENOENT') return res.json({ ok: true, dir: MPL_LIB_DIR, sets: [] }); throw e; }
    const sets = [], skipped = [];
    for (const f of files.filter(f => f.endsWith('.mpl.json') && !f.startsWith('.'))) {
      try { sets.push(mplSetSummary(JSON.parse(await withDriveBudget(fsp.readFile(path.join(MPL_LIB_DIR, f), 'utf8'), 4000, 'mpl-set')))); }
      catch (e) { skipped.push(f + ': ' + e.message); }
    }
    sets.sort((a, b) => String(b.modified_at || b.created_at).localeCompare(String(a.modified_at || a.created_at)));
    res.json({ ok: true, dir: MPL_LIB_DIR, sets, skipped });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/mpl/library/:id', async (req, res) => {
  const id = String(req.params.id || '');
  if (!MPL_SET_ID_RE.test(id)) return res.status(400).json({ ok: false, error: 'bad set id' });
  try { res.json({ ok: true, set: JSON.parse(await fsp.readFile(mplSetPath(id), 'utf8')) }); }
  catch (e) { res.status(e.code === 'ENOENT' ? 404 : 500).json({ ok: false, error: e.code === 'ENOENT' ? 'no such set' : e.message }); }
});
// Save. Body = the set. With an existing `id` it updates that file (its
// creator, prompt and created_at are kept); otherwise it makes a new id
// from the name + time. The server stamps times, host and the user name.
app.post('/api/mpl/library', async (req, res) => {
  const b = req.body || {};
  const problem = mplSetProblem(b);
  if (problem) return res.status(400).json({ ok: false, error: problem });
  try {
    const now = new Date();
    let prev = null;
    if (b.id) {
      if (!MPL_SET_ID_RE.test(String(b.id))) return res.status(400).json({ ok: false, error: 'bad set id' });
      try { prev = JSON.parse(await fsp.readFile(mplSetPath(b.id), 'utf8')); } catch (e) { prev = null; }
    }
    let id = prev ? prev.id : mplSlug(b.name) + '-' + mplStamp(now);
    const taken = async (x) => { try { await fsp.access(mplSetPath(x)); return true; } catch (e) { return false; } };
    for (let n = 2; !prev && await taken(id); n++) id = mplSlug(b.name) + '-' + mplStamp(now) + '-' + n;
    const by = b.created_by && b.created_by.kind === 'ai'
      ? { kind: 'ai', name: String(b.created_by.name || 'Claude'), model: String(b.created_by.model || ''), via: String(b.created_by.via || '') }
      : { kind: 'user', name: String((b.created_by && b.created_by.name) || os.userInfo().username) };
    // Unknown fields in an existing file are kept, and a free-form `meta`
    // object is merged in, so hand-added metadata survives re-saves.
    const meta = { ...((prev && prev.meta) || {}), ...((b.meta && typeof b.meta === 'object' && !Array.isArray(b.meta)) ? b.meta : {}) };
    const set = {
      ...(prev || {}),
      format: 'simplestem-mpl-set', version: 1, id,
      name: String(b.name).trim().slice(0, 80),
      description: String(b.description || (prev && prev.description) || ''),
      created_by: prev ? prev.created_by : by,
      prompt: prev ? (prev.prompt || '') : String(b.prompt || ''),
      ai_reply: prev ? (prev.ai_reply || '') : String(b.ai_reply || ''),
      created_at: prev ? prev.created_at : now.toISOString(),
      modified_at: now.toISOString(),
      ...(prev ? { modified_by: by } : {}),
      host: MACHINE_IDENTITY,
      tags: Array.isArray(b.tags) ? b.tags.map(String).slice(0, 20) : [],
      key: String(b.key || ''),
      bpm: Math.max(0, Math.min(300, Math.round(+b.bpm || 0))),
      ...(b.main ? { main: String(b.main) } : {}),
      ...(b.start && b.start.length ? { start: b.start.map(String) } : {}),
      parts: b.parts.map(pt => ({ name: pt.name, src: pt.src,
        vol: Math.max(0, Math.min(100, Math.round(pt.vol == null ? 100 : +pt.vol))),
        ...(pt.channel ? { channel: +pt.channel } : {}) })),
      ...(Object.keys(meta).length ? { meta } : {}),
    };
    if (!b.main) delete set.main;
    if (!(b.start && b.start.length)) delete set.start;
    await mplWriteSet(set);
    logActivity('info', 'midi', `MPL library: ${prev ? 'updated' : 'saved'} "${set.name}" (${set.parts.length} parts, by ${set.created_by.kind})`);
    res.json({ ok: true, id, updated: !!prev, set: mplSetSummary(set) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.delete('/api/mpl/library/:id', async (req, res) => {
  const id = String(req.params.id || '');
  if (!MPL_SET_ID_RE.test(id)) return res.status(400).json({ ok: false, error: 'bad set id' });
  try {
    const trash = path.join(MPL_LIB_DIR, '_trash');
    await fsp.mkdir(trash, { recursive: true });
    await fsp.rename(mplSetPath(id), path.join(trash, id + '.' + mplStamp(new Date()) + '.mpl.json'));
    logActivity('info', 'midi', `MPL library: moved "${id}" to _trash`);
    res.json({ ok: true });
  } catch (e) { res.status(e.code === 'ENOENT' ? 404 : 500).json({ ok: false, error: e.code === 'ENOENT' ? 'no such set' : e.message }); }
});

// ── MPL SAMPLES (Bill 2026-11-20) ────────────────────────────────────────
// Short audio clips an MPL sequence plays with *name. They live in
// SAMPLES/ under the simpleStem root on Drive, one file per sample; the
// name is the file name without its extension, letters digits and _ only.
//   GET  /api/mpl/samples              -> { ok, dir, samples: [{ name, file, bytes }] }
//   POST /api/mpl/samples?name=<file>  -> body = the audio bytes; saves it, returns { ok, name, file }
//   GET  /api/audio/sample/:file       -> the audio (cached locally like the other audio)
const MPL_SAMPLES_DIR = path.join(SIMPLE_STEM_ROOT, 'SAMPLES');
const AUDIO_CACHE_SAMPLES = path.join(AUDIO_CACHE_DIR, 'SAMPLES');
try { fs.mkdirSync(AUDIO_CACHE_SAMPLES, { recursive: true }); } catch (e) {}
const MPL_SAMPLE_EXT_RE = /\.(wav|mp3|m4a|aac|ogg|flac)$/i;
const mplSampleStem = (f) => String(f).replace(/\.[^.]+$/, '');
async function mplSampleFiles() {
  let files = [];
  try { files = await fsp.readdir(MPL_SAMPLES_DIR); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return files.filter(f => MPL_SAMPLE_EXT_RE.test(f) && !f.startsWith('.') && /^[A-Za-z0-9_]{1,64}$/.test(mplSampleStem(f)));
}
app.get('/api/mpl/samples', async (req, res) => {
  try {
    const out = [];
    for (const f of await mplSampleFiles()) { let bytes = 0; try { bytes = (await fsp.stat(path.join(MPL_SAMPLES_DIR, f))).size; } catch (e) {} out.push({ name: mplSampleStem(f), file: f, bytes }); }
    out.sort((a, b) => a.name.localeCompare(b.name));
    res.json({ ok: true, dir: MPL_SAMPLES_DIR, samples: out });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/mpl/samples', express.raw({ type: () => true, limit: '30mb' }), async (req, res) => {
  try {
    const orig = path.basename(String(req.query.name || ''));
    const em = MPL_SAMPLE_EXT_RE.exec(orig);
    if (!em) return res.status(400).json({ ok: false, error: 'a sample is a .wav, .mp3, .m4a, .aac, .ogg or .flac file' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ ok: false, error: 'the file arrived empty' });
    const ext = em[1].toLowerCase();
    let stem = mplSampleStem(orig).replace(/[^A-Za-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'sample';
    await fsp.mkdir(MPL_SAMPLES_DIR, { recursive: true });
    const have = await mplSampleFiles();
    const taken = (st) => have.find(f => mplSampleStem(f).toLowerCase() === st.toLowerCase());
    let name = stem, n = 1, reused = false;
    for (;;) {
      const f = taken(name);
      if (!f) break;
      let same = false;                                   // the same clip dropped again: keep the one file
      try { same = f.toLowerCase().endsWith('.' + ext) && (await fsp.stat(path.join(MPL_SAMPLES_DIR, f))).size === req.body.length && (await fsp.readFile(path.join(MPL_SAMPLES_DIR, f))).equals(req.body); } catch (e) {}
      if (same) { reused = true; break; }
      name = stem + '_' + (++n);
    }
    const file = reused ? taken(name) : name + '.' + ext;
    if (!reused) {
      const tmp = path.join(MPL_SAMPLES_DIR, '.' + file + '.tmp');
      await fsp.writeFile(tmp, req.body);
      await fsp.rename(tmp, path.join(MPL_SAMPLES_DIR, file));
      try { await fsp.writeFile(path.join(AUDIO_CACHE_SAMPLES, file), req.body); } catch (e) {}
      logActivity('info', 'midi', `MPL sample: saved ${file} (${req.body.length} bytes)`);
    }
    res.json({ ok: true, name: mplSampleStem(file), file, bytes: req.body.length, reused });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/audio/sample/:file', (req, res) => {
  const file = path.basename(String(req.params.file || ''));
  if (!MPL_SAMPLE_EXT_RE.test(file) || file.startsWith('.')) return res.status(400).send('Bad sample name');
  sendCachedAudio(req, res, path.join(MPL_SAMPLES_DIR, file), path.join(AUDIO_CACHE_SAMPLES, file));
});

app.get('/api/midi/chain-test', async (req, res) => {
  try {
    const r = await sidecarFetch('/chain/test', undefined, 6000);
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

app.get('/api/midi/health', async (req, res) => {
  try {
    const r = await sidecarFetch('/health');
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message });
  }
});

app.post('/api/midi/send', async (req, res) => {
  try {
    const r = await sidecarFetch('/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    });
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ error: 'midi sidecar unreachable', detail: e.message });
  }
});

// Send-ahead scheduling (2026-11-11): /api/midi/send with {at, tag} is
// queued in the sidecar and sent on time; cancel drops a tag's pending
// note_ons and flushes its note_offs; timing reports how late they left.
app.post('/api/midi/cancel', async (req, res) => {
  try {
    const r = await sidecarFetch('/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req.body || {}) });
    res.status(r.status).json(r.body);
  } catch (e) { res.status(503).json({ error: 'midi sidecar unreachable', detail: e.message }); }
});
app.get('/api/midi/timing', async (req, res) => {
  try {
    const r = await sidecarFetch('/timing', undefined, 1500);
    res.status(r.status).json(r.body);
  } catch (e) { res.status(503).json({ ok: false, error: 'midi sidecar unreachable', detail: e.message }); }
});

// MIDI clock control — the sidecar owns the 24-ppqn clock thread; the
// portal just tells it start/bpm/stop. Body: { action: 'start'|'bpm'|'stop',
// bpm?, port? }. Broadcasts to all outputs unless `port` narrows it.
// Sound Desktop: reveal a song folder in the REAL Finder (the server runs
// on the Mac, so `open` works). Restricted to STEMS song dirs via
// safeSongDir; unknown/missing base falls back to the STEMS root so the
// desk's double-click always lands somewhere sensible.
// Shared desk-folder resolver (Bill 2026-07-14: "open the recently
// created folder, not the general STEMS parent"): exact base -> title
// match against the STEMS directory names (newest match wins) -> the
// newest STEMS folder if modified in the last 30 min (a just-queued
// render) -> STEMS root. All reads ASYNC with a 3 s bound — never a sync
// Drive read on the event loop (house policy).
async function resolveDeskFolder(base, title) {
  const stemsRoot = path.join(SIMPLE_STEM_ROOT, 'STEMS');
  if (base) {
    const s = safeSongDir(base);
    if (s && await Promise.race([fs.promises.access(s.dir).then(() => true, () => false), new Promise(r => setTimeout(() => r(false), 3000))])) return { target: s.dir, how: 'exact' };
  }
  const bounded = (p) => Promise.race([p, new Promise(r => setTimeout(() => r(null), 3000))]);
  if (title) {
    const best = await bounded((async () => {
      // oEmbed titles carry noise ("ZZ Top - Sharp Dressed Man (Official
      // Music Video)") that poisoned the token threshold and sent the
      // reveal to the WRONG folder (Bill's Sharp Dressed Man →
      // It_s_A_Long_Way bug, 2026-07-15). Strip parentheticals/brackets
      // and noise words BEFORE matching.
      const NOISE = new Set(['official', 'video', 'music', 'audio', 'hd', 'hq',
        'remaster', 'remastered', 'lyrics', 'lyric', 'live', 'full', 'album',
        'version', 'visualizer', 'feat', 'ft', 'the']);
      const cleanedTitle = String(title).replace(/[\(\[].*?[\)\]]/g, ' ');
      const norm = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '');
      const rawTokens = cleanedTitle.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
      const tokens = rawTokens.filter(w => !NOISE.has(w));
      const tn = norm(tokens.join(''));
      const entries = await fs.promises.readdir(stemsRoot, { withFileTypes: true });
      let bestName = null, bestScore = 0, bestMt = 0;
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const en = norm(e.name);
        let score = 0;
        if (tn.length > 5 && (en.includes(tn) || tn.includes(en))) score = 100;
        else if (tokens.length) {
          let hit = 0;
          const lower = e.name.toLowerCase();
          for (const w of tokens) if (lower.includes(w)) hit++;
          if (hit >= Math.max(2, Math.ceil(tokens.length * 0.6))) score = hit;
        }
        if (!score) continue;
        let mt = 0;
        try { mt = (await fs.promises.stat(path.join(stemsRoot, e.name))).mtimeMs; } catch (er) {}
        if (score > bestScore || (score === bestScore && mt > bestMt)) {
          bestName = e.name; bestScore = score; bestMt = mt;
        }
      }
      return bestName;
    })());
    if (best) return { target: path.join(stemsRoot, best), how: 'title-match' };
    // A title was given and nothing matched: DO NOT guess "newest" —
    // that guess is what opened the wrong song's folder. Open the STEMS
    // root honestly instead.
    return { target: stemsRoot, how: 'root' };
  }
  const newest = await bounded((async () => {
    const entries = await fs.promises.readdir(stemsRoot, { withFileTypes: true });
    let newestName = null, nm = 0;
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      try {
        const mt = (await fs.promises.stat(path.join(stemsRoot, e.name))).mtimeMs;
        if (mt > nm) { nm = mt; newestName = e.name; }
      } catch (er) {}
    }
    return (newestName && Date.now() - nm < 30 * 60 * 1000) ? newestName : null;
  })());
  if (newest) return { target: path.join(stemsRoot, newest), how: 'newest' };
  return { target: stemsRoot, how: 'root' };
}

app.post('/api/desktop/reveal', async (req, res) => {
  try {
    const base = String((req.body && req.body.base) || '').trim();
    const title = String((req.body && req.body.title) || '').trim();
    // Pipeline instruments: fixed special targets for the desk's queue tray.
    // Every desk object opens its REAL contents (Bill 2026-07-15).
    // Values are `open` arg arrays: plain dir, -R reveal-file, -a app.
    const SPECIAL = {
      '__INCOMING__': [path.join(SIMPLE_STEM_ROOT, 'INCOMING_WEBLOC')],
      '__QUEUE__': [path.join(SIMPLE_STEM_ROOT, 'STEM_QUEUE')],
      '__GIGS__': [path.join(SIMPLE_STEM_ROOT, 'GIGS')],
      '__ROOT__': [SIMPLE_STEM_ROOT],
      '__CACHE__': [path.join(require('os').homedir(), '.bt-cache')],
      '__CATALOG__': ['-R', path.join(SIMPLE_STEM_ROOT, 'CATALOG.json')],
      '__XR18__': ['-a', 'X-AIR-Edit'],
      '__LOGIC__': ['-a', 'Logic Pro'],
      '__HELIXAPP__': ['-a', 'Helix Stadium'],
      '__DOCS__': [path.join(__dirname, '..', 'docs')],
    };
    if (SPECIAL[base]) {
      const child = require('child_process').spawn('open', SPECIAL[base], { stdio: 'ignore' });
      const code = await new Promise((resolve) => {
        let done = false;
        child.on('exit', (c) => { if (!done) { done = true; resolve(c); } });
        child.on('error', () => { if (!done) { done = true; resolve(1); } });
        setTimeout(() => { if (!done) { done = true; resolve(0); } }, 900);
      });
      if (code !== 0) {
        return res.status(404).json({ ok: false, error: `open ${SPECIAL[base].join(' ')} failed — app not installed under that name?` });
      }
      return res.json({ ok: true, opened: SPECIAL[base].join(' '), how: 'special', exact: true });
    }
    const { target, how } = await resolveDeskFolder(base, title);
    require('child_process').spawn('open', [target], { detached: true, stdio: 'ignore' }).unref();
    res.json({ ok: true, opened: target, how, exact: how !== 'root' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Desktop view: where every song stands (Bill 2026-12-29) ─────────────────
// "#songs, #songs with Logic Pro stems, # songs with all LALAL.AI stems. Give me instrumentation showing
// proof of state, highlighting stuck of bad operations, all should be detected from instrumentaiton."
// Counted from the file names in this Mac's own copy of the song folders (~/.bt-cache/STEMS), which the
// hourly cache pass keeps equal to Drive's. LOCAL DISK ONLY: no Drive read, so a slow Drive cannot slow
// it and it answers the same at a gig. The scan (one readdir a song, a stat for every .m4a) is kept for
// 60 s; the queue, service and cache-pass readings beside it are the server's in-memory snapshots.
const DESK_SIX = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
const DESK_KIT = ['kick', 'snare', 'toms', 'hihat', 'cymbals', 'percussion'];
const DESK_SCAN_TTL_MS = 60000;
const DESK_LIST_CAP = 60;
let _deskScan = { at: 0, data: null, error: null }, _deskScanBusy = null;
async function deskScanSongFolders() {
  const t0 = Date.now();
  const songs = (await fsp.readdir(AUDIO_CACHE_STEMS, { withFileTypes: true }))
    .filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name).sort();
  let sources = new Set();
  try { sources = new Set(await fsp.readdir(path.join(AUDIO_CACHE_DIR, 'SONG_SOURCES'))); } catch (e) {}
  const stemRe = new RegExp('^(' + DESK_SIX.concat(DESK_KIT).join('|') + ')(\\.m4a|_MPL\\.json)$');
  const rows = [];
  await runWithConcurrency(songs, 8, async (song) => {
    const dir = path.join(AUDIO_CACHE_STEMS, song);
    let names = [];
    try { names = await fsp.readdir(dir); } catch (e) {}
    const have = new Set(names);
    const row = { song, six: 0, kit: 0, lalal: 0, logicAlt: 0, extras: [], bank: have.has('lalal_bank.json'),
      source: sources.has(song + '_SOURCE.m4a') || have.has(song + '_SOURCE.m4a'), mpl: have.has(song + '_MPL.json'),
      empty: [], odd: [], lalalAt: 0, since: 0 };
    for (const n of names) {
      if (n.startsWith('.')) continue;
      const isAudio = /\.m4a$/i.test(n);
      let size = -1, mtimeMs = 0;
      if (isAudio) {
        try { const st = await fsp.stat(path.join(dir, n)); size = st.size; mtimeMs = st.mtimeMs; } catch (e) {}
        if (size < 1024) row.empty.push(n);     // empty, cut short or unreadable: not counted as a stem
      }
      const ok = isAudio && size >= 1024;
      let m;
      if ((m = stemRe.exec(n))) {
        if (m[2] === '.m4a' && ok) { if (DESK_SIX.includes(m[1])) row.six++; else row.kit++; }
      } else if ((m = /^extra_(lalal|logic)_([a-z]+)\.m4a$/.exec(n)) && DESK_SIX.includes(m[2])) {
        // the other stemmer's version of one of the six (stemmers/adopt.py --bank)
        if (ok) { if (m[1] === 'lalal') row.lalal++; else row.logicAlt++; row.lalalAt = Math.max(row.lalalAt, mtimeMs); }
      } else if ((m = /^extra_([a-z0-9_]+)\.m4a$/.exec(n))) {
        if (ok) row.extras.push(m[1]);          // a LALAL instrument stem that has signal
      } else if (n === song + '_MPL.json' || n === song + '_SOURCE.m4a' || n === 'lalal_bank.json' ||
                 n === 'stems_from.json' || n === 'metadata.json' || n === song + '_MPL.orig.json') {
        /* part of the naming convention */
      } else row.odd.push(n);
    }
    if (!row.six) { try { const st = await fsp.stat(dir); row.since = st.birthtimeMs || st.mtimeMs; } catch (e) {} }
    rows.push(row);
  });
  rows.sort((a, b) => a.song.localeCompare(b.song));
  const now = Date.now(), DAY = 86400000;
  const both = (r) => r.lalal === 6 || r.logicAlt === 6;   // LALAL's six and Logic's six are both in the folder
  const cap = (list) => list.slice(0, DESK_LIST_CAP);
  const arrived = rows.filter(both).map(r => ({ song: r.song, at: Math.round(r.lalalAt) })).sort((a, b) => b.at - a.at);
  const extras = {};
  for (const r of rows) for (const x of r.extras) extras[x] = (extras[x] || 0) + 1;
  const empty = [], odd = [];
  for (const r of rows) { for (const f of r.empty) empty.push({ song: r.song, file: f }); for (const f of r.odd) odd.push({ song: r.song, file: f }); }
  const partialLalal = rows.filter(r => !both(r) && (r.lalal || r.logicAlt));
  const noStems = rows.filter(r => r.six === 0);
  const partialLogic = rows.filter(r => r.six > 0 && r.six < 6);
  const noSource = rows.filter(r => !r.source), noKit = rows.filter(r => r.six === 6 && r.kit < 6);
  const noMpl = rows.filter(r => r.six === 6 && !r.mpl), noBank = rows.filter(r => both(r) && !r.bank);
  return {
    at: now, tookMs: now - t0, where: AUDIO_CACHE_STEMS, songs: rows.length,
    logic: { complete: rows.filter(r => r.six === 6).length,
      partial: cap(partialLogic.map(r => ({ song: r.song, have: r.six }))), partialCount: partialLogic.length,
      none: cap(noStems.map(r => ({ song: r.song, since: Math.round(r.since) }))), noneCount: noStems.length },
    kit: { complete: rows.filter(r => r.kit === 6).length, missing: cap(noKit.map(r => r.song)), missingCount: noKit.length },
    lalal: { complete: arrived.length, inUse: rows.filter(r => r.logicAlt === 6).length,
      partial: cap(partialLalal.map(r => ({ song: r.song, have: Math.max(r.lalal, r.logicAlt) }))), partialCount: partialLalal.length,
      bank: rows.filter(r => both(r) && r.bank).length, noBank: cap(noBank.map(r => r.song)), noBankCount: noBank.length,
      last: arrived[0] || null, in24h: arrived.filter(a => now - a.at < DAY).length, in7d: arrived.filter(a => now - a.at < 7 * DAY).length,
      waiting: cap(rows.filter(r => r.six === 6 && !both(r)).map(r => r.song)), extras },
    source: { present: rows.length - noSource.length, missing: cap(noSource.map(r => r.song)), missingCount: noSource.length },
    mpl: { present: rows.filter(r => r.mpl).length, missing: cap(noMpl.map(r => r.song)), missingCount: noMpl.length },
    empty: cap(empty), emptyCount: empty.length, odd: cap(odd), oddCount: odd.length,
    stages: { noStems: noStems.length, partialLogic: partialLogic.length,
      logicOnly: rows.filter(r => r.six === 6 && !both(r)).length, both: rows.filter(r => r.six === 6 && both(r)).length },
  };
}
app.get('/api/desktop/progress', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (!_deskScan.at || Date.now() - _deskScan.at > DESK_SCAN_TTL_MS) {
      if (!_deskScanBusy) {
        _deskScanBusy = deskScanSongFolders()
          .then(d => { _deskScan = { at: Date.now(), data: d, error: null }; },
                e => { _deskScan = { at: Date.now(), data: _deskScan.data, error: e.message }; })
          .finally(() => { _deskScanBusy = null; });
      }
      if (!_deskScan.data) await _deskScanBusy;   // the first call waits; later ones answer with the last scan
    }
    let freeGb = null;
    try { const st = await fsp.statfs(AUDIO_CACHE_DIR); freeGb = Math.round(st.bavail * st.bsize / 1024 ** 3 * 10) / 10; } catch (e) {}
    const services = {};
    for (const k of Object.keys(driveSnap.daemons || {})) {
      if (k.startsWith('perf-')) services[k.slice(5)] = { running: !!driveSnap.daemons[k].running, pid: driveSnap.daemons[k].pid || null };
    }
    const q = driveSnap.queueApi || {};
    res.json({
      ok: true, now: Date.now(), scan: _deskScan.data, scanError: _deskScan.error,
      performer: {
        pid: BOOT_PID, bootVersion: BOOT_VERSION, uptimeMs: Date.now() - BOOT_T0, driveSyncViolations, services,
        cachePass: cacheJobState, disk: { freeGb, cachingStopsAtGb: PRECACHE_MIN_FREE_GB },
        queue: { incoming: (q.incoming || []).length, queued: (q.queued || []).length, processing: q.processing || null,
          failed: (q.failed || []).length, failedRenders: q.failedRenders || 0,
          snapshotAgeMs: driveSnap.at ? Date.now() - driveSnap.at : null },
        playing: !!(_playbackState.isPlaying && !_playbackState.paused),
      },
    });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Honest hover peek (Bill 2026-07-14: "I want to see the file sizes as I
// believe they are empty, and the full path"): resolves the same way as
// reveal and returns the REAL directory listing with byte sizes.
app.get('/api/desktop/inspect', async (req, res) => {
  try {
    const base = String(req.query.base || '').trim();
    const title = String(req.query.title || '').trim();
    const { target, how } = await resolveDeskFolder(base, title);
    if (how === 'root') return res.json({ ok: false, how, path: target });
    const listing = await Promise.race([(async () => {
      const entries = await fs.promises.readdir(target, { withFileTypes: true });
      const files = [];
      for (const e of entries.slice(0, 40)) {
        let size = null, mtime = null;
        try {
          const st = await fs.promises.stat(path.join(target, e.name));
          size = e.isDirectory() ? null : st.size;
          mtime = st.mtimeMs;
        } catch (er) {}
        files.push({ name: e.name + (e.isDirectory() ? '/' : ''), size, mtime });
      }
      files.sort((a, b) => a.name.localeCompare(b.name));
      return files;
    })(), new Promise(r => setTimeout(() => r(null), 3000))]);
    res.json({ ok: true, how, path: target, files: listing || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Sound Desktop: resolve a YouTube URL to its real title/author via the
// oEmbed endpoint (no API key). Proxied server-side because the browser
// can't CORS it. 5s bound; failures return ok:false rather than erroring.
// Sound Desktop: file tree for the CACHE object (depth 2, bounded).
app.get('/api/desktop/tree', async (req, res) => {
  try {
    const root = String(req.query.root || '');
    const base = root === 'cache' ? path.join(require('os').homedir(), '.bt-cache') : null;
    if (!base) return res.status(400).json({ error: 'root must be: cache' });
    const out = await Promise.race([(async () => {
      const tree = { path: base, dirs: [], files: [], totalBytes: 0, totalFiles: 0 };
      const top = await fs.promises.readdir(base, { withFileTypes: true });
      for (const e of top) {
        if (e.name.startsWith('.')) continue;
        const p1 = path.join(base, e.name);
        if (e.isDirectory()) {
          const d = { name: e.name, dirs: [], files: 0, bytes: 0 };
          const kids = await fs.promises.readdir(p1, { withFileTypes: true });
          for (const k of kids.slice(0, 500)) {
            const p2 = path.join(p1, k.name);
            if (k.isDirectory()) {
              let n = 0, b = 0;
              try {
                for (const f of await fs.promises.readdir(p2)) {
                  try { const st = await fs.promises.stat(path.join(p2, f)); if (st.isFile()) { n++; b += st.size; } } catch (er) {}
                }
              } catch (er) {}
              d.dirs.push({ name: k.name, files: n, bytes: b });
              d.files += n; d.bytes += b;
            } else {
              try { const st = await fs.promises.stat(p2); d.files++; d.bytes += st.size; } catch (er) {}
            }
          }
          d.dirs.sort((a, b2) => a.name.localeCompare(b2.name));
          tree.dirs.push(d);
          tree.totalFiles += d.files; tree.totalBytes += d.bytes;
        } else {
          try { const st = await fs.promises.stat(p1); tree.files.push({ name: e.name, bytes: st.size }); tree.totalFiles++; tree.totalBytes += st.size; } catch (er) {}
        }
      }
      return tree;
    })(), new Promise((_, rej) => setTimeout(() => rej(new Error('tree timeout')), 8000))]);
    res.json({ ok: true, tree: out });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Sound Desktop: drop an audio file on the LOGIC PRO machine — the file
// is uploaded here, written to LOGIC_INBOX/, and opened IN Logic Pro.
app.post('/api/desktop/logic-open', express.raw({ type: () => true, limit: '400mb' }), (req, res) => {
  try {
    const name = String(req.query.name || 'dropped_audio').replace(/[^\w.\- ]+/g, '_').slice(0, 120);
    if (!/\.(wav|m4a|mp3|aif|aiff|flac|ogg|caf|mid|midi)$/i.test(name)) {
      return res.status(400).json({ error: 'not an audio/midi file' });
    }
    const dir = path.join(SIMPLE_STEM_ROOT, 'LOGIC_INBOX');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, req.body);
    require('child_process').spawn('open', ['-a', 'Logic Pro', file], { detached: true, stdio: 'ignore' }).unref();
    res.json({ ok: true, opened: file });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// The band's songlist sheet URL for the desk's SHEET object.
app.get('/api/desktop/sheeturl', async (req, res) => {
  try {
    for (const cand of [path.join(SIMPLE_STEM_ROOT, 'mpb_sync_config.json'),
                        path.join(__dirname, '..', 'mpb_sync_config.json')]) {
      let txt = null;
      try {
        txt = await Promise.race([fs.promises.readFile(cand, 'utf8'), new Promise(r => setTimeout(() => r(null), 3000))]);
      } catch (e) {}
      if (!txt) continue;
      const cfg = JSON.parse(txt);
      if (cfg.sheet_id) return res.json({ ok: true, url: 'https://docs.google.com/spreadsheets/d/' + cfg.sheet_id });
    }
    res.json({ ok: false });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

app.get('/api/desktop/oembed', async (req, res) => {
  const url = String(req.query.url || '');
  if (!/^https?:\/\//.test(url)) return res.status(400).json({ error: 'need url' });
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url), { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return res.json({ ok: false });
    const j = await r.json();
    res.json({ ok: true, title: j.title || '', author: j.author_name || '' });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

app.post('/api/midi/clock', async (req, res) => {
  try {
    const r = await sidecarFetch('/clock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    });
    res.status(r.status).json(r.body);
  } catch (e) {
    res.status(503).json({ error: 'midi sidecar unreachable', detail: e.message });
  }
});

// Re-fetch a song from a NEW url: update source_url in metadata, delete the
// stale source.wav + stems + m4a (so the cache model re-downloads instead of
// reusing), and drop a .webloc so the Librarian re-ingests. The actual download
// happens on the Librarian (mini) watcher; re-stem on the Performer runner.
app.post('/api/song/:base/refetch', (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  if (!fs.existsSync(s.dir)) return res.status(404).json({ error: 'song not found' });
  const url = ((req.body && req.body.url) || '').trim();
  if (!/^https?:\/\/(www\.)?(youtube\.com|youtu\.be|music\.youtube\.com)\//i.test(url)) {
    return res.status(400).json({ error: 'need a valid YouTube URL' });
  }
  try {
    // 1. update source_url in metadata.json (keep title/artist so the re-ingest
    //    names it the same — webloc_watch derives title/artist from the video,
    //    but we preserve the existing record as a hint).
    const mp = path.join(s.dir, 'metadata.json');
    if (fs.existsSync(mp)) {
      try {
        const meta = JSON.parse(fs.readFileSync(mp, 'utf8'));
        meta.source_url = url;
        if (meta.processing && meta.processing.download) meta.processing.download.source_url = url;
        meta.refetched_at = new Date().toISOString();
        fs.writeFileSync(mp, JSON.stringify(meta, null, 2) + '\n');
      } catch (e) {}
    }
    // 2. delete stale audio so stem.sh won't reuse it (the cache model otherwise
    //    skips download when source.wav exists).
    for (const f of ['source.wav', 'source.info.json', 'vocals.wav','drums.wav','bass.wav','other.wav','piano.wav','guitar.wav','bass+drums.wav']) {
      fs.rmSync(path.join(s.dir, f), { force: true });
    }
    // The stereo original is from the old URL too (F-9) — without this,
    // stem.sh would rebuild source.wav from it instead of downloading.
    fs.rmSync(path.join(s.dir, `${s.b}_SOURCE.m4a`), { force: true });
    fs.rmSync(path.join(AUDIO_CACHE_SONG_SOURCES, `${s.b}_SOURCE.m4a`), { force: true });
    // also any loop files + the whole cached copy
    try { for (const f of fs.readdirSync(s.dir)) if (/loop\d+_\d+bars\.(wav|m4a)$/i.test(f)) fs.rmSync(path.join(s.dir, f), { force: true }); } catch (e) {}
    // The gig cache copy of the stems is NOT removed any more (bug sweep 2026-11-23): there is no
    // Demucs render behind a re-fetch now, so the song keeps playing its present stems until the
    // Logic Pro stemming run replaces them.
    // 3. delete old m4a mixdowns (they're from the old source)
    try { for (const f of fs.readdirSync(M4A_DIR)) if (f.startsWith(s.b + '_') && f.endsWith('.m4a')) { fs.rmSync(path.join(M4A_DIR, f), { force: true }); fs.rmSync(path.join(AUDIO_CACHE_M4A, f), { force: true }); } } catch (e) {}
    // 4. drop a webloc for the Librarian to re-ingest the new URL
    fs.mkdirSync(INCOMING_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(INCOMING_DIR, `refetch_${s.b}_${stamp}.webloc`),
      '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>URL</key>\n\t<string>' + xmlEscape(url) + '</string>\n</dict>\n</plist>\n');
    console.log(`[refetch] ${s.b}: cleared old artifacts, queued new URL ${url}`);
    refreshLibraryCache('song-refetch', true);
    res.json({ ok: true, base: s.b, url, note: 'Re-fetch queued. The Librarian (mini) downloads the new version; the song then waits in the Logic Pro stemming queue and keeps its present stems until that run.' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Queue a song for re-stemming with LALAL.AI (Bill 2026-12-04: "allow the user to queue the song for re-stemming
// using LALA stemming"). This spends nothing: it files a request in STEMMERS/queue/, which
// `stemmers/lalal_library.py run` takes first when Bill starts a run with a minutes limit. The result is a
// candidate set in STEMMERS/lalal/<song>/; nothing in STEMS/ or the cache changes.
const STEMMERS_DIR = `${SIMPLE_STEM_ROOT}/STEMMERS`;
// Drive is asked with a raced stat, never a sync call: offline the two
// checks degrade (done/queued read as false, driveTimeout says so) and the
// song still answers inside the budget. The cache checks are local disk.
async function lalalState(b) {
  const existsBounded = async (p) => {
    try { await driveRace(fsp.stat(p)); return true; }
    catch (e) { if (isDriveTimeout(e)) throw e; return false; }
  };
  let done = false, queued = false, driveTimeout = false;
  try {
    [done, queued] = await Promise.all([
      existsBounded(path.join(STEMMERS_DIR, 'lalal', b, 'stemmer.json')),
      existsBounded(path.join(STEMMERS_DIR, 'queue', `${b}.txt`)),
    ]);
  } catch (e) { if (!isDriveTimeout(e)) throw e; driveTimeout = true; }
  const src = fs.existsSync(path.join(AUDIO_CACHE_DIR, 'SONG_SOURCES', `${b}_SOURCE.m4a`)) ||
              fs.existsSync(path.join(AUDIO_CACHE_STEMS, b, `${b}_SOURCE.m4a`));
  const stems = fs.existsSync(path.join(AUDIO_CACHE_STEMS, b, 'drums.m4a'));
  return { done, queued, ready: src && stems, ...(driveTimeout ? { driveTimeout: true } : {}) };
}
app.get('/api/song/:base/lalal', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  try { res.json(await lalalState(s.b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/song/:base/lalal-queue', async (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  try {
    const st = await lalalState(s.b);
    if (st.driveTimeout) return res.status(503).json({ error: 'Drive is not answering; try again when it is back. Nothing was queued.' });
    if (st.done) return res.json({ ok: true, ...st, note: 'This song already has a LALAL.AI set in STEMMERS/lalal/.' });
    if (st.queued) return res.json({ ok: true, ...st, note: 'Already queued.' });
    if (!st.ready) return res.status(409).json({ error: 'The song needs its source and its stems in the cache before LALAL.AI can be asked.' });
    // The write is a Drive write: raced on the write budget, loud on timeout.
    await driveRace(fsp.mkdir(path.join(STEMMERS_DIR, 'queue'), { recursive: true }), 5000);
    await driveRace(fsp.writeFile(path.join(STEMMERS_DIR, 'queue', `${s.b}.txt`),
      `song: ${s.b}\nasked: ${new Date().toISOString()}\nfrom: song library\n`), 5000);
    console.log(`[lalal-queue] ${s.b}: queued for LALAL.AI stems (nothing spent)`);
    res.json({ ok: true, ...st, queued: true, note: 'Queued. Nothing is spent until a LALAL.AI run is started with a minutes limit.' });
  } catch (e) {
    if (isDriveTimeout(e)) return res.status(503).json({ error: 'Drive did not answer inside the write budget; nothing was queued.' });
    res.status(500).json({ error: e.message });
  }
});

// Open the song's Logic Pro project in a FRESH Logic instance. macOS by
// default brings an existing Logic forward and opens the project there;
// 'open -n' forces a new process, so the user can have multiple Logic
// instances running in parallel — different songs, different XR18 output
// routings, all at once. Endpoint returns immediately; Logic launches in
// the background.
app.post('/api/song/:base/open-in-logic', (req, res) => {
  const s = safeSongDir(req.params.base);
  if (!s) return res.status(400).json({ error: 'bad song id' });
  if (!fs.existsSync(s.dir)) return res.status(404).json({ error: 'song folder not found' });
  const dirents = fs.readdirSync(s.dir);
  const proj = dirents.find(d => d.toLowerCase().endsWith('.logicx'));
  if (!proj) return res.status(404).json({ error: 'no .logicx project in this song folder' });
  const projPath = path.join(s.dir, proj);
  try {
    spawn('open', ['-n', '-a', 'Logic Pro', projPath], { detached: true, stdio: 'ignore' }).unref();
    console.log(`[logic-open] ${s.b}: spawned new Logic Pro for ${proj}`);
    res.json({ ok: true, project: proj });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Precache every audio file for every song across every setlist in a gig.
// 'Every audio file' means: all WAVs in STEMS/<base>/ + all m4a variants in
// M4A/ whose filename starts with <base>_. The point is that when Gig Mode
// is on, NOTHING in the active gig should ever require a Drive fetch — every
// song row, every variant chip, every drum loop, every loop-mix m4a is
// already on local disk. Fire-and-forget; the client polls cache state.
app.post('/api/precache/gig/:slug', (req, res) => {
  const slug = path.basename(req.params.slug).replace(/\.json$/i, '');
  const file = path.join(GIGS_DIR, `${slug}.json`);
  if (!file.startsWith(GIGS_DIR) || !fs.existsSync(file)) {
    return res.status(404).json({ error: 'gig not found' });
  }
  let gig;
  try { gig = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return res.status(500).json({ error: e.message }); }

  // Flatten unique bases across all the gig's setlists. Same base in multiple
  // setlists is normal (and what the user explicitly wanted) — only precache once.
  const bases = new Set();
  for (const sl of (gig.setlists || [])) {
    for (const s of (sl.songs || [])) {
      if (s.song_base) bases.add(s.song_base);
    }
  }
  res.json({ status: 'precaching', gig: slug, songs: bases.size });

  (async () => {
    const t0 = Date.now();
    let stems = 0, errors = 0;
    for (const base of bases) {
      // Cache m4a stems only. WAVs (source.wav, *.wav) stream directly from
      // Drive when requested. Mixdowns (M4A/<base>_*.m4a) also stream
      // directly — the portal uses simpleStem's stem-mixer for live play
      // and EZPerformer reads mixdowns from the EZ_*/ Drive folders instead.
      const folder = path.join(STEMS_DIR, base);
      try {
        if (fs.existsSync(folder)) {
          for (const f of await songStemM4as(folder, await fsp.readdir(folder))) {
            try {
              await ensureCachedAsync(path.join(folder, f), path.join(AUDIO_CACHE_STEMS, base, f));
              stems++;
            } catch (e) { errors++; }
          }
          // Mark the folder as cached so isStemsFolderCached() lights the chip.
          try {
            await fsp.mkdir(path.join(AUDIO_CACHE_STEMS, base), { recursive: true });
            await fsp.writeFile(
              path.join(AUDIO_CACHE_STEMS, base, '.cached'),
              JSON.stringify({ at: new Date().toISOString(), via: 'gig-precache' })
            );
          } catch (e) {}
        }
      } catch (e) { errors++; }
      // Mixdowns (M4A/<base>_*.m4a) deliberately skipped — they stream from
      // Drive on the rare occasion the portal needs them, and EZPerformer
      // reads them from the EZ_*/ Drive folders. Caching mixdowns added 35 GB
      // of duplicated audio (4,330 files in M4A/ when only 700 are current).
    }
    console.log(`[gig precache] ${slug}: ${stems} m4a stems across ${bases.size} songs in ${Math.round((Date.now()-t0)/1000)}s (errors: ${errors})`);
  })();
});

// ── Gigs CRUD ───────────────────────────────────────────────────────────────
// A 'gig' groups 1-4 setlists together as the unit you actually plan for —
// e.g. June 15 Concert = [Opening Set, Main Set, Encore]. Setlists are
// stored INLINE inside the gig file (not referenced) so duplicating a gig
// duplicates its setlists too; that's the workflow the user described
// ("duplicate a gig and modify the new gig's setlists").
//
// File shape: GIGS/<slug>.json
//   {
//     "title": "June 15 Concert",
//     "created_at": "...", "updated_at": "...",
//     "setlists": [
//       { "title": "Set 1", "songs": [{ "song_base": "..." }, ...] },
//       ...
//     ]
//   }
//
// Slug rule: same as setlists — title slugified to filesystem-safe ASCII.
function gigSlug(title) {
  return String(title || '').replace(/[^A-Za-z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}

// ── In-memory cache for GIGS/ and SETLISTS/ ──────────────────────────────────
// Drive FUSE makes readdirSync + readFileSync on these dirs surprisingly slow.
// Both dirs hold tiny JSON files so we keep ALL of them in memory and refresh
// per-file lazily on read (mtime check) instead of walking Drive each request.
// Eager-load at startup so the first /api/gigs request after boot is hot.
const fileCache = new Map();  // path -> { mtimeMs, data }

function readJsonCached(file) {
  try {
    const st = fs.statSync(file);
    const hit = fileCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.data;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    fileCache.set(file, { mtimeMs: st.mtimeMs, data });
    return data;
  } catch (e) {
    return null;
  }
}

function invalidateCachedFile(file) { fileCache.delete(file); }

function eagerLoadJsonDir(dir) {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json') || f === 'registry.json') continue;
    if (readJsonCached(path.join(dir, f))) n++;
  }
  return n;
}

// Kick off the warm-up at startup. Both calls run synchronously but only
// once; subsequent requests reuse the in-memory copies.
setImmediate(() => {
  const g = eagerLoadJsonDir(GIGS_DIR);
  const s = eagerLoadJsonDir(SETLISTS_DIR);
  console.log(`[cache] warmed GIGS=${g} SETLISTS=${s}`);
});

function readGig(slug) {
  // Prefer the local mirror so Drive being offline doesn't break gig load.
  const dir = bestGigsDir();
  const file = path.join(dir, `${slug}.json`);
  if (!file.startsWith(dir) || !fs.existsSync(file)) return null;
  return readJsonCached(file);
}
function writeGig(slug, body) {
  const jsonStr = JSON.stringify(body, null, 2) + '\n';
  writeBothJson(GIGS_DIR, GIGS_LOCAL_MIRROR, `${slug}.json`, jsonStr);
  invalidateCachedFile(path.join(GIGS_DIR, `${slug}.json`));
}
function validateGig(body) {
  if (!body || typeof body !== 'object') return 'body required';
  if (!body.title || typeof body.title !== 'string') return 'title required';
  if (!Array.isArray(body.setlists)) return 'setlists must be an array';
  // Setlist count is a GUIDELINE, not a limit (Bill 2026-07-08): a typical
  // gig has 1-4 sets of 15-20 songs (~45-90 min each), but the server
  // accepts any count.
  for (const sl of body.setlists) {
    if (!sl || typeof sl !== 'object') return 'each setlist must be an object';
    if (typeof sl.title !== 'string') return 'each setlist needs a title';
    if (!Array.isArray(sl.songs)) return 'each setlist needs songs[]';
  }
  return null;
}

app.get('/api/gigs', (req, res) => {
  const dir = bestGigsDir();
  if (!fs.existsSync(dir)) return res.json({ gigs: [] });
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const d = readJsonCached(path.join(dir, f));
      if (!d) continue;
      // Task #132: _ignored gigs are hidden from the sidebar. Set by
      // DELETE on a sheet-synced gig to keep mpb_sync from re-adding it.
      if (d._ignored) continue;
      const setlists = Array.isArray(d.setlists) ? d.setlists : [];
      out.push({
        slug: f.replace(/\.json$/i, ''),
        title: d.title || f.replace(/\.json$/i, ''),
        setlist_count: setlists.length,
        song_count: setlists.reduce((n, sl) => n + (sl.songs ? sl.songs.length : 0), 0),
        source: d.source || 'manual',
        created_at: d.created_at || null,
        updated_at: d.updated_at || null,
      });
    } catch (e) { /* skip unreadable */ }
  }
  out.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  res.json({ gigs: out });
});

app.get('/api/gigs/:slug', (req, res) => {
  const slug = path.basename(req.params.slug).replace(/\.json$/i, '');
  const gig = readGig(slug);
  if (!gig) return res.status(404).json({ error: 'gig not found' });
  res.json({ slug, ...gig });
});

app.post('/api/gigs', (req, res) => {
  const body = req.body || {};
  const err = validateGig(body);
  if (err) return res.status(400).json({ error: err });
  const slug = gigSlug(body.title);
  if (!slug) return res.status(400).json({ error: 'title produced an empty slug' });
  const file = path.join(GIGS_DIR, `${slug}.json`);
  if (fs.existsSync(file)) return res.status(409).json({ error: 'a gig with that title already exists' });
  // Always start with at least one setlist so the UI has something to render
  const setlists = body.setlists.length ? body.setlists : [{ title: 'Set 1', songs: [] }];
  const now = new Date().toISOString();
  writeGig(slug, { title: body.title, created_at: now, updated_at: now, setlists });
  res.json({ ok: true, slug });
});

// ─── Gig Builder — deterministic query engine (task #132) ────────────
// Accepts a compact spec describing tonight's constraints and returns a
// DRAFT gig JSON the client can display, tweak, and eventually POST to
// /api/gigs. This endpoint has no side effects — it doesn't create,
// modify, or delete anything on disk. The client owns Accept/Discard.
//
// Input body (all fields optional except roster):
//   {
//     title:          "Sunday Practice Nov 2026",
//     roster:         ["Bill","Matt","Dan"],
//     purpose:        "practice" | "gig",
//     set_count:      4,               // default 4
//     target_minutes: 50,              // per set
//     max_minutes:    60,              // hard cap per set
//     tags_all:       ["harmonies"],   // require ALL of these tags
//     tags_none:      ["opener"],      // exclude any of these tags
//     modes:          ["6STEMS","DRUM","BACKING","NONE"],  // Show-filter
//     sequencing:     "round-robin" | "natural" | "warmup" | "alternating",
//     song_bases:     null | ["…"],    // if set, restrict to these songs
//   }
//
// The scoring/assembly is pure JS over the in-memory library cache. No
// network I/O; safe to call offline. Response is a full gig object with
// setlists filled and a _draft: true marker.
const ROSTER_TO_CAP = { Bill: 'B', Matt: 'M', Dan: 'D', JD: 'J', Mark: '#' };

function gbCapabilitySet(roster) {
  const caps = new Set();
  for (const name of roster || []) {
    const c = ROSTER_TO_CAP[name];
    if (c) caps.add(c);
  }
  return caps;
}
function gbSongPlaysWithRoster(song, caps) {
  const req = String(song.band_required_compact || '').toUpperCase();
  if (!req) return true;   // no constraint set → playable by anyone
  for (const ch of req) {
    if (ch === '#' && !caps.has('#')) {
      // Drums-role can be satisfied by a drum machine OR a backing track.
      const hasDrumMachine = !!(song.drum_pattern);
      // Best-effort backing-track check — the assignments map is authoritative.
      const hasBackingTrack = !!(backingTrackAssignments && backingTrackAssignments[song.folderName]);
      if (!hasDrumMachine && !hasBackingTrack) return false;
    } else if (!caps.has(ch)) {
      return false;
    }
  }
  return true;
}
function gbReadinessOk(song, purpose) {
  const r = song.readiness || 'tbd';
  if (purpose === 'gig') return r === 'InTheCan' || r === 'Rehearse';
  return r === 'Rehearse' || r === 'tbd';   // practice
}
function gbStalenessScore(song) {
  // Higher = older = more valuable in a practice setlist.
  if (!song.last_played_at) return 1.0;
  const days = (Date.now() - new Date(song.last_played_at).getTime()) / 86400000;
  return Math.min(1, days / 90);   // saturates at 3 months
}
function gbCurrentMode(song) {
  return song.playback_mode || (song.drum_machine_default ? 'drum' : '6STEMS');
}
function gbModePass(song, allowedModes) {
  if (!allowedModes || allowedModes.length === 0) return true;
  const m = gbCurrentMode(song);
  const norm = m.toUpperCase() === 'DRUM' ? 'DRUM' :
               m.toUpperCase() === 'STEMS' || m === '6STEMS' ? '6STEMS' :
               m.toUpperCase() === 'BACKING' ? 'BACKING' :
               m.toUpperCase() === 'NONE' ? 'NONE' : '6STEMS';
  return allowedModes.includes(norm);
}
function gbTagPass(song, tagsAll, tagsNone) {
  const tags = Array.isArray(song.tags) ? song.tags : [];
  if (tagsAll && tagsAll.length) {
    for (const t of tagsAll) if (!tags.includes(t)) return false;
  }
  if (tagsNone && tagsNone.length) {
    for (const t of tagsNone) if (tags.includes(t)) return false;
  }
  return true;
}

app.post('/api/gig-builder/build', express.json(), (req, res) => {
  const spec = req.body || {};
  const roster = Array.isArray(spec.roster) && spec.roster.length ? spec.roster : ['Bill','Matt','Dan'];
  const purpose = spec.purpose === 'gig' ? 'gig' : 'practice';
  const setCount = Math.max(1, Math.min(4, spec.set_count || 4));
  const targetSec = Math.max(20, Math.min(120, spec.target_minutes || 50)) * 60;
  const maxSec = Math.max(targetSec, (spec.max_minutes || 60) * 60);
  const tagsAll = Array.isArray(spec.tags_all) ? spec.tags_all : [];
  const tagsNone = Array.isArray(spec.tags_none) ? spec.tags_none : [];
  const modes = Array.isArray(spec.modes) ? spec.modes : ['6STEMS','DRUM','BACKING','NONE'];
  const sequencing = spec.sequencing || 'round-robin';
  const restrictBases = Array.isArray(spec.song_bases) && spec.song_bases.length
    ? new Set(spec.song_bases) : null;

  const songs = (libraryCache && libraryCache.data && libraryCache.data.songs) || [];
  const stems = songs.filter(s => s.type === 'stems');
  const caps = gbCapabilitySet(roster);

  // Filter
  const filtered = stems.filter(s => {
    if (restrictBases && !restrictBases.has(s.folderName)) return false;
    if (!gbSongPlaysWithRoster(s, caps)) return false;
    if (!gbReadinessOk(s, purpose)) return false;
    if (!gbTagPass(s, tagsAll, tagsNone)) return false;
    if (!gbModePass(s, modes)) return false;
    return true;
  });

  // Score
  const scored = filtered.map(s => {
    let score = 0;
    if (purpose === 'practice') {
      score += 0.7 * gbStalenessScore(s);
      score += (s.readiness === 'Rehearse') ? 0.4 : (s.readiness === 'tbd' ? 0.2 : 0);
    } else {
      score += 0.5 * Math.min(1, (s.play_count || 0) / 20);   // crowd-tested
      score += (s.readiness === 'InTheCan') ? 0.4 : 0.1;
    }
    if (s.favorite) score += 0.15;
    return { song: s, score };
  }).sort((a, b) => b.score - a.score);

  // Assemble into setCount setlists
  const singers = ['Bill','Matt','Dan','JD'].filter(name => roster.includes(name));
  const bySinger = {};
  for (const name of singers) bySinger[name] = [];
  for (const { song } of scored) {
    const singer = (song.singer_lead || '').split(/\s+/)[0] || 'Bill';
    if (bySinger[singer]) bySinger[singer].push(song);
  }

  const setlists = Array.from({ length: setCount }, (_, i) => ({
    title: `Set ${i + 1}`, songs: [],
  }));
  const setDur = new Array(setCount).fill(0);

  function pickNext(iRoundRobin) {
    if (sequencing === 'round-robin' && singers.length) {
      // Rotate through singer buckets until we find one with a song.
      for (let k = 0; k < singers.length; k++) {
        const singer = singers[(iRoundRobin + k) % singers.length];
        if (bySinger[singer].length) return { song: bySinger[singer].shift(), advance: k + 1 };
      }
      return null;
    }
    // Natural: highest-score first, ignoring singer buckets.
    if (!scored.length) return null;
    const next = scored.shift().song;
    // Remove from bucket too so re-runs stay consistent.
    for (const sg of singers) {
      const idx = bySinger[sg].indexOf(next);
      if (idx >= 0) bySinger[sg].splice(idx, 1);
    }
    return { song: next, advance: 1 };
  }

  let curSet = 0;
  let rrCursor = 0;
  const remaining = () => singers.some(sg => bySinger[sg].length) || scored.length > 0;
  let guard = 0;
  while (remaining() && guard++ < 300 && curSet < setCount) {
    const pick = pickNext(rrCursor);
    if (!pick) break;
    const song = pick.song;
    rrCursor = (rrCursor + pick.advance) % Math.max(1, singers.length);
    const dur = Number(song.duration_sec || song.duration || 180) + 8;   // +8s for transition
    if (setDur[curSet] + dur > maxSec) {
      curSet++;
      if (curSet >= setCount) break;
    }
    setlists[curSet].songs.push({
      song_base: song.folderName,
      title: song.title || song.folderName,
      artist: song.artist || '',
      singer: song.singer_lead || '',
      key: song.key_short || song.key || '',
      duration_sec: Number(song.duration_sec || song.duration || 0),
      mode: gbCurrentMode(song),
    });
    setDur[curSet] += dur;
    if (setDur[curSet] >= targetSec) {
      curSet++;
      if (curSet >= setCount) break;
    }
  }

  const total = setDur.reduce((a, b) => a + b, 0);
  res.json({
    ok: true,
    draft: {
      _draft: true,
      title: String(spec.title || `Draft gig ${new Date().toLocaleDateString()}`).slice(0, 96),
      spec,
      setlists,
      totals: {
        songs: setlists.reduce((a, s) => a + s.songs.length, 0),
        seconds: total,
        set_seconds: setDur,
      },
    },
    stats: {
      library_size: stems.length,
      filtered: filtered.length,
      scored: scored.length,
    },
  });
});

app.put('/api/gigs/:slug', (req, res) => {
  const slug = path.basename(req.params.slug).replace(/\.json$/i, '');
  const existing = readGig(slug);
  if (!existing) return res.status(404).json({ error: 'gig not found' });
  const body = req.body || {};
  // PUT is full-replace of the editable fields (title + setlists).
  const err = validateGig({ title: body.title || existing.title, setlists: body.setlists });
  if (err) return res.status(400).json({ error: err });
  const newSlug = body.title && body.title !== existing.title ? gigSlug(body.title) : slug;
  const updated = {
    title: body.title || existing.title,
    created_at: existing.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
    setlists: body.setlists,
  };
  if (newSlug !== slug) {
    // Title (and thus filename) changed. Refuse if the new slug collides
    // (check the mirror first to stay offline-safe); otherwise rename
    // atomically across BOTH Drive and the local mirror.
    const newMirror = path.join(GIGS_LOCAL_MIRROR, `${newSlug}.json`);
    const newDrive  = path.join(GIGS_DIR, `${newSlug}.json`);
    if (fs.existsSync(newMirror) || fs.existsSync(newDrive)) {
      return res.status(409).json({ error: 'a gig with that title already exists' });
    }
    writeGig(newSlug, updated);
    unlinkBoth(GIGS_DIR, GIGS_LOCAL_MIRROR, `${slug}.json`);
    invalidateCachedFile(path.join(GIGS_DIR, `${slug}.json`));
    return res.json({ ok: true, slug: newSlug, renamed_from: slug });
  }
  writeGig(slug, updated);
  res.json({ ok: true, slug });
});

app.post('/api/gigs/:slug/duplicate', (req, res) => {
  const slug = path.basename(req.params.slug).replace(/\.json$/i, '');
  const src = readGig(slug);
  if (!src) return res.status(404).json({ error: 'gig not found' });
  const newTitle = (req.body && req.body.newTitle && String(req.body.newTitle).trim()) ||
    `${src.title} (copy)`;
  const newSlug = gigSlug(newTitle);
  if (!newSlug) return res.status(400).json({ error: 'newTitle produced an empty slug' });
  const newMirror = path.join(GIGS_LOCAL_MIRROR, `${newSlug}.json`);
  const newDrive  = path.join(GIGS_DIR, `${newSlug}.json`);
  if (fs.existsSync(newMirror) || fs.existsSync(newDrive)) {
    return res.status(409).json({ error: 'a gig with that title already exists' });
  }
  const now = new Date().toISOString();
  const setlists = (src.setlists || []).map(sl => ({
    title: sl.title,
    songs: (sl.songs || []).map(s => ({ song_base: s.song_base })),
  }));
  writeGig(newSlug, { title: newTitle, created_at: now, updated_at: now, setlists });
  res.json({ ok: true, slug: newSlug, source_slug: slug });
});

app.delete('/api/gigs/:slug', (req, res) => {
  const slug = path.basename(req.params.slug).replace(/\.json$/i, '');
  const dir = bestGigsDir();
  const file = path.join(dir, `${slug}.json`);
  if (!file.startsWith(dir) || !fs.existsSync(file)) {
    return res.status(404).json({ error: 'gig not found' });
  }
  // Task #132: sheet-synced gigs get soft-deleted with _ignored:true.
  // The next mpb_sync.py run reads this field and skips regenerating
  // the gig, so it stays hidden until the operator either removes the
  // field or deletes the file entirely. Real (non-synced) gigs are
  // hard-deleted, unchanged behavior.
  const softMode = String(req.query.mode || '').toLowerCase() === 'hide';
  try {
    const gig = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    if (softMode || gig.source === 'mpb_sync') {
      gig._ignored = true;
      gig.ignored_at = new Date().toISOString();
      writeGig(slug, gig);
      return res.json({ ok: true, slug, mode: 'hidden', note: 'Sheet-synced gig hidden. Remove _ignored to restore.' });
    }
  } catch (e) { /* fall through to hard delete */ }
  unlinkBoth(GIGS_DIR, GIGS_LOCAL_MIRROR, `${slug}.json`);
  invalidateCachedFile(path.join(GIGS_DIR, `${slug}.json`));
  res.json({ ok: true, slug, mode: 'deleted' });
});

// Auto Place Lyrics (Bill 2026-12-07): POST/GET /api/song/:base/lyrics-autoplace runs ../lyricplace.py --one in the background.
require('./lyric-autoplace').register(app, { stemsDir: STEMS_DIR, cacheDir: AUDIO_CACHE_DIR, repoRoot: path.join(__dirname, '..') });

// Fallback to serve index.html for spa behavior
app.use((req, res) => {
  // An address that is no page and no file used to get the Performer page, which then asked for its
  // scripts under that address and came up broken (bug sweep 2026-11-23). Send the browser home.
  if (req.method === 'GET' && req.path !== '/' && !req.path.startsWith('/api/')) return res.redirect(302, '/');
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'no such endpoint' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

bootTrace('app.listen', 'ENTER', `port=${PORT}`);
app.listen(PORT, () => {
  bootTrace('app.listen', 'EXIT', `port=${PORT}`);
  console.log(`==================================================`);
  console.log(`Backing Track Construction Kit Server Running`);
  console.log(`Local Access: http://localhost:${PORT}`);
  console.log(`==================================================`);
});
