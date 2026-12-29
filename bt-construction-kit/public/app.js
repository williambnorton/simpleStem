async function performerReset() {
  if (!confirm('Restart the Performer services (MIDI sidecar + portal server)?\n\nAn active render is left alone. The page reloads itself when the server is back (~10s).')) return;
  const r = await fetch('/api/performer/reset', { method: 'POST' }).then(x => x.json()).catch(e => ({ error: e.message }));
  if (r.error) { alert('Reset failed: ' + r.error + '\nFallback: run ./performer.sh start in a terminal.'); return; }
  const t0 = Date.now();
  const poll = setInterval(async () => {
    try {
      const h = await fetch('/api/health', { cache: 'no-store' }).then(x => x.json());
      if (h && h.ok && Date.now() - t0 > 4000) { clearInterval(poll); location.reload(); }
    } catch (e) {}
    if (Date.now() - t0 > 45000) clearInterval(poll);
  }, 1500);
}
// Backing Track Construction Kit - Client Application Engine

// State management
let songLibrary = [];   // raw entries from server (one per file/folder)
let mergedLibrary = []; // grouped: one entry per song with .variants array

// Library checkboxes feed into this Set. Each checked row's stems-folder
// name (song_base) goes in; clicking the green + button in the active
// gig-sidebar setlist commits every entry to the setlist at once, then
// the Set + checkboxes are cleared. Pattern: check 10 AC/DC songs at the
// top of a practice gig, click +, all 10 join the setlist + precache.
const batchSelectedBases = new Set();
let filteredLibrary = []; // filtered view of mergedLibrary
let libraryDupesOnly = false;       // "Duplicates only" button (Bill 2026-11-05)
let formatVariantFilters = { STEMS: false, '-V': false, '-V-G': false, '-V-G-B': false, DO: false };
let currentSong = null;
let currentMode = 'full'; // 'full' or 'loop' or 'outro'
let activeLoopNum = null;
let activeLoopMix = 'both'; // 'both', 'drums', 'bass'
let isPlaying = false;
let isLooping = false;
let playbackSpeed = 1.0;
let syncInterval = null;

let currentMasterVolume = 0.75;

// Web Audio API variables
let audioCtx = null;
let analyserNode = null;
let masterGainNode = null;
let trackSources = {}; // trackKey -> MediaElementAudioSourceNode

// Multi-channel output routing (XR18 + similar interfaces).
// When the system audio device exposes more than 2 output channels (the XR18
// presents 18 USB returns), each stem channel can be routed independently to
// one or more output pairs. A 'route' is { lOut, rOut } describing the stereo
// destination channels (0-indexed). Multiple routes per stem fan the same
// source to multiple amp/aux destinations — exactly what the XR18-aux-per-amp
// setup wants.
let stripNodes = {};            // stem → { stripGain, splitter } (post-source)
let masterMerger = null;        // ChannelMergerNode with maxChannelCount inputs
let outputChannelCount = 2;     // detected from destination.maxChannelCount
let routingMatrix = {};         // stem → [{ lOut, rOut }, ...]
const ROUTING_STORAGE_KEY = 'simpleStem.routingMatrix.v1';
const ROUTING_MULTI_KEY    = 'simpleStem.routingMultiOn';

// HTML5 Audio Elements
const audioElements = {
  vocals: new Audio(),
  drums: new Audio(),
  bass: new Audio(),
  guitar: new Audio(),
  piano: new Audio(),
  other: new Audio()
};
// Wire instrumentation immediately so every state transition lands in
// SS_DEBUG from the first src assignment onward. (The forever-on
// listeners coexist with the watchdog's one-shot oncanplay assignment.)
// Deferred to first call after SS_DEBUG / installAudioInstrumentation
// are defined (they're below in source order; setTimeout 0 hoists the
// wire-up to after module init).
setTimeout(() => {
  try {
    for (const ch of Object.keys(audioElements)) {
      installAudioInstrumentation(ch, audioElements[ch]);
    }
    SS_DEBUG.log('init', 'audio instrumentation installed', { channels: Object.keys(audioElements) });
  } catch (e) { console.warn('audio instrumentation failed:', e); }
}, 0);

const CHANNELS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];

// ─── INSTRUMENTATION (2026-06-28) ────────────────────────────────────────
// Bill's directive: "install instrumentation and walk me through an
// experiment path to find the bug." Every interesting client-side event
// is logged with a wall-clock timestamp and a perf.now() offset; the
// recent buffer is queryable from DevTools console via the globals
// installed below. Disable in production by setting SS_DEBUG.enabled=false.
const SS_DEBUG = {
  events: [],
  enabled: true,
  cap: 800,
  log(category, message, data) {
    if (!this.enabled) return;
    const e = {
      t:  performance.now(),
      ts: new Date().toISOString().slice(11, 23),
      category, message,
      data: data == null ? null : data,
    };
    this.events.push(e);
    if (this.events.length > this.cap) this.events.shift();
    // Console echo so the operator can watch live without dumping.
    try {
      console.log(`[${e.ts}] [${category}] ${message}`, data || '');
    } catch (er) {}
  },
  dumpRecent(seconds) {
    seconds = seconds || 15;
    const cutoff = performance.now() - seconds * 1000;
    const recent = this.events.filter(e => e.t >= cutoff);
    console.group(`SS_DEBUG events (last ${seconds}s, ${recent.length} entries)`);
    for (const e of recent) {
      console.log(`${e.ts}  ${e.category.padEnd(12)}  ${e.message}`, e.data || '');
    }
    console.groupEnd();
    return recent;
  },
  clear() { this.events.length = 0; console.log('SS_DEBUG cleared'); },
};
window.__simpleStemDebug = SS_DEBUG;

// One-shot snapshot of every audio element + cache + prefetcher state.
// Call from console when something looks wrong: __simpleStemDiag()
window.__simpleStemDiag = function () {
  const lines = [];
  lines.push(`time: ${new Date().toISOString()}`);
  lines.push(`audioCtx.state: ${typeof audioCtx !== 'undefined' && audioCtx ? audioCtx.state : '(none)'}`);
  lines.push(`audioCtx.destination.maxChannelCount: ${typeof audioCtx !== 'undefined' && audioCtx ? audioCtx.destination.maxChannelCount : '?'}`);
  lines.push(`outputChannelCount: ${typeof outputChannelCount !== 'undefined' ? outputChannelCount : '?'}`);
  lines.push(`_clickInProgress: ${typeof _clickInProgress !== 'undefined' ? _clickInProgress : '?'}`);
  lines.push(`stemCache.size: ${stemCache ? stemCache.size : 0}`);
  lines.push(`_stemPrefetchInFlight: ${typeof _stemPrefetchInFlight !== 'undefined' ? _stemPrefetchInFlight : '?'}`);
  lines.push(`_stemPrefetchQueue.length: ${typeof _stemPrefetchQueue !== 'undefined' ? _stemPrefetchQueue.length : '?'}`);
  lines.push(`server-stale class: ${document.body.classList.contains('server-stale')}`);
  lines.push(`currentSong: ${currentSong ? (currentSong.folderName || currentSong.title) : '(none)'}`);
  lines.push('');
  lines.push('audio elements:');
  const RS_NAMES = ['HAVE_NOTHING','HAVE_METADATA','HAVE_CURRENT_DATA','HAVE_FUTURE_DATA','HAVE_ENOUGH_DATA'];
  const NS_NAMES = ['NETWORK_EMPTY','NETWORK_IDLE','NETWORK_LOADING','NETWORK_NO_SOURCE'];
  for (const ch of CHANNELS) {
    const ae = audioElements && audioElements[ch];
    if (!ae) { lines.push(`  ${ch}: (no element)`); continue; }
    const src = ae.src ? (ae.src.startsWith('blob:') ? 'blob:…' : ae.src.split('/').slice(-3).join('/')) : '(empty)';
    lines.push(`  ${ch}:`);
    lines.push(`    src=${src}`);
    lines.push(`    readyState=${ae.readyState} (${RS_NAMES[ae.readyState] || '?'})`);
    lines.push(`    networkState=${ae.networkState} (${NS_NAMES[ae.networkState] || '?'})`);
    lines.push(`    paused=${ae.paused}  currentTime=${ae.currentTime.toFixed(2)}  duration=${isNaN(ae.duration) ? 'NaN' : ae.duration.toFixed(2)}`);
    lines.push(`    buffered=${ae.buffered.length} ranges  error=${ae.error ? ae.error.code : 'null'}`);
  }
  const out = lines.join('\n');
  console.log(out);
  return out;
};

// Attach event listeners to each audio element ONCE so we capture every
// HTMLMediaElement event throughout its lifetime. These survive src
// changes because they're set with addEventListener, not the oncanplay
// property (the watchdog uses the property assignment for its one-shot
// listener; this is a parallel forever-on listener).
const _AUDIO_EVENTS_TO_LOG = [
  'loadstart', 'progress', 'suspend', 'abort', 'error', 'emptied', 'stalled',
  'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough',
  'playing', 'waiting', 'pause', 'ended',
];
function installAudioInstrumentation(channel, audioEl) {
  if (!audioEl || audioEl._ssInstrumented) return;
  audioEl._ssInstrumented = true;
  for (const evt of _AUDIO_EVENTS_TO_LOG) {
    audioEl.addEventListener(evt, () => {
      const info = {
        ch: channel,
        rs: audioEl.readyState,
        ns: audioEl.networkState,
        src: audioEl.src ? (audioEl.src.startsWith('blob:') ? 'blob' : audioEl.src.split('/').slice(-2).join('/')) : '',
      };
      if (audioEl.error) info.errCode = audioEl.error.code;
      if (evt === 'progress' && audioEl.buffered.length) {
        info.bufferedEnd = audioEl.buffered.end(audioEl.buffered.length - 1).toFixed(2);
      }
      SS_DEBUG.log('audio', `${channel}.${evt}`, info);
    });
  }
  // Push playback state to /api/debug/playback-state on every meaningful
  // transition. The offline_test_*.sh scripts read this to verify "the
  // second song is now playing" without having to drive Chrome.
  const pushState = () => {
    try {
      const base = (typeof currentSong !== 'undefined' && currentSong) ? (currentSong.folderName || currentSong.base) : null;
      navigator.sendBeacon('/api/debug/playback-state', JSON.stringify({
        base,
        isPlaying: !!(typeof isPlaying !== 'undefined' && isPlaying),
        paused: audioEl.paused,
        currentTime: audioEl.currentTime || 0,
        duration: audioEl.duration || 0,
      }));
    } catch (e) {}
  };
  audioEl.addEventListener('play',    pushState);
  audioEl.addEventListener('pause',   pushState);
  audioEl.addEventListener('ended',   pushState);
  // The 'playing' event now only clears sticky failed markers — the play
  // COUNT increment moved onto the Play button (see maybeCountPlayFromBeginning
  // called by togglePlayPause). This avoids the pause+resume double-count
  // Bill flagged 2026-07-10 and lets counts fire before Chrome flakes on
  // the media stream.
  audioEl.addEventListener('playing', () => {
    pushState();
    try {
      if (typeof currentSong !== 'undefined' && currentSong) {
        const base = currentSong.folderName || currentSong.base;
        if (base && typeof isSongFailed === 'function' && isSongFailed(base)) {
          clearSongFailed(base);
          if (typeof renderLibrary === 'function') renderLibrary();
          if (typeof renderGigSidebar === 'function') renderGigSidebar();
        }
      }
    } catch (e) {}
  });
}

// Fired from togglePlayPause when the operator is about to start playback.
// Only counts as a play when the source's playhead is at (or very near)
// the beginning of the song — pause/resume/stop-and-play cycles must not
// inflate the count. Patches mergedLibrary's stems VARIANT so the library
// row row-render picks up the new play_count and last_played_at without
// waiting for the next full library refresh (Bill 2026-07-10).
const _PLAY_COUNT_BEGIN_THRESHOLD_SEC = 1.0;
function maybeCountPlayFromBeginning(sourceEl) {
  try {
    if (!currentSong) return;
    const base = currentSong.folderName || currentSong.base;
    if (!base) return;
    const ct = (sourceEl && Number.isFinite(sourceEl.currentTime)) ? sourceEl.currentTime : 0;
    if (ct >= _PLAY_COUNT_BEGIN_THRESHOLD_SEC) {
      // Mid-song resume — Bill's spec: don't count pause+resume as a play.
      console.log('[playcount] skip — currentTime', ct.toFixed(2), 's, not at beginning');
      return;
    }
    fetch(`/api/song/${encodeURIComponent(base)}/play`, { method: 'POST' })
      .then(r => r.json())
      .then(j => {
        if (!j || !j.ok) return;
        if (currentSong && (currentSong.folderName || currentSong.base) === base) {
          currentSong.play_count = j.play_count;
          currentSong.last_played_at = j.last_played_at;
        }
        // Patch mergedLibrary — BOTH the merged row's play_count/last_played_at
        // AND the stems VARIANT's, since renderLibrary reads the variant first.
        try {
          const mm = (window.mergedLibrary || []).find(x => {
            const sv = x.variants && x.variants.find(v => v.type === 'stems');
            return sv && sv.folderName === base;
          });
          if (mm) {
            mm.play_count = j.play_count;
            mm.last_played_at = j.last_played_at;
            const sv = mm.variants && mm.variants.find(v => v.type === 'stems');
            if (sv) {
              sv.play_count = j.play_count;
              sv.last_played_at = j.last_played_at;
            }
          }
        } catch (e) {}
        if (typeof renderLibrary === 'function') renderLibrary();
      })
      .catch(() => {});
  } catch (e) {}
}
window.maybeCountPlayFromBeginning = maybeCountPlayFromBeginning;

// ─── TOAST (non-blocking transient UI message) ────────────────────────────
// Bill's contract: cache-first means failures CAN'T be modals or spinners
// or freezes. They show a brief toast at the bottom of the screen, then
// fade. No buttons, no interaction required, no risk of blocking the
// click thread.
const WEBLOC_FAILED_SEEN_KEY = 'performer.weblocFailedSeen.v1';
document.addEventListener('click', (e) => {
  const chip = e.target && e.target.closest ? e.target.closest('[data-webloc-failed]') : null;
  if (!chip) return;
  try {
    const seen = new Set(JSON.parse(localStorage.getItem(WEBLOC_FAILED_SEEN_KEY) || '[]'));
    for (const n of JSON.parse(chip.dataset.weblocFailed || '[]')) seen.add(String(n));
    localStorage.setItem(WEBLOC_FAILED_SEEN_KEY, JSON.stringify([...seen].slice(-200)));
  } catch (x) {}
  chip.remove();
});
function showToast(message, durationMs) {
  durationMs = durationMs || 3500;
  let container = document.getElementById('simpleStem-toasts');
  if (!container) {
    container = document.createElement('div');
    container.id = 'simpleStem-toasts';
    container.className = 'sst-toast-container';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.className = 'sst-toast';
  el.textContent = message;
  container.appendChild(el);
  // Fade in
  requestAnimationFrame(() => el.classList.add('sst-toast-visible'));
  setTimeout(() => {
    el.classList.remove('sst-toast-visible');
    setTimeout(() => { try { container.removeChild(el); } catch (e) {} }, 350);
  }, durationMs);
  return el;
}

// ─── CACHE-FIRST PLAYBACK CONTRACT (2026-06-28) ───────────────────────────
// Bill: "the Performer click path is a pure cache read — it never awaits
// the drive or the server." The click hangs we kept chasing all traced
// back to the same root cause: setting an audio element's src to
// /api/audio/stems/... causes Chrome to dispatch an HTTP fetch and the
// page then awaits oncanplaythrough. If anything between Chrome and the
// stems wedges (server, Drive, network), the click freezes for 15s and
// surfaces a false "Song files missing" dialog.
//
// New contract: a song isn't playable until its stems are pre-fetched
// into Blob URLs that live in browser memory. Click only ever sets src
// to those Blob URLs, which are pure in-memory references — no HTTP, no
// awaits, instant. Background workers pull from the server and populate
// the cache; their failures emit toasts, never freezes.
//
// stemCache: songBase → {
//   state: 'pending' | 'fetching' | 'ready' | 'failed',
//   stems: { vocals: blobUrl, drums: blobUrl, ... },
//   error: string | null,
//   blobs: { vocals: Blob, ... },     // kept so we can revoke URLs
//   promise: Promise (during fetching),
// }
const stemCache = new Map();
const STEM_CACHE_PENDING  = 'pending';
const STEM_CACHE_FETCHING = 'fetching';
const STEM_CACHE_READY    = 'ready';
const STEM_CACHE_FAILED   = 'failed';
// Chrome's per-origin HTTP/1.1 connection pool maxes at 6 simultaneous
// requests. The user's click on a song row fires 6 audio-element fetches
// (one per stem); if the prefetcher is ALSO mid-fetch on its own batch,
// the click's requests get queued. That's what caused the EPIPE bug
// 2026-06-28 — Bill's "no stems responded after 3s" toast was the click
// timing out behind a prefetcher batch.
//
// Two mitigations:
//   1) Background concurrency is 1 (was 2). Leaves 5 connections free
//      for any user-initiated request.
//   2) A "click in progress" gate (set when loadSong starts, cleared
//      when buffering watchdog finishes or fails). While set, the
//      prefetcher drainage loop won't dispatch new fetches — already-
//      in-flight ones run to completion, but no new ones start. The
//      user's click owns the connection pool.
const STEM_PREFETCH_CONCURRENCY = 1;
let _stemPrefetchInFlight = 0;
const _stemPrefetchQueue = [];
let _clickInProgress = false;

function _stemCacheNotify(songBase) {
  // Update any UI affordances that reflect cache state (ready badges in
  // library rows, "caching N songs" toast counter, etc.).
  try {
    document.querySelectorAll(`.song-row[data-song-base="${songBase}"]`).forEach(row => {
      const entry = stemCache.get(songBase);
      row.dataset.cacheState = entry ? entry.state : 'pending';
    });
  } catch (e) {}
  try { window.dispatchEvent(new CustomEvent('stemcache-changed', { detail: { songBase } })); } catch (e) {}
}
function _stemCacheDrainQueue() {
  // Yield to active user clicks. While _clickInProgress is true the
  // queue holds — we resume drainage as soon as the click's buffering
  // watchdog reports ready / failed / cancel.
  if (_clickInProgress) {
    try { SS_DEBUG.log('prefetch', 'drain-yield (click in progress)', { queueLen: _stemPrefetchQueue.length, inFlight: _stemPrefetchInFlight }); } catch (e) {}
    return;
  }
  while (_stemPrefetchInFlight < STEM_PREFETCH_CONCURRENCY && _stemPrefetchQueue.length) {
    const songBase = _stemPrefetchQueue.shift();
    _stemPrefetchInFlight++;
    try { SS_DEBUG.log('prefetch', 'fetch-start', { songBase, inFlight: _stemPrefetchInFlight, queueRemaining: _stemPrefetchQueue.length }); } catch (e) {}
    _fetchSongStems(songBase).finally(() => {
      _stemPrefetchInFlight--;
      try { SS_DEBUG.log('prefetch', 'fetch-done', { songBase, inFlight: _stemPrefetchInFlight }); } catch (e) {}
      _stemCacheDrainQueue();
    });
  }
}
async function _fetchSongStems(songBase) {
  const entry = stemCache.get(songBase);
  if (!entry || entry.state === STEM_CACHE_READY) return entry;
  entry.state = STEM_CACHE_FETCHING;
  _stemCacheNotify(songBase);
  try {
    const folder = encodeURIComponent(songBase);
    const stems = {};
    const blobs = {};
    const row = stemsRowFor(songBase);
    // Fetch all six in parallel — each request is independent; if any one
    // 503s we mark the whole song failed (we need all six to play).
    const results = await Promise.all(CHANNELS.map(async (ch) => {
      const ctrl = new AbortController();
      const tmo = setTimeout(() => ctrl.abort(), 12000); // 12s per stem max
      try {
        const fileName = (row && row.stems && row.stems[ch]) || `${ch}.m4a`;
        const r = await fetch(`/api/audio/stems/${folder}/${fileName}`, {
          cache: 'force-cache',
          signal: ctrl.signal,
        });
        if (!r.ok) throw new Error(`${ch} HTTP ${r.status}`);
        const blob = await r.blob();
        return { ch, blob };
      } finally { clearTimeout(tmo); }
    }));
    for (const { ch, blob } of results) {
      blobs[ch] = blob;
      stems[ch] = URL.createObjectURL(blob);
    }
    entry.stems = stems;
    entry.blobs = blobs;
    entry.state = STEM_CACHE_READY;
    entry.error = null;
  } catch (e) {
    entry.state = STEM_CACHE_FAILED;
    entry.error = (e && e.message) || String(e);
    console.warn('[stem-cache]', songBase, 'failed:', entry.error);
  }
  _stemCacheNotify(songBase);
  return entry;
}
// The library row for a stems song folder.
function stemsRowFor(songBase) {
  return (songLibrary || []).find(s => s && s.type === 'stems' && s.folderName === songBase) || null;
}
function ensureSongStemsCached(songBase, priority) {
  if (!songBase) return null;
  let entry = stemCache.get(songBase);
  if (!entry) {
    entry = { state: STEM_CACHE_PENDING, stems: {}, blobs: {}, error: null };
    stemCache.set(songBase, entry);
  }
  if (entry.state === STEM_CACHE_READY || entry.state === STEM_CACHE_FETCHING) return entry;
  if (entry.state === STEM_CACHE_FAILED) {
    // Allow retry — reset to pending.
    entry.state = STEM_CACHE_PENDING;
    entry.error = null;
  }
  // Priority requests jump the queue; background prefetch appends.
  if (priority) {
    const idx = _stemPrefetchQueue.indexOf(songBase);
    if (idx >= 0) _stemPrefetchQueue.splice(idx, 1);
    _stemPrefetchQueue.unshift(songBase);
  } else if (!_stemPrefetchQueue.includes(songBase)) {
    _stemPrefetchQueue.push(songBase);
  }
  _stemCacheDrainQueue();
  return entry;
}
function evictSongStems(songBase) {
  const entry = stemCache.get(songBase);
  if (!entry) return;
  try {
    for (const ch of CHANNELS) {
      if (entry.stems[ch]) URL.revokeObjectURL(entry.stems[ch]);
    }
  } catch (e) {}
  stemCache.delete(songBase);
  _stemCacheNotify(songBase);
}
// Reset the entire cache. Called on backend restart + as a manual recovery
// gesture. Revokes every blob URL to free RAM.
function resetStemCache() {
  for (const songBase of [...stemCache.keys()]) evictSongStems(songBase);
  _stemPrefetchQueue.length = 0;
  _stemPrefetchInFlight = 0;
}

// Queue every song in the active setlist for background prefetch.
// Called on gig load + setlist change. Non-blocking, fire-and-forget.
function prefetchSetlistStems(songBases) {
  if (!Array.isArray(songBases)) return;
  for (const sb of songBases) {
    if (sb) ensureSongStemsCached(sb, false);
  }
}

const LOOP_CAPABLE_CHANNELS = ['drums', 'bass', 'guitar', 'piano'];

// Helpers — setting audio.src='' does NOT actually clear the element; the
// property getter returns the resolved page URL, and the element will then
// try to *load* that page URL as media (→ MediaError, "no supported sources").
// Use the attribute helpers below for correct behavior.
function setAudioSrc(ae, url) {
  if (url) {
    ae.src = url;
  } else {
    ae.removeAttribute('src');
    try { ae.load(); } catch (e) {}
  }
}
function audioHasSrc(ae) {
  const s = ae.getAttribute('src');
  return !!s && s.length > 0;
}

// Track volumes and solo/mute states
const mixerState = {
  volumes: { vocals: 0.8, drums: 0.8, bass: 0.8, guitar: 0.8, piano: 0.8, other: 0.8 },
  muted:   { vocals: false, drums: false, bass: false, guitar: false, piano: false, other: false },
  soloed:  { vocals: false, drums: false, bass: false, guitar: false, piano: false, other: false },
  // Per-strip boost in dB. 0 (off), 5, or 10. Mutually exclusive — selecting
  // +5 turns off +10 and vice versa, clicking the same selection again turns
  // boost off. Riding stripGain so it stays consistent with the LOOPER path.
  boost:   { vocals: 0, drums: 0, bass: 0, guitar: 0, piano: 0, other: 0 },
  // Per-strip tone dial, -1 (darker) .. 0 (flat) .. +1 (brighter). Restored on reload.
  tone:    { vocals: 0, drums: 0, bass: 0, guitar: 0, piano: 0, other: 0 },
};

// ── Tone dial (Bill 2026-11-25) ───────────────────────────────────────────
// One dial per strip: centre is flat, right is brighter, left is darker. It
// drives a high shelf at TONE_HZ in the strip's audio path, ±TONE_DB at the
// ends. Audio only: an MPL strip's sound is made in Logic.
const TONE_HZ = 2000, TONE_DB = 15;
const toneClamp = (t) => { t = Math.max(-1, Math.min(1, +t || 0)); return Math.abs(t) < 0.04 ? 0 : t; };
const toneDb = (t) => toneClamp(t) * TONE_DB;
function setStripTone(chan, t) {
  mixerState.tone[chan] = toneClamp(t);
  const n = stripNodes && stripNodes[chan];
  if (n && n.tone) n.tone.gain.setTargetAtTime(toneDb(t), audioCtx.currentTime, 0.02);
  if (chan === 'drums' && typeof kitApplyTone === 'function') kitApplyTone();   // the Drums dial moves the six kit pieces too
  saveMixerState();
}
// The dial itself, shared with the kit strips (kit-drums.js). get/set work in -1..+1.
function makeToneDial(label, get, set) {
  const row = document.createElement('div');
  row.className = 'tone-row';
  const d = document.createElement('div');
  d.className = 'tone-dial'; d.tabIndex = 0; d.setAttribute('role', 'slider');
  d.setAttribute('aria-label', label + ' tone'); d.setAttribute('aria-valuemin', '-100'); d.setAttribute('aria-valuemax', '100');
  d.innerHTML = '<span class="tone-dial-mark"></span>';
  const paint = () => {
    const t = toneClamp(get()), db = Math.round(toneDb(t));
    d.style.setProperty('--tone', t);
    d.setAttribute('aria-valuenow', String(Math.round(t * 100)));
    d.title = label + ' tone: ' + (t === 0 ? 'flat' : (t > 0 ? 'brighter, +' : 'darker, ') + db + ' dB above ' + (TONE_HZ / 1000) + ' kHz') +
      '. Drag up or right for a brighter sound, down or left for less high end. Double-click for flat. Stem audio only: it does not change MPL notes played by Logic.';
  };
  const put = (t) => { set(toneClamp(t)); paint(); };
  let drag = null;
  d.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, t: toneClamp(get()) }; try { d.setPointerCapture(e.pointerId); } catch (x) {} e.preventDefault(); e.stopPropagation(); });
  d.addEventListener('pointermove', (e) => { if (drag) put(drag.t + ((e.clientX - drag.x) - (e.clientY - drag.y)) / 80); });
  for (const ev of ['pointerup', 'pointercancel']) d.addEventListener(ev, () => { drag = null; });
  d.addEventListener('dblclick', (e) => { e.stopPropagation(); put(0); });
  d.addEventListener('wheel', (e) => { e.preventDefault(); put(toneClamp(get()) - Math.sign(e.deltaY) * 0.1); }, { passive: false });
  d.addEventListener('keydown', (e) => {
    const k = { ArrowUp: 0.1, ArrowRight: 0.1, ArrowDown: -0.1, ArrowLeft: -0.1 }[e.key];
    if (k) { e.preventDefault(); e.stopPropagation(); put(toneClamp(get()) + k); }
  });
  const lo = document.createElement('span'); lo.textContent = 'dark';
  const hi = document.createElement('span'); hi.textContent = 'bright';
  row.append(lo, d, hi);
  row.paint = paint;
  paint();
  return row;
}

// UI Elements
const els = {
  search: document.getElementById('song-search'),
  clearSearch: document.getElementById('clear-search'),
  filterAll: document.getElementById('btn-filter-all'),
  filterStems: document.getElementById('btn-filter-stems'),
  filterM4a: document.getElementById('btn-filter-m4a'),
  filterKey: document.getElementById('filter-key'),
  filterBpm: document.getElementById('filter-bpm'),
  
  // Stats
  statSongs: document.getElementById('stat-total-songs'),
  statStems: document.getElementById('stat-total-stems'),
  statArtists: document.getElementById('stat-total-artists'),
  barSlow: document.getElementById('tempo-slow-bar'),
  barMedium: document.getElementById('tempo-medium-bar'),
  barFast: document.getElementById('tempo-fast-bar'),
  countSlow: document.getElementById('tempo-slow-count'),
  countMedium: document.getElementById('tempo-medium-count'),
  countFast: document.getElementById('tempo-fast-count'),
  
  // Player
  playerIdle: document.getElementById('player-idle'),
  playerActive: document.getElementById('player-active'),
  trackType: document.getElementById('active-track-type'),
  trackTitle: document.getElementById('active-track-title'),
  trackArtist: document.getElementById('active-track-artist'),
  btnLyricAdd: document.getElementById('midi-btn-add-lyric'),
  lyricsModal: document.getElementById('lyrics-modal'),
  // Genius fetch retired 2026-06-27 — paste-only workflow. The els
  // entries + handler were removed entirely 2026-06-28 (Bill: "use the
  // dialog for this now"); no need to keep stubs.
  lyricsModalSave: document.getElementById('lyrics-modal-save'),
  lyricsModalPaste: document.getElementById('lyrics-modal-paste'),
  lyricsModalStatus: document.getElementById('lyrics-modal-status'),
  activeBpm: document.getElementById('active-bpm-value'),
  activeKey: document.getElementById('active-key-value'),
  activeKeySignature: document.getElementById('active-key-signature'),
  btnCollapsePlayer: document.getElementById('btn-collapse-player'),
  btnSpeedDialog: document.getElementById('btn-speed-dialog'),
  btnSpeedClose: document.getElementById('btn-speed-close'),
  speedPopover: document.getElementById('speed-popover'),
  speedDisplayMini: document.getElementById('speed-display-mini'),
  playerHeroSection: document.querySelector('.player-hero-section'),
  timeline: document.getElementById('player-timeline'),
  timelineFill: document.getElementById('timeline-progress'),
  timeCurrent: document.getElementById('time-current'),
  timeDuration: document.getElementById('time-duration'),
  buffering: document.getElementById('player-buffering-indicator'),
  
  // Controls
  btnPlay: document.getElementById('btn-play-pause'),
  btnStop: document.getElementById('btn-stop'),
  btnGoBeginning: document.getElementById('btn-go-beginning'),
  btnGoNext: document.getElementById('btn-go-next'),
  btnNextSection: document.getElementById('btn-next-section'),
  btnLoop: document.getElementById('btn-loop-toggle'),
  speedSlider: document.getElementById('speed-slider'),
  speedDisplay: document.getElementById('speed-display'),
  speedPresets: document.querySelectorAll('.preset-btn'),
  
  // Mixer
  mixerContainer: document.getElementById('mixer-container'),
  // btnResetMixer removed when the Reset Faders button was deleted.
  
  // Loops
  loopsContainer: document.getElementById('loops-container'),
  loopGrid: document.getElementById('loop-grid'),
  loopMixBoth: document.getElementById('loop-mix-both'),
  loopMixDrums: document.getElementById('loop-mix-drums'),
  loopMixBass: document.getElementById('loop-mix-bass'),

  
  // Library list
  songListBody: document.getElementById('song-list-body'),
  libraryContainer: document.getElementById('library-container'),
  btnListView: document.getElementById('btn-list-view'),
  btnGridView: document.getElementById('btn-grid-view'),
  countLabel: document.getElementById('library-count-label'),

  // Master volume (right rail)
  masterVol: document.getElementById('master-vol'),
  masterVolPct: document.getElementById('master-vol-pct'),
  // Version / update
  versionRunning: document.getElementById('version-running'),
  btnUpdate: document.getElementById('btn-update'),
  btnRestart: document.getElementById('btn-restart-mixer'),
  librarySpinnerCaption: document.getElementById('library-spinner-caption'),
  bufferingCaption: document.getElementById('buffering-caption'),
  updateLabel: document.getElementById('update-label'),

  // Add-from-YouTube queue
  ytUrl: document.getElementById('yt-url'),
  btnEnqueue: document.getElementById('btn-enqueue'),
  queueStatus: document.getElementById('queue-status')
};

// CORS credentials requirement
Object.values(audioElements).forEach(ae => {
  ae.crossOrigin = "anonymous";
});

// Nominate vocals (or whatever exists) as master ended listener
Object.keys(audioElements).forEach(chan => {
  const ae = audioElements[chan];
  ae.addEventListener('ended', () => {
    // We only trigger ending coordinate logic from the master track
    const activeTracks = Object.keys(audioElements).filter(k => audioHasSrc(audioElements[k]));
    if (activeTracks[0] === chan) {
      handleMasterTrackEnded();
    }
  });
});

// Initialize the app
window.addEventListener('DOMContentLoaded', () => {
  // Flip the user-gesture flag on the FIRST real input. Web Audio needs a
  // gesture before audioCtx.destination.maxChannelCount reports the actual
  // device channel count (XR18 → 18, not 2). loadSong checks this flag and
  // defers initAudioCtx() until after the first gesture, so auto-restore on
  // boot doesn't trap us in a frozen 2-channel context.
  const markGesture = () => { window.__hadUserGesture = true; };
  ['pointerdown','keydown','touchstart'].forEach(ev =>
    window.addEventListener(ev, markGesture, { once: true, capture: true })
  );
  fetchLibrary();
  fetchSongMarks();
  setupEventListeners();
  setupDrumMachineButton();
  setupUrlLoopPanel();
  setupSamplerPanel();
  setupClipQuickModalOnce();
  loadMixerState();
  startWallClock();
  startCacheStatusPoll();
  setupQueueUI();
  setupVersionWatch();
  setupMasterVolume();
  setupVizModeToggle();
  setupLyrics();
  // Kick the visualizer's render loop now — DON'T wait for initAudioCtx
  // (which is deferred until first user gesture). Without this the canvas
  // stays the HTML default 300x150 with zero pixels drawn until the user
  // clicks play. Passing null for the analyser is fine; the analyser is
  // only used for live-FFT mode which we don't currently render — peaks
  // come from setWaveformStems() decoding the per-stem audio files.
  try { initVisualizer(null); } catch (e) { console.warn('[viz] eager init failed:', e); }
  try { setupSectionDividerKeyboard(); } catch (e) { console.warn('[section] kbd setup failed:', e); }

  // TEST MODE — when the URL has ?test=1, the regression-test harness
  // (Claude-in-Chrome MCP) can drive playback even though synthetic
  // clicks don't count as Chrome user activation. Sets a window flag
  // that loadSong/togglePlayPause check; the worst that can happen if
  // it leaks into prod is that AudioContext gets created at boot
  // instead of on first click. Bill answered Q4 yes — Test mode on. */
  try {
    if (new URLSearchParams(location.search).get('test') === '1') {
      window.__simpleStemTestMode = true;
      // Visual marker so it's impossible to confuse with the live
      // performer view at a glance. styles.css paints body.test-mode
      // with a yellow tint + a header banner.
      document.body.classList.add('test-mode');
      // Aggressively initialize AudioContext at boot instead of waiting
      // for a user gesture. Browsers may keep it in "suspended" state
      // until a real gesture; that's fine — the rest of the app code
      // treats audioCtx as present once it exists.
      try { initAudioCtx(); audioCtx && audioCtx.resume && audioCtx.resume().catch(()=>{}); } catch (e) {}
      // Expose a high-leverage helper so tests can call
      //   window.__testPlay('Heroes_Official_Video_HD_David_Bowie')
      // to load + play a song without needing to dispatch real clicks.
      window.__testPlay = async function (base) {
        const m = (window.mergedLibrary || []).find(x => {
          const sv = x.variants && x.variants.find(v => v.type === 'stems');
          return sv && sv.folderName === base;
        });
        if (!m) return { ok: false, reason: 'song not in library' };
        const v = (m.variants || []).find(x => x.type === 'stems');
        if (!v) return { ok: false, reason: 'no stems variant' };
        loadSong(v, { autoplay: true });
        return { ok: true, base };
      };
      console.log('[simpleStem] TEST MODE on — AudioContext pre-initialized, window.__testPlay() exposed');
    }
  } catch (e) { console.warn('[test-mode] setup failed:', e); }
  setupTabs();
  setupAiSetlistBuilder();
  setupDrumLoopsTab();
  setupLoopSequenceUI();
  setupGigMode();
  setupRollups();
  setupGigSidebar();
  setupRoutingUI();
  setupClickTrack();
  loadPitchState();
  setupPitchKnobs();
  try { setupMidiUI(); } catch (e) { console.warn('[midi] setup failed:', e); }
  try { setupStemHotkeys(); } catch (e) { console.warn('[hotkeys] setup failed:', e); }
  try { setupGlobalKeyboardShortcuts(); } catch (e) { console.warn('[shortcuts] setup failed:', e); }
  // Bill 2026-10-19 batch: hardware media keys, full-page lyrics mode,
  // ingest-events log under the URL field. Each fails silent — none are
  // load-bearing for playback.
  try { setupMediaSessionKeys(); }  catch (e) { console.warn('[mediasession] setup failed:', e); }
  try { setupLyricsPageMode(); }    catch (e) { console.warn('[lyrics-page] setup failed:', e); }
  try { setupIngestEventsLog(); }   catch (e) { console.warn('[ingest-events] setup failed:', e); }
  try { setupSettingsModal(); }     catch (e) { console.warn('[settings] setup failed:', e); }
  // Section LOOPER button — toggle the section-loop on/off
  const looperBtn = document.getElementById('btn-section-looper');
  if (looperBtn) looperBtn.addEventListener('click', () => {
    if (!sectionLooperActive && savedLoopPendingRange()) {        // the saved loop is waiting: pressing LOOPER takes it off (SAVE then stores no loop)
      automationLoop = null;
      const lb = document.getElementById('looper-section-text');
      if (lb) { lb.textContent = 'play through'; lb.classList.remove('looper-active-label'); }
      markAutomationDirty(); renderLooperFrame();
      return;
    }
    const was = sectionLooperActive; toggleSectionLooper(); if (was || sectionLooperActive) loopDraftSync(was && !sectionLooperActive); });
  document.getElementById('btn-looper-more')?.addEventListener('click', () => { setLooperExtra(looperExtra + 1); loopDraftSync(); });
  document.getElementById('btn-looper-less')?.addEventListener('click', () => { setLooperExtra(looperExtra - 1); loopDraftSync(); });
  document.getElementById('btn-looper-cycles-more')?.addEventListener('click', () => setLooperCycles(LOOPER_CYCLE_STEPS[Math.min(LOOPER_CYCLE_STEPS.length - 1, LOOPER_CYCLE_STEPS.indexOf(looperCycles) + 1)])) || loopDraftSync();
  document.getElementById('btn-looper-cycles-less')?.addEventListener('click', () => setLooperCycles(LOOPER_CYCLE_STEPS[Math.max(0, LOOPER_CYCLE_STEPS.indexOf(looperCycles) - 1)])) || loopDraftSync();
  setLooperCycles(Infinity); renderLooperExtra();         // the greyed-out buttons at the ends

  // Count-in toggle. State is per-song; flips immediately in memory and
  // rides the next explicit SAVE (no auto-save — Bill 2026-07-10; saving
  // here would silently persist any unsaved timeline actions too).
  const countInBtn = document.getElementById('btn-count-in-toggle');
  if (countInBtn) countInBtn.addEventListener('click', () => {
    if (!automationCurrentBase) return;
    automationCountIn = !automationCountIn;
    refreshCountInButton();
    markAutomationDirty();
  });
  // Pre-fetch the drum-loops index so library rows can show drum-loop chips
  // immediately on first render. (Drum Loops tab uses the same data — no
  // second round-trip if/when the user opens it.)
  loadDrumLoops();

  // Diagnostic: log audio element errors and unexpected ended events
  Object.keys(audioElements).forEach(chan => {
    const ae = audioElements[chan];
    ae.addEventListener('error', () => {
      console.warn(`[audio:${chan}] error`, ae.error, 'src=', ae.src);
    });
    ae.addEventListener('ended', () => {
      console.log(`[audio:${chan}] ended at`, ae.currentTime, '/', ae.duration);
    });
    ae.addEventListener('stalled', () => console.log(`[audio:${chan}] stalled`));
  });
});

// ── Sidebar rollups (Library Analytics, Setlist) ──────────────────────────
// Generic click-to-collapse pattern. The header has aria-expanded;
// localStorage remembers it between sessions so the sidebar starts where the
// user last left it.
function setupRollups() {
  document.querySelectorAll('.rollup').forEach(roll => {
    const header = roll.querySelector('.rollup-header');
    if (!header) return;
    // v2 key — the v1 key persisted a stale 'closed' state for the setlist
    // rollup so a returning user could end up with the panel hidden by
    // default. Bumping the key resets to the documented defaults below.
    const key = `simpleStem.rollup.v2.${roll.id || header.textContent.trim()}`;
    let stored = null;
    try { stored = localStorage.getItem(key); } catch (e) {}
    // Default: analytics collapsed (user asked for it), setlist expanded.
    const defaultOpen = roll.id !== 'analytics-rollup';
    const open = stored == null ? defaultOpen : stored === '1';
    apply(open);
    header.addEventListener('click', () => apply(!isOpen()));
    function isOpen() { return header.getAttribute('aria-expanded') === 'true'; }
    function apply(o) {
      header.setAttribute('aria-expanded', o ? 'true' : 'false');
      roll.setAttribute('data-collapsed', o ? 'false' : 'true');
      try { localStorage.setItem(key, o ? '1' : '0'); } catch (e) {}
    }
  });
}

// ── Sidebar gig hierarchy ─────────────────────────────────────────────────
// A gig is the unit you plan for: title + 1-4 setlists, each setlist is
// title + ordered songs[]. Sidebar shows ONE active gig; the picker switches
// between gigs; duplicate copies a gig (with its setlists) to start a new
// one. All mutations debounce-save to /api/gigs/:slug so reloads pick up
// where you left off.
//
// Drag model: drag a song row out of one setlist body and drop it on
// another setlist (header or body) to MOVE it; hold Alt while dropping
// to COPY (same song base, new setlistItemId). Drop inside the same
// setlist to reorder.

let activeGig = null;             // { slug, title, setlists: [...] } — live edited

// ─── Schema normalization for gig setlist songs ──────────────────────
// GIG-BLOCKER FIX (2026-07-02, task #126). mpb_sync.py writes setlist
// entries as {"slug":"…","title":"…"} but the entire client reads
// entry.song_base. Every mpb_sync-generated setlist song therefore
// showed "Song not in library yet" when clicked — this is what
// silently killed Bill's gig yesterday afternoon (100% of the EDR 4/24
// setlist was slug-only). Rather than hunt down every reader, we
// normalize at the single point of entry: every gig object that flows
// into activeGig runs through this walk first, so all downstream code
// keeps working with entry.song_base unchanged. Backward-compatible
// with legacy song_base-only entries and forward-compatible with any
// future producer that writes only slug.
function normalizeGigSongBases(gig) {
  if (!gig || !Array.isArray(gig.setlists)) return gig;
  for (const sl of gig.setlists) {
    if (!Array.isArray(sl.songs)) continue;
    for (const s of sl.songs) {
      if (!s) continue;
      if (!s.song_base && s.slug) s.song_base = s.slug;
    }
  }
  return gig;
}
let activeSetlistIdx = 0;          // which setlist the ghost-row + adds to
let gigSaveTimer = null;
// Expansion state for setlists in the sidebar. Tracks which idxs are open so
// the user can keep multiple setlists open at once and the open/closed state
// survives re-renders (drag, edit, etc.). Reset to {0} on each gig load so
// the first setlist starts expanded.
let openSetlistIdxs = new Set([0]);
// The user's own setlists listed in the sidebar (Bill 2026-11-28): the last
// three picked in the drop-down, newest first, each a collapsed bar.
const SHOWN_SETLISTS_KEY = 'simpleStem.shownSetlists';
let shownSetlistSlugs = [];
try { const j = JSON.parse(localStorage.getItem(SHOWN_SETLISTS_KEY) || '[]'); if (Array.isArray(j)) shownSetlistSlugs = j.filter(x => typeof x === 'string'); } catch (e) {}
// Sequential-playback state: when a setlist is playing through, these point
// at which setlist + which song are live. null/null when no setlist is playing.
let gigPlayingSetlistIdx = null;
let gigPlayingSongIdx = null;

const GIG_ACTIVE_SLUG_KEY     = 'simpleStem.activeGigSlug';
const ACTIVE_SETLIST_IDX_KEY  = 'simpleStem.activeSetlistIdx';
const LAST_SONG_BASE_KEY      = 'simpleStem.lastSongBase';

// Per-gig setlist memory (Bill 2026-08-18: "the last gig and setlist that
// was being shown should show up on browser launch"). The gig slug already
// restores via GIG_ACTIVE_SLUG_KEY; the setlist index is remembered PER
// GIG so every gig reopens on the setlist you last had active, on boot
// and on gig switches alike. Legacy global key kept as a fallback.
function savedSetlistIdxFor(slug) {
  try {
    const per = parseInt(localStorage.getItem(ACTIVE_SETLIST_IDX_KEY + '.' + slug), 10);
    if (Number.isInteger(per) && per >= 0) return per;
    const legacy = parseInt(localStorage.getItem(ACTIVE_SETLIST_IDX_KEY), 10);
    if (Number.isInteger(legacy) && legacy >= 0) return legacy;
  } catch (e) {}
  return null;
}
function rememberSetlistIdx(slug, idx) {
  try {
    localStorage.setItem(ACTIVE_SETLIST_IDX_KEY, String(idx));
    if (slug) localStorage.setItem(ACTIVE_SETLIST_IDX_KEY + '.' + slug, String(idx));
  } catch (e) {}
}

function setupGigSidebar() {
  document.getElementById('gig-new-btn').addEventListener('click', openGigTemplatePicker);
  const mkGigBtn = document.getElementById('lfb-make-gig');
  if (mkGigBtn) mkGigBtn.addEventListener('click', onMakeGigFromSelection);
  const addSetBtn = document.getElementById('lfb-add-setlist');
  if (addSetBtn) addSetBtn.addEventListener('click', onAddSetlistFromSelection);
  const delSelBtn = document.getElementById('lfb-delete');
  if (delSelBtn) delSelBtn.addEventListener('click', onLibraryDeleteSelected);
  const mkSetBtn = document.getElementById('lfb-make-setlist');
  if (mkSetBtn) mkSetBtn.addEventListener('click', onMakeSetlistFromSelection);
  setupLibrarySelectAll();
  setupSongMarkFields();
  document.getElementById('gig-dup-btn').addEventListener('click', onGigDuplicate);
  document.getElementById('gig-del-btn').addEventListener('click', onGigDelete);
  const renameBtn = document.getElementById('gig-rename-btn');
  if (renameBtn) renameBtn.addEventListener('click', onGigRename);
  document.getElementById('gig-picker').addEventListener('change', e => {
    if (e.target.value) loadActiveGig(e.target.value);
  });
  document.getElementById('gig-add-setlist-btn').addEventListener('click', () => {
    if (!activeGig) return;
    activeGig.setlists.push({ title: `Set ${activeGig.setlists.length + 1}`, songs: [] });
    renderGigSidebar();
    scheduleGigSave();
  });
  // Split: any setlist with >MAX_SPLIT_SONGS songs gets sliced into
  // sequential chunks, first chunk keeps the original title, later chunks
  // read "(part N)". Preserves song order. Bill 2026-07-10.
  const MAX_SPLIT_SONGS = 15;
  document.getElementById('gig-split-btn').addEventListener('click', () => {
    if (!activeGig) return;
    if (activeGig.synthetic || activeGig.readOnly) return;
    const setlists = Array.isArray(activeGig.setlists) ? activeGig.setlists : [];
    let splitCount = 0;
    const rebuilt = [];
    for (const sl of setlists) {
      const songs = Array.isArray(sl.songs) ? sl.songs : [];
      if (songs.length <= MAX_SPLIT_SONGS) { rebuilt.push(sl); continue; }
      const base = sl.title || `Set ${rebuilt.length + 1}`;
      for (let i = 0, part = 1; i < songs.length; i += MAX_SPLIT_SONGS, part++) {
        rebuilt.push({
          ...sl,
          title: part === 1 ? base : `${base} (part ${part})`,
          songs: songs.slice(i, i + MAX_SPLIT_SONGS),
        });
        if (part > 1) splitCount++;
      }
    }
    if (!splitCount) {
      if (typeof showToast === 'function') showToast('Every setlist is already ≤ 15 songs — nothing to split.');
      return;
    }
    activeGig.setlists = rebuilt;
    renderGigSidebar();
    scheduleGigSave();
    if (typeof showToast === 'function') showToast(`Split added ${splitCount} new setlist${splitCount === 1 ? '' : 's'} — all setlists ≤ ${MAX_SPLIT_SONGS} songs.`);
  });

  // Split methods (Bill 2026-07-10) — one click rearranges every song in
  // the gig into a new setlist layout ordered by the chosen dimension,
  // then caps each chunk at MAX_SPLIT_SONGS. Each resulting setlist gets
  // a title derived from the ACTUAL contents of that chunk (BPM range,
  // state counter, singer boundary, alphabetical range) — Bill 2026-07-11:
  // "the setlist title should be adjusted to match the songs you placed".
  document.querySelectorAll('.gig-split-method-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!activeGig || activeGig.synthetic || activeGig.readOnly) return;
      const method = btn.dataset.method;
      const allSongs = [];
      for (const sl of (activeGig.setlists || [])) {
        for (const s of (sl.songs || [])) allSongs.push(s);
      }
      if (!allSongs.length) {
        if (typeof showToast === 'function') showToast('This gig has no songs to rearrange.');
        return;
      }
      // Lookup: setlist entries carry song_base/slug/folderName; find each
      // in mergedLibrary so we can read readiness / practiceBpm / singer /
      // title. Songs the library doesn't know about pass through as their
      // raw row.
      // NOTE (Bill 2026-07-11 bug): mergedLibrary is a MODULE-SCOPE `let`,
      // not `window.mergedLibrary`. Reading window.mergedLibrary returned
      // undefined and every song fell into 'unstated' / '0bpm' / 'Unassigned'.
      const src = (typeof mergedLibrary !== 'undefined' && Array.isArray(mergedLibrary)) ? mergedLibrary : [];
      const lookup = new Map();
      for (const m of src) {
        const sv = m.variants && m.variants.find(v => v.type === 'stems');
        if (sv && sv.folderName) lookup.set(sv.folderName, { m, sv });
      }
      console.log(`[split-${method}] lookup built with ${lookup.size} entries; song count=${allSongs.length}`);
      const resolve = (song) => {
        const base = song && (song.song_base || song.slug || song.folderName);
        return base ? (lookup.get(base) || null) : null;
      };
      const stateOf = (song) => {
        const hit = resolve(song);
        return GRADE_NAMES[songMark(hit && hit.sv && hit.sv.folderName).g] || 'unstated';
      };
      const bpmOf = (song) => {
        const hit = resolve(song);
        return hit && hit.m ? Number(hit.m.practiceBpm || 0) : 0;
      };
      const singerOf = (song) => {
        const hit = resolve(song);
        return SINGER_NAMES[songMark(hit && hit.sv && hit.sv.folderName).s] || 'Unassigned';
      };
      const titleOf = (song) => {
        const hit = resolve(song);
        return (hit && hit.m && hit.m.title) ? String(hit.m.title) : String(song && (song.title || song.song_base || ''));
      };

      // Even-split helper: split N items into ceil(N/MAX) chunks whose sizes
      // differ by at most 1 (larger chunks come first). 25 songs → [13,12]
      // instead of [15,10]; 46 → [12,12,11,11]. Bill 2026-07-11: "spread
      // across the setlists" — balanced beats maxed-out-then-trickle.
      const evenChunks = (arr, max) => {
        const N = arr.length;
        if (!N) return [];
        const parts = Math.max(1, Math.ceil(N / max));
        const base = Math.floor(N / parts);
        const extras = N % parts;
        const out = [];
        let i = 0;
        for (let p = 0; p < parts; p++) {
          const size = base + (p < extras ? 1 : 0);
          out.push(arr.slice(i, i + size));
          i += size;
        }
        return out;
      };

      let rebuilt;
      if (method === 'byState' || method === 'bySinger') {
        // Bucket-then-chunk-INSIDE-bucket (Bill 2026-07-11): no chunk can
        // span two buckets. Each chunk's title is the bucket label + a
        // counter suffix so titles honestly reflect contents.
        const getLabel = method === 'byState' ? stateOf : singerOf;
        const bucketOrder = (method === 'byState')
          ? ['InTheCan', 'InRehearsal', 'TBD', 'unstated']
          : ['Bill', 'Dan', 'Matt', 'JD', 'Joanna', 'Mark', 'Unassigned'];
        // Group songs by their bucket label, keeping encounter order within
        // each bucket (byLex-style secondary sort by title for stability).
        const buckets = new Map();
        for (const s of allSongs) {
          const lbl = getLabel(s);
          if (!buckets.has(lbl)) buckets.set(lbl, []);
          buckets.get(lbl).push(s);
        }
        for (const arr of buckets.values()) {
          arr.sort((a, b) => titleOf(a).toLowerCase().localeCompare(titleOf(b).toLowerCase()));
        }
        // Emit buckets in the canonical order, then any unknown labels
        // alphabetically at the end.
        const remaining = new Set(buckets.keys());
        const orderedLabels = [];
        for (const k of bucketOrder) if (buckets.has(k)) { orderedLabels.push(k); remaining.delete(k); }
        for (const k of [...remaining].sort()) orderedLabels.push(k);
        rebuilt = [];
        for (const lbl of orderedLabels) {
          const chunks = evenChunks(buckets.get(lbl), MAX_SPLIT_SONGS);
          chunks.forEach((chunk, idx) => {
            const title = idx === 0 ? lbl : `${lbl}${idx + 1}`;
            rebuilt.push({ title, songs: chunk });
          });
        }
      } else if (method === 'byTempo') {
        // BPM ascending — 0 (unknown) sinks to the top so operator sees
        // the missing-metadata songs before the tempo curve begins.
        const ordered = allSongs.slice().sort((a, b) => bpmOf(a) - bpmOf(b));
        rebuilt = evenChunks(ordered, MAX_SPLIT_SONGS).map(chunk => {
          const bpms = chunk.map(bpmOf);
          const min = Math.min(...bpms), max = Math.max(...bpms);
          const title = (min === max)
            ? `${min}bpm`
            : (min === 0 ? `≤${max}bpm` : `${min}-${max}bpm`);
          return { title, songs: chunk };
        });
      } else {
        // byLex — alphabetize + even-split, name by first-letter range.
        const ordered = allSongs.slice().sort((a, b) => titleOf(a).toLowerCase().localeCompare(titleOf(b).toLowerCase()));
        rebuilt = evenChunks(ordered, MAX_SPLIT_SONGS).map(chunk => {
          const first = titleOf(chunk[0]).toUpperCase().charAt(0) || 'A';
          const last  = titleOf(chunk[chunk.length - 1]).toUpperCase().charAt(0) || 'Z';
          const title = (first === last) ? first : `${first}-${last}`;
          return { title, songs: chunk };
        });
      }

      activeGig.setlists = rebuilt;
      renderGigSidebar();
      scheduleGigSave();
      if (typeof showToast === 'function') showToast(`Rearranged into ${rebuilt.length} setlist${rebuilt.length === 1 ? '' : 's'} by ${method}.`);
    });
  });

  refreshGigList().then(initialSlug => {
    // Fall back to whatever the picker landed on if refreshGigList didn't
    // return a slug — e.g. the live fetch failed but the warm cache painted
    // options. Without this, the sidebar stays empty on boot when only the
    // cache succeeded.
    const picker = document.getElementById('gig-picker');
    const slugToLoad = initialSlug || (picker && picker.value) || null;
    if (slugToLoad) loadActiveGig(slugToLoad);
    else renderGigSidebar();
  });
}

// Synthetic gig slugs. The portal exposes two virtual gigs that aggregate
// standalone setlists (files in SETLISTS/ that don't belong to any real gig
// in GIGS/):
//   __youtube_sync__   — origin: 'playlist'  → read-only, owned by
//                         setlist_sync.py
//   __manual_setlists__ — origin: 'manual'   → editable; songs added/removed
//                         through the sidebar persist via POST /api/setlists
// Real gigs (from GIGS/<slug>.json) appear in the picker AFTER both synthetic
// gigs.
const YOUTUBE_SYNC_GIG_SLUG    = '__youtube_sync__';
const MANUAL_SETLISTS_GIG_SLUG = '__manual_setlists__';
const RECENTS_GIG_SLUG         = '__recents__';
const FAVORITES_GIG_SLUG       = '__favorites__';
// Fresh Stems (2026-07-24) — newly rendered songs that have never had
// levels saved (no 'init' in automation). Bill: "fresh stemmed song is a
// to-do list for setting levels." Songs graduate off the list (and lose
// their 🆕 pill in the library) the moment SAVE writes an init event.
const FRESH_GIG_SLUG           = '__fresh__';
let freshBases = new Set();    // bases currently on the to-do list (🆕 pill)
// Per-singer + RoundRobin pseudo-gigs. Each one is a single read-only setlist
// filtered from mergedLibrary by the library's singer field. RoundRobin alternates singers
// so any one of them gets to step away briefly without dead air.
const BILL_GIG_SLUG  = '__bill_songs__';
const MATT_GIG_SLUG  = '__matt_songs__';
const DAN_GIG_SLUG   = '__dan_songs__';
const JD_GIG_SLUG    = '__jd_songs__';
const ROUND_ROBIN_GIG_SLUG = '__round_robin__';
const PROTEST_GIG_SLUG     = '__protest_songs__';   // tag = 'protest'
// Top 20 by play_count (Bill 2026-10-19). Favorites = what you actually
// play, not just what you starred. Capped at 20 songs, resolved from
// mergedLibrary at load time so a fresh play count surfaces instantly.
const TOP20_GIG_SLUG       = '__top20__';
// Filter lists (Bill 2026-12-28): computed from the library each time, never saved or synced.
const UPBEAT_GIG_SLUG = '__upbeat__', INTHECAN_GIG_SLUG = '__inthecan__', REHEARSE_GIG_SLUG = '__rehearse__', TBD_GIG_SLUG = '__tbd__', LEAST_PLAYED_GIG_SLUG = '__least_played__';
const UPBEAT_MIN_BPM = 120, LEAST_PLAYED_N = 25;
const FILTER_GIGS = {
  [UPBEAT_GIG_SLUG]:       { title: 'Upbeat Songs',        test: v => (Number(v.originalBpm) || Number(v.practiceBpm) || 0) >= UPBEAT_MIN_BPM },
  [INTHECAN_GIG_SLUG]:     { title: 'InTheCan Songs',      test: v => songMark(v.folderName).g === 'A' },
  [REHEARSE_GIG_SLUG]:     { title: 'Rehearse Songs',      test: v => songMark(v.folderName).g === 'B' },
  [TBD_GIG_SLUG]:          { title: 'TBD Songs',           test: v => songMark(v.folderName).g === 'C' },
  [LEAST_PLAYED_GIG_SLUG]: { title: 'Least Played Songs',  test: () => true },
};
function filterGigRows(slug) {
  const f = FILTER_GIGS[slug];
  let rows = (Array.isArray(mergedLibrary) ? mergedLibrary : []).map(m => ({ m, v: m.variants.find(x => x.type === 'stems') })).filter(r => r.v && f.test(r.v));
  if (slug === LEAST_PLAYED_GIG_SLUG) {
    const t = (r) => r.v.last_played_at ? Date.parse(r.v.last_played_at) || 0 : 0;     // never played comes first
    rows.sort((a, b) => ((a.v.play_count | 0) - (b.v.play_count | 0)) || (t(a) - t(b)) || (a.m.title || '').localeCompare(b.m.title || ''));
    rows = rows.slice(0, LEAST_PLAYED_N);
  } else rows.sort((a, b) => (a.m.title || '').localeCompare(b.m.title || ''));
  return rows;
}
function loadFilterGig(slug) {
  const title = FILTER_GIGS[slug].title;
  const songs = filterGigRows(slug).map(r => ({ song_base: r.v.folderName, title: r.m.title, artist: r.m.artist }));
  return { slug, title, readOnly: true, synthetic: true, syntheticKind: 'filter', setlists: [{ title, songs, origin: 'filter' }] };
}
const SINGER_GIG_MAP = {
  [BILL_GIG_SLUG]: 'Bill',
  [MATT_GIG_SLUG]: 'Matt',
  [DAN_GIG_SLUG]:  'Dan',
  [JD_GIG_SLUG]:   'JD',
};
const SINGER_GIG_LETTER = { [BILL_GIG_SLUG]: 'B', [MATT_GIG_SLUG]: 'M', [DAN_GIG_SLUG]: 'D', [JD_GIG_SLUG]: 'J' };
const SYNTHETIC_GIG_SLUGS = new Set([
  YOUTUBE_SYNC_GIG_SLUG,
  MANUAL_SETLISTS_GIG_SLUG,
  RECENTS_GIG_SLUG,
  FAVORITES_GIG_SLUG,
  FRESH_GIG_SLUG,
  BILL_GIG_SLUG,
  MATT_GIG_SLUG,
  DAN_GIG_SLUG,
  JD_GIG_SLUG,
  ROUND_ROBIN_GIG_SLUG,
  PROTEST_GIG_SLUG,
  TOP20_GIG_SLUG,
  ...Object.keys(FILTER_GIGS),
]);

// localStorage warm-cache keys. We paint the sidebar from these before the
// server responds so the picker feels instant. Then we revalidate against
// /api/gigs and /api/setlists in the background and re-render if anything
// changed. Cached entries are tiny (one summary line per gig/setlist).
const GIGS_CACHE_KEY     = 'bt_gigs_summary_v1';
const SETLISTS_CACHE_KEY = 'bt_setlists_summary_v1';
const GIG_DETAIL_CACHE_PREFIX     = 'bt_gig_detail_v1_';
const SETLIST_DETAIL_CACHE_PREFIX = 'bt_setlist_detail_v1_';

function readCache(key) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : null; }
  catch (e) { return null; }
}
function writeCache(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
}

// Fetch /api/gigs and populate the picker. Returns the slug to load on init
// (last-used from localStorage if it still exists, else the most-recently-
// updated one, else null). ALSO prepends a synthetic "YouTube Sync" gig if
// any playlist-origin setlists exist in /api/setlists.
async function refreshGigList() {
  const picker = document.getElementById('gig-picker');
  // ── Warm-cache pass: paint immediately from localStorage so the sidebar
  // doesn't flash empty while the server reply lands. The cached lists are
  // just the summary rows /api/gigs and /api/setlists return, so painting
  // them is identical to painting the live response.
  const cachedGigs = readCache(GIGS_CACHE_KEY);
  const cachedSetlists = readCache(SETLISTS_CACHE_KEY) || [];
  if (cachedGigs || cachedSetlists.length) {
    paintGigPicker(
      cachedGigs || [],
      cachedSetlists.filter(s => s.origin === 'playlist'),
      cachedSetlists.filter(s => (s.origin || 'manual') === 'manual'),
    );
  }
  try {
    const [gigRes, setlistRes] = await Promise.all([
      fetch('/api/gigs').catch(() => null),
      fetch('/api/setlists').catch(() => null),
    ]);
    const gigData = gigRes ? await gigRes.json() : { gigs: [] };
    const setlistData = setlistRes ? await setlistRes.json() : { setlists: [] };
    const gigs = gigData.gigs || [];
    const allSetlists = setlistData.setlists || [];
    const playlistSetlists = allSetlists.filter(s => s.origin === 'playlist');
    const manualSetlists   = allSetlists.filter(s => (s.origin || 'manual') === 'manual');
    // Stash for the next page load.
    writeCache(GIGS_CACHE_KEY, gigs);
    writeCache(SETLISTS_CACHE_KEY, allSetlists);

    return paintGigPicker(gigs, playlistSetlists, manualSetlists);
  } catch (e) {
    if (!picker.options.length) picker.innerHTML = '<option value="">(error)</option>';
    return null;
  }
}

// Render the gig picker from gigs + playlist setlist summaries. Returns the
// slug that should be loaded as the initial active gig (last-used → first
// gig → null). Shared between the warm-cache pass and the live response.
function paintGigPicker(gigs, playlistSetlists, manualSetlists) {
  const picker = document.getElementById('gig-picker');
  const options = [];
  if (playlistSetlists.length) {
    options.push(
      `<option value="${YOUTUBE_SYNC_GIG_SLUG}">▶ YouTube Sync (${playlistSetlists.length})</option>`
    );
  }
  if (manualSetlists.length) {
    options.push(
      `<option value="${MANUAL_SETLISTS_GIG_SLUG}">✎ Manual Setlists (${manualSetlists.length})</option>`
    );
  }
  // Recents + Favorites pseudo-gigs — always offered. Songs you've loaded
  // recently land in Recents (cap 50); songs starred via the title-row
  // star button land in Favorites (cap 50).
  options.push(`<option value="${TOP20_GIG_SLUG}">🏆 Top 20 by Plays</option>`);
  options.push(`<option value="${RECENTS_GIG_SLUG}">⟲ Recents (last 50)</option>`);
  options.push(`<option value="${FAVORITES_GIG_SLUG}">★ Favorites</option>`);
  options.push(`<option value="${FRESH_GIG_SLUG}">🆕 Fresh Stems (levels to-do)</option>`);
  // Per-singer pseudo-gigs (Bill / Matt / Dan / JD) + RoundRobin alternation.
  // Counts come from mergedLibrary's stems variants when it's ready; before
  // the library lands we still offer the option so the picker is stable.
  const sgLabel = (who, slug) => {
    const n = Array.isArray(mergedLibrary) ? songsOfSinger(SINGER_GIG_LETTER[slug]).length : null;
    return `<option value="${slug}">🎤 ${who} Songs${n != null ? ' (' + n + ')' : ''}</option>`;
  };
  options.push(sgLabel('Bill', BILL_GIG_SLUG));
  options.push(sgLabel('Matt', MATT_GIG_SLUG));
  options.push(sgLabel('Dan',  DAN_GIG_SLUG));
  options.push(sgLabel('JD',   JD_GIG_SLUG));
  options.push(`<option value="${ROUND_ROBIN_GIG_SLUG}">🎙 RoundRobin (singer-alternated)</option>`);
  for (const g of gigs) {
    options.push(`<option value="${escapeHtml(g.slug)}">${escapeHtml(g.title)} (${g.setlist_count})</option>`);
  }
  picker.innerHTML = options.length
    ? options.join('')
    : '<option value="">— no gigs yet —</option>';

  // Mirror the picker contents into the Setlist Switcher radio grid
  // (Bill 2026-10-18). The grid is the primary navigator; the picker
  // stays below as a backup.
  try { renderSetlistSwitcher(gigs, manualSetlists, playlistSetlists); } catch (e) { console.warn('[switcher] render failed:', e); }

  let initial = null;
  try { initial = localStorage.getItem(GIG_ACTIVE_SLUG_KEY); } catch (e) {}
  const slugExists = (s) => {
    if (s === YOUTUBE_SYNC_GIG_SLUG)    return playlistSetlists.length > 0;
    if (s === MANUAL_SETLISTS_GIG_SLUG) return manualSetlists.length > 0;
    if (s === RECENTS_GIG_SLUG || s === FAVORITES_GIG_SLUG || s === TOP20_GIG_SLUG) return true;
    if (s in SINGER_GIG_MAP || s === ROUND_ROBIN_GIG_SLUG || s in FILTER_GIGS) return true;
    return gigs.some(g => g.slug === s);
  };
  if (initial && slugExists(initial)) {
    picker.value = initial;
  } else if (playlistSetlists.length) {
    picker.value = YOUTUBE_SYNC_GIG_SLUG;
    initial = YOUTUBE_SYNC_GIG_SLUG;
  } else if (manualSetlists.length) {
    picker.value = MANUAL_SETLISTS_GIG_SLUG;
    initial = MANUAL_SETLISTS_GIG_SLUG;
  } else if (gigs.length) {
    picker.value = gigs[0].slug;
    initial = gigs[0].slug;
  } else {
    initial = null;
  }
  return initial;
}

// Build a synthetic gig (YouTube Sync or Manual Setlists) by fetching each
// matching standalone setlist's full JSON and stitching them into a
// gig-shaped object the existing renderer can swallow.
//
// Args
//   wantOrigin: 'playlist' | 'manual'
//   readOnly:   true for YouTube Sync (owned by setlist_sync.py), false for Manual
async function loadSyntheticGig(slug, wantOrigin, readOnly, title) {
  let summaries = [];
  try {
    const r = await fetch('/api/setlists');
    const d = await r.json();
    summaries = (d.setlists || []).filter(s => (s.origin || 'manual') === wantOrigin);
  } catch (e) {
    return { slug, title, setlists: [], readOnly, synthetic: true, syntheticKind: wantOrigin };
  }
  const setlistObjs = await Promise.all(summaries.map(async (s) => {
    try {
      const r = await fetch(`/api/setlists/${encodeURIComponent(s.slug)}`);
      const d = await r.json();
      const obj = {
        title: d.title || s.title || s.slug,
        slug:  s.slug,
        songs: Array.isArray(d.songs) ? d.songs : [],
        origin: wantOrigin,
        source_url: s.source_url || d.source_url || null,
        synced_at:  s.synced_at  || d.synced_at  || null,
      };
      writeCache(SETLIST_DETAIL_CACHE_PREFIX + s.slug, obj);
      return obj;
    } catch (e) {
      return readCache(SETLIST_DETAIL_CACHE_PREFIX + s.slug) || null;
    }
  }));
  return {
    slug, title, readOnly, synthetic: true, syntheticKind: wantOrigin,
    setlists: setlistObjs.filter(Boolean),
  };
}

const loadYoutubeSyncGig    = () => loadSyntheticGig(YOUTUBE_SYNC_GIG_SLUG,    'playlist', true,  'YouTube Sync');
const loadManualSetlistsGig = () => loadSyntheticGig(MANUAL_SETLISTS_GIG_SLUG, 'manual',   false, 'Manual Setlists');

// Recents pseudo-gig: a single setlist whose songs are the last 50
// the user loaded. Read-only — the source of truth is /api/recents on
// the Performer; editing the songs in the sidebar here would be lost
// on the next page reload. Newest first.
async function loadRecentsGig() {
  let entries = [];
  try {
    const r = await fetch('/api/recents');
    if (r.ok) entries = (await r.json()).entries || [];
  } catch (e) {}
  const songs = entries.map(e => ({ song_base: e.base, title: '', at: e.at }));
  return {
    slug: RECENTS_GIG_SLUG, title: 'Recents (last 50)',
    readOnly: true, synthetic: true, syntheticKind: 'recents',
    setlists: [{ title: 'Recently played', songs, origin: 'recents' }],
  };
}

// Per-singer pseudo-gig builder. Filters mergedLibrary's stems variants by
// the library's singer field. Read-only — no SETLISTS file backs it.
function loadSingerGig(slug, who) {
  const songs = songsOfSinger(SINGER_GIG_LETTER[slug]).map(m => (
    { song_base: m.variants.find(x => x.type === 'stems').folderName, title: m.title, artist: m.artist }));
  songs.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  return {
    slug, title: `${who} Songs`,
    readOnly: true, synthetic: true, syntheticKind: 'singer',
    setlists: [{ title: `Lead: ${who}`, songs, origin: 'singer' }],
  };
}

// RoundRobin pseudo-gig: interleaves Bill/Matt/Dan/JD songs so any one of them
// can step away briefly without leaving dead air. Each singer's list is
// shuffled, then we round-robin through the queues until all are drained.
function loadRoundRobinGig() {
  const buckets = { Bill: [], Matt: [], Dan: [], JD: [] };
  if (Array.isArray(mergedLibrary)) {
    for (const m of mergedLibrary) {
      const v = m.variants.find(x => x.type === 'stems');
      if (!v) continue;
      const cap = SINGER_NAMES[songMark(v.folderName).s];
      if (cap && buckets[cap]) {
        buckets[cap].push({ song_base: v.folderName, title: m.title, artist: m.artist });
      }
    }
  }
  // Shuffle each bucket independently (Fisher-Yates).
  for (const k of Object.keys(buckets)) {
    const arr = buckets[k];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }
  const order = ['Bill', 'Matt', 'Dan', 'JD'];
  const songs = [];
  let any = true;
  while (any) {
    any = false;
    for (const who of order) {
      if (buckets[who].length) {
        songs.push(buckets[who].shift());
        any = true;
      }
    }
  }
  return {
    slug: ROUND_ROBIN_GIG_SLUG, title: 'RoundRobin',
    readOnly: true, synthetic: true, syntheticKind: 'round_robin',
    setlists: [{ title: 'Bill → Matt → Dan → JD …', songs, origin: 'round_robin' }],
  };
}

// Favorites pseudo-gig: every song with meta.favorite=true, newest-
// favorited first, capped at 50.
async function loadFavoritesGig() {
  let entries = [];
  try {
    const r = await fetch('/api/favorites');
    if (r.ok) entries = (await r.json()).entries || [];
  } catch (e) {}
  const songs = entries.map(e => ({ song_base: e.base, title: e.title || '', artist: e.artist || '' }));
  return {
    slug: FAVORITES_GIG_SLUG, title: 'Favorites',
    readOnly: true, synthetic: true, syntheticKind: 'favorites',
    setlists: [{ title: 'Starred songs', songs, origin: 'favorites' }],
  };
}

// Fresh Stems pseudo-gig — newly rendered songs with no saved init
// (levels never set), newest render first. Refreshes freshBases so the
// library rows' 🆕 pills repaint from the same fetch.
async function loadFreshGig() {
  let entries = [];
  try {
    const r = await fetch('/api/fresh');
    if (r.ok) entries = (await r.json()).entries || [];
  } catch (e) {}
  freshBases = new Set(entries.map(e => e.base));
  const songs = entries.map(e => ({ song_base: e.base, title: e.title || '', artist: e.artist || '' }));
  return {
    slug: FRESH_GIG_SLUG, title: 'Fresh Stems',
    readOnly: true, synthetic: true, syntheticKind: 'fresh',
    setlists: [{ title: 'Levels to-do — set levels, then SAVE', songs, origin: 'fresh' }],
  };
}

// Tag-based pseudo-gig — filter mergedLibrary by the named tag.
// Bill: "Protest Songs" template needs this. Adding any new tag-based
// template only requires registering a new slug + calling loadTagGig
// with the tag name in loadActiveGig's else-if chain.
function loadTagGig(slug, tagName, title) {
  const tagLower = String(tagName || '').toLowerCase();
  const matches = (mergedLibrary || []).filter(m => {
    const sv = m.variants && m.variants.find(v => v.type === 'stems');
    return sv && Array.isArray(sv.tags) && sv.tags.includes(tagLower);
  }).sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  const songs = matches.map(m => {
    const sv = m.variants && m.variants.find(v => v.type === 'stems');
    return { song_base: sv && sv.folderName, title: m.title || '', artist: m.artist || '' };
  });
  return {
    slug, title, readOnly: true, synthetic: true, syntheticKind: 'tag',
    setlists: [{ title, songs, origin: 'tag:' + tagLower }],
  };
}

// Top 20 pseudo-gig (Bill 2026-10-19). Sorts the library by play_count
// desc and keeps the first 20 songs. Read-only. A fresh play count
// surfaces on the next switcher click (loader runs each time).
function loadTop20Gig() {
  const withCounts = (mergedLibrary || []).map(m => {
    const sv = m.variants && m.variants.find(v => v.type === 'stems');
    const pc = (sv && sv.play_count) || m.play_count || 0;
    return { m, sv, pc: Number(pc) || 0 };
  }).filter(x => x.pc > 0 && x.sv && x.sv.folderName);
  withCounts.sort((a, b) => b.pc - a.pc || (a.m.title || '').localeCompare(b.m.title || ''));
  const top = withCounts.slice(0, 20);
  const songs = top.map(x => ({
    song_base: x.sv.folderName,
    title: `${x.m.title || ''}  ·  ${x.pc}×`,
    artist: x.m.artist || '',
  }));
  return {
    slug: TOP20_GIG_SLUG,
    title: 'Top 20 by Plays',
    readOnly: true,
    synthetic: true,
    syntheticKind: 'top20',
    setlists: [{ title: 'Top 20 by Plays', songs, origin: 'top20' }],
  };
}

// ── LoopList (Bill 2026-11-29) ─────────────────────────────────────────
// The most-looped sections as a bank of buttons in the sidebar (beneath the
// setlists, above Settings) for warm-ups. The server keeps a cycle count per
// song + section; a button opens its song at that section, starts playing and
// switches the LOOPER on.
// Order (Bill 2026-12-04: "sort the looplist not by cycles but by elapsed time played"): the time a loop has sounded,
// its whole trips round times its length, longest first. A short loop that went round many times no longer sits above a
// long one that was played for longer.
const loopPlayedSec = (l) => (+l.cycles || 0) * Math.max(0, l.endT - l.startT);
async function renderLoopBank() {
  const bank = document.getElementById('loop-bank');
  if (!bank) return;
  let loops = [];
  try {
    const r = await fetch('/api/looplist');
    if (r.ok) loops = (await r.json()).loops || [];
  } catch (e) {}
  loops = loops.filter(l => findMergedForBase(l.base)).sort((a, b) => loopPlayedSec(b) - loopPlayedSec(a)).slice(0, 20);      // Bill 2026-12-02: "I want 20 loops"
  prefetchSetlistStems(loops.map(l => l.base));      // a LoopList button then starts from memory
  bank.innerHTML = '<div class="switcher-separator" title="Click to roll the LoopList up or down"><span><i class="roll-caret">▾</i> LoopList</span></div>' +
    (loops.length ? '' : '<div class="loop-bank-empty">No loops counted yet. Switch the LOOPER on while a song plays.</div>');
  for (const l of loops) {
    const song = findMergedForBase(l.base).title || '';
    const sec = `${l.name || 'section'} ${formatTime(l.startT)}`;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'loop-bank-btn';
    b.dataset.base = l.base; b.dataset.startT = l.startT; b.dataset.endT = l.endT;      // paintLooperBorders finds the loop that is playing
    b.title = `${song}: ${sec}, played for ${formatTime(loopPlayedSec(l))} in all (${l.cycles}× round). Opens the song there, playing, with the LOOPER on.`;
    b.innerHTML = `<span class="loop-bank-song">${escapeHtml(song)}</span><span class="loop-bank-sec">${escapeHtml(sec)} · ${formatTime(loopPlayedSec(l))} played</span>`;
    b.addEventListener('click', () => loopListPlay(l));
    bank.appendChild(b);
  }
  paintLooperBorders();
}
// LOOPLIST FADES (Bill 2026-12-02): "Let's make the loop first play fade in over 1 second so to not be so abrupt from
// silence. When another loop is played while the first is running, cross fade - fade the currently playing one out and
// fade the new one in, if possible, without a seam of more than 1 second".
// One gain at the end of the mixer (loopFadeNode) does both. A LoopList click while something sounds fades it out in
// 0.35 s, then the new loop's song loads and, once its stems are running, fades in over 1 s. From silence it only fades
// in. The two loops do not sound together: one set of stem players holds one song at a time, so the "seam" is the short
// fade-out, the song change (0.15 to 0.5 s) and the fade-in. Whatever happens, the gain is back at 1 four seconds after
// the click, so a song that fails to start cannot leave the Performer silent.
let loopFadeNode = null, loopListToken = 0;
const LOOP_FADE_OUT = 0.35, LOOP_FADE_IN = 1.0;
function loopFadeTo(level, sec) {
  if (!loopFadeNode || !audioCtx) return;
  const g = loopFadeNode.gain, now = audioCtx.currentTime;
  try { g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(level, now + Math.max(0.005, sec)); } catch (e) { g.value = level; }
}
function loopListPlay(l) {
  const token = ++loopListToken;
  try { initAudioCtx(); } catch (e) {}
  const go = () => {
    if (token !== loopListToken) return;                    // another LoopList button was clicked meanwhile
    loopFadeTo(0, 0);                                        // the new loop starts from silence
    ensurePlayerVisible();
    loadSong(setlistPlayVariant(findMergedForBase(l.base)), { autoplay: true, resumeAt: loopSeekT(l) });
    armLooperWhenPlaying(l.base, l);
    const t0 = Date.now();
    const timer = setInterval(() => {
      if (token !== loopListToken) { clearInterval(timer); return; }
      const running = isPlaying && currentSong && currentSong.folderName === l.base
        && Object.values(audioElements).some(ae => ae && audioHasSrc(ae) && !ae.paused && ae.readyState >= 3 && ae.currentTime > 0);
      const other = currentSong && currentSong.folderName !== l.base && Date.now() - t0 > 400;      // you went to another song instead
      if (running || other || Date.now() - t0 > 4000) { clearInterval(timer); loopFadeTo(1, running ? LOOP_FADE_IN : 0.3); }
    }, 30);
  };
  if (isPlaying && loopFadeNode) { loopFadeTo(0, LOOP_FADE_OUT); setTimeout(go, LOOP_FADE_OUT * 1000 + 20); }
  else go();
}
// Where a LoopList button starts playing: just inside its section.
function loopSeekT(loop) { return Math.max(loop.markT, loop.startT) + 0.02; }
// A LoopList button was clicked: once its song is playing and its markers
// are in, switch the LOOPER on at that section.
let loopArmToken = 0;
async function armLooperWhenPlaying(base, loop) {
  const token = ++loopArmToken;
  await automationLoading;
  const t0 = Date.now();
  const timer = setInterval(() => {
    if (token !== loopArmToken || Date.now() - t0 > 15000) { clearInterval(timer); return; }
    if (_clickInProgress || !isPlaying || automationCurrentBase !== base) return;
    if (!window.songBeatGrid && Date.now() - t0 < 8000) return;   // the loop's edges lock to downbeats
    clearInterval(timer);
    const t = currentPlayheadSec();
    if (t < loopSeekT(loop) - 1 || t > loop.endT - 0.1) seekAllAudioTo(loopSeekT(loop));
    if (!sectionLooperActive) {
      // the dividers inside the stored loop are the sections it took in after the first
      setLooperExtra((automationSections || []).filter(x => x.t > loopSeekT(loop) + 1 && x.t < loop.endT - 1).length);
      toggleSectionLooper();
    }
  }, 50);
}
// THE DRUM SPIRAL IN THE PLAYER (Bill 2026-12-04): "the loop that is playing forces the browser to the song and the loop playing
// in the song in the visualizer. so I could go up and unmute or add solo the bass line, it would fit because all instruments
// share the same timeline". The song loads in the player, the LOOPER takes t..t1 (the spiral's four bars), and every strip but
// Drums is muted: the meters, the visualizer and the strips' buttons all work, and a strip unmuted joins in time. The mutes
// are the LOOPER's, not the song's: they go back when the LOOPER goes off (song-mix.js). Resolves true once it is looping.
async function spiralPlayerLoop(base, t, t1) {
  const token = ++loopArmToken;
  try { initAudioCtx(); } catch (e) {}
  const m = findMergedForBase(base); if (!m) return false;
  try { ensurePlayerVisible(); } catch (e) {}
  if (sectionLooperActive) toggleSectionLooper();                    // off: the strips come back as the song has them
  // Only the Drums strip may ever sound (Bill 2026-12-04: "i heard other stems creeping in just before playing"):
  // the other strips are muted BEFORE the song plays, so a song that has to load loads paused, is muted, then plays.
  // The mute snapshot belongs to ONE song: a walk that crosses songs re-snapshots after the new song's own
  // mix has applied, so Stop always restores the mutes of the song that is actually loaded (bug 4, 2026-12-16).
  const snapMutes = () => { if (!window.spiralSavedMutes || window.spiralSavedMutes.base !== base) window.spiralSavedMutes = { base, muted: Object.assign({}, mixerState.muted) }; };
  const click = (id) => { const b = document.getElementById(id); if (b) b.click(); };
  const soloOnlyDrums = () => { for (const chan of CHANNELS) { if (chan === 'drums') { if (mixerState.muted.drums) click('mute-drums'); } else if (!mixerState.muted[chan]) click('mute-' + chan); } };
  const same = currentSong && currentSong.folderName === base;
  if (same) { snapMutes(); soloOnlyDrums(); if (isPlaying) seekAllAudioTo(t + 0.02); else { seekAllAudioTo(t + 0.02); await togglePlayPause(); } }
  else {
    loadSong(setlistPlayVariant(m), { autoplay: false, resumeAt: t + 0.02 });
    const tl = Date.now();
    while (!(currentSong && currentSong.folderName === base && document.getElementById('mute-bass') && !_clickInProgress)) {
      if (token !== loopArmToken || Date.now() - tl > 15000) return false;
      await new Promise(r => setTimeout(r, 50));
    }
    await automationLoading;
    if (token !== loopArmToken) return false;
    snapMutes();
    soloOnlyDrums();
    if (!isPlaying) await togglePlayPause();
  }
  const t0 = Date.now();
  for (;;) {
    if (token !== loopArmToken) return false;                        // another arc, or another LoopList button, took over
    if (Date.now() - t0 > 15000) return false;
    if (!_clickInProgress && isPlaying && automationCurrentBase === base && (window.songBeatGrid || Date.now() - t0 > 8000)) break;
    await new Promise(r => setTimeout(r, 50));
  }
  const at = currentPlayheadSec();
  if (at < t - 1 || at > t1 - 0.1) seekAllAudioTo(t + 0.02);
  toggleSectionLooper({ startT: t, endT: t1, color: null, firstIdx: 0, sections: 1 });
  if (!sectionLooperActive) return false;
  soloOnlyDrums();
  return true;
}
// The spiral's Stop: the LOOPER off (the strips come back) and the song paused.
async function spiralPlayerStop() {
  loopArmToken++;
  if (sectionLooperActive) toggleSectionLooper();
  const sv = window.spiralSavedMutes; window.spiralSavedMutes = null;
  if (sv && currentSong && currentSong.folderName === sv.base) for (const chan of CHANNELS) { if (!!mixerState.muted[chan] !== !!sv.muted[chan]) { const bt = document.getElementById('mute-' + chan); if (bt) bt.click(); } }
  if (isPlaying) { try { await togglePlayPause(); } catch (e) {} }
}
// Each whole trip round the LOOPER's section is counted for the LoopList.
function noteLoopCycles(n) {
  const r = sectionLooperRange;
  if (!r || !automationCurrentBase) return;
  fetch('/api/looplist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      base: automationCurrentBase, startT: r.startT, endT: r.endT, markT: r.origStartT,
      name: (SECTION_COLORS[r.color]?.name || 'section') + (r.sections > 1 ? ' +' + (r.sections - 1) : ''), bars: r.bars || null, cycles: n,
    }),
  }).then(renderLoopBank).catch(() => {});
}

// ── Setlist Switcher (Bill 2026-10-18) ─────────────────────────────────
// Flat radio-button grid at the top of the sidebar. Each button loads a
// setlist directly; no gig-first navigation. v1 ships one button per
// pseudo-gig, one per standalone setlist (SETLISTS/*.json), and one per
// real gig. Real multi-setlist gigs still expose their sub-setlists in
// the stack below the switcher — a later pass will split them into
// per-setlist buttons here once the lazy fetch is in place.
// Previous gigs (Bill 2026-12-28): one flat list of every set, named <gig>-<MM-DD>-set<N> (or -encore).
const GIG_SET_NAME = /-(set\d+|encore)$/i;
function isGigSetName(name) { return GIG_SET_NAME.test(String(name || '')); }
// Gig order = the order of the tabs in the "New Mitchell Park Song List" sheet, which runs newest first (Bill 2026-12-28).
// Gigs not listed here go last, A-Z. Within a gig: set1, set2, ... then encore.
const PREV_GIG_ORDER = ['tesla-2-hour', 'OPPCTR', 'ALPR', 'LSA-JSG', 'flock', 'MayDay', 'EDR', 'MV', 'NK3'];
function prevGigSortKey(name) {
  const s = String(name || ''), m = s.match(/^(.*?)(?:-\d\d-\d\d)?-(set(\d+)|encore)$/i);
  const gig = m ? m[1] : s, i = PREV_GIG_ORDER.findIndex(g => g.toLowerCase() === gig.toLowerCase());
  return [i < 0 ? PREV_GIG_ORDER.length : i, gig.toLowerCase(), m && m[3] ? +m[3] : 99];
}
function previousGigSets(manualSetlists) {
  return (manualSetlists || []).filter(sl => isGigSetName(sl.title || sl.slug)).sort((a, b) => {
    const x = prevGigSortKey(a.title || a.slug), y = prevGigSortKey(b.title || b.slug);
    return (x[0] - y[0]) || x[1].localeCompare(y[1]) || (x[2] - y[2]);
  });
}
let _switcherWired = false;
function renderSetlistSwitcher(gigs, manualSetlists, playlistSetlists) {
  const grid = document.getElementById('switcher-radio-grid');
  if (!grid) return;
  wireSwitcherOnce();

  // System-curated pseudo-gig pills. Singer buckets are "<Name> Songs"
  // per Bill 2026-10-19. These sit BELOW the user-created manual
  // setlists, in a separator-marked band.
  const PSEUDO = [
    { slug: TOP20_GIG_SLUG,           label: '🏆 Top 20',     kind: 'pseudo' },
    { slug: FAVORITES_GIG_SLUG,       label: '★ Favorites',   kind: 'pseudo' },
    { slug: RECENTS_GIG_SLUG,         label: '⟲ Recents',     kind: 'pseudo' },
    { slug: FRESH_GIG_SLUG,           label: '🆕 Fresh',       kind: 'pseudo' },
    { slug: BILL_GIG_SLUG,            label: 'Bill Songs',    kind: 'pseudo' },
    { slug: MATT_GIG_SLUG,            label: 'Matt Songs',    kind: 'pseudo' },
    { slug: DAN_GIG_SLUG,             label: 'Dan Songs',     kind: 'pseudo' },
    { slug: JD_GIG_SLUG,              label: 'JD Songs',      kind: 'pseudo' },
    { slug: ROUND_ROBIN_GIG_SLUG,     label: '⇄ RoundRobin',  kind: 'pseudo' },
    { slug: PROTEST_GIG_SLUG,         label: '✊ Protest',     kind: 'pseudo' },
    { slug: UPBEAT_GIG_SLUG,          label: 'Upbeat Songs',  kind: 'pseudo' },
    { slug: INTHECAN_GIG_SLUG,        label: 'InTheCan Songs', kind: 'pseudo' },
    { slug: REHEARSE_GIG_SLUG,        label: 'Rehearse Songs', kind: 'pseudo' },
    { slug: TBD_GIG_SLUG,             label: 'TBD Songs',     kind: 'pseudo' },
    { slug: LEAST_PLAYED_GIG_SLUG,    label: 'Least Played',  kind: 'pseudo' },
  ];
  if (Array.isArray(playlistSetlists) && playlistSetlists.length) {
    PSEUDO.push({ slug: YOUTUBE_SYNC_GIG_SLUG, label: `▶ YT Sync (${playlistSetlists.length})`, kind: 'pseudo' });
  }

  // The user's own setlists are in the drop-down under the grid (Bill
  // 2026-11-28), not buttons here; picking one lists it in the sidebar.
  const pick = document.getElementById('switcher-setlist-pick');
  if (pick) {
    pick.innerHTML = '<option value="">Select a setlist…</option>' +
      (manualSetlists || []).filter(sl => !isGigSetName(sl.title || sl.slug)).map(sl => `<option value="${escapeHtml(sl.slug)}">${escapeHtml(sl.title || sl.slug)}</option>`).join('') +
      '<option value="__new__">＋ New setlist…</option>';
  }
  // Pull-down of every list, and one of the gigs (Bill 2026-12-28): pick one to load it below.
  const pp = document.getElementById('switcher-pseudo-pick');
  if (pp) {
    const cnt = (b) => b.slug in SINGER_GIG_LETTER ? ' (' + songsOfSinger(SINGER_GIG_LETTER[b.slug]).length + ')'
      : (b.slug in FILTER_GIGS && Array.isArray(mergedLibrary)) ? ' (' + filterGigRows(b.slug).length + ')' : '';
    pp.innerHTML = '<option value="">Song lists…</option>' + PSEUDO.map(b => `<option value="${escapeHtml(b.slug)}">${escapeHtml(b.label)}${cnt(b)}</option>`).join('');
  }
  const gp = document.getElementById('switcher-gig-pick');
  if (gp) gp.innerHTML = '<option value="">Previous gigs…</option>' + previousGigSets(manualSetlists).map(sl => `<option value="${escapeHtml(sl.slug)}">${escapeHtml(sl.title || sl.slug)}${sl.count ? ' (' + sl.count + ')' : ''}</option>`).join('');
  const all = [{ kind: 'separator' }, ...PSEUDO];
  const activeSlug = (activeGig && activeGig.slug) || null;

  grid.innerHTML = '';
  for (const b of all) {
    if (b.kind === 'separator') {
      const sep = document.createElement('div');
      sep.className = 'switcher-separator';
      sep.innerHTML = '<span><i class="roll-caret">▾</i> System setlists</span>';
      sep.title = 'Click to roll the system setlists up or down';
      grid.appendChild(sep);
      continue;
    }
    // Wrapper for geometric consistency; no delete overlay here any more
    // (Bill 2026-10-19 moved delete into the setlist detail panel below
    // so clicking a pill cannot accidentally trigger a destructive op).
    const cell = document.createElement('div');
    cell.className = 'switcher-cell';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'switcher-radio-btn';
    btn.dataset.slug = b.slug;
    btn.textContent = b.label;
    btn.title = b.label;
    if (b.slug in SINGER_GIG_LETTER) {
      const n = songsOfSinger(SINGER_GIG_LETTER[b.slug]).length;
      btn.insertAdjacentHTML('beforeend', ` <span class="switcher-count">(${n})</span>`);
      btn.classList.add('has-count');
      btn.title = `${b.label} (${n})`;
    }
    btn.setAttribute('role', 'radio');
    const isActive = b.slug === activeSlug;
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
    if (isActive) btn.classList.add('active');
    cell.appendChild(btn);

    btn.addEventListener('click', async () => {
      try {
        await loadActiveGig(b.slug);
        try {
          const picker = document.getElementById('gig-picker');
          if (picker) picker.value = b.slug;
        } catch (e) {}
        try { renderSetlistSwitcher(gigs, manualSetlists, playlistSetlists); } catch (e) {}
      } catch (e) { console.warn('[switcher] click failed:', e); }
    });
    grid.appendChild(cell);
  }
}

// ROLL UP (Bill 2026-12-10): System Setlists, the LoopList and Curation roll up and down like a setlist. They start rolled
// up every time the page opens (the setlist is the one that starts unrolled); a click opens one for the session.
function wireRollUp(el) {
  if (!el || el.dataset.rollWired) return;
  el.dataset.rollWired = '1';
  el.dataset.rolled = 'true';
  el.addEventListener('click', (e) => {
    if (!e.target.closest('.switcher-separator')) return;
    el.dataset.rolled = el.dataset.rolled === 'true' ? 'false' : 'true';
  });
}
function wireSwitcherOnce() {
  if (_switcherWired) return;
  _switcherWired = true;
  wireRollUp(document.getElementById('switcher-radio-grid'));
  wireRollUp(document.getElementById('loop-bank'));
  wireRollUp(document.getElementById('curation-bank'));

  // The sidebar search box left with the Curation panel rework (2026-12-10);
  // its wiring went with it (bug 7, 2026-12-16). The library search box at
  // the top is the one search; playOnlySearchMatch still serves its Return.

  for (const id of ['switcher-pseudo-pick', 'switcher-gig-pick']) {
    const sel = document.getElementById(id);
    if (sel) sel.addEventListener('change', async () => {
      const v = sel.value;
      sel.value = '';
      if (!v) return;
      try { if (id === 'switcher-gig-pick') await showUserSetlist(v); else { await loadActiveGig(v); repaintGigPickerFromCache(); } } catch (e) { console.warn('[switcher] pick failed:', e); }
    });
  }
  // Drop-down of the user's own setlists: pick one to list it below, or
  // "New setlist…" to name and create one.
  const pick = document.getElementById('switcher-setlist-pick');
  if (pick) pick.addEventListener('change', () => {
    const v = pick.value;
    pick.value = '';
    if (v === '__new__') createUserSetlist();
    else if (v) showUserSetlist(v);
  });
}

// List one of the user's own setlists in the sidebar and make it the active
// one (where adds land). It goes to the top of the three bars; the oldest
// of the three drops out of view (it is not deleted).
async function showUserSetlist(slug) {
  if (!activeGig || activeGig.slug !== MANUAL_SETLISTS_GIG_SLUG) await loadActiveGig(MANUAL_SETLISTS_GIG_SLUG);
  const idx = (activeGig && Array.isArray(activeGig.setlists)) ? activeGig.setlists.findIndex(sl => sl.slug === slug) : -1;
  if (idx < 0) { showToast('That setlist is not there any more'); return; }
  activeSetlistIdx = idx;
  rememberSetlistIdx(MANUAL_SETLISTS_GIG_SLUG, idx);
  shownSetlistSlugs = [slug, ...shownSetlistSlugs.filter(x => x !== slug)];
  renderGigSidebar();
  repaintGigPickerFromCache();   // the built-in button that was lit goes dark
}

// "New setlist…": ask for a name, POST /api/setlists as a new standalone
// setlist, then list it.
async function createUserSetlist() {
  const typed = prompt('Name the new setlist:');
  const raw = (typed || '').trim();
  if (!raw) return;
  const slug = raw.replace(/\s+/g, '_').replace(/[^A-Za-z0-9_-]/g, '').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!slug) { alert('Pick a name with at least one letter or number.'); return; }
  try {
    const res = await fetch('/api/setlists', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug, title: raw, origin: 'manual', songs: [], create: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { alert(`Create failed: ${data.error || res.statusText}`); return; }
    await refreshGigList();
    await loadActiveGig(MANUAL_SETLISTS_GIG_SLUG);
    await showUserSetlist(data.slug || slug);
  } catch (e) { alert('Create failed: ' + e.message); }
}

async function loadActiveGig(slug) {
  if (!slug) { activeGig = null; renderGigSidebar(); return; }
  // Synthetic gigs (YouTube Sync, Manual Setlists) — built client-side from
  // the SETLISTS/ folder. They live in JS only; no GIGS/<slug>.json.
  if (SYNTHETIC_GIG_SLUGS.has(slug)) {
    try {
      if (slug === YOUTUBE_SYNC_GIG_SLUG) {
        activeGig = await loadYoutubeSyncGig();
      } else if (slug === MANUAL_SETLISTS_GIG_SLUG) {
        activeGig = await loadManualSetlistsGig();
      } else if (slug === RECENTS_GIG_SLUG) {
        activeGig = await loadRecentsGig();
      } else if (slug === FAVORITES_GIG_SLUG) {
        activeGig = await loadFavoritesGig();
      } else if (slug === FRESH_GIG_SLUG) {
        activeGig = await loadFreshGig();
      } else if (slug in SINGER_GIG_MAP) {
        activeGig = loadSingerGig(slug, SINGER_GIG_MAP[slug]);
      } else if (slug === ROUND_ROBIN_GIG_SLUG) {
        activeGig = loadRoundRobinGig();
      } else if (slug === PROTEST_GIG_SLUG) {
        activeGig = loadTagGig(PROTEST_GIG_SLUG, 'protest', 'Protest Songs');
      } else if (slug === TOP20_GIG_SLUG) {
        activeGig = loadTop20Gig();
      } else if (slug in FILTER_GIGS) {
        activeGig = loadFilterGig(slug);
      }
      // Task #126: normalize slug → song_base for every synthetic gig
      // too. Playlist-origin setlists come from mpb_sync.py so they
      // still write "slug".
      activeGig = normalizeGigSongBases(activeGig);
      if (!Array.isArray(activeGig.setlists) || !activeGig.setlists.length) {
        const placeholderTitle =
          slug === YOUTUBE_SYNC_GIG_SLUG    ? '(no playlist setlists yet)' :
          slug === MANUAL_SETLISTS_GIG_SLUG ? '(no setlists yet — choose New setlist… in the menu above)' :
          slug === RECENTS_GIG_SLUG         ? '(no recently played songs yet)' :
          slug === FAVORITES_GIG_SLUG       ? '(no favorites yet — click ★ next to a song to add)' :
          slug === FRESH_GIG_SLUG           ? '(no fresh stems — every song has saved levels 🎉)' :
          (slug in SINGER_GIG_MAP)          ? `(no ${SINGER_GIG_MAP[slug]} songs yet — set Singer in the library row)` :
          slug === ROUND_ROBIN_GIG_SLUG     ? '(no singer-tagged songs yet — set Singer in the library rows)' :
          slug === PROTEST_GIG_SLUG         ? '(no songs tagged "protest" yet — set tags via ⋯ menu on a library row)' :
          slug === TOP20_GIG_SLUG           ? '(no songs with a play count yet — press Play on a song to start the count)' :
          (slug in FILTER_GIGS)             ? '(no songs match yet — set the Grade in the library row)' :
                                              '(empty)';
        activeGig.setlists = [{ title: placeholderTitle, songs: [] }];
      }
      // Restore the previously-active setlist for THIS gig if we remember one.
      const savedIdxSyn = savedSetlistIdxFor(slug);
      if (savedIdxSyn !== null && savedIdxSyn < activeGig.setlists.length) {
        activeSetlistIdx = savedIdxSyn;
      }
      activeSetlistIdx = Math.min(activeSetlistIdx, activeGig.setlists.length - 1);
      // The setlist starts unrolled (Bill 2026-12-10), the user's own ones too.
      openSetlistIdxs = new Set([activeSetlistIdx]);
      try { localStorage.setItem(GIG_ACTIVE_SLUG_KEY, slug); } catch (e) {}
      renderGigSidebar();
      // Cache-first contract: kick off the stem prefetcher on EVERY gig
      // load (not just gig-mode). The fast no-op path inside ensureSongStemsCached
      // makes this cheap if a song is already cached.
      precacheActiveGig();
    } catch (e) {
      console.warn('[synthetic-gig] failed to build', slug, e);
      activeGig = null;
      renderGigSidebar();
    }
    return;
  }
  // Warm-cache pass: if we have the full gig from last session, paint it
  // first. Then the live fetch replaces the data — usually it matches and
  // re-render is a no-op visually.
  const cachedGig = readCache(GIG_DETAIL_CACHE_PREFIX + slug);
  if (cachedGig) {
    activeGig = normalizeGigSongBases(cachedGig);
    if (!Array.isArray(activeGig.setlists) || !activeGig.setlists.length) {
      activeGig.setlists = [{ title: 'Set 1', songs: [] }];
    }
    // Restore this gig's remembered setlist (2026-08-18) — the old code
    // reset to setlist 0 on every load, so browser launch always showed
    // Set 1 no matter what was on screen last time.
    const savedIdxWarm = savedSetlistIdxFor(slug);
    if (savedIdxWarm !== null && savedIdxWarm < activeGig.setlists.length) activeSetlistIdx = savedIdxWarm;
    activeSetlistIdx = Math.min(activeSetlistIdx, activeGig.setlists.length - 1);
    openSetlistIdxs = new Set([activeSetlistIdx]);
    renderGigSidebar();
  }
  try {
    const res = await fetch(`/api/gigs/${encodeURIComponent(slug)}`);
    if (!res.ok) throw new Error((await res.json()).error || 'load failed');
    activeGig = normalizeGigSongBases(await res.json());
    if (!Array.isArray(activeGig.setlists) || !activeGig.setlists.length) {
      activeGig.setlists = [{ title: 'Set 1', songs: [] }];
    }
    const savedIdxLive = savedSetlistIdxFor(slug);
    if (savedIdxLive !== null && savedIdxLive < activeGig.setlists.length) activeSetlistIdx = savedIdxLive;
    activeSetlistIdx = Math.min(activeSetlistIdx, activeGig.setlists.length - 1);
    // Expand the remembered setlist; collapse the rest.
    openSetlistIdxs = new Set([activeSetlistIdx]);
    try { localStorage.setItem(GIG_ACTIVE_SLUG_KEY, slug); } catch (e) {}
    writeCache(GIG_DETAIL_CACHE_PREFIX + slug, activeGig);
    renderGigSidebar();
    if (document.body.classList.contains('gig-mode')) {
      precacheActiveGig();
    }
  } catch (e) {
    if (!cachedGig) {
      alert(`Couldn't load gig: ${e.message}`);
      activeGig = null;
      renderGigSidebar();
    }
  }
}

function precacheActiveGig() {
  if (!activeGig) return;
  // CLIENT-SIDE prefetch: walk every song in every setlist and queue its
  // stems into stemCache. This is the cache-first contract — by the time
  // the operator clicks a song, the Blob URLs are already in memory.
  // Non-blocking; queue concurrency = 2 (see STEM_PREFETCH_CONCURRENCY).
  try {
    const songBases = [];
    for (const sl of activeGig.setlists || []) {
      for (const song of sl.songs || []) {
        const base = song.folderName || song.base || (song.variants && song.variants[0] && song.variants[0].folderName);
        if (base && !songBases.includes(base)) songBases.push(base);
      }
    }
    if (songBases.length) {
      showToast(`Caching ${songBases.length} song${songBases.length === 1 ? '' : 's'} for "${activeGig.title || activeGig.slug}"…`, 2500);
      prefetchSetlistStems(songBases);
    }
  } catch (e) { console.warn('[client prefetch] gig walk failed:', e); }
  // Server-side precache (writes stems into ~/.bt-cache so future browser
  // sessions also have them). Synthetic gigs fall back to per-setlist.
  if (!activeGig.slug) return;
  if (activeGig.synthetic) {
    for (const sl of activeGig.setlists || []) {
      if (sl.slug) {
        fetch(`/api/precache/setlist/${encodeURIComponent(sl.slug)}`, { method: 'POST' })
          .catch(() => {});
      }
    }
    return;
  }
  fetch(`/api/precache/gig/${encodeURIComponent(activeGig.slug)}`, { method: 'POST' })
    .then(r => r.json())
    .then(d => console.log(`[gig precache] ${activeGig.slug}: queued ${d.songs} songs`))
    .catch(err => console.warn('[gig precache] failed to start:', err.message));
}

// ── Sequential setlist playback ───────────────────────────────────────────
// Press ▶ on a setlist → load + play song 0, advance to next on song-end,
// loop until ⏹ or end of setlist. ⏭/⏮ skip without waiting. The player
// area stays visible the whole time so the stem mixer is reachable.

// Choose a variant for setlist playback. Prefer STEMS so the mixer comes
// Used to hard-default to STEMS when present; now defers to whatever the
// user last picked (preferredPlayVariant reads bt_last_variant_code from
// localStorage). So if you're playing the setlist in -V-G mode, the next
// song auto-advances in -V-G; if you switched to STEMS, the next stays
// in STEMS.
function setlistPlayVariant(merged) {
  return preferredPlayVariant(merged);
}

function findMergedForBase(base) {
  return mergedLibrary.find(m => {
    const sv = m.variants.find(v => v.type === 'stems');
    return sv && sv.folderName === base;
  });
}

function ensurePlayerVisible() {
  const sect = els.playerHeroSection;
  if (sect && sect.classList.contains('player-collapsed') && els.btnCollapsePlayer) {
    els.btnCollapsePlayer.click();
  }
}

function playGigSetlistFromStart(setlistIdx) {
  if (!activeGig || !activeGig.setlists[setlistIdx]) return;
  if (!activeGig.setlists[setlistIdx].songs.length) {
    alert('That setlist is empty.');
    return;
  }
  gigPlayingSetlistIdx = setlistIdx;
  gigPlayingSongIdx = -1;
  // Playing this setlist makes it the active one in the sidebar, and we
  // ensure it's expanded so the user can watch the song-row highlight move.
  activeSetlistIdx = setlistIdx;
  openSetlistIdxs.add(setlistIdx);
  ensurePlayerVisible();
  advanceGigSetlistPlayback();
}

// SETLIST AUTOPLAY (Bill 2026-12-10): when a song ends, the next one in the setlist is loaded and, with autoplay on,
// started. With it off the next song is only loaded and waits for Play. A click on a row, the transport buttons and
// the first Play always start the song; the box governs the automatic move at the end of a song.
const SETLIST_AUTOPLAY_KEY = 'simpleStem.setlistAutoplay';
let setlistAutoplay = (() => { try { return localStorage.getItem(SETLIST_AUTOPLAY_KEY) !== '0'; } catch (e) { return true; } })();
function advanceGigSetlistPlayback(opts) {
  if (gigPlayingSetlistIdx == null) return;
  const sl = activeGig && activeGig.setlists[gigPlayingSetlistIdx];
  if (!sl) { stopGigSetlistPlayback(); return; }
  const nextIdx = gigPlayingSongIdx + 1;
  if (nextIdx >= sl.songs.length) {
    stopGigSetlistPlayback();
    return;
  }
  loadGigSetlistSong(gigPlayingSetlistIdx, nextIdx, { autoplay: (opts && opts.auto) ? setlistAutoplay : true });
}

function gigSetlistJump(setlistIdx, delta) {
  // Skip ⏭ / ⏮ in this same setlist. If nothing is currently playing, ⏭ starts
  // from song 0 and ⏮ does nothing.
  if (!activeGig || !activeGig.setlists[setlistIdx]) return;
  const sl = activeGig.setlists[setlistIdx];
  if (gigPlayingSetlistIdx !== setlistIdx) {
    if (delta > 0) playGigSetlistFromStart(setlistIdx);
    return;
  }
  const target = (gigPlayingSongIdx == null ? 0 : gigPlayingSongIdx) + delta;
  if (target < 0 || target >= sl.songs.length) return;
  loadGigSetlistSong(setlistIdx, target);
}

// ⏮ specifically — mirror the convention every media player uses: if more
// than a couple of seconds into the current song, restart THIS song. Only
// when near the beginning does it actually skip back to the prior song.
function gigSetlistPrev(setlistIdx) {
  const RESTART_THRESHOLD_SEC = 3;
  if (gigPlayingSetlistIdx === setlistIdx) {
    const livePos = (() => {
      for (const ch of CHANNELS) {
        const ae = audioElements[ch];
        if (ae && audioHasSrc(ae)) return ae.currentTime || 0;
      }
      return 0;
    })();
    if (livePos > RESTART_THRESHOLD_SEC) {
      Object.values(audioElements).forEach(el => {
        if (audioHasSrc(el)) { try { el.currentTime = 0; } catch (e) {} }
      });
      return;
    }
  }
  gigSetlistJump(setlistIdx, -1);
}

function loadGigSetlistSong(setlistIdx, songIdx, opts) {
  const sl = activeGig.setlists[setlistIdx];
  const entry = sl && sl.songs[songIdx];
  if (!entry) { stopGigSetlistPlayback(); return; }
  const merged = findMergedForBase(entry.song_base);
  if (!merged) {
    // Song not in library — skip ahead instead of stalling
    console.warn(`[setlist play] ${entry.song_base} not in library; skipping`);
    gigPlayingSongIdx = songIdx;
    advanceGigSetlistPlayback();
    return;
  }
  gigPlayingSetlistIdx = setlistIdx;
  gigPlayingSongIdx = songIdx;
  activeSetlistIdx = setlistIdx;   // selecting from a setlist updates active
  // Remember which setlist + song was last loaded so the next app start
  // can resume here. Stored alongside the active-gig slug.
  try {
    rememberSetlistIdx(activeGig && activeGig.slug, setlistIdx);
    localStorage.setItem(LAST_SONG_BASE_KEY, entry.song_base);
  } catch (e) {}
  ensurePlayerVisible();
  loadSong(setlistPlayVariant(merged), { autoplay: !(opts && opts.autoplay === false) });
  renderGigSidebar();
}

function stopGigSetlistPlayback() {
  gigPlayingSetlistIdx = null;
  gigPlayingSongIdx = null;
  stopAudio();
  renderGigSidebar();
}

// + Gig button now opens a template picker instead of prompting for
// a name. Bill: "I want giglists to be dynamic and minimal — pick from
// templates instead of authoring static lists." Each template is a
// pseudo-gig slug; selecting one loads it as the active gig view.
function openGigTemplatePicker() {
  // Tear down any existing dialog so re-clicking just re-opens.
  const existing = document.getElementById('simpleStem-gig-template-picker');
  if (existing) { existing.remove(); return; }

  const TEMPLATES = [
    { slug: FAVORITES_GIG_SLUG, label: '★ Favorites',          hint: 'every song with favorite = true (★ on the library row)' },
    { slug: BILL_GIG_SLUG,      label: 'Bill Songs',            hint: 'Singer = B' },
    { slug: MATT_GIG_SLUG,      label: 'Matt Songs',            hint: 'Singer = M' },
    { slug: DAN_GIG_SLUG,       label: 'Dan Songs',             hint: 'Singer = D' },
    { slug: JD_GIG_SLUG,        label: 'JD Songs',              hint: 'Singer = J' },
    { slug: ROUND_ROBIN_GIG_SLUG, label: '🎙 Round Robin',     hint: 'singers alternate so nobody bears the whole set' },
    { slug: PROTEST_GIG_SLUG,   label: '✊ Protest Songs',     hint: 'tag = "protest" (set via ⋯ menu on library rows)' },
    { slug: RECENTS_GIG_SLUG,   label: '🕒 Recents',             hint: 'last 50 songs you played' },
    { slug: FRESH_GIG_SLUG,     label: '🆕 Fresh Stems',         hint: 'newly stemmed, levels never saved — set levels + SAVE to clear' },
  ];

  const overlay = document.createElement('div');
  overlay.id = 'simpleStem-gig-template-picker';
  overlay.innerHTML = `
    <div class="ss-gig-picker-panel">
      <div class="ss-gig-picker-title">Pick a gig template</div>
      <div class="ss-gig-picker-sub">Templates are dynamic — they re-derive their song list from the library on every load. No static editing.</div>
      <div class="ss-gig-picker-list">
        ${TEMPLATES.map(t => `
          <button class="ss-gig-picker-row" data-slug="${t.slug}">
            <div class="ss-gig-picker-label">${t.label}</div>
            <div class="ss-gig-picker-hint">${t.hint}</div>
          </button>
        `).join('')}
      </div>
      <div class="ss-gig-picker-foot">
        <button class="ss-gig-picker-cancel">Cancel</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector('.ss-gig-picker-cancel').addEventListener('click', () => overlay.remove());
  overlay.querySelectorAll('.ss-gig-picker-row').forEach(btn => {
    btn.addEventListener('click', () => {
      const slug = btn.dataset.slug;
      overlay.remove();
      // Switch the picker dropdown to this template + load.
      const picker = document.getElementById('gig-picker');
      if (picker) {
        picker.value = slug;
        picker.dispatchEvent(new Event('change'));
      }
      loadActiveGig(slug);
    });
  });
}

async function onGigNew() {
  const title = prompt('Name this new gig:');
  if (!title || !title.trim()) return;
  try {
    const res = await fetch('/api/gigs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: title.trim(), setlists: [{ title: 'Set 1', songs: [] }] }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'create failed');
    await refreshGigList();
    document.getElementById('gig-picker').value = data.slug;
    loadActiveGig(data.slug);
  } catch (e) { alert(`Couldn't create gig: ${e.message}`); }
}

async function onGigRename() {
  if (!activeGig || !activeGig.slug) return;
  if (activeGig.synthetic || activeGig.readOnly) {
    if (typeof showToast === 'function') showToast('Built-in gigs can’t be renamed');
    return;
  }
  const newTitle = prompt('Rename this gig:', activeGig.title || '');
  if (!newTitle || !newTitle.trim() || newTitle.trim() === activeGig.title) return;
  activeGig.title = newTitle.trim();
  const nameEl = document.getElementById('gig-side-name');
  if (nameEl) nameEl.textContent = activeGig.title;
  // persistActiveGig PUTs the gig; the server renames the slug when the
  // title changed (renamed_from) and we re-point the picker there. When the
  // slug DOESN'T change (e.g. adding "*" as a prune-exemption marker — the
  // gigSlug regex strips it — Bill 2026-07-09), persistActiveGig won't hit
  // its renamed_from branch, so we still need to refresh the picker so its
  // <option> labels track the new title.
  await persistActiveGig();
  try { await refreshGigList(); } catch (e) {}
  renderGigSidebar();
}

async function onGigDuplicate() {
  if (!activeGig || !activeGig.slug) return;
  const newTitle = prompt('Name the duplicated gig:', `${activeGig.title} (copy)`);
  if (!newTitle || !newTitle.trim()) return;
  try {
    const res = await fetch(`/api/gigs/${encodeURIComponent(activeGig.slug)}/duplicate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newTitle: newTitle.trim() }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'duplicate failed');
    await refreshGigList();
    document.getElementById('gig-picker').value = data.slug;
    loadActiveGig(data.slug);
  } catch (e) { alert(`Couldn't duplicate: ${e.message}`); }
}

async function onGigDelete() {
  if (!activeGig || !activeGig.slug) return;
  if (!confirm(`Delete the gig "${activeGig.title}"? Its setlists go too.`)) return;
  try {
    const res = await fetch(`/api/gigs/${encodeURIComponent(activeGig.slug)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error((await res.json()).error || 'delete failed');
    try { localStorage.removeItem(GIG_ACTIVE_SLUG_KEY); } catch (e) {}
    activeGig = null;
    const initial = await refreshGigList();
    if (initial) loadActiveGig(initial);
    else renderGigSidebar();
  } catch (e) { alert(`Couldn't delete: ${e.message}`); }
}

function scheduleGigSave() {
  if (!activeGig || !activeGig.slug) return;
  // YouTube Sync is read-only — playlist setlists are owned by setlist_sync.py.
  if (activeGig.readOnly) return;
  if (gigSaveTimer) clearTimeout(gigSaveTimer);
  // The Manual Setlists synthetic gig saves each member setlist back to its
  // own SETLISTS/<slug>.json via POST /api/setlists instead of the gigs API.
  if (activeGig.synthetic && activeGig.syntheticKind === 'manual') {
    gigSaveTimer = setTimeout(persistManualSetlists, 600);
    return;
  }
  gigSaveTimer = setTimeout(persistActiveGig, 600);
}

// Persist each setlist in the Manual Setlists pseudo-gig back to its own
// standalone SETLISTS/<slug>.json. The server-side POST /api/setlists is
// "create or replace"; we POST every setlist that has a real slug. Skips
// the placeholder row that appears when there are no manual setlists yet.
async function persistManualSetlists() {
  if (!activeGig || activeGig.syntheticKind !== 'manual') return;
  for (const sl of activeGig.setlists) {
    if (!sl.slug) continue;
    try {
      const songs = (sl.songs || []).map(s => s.song_base).filter(Boolean);
      await fetch('/api/setlists', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: sl.title, songs }),
      });
    } catch (e) {
      console.warn('[manual-save] failed for', sl.slug, e);
    }
  }
}

async function persistActiveGig() {
  if (!activeGig || !activeGig.slug) return;
  try {
    const res = await fetch(`/api/gigs/${encodeURIComponent(activeGig.slug)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: activeGig.title, setlists: activeGig.setlists }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'save failed');
    if (data.renamed_from) {
      // Slug changed (title was edited). Re-fetch the list + update the picker.
      activeGig.slug = data.slug;
      try { localStorage.setItem(GIG_ACTIVE_SLUG_KEY, data.slug); } catch (e) {}
      await refreshGigList();
      document.getElementById('gig-picker').value = data.slug;
    }
    // If Gig Mode is on, re-precache so newly added songs land in cache too.
    // The server skips files already cached, so this is cheap on no-op saves.
    if (document.body.classList.contains('gig-mode')) {
      precacheActiveGig();
    }
  } catch (e) {
    console.warn('[gig save]', e.message);
  }
}

// Generation counter for renderGigSidebar's deferred chunk callbacks.
// requestIdleCallback can fire AFTER a subsequent call has already
// cleared the container, causing the deferred callback to append a stale
// second copy of setlists 2..N (Bill's 2026-06-28 bug: Set 1 then 2-3-4
// then 2-3-4 again). Each call bumps the generation; deferred callbacks
// check their generation before touching the DOM and bail if it's stale.
let _renderGigSidebarGen = 0;
function renderGigSidebar() {
  const __myGen = ++_renderGigSidebarGen;
  // Profiling: regression Q1a flagged this as a freeze candidate. Logs the
  // wall-clock cost so we can see if a particular gig is slow. Look in
  // DevTools console for [perf] renderGigSidebar Xms — if it's >100 ms we
  // need to chunk renderOneGigSetlist into requestIdleCallback.
  const __perfT0 = performance.now();
  const nameEl = document.getElementById('gig-side-name');
  const countEl = document.getElementById('gig-side-count');
  const setlistsEl = document.getElementById('gig-setlists');
  const addBtn = document.getElementById('gig-add-setlist-btn');
  const splitBtn = document.getElementById('gig-split-btn');
  const dupBtn = document.getElementById('gig-dup-btn');
  const delBtn = document.getElementById('gig-del-btn');
  if (!nameEl || !setlistsEl) return;

  if (!activeGig) {
    nameEl.textContent = 'Untitled';
    countEl.textContent = '0';
    setlistsEl.innerHTML = '<div class="setlist-side-hint">No gig loaded. Hit + to create one.</div>';
    addBtn.disabled = true;
    if (splitBtn) splitBtn.disabled = true;
    dupBtn.disabled = true;
    delBtn.disabled = true;
    return;
  }

  nameEl.textContent = activeGig.title;
  countEl.textContent = activeGig.setlists.length;
  // Disable gig-level mutation buttons on synthetic gigs: dup/del/add don't
  // map cleanly to standalone setlists. Per-setlist title edits + per-setlist
  // song adds/removes still work on the Manual Setlists pseudo-gig (saved via
  // POST /api/setlists). YouTube Sync remains fully read-only.
  const synthetic = !!activeGig.synthetic;
  const ro = !!activeGig.readOnly;
  dupBtn.disabled = ro || synthetic;
  delBtn.disabled = ro || synthetic;
  addBtn.disabled = ro || synthetic;
  if (splitBtn) {
    // Only enable Split when at least one setlist has more than 15 songs.
    const hasOverflow = (activeGig.setlists || []).some(sl => (sl.songs || []).length > 15);
    splitBtn.disabled = ro || synthetic || !hasOverflow;
    splitBtn.title = (ro || synthetic)
      ? 'Built-in gigs can’t be split'
      : (hasOverflow
        ? 'Split any setlist longer than 15 songs into 15-song chunks.'
        : 'All setlists already have ≤ 15 songs.');
  }
  // Split method buttons follow the same edit-permission rules as Split.
  const hasAnySongs = (activeGig.setlists || []).some(sl => (sl.songs || []).length > 0);
  document.querySelectorAll('.gig-split-method-btn').forEach(b => {
    b.disabled = ro || synthetic || !hasAnySongs;
  });
  const renameBtn = document.getElementById('gig-rename-btn');
  if (renameBtn) {
    renameBtn.disabled = ro || synthetic;
    renameBtn.title = (ro || synthetic) ? 'Built-in gigs can’t be renamed' : 'Rename this gig';
  }
  if (ro) {
    dupBtn.title = 'YouTube Sync gig is read-only';
    delBtn.title = 'YouTube Sync gig is read-only';
    addBtn.title = 'YouTube Sync gig is read-only';
  } else if (synthetic) {
    dupBtn.title = 'Synthetic gig — use the Builder to add setlists';
    delBtn.title = 'Synthetic gig — delete setlists individually';
    addBtn.title = 'Synthetic gig — create new setlists from the Builder';
  } else {
    dupBtn.title = ''; delBtn.title = ''; addBtn.title = '';
  }

  setlistsEl.innerHTML = '';
  const slCount = activeGig.setlists.length;
  const idx = Math.max(0, Math.min(activeSetlistIdx || 0, slCount - 1));
  const sl = activeGig.setlists[idx];
  if (activeGig.slug === MANUAL_SETLISTS_GIG_SLUG) {
    // The user's own setlists (Bill 2026-11-28): up to three bars, each
    // collapsed until clicked — the last three picked in the drop-down,
    // newest first, filled up with other setlists while fewer were picked.
    // The active setlist (where adds land) is always one of them.
    const own = activeGig.setlists.filter(x => x.slug).map(x => x.slug);
    if (sl && sl.slug && !shownSetlistSlugs.includes(sl.slug)) shownSetlistSlugs.unshift(sl.slug);
    shownSetlistSlugs = shownSetlistSlugs.filter(x => own.includes(x)).slice(0, 3);
    try { localStorage.setItem(SHOWN_SETLISTS_KEY, JSON.stringify(shownSetlistSlugs)); } catch (e) {}
    const shown = shownSetlistSlugs.concat(own.filter(x => !shownSetlistSlugs.includes(x))).slice(0, 3);
    if (!shown.length) setlistsEl.innerHTML = '<div class="setlist-side-hint">No setlists yet. Choose New setlist… in the menu above, or tick songs in the library and press Make setlist from selection.</div>';
    for (const slug of shown) {
      const i = activeGig.setlists.findIndex(x => x.slug === slug);
      setlistsEl.appendChild(renderOneGigSetlist(activeGig.setlists[i], i));
    }
    if (window.lucide) lucide.createIcons();
  } else if (sl) {
    // A built-in view (Top 20, Bill Songs …) is one setlist, shown open.
    // Make sure the single rendered setlist is in the "open" set so the
    // songs show, not collapsed.
    openSetlistIdxs = new Set([idx]);
    setlistsEl.appendChild(renderOneGigSetlist(sl, idx));
    if (window.lucide) lucide.createIcons();
  }
  const dt = performance.now() - __perfT0;
  if (dt > 50) console.warn(`[perf] renderGigSidebar (single setlist of ${slCount}) ${dt.toFixed(1)}ms`);
}

function renderOneGigSetlist(sl, idx) {
  const open = openSetlistIdxs.has(idx);
  const wrap = document.createElement('div');
  wrap.className = 'gig-setlist';
  wrap.dataset.setlistIdx = String(idx);
  wrap.dataset.open = open ? 'true' : 'false';

  const head = document.createElement('div');
  head.className = 'gig-setlist-head';
  const isPlayingThisSetlist = gigPlayingSetlistIdx === idx;
  const isActiveSetlist = idx === activeSetlistIdx;
  head.innerHTML = `
    <i data-lucide="list-music" style="width:14px;height:14px;"></i>
    <input class="gig-setlist-title-input" type="text" aria-label="Setlist title" value="${escapeHtml(sl.title)}" maxlength="40" />
    <span class="gig-setlist-count">${sl.songs.length}</span>
    <button class="gig-setlist-del" title="${activeGig && activeGig.synthetic && activeGig.syntheticKind === 'manual' ? 'Delete this setlist for good' : 'Remove this setlist from the gig'}">×</button>
    <i data-lucide="chevron-down" class="gig-setlist-caret" style="width:14px;height:14px;"></i>
  `;
  if (isPlayingThisSetlist) wrap.classList.add('playing');
  // .active = the "ready to play" setlist (where ghost-row appears, where
  // adds land). When something is actually playing, .playing wins visually.
  if (isActiveSetlist) wrap.classList.add('active');
  head.addEventListener('click', e => {
    if (e.target.closest('.gig-setlist-title-input') || e.target.closest('.gig-setlist-del')) return;
    // Click behavior:
    //   1. If this setlist isn't the active one  → make it active AND ensure
    //      it's expanded. (No close-others; multiple may stay open.)
    //   2. If this setlist IS already the active one → toggle its open/closed
    //      state. We never let the active setlist auto-collapse — if the user
    //      collapses the active one, it stays active; another click reopens.
    if (activeSetlistIdx !== idx) {
      activeSetlistIdx = idx;
      openSetlistIdxs.add(idx);
      rememberSetlistIdx(activeGig && activeGig.slug, idx);
    } else {
      if (openSetlistIdxs.has(idx)) openSetlistIdxs.delete(idx);
      else openSetlistIdxs.add(idx);
    }
    renderGigSidebar();
  });
  const titleInput = head.querySelector('.gig-setlist-title-input');
  titleInput.addEventListener('input', e => {
    sl.title = e.target.value;
    scheduleGigSave();
  });
  titleInput.addEventListener('click', e => e.stopPropagation());
  head.querySelector('.gig-setlist-del').addEventListener('click', async e => {
    e.stopPropagation();
    // The "can't delete the only setlist in the gig" guard applies to
    // REAL gigs where setlists are embedded (deleting the last would
    // break the GIGS/<slug>.json shape). Standalone-manual setlists
    // live each in their own SETLISTS/<slug>.json, so the single-file
    // deletion is fine even if it's the only manual setlist left
    // (Bill 2026-10-19).
    const isManualPseudo = activeGig.synthetic && activeGig.syntheticKind === 'manual';
    if (!isManualPseudo && activeGig.setlists.length <= 1) {
      alert("Can't delete the only setlist in the gig.");
      return;
    }
    if (!confirm(isManualPseudo
      ? `Delete the setlist "${sl.title}"? Its file is removed for good.`
      : `Remove "${sl.title}" from the gig?`)) return;
    // Manual pseudo-gig: the setlist is a standalone SETLISTS/<slug>.json
    // file on disk. Removing it from the in-memory array isn't enough —
    // we also have to DELETE the file, otherwise the next /api/setlists
    // read re-resurrects it on the next page load.
    if (activeGig.synthetic && activeGig.syntheticKind === 'manual' && sl.slug) {
      try {
        const r = await fetch(`/api/setlists/${encodeURIComponent(sl.slug)}`, { method: 'DELETE' });
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          alert(`Couldn't delete "${sl.title}": ${d.error || r.status}`);
          return;
        }
      } catch (err) {
        alert(`Couldn't delete "${sl.title}": ${err.message}`);
        return;
      }
    }
    const wasActive = activeSetlistIdx === idx;
    activeGig.setlists.splice(idx, 1);
    // The setlists after the deleted one moved up a place: keep the open
    // bars and the active setlist pointing at the same setlists. If the
    // active one was deleted, another listed bar becomes the active one.
    openSetlistIdxs = new Set([...openSetlistIdxs].filter(i => i !== idx).map(i => (i > idx ? i - 1 : i)));
    if (activeSetlistIdx > idx) activeSetlistIdx--;
    else if (wasActive) activeSetlistIdx = Math.max(0, activeGig.setlists.findIndex(x => x.slug && shownSetlistSlugs.includes(x.slug)));
    if (activeSetlistIdx >= activeGig.setlists.length) activeSetlistIdx = activeGig.setlists.length - 1;
    renderGigSidebar();
    scheduleGigSave();
    if (isManualPseudo) refreshGigList();   // the drop-down drops the deleted setlist
  });

  const body = document.createElement('div');
  body.className = 'gig-setlist-body';

  // No per-setlist add/remove toggle — adding happens via the ghost preview
  // row's green + (active setlist) or by dragging from another setlist; the
  // × on each song row handles remove.

  // Transport: ⏮ ⏹ ▶ ⏭ to drive sequential playback of this setlist.
  // ▶ starts from song 0 (or resumes if this setlist is the one playing);
  // song-ended advances to next automatically (see handleMasterTrackEnded).
  const transport = document.createElement('div');
  transport.className = 'gig-setlist-transport' + (isPlayingThisSetlist ? ' playing' : '');
  transport.innerHTML = `
    <button class="ss-tr ss-tr-prev" title="Previous song"><i data-lucide="skip-back"></i></button>
    <button class="ss-tr ss-tr-stop" title="Stop"><i data-lucide="square"></i></button>
    <button class="ss-tr ss-tr-play" title="Play this setlist from the start"><i data-lucide="${isPlayingThisSetlist ? 'pause' : 'play'}"></i></button>
    <button class="ss-tr ss-tr-next" title="Next song"><i data-lucide="skip-forward"></i></button>
    <label class="ss-tr-auto" title="Checked: when a song ends, the next song in the setlist starts playing by itself. Unchecked: the next song is loaded and waits for Play."><input type="checkbox" class="ss-tr-auto-cb"${setlistAutoplay ? ' checked' : ''}><span>autoplay</span></label>
    <span class="ss-tr-info"><span class="ss-tr-remain" title="Time remaining in this set: rest of the current song from the playhead + every song after it">${isPlayingThisSetlist ? '' : ''}</span>
    <span class="ss-tr-pos">${isPlayingThisSetlist && gigPlayingSongIdx != null ? `${gigPlayingSongIdx + 1} / ${sl.songs.length}` : ''}</span></span>
  `;
  transport.querySelector('.ss-tr-auto').addEventListener('click', e => e.stopPropagation());
  transport.querySelector('.ss-tr-auto-cb').addEventListener('change', e => {
    setlistAutoplay = !!e.target.checked;
    try { localStorage.setItem(SETLIST_AUTOPLAY_KEY, setlistAutoplay ? '1' : '0'); } catch (err) {}
    document.querySelectorAll('.ss-tr-auto-cb').forEach(cb => { cb.checked = setlistAutoplay; });     // every open setlist shows the same box
  });
  transport.querySelector('.ss-tr-play').addEventListener('click', e => {
    e.stopPropagation();
    if (isPlayingThisSetlist) togglePlayPause();
    else playGigSetlistFromStart(idx);
  });
  transport.querySelector('.ss-tr-stop').addEventListener('click', e => {
    e.stopPropagation();
    stopGigSetlistPlayback();
  });
  transport.querySelector('.ss-tr-next').addEventListener('click', e => {
    e.stopPropagation();
    gigSetlistJump(idx, +1);
  });
  transport.querySelector('.ss-tr-prev').addEventListener('click', e => {
    e.stopPropagation();
    gigSetlistPrev(idx);
  });
  body.appendChild(transport);

  // Songs list
  const songsEl = document.createElement('div');
  songsEl.className = 'gig-setlist-songs';
  const unfetched = [];
  sl.songs.forEach((s, songIdx) => {
    const merged = mergedLibrary.find(m => {
      const sv = m.variants.find(v => v.type === 'stems');
      return sv && sv.folderName === s.song_base;
    });
    // setlist_sync.py can hand us entries with a null song_base when a
    // YouTube playlist row didn't match any STEMS folder. Without this
    // fallback, switching to the YouTube Sync gig crashes renderGigSidebar
    // with "Cannot read properties of null (reading 'replace')".
    const fallbackName = (s.song_base || s.title || '(unmatched)').replace(/_/g, ' ');
    const title = (merged && merged.title) || fallbackName;
    const artist = (merged && merged.artist) || '';
    const row = document.createElement('div');
    row.className = 'sls-row';
    if (isPlayingThisSetlist && gigPlayingSongIdx === songIdx) row.classList.add('playing');
    // Grey out failed songs so the operator can SEE which setlist entries
    // would hang the player if clicked. Matches the library row treatment.
    if (s.song_base && isSongFailed(s.song_base)) row.classList.add('song-failed');
    // A playlist entry whose video is not in the library (being fetched, or its fetch
    // failed) cannot be played: it is kept out of sight, and counted in a line under the
    // list (Bill 2026-11-27). The row stays in the DOM so the positions of the others hold.
    if (!s.song_base && !merged) { row.classList.add('sls-unfetched'); unfetched.push(s); }
    // Lyrics-installed marker (Bill 2026-10-18). A song is "lyriced" when
    // its stems variant carries non-empty lyrics text OR chunked lyrics.
    const _svL = merged && merged.variants && merged.variants.find(v => v.type === 'stems');
    if (_svL && (_svL.lyrics || (Array.isArray(_svL.lyrics_chunks) && _svL.lyrics_chunks.length))) {
      row.classList.add('has-lyrics');
    }
    // Recently-played dimming (Bill 2026-10-19). If this song was played
    // within the last 3 hours, dim + italicize so you can see at a glance
    // what's been played this gig. 3h window is wall-clock, not setlist.
    try {
      const _lastAt = _svL && _svL.last_played_at;
      if (_lastAt) {
        const ms = Date.now() - new Date(_lastAt).getTime();
        if (ms >= 0 && ms < 3 * 60 * 60 * 1000) row.classList.add('recently-played');
      }
    } catch (e) {}
    // Color the row background by singer (Bill 2026-11-28): Bill → blue ·
    // Matt → green · Dan → yellow · JD → pink; no singer → no class. The
    // singer is the library's one-character singer field.
    const stemsForSinger = merged && merged.variants && merged.variants.find(v => v.type === 'stems');
    const singerLetter = songMark(stemsForSinger && stemsForSinger.folderName).s;
    if (singerLetter) row.classList.add('singer-' + singerLetter.toLowerCase());
    row.draggable = true;
    row.dataset.setlistIdx = String(idx);
    row.dataset.songIdx = String(songIdx);
    // Sidebar setlist rows are pure: grip + title + delete. The favorite
    // star lives on the library row and on the active-track title; showing
    // it here too was redundant and ate horizontal space we need for the
    // title itself.
    row.innerHTML = `
      <span class="sls-grip">⋮⋮</span>
      <span class="sls-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
      <span class="sls-artist">${escapeHtml(artist)}</span>
      <button class="sls-del" title="Remove from setlist">×</button>
    `;
    row.querySelector('.sls-del').addEventListener('click', e => {
      e.stopPropagation();
      sl.songs.splice(songIdx, 1);
      renderGigSidebar();
      scheduleGigSave();
    });
    row.addEventListener('click', e => {
      if (e.target.closest('.sls-del') || e.target.closest('.sls-grip')) return;
      // Re-resolve at click time, not closure time. If the sidebar
      // rendered before mergedLibrary populated (e.g. on first load
      // or after a slow library refresh during a wifi-off window),
      // the captured `merged` would be null and the click was a
      // silent no-op. Look it up again now — by then the library
      // has had every chance to fill in. Bill's bug 2026-06-30:
      // "with wifi off I could not select a song from the gig list."
      const liveMerged = (s.song_base && findMergedForBase(s.song_base)) || merged;
      if (e.target.closest('.sls-del') || e.target.closest('.sls-grip')) return;
      if (!liveMerged) {
        if (typeof showToast === 'function') showToast('Song not in library yet — try again in a moment');
        return;
      }
      // Click a setlist row → start playing the setlist FROM that song.
      // The auto-advance handler picks up from here, walking through the
      // rest of the setlist in order until ⏹ or end-of-setlist.
      loadGigSetlistSong(idx, songIdx);
    });
    songsEl.appendChild(row);
  });

  // Ghost preview slots — only on the ACTIVE setlist. Two sources:
  //   1. the currently-loaded song (legacy single-add behavior)
  //   2. every batch-selected library row (new multi-add behavior — user
  //      checks boxes on AC/DC / Led Zep / etc., they ALL appear here as
  //      ghosts, clicking + on any one commits the whole batch).
  // The bright green + is on every ghost; clicking ANY commits everything.
  if (idx === activeSetlistIdx) {
    const pendingBases = new Set();
    if (currentSong) {
      const previewBase = songBaseOf(currentSong);
      if (previewBase && !sl.songs.some(s => s.song_base === previewBase)) {
        pendingBases.add(previewBase);
      }
    }
    for (const b of batchSelectedBases) {
      if (!sl.songs.some(s => s.song_base === b)) pendingBases.add(b);
    }

    const commitAll = () => {
      for (const b of pendingBases) sl.songs.push({ song_base: b });
      // Clear the batch set so the checkboxes uncheck and ghosts disappear.
      batchSelectedBases.clear();
      renderGigSidebar();
      // Also re-render the library so the checkboxes visually reset.
      if (typeof renderLibrary === 'function') renderLibrary();
      scheduleGigSave();
    };

    for (const base of pendingBases) {
      const merged = mergedLibrary.find(m => {
        const sv = m.variants.find(v => v.type === 'stems');
        return sv && sv.folderName === base;
      });
      const title = (merged && merged.title) || base.replace(/_/g, ' ');
      const artist = (merged && merged.artist) || '';
      const ghost = document.createElement('div');
      ghost.className = 'sls-row sls-ghost';
      ghost.innerHTML = `
        <span class="sls-grip" style="visibility:hidden;">⋮⋮</span>
        <span class="sls-title sls-ghost-title" title="Click + to add ${pendingBases.size} song(s) to this setlist">${escapeHtml(title)}</span>
        <span class="sls-artist sls-ghost-artist">${escapeHtml(artist)}</span>
        <button class="sls-add-ghost" title="Add ALL ${pendingBases.size} pending song(s) to this setlist"><i data-lucide="plus"></i>${pendingBases.size > 1 ? `<sup style="font-size:9px;margin-left:2px;">${pendingBases.size}</sup>` : ''}</button>
      `;
      ghost.querySelector('.sls-add-ghost').addEventListener('click', e => {
        e.stopPropagation();
        commitAll();
      });
      songsEl.appendChild(ghost);
    }
  }

  body.appendChild(songsEl);
  if (unfetched.length) {
    const failed = unfetched.filter(x => x.status === 'failed').length, n = unfetched.length;
    const note = document.createElement('div');
    note.className = 'sls-unfetched-note';
    note.textContent = `${n} more on the playlist ${n === 1 ? 'is' : 'are'} not in the library yet` + (failed ? ` (${failed} could not be fetched)` : '');
    note.title = 'On the YouTube playlist, but not in the library, so not shown above:\n' + unfetched.map(x => '• ' + (x.title || x.video_id || '?') + (x.status ? ' — ' + x.status : '')).join('\n') +
      '\nThe Librarian fetches them; each one appears in the list once its song is in the library.';
    body.appendChild(note);
  }

  attachGigDragHandlers(wrap, songsEl);

  wrap.appendChild(head);
  wrap.appendChild(body);
  return wrap;
}

function songBaseOf(song) {
  // If this song is itself a stems variant, use its folderName.
  if (song && song.folderName) return song.folderName;
  // Else find the merged record and use the stems variant's folderName.
  const merged = mergedLibrary.find(m => m.variants.some(v => v.id === song.id));
  if (!merged) return null;
  const sv = merged.variants.find(v => v.type === 'stems');
  return (sv && sv.folderName) || null;
}

// Drag-between setlists in the same gig.
// - Drag a .sls-row: dragstart sets payload {fromSetlist, fromSongIdx}.
// - Drop on a .gig-setlist: append the dragged song there (or insert at
//   computed position if dropped on a row). Alt held → copy instead of move.
function attachGigDragHandlers(wrap, songsEl) {
  songsEl.querySelectorAll('.sls-row').forEach(row => {
    row.addEventListener('dragstart', e => {
      const payload = {
        fromSetlist: Number(row.dataset.setlistIdx),
        fromSong:    Number(row.dataset.songIdx),
      };
      e.dataTransfer.setData('application/x-simplestem-song', JSON.stringify(payload));
      e.dataTransfer.effectAllowed = 'copyMove';
      row.classList.add('sls-drag');
    });
    row.addEventListener('dragend', () => { row.classList.remove('sls-drag'); _clearDropIndicators(); });   // a drop elsewhere leaves no orange line behind
  });

  wrap.addEventListener('dragover', e => {
    if (!hasOurPayload(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
    wrap.dataset.dropTarget = 'true';
    try { _positionDropIndicator(wrap, e.clientY); } catch (er) {}
  });
  wrap.addEventListener('dragleave', e => {
    if (e.target === wrap) {
      wrap.dataset.dropTarget = 'false';
      try { _hideDropIndicator(wrap); } catch (er) {}
    }
  });
  wrap.addEventListener('drop', e => {
    if (!hasOurPayload(e)) return;
    e.preventDefault();
    wrap.dataset.dropTarget = 'false';
    let payload;
    try { payload = JSON.parse(e.dataTransfer.getData('application/x-simplestem-song')); }
    catch (err) { return; }
    if (!activeGig) return;
    const fromSl = activeGig.setlists[payload.fromSetlist];
    if (!fromSl) return;
    const moved = fromSl.songs[payload.fromSong];
    if (!moved) return;
    const toIdx = Number(wrap.dataset.setlistIdx);
    const toSl = activeGig.setlists[toIdx];
    if (!toSl) return;

    // Insert position: where the orange line is (it is what the user was shown). With none (a drop with no dragover
    // before it) → before the row under the pointer, else append.
    let insertAt = toSl.songs.length;
    const atLine = _dropIndexFromIndicator(wrap);
    if (atLine != null) {
      if (atLine >= 0) insertAt = atLine;
    } else {
      const targetRow = e.target.closest && e.target.closest('.sls-row');
      if (targetRow && targetRow.parentElement === wrap.querySelector('.gig-setlist-songs')) {
        insertAt = Number(targetRow.dataset.songIdx);
        const rect = targetRow.getBoundingClientRect();
        if (e.clientY > rect.top + rect.height / 2) insertAt += 1;
      }
    }
    try { _hideDropIndicator(wrap); } catch (er) {}
    if (e.altKey) {
      // copy: leave the source alone, insert a new reference
      toSl.songs.splice(insertAt, 0, { song_base: moved.song_base });
    } else if (payload.fromSetlist === toIdx) {
      // reorder within same setlist
      fromSl.songs.splice(payload.fromSong, 1);
      const adj = insertAt > payload.fromSong ? insertAt - 1 : insertAt;
      fromSl.songs.splice(adj, 0, moved);
    } else {
      // move across setlists
      fromSl.songs.splice(payload.fromSong, 1);
      toSl.songs.splice(insertAt, 0, moved);
    }
    renderGigSidebar();
    scheduleGigSave();
  });
}

function hasOurPayload(e) {
  return e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('application/x-simplestem-song');
}

// Single-click-to-add (Bill 2026-10-19). Returns true when a library row
// click should be treated as "append to active setlist" instead of
// "load into player". Only kicks in when the active setlist is editable:
// a MANUAL standalone setlist (Manual Setlists pseudo-gig) or a real
// (non-synthetic, non-readOnly) gig. For Favorites / Recents / singer
// pseudo-gigs / Top 20 / YouTube Sync etc., returns false so the
// historical load-into-player behavior stays.
function addSongToActiveSetlistIfEditable(merged) {
  if (!activeGig || !Array.isArray(activeGig.setlists) || !activeGig.setlists.length) return false;
  if (activeGig.readOnly) return false;
  const isManualPseudo = activeGig.slug === MANUAL_SETLISTS_GIG_SLUG;
  const isRealGig = !activeGig.synthetic;
  if (!isManualPseudo && !isRealGig) return false;
  const sv = merged.variants && merged.variants.find(v => v.type === 'stems');
  const base = sv && sv.folderName;
  if (!base) return false;
  const sl = activeGig.setlists[activeSetlistIdx || 0];
  if (!sl) return false;
  if (!Array.isArray(sl.songs)) sl.songs = [];
  // Prevent duplicates in the same setlist — a double tap shouldn't
  // smuggle the same song in twice.
  if (sl.songs.some(s => (s.song_base || s.slug) === base)) {
    if (typeof showToast === 'function') showToast(`"${merged.title || base}" is already in this setlist.`);
    return true;
  }
  sl.songs.push({ song_base: base });
  if (isManualPseudo) {
    try { persistManualSetlists(); } catch (e) {}
  } else {
    try { scheduleGigSave(); } catch (e) {}
  }
  renderGigSidebar();
  if (typeof showToast === 'function') showToast(`Added "${merged.title || base}" to ${sl.title || 'setlist'}.`);
  return true;
}

// Bright orange insertion-point indicator (Bill 2026-10-19). Attach to
// every gig-setlist wrap: on dragover, compute which row the pointer is
// above, then move a single `.sls-drop-indicator` div to the correct
// spot (before or after that row, based on vertical midpoint). Removed
// on dragleave / drop / dragend.
// (Bill 2026-12-09: dragging a song in a setlist piled up a line per dragover event, because the lookup only found an
// indicator that is a direct child of the setlist, and the one in use sits among the song rows; the rows were pushed
// down, so the drop landed under the wrong place or at the end. One indicator per drag, found wherever it is, and the
// drop goes where it is.)
function _ensureDropIndicator(wrap) {
  let ind = wrap.querySelector('.sls-drop-indicator');
  if (!ind) {
    ind = document.createElement('div');
    ind.className = 'sls-drop-indicator';
    wrap.appendChild(ind);
  }
  return ind;
}
function _positionDropIndicator(wrap, clientY) {
  const songsWrap = wrap.querySelector('.gig-setlist-songs');
  if (!songsWrap) return;
  document.querySelectorAll('.sls-drop-indicator').forEach(i => { if (!wrap.contains(i)) i.remove(); });   // the line of the setlist the pointer left
  const ind = _ensureDropIndicator(wrap);
  const rows = Array.from(songsWrap.querySelectorAll('.sls-row:not(.sls-ghost)'));
  let placedBefore = null;
  for (const row of rows) {
    const r = row.getBoundingClientRect();
    if (clientY < r.top + r.height / 2) { placedBefore = row; break; }
  }
  if (placedBefore) {
    if (ind.nextElementSibling !== placedBefore) songsWrap.insertBefore(ind, placedBefore);
  } else {
    const ghost = songsWrap.querySelector('.sls-ghost');          // after the last song, ahead of the ghost rows
    if (ghost) { if (ind.nextElementSibling !== ghost) songsWrap.insertBefore(ind, ghost); }
    else if (songsWrap.lastElementChild !== ind) songsWrap.appendChild(ind);
  }
  ind.style.display = 'block';
}
// the song index the orange line is in front of; -1 = after the last song; null = no line showing
function _dropIndexFromIndicator(wrap) {
  const ind = wrap.querySelector('.sls-drop-indicator');
  if (!ind || ind.style.display === 'none') return null;
  for (let n = ind.nextElementSibling; n; n = n.nextElementSibling) {
    if (n.classList.contains('sls-row') && !n.classList.contains('sls-ghost') && n.dataset.songIdx != null) return Number(n.dataset.songIdx);
  }
  return -1;
}
function _hideDropIndicator(wrap) {
  wrap.querySelectorAll('.sls-drop-indicator').forEach(i => i.remove());
}
function _clearDropIndicators() {
  document.querySelectorAll('.sls-drop-indicator').forEach(i => i.remove());
}

// Bridge: loadSong still calls this to refresh the sidebar on song-load.
function renderSidebarSetlist() { renderGigSidebar(); }


// ── Gig Mode ──────────────────────────────────────────────────────────────
// A header toggle the user flips before walking on stage. While on:
//   - the body gets `class="gig-mode"`; CSS then hides every chip that
//     isn't .chip-cached so the user literally can't click anything that
//     would stall on a Drive fetch
//   - song rows with zero cached variants are marked `.gig-uncached` and
//     hidden too — the library shrinks to just what's safe to play
//   - the toggle glows red so you can't forget you're in stage mode
// Persisted in localStorage so a server restart doesn't reset stage state.
function setupGigMode() {
  const btn = document.getElementById('btn-gig-mode');
  if (!btn) return;
  const apply = (on) => {
    document.body.classList.toggle('gig-mode', on);
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    try { localStorage.setItem('simpleStem.gigMode', on ? '1' : '0'); } catch (e) {}
    // Re-render the library so per-row .gig-uncached classes get
    // applied/cleared based on current cache state.
    if (typeof renderLibrary === 'function' && mergedLibrary && mergedLibrary.length) {
      renderLibrary();
    }
    // Going on while a gig is loaded: precache the whole gig so nothing
    // can spin during the show. Fire-and-forget; the server returns
    // immediately and works in the background.
    if (on && activeGig && activeGig.slug) {
      precacheActiveGig();
    }
  };
  btn.addEventListener('click', () => apply(!document.body.classList.contains('gig-mode')));
  let initial = false;
  try { initial = localStorage.getItem('simpleStem.gigMode') === '1'; } catch (e) {}
  apply(initial);
}

// ── Tab system ────────────────────────────────────────────────────────────
// One docked player at top + three swappable tabs below: Library / Setlist /
// Drum Loops. Tab switching is purely cosmetic — audio keeps playing because
// the player section sits OUTSIDE the tab container.
function setupTabs() {
  const tabs = document.querySelectorAll('.tab-btn');
  const panes = document.querySelectorAll('.tab-pane');
  tabs.forEach(t => {
    t.addEventListener('click', () => {
      const target = t.dataset.tab;
      tabs.forEach(b => {
        const active = b === t;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      panes.forEach(p => {
        p.classList.toggle('tab-pane-active', p.dataset.tabPane === target);
      });
      // Lazy-load drum loops the first time the tab is opened
      if (target === 'drumloops' && !drumLoopsLoaded) {
        loadDrumLoops();
      }
      if (target === 'jamtracks') loadJamTracks();
      const lt = document.getElementById('library-tools');
      if (lt) lt.style.display = (target === 'library') ? '' : 'none';
    });
  });
}

// ── Duplicates button (Library filter bar) ────────────────────────────────
document.addEventListener('click', (e) => {
  const b = e.target && e.target.closest ? e.target.closest('#lfb-dupes') : null;
  if (!b) return;
  e.preventDefault();
  libraryDupesOnly = !libraryDupesOnly;
  b.classList.toggle('on', libraryDupesOnly);
  b.setAttribute('aria-pressed', libraryDupesOnly ? 'true' : 'false');
  applyFilters();
  if (libraryDupesOnly && !filteredLibrary.length) showToast('No suspected duplicates found');
});

// ── Jam Tracks tab (Bill 2026-11-05) ──────────────────────────────────────
// Lists every YouTube backing track already pulled in through Jam
// (/api/jam/jammed, stored on this Mac). Play sends it to strips 1–2.
let jamTracksAll = [];
const jamSelectedIds = new Set();   // ticked rows (Bill 2026-11-08: select → setlist / batch delete)
function jamVisibleRows() {
  const words = ((document.getElementById('jamtracks-filter') || {}).value || '').toLowerCase().split(/\s+/).filter(Boolean);
  return jamTracksAll.filter(t => {
    const hay = `${t.title || ''} ${t.channel || ''}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}
// Selected jam tracks in list order; stemmed ones carry their song base.
function jamSelectedRows() {
  const rows = jamVisibleRows().filter(t => jamSelectedIds.has(t.id));
  for (const t of jamTracksAll) if (jamSelectedIds.has(t.id) && !rows.includes(t)) rows.push(t);
  return rows;
}
function syncJamSelection() {
  const rows = jamSelectedRows();
  const stemmed = rows.filter(t => t.inLibrary).map(t => t.inLibrary);
  const cb = document.getElementById('jamtracks-select-all');
  if (cb) {
    const vis = jamVisibleRows().length;
    cb.checked = vis > 0 && jamSelectedIds.size >= vis;
    cb.indeterminate = jamSelectedIds.size > 0 && !cb.checked;
  }
  for (const id of ['jt-make-setlist', 'jt-add-setlist', 'jt-to-song']) {
    const b = document.getElementById(id);
    if (b) b.disabled = stemmed.length === 0;
  }
  const delB = document.getElementById('jt-delete');
  if (delB) {
    delB.disabled = rows.length === 0;
    if (!delB._armed) delB.innerHTML = rows.length ? `Delete ${rows.length}<br>selected` : 'Delete<br>selected';
    else if (!rows.length) disarmJamDelete();
  }
  const countEl = document.getElementById('jamtracks-count');
  if (countEl) countEl.textContent = (countEl.dataset.base || '') + (rows.length ? ` · ${rows.length} ticked (${stemmed.length} stemmed)` : '');
}
function clearJamSelection() { jamSelectedIds.clear(); renderJamTracks(); }
function disarmJamDelete() {
  const b = document.getElementById('jt-delete'), list = document.getElementById('jt-delete-list');
  if (b) { clearTimeout(b._armTimer); b._armed = false; b.classList.remove('armed'); }
  if (list) { list.style.display = 'none'; list.innerHTML = ''; }
  syncJamSelection();
}
async function onJamDeleteSelected() {
  const b = document.getElementById('jt-delete'), list = document.getElementById('jt-delete-list');
  const rows = jamSelectedRows();
  if (!b || !rows.length) return;
  if (!b._armed) {
    b._armed = true;
    b.classList.add('armed');
    b.innerHTML = `Click again:<br>delete ${rows.length}`;
    list.innerHTML = `<p><b>These ${rows.length} jam track${rows.length === 1 ? '' : 's'} will be deleted for good</b> (audio on this Mac${rows.some(t => t.inLibrary) ? ', and the stemmed song folder + caches where one exists' : ''}):</p><ul>` +
      rows.map(t => `<li>${escapeHtml(t.title)} <small style="opacity:.6">${escapeHtml(t.id)}${t.inLibrary ? ' · stemmed: ' + escapeHtml(t.inLibrary) : ''}</small></li>`).join('') + '</ul>';
    list.style.display = 'block';
    b._armTimer = setTimeout(disarmJamDelete, 15000);
    return;
  }
  clearTimeout(b._armTimer);
  b.disabled = true;
  b.innerHTML = 'Deleting…';
  const failed = [];
  for (const t of rows) {
    try {
      const r = await fetch(`/api/jam/${encodeURIComponent(t.id)}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: t.id })
      });
      if (r.ok) jamSelectedIds.delete(t.id);
      else { let d = {}; try { d = await r.json(); } catch (er) {} failed.push(`${t.title}: ${d.error || 'HTTP ' + r.status}`); }
    } catch (e) { failed.push(`${t.title}: ${e.message}`); }
  }
  b._armed = false;
  b.classList.remove('armed');
  list.style.display = 'none'; list.innerHTML = '';
  jamSelectedIds.clear();
  await loadJamTracks(true);
  if (rows.some(t => t.inLibrary)) { try { await fetchLibrary(); if (typeof renderGigSidebar === 'function') renderGigSidebar(); } catch (e) {} }
  if (failed.length) alert(`${failed.length} of ${rows.length} jam tracks were NOT deleted:\n\n` + failed.join('\n'));
  else showToast(`Deleted ${rows.length} jam track${rows.length === 1 ? '' : 's'}`);
}
// Move stemmed songs between the Song Library and the Jam Tracks tab
// (Bill 2026-11-08). PUT /api/song/:base/library flips metadata.json's
// library flag (+ lyrics_skip) and the server's in-memory row at once.
async function moveSongsBetweenLibraries(bases, lib) {
  const failed = [];
  for (const b of bases) {
    try {
      const r = await fetch(`/api/song/${encodeURIComponent(b)}/library`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ library: lib }) });
      if (!r.ok) { let d = {}; try { d = await r.json(); } catch (er) {} failed.push(`${b}: ${d.error || 'HTTP ' + r.status}`); }
    } catch (e) { failed.push(`${b}: ${e.message}`); }
  }
  try { await fetchLibrary(); } catch (e) {}
  try { await loadJamTracks(true); } catch (e) {}
  if (typeof renderGigSidebar === 'function') renderGigSidebar();
  const n = bases.length - failed.length;
  if (failed.length) alert(`${failed.length} of ${bases.length} were NOT moved:\n\n` + failed.join('\n'));
  if (n) showToast(`Moved ${n} to ${lib === 'jam' ? 'Jam Tracks' : 'the Song Library'}`);
}
async function onLibraryMoveToJam() {
  const bases = selectedStemBasesInLibraryOrder();
  if (!bases.length) { showToast('No songs selected — check rows or the box atop the Set column'); return; }
  clearLibrarySelection();
  await moveSongsBetweenLibraries(bases, 'jam');
}
async function onJamMoveToSong() {
  const bases = jamStemmedSelectionBases();
  if (!bases.length) return;
  clearJamSelection();
  await moveSongsBetweenLibraries(bases, 'song');
}
function jamStemmedSelectionBases() {
  const bases = jamSelectedRows().filter(t => t.inLibrary).map(t => t.inLibrary);
  if (!bases.length) showToast('None of the ticked jam tracks is stemmed yet — a setlist holds songs');
  return bases;
}
function renderJamTracks() {
  const list = document.getElementById('jamtracks-list');
  const countEl = document.getElementById('jamtracks-count');
  if (!list) return;
  const rows = jamVisibleRows();
  if (countEl) { countEl.dataset.base = `${rows.length} of ${jamTracksAll.length} jam tracks`; countEl.textContent = countEl.dataset.base; }
  if (!rows.length) {
    list.innerHTML = `<div class="empty-state"><p>${jamTracksAll.length ? 'No jam track matches that.' : 'Nothing jammed yet — press “Browse for more”, pick a YouTube backing track and press Play in simpleStem.'}</p></div>`;
    syncJamSelection();
    return;
  }
  const fmt = s => (s || s === 0) ? `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}` : '';
  list.innerHTML = rows.map(t => `
    <div class="jamtrack-row${jamSelectedIds.has(t.id) ? ' selected' : ''}" data-id="${escapeHtml(t.id)}">
      <input type="checkbox" class="jamtrack-check" ${jamSelectedIds.has(t.id) ? 'checked' : ''} title="Tick to select for a setlist or batch delete">
      <img class="jamtrack-thumb" loading="lazy" src="${/^[\w-]{11}$/.test(t.id) ? `https://i.ytimg.com/vi/${escapeHtml(t.id)}/mqdefault.jpg` : ''}" alt="" onerror="this.style.visibility='hidden'">
      <div class="jamtrack-info">
        <div class="jamtrack-title">${escapeHtml(t.title)}${t.inLibrary ? ' <span class="song-fresh-pill" title="Stemmed — in the Song Library">STEMMED</span>' : (t.stemQueuedAt ? ' <span class="song-fresh-pill" title="Queued for stemming — the Stems button lights up when it lands in the Song Library">STEMMING QUEUED</span>' : '')}</div>
        <div class="jamtrack-meta">${escapeHtml(t.channel || '')}${t.duration ? ' · ' + fmt(t.duration) : ''}${t.fetched_at ? ' · pulled ' + escapeHtml(String(t.fetched_at).slice(0, 10)) : ''}</div>
      </div>
      <button type="button" class="lfb-action-btn jamtrack-play" data-kind="source" ${t.file ? '' : 'disabled'} title="${t.file ? 'Play the original stereo on strips 1–2 (SRC L / SRC R)' : 'No Jam audio on this Mac — moved over from the Song Library; use Stems'}">▶ Source</button>
      <button type="button" class="lfb-action-btn jamtrack-play" data-kind="stems" ${t.inLibrary ? '' : 'disabled'} title="${t.inLibrary ? 'Play the stemmed song, all 6 channels' : 'Not stemmed yet'}">▶ Stems</button>
    </div>`).join('');
  syncJamSelection();
}
async function loadJamTracks(force) {
  const list = document.getElementById('jamtracks-list');
  // Leave the list alone while a delete is armed (the 30 s refresh would
  // otherwise redraw under the confirmation).
  const delB = document.getElementById('jt-delete');
  if (!force && delB && delB._armed) return;
  if (list && !jamTracksAll.length) list.innerHTML = '<div class="empty-state"><p>Loading jam tracks…</p></div>';
  try {
    const r = await fetch('/api/jam/jammed');
    if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('server out of date — restart simpleStem');
    jamTracksAll = (await r.json()).results || [];
    renderJamTracks();
  } catch (e) {
    if (list) list.innerHTML = `<div class="empty-state"><p>Could not list jam tracks: ${escapeHtml(e.message)}</p></div>`;
  }
}
document.addEventListener('input', (e) => { if (e.target && e.target.id === 'jamtracks-filter') renderJamTracks(); });
document.addEventListener('click', (e) => {
  if (!e.target || !e.target.closest) return;
  if (e.target.closest('#jamtracks-browse')) { window.open('/jam.html', 'simplestem-jam', 'popup=yes,width=1280,height=860'); return; }
  if (e.target.closest('#jt-make-setlist')) { const b = jamStemmedSelectionBases(); if (b.length) { clearJamSelection(); onMakeSetlistFromSelection(b); } return; }
  if (e.target.closest('#jt-add-setlist'))  { const b = jamStemmedSelectionBases(); if (b.length) { clearJamSelection(); onAddSetlistFromSelection(b); } return; }
  if (e.target.closest('#jt-delete')) { onJamDeleteSelected(); return; }
  if (e.target.closest('#jt-to-song')) { onJamMoveToSong(); return; }
  if (e.target.closest('#lfb-to-jam')) { onLibraryMoveToJam(); return; }
  if (e.target.id === 'jamtracks-select-all') {
    if (jamSelectedIds.size) jamSelectedIds.clear();
    else for (const t of jamVisibleRows()) jamSelectedIds.add(t.id);
    renderJamTracks();
    return;
  }
  const chk = e.target.closest('.jamtrack-check');
  if (chk) {
    const row = chk.closest('.jamtrack-row');
    if (row) { if (chk.checked) jamSelectedIds.add(row.dataset.id); else jamSelectedIds.delete(row.dataset.id); row.classList.toggle('selected', chk.checked); syncJamSelection(); }
    return;
  }
  const btn = e.target.closest('.jamtrack-play');
  if (!btn) return;
  const row = btn.closest('.jamtrack-row');
  const t = row && jamTracksAll.find(x => x.id === row.dataset.id);
  if (!t) return;
  if (btn.dataset.kind === 'stems') {
    if (t.inLibrary) loadSongByBase(t.inLibrary, true);
    else showToast('Not stemmed yet — it is queued; the Stems button lights up when it lands in the Song Library.');
  } else if (t.file) engageJam(t);
  else showToast('That jam track has no audio file on this Mac.');
});
// Refresh the list while the tab is open so Stems lights up once stemming lands.
setInterval(() => {
  const pane = document.querySelector('[data-tab-pane="jamtracks"].tab-pane-active');
  if (pane) loadJamTracks();
}, 30000);

// ── Drum Loops tab ────────────────────────────────────────────────────────
// Library-wide grid of every song's drums-only loops (the `_DO_loopN_Nbars.m4a`
// mixdowns from stem.sh). Each card plays the loop on click; clicking the
// playing card stops it. Uses the same `m4a` audio element as the rest of
// the player so master volume + transport state apply uniformly.
let drumLoopsLoaded = false;
let drumLoopsAll = [];
let drumLoopsByBase = new Map();   // songBase → [loops sorted by loopNumber]
let drumLoopAudio = null;
let drumLoopPlayingId = null;
// Per-file cache state. fileName → true (cached) | false (not cached) | 'loading' (currently fetching).
let loopCacheStatus = new Map();
// Instrument filter for the Loops tab. Empty Set = show all; otherwise only
// rows whose .inst is in the set are shown. Same toggle semantics as the
// FORMAT column filter in the library.
const INSTRUMENTS = ['drums', 'bass', 'guitar', 'piano'];
let drumLoopInstFilter = new Set();
// Column sort. key ∈ {'song','bpm','bars','inst'}. Default 'song'.
let loopSort = { key: 'song', dir: 'asc' };
// Construction-kit state: which individual instrument chips are currently
// selected (across all rows). Mix-and-match the drums from one song with
// the bass from another, then "Add as Combo" drops the set into the
// sequence as a single concurrent-play entry.
//   Map<fileName, loopRecord>
let selectedKitChips = new Map();
// Currently-playing combo: array of Audio elements playing simultaneously.
let comboAudios = [];

function setupDrumLoopsTab() {
  const searchEl = document.getElementById('drumloops-search');
  const sortEl   = document.getElementById('drumloops-sort');
  if (searchEl) searchEl.addEventListener('input', renderDrumLoops);
  if (sortEl)   sortEl.addEventListener('change', renderDrumLoops);
}

// Fetches the drum-loops catalog once and indexes it by songBase so both
// the Drum Loops tab and the per-row chips in the Library tab can share
// the same data without two round-trips.
async function loadDrumLoops() {
  const grid = document.getElementById('drumloops-grid');
  // Loading indicator while the catalog is in flight + while initial cache
  // status is fetched in parallel.
  if (grid) grid.innerHTML = `
    <div class="loops-loading">
      <div class="spinner"></div>
      <div>Loading loop catalog from Drive…</div>
    </div>
  `;
  try {
    const res = await fetch('/api/drum-loops');
    const data = await res.json();
    drumLoopsAll = data.loops || [];
    drumLoopsByBase = new Map();
    for (const l of drumLoopsAll) {
      if (!drumLoopsByBase.has(l.songBase)) drumLoopsByBase.set(l.songBase, []);
      drumLoopsByBase.get(l.songBase).push(l);
    }
    for (const arr of drumLoopsByBase.values()) arr.sort((a, b) => a.loopNumber - b.loopNumber);
    drumLoopsLoaded = true;
    const label = document.getElementById('drumloops-count-label');
    if (label) label.textContent = `${drumLoopsAll.length} loops across ${drumLoopsByBase.size} songs`;
    // Kick off cache-state hydration in the background. The first render
    // shows everything as "uncached"; the hydration call updates the map
    // and re-renders.
    hydrateLoopCacheStatus();
    if (grid) renderDrumLoops();
    if (typeof renderLibrary === 'function' && mergedLibrary && mergedLibrary.length) {
      renderLibrary();
    }
  } catch (e) {
    if (grid) grid.innerHTML = `<div class="empty-state">Couldn't load loops: ${escapeHtml(e.message)}</div>`;
  }
}

// Ask the server which loop files are already in the local audio cache so
// each pill can be marked "cached" (instant play) vs "uncached" (will spin
// fetching from Drive on first play). Called once after the catalog loads,
// and again after each precache POST settles.
async function hydrateLoopCacheStatus(filenames) {
  const allFiles = filenames || drumLoopsAll.map(l => l.fileName).filter(Boolean);
  if (!allFiles.length) return;
  try {
    // Chunk so the request body never gets close to the 5 MB server cap.
    // 1000 file paths × ~60 bytes ≈ 60 KB per request — comfortably under.
    const CHUNK = 1000;
    for (let i = 0; i < allFiles.length; i += CHUNK) {
      const files = allFiles.slice(i, i + CHUNK);
      const res = await fetch('/api/loop-cache-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      for (const [f, cached] of Object.entries(data.status || {})) {
        loopCacheStatus.set(f, !!cached);
      }
    }
    renderDrumLoops();
    renderLoopSequence();
  } catch (e) {
    // cache hydration is best-effort
  }
}

// Trigger a background copy from Drive into the local cache. Resolves true if
// the server confirmed the file is now (or already was) cached. Used by
// loopSeqAdd so any loop dropped into the sequence is on disk before its
// turn comes up in playback.
async function precacheLoop(fileName) {
  if (!fileName) return false;
  if (loopCacheStatus.get(fileName) === true) return true;
  loopCacheStatus.set(fileName, 'loading');
  renderLoopSequence();
  // Capture the current AbortController so Stop can cancel us mid-poll.
  const signal = driveFetchAbort.signal;
  try {
    const res = await fetch(`/api/precache/loop/${fileName}`, { method: 'POST', signal });
    const data = await res.json();
    if (data.cached || data.alreadyCached) {
      loopCacheStatus.set(fileName, true);
      renderLoopSequence();
      return true;
    }
    for (let i = 0; i < 30; i++) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      await new Promise(r => setTimeout(r, 1000));
      const s = await fetch('/api/loop-cache-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: [fileName] }),
        signal,
      }).then(r => r.json()).catch(() => null);
      if (s && s.status && s.status[fileName]) {
        loopCacheStatus.set(fileName, true);
        renderLoopSequence();
        return true;
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      console.log('[precacheLoop] cancelled by Stop:', fileName);
    }
  }
  // Don't downgrade a cached entry just because the poll bailed out.
  if (loopCacheStatus.get(fileName) !== true) loopCacheStatus.set(fileName, false);
  renderLoopSequence();
  return false;
}

// One CARD per song (not per loop). Each card has the song header + a row of
// loop buttons inside, so a 4-loop song shows up as one card with 4 buttons —
// matching how a drummer thinks about it ("give me Harvest Moon's loops").
function renderDrumLoops() {
  // Profiling: regression Q1a flagged drum-loops tab switching as a freeze
  // candidate. Logs the wall-clock cost. With 176 songs × ~10 loops, the
  // chip body string can hit ~600 KB of HTML.
  const __perfT0 = performance.now();
  const grid = document.getElementById('drumloops-grid');
  if (!grid) return;
  const q = (document.getElementById('drumloops-search')?.value || '').toLowerCase().trim();

  // Default each loop's inst to 'drums' if the server didn't fill it in
  // (legacy DO_loop rows pre-upgrade).
  let rows = drumLoopsAll.map(l => Object.assign({ inst: l.inst || 'drums' }, l));
  rows = rows.filter(l => {
    if (drumLoopInstFilter.size > 0 && !drumLoopInstFilter.has(l.inst)) return false;
    if (!q) return true;
    return (l.title || '').toLowerCase().includes(q) ||
           (l.artist || '').toLowerCase().includes(q) ||
           (l.fileName || '').toLowerCase().includes(q);
  });

  // GROUP by song only (one row per song). Each row carries every
  // (instrument, bars) combination available for that song as a chip.
  // Normalize slug so modern LOOPS/ entries and legacy DO_loop entries for
  // the same song collapse together.
  const normalizeSlug = (s) => String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_do$/, '');
  const groups = new Map();
  for (const l of rows) {
    const slug = normalizeSlug(l.songBase || l.songSlug || l.title);
    if (!groups.has(slug)) {
      groups.set(slug, {
        slug,
        songBase: l.songBase,
        title: l.title,
        artist: l.artist,
        bpm: l.bpm,
        key: l.key || null,
        loops: [],
      });
    }
    const g = groups.get(slug);
    // Carry the first non-null bpm/key from any loop in the group.
    if (!g.bpm && l.bpm) g.bpm = l.bpm;
    if (!g.key && l.key) g.key = l.key;
    g.loops.push(l);
  }
  const groupRows = [...groups.values()];

  // Sort groups by selected column.
  const dir = loopSort.dir === 'desc' ? -1 : 1;
  const cmpNum = (a, b) => ((a || 0) - (b || 0)) * dir;
  const cmpStr = (a, b) => (a || '').localeCompare(b || '') * dir;
  groupRows.sort((a, b) => {
    switch (loopSort.key) {
      case 'bpm':   return cmpNum(a.bpm, b.bpm) || cmpStr(a.title, b.title);
      case 'key':   return cmpStr(a.key, b.key) || cmpStr(a.title, b.title);
      case 'song':
      default:      return cmpStr(a.title, b.title) || cmpNum(a.bpm, b.bpm);
    }
  });

  const fmtBpm = (n) => n ? String(n) : '—';
  const sortIcon = (k) => loopSort.key === k
    ? (loopSort.dir === 'asc' ? '▲' : '▼')
    : '↕';

  // Construction-kit combo controls. Shows current selection count, BPM
  // sanity (all selected should share BPM), and buttons to play/clear/add.
  const sel = [...selectedKitChips.values()];
  const selBpms = [...new Set(sel.map(l => l.bpm).filter(Boolean))];
  const selBars = [...new Set(sel.map(l => l.bars).filter(Boolean))];
  const mismatch = selBpms.length > 1;
  const comboBar = `
    <div class="combo-bar${sel.length ? ' active' : ''}${mismatch ? ' mismatch' : ''}">
      <span class="combo-bar-label">
        Combo: <strong>${sel.length}</strong> selected
        ${sel.length ? `· BPM <strong>${selBpms.join(' / ')}</strong> · bars <strong>${selBars.join(' / ')}</strong>` : ''}
        ${mismatch ? '<span class="combo-warning">⚠ mixed BPM</span>' : ''}
      </span>
      <button class="combo-btn combo-btn-play" id="combo-btn-play" ${sel.length ? '' : 'disabled'}>▶ Play Selected</button>
      <button class="combo-btn combo-btn-add" id="combo-btn-add" ${sel.length ? '' : 'disabled'}>+ Add as Combo</button>
      <button class="combo-btn combo-btn-clear" id="combo-btn-clear" ${sel.length ? '' : 'disabled'}>Clear</button>
    </div>
  `;

  // Column header row.
  const header = `
    <div class="loops-table-header kit-header">
      <button class="lt-col lt-col-bpm lt-sort${loopSort.key === 'bpm' ? ' active' : ''}" data-sort="bpm">
        BPM <span class="lt-sort-arrow">${sortIcon('bpm')}</span>
      </button>
      <button class="lt-col lt-col-key lt-sort${loopSort.key === 'key' ? ' active' : ''}" data-sort="key">
        KEY <span class="lt-sort-arrow">${sortIcon('key')}</span>
      </button>
      <button class="lt-col lt-col-song lt-sort${loopSort.key === 'song' ? ' active' : ''}" data-sort="song">
        SONG <span class="lt-sort-arrow">${sortIcon('song')}</span>
      </button>
      <div class="lt-col lt-col-chips">LOOPS (instrument · bars — click to add to combo)</div>
    </div>
  `;

  if (groupRows.length === 0) {
    grid.innerHTML = comboBar + header + '<div class="empty-state">No loops match.</div>';
    renderInstrumentFilters();
    bindSortHeaderClicks(grid);
    bindComboBarHandlers(grid);
    return;
  }

  const body = groupRows.map(g => {
    // Group this song's loops by instrument. Within each instrument, dedupe
    // by bar count — modern LOOPS/ entries and legacy DO_loop entries can
    // both produce a DRUMS 8b for the same song. Prefer the modern entry
    // (source === 'loops') so the file in the LOOPS/ folder is used.
    const byInst = {};
    for (const l of g.loops) {
      const inst = l.inst || 'drums';
      if (!byInst[inst]) byInst[inst] = new Map();
      const existing = byInst[inst].get(l.bars);
      if (!existing || (l.source === 'loops' && existing.source !== 'loops')) {
        byInst[inst].set(l.bars, l);
      }
    }
    // Convert each instrument's Map → sorted array by bars ascending.
    for (const inst of Object.keys(byInst)) {
      byInst[inst] = [...byInst[inst].values()].sort((a, b) => (a.bars || 0) - (b.bars || 0));
    }

    // Render in canonical INSTRUMENTS order so columns line up across rows.
    const chipsHtml = INSTRUMENTS.flatMap(inst => {
      const loops = byInst[inst] || [];
      if (!loops.length) return [];
      return loops.map(l => {
        const cs = loopCacheStatus.get(l.fileName);
        const cacheClass = cs === true ? ' kit-chip-cached'
                         : cs === 'loading' ? ' kit-chip-loading' : '';
        const selectedClass = selectedKitChips.has(l.fileName) ? ' kit-chip-selected' : '';
        return `<button class="kit-chip kit-chip-${escapeHtml(inst)}${cacheClass}${selectedClass}"
                        data-file="${encodeURIComponent(l.fileName)}"
                        data-inst="${escapeHtml(inst)}"
                        data-bpm="${l.bpm || ''}"
                        data-bars="${l.bars}"
                        data-key="${escapeHtml(l.key || '')}"
                        data-source="${escapeHtml(l.source || '')}"
                        data-title="${escapeHtml(l.title || '')}"
                        data-id="${escapeHtml(l.id)}"
                        title="${escapeHtml(l.fileName || '')}">
                  <span class="kit-chip-label">${escapeHtml(inst.toUpperCase())}</span>
                  <span class="kit-chip-bars">${l.bars}b</span>
                </button>`;
      });
    }).join('');
    return `
      <div class="kit-row" data-groupkey="${escapeHtml(g.slug)}">
        <div class="kit-col kit-col-bpm">${fmtBpm(g.bpm)}</div>
        <div class="kit-col kit-col-key">${escapeHtml(g.key || '—')}</div>
        <div class="kit-col kit-col-song" title="${escapeHtml(g.title || '')}">${escapeHtml(g.title || '')}</div>
        <div class="kit-col kit-col-chips">${chipsHtml}</div>
      </div>
    `;
  }).join('');

  grid.innerHTML = comboBar + header + `<div class="kit-list">${body}</div>`;

  // Chip clicks → toggle selection in selectedKitChips. Shift-click = solo play.
  grid.querySelectorAll('.kit-chip:not(.kit-chip-empty)').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const fileName = decodeURIComponent(btn.dataset.file || '');
      if (e.shiftKey) {
        // Shift-click: solo-play this one (existing behavior preserved).
        toggleDrumLoop(btn);
        return;
      }
      if (selectedKitChips.has(fileName)) {
        selectedKitChips.delete(fileName);
      } else {
        selectedKitChips.set(fileName, {
          id: btn.dataset.id,
          fileName,
          source: btn.dataset.source,
          inst: btn.dataset.inst,
          bars: Number(btn.dataset.bars) || 0,
          bpm: Number(btn.dataset.bpm) || 0,
          title: btn.dataset.title,
        });
        // Pre-cache so when they hit Play Selected or Add as Combo, the file
        // is local.
        precacheLoop(fileName);
      }
      renderDrumLoops();
    });
  });

  bindSortHeaderClicks(grid);
  bindComboBarHandlers(grid);
  renderInstrumentFilters();
  if (window.lucide) lucide.createIcons();
  const dt = performance.now() - __perfT0;
  if (dt > 100) console.warn(`[perf] renderDrumLoops ${dt.toFixed(1)}ms (${groupRows.length} song rows)`);
  else console.log(`[perf] renderDrumLoops ${dt.toFixed(1)}ms (${groupRows.length} song rows)`);
}

function bindComboBarHandlers(grid) {
  const playBtn = grid.querySelector('#combo-btn-play');
  const addBtn  = grid.querySelector('#combo-btn-add');
  const clrBtn  = grid.querySelector('#combo-btn-clear');
  if (playBtn) playBtn.addEventListener('click', playSelectedCombo);
  if (addBtn)  addBtn.addEventListener('click', addSelectedAsCombo);
  if (clrBtn)  clrBtn.addEventListener('click', () => {
    selectedKitChips.clear();
    stopCombo();
    renderDrumLoops();
  });
}

// Play every chip currently in selectedKitChips simultaneously. Each loop
// gets its own <audio> with loop=true; they all start at once via Promise.all.
async function playSelectedCombo() {
  const loops = [...selectedKitChips.values()];
  if (!loops.length) return;
  stopCombo();
  comboAudios = loops.map(l => {
    const a = new Audio();
    a.loop = true;
    a.src = l.source === 'loops'
      ? `/api/audio/loop/${l.fileName}`
      : `/api/audio/m4a/${l.fileName}`;
    return a;
  });
  await Promise.all(comboAudios.map(a => a.play().catch(err => console.warn('[combo] play failed', err))));
}

function stopCombo() {
  for (const a of comboAudios) {
    try { a.pause(); a.currentTime = 0; } catch (e) {}
  }
  comboAudios = [];
}

// Add the current selection as a single COMBO entry in the sequence. Then
// clear the selection so the user can build the next combo.
function addSelectedAsCombo() {
  const loops = [...selectedKitChips.values()];
  if (!loops.length) return;
  const rec = {
    seqKey:    `combo_${Date.now()}`,
    kind:      'combo',
    loops:     loops.slice(),
    bpm:       loops[0].bpm,
    bars:      loops[0].bars,
    title:     loops.length === 1 ? loops[0].title : `Combo (${loops.map(l => l.inst).join('+')})`,
    inst:      'combo',
    fileName:  loops[0].fileName,
  };
  loopSequence.push(rec);
  selectedKitChips.clear();
  renderLoopSequence();
  renderDrumLoops();
  // Pre-cache every file in the combo so playback never blocks.
  for (const l of loops) precacheLoop(l.fileName);
}

function bindSortHeaderClicks(grid) {
  grid.querySelectorAll('.lt-sort').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sort;
      if (loopSort.key === key) {
        loopSort.dir = loopSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        loopSort.key = key;
        loopSort.dir = 'asc';
      }
      renderDrumLoops();
    });
  });
}

// Render the instrument filter toggle bar above the loop list. Mirrors the
// FORMAT column filters in the library — click an instrument to scope the
// view to that one (multi-select with OR semantics).
function renderInstrumentFilters() {
  const bar = document.getElementById('loop-inst-filters');
  if (!bar) return;
  const counts = {};
  for (const i of INSTRUMENTS) counts[i] = 0;
  for (const l of drumLoopsAll) {
    // Default missing inst to 'drums' so legacy DO_loop rows still get
    // bucketed correctly (matches the same default applied in renderDrumLoops).
    const inst = l.inst || 'drums';
    if (counts[inst] !== undefined) counts[inst]++;
  }
  bar.innerHTML = INSTRUMENTS.map(i => {
    const active = drumLoopInstFilter.has(i) ? ' active' : '';
    const c = counts[i] || 0;
    return `<button class="loop-inst-btn loop-pill-${i}${active}" data-inst="${i}" ${c === 0 ? 'disabled' : ''}>
      ${i.toUpperCase()} <span class="loop-inst-count">${c}</span>
    </button>`;
  }).join('') + `<button class="loop-inst-clear" id="loop-inst-clear" ${drumLoopInstFilter.size === 0 ? 'disabled' : ''}>All</button>`;
  bar.querySelectorAll('.loop-inst-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = btn.dataset.inst;
      if (drumLoopInstFilter.has(i)) drumLoopInstFilter.delete(i);
      else drumLoopInstFilter.add(i);
      renderDrumLoops();
    });
  });
  const clr = bar.querySelector('#loop-inst-clear');
  if (clr) clr.addEventListener('click', () => {
    drumLoopInstFilter.clear();
    renderDrumLoops();
  });
}

// Toggle a drum loop on or off. Same audio element is used everywhere drum
// loops play (Drum Loops tab AND library-row chips), so clicking a second
// button just swaps the source; clicking the playing button again stops it.
function toggleDrumLoop(btn) {
  const id = btn.dataset.id;
  const PLAYING_SELECTOR = '.dl-loop-btn.playing, .song-drumloop-chip.playing';
  const resetButton = (b) => {
    b.classList.remove('playing');
    if (b.classList.contains('song-drumloop-chip')) {
      // chip-only — restore its original label from data attr
      b.innerHTML = b.dataset.idleLabel || b.innerHTML;
    } else {
      // tab button — restore "L# Nb" label from data
      const lp = b.dataset.loopnum, bars = b.dataset.bars;
      if (lp && bars) b.innerHTML = `L${lp} <span class="dl-bars">${bars}b</span>`;
    }
  };
  if (drumLoopPlayingId === id && drumLoopAudio) {
    drumLoopAudio.pause();
    drumLoopAudio.currentTime = 0;
    drumLoopPlayingId = null;
    resetButton(btn);
    return;
  }
  if (drumLoopAudio) {
    drumLoopAudio.pause();
    document.querySelectorAll(PLAYING_SELECTOR).forEach(resetButton);
  }
  if (!drumLoopAudio) {
    drumLoopAudio = new Audio();
    drumLoopAudio.loop = true;
    drumLoopAudio.addEventListener('ended', () => { drumLoopPlayingId = null; });
  }
  // Loops in the new flat LOOPS/ folder are served via /api/audio/loop/.
  // Legacy DO mixdowns in M4A/ continue to use /api/audio/m4a/. The button
  // carries its source on a data attribute set when rendered.
  const isFlatLoop = btn.dataset.source === 'loops';
  drumLoopAudio.src = isFlatLoop
    ? `/api/audio/loop/${btn.dataset.file}`
    : `/api/audio/m4a/${btn.dataset.file}`;
  drumLoopAudio.play().catch(err => console.warn('[drumloop] play failed', err));
  drumLoopPlayingId = id;
  btn.classList.add('playing');
  btn.innerHTML = '■';
}

// ── Loop sequence construct ──────────────────────────────────────────────
// Build a playable sequence of loops. Mirrors the setlist sidebar UI: an
// ordered list with prev / stop / play / next transport. Auto-advance fires
// the next loop the instant the current one ends (so a 16-bar loop seamlessly
// jumps to the next loop at bar 17). Manual mode just plays the current loop
// on repeat until the user clicks Next.
let loopSequence = [];           // array of loop records ({id, fileName, source, inst, bpm, bars, title})
let loopSeqIdx = -1;             // currently-playing index, -1 = stopped
let loopSeqPlaying = false;

function loopSeqAdd(btn) {
  const fileName = decodeURIComponent(btn.dataset.file || '');
  const rec = {
    id:        btn.dataset.id,
    fileName,
    source:    btn.dataset.source,
    inst:      btn.dataset.inst,
    bars:      Number(btn.dataset.bars) || 0,
    bpm:       Number(btn.dataset.bpm)  || 0,
    title:     btn.dataset.title,
    seqKey:    `${btn.dataset.id}_${Date.now()}`,
  };
  loopSequence.push(rec);
  renderLoopSequence();
  // Pre-cache the file in the background so it's local by the time playback
  // reaches it. Loops in the sequence MUST be cached locally.
  precacheLoop(fileName);
}

function loopSeqRemove(seqKey) {
  const i = loopSequence.findIndex(l => l.seqKey === seqKey);
  if (i < 0) return;
  loopSequence.splice(i, 1);
  if (loopSeqIdx === i) {
    // removed the one playing — stop or advance
    loopSeqStop();
  } else if (loopSeqIdx > i) {
    loopSeqIdx--;
  }
  renderLoopSequence();
}

function loopSeqClear() {
  loopSeqStop();
  loopSequence = [];
  renderLoopSequence();
}

function renderLoopSequence() {
  const list = document.getElementById('loop-sequence-list');
  const count = document.getElementById('loop-seq-count');
  const pos = document.getElementById('loop-seq-pos');
  if (count) count.textContent = String(loopSequence.length);
  if (pos) pos.textContent = loopSequence.length && loopSeqIdx >= 0
    ? `${loopSeqIdx + 1} / ${loopSequence.length}` : '';
  if (!list) return;
  if (loopSequence.length === 0) {
    list.innerHTML = '<div class="empty-state">Click + on a loop to add it to the sequence.</div>';
    return;
  }
  list.innerHTML = loopSequence.map((l, i) => {
    const playing = (i === loopSeqIdx && loopSeqPlaying) ? ' playing' : '';
    // For combos, cache state = AND of all files; for single-loop entries,
    // just this loop's state.
    const files = l.kind === 'combo' ? l.loops.map(x => x.fileName) : [l.fileName];
    const statuses = files.map(f => loopCacheStatus.get(f));
    const allCached = statuses.every(s => s === true);
    const anyLoading = statuses.some(s => s === 'loading');
    const cacheClass = allCached ? ' loop-seq-cached'
                     : anyLoading ? ' loop-seq-caching' : ' loop-seq-uncached';
    const cacheLabel = allCached ? '●' : anyLoading ? '⏳' : '○';
    const cacheTitle = allCached ? 'All loops cached locally'
                     : anyLoading ? 'Caching from Drive…'
                     : 'Not fully cached yet';
    // Combo: show multiple instrument badges.
    let instHtml;
    if (l.kind === 'combo') {
      instHtml = l.loops.map(x => `<span class="loop-seq-inst loop-pill-${escapeHtml(x.inst)}">${escapeHtml(x.inst.toUpperCase())}</span>`).join('');
    } else {
      instHtml = `<span class="loop-seq-inst loop-pill-${escapeHtml(l.inst)}">${escapeHtml((l.inst || '?').toUpperCase())}</span>`;
    }
    return `
      <div class="loop-seq-row${playing}${cacheClass}" data-key="${l.seqKey}" draggable="true">
        <span class="loop-seq-num">${i + 1}</span>
        <span class="loop-seq-insts">${instHtml}</span>
        <span class="loop-seq-title" title="${escapeHtml(l.title || '')}">${escapeHtml(l.title || '')}</span>
        <span class="loop-seq-meta">${l.bpm || '?'} · ${l.bars}<span class="dl-bars">b</span></span>
        <span class="loop-seq-cache" title="${cacheTitle}">${cacheLabel}</span>
        <button class="loop-seq-del" title="Remove">×</button>
      </div>`;
  }).join('');
  // Wire row clicks (jump-to-loop) and delete.
  list.querySelectorAll('.loop-seq-row').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.loop-seq-del')) return;
      const key = row.dataset.key;
      const i = loopSequence.findIndex(l => l.seqKey === key);
      if (i >= 0) loopSeqPlayFrom(i);
    });
    row.querySelector('.loop-seq-del').addEventListener('click', (e) => {
      e.stopPropagation();
      loopSeqRemove(row.dataset.key);
    });
  });
  if (window.lucide) lucide.createIcons();
}

function loopSeqPlayFrom(i) {
  if (i < 0 || i >= loopSequence.length) return;
  const rec = loopSequence[i];
  loopSeqIdx = i;
  loopSeqPlaying = true;

  if (drumLoopAudio) {
    drumLoopAudio.pause();
    drumLoopPlayingId = null;
  }
  stopCombo();

  const autoAdv = !!document.getElementById('loop-seq-autoadvance')?.checked;

  // Combo entries play multiple audios simultaneously. Auto-advance fires
  // when the FIRST one ends (all loops in a combo share BPM + bars, so they
  // end together).
  const loops = rec.kind === 'combo' ? rec.loops : [rec];
  comboAudios = loops.map(l => {
    const a = new Audio();
    a.loop = !autoAdv;
    a.src = l.source === 'loops'
      ? `/api/audio/loop/${l.fileName}`
      : `/api/audio/m4a/${l.fileName}`;
    return a;
  });
  // Wire 'ended' only on the first audio so auto-advance doesn't double-fire.
  if (comboAudios[0]) comboAudios[0].addEventListener('ended', loopSeqOnEnded);
  Promise.all(comboAudios.map(a => a.play().catch(err => console.warn('[seq] play failed', err))));
  renderLoopSequence();
}

function loopSeqOnEnded() {
  // Only honored when loop=false (auto-advance mode).
  loopSeqNext();
}

function loopSeqNext() {
  if (loopSequence.length === 0) return;
  if (loopSeqIdx + 1 >= loopSequence.length) {
    // wrap to start so the sequence keeps cycling
    loopSeqPlayFrom(0);
  } else {
    loopSeqPlayFrom(loopSeqIdx + 1);
  }
}

function loopSeqPrev() {
  if (loopSequence.length === 0) return;
  if (loopSeqIdx <= 0) loopSeqPlayFrom(loopSequence.length - 1);
  else loopSeqPlayFrom(loopSeqIdx - 1);
}

function loopSeqStop() {
  loopSeqPlaying = false;
  if (drumLoopAudio) {
    drumLoopAudio.pause();
    drumLoopAudio.currentTime = 0;
  }
  stopCombo();
  loopSeqIdx = -1;
  renderLoopSequence();
}

function setupLoopSequenceUI() {
  const play  = document.getElementById('loop-seq-play');
  const stop  = document.getElementById('loop-seq-stop');
  const prev  = document.getElementById('loop-seq-prev');
  const next  = document.getElementById('loop-seq-next');
  const clear = document.getElementById('loop-seq-clear');
  const auto  = document.getElementById('loop-seq-autoadvance');
  if (play)  play.addEventListener('click', () => {
    if (loopSeqPlaying) { loopSeqStop(); return; }
    loopSeqPlayFrom(loopSeqIdx >= 0 ? loopSeqIdx : 0);
  });
  if (stop)  stop.addEventListener('click', loopSeqStop);
  if (prev)  prev.addEventListener('click', loopSeqPrev);
  if (next)  next.addEventListener('click', loopSeqNext);
  if (clear) clear.addEventListener('click', () => {
    if (confirm('Clear the loop sequence?')) loopSeqClear();
  });
  if (auto) auto.addEventListener('change', (e) => {
    if (drumLoopAudio) drumLoopAudio.loop = !e.target.checked;
  });
  renderLoopSequence();
}

// ── Add-from-YouTube queue ────────────────────────────────────────────────
function setupQueueUI() {
  if (!els.btnEnqueue) return;
  els.btnEnqueue.addEventListener('click', enqueueUrl);
  els.ytUrl.addEventListener('keydown', e => { if (e.key === 'Enter') enqueueUrl(); });
  refreshQueue();
  setInterval(refreshQueue, 5000);
}

// ─── Ingest-row names (Bill 2026-10-31) ─────────────────────────────────
// Until the song reaches the library, name the row from YouTube (title +
// channel via the server's oEmbed lookup); offline it keeps the video id.
async function fetchIngestTitle(videoId, url) {
  try {
    const j = await fetch('/api/yt/title?url=' + encodeURIComponent(url)).then(r => r.json());
    if (!j || !j.title) return;
    const watch = loadIngestWatch();
    const w = watch.find(x => x.videoId === videoId);
    if (!w) return;
    w.title = j.title;
    if (j.channel && !w.artist) w.artist = j.channel;
    saveIngestWatch(watch);
    renderIngestTracker();
  } catch (e) {}
}
// Light orange console when any stem in use is LALAL.AI's; light green otherwise. The library row already
// carries `lalal` (the server reads stems_from.json / lalal_bank.json in the budgeted library scan), so this
// asks no endpoint at all: it works offline and costs nothing per song load (bug 3, 2026-12-16).
function tintMixerForLalal(song) {
  const wrap = document.getElementById('mixer-container');
  if (!wrap) return;
  const base = song && (song.folderName || song.base);
  const m = base && typeof findMergedForBase === 'function' ? findMergedForBase(base) : null;
  const sv = m && m.variants ? m.variants.find(v => v.type === 'stems') : null;
  wrap.classList.toggle('stems-lalal', !!(sv && sv.lalal));
}

function loadSongByBase(base, autoplay) {
  const v = (songLibrary || []).find(s => s && s.type === 'stems' && s.folderName === base);
  if (!v) { showToast('That song isn\'t in the library list yet — try again in a moment.'); return false; }
  loadSong(v, { autoplay: !!autoplay });
  return true;
}

// ─── Jam mode (Bill 2026-10-31) ─────────────────────────────────────────
// jam.html (the 🎧 Browse audio window) fetches a YouTube backing track's
// audio and tells this page to play it. The stereo file plays through the backing-
// track element, but instead of going straight to the master it is split:
// LEFT feeds strip 1 (vocals, relabelled SRC L) and RIGHT feeds strip 2
// (drums, SRC R) — so faders, mute/solo, boosts, meters and the
// routing buttons all work on it. New backing tracks are also queued for
// stemming in the background (Bill 2026-11-05); the Jam Tracks tab then offers
// both ▶ Source (this stereo) and ▶ Stems.
let jamMode = null;        // { id, file, title, channel, url, duration }
let jamNodes = null;       // { splitter, upL, upR }
let jamLabelsSaved = null;
const jamChannel = ('BroadcastChannel' in window) ? new BroadcastChannel('simplestem-jam') : null;

function wireJamIntoStrips() {
  if (!audioCtx || !stripNodes || !stripNodes.vocals || !stripNodes.drums) return false;
  ensureBackingTrackEl();
  wireBackingTrackIntoMaster();
  if (!backingTrackSrc) return false;
  try { backingTrackSrc.disconnect(); } catch (e) {}
  if (!jamNodes) {
    const splitter = audioCtx.createChannelSplitter(2);
    // Each side becomes a 2-channel (L = R) signal so the strip's
    // routing treats it like any stem.
    const mk = () => {
      const g = audioCtx.createGain();
      g.channelCount = 2; g.channelCountMode = 'explicit'; g.channelInterpretation = 'speakers';
      return g;
    };
    const upL = mk(), upR = mk();
    splitter.connect(upL, 0);
    splitter.connect(upR, 1);
    jamNodes = { splitter, upL, upR };
  }
  try { jamNodes.upL.disconnect(); } catch (e) {}
  try { jamNodes.upR.disconnect(); } catch (e) {}
  backingTrackSrc.connect(jamNodes.splitter);
  jamNodes.upL.connect(stripNodes.vocals.preFader || stripNodes.vocals.stripGain);
  jamNodes.upR.connect(stripNodes.drums.preFader || stripNodes.drums.stripGain);
  return true;
}
function unwireJamFromStrips() {
  if (!backingTrackSrc) return;
  try { backingTrackSrc.disconnect(); } catch (e) {}
  if (jamNodes) {
    try { jamNodes.upL.disconnect(); } catch (e) {}
    try { jamNodes.upR.disconnect(); } catch (e) {}
  }
  // Back to the regular backing-track path (straight to the master).
  try { backingTrackSrc.connect(analyserNode || masterGainNode); } catch (e) {}
}
function setJamStripLabels(on) {
  const pairs = [['vocals', 'SRC L'], ['drums', 'SRC R']];
  if (on && !jamLabelsSaved) jamLabelsSaved = {};
  for (const [chan, txt] of pairs) {
    const el = document.querySelector(`.channel-strip.${chan}-strip .channel-name`);
    if (!el) continue;
    if (on) { if (jamLabelsSaved[chan] == null) jamLabelsSaved[chan] = el.textContent; el.textContent = txt; }
    else if (jamLabelsSaved && jamLabelsSaved[chan] != null) el.textContent = jamLabelsSaved[chan];
  }
  if (!on) jamLabelsSaved = null;
}
// Strips 1 and 2 carry the jam stereo (Bill 2026-12-10: "Play in simpleStem doesn't unmute the 1+2 channels"). Whatever the
// last song left on them (a mute, a fader at 0, MPL switched on, a solo on a strip that is hidden in jam mode) would keep
// the track silent, so the jam makes them audible: strips 1-2 unmuted, a fader at 0 raised to 50%, MPL off on them, and
// every solo dropped (a solo on another strip silences these two).
function jamMakeHeard() {
  for (const chan of ['vocals', 'drums']) {
    mixerState.muted[chan] = false;
    if (!(mixerState.volumes[chan] > 0.05)) mixerState.volumes[chan] = 0.5;
    const mute = document.getElementById(`mute-${chan}`), fader = document.getElementById(`fader-${chan}`), val = document.getElementById(`val-${chan}`);
    if (mute) mute.classList.remove('active');
    if (fader) fader.value = mixerState.volumes[chan];
    if (val) val.textContent = `${Math.round(mixerState.volumes[chan] * 100)}%`;
    try {
      if (typeof mplStripMode === 'function' && mplStripMode(chan) !== 'off') { if (chan === 'drums') mplDrumsStripOff(); else mplPartOff(chan); }
    } catch (e) { console.warn('[jam] MPL off failed for', chan, e); }
  }
  const unsolo = document.getElementById('btn-clear-all-solos');
  if (unsolo) unsolo.click();
  applyMixerVolumes();
  saveMixerState();
}
async function engageJam(j) {
  if (!j || !j.file) return;
  try { initAudioCtx(); } catch (e) {}
  if (audioCtx && audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (e) {} }
  if (drumMachineActive) { try { disengageDrumMachine(); } catch (e) {} }
  if (backingTrackActive) { try { disengageBackingTrack(); } catch (e) {} }
  if (typeof mplDrumsActive !== 'undefined' && mplDrumsActive) { try { disengageMplDrums(); } catch (e) {} }
  try { stopLooperIfActive(); } catch (e) {}
  if (isPlaying || Object.values(audioElements).some(audioHasSrc)) { try { stopAudio(); } catch (e) {} }
  if (!wireJamIntoStrips()) {
    showToast('The audio engine is not running yet — click anywhere on this page, then press Play in Mark5 again.', 6000);
    return;
  }
  // kind 'source' = a library song's original stereo (SOURCE pill); 'song'
  // is that song, so the 6 STEMS / SOURCE pills can go back to it.
  const kind = j.kind || 'jam';
  jamMode = { id: j.id, file: j.file, title: j.title || j.id, channel: j.channel || '', url: j.url,
              duration: j.duration || null, kind, song: j.song || null };
  const url = j.srcUrl || `/api/audio/jam/${encodeURIComponent(j.file)}`;
  // A stand-in "song" so the transport, header and waveform have something
  // to show; it has no folder, so markers / automation / lyrics stay idle.
  currentSong = { id: 'jam-' + j.id, type: 'jam', title: jamMode.title, artist: jamMode.channel,
                  folderName: null, stems: {}, loops: [], duration: jamMode.duration };
  window.currentSong = currentSong;
  automationCurrentBase = null;
  automationEvents = [];
  automationSections = [];
  try { renderAutomationLane(); } catch (e) {}
  try { showSeamPanel(false); } catch (e) {}
  if (els.playerIdle) els.playerIdle.style.display = 'none';
  if (els.playerActive) els.playerActive.style.display = 'block';
  if (els.trackTitle) els.trackTitle.textContent = jamMode.title;
  if (els.trackArtist) {
    els.trackArtist.textContent = kind === 'source'
      ? `${jamMode.channel ? jamMode.channel + ' · ' : ''}original stereo (SOURCE)`
      : (jamMode.channel ? `${jamMode.channel} · YouTube` : 'YouTube');
  }
  if (els.mixerContainer) els.mixerContainer.style.display = 'block';
  CHANNELS.forEach(chan => {
    const strip = document.querySelector(`.${chan}-strip`);
    if (strip) strip.style.display = (chan === 'vocals' || chan === 'drums') ? 'flex' : 'none';
  });
  setJamStripLabels(true);
  jamMakeHeard();
  const el = ensureBackingTrackEl();
  el.src = url;
  el.currentTime = j.startAt || 0;
  backingTrackActive = true;
  try { applyRateToBackingTrack(); } catch (e) {}
  try { applyMixerVolumes(); } catch (e) {}
  if (j.autoplay !== false) el.play().catch(e => { console.warn('[jam] play failed:', e); showToast('Press Play to start the jam track.'); });
  if (typeof window.setWaveformStems === 'function') {
    window.songBpmHint = null;
    window.setWaveformStems({ __m4a__: url });
  }
  try { updateModePills(); updateTransportIcon(); } catch (e) {}
  if (kind === 'source') {
    showToast(`SOURCE: original stereo of "${jamMode.title}" on strips 1–2 — stems, automation and looper are off`, 5000);
    return;
  }
  showToast(`"${jamMode.title}" as-is on strips 1–2 (SRC L / SRC R) — Output Routing spreads it over the amps`, 5000);
}
function exitJam() {
  if (!jamMode) return;
  try { if (backingTrackEl) { backingTrackEl.pause(); backingTrackEl.removeAttribute('src'); backingTrackEl.load(); } } catch (e) {}
  backingTrackActive = false;
  unwireJamFromStrips();
  setJamStripLabels(false);
  const wasJam = jamMode.kind === 'jam';
  jamMode = null;
  try { updateModePills(); updateTransportIcon(); } catch (e) {}
  if (wasJam && jamChannel) { try { jamChannel.postMessage({ type: 'jam-ended' }); } catch (e) {} }
}
if (jamChannel) {
  jamChannel.onmessage = (ev) => {
    const m = ev.data || {};
    if (m.type === 'play' && m.file) {
      jamChannel.postMessage({ type: 'ack', id: m.id });
      engageJam(m);
    } else if (m.type === 'loadSong' && m.base) {
      jamChannel.postMessage({ type: 'ack', id: m.id || m.base });
      loadSongByBase(m.base, true);
    }
  };
  // The Jam tab's muted video follows this clock.
  setInterval(() => {
    if (!jamMode || jamMode.kind !== 'jam' || !backingTrackEl) return;
    try {
      jamChannel.postMessage({ type: 'clock', id: jamMode.id, t: backingTrackEl.currentTime || 0,
                               playing: !backingTrackEl.paused, rate: backingTrackEl.playbackRate || 1 });
    } catch (e) {}
  }, 250);
}
// Opened as /#jam=<videoId> (the Jam tab found no Performer open): offer a
// start button — the browser needs a click on THIS page before it plays.
(function jamFromHash() {
  const m = (location.hash || '').match(/^#jam=([\w-]{11})$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  const id = m[1];
  const go = async () => {
    try {
      const j = await fetch('/api/jam/status/' + id).then(r => r.json());
      if (j && j.state === 'ready') engageJam(j);
      else showToast('The track is not ready yet — press Play in Mark5 in the Browse audio window again.');
    } catch (e) { showToast('Could not reach the jam track.'); }
  };
  const b = document.createElement('button');
  b.className = 'jam-start-overlay';
  b.textContent = '🎧 Start the backing track';
  b.addEventListener('click', () => { b.remove(); go(); });
  const add = () => document.body.appendChild(b);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();
document.addEventListener('click', (e) => {
  const b = e.target && e.target.closest ? e.target.closest('#jam-open-btn') : null;
  if (!b) return;
  e.preventDefault();
  // Its own browser window, opening on a YouTube backing-track search.
  window.open('/jam.html', 'simplestem-jam', 'popup=yes,width=1280,height=860');
});

// ↻ beside the song count (Bill 2026-11-29): reload the song library now. The page
// otherwise loads it once, and again when a song you submitted arrives.
document.addEventListener('click', async (e) => {
  const b = e.target && e.target.closest ? e.target.closest('#btn-reload-library') : null;
  if (!b || b.disabled) return;
  b.disabled = true;
  try { await fetchLibrary(true); if (typeof renderGigSidebar === 'function') renderGigSidebar(); }
  finally { b.disabled = false; }
});

// Track every URL the operator submits in this session so we can show
// per-submission status. Persists to localStorage so a page reload
// doesn't lose what you were watching. Entries:
//   { url, videoId, title, status, submittedAt, lastSeenAt }
// Status values: 'pasted' | 'librarian' | 'queued' | 'rendering' | 'done' | 'failed'
const INGEST_KEY = 'simpleStem.ingestWatch.v1';
function loadIngestWatch() {
  try { return JSON.parse(localStorage.getItem(INGEST_KEY) || '[]') || []; }
  catch (e) { return []; }
}
function saveIngestWatch(arr) {
  try { localStorage.setItem(INGEST_KEY, JSON.stringify(arr.slice(-12))); }
  catch (e) {}
}
function extractVideoId(url) {
  let m;
  if ((m = url.match(/[?&]v=([\w-]{6,})/)))           return m[1];
  if ((m = url.match(/youtu\.be\/([\w-]{6,})/)))      return m[1];
  if ((m = url.match(/\/shorts\/([\w-]{6,})/i)))      return m[1];
  if ((m = url.match(/status\/(\d{6,})/)))            return 'tw' + m[1];
  return url.slice(-12);
}
function renderIngestTracker() {
  const el = document.getElementById('ingest-tracker');
  if (!el) return;
  const watch = loadIngestWatch();
  // Auto-archive entries stuck at 'pasted' for >2 hours — most likely
  // the video DID complete but the videoId never matched a library row
  // (CATALOG.json on the Performer can lag the Librarian's catalog
  // rebuild). After the timeout we drop them from the visible list and
  // from localStorage so the panel doesn't accumulate indefinitely.
  const STALE_MS = 2 * 60 * 60 * 1000;   // 2 hours
  const now = Date.now();
  const pruned = watch.filter(w => {
    // A song that has arrived in the library leaves the tracker at once
    // (Bill 2026-11-29): the tracker is for what is still on its way.
    if (w.status === 'done') return false;
    // Every other row goes a day after it was submitted, or sooner with
    // "clear all".
    if (now - (w.submittedAt || 0) > 24 * 60 * 60 * 1000) return false;
    if (w.status === 'pasted' || w.status === 'librarian') {
      // Stale 'pasted'/'librarian' — assume it landed and we missed it.
      if (now - (w.submittedAt || 0) > STALE_MS) return false;
    }
    return true;
  });
  if (pruned.length !== watch.length) {
    saveIngestWatch(pruned);
  }
  const active = pruned;
  if (!active.length) { el.innerHTML = ''; el.classList.remove('show'); return; }
  el.classList.add('show');
  // Only the three most recent submissions are listed (Bill 2026-11-29).
  el.innerHTML = active.slice(-3).reverse().map(w => {
    const dotCls = w.status === 'failed'    ? 'err'
                 : w.status === 'rendering' ? 'busy'
                 : 'pending';
    const name = w.title ? (w.title + (w.artist ? ' — ' + w.artist : '')) : (w.videoId || w.url.slice(0, 40));
    const vid = (w.title && w.videoId) ? ` <span class="ingest-vid">${escapeHtml(w.videoId)}</span>` : '';
    const stageLabel = ({
      pasted:     'submitted',
      librarian:  'reading metadata',
      queued:     'queued for stems',
      rendering:  w.phase ? `fetching · ${w.phase}` : 'fetching',
      failed:     'failed',
    })[w.status] || w.status;
    return `<div class="ingest-row">
      <span class="ingest-dot ${dotCls}"></span>
      <span class="ingest-label" title="${escapeHtml(w.url)}">${escapeHtml(name)}${vid}</span>
      <span class="ingest-stage">${escapeHtml(stageLabel)}</span>
    </div>`;
  }).join('');
  // Append a clear-all link at the bottom so the operator can nuke
  // stuck rows immediately instead of waiting for the 2-hour timeout.
  el.innerHTML += `<div class="ingest-row ingest-clear-row"><a id="ingest-clear-all" class="ingest-clear-link" href="#" title="Remove all rows from the tracker. Doesn't affect the queue or library — just the visible list.">clear all</a></div>`;
  const clr = document.getElementById('ingest-clear-all');
  if (clr) clr.addEventListener('click', (e) => {
    e.preventDefault();
    saveIngestWatch([]);
    renderIngestTracker();
  });
}
let ingestLibAt = 0;          // when pollIngestWatch last asked for the library list
let ingestQueueBusy = false;  // the ingest queue had something in it at the last poll
async function pollIngestWatch() {
  const watch = loadIngestWatch();
  // Rows that are finished or failed need nothing more from the server
  // (Bill 2026-11-29); before, every listed row kept the poll going.
  const open = w => w.status !== 'done' && w.status !== 'failed';
  if (!watch.some(open)) return;
  let q, lib = null;
  try { q   = await fetch('/api/queue').then(r => r.json()); } catch (e) { return; }
  const incomingIds = new Set((q.incoming || []).map(f => extractVideoId(f)));
  const queuedIds   = new Set((q.queued   || []).map(j => extractVideoId(j.name || '')));
  const failedIds   = new Set((q.failed   || []).map(f => extractVideoId(f)));
  const processing  = q.processing || null;
  const procId = processing ? extractVideoId(processing.song || processing.job || '') : null;
  // The library list is about 1 MB, so it is asked for only when a row may
  // have finished: the queue has just emptied, or a minute has gone by
  // since the last look.
  const busy = !!(processing || (q.incoming || []).length || (q.queued || []).length);
  const emptied = ingestQueueBusy && !busy;
  ingestQueueBusy = busy;
  if (emptied || Date.now() - ingestLibAt > 60000) {
    ingestLibAt = Date.now();
    try { lib = await fetch('/api/library').then(r => r.json()); } catch (e) {}
  }
  const libSongs = (lib && lib.songs) || [];

  let changed = false, arrived = false;
  for (const w of watch) {
    const prev = w.status;
    if (failedIds.has(w.videoId)) w.status = 'failed';
    else if (procId && procId === w.videoId) {
      w.status = 'rendering';
      w.phase  = processing && processing.phase || '';
    }
    else if (queuedIds.has(w.videoId)) w.status = 'queued';
    else if (incomingIds.has(w.videoId)) w.status = 'librarian';
    // Match a finished song against this submission. Three ways, fastest
    // first: (a) exact videoId field on the library row (added server-side
    // by scanStems' source_url parser); (b) source_url substring; (c) the
    // legacy folder-name substring kept for songs ingested before scanStems
    // emitted source_url. Once any match hits, the row is done and the
    // renderer takes it off the tracker.
    else if (libSongs.some(s =>
        (w.videoId && s.videoId === w.videoId)
        || (w.videoId && (s.source_url || '').includes(w.videoId))
        || (w.videoId && (s.folderName || s.base || '').toLowerCase().includes(w.videoId.toLowerCase()))
    )) {
      if (w.status !== 'done') arrived = true;
      w.status = 'done';
    }
    if (w.status !== prev) {
      changed = true;
      w.lastSeenAt = Date.now();
    }
  }
  if (changed) saveIngestWatch(watch);
  renderIngestTracker();
  if (arrived) fetchLibrary();   // the new song joins the table without a page reload
}

async function enqueueUrl() {
  const url = (els.ytUrl.value || '').trim();
  if (!url) return;
  els.btnEnqueue.disabled = true;
  try {
    const res = await fetch('/api/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to queue');
    els.ytUrl.value = '';
    // Track this submission so the ingest tracker can follow it.
    const watch = loadIngestWatch();
    watch.push({
      url,
      videoId: extractVideoId(url),
      status: 'pasted',
      submittedAt: Date.now(),
      lastSeenAt: Date.now(),
    });
    saveIngestWatch(watch);
    renderIngestTracker();
    fetchIngestTitle(extractVideoId(url), url);
    // Poll fast for the first 30s, then back off.
    setTimeout(pollIngestWatch, 1500);
    setTimeout(pollIngestWatch, 4000);
    setTimeout(pollIngestWatch, 10000);
    refreshQueue();
  } catch (e) {
    if (els.queueStatus) els.queueStatus.innerHTML =
      `<span class="queue-err">${e.message}</span>`;
  } finally {
    els.btnEnqueue.disabled = false;
  }
}
// Steady-state poll: every 8 s any active submission is reconciled
// against /api/queue and /api/library so the operator sees progress.
setInterval(pollIngestWatch, 8000);
window.addEventListener('DOMContentLoaded', () => { renderIngestTracker(); pollIngestWatch(); });

async function refreshQueue() {
  if (!els.queueStatus) return;
  try {
    const res = await fetch('/api/queue');
    if (!res.ok) return;
    renderQueue(await res.json());
  } catch (e) { /* server may be busy; leave last state */ }
}

function renderQueue(q) {
  const el = els.queueStatus;
  const chips = [];
  if (q.processing) {
    const s = q.processing.song || q.processing.job || 'a song';
    const ph = q.processing.phase ? ` · ${q.processing.phase}` : '';
    const since = q.processing.phase_since ? ` (since ${q.processing.phase_since})` : '';
    chips.push(`<span class="queue-chip processing" title="rendering${since}">⚙ ${s}${ph}</span>`);
  }
  const incoming = (q.incoming || []).length;
  if (incoming) chips.push(`<span class="queue-chip">⏳ ${incoming} awaiting metadata</span>`);
  for (const j of (q.queued || [])) {
    chips.push(`<span class="queue-chip">▦ ${j.name}${j.type === 'setlist' ? ` (${j.songs})` : ''}</span>`);
  }
  // Webloc-stage failures (yt-dlp couldn't fetch / metadata couldn't be
  // built). Hover tells the operator what to do.
  // A failed link stays on Drive until someone deletes the .failed file, so the chip can be dismissed
  // here (bug sweep 2026-11-23): click it and it stays away until a NEW link fails.
  const failedSeen = (() => { try { return new Set(JSON.parse(localStorage.getItem(WEBLOC_FAILED_SEEN_KEY) || '[]')); } catch (e) { return new Set(); } })();
  const failedNames = (q.failed || []).filter(n => !failedSeen.has(String(n)));
  const failedWeblocs = failedNames.length;
  if (failedWeblocs) {
    chips.push(
      `<span class="queue-chip queue-err" data-webloc-failed="${escapeHtml(JSON.stringify(failedNames))}" style="cursor:pointer" ` +
      `title="${failedWeblocs} .webloc file(s) in INCOMING_WEBLOC/ couldn't be processed — usually yt-dlp got a 403 / video deleted / age-restricted. Fix the URL and re-drop it. CLICK to dismiss this notice (it comes back only when another link fails); the .failed file stays in ~/ClaudeDrive/simpleStem/INCOMING_WEBLOC/ until you delete it.">` +
      `✕ ${failedWeblocs} webloc failed</span>`
    );
  }
  // Ingest-stage failures (download failed / source.wav corrupt).
  const failedRenders = q.failedRenders || 0;
  if (failedRenders) {
    chips.push(
      `<span class="queue-chip queue-err" ` +
      `title="${failedRenders} song(s) failed during ingest. The job files are quarantined in STEM_QUEUE/_failed/. Most often a failed download or a malformed source.wav. To retry: move the JSON files back up one level (out of _failed/) — the queue runner will pick them up. To dismiss: delete them.">` +
      `✕ ${failedRenders} render(s) failed</span>`
    );
  }
  el.innerHTML = chips.length ? chips.join(' ') : '<span class="queue-idle">Queue empty</span>';
}

// Pick the variant a bare 'play this song' action should use. Default
// preference for live + practice use is the -V-G m4a (vocals + guitar
// dropped — the band's most-used mix). Fallbacks in descending usefulness.
// Used by: library row click, inline play button on each row, sidebar
// setlist song click. Format chips and the variant picker still load
// their explicit variant.
// Pick which variant to play when the user clicks a song row or moves to
// the next setlist song. Honors the user's last explicit choice if possible
// (persisted in localStorage as `bt_last_variant_code`) so switching songs
// keeps the same mode — e.g. always stay in STEMS, or always play -V-G.
function preferredPlayVariant(merged) {
  if (!merged || !merged.variants) return merged && merged.primary;
  const byCode = code => {
    if (code === 'STEMS') return merged.variants.find(v => v.type === 'stems');
    return merged.variants.find(v => v.type === 'm4a' && v.variantCode === code);
  };
  // STEMS-first. The portal is the stage mixer; the -V / -V-G / -V-G-B / DO
  // m4a variants are EZPerformer-only artifacts and should not auto-load
  // here. Previously the "last variant code" preference would stick on an
  // m4a code and force later songs into m4a backing-track mode, hiding the
  // stem mixer for songs that actually had stems. Now STEMS wins whenever
  // it exists; lastCode is only honored for songs that don't have STEMS.
  const stems = byCode('STEMS');
  if (stems) return stems;
  let lastCode = null;
  try { lastCode = localStorage.getItem('bt_last_variant_code'); } catch (e) {}
  if (lastCode && lastCode !== 'STEMS') {
    const match = byCode(lastCode);
    if (match) return match;
  }
  return byCode('-V-G') || byCode('-V-G-B') || byCode('-V') ||
         byCode('FULL')  || merged.primary;
}

// Remember the variant code each time the user explicitly loads a song so
// the next preferredPlayVariant() call honors that choice.
function rememberLastVariantCode(v) {
  if (!v) return;
  const code = v.type === 'stems' ? 'STEMS' : v.variantCode;
  if (!code) return;
  try { localStorage.setItem('bt_last_variant_code', code); } catch (e) {}
}

// Update the small caption under the library-load spinner. Helps the
// operator distinguish "server is up but library still warming" from
// "server isn't answering at all" — at the park we had nothing but a
// silent wheel and no visibility into what stage was stuck.
function setLibrarySpinnerCaption(text) {
  if (els.librarySpinnerCaption) els.librarySpinnerCaption.textContent = text;
}

// Parallel /api/health probe so the caption reflects server state in
// real time. /api/library can sit for a while on first boot (Drive copy,
// catalog mirror, etc.); /api/health is cheap and answers immediately.
async function probeHealthForCaption() {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    if (!r.ok) { setLibrarySpinnerCaption(`Server returned ${r.status} — try Restart`); return; }
    const h = await r.json();
    if (h.libraryReady) {
      setLibrarySpinnerCaption(`Server ready — receiving ${h.librarySongs} songs…`);
    } else {
      setLibrarySpinnerCaption(`Server up (pid ${h.pid}, ${Math.round(h.uptimeMs/1000)}s) — library still warming…`);
    }
  } catch (e) {
    setLibrarySpinnerCaption('Server unreachable — try Restart');
  }
}

// Fetch songs from server. force (the ↻ button): the server reads its catalog again first.
async function fetchLibrary(force) {
  setLibrarySpinnerCaption('Requesting /api/library…');
  // Stage-2 probe: if /api/library hasn't responded in 1.5s, ping /api/health
  // so the caption shows whether the server itself is alive. Repeats every
  // 3s while the library fetch is still pending.
  const healthTimer = setTimeout(function tick() {
    probeHealthForCaption();
    healthTimer._h = setTimeout(tick, 3000);
  }, 1500);
  const clearHealthTimer = () => { try { clearTimeout(healthTimer); clearTimeout(healthTimer._h); } catch (e) {} };
  try {
    const res = await fetch(force ? '/api/library?refresh=1' : '/api/library');
    clearHealthTimer();
    if (!res.ok) throw new Error('Failed to load library');
    setLibrarySpinnerCaption('Parsing library response…');
    const data = await res.json();
    
    // Raw entries (one per file/folder)
    songLibrary = data.songs;

    // Merge entries that represent the same song across formats
    // (STEMS folder + M4A variants). Keyed by lowercase "title|artist".
    mergedLibrary = mergeByTitleArtist(songLibrary);
    mergedLibrary.sort((a, b) => a.title.localeCompare(b.title));
    window.mergedLibrary = mergedLibrary;   // voice control + split methods read this
    renderLoopBank();

    filteredLibrary = mergedLibrary.filter(song => !isJamLibraryRow(song));

    // Heal stale "failed to load" markers on songs that now have valid
    // cached stems. Stops greyed rows from sticking after a successful
    // re-cache or a fix that landed since the marker was set.
    try {
      const healed = healStaleFailedMarkers();
      if (healed) console.log(`[failed-songs] healed ${healed} stale marker(s)`);
    } catch (e) {}

    // First-time library load → try to restore the last-loaded song. This
    // runs once per page load; subsequent library refreshes (queue runner
    // pings) don't re-trigger it.
    if (!window._restoredLastSong) {
      window._restoredLastSong = true;
      try {
        const lastBase = localStorage.getItem(LAST_SONG_BASE_KEY);
        if (lastBase) {
          const merged = mergedLibrary.find(m => {
            const sv = m.variants.find(v => v.type === 'stems');
            return sv && sv.folderName === lastBase;
          });
          if (merged) {
            const v = preferredPlayVariant(merged);
            // silentRestore: load src but skip the buffering watchdog +
            // failure toast. Chrome's autoplay policy blocks media-element
            // fetch until the FIRST user gesture, so the 3-s timeout
            // would always fire on auto-restore even with perfectly
            // cached files. The next user click re-engages the watchdog.
            if (v) loadSong(v, { autoplay: false, silentRestore: true });
          }
        }
      } catch (e) { console.warn('[restore] last song failed:', e); }
    }
    
    renderStats(data.stats);
    applyLibrarySort();
    renderLibrary();
    setupLibrarySortHandlers();
    populateKeyFilter(data.songs);

    // Fresh-stems pills: fetch the to-do list in the background and
    // repaint the library once it lands (non-blocking — the library is
    // already usable without the pills).
    fetch('/api/fresh').then(r => r.ok ? r.json() : { entries: [] }).then(d => {
      freshBases = new Set((d.entries || []).map(e => e.base));
      if (freshBases.size && typeof renderLibrary === 'function') renderLibrary();
    }).catch(() => {});
    
    let ageStr = '';
    if (data.scannedAt)       ageStr += ` · scanned ${timeAgo(data.scannedAt)}`;
    if (data.checkedAt && data.checkedAt !== data.scannedAt) ageStr += ` (checked ${timeAgo(data.checkedAt)})`;
    if (data.sourceMtimes && data.sourceMtimes.stems) {
      ageStr += ` · folder mtime ${timeAgo(data.sourceMtimes.stems)}`;
    }
    els.countLabel.textContent = `Found ${mergedLibrary.length} songs${ageStr}`;

    // Fresh library data is loaded — refresh cache chips immediately rather
    // than waiting for the next poll tick (which could be up to 4–20s away).
    if (typeof cacheStatusRefresh === 'function') cacheStatusRefresh();
  } catch (err) {
    clearHealthTimer();
    console.error('[fetchLibrary]', err);
    setLibrarySpinnerCaption(`Failed: ${err && err.message || err}`);
    // The catch handler used to call lucide.createIcons() unconditionally.
    // If Lucide failed to load (was a CDN script pre-bundling), that call
    // threw on top of the original error and the operator saw a blank
    // page instead of the diagnostic message. Guard the icon refresh and
    // include the underlying error text so future failures are debuggable
    // without DevTools.
    els.songListBody.innerHTML = `
      <div class="empty-state">
        <i data-lucide="alert-triangle" class="text-red" style="width: 48px; height: 48px;"></i>
        <h2>Error Loading Library</h2>
        <p>Couldn't reach the construction-kit server (port 3000). Make sure performer.sh is running.</p>
        <pre style="font-size:11px;opacity:0.7;margin-top:8px;max-width:80%;white-space:pre-wrap;">${escapeHtml(String(err && err.message || err))}</pre>
      </div>
    `;
    try { if (window.lucide) lucide.createIcons(); } catch (e) {}
  }
}

// Group raw song entries (stems folders + m4a files) by (title, artist).
// Returns one item per unique song, with a `variants` array containing the
// underlying raw entries. The 'primary' is the stems variant if present,
// otherwise the first m4a. BPM/Key/Duration are inherited from primary.
// Jam-track rows (metadata library:"jam", set by the Jam page's "Import as:
// Jam track", Bill 2026-11-08) stay out of the Song Library view. They are
// still in mergedLibrary so the Jam Tracks tab's "Stems" button, setlists and
// voice control can load them by base.
function isJamLibraryRow(song) {
  return !!(song && song.variants && song.variants.some(v => v.library === 'jam'));
}

function mergeByTitleArtist(rawSongs) {
  const norm = s => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  // Task #150 (defensive): older CATALOG.json rows may still carry
  // `rhythm` and `source` keys. Strip them here so currentSong.stems
  // consistently exposes only the six mixable stems.
  const SIX_STEMS = ['vocals','drums','bass','guitar','piano','other'];
  for (const s of rawSongs) {
    if (s && s.stems && typeof s.stems === 'object') {
      const clean = {};
      for (const k of SIX_STEMS) if (k in s.stems) clean[k] = s.stems[k];
      s.stems = clean;
    }
  }
  const groups = new Map();
  for (const s of rawSongs) {
    const key = `${norm(s.title)}|${norm(s.artist)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const merged = [];
  for (const [key, variants] of groups) {
    // Sort variants: stems first, then m4a variants in a sensible order
    variants.sort((a, b) => {
      const order = { STEMS: 0, FULL: 1, '-V': 2, '-V-G': 3, '-V-B': 4, '-V-G-B': 5, DO: 6 };
      return (order[a.variantCode] ?? 9) - (order[b.variantCode] ?? 9);
    });
    // Dedupe by (type, variantCode) — when multiple files map to the same
    // variant (e.g. several FULL-suffix m4as for one song), show one chip.
    // Prefer a cached entry over an uncached one so the chip lights up.
    const seen = new Map();
    for (const v of variants) {
      const code = `${v.type}:${v.variantCode}`;
      const prev = seen.get(code);
      if (!prev || (v.cached && !prev.cached)) seen.set(code, v);
    }
    const dedupedVariants = [...seen.values()];
    const primary = dedupedVariants[0];
    merged.push({
      id: `merged-${key}`,
      type: 'merged',
      title: primary.title,
      artist: primary.artist,
      practiceBpm: primary.practiceBpm,
      originalBpm: primary.originalBpm,
      key: primary.key,
      duration: primary.duration,
      variants: dedupedVariants,
      primary
    });
  }
  return merged;
}

// Update the library cache contract banner. Visible only when the library
// has at least one uncached song. Shows the cached/total ratio + a
// one-click Flash Cache action. The button reuses runFlashCache, which
// already handles progress polling.
function updateLibraryCacheBanner(stats) {
  const banner = document.getElementById('library-cache-banner');
  const textEl = document.getElementById('library-cache-banner-text');
  const btnEl  = document.getElementById('library-cache-banner-action');
  if (!banner || !textEl || !btnEl) return;
  const total = stats && (stats.totalSongs || 0);
  const cached = stats && (typeof stats.cachedSongs === 'number' ? stats.cachedSongs : null);
  const uncached = stats && (typeof stats.uncachedSongs === 'number' ? stats.uncachedSongs : null);
  // Server didn't include the stats yet (older payload) — hide the banner.
  if (cached == null || uncached == null) { banner.style.display = 'none'; return; }
  if (uncached <= 0) { banner.style.display = 'none'; return; }
  textEl.innerHTML = `<strong>${cached} of ${total}</strong> songs cached — ` +
                     `<strong>${uncached}</strong> need caching before the next gig.`;
  banner.style.display = 'flex';
  if (!btnEl._wired) {
    btnEl._wired = true;
    btnEl.addEventListener('click', (e) => runFlashCache(!!e.shiftKey, btnEl));
  }
}

// Render library stats
function renderStats(stats) {
  updateLibraryCacheBanner(stats);
  els.statSongs.textContent = stats.totalSongs;
  els.statStems.textContent = stats.totalStems;
  els.statArtists.textContent = stats.artistCount;
  
  const totalWithBpm = stats.bpmDistribution.slow + stats.bpmDistribution.medium + stats.bpmDistribution.fast;
  
  if (totalWithBpm > 0) {
    const slowPct = (stats.bpmDistribution.slow / totalWithBpm) * 100;
    const medPct = (stats.bpmDistribution.medium / totalWithBpm) * 100;
    const fastPct = (stats.bpmDistribution.fast / totalWithBpm) * 100;
    
    els.barSlow.style.width = `${slowPct}%`;
    els.barMedium.style.width = `${medPct}%`;
    els.barFast.style.width = `${fastPct}%`;
    
    els.countSlow.textContent = stats.bpmDistribution.slow;
    els.countMedium.textContent = stats.bpmDistribution.medium;
    els.countFast.textContent = stats.bpmDistribution.fast;
  }
  
  // Render Key Signature counts (read-only, sorted by count desc). Used to
  // be clickable filter pills, but the count is what's useful — clicking
  // duplicates what the Key dropdown already does and just adds noise.
  const statsCard = document.querySelector('.tempo-dist-card');
  const keys = Object.keys(stats.keyDistribution).sort(
    (a, b) => (stats.keyDistribution[b] || 0) - (stats.keyDistribution[a] || 0) || a.localeCompare(b)
  );
  // Replace any previously-rendered key block.
  document.querySelectorAll('.lib-stat-block').forEach(el => el.remove());
  if (keys.length > 0 && statsCard) {
    const block = document.createElement('div');
    block.className = 'lib-stat-block lib-stat-keys';
    const h = document.createElement('h4');
    h.className = 'sub-title';
    h.innerHTML = '<i data-lucide="key" style="width:12px;display:inline;vertical-align:middle;margin-right:4px;"></i> Songs by Key';
    block.appendChild(h);
    const list = document.createElement('div');
    list.className = 'lib-stat-rows';
    keys.forEach(k => {
      const row = document.createElement('div');
      row.className = 'lib-stat-row';
      row.innerHTML = `<span class="lib-stat-name">${escapeHtml(k)}</span><span class="lib-stat-count">${stats.keyDistribution[k]}</span>`;
      list.appendChild(row);
    });
    block.appendChild(list);
    statsCard.appendChild(block);
  }
  // Singer counts (Bill / Matt / Dan / JD / All / (unassigned)). Read-only.
  if (statsCard && stats.singerDistribution) {
    const block = document.createElement('div');
    block.className = 'lib-stat-block lib-stat-singers';
    const h = document.createElement('h4');
    h.className = 'sub-title';
    h.innerHTML = '<i data-lucide="mic" style="width:12px;display:inline;vertical-align:middle;margin-right:4px;"></i> Songs by Singer';
    block.appendChild(h);
    const list = document.createElement('div');
    list.className = 'lib-stat-rows';
    const order = ['Bill', 'Matt', 'Dan', 'JD', 'All'];
    const seen = new Set();
    const drop = (name, label) => {
      const n = stats.singerDistribution[name] || 0;
      if (!n) return;
      const row = document.createElement('div');
      row.className = 'lib-stat-row';
      row.innerHTML = `<span class="lib-stat-name">${escapeHtml(label || name)}</span><span class="lib-stat-count">${n}</span>`;
      list.appendChild(row);
      seen.add(name);
    };
    order.forEach(name => drop(name));
    // Anything not in the canonical order (e.g. "(unassigned)" or freeform) gets dropped after.
    Object.keys(stats.singerDistribution)
      .filter(k => !seen.has(k))
      .sort((a, b) => stats.singerDistribution[b] - stats.singerDistribution[a])
      .forEach(k => drop(k));
    block.appendChild(list);
    statsCard.appendChild(block);
  }
  lucide.createIcons();
}

// Populate keys filter dropdown
function populateKeyFilter(songs) {
  const keys = [...new Set(songs.map(s => s.key).filter(Boolean))].sort();
  els.filterKey.innerHTML = '<option value="">Any Key</option>';
  keys.forEach(k => {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = k;
    els.filterKey.appendChild(opt);
  });
}

// Library column sort. Tracks the active sort key (title / artist /
// duration / bpm / key / singer / drum) and direction. Clicking a header
// the first time sorts ascending; clicking it again flips to descending;
// clicking a third time clears the sort and returns to the default
// (alphabetical by title). The sort applies to filteredLibrary so it
// works alongside search + key/tempo filters.
let librarySortKey = null;       // null = default (title ASC)
let librarySortDir = 'asc';      // 'asc' | 'desc'

function librarySortValue(m, key) {
  const stems = m.variants && m.variants.find(v => v.type === 'stems');
  switch (key) {
    case 'title':    return (m.title || '').toLowerCase();
    case 'artist':   return (m.artist || '').toLowerCase();
    case 'duration': return (typeof m.duration === 'number' && Number.isFinite(m.duration)) ? m.duration : -1;
    case 'bpm':      return (typeof m.practiceBpm === 'number' && m.practiceBpm > 0) ? m.practiceBpm : -1;
    case 'key':      return (m.key || '').toLowerCase();
    case 'grade':    return songMark(stems && stems.folderName).g;
    case 'singer':   return songMark(stems && stems.folderName).s;
    case 'drum':     return (stems && stems.drum_pattern || '').toLowerCase();
    case 'plays': {
      const p = (stems && stems.play_count) || m.play_count || 0;
      return Number(p) || 0;
    }
    case 'lastplayed': {
      // Days since last played, as a number: the first click lists the most
      // recently played first (0d, 1d, 2d …) with never-played (∞) at the
      // end; the second click reverses it (Bill 2026-11-28).
      const lastAt = stems && stems.last_played_at;
      if (!lastAt) return Number.MAX_SAFE_INTEGER;
      return Math.max(0, Math.floor((Date.now() - new Date(lastAt).getTime()) / 86400000));
    }
    case 'age': {
      // Time since the stems were made, so the first click lists the
      // newest songs first (Bill 2026-11-29).
      // A song still waiting for its stems has no date yet and is the newest of all.
      const at = stems && stems.stemmed_at;
      return at ? Date.now() - new Date(at).getTime() : (stems && stems.awaitingStems ? 0 : Number.MAX_SAFE_INTEGER);
    }
    default:         return (m.title || '').toLowerCase();
  }
}
function applyLibrarySort() {
  if (!librarySortKey) {
    filteredLibrary.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    return;
  }
  const dir = librarySortDir === 'desc' ? -1 : 1;
  filteredLibrary.sort((a, b) => {
    const va = librarySortValue(a, librarySortKey);
    const vb = librarySortValue(b, librarySortKey);
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
    return String(va).localeCompare(String(vb)) * dir;
  });
}
function updateSortHeaderIndicators() {
  document.querySelectorAll('.song-table-header [data-sort]').forEach(el => {
    el.classList.remove('sort-asc', 'sort-desc');
    if (librarySortKey && el.dataset.sort === librarySortKey) {
      el.classList.add(librarySortDir === 'desc' ? 'sort-desc' : 'sort-asc');
    }
  });
}
function setupLibrarySortHandlers() {
  document.querySelectorAll('.song-table-header [data-sort]').forEach(el => {
    if (el._sortBound) return;
    el._sortBound = true;
    el.addEventListener('click', () => {
      const key = el.dataset.sort;
      if (librarySortKey !== key) {
        librarySortKey = key;
        librarySortDir = 'asc';
      } else if (librarySortDir === 'asc') {
        librarySortDir = 'desc';
      } else {
        librarySortKey = null;
        librarySortDir = 'asc';
      }
      applyLibrarySort();
      updateSortHeaderIndicators();
      renderLibrary();
    });
  });
  updateSortHeaderIndicators();
}

// Render Song Library Browser
function renderLibrary() {
  if (filteredLibrary.length === 0) {
    els.songListBody.innerHTML = `
      <div class="empty-state">
        <i data-lucide="music-off" style="width: 48px; height: 48px;"></i>
        <h2>No Tracks Found</h2>
        <p>No tracks match your search queries or filters.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  els.songListBody.innerHTML = '';
  
  filteredLibrary.forEach(merged => {
    const primary = merged.primary;
    const row = document.createElement('div');
    const isActive = currentSong && merged.variants.some(v => v.id === currentSong.id);
    // Gig-uncached: zero cached variants on this song (and no drum loops, since
    // those are tiny and play instantly anyway). When body.gig-mode is on, CSS
    // hides these rows entirely so the user can't accidentally click a song
    // that would stall mid-song trying to stream from Drive.
    const hasCachedVariant = merged.variants.some(v => v.cached);
    // Failed rows are flagged via the localStorage failed-songs list (see
    // watchBuffering's onFailure path). Match against any of the song's
    // variant folderNames — usually the stems variant — so the row greys
    // out whether the user opened it as STEMS or as an M4A variant.
    const isFailed = merged.variants.some(v => isSongFailed(v.folderName));
    // Lyrics-installed marker (Bill 2026-10-18). Any variant that carries
    // non-empty lyrics text or lyrics_chunks turns on the orange border.
    const _hasLyrics = merged.variants.some(v => v && (v.lyrics || (Array.isArray(v.lyrics_chunks) && v.lyrics_chunks.length)));
    row.className = `song-row ${isActive ? 'active' : ''} ${hasCachedVariant ? '' : 'gig-uncached'} ${isFailed ? 'song-failed' : ''} ${_hasLyrics ? 'has-lyrics' : ''}`;
    row.dataset.id = merged.id;
    const _stemsForMark = merged.variants.find(v => v.type === 'stems');
    if (_stemsForMark && _stemsForMark.folderName) {
      row.dataset.base = _stemsForMark.folderName;
      const _sg = songMark(_stemsForMark.folderName).s;
      if (_sg) row.classList.add('singer-' + _sg.toLowerCase());
    }

    // Library row checkbox doubles as both:
    //   (a) the legacy Setlist Planner toggle (right-side pane) AND
    //   (b) a batch-add selector for the active gig sidebar setlist.
    // The active gig sidebar renders a ghost row for each batch-selected
    // song; clicking the green + on ANY of those ghost rows commits the
    // whole batch.
    const selectCell = document.createElement('div');
    selectCell.className = 'song-select-cell';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'song-checkbox';
    checkbox.setAttribute('aria-label', 'Select ' + (merged.title || 'song') + (merged.artist ? ' by ' + merged.artist : ''));
    const stemsVarForBatch = merged.variants.find(v => v.type === 'stems');
    const songBaseForBatch = stemsVarForBatch && stemsVarForBatch.folderName;
    // Checkbox is pure batch-select marker.
    // Checked iff the song's base is in the batch selection set.
    checkbox.checked = !!(songBaseForBatch && batchSelectedBases.has(songBaseForBatch));
    checkbox.addEventListener('click', e => e.stopPropagation());
    checkbox.addEventListener('change', () => {
      if (!songBaseForBatch) return;   // unstemmed song can't be batched
      if (checkbox.checked) batchSelectedBases.add(songBaseForBatch);
      else batchSelectedBases.delete(songBaseForBatch);
      if (typeof syncLibrarySelectAll === 'function') syncLibrarySelectAll();
      // Re-render the gig sidebar so ghost rows reflect the new batch.
      // Click any of the green + buttons on those ghosts to commit them
      // all into the active setlist and clear the checkboxes.
      if (typeof renderGigSidebar === 'function') renderGigSidebar();
    });
    selectCell.appendChild(checkbox);

    // Title  (play button on the left starts STEMS variant immediately)
    const titleCell = document.createElement('div');
    titleCell.className = 'song-title-cell';
    // Favorite star: pulls the flag off the stems variant; click toggles.
    const stemsVarForStar = merged.variants.find(v => v.type === 'stems');
    const isFav = !!(stemsVarForStar && stemsVarForStar.favorite);
    const favStarHTML = stemsVarForStar
      ? `<button class="song-fav-star${isFav ? ' on' : ''}" title="${isFav ? 'Favorite — click to unstar' : 'Click to favorite'}">${isFav ? '★' : '☆'}</button>`
      : '';
    // 🆕 pill: song is freshly stemmed and its levels were never saved.
    // Disappears the moment SAVE writes an init event for the song.
    const isFresh = !!(stemsVarForStar && freshBases.has(stemsVarForStar.folderName));
    const dupGroup = libraryDupesOnly ? getDupeGroups().get(merged.id) : null;
    const freshPillHTML = (isFresh
      ? ' <span class="song-fresh-pill" title="Freshly stemmed — set levels and SAVE to clear">NEW</span>'
      : '') + (stemsVarForStar && stemsVarForStar.awaitingStems
      ? ' <span class="song-fresh-pill" style="background:#e67e22;color:#fff" title="This song has its original stereo but no stems yet: it is waiting in the Logic Pro stemming queue. Play gives you the original stereo (SOURCE).">LOGIC QUEUE</span>'
      : '') + (dupGroup
      ? ` <span class="song-fresh-pill" title="Suspected duplicate — rows with the same number look like the same song">DUP ${dupGroup}</span>`
      : '');
    // Orange ring on the play circle: song has pasted lyrics.
    const hasLyrics = !!(stemsVarForStar && stemsVarForStar.lyrics && String(stemsVarForStar.lyrics).trim());
    titleCell.innerHTML = `
      <button class="play-row-btn${hasLyrics ? ' has-lyrics' : ''}${stemsVarForStar && stemsVarForStar.lalal ? ' lalal-stems' : ''}" title="${(hasLyrics ? 'Play stems — lyrics pasted' : 'Play stems') + (stemsVarForStar && stemsVarForStar.lalal ? ' · Premium LALAL.AI stems' : '')}"><i data-lucide="play"></i></button>
      ${favStarHTML}
      <span>${escapeHtml(merged.title)}${isFav ? ' <span class="song-fav-inline" title="Favorite">★</span>' : ''}${freshPillHTML}</span>
    `;
    const favBtn = titleCell.querySelector('.song-fav-star');
    if (favBtn && stemsVarForStar) {
      favBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const newVal = !stemsVarForStar.favorite;
        favBtn.classList.toggle('on', newVal);
        favBtn.textContent = newVal ? '★' : '☆';
        try {
          await fetch(`/api/song/${encodeURIComponent(stemsVarForStar.folderName)}/favorite`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ favorite: newVal }),
          });
          // Reflect on the in-memory variant so subsequent renders match.
          stemsVarForStar.favorite = newVal;
          if (newVal) stemsVarForStar.favorited_at = new Date().toISOString();
        } catch (err) {
          console.warn('[favorite] save failed:', err);
        }
      });
    }
    const playBtn = titleCell.querySelector('.play-row-btn');
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // If the player is currently collapsed, expand it so the mixer is visible
      const sect = els.playerHeroSection;
      if (sect && sect.classList.contains('player-collapsed') && els.btnCollapsePlayer) {
        els.btnCollapsePlayer.click();
      }
      // Play button always plays the preferred variant (-V-G m4a) with
      // autoplay. Row click does the same load WITHOUT autoplay.
      loadSong(preferredPlayVariant(merged), { autoplay: true });
    });

    // Artist
    const artistCell = document.createElement('div');
    artistCell.className = 'song-artist-cell';
    artistCell.textContent = merged.artist;

    // BPM
    const bpmCell = document.createElement('div');
    bpmCell.className = 'song-bpm-cell';
    if (merged.practiceBpm) {
      if (merged.originalBpm) {
        bpmCell.innerHTML = `
          <span>${merged.practiceBpm} BPM</span>
          <span class="bpm-sub">Orig: ${merged.originalBpm}</span>
        `;
      } else {
        bpmCell.textContent = `${merged.practiceBpm} BPM`;
      }
    } else {
      bpmCell.textContent = '--';
    }

    // Key
    const keyCell = document.createElement('div');
    keyCell.className = 'song-key-cell';
    keyCell.textContent = merged.key || '--';

    // Duration cell — mm:ss from the primary variant's duration field.
    // Falls back to '--' when the metadata didn't carry a duration.
    const durationCell = document.createElement('div');
    durationCell.className = 'song-duration-cell';
    const durSec = merged.duration;
    if (typeof durSec === 'number' && Number.isFinite(durSec) && durSec > 0) {
      const mm = Math.floor(durSec / 60);
      const ss = Math.round(durSec - mm * 60);
      durationCell.textContent = `${mm}:${String(ss).padStart(2, '0')}`;
    } else {
      durationCell.textContent = '--';
    }

    // Grade and singer cells (Bill 2026-11-28): one character each. Grade
    // A = InTheCan, B = InRehearsal, C = TBD; singer B = Bill, M = Matt,
    // D = Dan, J = JD; empty = none. A change on a selected row goes to
    // every selected row. Stored in GRADES.json, not in the song.
    const gradeCell = document.createElement('div');
    gradeCell.className = 'song-grade-cell';
    const singerCell = document.createElement('div');
    singerCell.className = 'song-singer-cell';
    if (songBaseForBatch) {
      const mark = songMark(songBaseForBatch);
      gradeCell.innerHTML = `<input type="text" class="chr-field" data-field="g" maxlength="1" autocomplete="off" value="${mark.g}" title="Grade: A = InTheCan, B = InRehearsal, C = TBD, empty = none">`;
      singerCell.innerHTML = `<input type="text" class="chr-field" data-field="s" maxlength="1" autocomplete="off" value="${mark.s}" title="Singer: B = Bill, M = Matt, D = Dan, J = JD, empty = none">`;
    }

    // Action — Load button removed. Clicking the row loads the song (wired
    // below). Keep the ⋯ menu for song options.
    const actionCell = document.createElement('div');
    actionCell.className = 'col-action';
    actionCell.innerHTML = `<button class="btn-secondary song-src-btn" title="Play the original stereo (SOURCE) instead of the stems" style="padding:4px 8px;">SRC</button><button class="btn-secondary song-menu-btn" title="Song options" style="padding:4px 8px;">⋯</button>`;
    // song_base = the stems folder name (canonical key for the per-song API).
    // For m4a-only rows (orphaned variants with no stems folder yet) we fall
    // back to the m4a-derived "stripped" base name -- the same name a STEMS
    // folder would have if it existed, which is also the prefix the server's
    // DELETE endpoint uses to find and remove the matching m4a files. This
    // lets the user delete orphaned m4a sets (e.g. duplicate Harvest Moon
    // uploads with no stems) through the ⋯ menu instead of being stuck.
    const stemsVar = merged.variants.find(v => v.type === 'stems');
    let songBase = stemsVar && stemsVar.folderName;
    if (!songBase) {
      const m4aVar = merged.variants.find(v => v.type === 'm4a' && v.fileName);
      if (m4aVar) {
        let stripped = m4aVar.fileName.replace(/\.m4a$/i, '');
        for (const suf of ['_-V-G-B', '_-V-G', '_-V-B', '_-V', '_DO']) {
          if (stripped.endsWith(suf)) { stripped = stripped.slice(0, -suf.length); break; }
        }
        songBase = stripped;
      }
    }
    const srcBtn = actionCell.querySelector('.song-src-btn');
    if (stemsVar && stemsVar.folderName) srcBtn.addEventListener('click', (e) => { e.stopPropagation(); engageSongSource(stemsVar); });
    else srcBtn.style.display = 'none';
    const menuBtn = actionCell.querySelector('.song-menu-btn');
    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (songBase) openSongMenu(songBase, merged);
      else alert('This song has no playable files — cannot open options.');
    });

    // Drum machine pattern cell — a pulldown of every existing drum
    // pattern, grouped by BPM family (Bill 2026-08-17: "alter the drum
    // machine pattern for any song"). Selection persists to
    // metadata.drum_pattern via PUT and takes effect on the next
    // drum-machine engage (the pick endpoint prefers this field).
    // Sheet-sourced values that are not real pattern files (e.g.
    // "95UduHop", "ACTUAL") stay visible as an extra option.
    const drumCell = document.createElement('div');
    drumCell.className = 'song-drum-cell';
    const stemsForDrum = merged.variants.find(v => v.type === 'stems');
    const drumPattern = (stemsForDrum && stemsForDrum.drum_pattern) || '';
    if (stemsForDrum && stemsForDrum.folderName) {
      const dsel = document.createElement('select');
      dsel.className = 'singer-select drum-pattern-select';
      dsel.title = 'Drum machine pattern for this song (saved to metadata.json; the next mpb_sync may overwrite this if the sheet says otherwise)';
      const optAuto = document.createElement('option');
      optAuto.value = '';
      optAuto.textContent = '—';
      dsel.appendChild(optAuto);
      if (drumPattern) {
        const cur = document.createElement('option');
        cur.value = drumPattern;
        cur.textContent = drumPattern;
        cur.selected = true;
        dsel.appendChild(cur);
      }
      getDrumPatternChoices().then(families => {
        const have = new Set([...dsel.options].map(o => o.value));
        for (const fam of families) {
          const og = document.createElement('optgroup');
          og.label = fam.label;
          for (const p of fam.patterns) {
            if (have.has(p.label)) continue;
            const opt = document.createElement('option');
            opt.value = p.label;
            opt.textContent = p.label;
            og.appendChild(opt);
          }
          if (og.children.length) dsel.appendChild(og);
        }
        dsel.value = drumPattern;
      }).catch(() => {});
      dsel.addEventListener('click', e => e.stopPropagation());
      dsel.addEventListener('change', async () => {
        const v = dsel.value;
        try {
          const r = await fetch(`/api/song/${encodeURIComponent(stemsForDrum.folderName)}/drum-pattern`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ drum_pattern: v }),
          });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          stemsForDrum.drum_pattern = v || null;
          // If this row is the LOADED song, re-run the drum pick right
          // now (Bill 2026-08-20: "I want it to start with that").
          // Without this the chip and armed pattern lag until the song
          // is reloaded. The refresh preserves play state: a stopped
          // drum machine stays stopped with the new pattern armed; a
          // playing one swaps in place.
          try {
            const loadedBase = currentSong && (currentSong.folderName || currentSong.base);
            if (loadedBase === stemsForDrum.folderName && typeof refreshDrumMachinePick === 'function') {
              if (currentSong) currentSong.drum_pattern = v || null;
              refreshDrumMachinePick(v || null, stemsForDrum.practiceBpm || null);
            }
          } catch (e) {}
          showToast(v ? `Drum pattern → ${v}` : 'Drum pattern cleared (auto-match by BPM)');
        } catch (err) {
          console.warn('[drum-pattern] save failed:', err);
          showToast('Drum pattern not saved: ' + err.message);
          dsel.value = drumPattern;
        }
      });
      drumCell.appendChild(dsel);
    } else {
      drumCell.textContent = drumPattern || '—';
    }

    // Play count cell — incremented by the server every time a stem fires
    // 'playing' (debounced to one per song-load). Click counts are honest
    // because they require the audio decoder to actually produce output,
    // not just a row click that loaded but never played.
    const playsCell = document.createElement('div');
    playsCell.className = 'song-plays-cell';
    const stemsForPlays = merged.variants.find(v => v.type === 'stems');
    const pc = (stemsForPlays && stemsForPlays.play_count) || merged.play_count || 0;
    playsCell.textContent = pc > 0 ? String(pc) : '—';
    if (pc > 0 && stemsForPlays && stemsForPlays.last_played_at) {
      playsCell.title = `Last played: ${new Date(stemsForPlays.last_played_at).toLocaleString()}`;
    }

    // Last-played (days ago) — Bill 2026-07-10. Never-played renders as
    // "∞" so operator's eye lands on the songs that need attention. The
    // exact timestamp lives in the tooltip so hovering shows the wall-clock.
    const lastCell = document.createElement('div');
    lastCell.className = 'song-lastplayed-cell';
    const lastAt = (stemsForPlays && stemsForPlays.last_played_at) || null;
    if (lastAt) {
      const days = Math.max(0, Math.floor((Date.now() - new Date(lastAt).getTime()) / 86400000));
      lastCell.textContent = `${days}d`;
      lastCell.title = `Last played: ${new Date(lastAt).toLocaleString()}`;
    } else {
      lastCell.textContent = '∞';
      lastCell.title = 'Never played';
      lastCell.classList.add('never-played');
    }

    row.appendChild(selectCell);
    row.appendChild(titleCell);
    row.appendChild(artistCell);
    row.appendChild(gradeCell);
    row.appendChild(durationCell);
    row.appendChild(bpmCell);
    row.appendChild(keyCell);
    row.appendChild(singerCell);
    row.appendChild(drumCell);
    // Age (Bill 2026-11-29): days since the stems were made, to find the newest songs.
    const ageCell = document.createElement('div');
    ageCell.className = 'song-age-cell';
    const stemmedAt = (stemsForPlays && stemsForPlays.stemmed_at) || null;
    if (stemmedAt) {
      ageCell.textContent = `${Math.max(0, Math.floor((Date.now() - new Date(stemmedAt).getTime()) / 86400000))}d`;
      ageCell.title = `Stems made: ${new Date(stemmedAt).toLocaleString()}`;
    } else if (stemsForPlays && stemsForPlays.awaitingStems) {
      ageCell.textContent = 'new';
      ageCell.title = 'Waiting for Logic Pro stemming';
    }

    row.appendChild(playsCell);
    row.appendChild(lastCell);
    row.appendChild(ageCell);
    row.appendChild(actionCell);

    // Row click: single-click-to-add when a MANUAL (editable) setlist
    // is the active one (Bill 2026-10-19). Covers the common gig-prep
    // workflow of building a setlist by scanning the library and
    // tapping song after song. Otherwise fall back to the historical
    // "load into player without autoplay" behavior for pseudo-gigs
    // (Favorites, Bill/Dan/Matt/JD, Recents, Top 20 etc.) and real
    // read-only gigs.
    row.addEventListener('click', (e) => {
      try {
        if (typeof addSongToActiveSetlistIfEditable === 'function' &&
            addSongToActiveSetlistIfEditable(merged)) {
          return;
        }
      } catch (er) { console.warn('[row-click] add-to-setlist failed:', er); }
      loadSong(preferredPlayVariant(merged));
    });

    els.songListBody.appendChild(row);
  });
  
  lucide.createIcons();
}

// ── Master volume (full-height right-rail slider) ──────────────────────────
// Master boost (Bill 2026-10-18) — latching +5 / +10 dB buttons that
// multiply the master slider's output. Mutually exclusive: clicking +10
// cancels +5 and vice versa; clicking the engaged button returns to 1x.
// Persisted so a reload resumes the same boost level.
let currentMasterBoost = 1.0;
const MASTER_BOOST_FACTOR = { 0: 1.0, 5: 1.7783, 10: 3.1623 };

// Non-linear master gain (Bill 2026-10-19 revised). Shorter taper: the
// marked positions 0, 50, 75, 85, 95% land at usable dB values with
// most of the fader's precision concentrated in the top half, which is
// where gig-night rides live. Exponent 2 (square taper): 95% → -0.4 dB,
// 85% → -1.4 dB, 75% → -2.5 dB, 50% → -6 dB, 0% → silence.
// Mute (added same day): the MUTE button at the bottom of the rail
// forces the effective gain to 0 regardless of slider or boost state.
const MASTER_GAIN_CURVE_EXP = 2;
let masterMuted = false;
function effectiveMasterGain() {
  if (masterMuted) return 0;
  const pos = Math.max(0, Math.min(1, Number(currentMasterVolume) || 0));
  const raw = Math.pow(pos, MASTER_GAIN_CURVE_EXP);
  return raw * (currentMasterBoost || 1.0);
}

function setupMasterVolume() {
  if (!els.masterVol) return;
  try {
    const saved = localStorage.getItem('bt_master_volume');
    if (saved !== null) {
      const sv = parseFloat(saved);
      if (Number.isFinite(sv) && sv >= 0 && sv <= 1) {
        els.masterVol.value = sv;
      }
    }
    const savedBoost = parseInt(localStorage.getItem('bt_master_boost_db') || '0', 10);
    if (savedBoost === 5 || savedBoost === 10) currentMasterBoost = MASTER_BOOST_FACTOR[savedBoost];
  } catch (e) {}

  const b5  = document.getElementById('master-boost-5');
  const b10 = document.getElementById('master-boost-10');
  const paintBoostUI = () => {
    if (b5)  b5.classList.toggle('active',  Math.abs(currentMasterBoost - MASTER_BOOST_FACTOR[5])  < 0.001);
    if (b10) b10.classList.toggle('active', Math.abs(currentMasterBoost - MASTER_BOOST_FACTOR[10]) < 0.001);
  };

  const apply = (persist) => {
    const v = parseFloat(els.masterVol.value);
    currentMasterVolume = v;
    const effective = effectiveMasterGain();
    if (masterGainNode && audioCtx) {
      masterGainNode.gain.setValueAtTime(effective, audioCtx.currentTime);
    }
    applyMixerVolumes();
    if (els.masterVolPct) {
      // Readout shows the slider's position percent AND the effective
      // dB (square taper). Boost suffix appears when engaged. MUTE
      // override blocks everything so the operator never misreads it.
      const pct = Math.round(v * 100);
      const boostDb = currentMasterBoost >= 3 ? 10 : currentMasterBoost >= 1.5 ? 5 : 0;
      // the slider scales every strip (applyMixerVolumes) and, squared, the master node: what is heard is v to the third
      const dbStr = v <= 0 ? '-∞ dB' : `${(20 * Math.log10(Math.max(1e-6, Math.pow(v, MASTER_GAIN_CURVE_EXP + 1)))).toFixed(1)} dB`;
      els.masterVolPct.textContent = masterMuted
        ? 'MUTED'
        : `${pct}% · ${dbStr}${boostDb ? ` +${boostDb}` : ''}`;
    }
    if (persist) {
      try { localStorage.setItem('bt_master_volume', String(v)); } catch (e) {}
    }
    paintBoostUI();
  };

  const setBoost = (db) => {
    const want = MASTER_BOOST_FACTOR[db] || 1.0;
    currentMasterBoost = Math.abs(currentMasterBoost - want) < 0.001 ? 1.0 : want;
    try {
      const label = currentMasterBoost === 1 ? '0' : (currentMasterBoost >= 3 ? '10' : '5');
      localStorage.setItem('bt_master_boost_db', label);
    } catch (e) {}
    apply(false);
  };
  if (b5)  b5.addEventListener('click',  () => setBoost(5));
  if (b10) b10.addEventListener('click', () => setBoost(10));

  els.masterVol.addEventListener('input', () => apply(true));

  // MUTE button at the bottom of the rail (Bill 2026-10-19). Latching,
  // red when active. Persists across reloads so a muted state survives
  // a Chrome refresh (easy to forget it's on; the red button makes it
  // obvious). Keyboard "M" toggles when the player has focus.
  try {
    const savedMute = localStorage.getItem('bt_master_muted');
    masterMuted = savedMute === '1';
  } catch (e) {}
  const muteBtn = document.getElementById('master-mute-btn');
  const paintMuteUI = () => {
    if (!muteBtn) return;
    muteBtn.classList.toggle('active', masterMuted);
    muteBtn.textContent = masterMuted ? 'MUTED' : 'MUTE';
  };
  const toggleMute = () => {
    masterMuted = !masterMuted;
    try { localStorage.setItem('bt_master_muted', masterMuted ? '1' : '0'); } catch (e) {}
    apply(false);
    paintMuteUI();
  };
  if (muteBtn) muteBtn.addEventListener('click', toggleMute);
  window.toggleMasterMute = toggleMute;
  paintMuteUI();

  apply(false);
}

// ── Hardware media keys (Bill 2026-10-19) ──────────────────────────────
// Chrome's MediaSession API lets us catch the OS's play/pause/prev/next
// media keys from ANY focused app, as long as this tab has recently
// played audio. We route each one to the existing transport.
function setupMediaSessionKeys() {
  if (!('mediaSession' in navigator)) return;
  const safe = (fn) => { try { if (typeof fn === 'function') fn(); } catch (e) { console.warn('[mediasession] handler failed:', e); } };
  try { navigator.mediaSession.setActionHandler('play',  () => safe(togglePlayPause)); } catch (e) {}
  try { navigator.mediaSession.setActionHandler('pause', () => safe(togglePlayPause)); } catch (e) {}
  // Previous/next are claimed so the keys don't reach another app; they do nothing yet.
  try { navigator.mediaSession.setActionHandler('previoustrack', () => {}); } catch (e) {}
  try { navigator.mediaSession.setActionHandler('nexttrack',     () => {}); } catch (e) {}
  // Refresh the OS "Now Playing" metadata whenever currentSong changes
  // so the keyboard knows a track is live.
  window.updateMediaSessionMetadata = function (song) {
    if (!('mediaSession' in navigator) || !song) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: song.title || song.folderName || 'Mark5',
        artist: song.artist || '',
        album: 'Mark5',
      });
    } catch (e) {}
  };
}

// ── Full-page lyrics mode (Bill 2026-10-19) ────────────────────────────
// Overlay that fills the window with the current song's lyrics. Space
// scrolls a chunk, arrow keys scroll a line, any other key closes.
// Opens via the 📖 Lyrics Page button in the transport action row.
let _lyricsPageOpen = false;
function setupLyricsPageMode() {
  const openBtn = document.getElementById('midi-btn-lyrics-page');
  const page    = document.getElementById('lyrics-page');
  const body    = document.getElementById('lyrics-page-body');
  const closeBtn= document.getElementById('lyrics-page-close');
  const songEl  = document.getElementById('lyrics-page-song');
  const artistEl= document.getElementById('lyrics-page-artist');
  if (!page || !body) return;

  const close = () => {
    page.style.display = 'none';
    _lyricsPageOpen = false;
    document.removeEventListener('keydown', keydownHandler, true);
  };
  const openPage = () => {
    if (!currentSong) { try { alert('Load a song first.'); } catch (e) {} return; }
    const lyr = (currentSong.lyrics || '').trim();
    if (!lyr) {
      try { alert('This song has no lyrics installed. Use Fetch Lyrics to paste some first.'); } catch (e) {}
      return;
    }
    songEl.textContent   = currentSong.title || currentSong.folderName || 'Song';
    artistEl.textContent = currentSong.artist || '';
    const lines = lyr.split(/\r?\n/).filter(l => l.trim() && !/^\[[^\]]+\]\s*$/.test(l));
    body.innerHTML = '';
    for (const line of lines) {
      const p = document.createElement('div');
      p.className = 'lyrics-page-line';
      p.textContent = line;
      body.appendChild(p);
    }
    page.style.display = 'flex';
    _lyricsPageOpen = true;
    body.scrollTop = 0;
    setTimeout(() => body.focus(), 10);
    document.addEventListener('keydown', keydownHandler, true);
  };
  const keydownHandler = (e) => {
    if (!_lyricsPageOpen) return;
    const chunk = Math.round(body.clientHeight * 0.8);
    if (e.code === 'Space') {
      e.preventDefault(); e.stopPropagation();
      body.scrollBy({ top: chunk, behavior: 'smooth' });
      return;
    }
    if (e.code === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation();
      body.scrollBy({ top: 40, behavior: 'smooth' });
      return;
    }
    if (e.code === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation();
      body.scrollBy({ top: -40, behavior: 'smooth' });
      return;
    }
    if (e.code === 'PageDown') {
      e.preventDefault(); e.stopPropagation();
      body.scrollBy({ top: chunk, behavior: 'smooth' });
      return;
    }
    if (e.code === 'PageUp') {
      e.preventDefault(); e.stopPropagation();
      body.scrollBy({ top: -chunk, behavior: 'smooth' });
      return;
    }
    // ANY other key closes the overlay (Bill's spec).
    e.preventDefault(); e.stopPropagation();
    close();
  };
  if (openBtn)  openBtn.addEventListener('click', openPage);
  if (closeBtn) closeBtn.addEventListener('click', close);
  window.openLyricsPage = openPage;
  window.closeLyricsPage = close;
}

// ── Settings modal (Bill 2026-10-19) ───────────────────────────────────
// Gear button in the sidebar opens an overlay containing the Library
// Analytics (relocated from the sidebar bottom). Close via X, click
// backdrop, or Escape.
function setupSettingsModal() {
  const openBtn   = document.getElementById('btn-open-settings');
  const modal     = document.getElementById('settings-modal');
  const closeBtn  = document.getElementById('settings-modal-close');
  const backdrop  = document.getElementById('settings-modal-backdrop');
  if (!openBtn || !modal) return;
  const open  = () => { modal.style.display = 'flex'; };
  const close = () => { modal.style.display = 'none'; };
  openBtn.addEventListener('click', open);
  if (closeBtn)  closeBtn.addEventListener('click', close);
  if (backdrop)  backdrop.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (modal.style.display !== 'none' && e.key === 'Escape') close();
  });
}

// ── Ingest events log under the Paste URL field (Bill 2026-10-19) ──────
// Polls /api/activity and filters to category='ingest'. Format per row:
// HH:MM:SS · message. Hidden when empty; shows the last 6 events.
function setupIngestEventsLog() {
  const log = document.getElementById('ingest-events-log');
  if (!log) return;
  let latestSeq = 0;
  const rows = [];
  const render = () => {
    if (!rows.length) { log.style.display = 'none'; log.innerHTML = ''; return; }
    log.style.display = 'block';
    const tail = rows.slice(-6).reverse();
    log.innerHTML = tail.map(e => {
      const ts = (() => {
        try {
          const d = new Date(e.ts);
          const p = n => String(n).padStart(2, '0');
          return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
        } catch (er) { return '??:??:??'; }
      })();
      const cls = e.level === 'error' ? 'ingest-ev-error' : e.level === 'warn' ? 'ingest-ev-warn' : 'ingest-ev-info';
      const msg = (e.message || '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);
      return `<div class="ingest-ev-row ${cls}"><span class="ingest-ev-ts">${ts}</span><span class="ingest-ev-msg">${msg}</span></div>`;
    }).join('');
  };
  const poll = async () => {
    try {
      const r = await fetch(`/api/activity?since=${latestSeq}`, { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      for (const e of (j.entries || [])) {
        if (e.category === 'ingest') rows.push(e);
        if (e.seq > latestSeq) latestSeq = e.seq;
      }
      while (rows.length > 50) rows.shift();
      render();
    } catch (e) {}
  };
  poll();
  setInterval(() => { if (!document.hidden) poll(); }, 3000);
}

// ── Playhead persistence ────────────────────────────────────────────────
// Save the playback position every couple of seconds while playing AND on
// stop/pause. Keyed by song.id so each track resumes where you left it. On
// load, if a saved time exists for the song being loaded, seek there once
// the audio elements are ready.
let _playheadSaveTimer = null;
function savePlayhead() {
  if (!currentSong) return;
  const elArr = Object.values(audioElements).filter(a => audioHasSrc(a));
  if (!elArr.length) return;
  const t = elArr[0].currentTime;
  if (!Number.isFinite(t) || t < 0.1) return;
  try {
    const raw = localStorage.getItem('bt_playheads') || '{}';
    const map = JSON.parse(raw);
    map[currentSong.id] = t;
    // Cap the map at 200 entries so it doesn't grow forever.
    const keys = Object.keys(map);
    if (keys.length > 200) {
      for (let i = 0; i < keys.length - 200; i++) delete map[keys[i]];
    }
    localStorage.setItem('bt_playheads', JSON.stringify(map));
  } catch (e) {}
}
function restorePlayhead(songId) {
  try {
    const map = JSON.parse(localStorage.getItem('bt_playheads') || '{}');
    return typeof map[songId] === 'number' ? map[songId] : 0;
  } catch (e) { return 0; }
}
function startPlayheadSaver() {
  if (_playheadSaveTimer) return;
  _playheadSaveTimer = setInterval(savePlayhead, 2500);
}
function stopPlayheadSaverAndFlush() {
  if (_playheadSaveTimer) { clearInterval(_playheadSaveTimer); _playheadSaveTimer = null; }
  savePlayhead();
}

// ── Per-song options menu (metadata / re-fetch / delete) ───────────────────
async function openSongMenu(base, merged) {
  // Fetch full metadata
  let meta = {}, artifacts = {};
  try {
    const r = await fetch(`/api/song/${encodeURIComponent(base)}/metadata`);
    if (r.ok) { const d = await r.json(); meta = d.metadata || {}; artifacts = d.artifacts || {}; }
  } catch (e) {}

  const overlay = document.createElement('div');
  overlay.className = 'song-modal-overlay';
  const stemsList = (artifacts.stems || []).join(', ') || 'none';
  const kitList = (artifacts.kit || []).join(', ') || 'none';
  const srcSize = (artifacts.sourceBytes != null) ? humanBytes(artifacts.sourceBytes) : 'not present';

  // Render a metadata value: URL-valued fields become clickable links.
  const renderVal = (k, v) => {
    const s = (typeof v === 'object') ? JSON.stringify(v) : String(v);
    if (/^https?:\/\//.test(s)) {
      return `<a href="${escapeHtml(s)}" target="_blank" rel="noopener" class="meta-link">${escapeHtml(s)}</a>`;
    }
    return escapeHtml(s);
  };
  const metaRows = Object.entries(meta)
    .filter(([k]) => k !== 'processing')
    .map(([k, v]) => `<tr><td class="mk">${escapeHtml(k)}</td><td class="mv">${renderVal(k, v)}</td></tr>`)
    .join('');

  overlay.innerHTML = `
    <div class="song-modal glass-card">
      <div class="song-modal-head">
        <h3>${escapeHtml(meta.title || base)} <span class="song-modal-artist">${escapeHtml(meta.artist || '')}</span></h3>
        <button class="song-modal-close">✕</button>
      </div>

      <div class="song-modal-section">
        <label class="song-modal-label">Source URL — open the current one, or paste a better version and re-fetch:</label>
        <div class="song-modal-url-row">
          <input type="text" class="song-modal-url" value="${escapeHtml(meta.source_url || '')}" placeholder="https://www.youtube.com/watch?v=…">
          <button class="btn-secondary song-url-open" title="Open current URL in a new tab">↗ Open</button>
          <button class="btn-secondary song-refetch-btn">Re-fetch</button>
        </div>
        <div class="song-modal-note"></div>
      </div>

      <div class="song-modal-section">
        <label class="song-modal-label">Re-stem with LALAL.AI: queue this song (spends nothing until a LALAL.AI run is started):</label>
        <div class="song-modal-url-row">
          <button class="btn-secondary song-lalal-btn">Queue LALAL.AI stems</button>
        </div>
        <div class="song-lalal-note song-modal-note"></div>
      </div>

      <div class="song-modal-section">
        <details><summary>All metadata</summary>
          <div class="song-modal-artifacts">stems: ${escapeHtml(stemsList)}<br>kit pieces: ${escapeHtml(kitList)}<br>original stereo (SOURCE): ${escapeHtml(srcSize)}</div>
          <table class="song-modal-table">${metaRows}</table>
        </details>
      </div>

      <div class="song-modal-section song-modal-danger">
        <label class="song-modal-label">Delete permanently (not reversible):</label>
        <div class="song-delete-list" style="display:none; max-height:220px; overflow:auto; margin:6px 0; font-size:13px;"></div>
        <button class="btn-secondary song-delete-btn">Delete this song</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  overlay.querySelector('.song-modal-close').addEventListener('click', close);

  // Open the current URL in a new tab (whatever is in the field right now)
  overlay.querySelector('.song-url-open').addEventListener('click', () => {
    const u = overlay.querySelector('.song-modal-url').value.trim();
    if (/^https?:\/\//.test(u)) window.open(u, '_blank', 'noopener');
    else alert('No valid URL to open.');
  });

  // Re-fetch
  const note = overlay.querySelector('.song-modal-note');
  overlay.querySelector('.song-refetch-btn').addEventListener('click', async () => {
    const url = overlay.querySelector('.song-modal-url').value.trim();
    if (!/^https?:\/\//.test(url)) { note.textContent = 'Enter a valid YouTube URL.'; return; }
    if (!confirm(`Re-fetch "${meta.title || base}" from the new URL? The new version is downloaded and waits for Logic Pro stemming; the song keeps its present stems until then.`)) return;
    note.textContent = 'Clearing old artifacts and queueing re-fetch…';
    try {
      const r = await fetch(`/api/song/${encodeURIComponent(base)}/refetch`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'failed');
      note.textContent = d.note || 'Queued. The Librarian (mini) downloads it; the song then waits for Logic Pro stemming and keeps its present stems until then.';
      fetchLibrary();
    } catch (e) { note.textContent = `Error: ${e.message}`; }
  });

  // Queue for LALAL.AI re-stemming (Bill 2026-12-04). Files a request only; the run that spends minutes is started separately.
  const lalalBtn = overlay.querySelector('.song-lalal-btn');
  const lalalNote = overlay.querySelector('.song-lalal-note');
  const lalalShow = (d) => {
    lalalNote.textContent = d.note || (d.done ? 'A LALAL.AI set is on file (STEMMERS/lalal/).' : d.queued ? 'Queued for LALAL.AI stems.' : d.ready ? '' : 'Not available: the song needs its source and stems in the cache.');
    lalalBtn.disabled = !!(d.done || d.queued || !d.ready);
  };
  fetch(`/api/song/${encodeURIComponent(base)}/lalal`).then(r => r.json()).then(lalalShow).catch(() => {});
  lalalBtn.addEventListener('click', async () => {
    lalalBtn.disabled = true;
    try {
      const r = await fetch(`/api/song/${encodeURIComponent(base)}/lalal-queue`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'failed');
      lalalShow(d);
      showToast('Queued for LALAL.AI stems');
    } catch (e) { lalalNote.textContent = `Error: ${e.message}`; lalalBtn.disabled = false; }
  });

  // Delete — two-click confirm: first click arms it, second click within 4s
  // actually deletes. Avoids typing long concert titles while still being
  // deliberate (one stray click can't erase a song).
  const delBtn = overlay.querySelector('.song-delete-btn');
  const delList = overlay.querySelector('.song-delete-list');
  // Several songs ticked in the library, this one among them: Delete acts on
  // all of them and the armed state lists every song (Bill 2026-11-05).
  const multiBases = (batchSelectedBases.size > 1 && batchSelectedBases.has(base)) ? [...batchSelectedBases] : null;
  const multiLabel = multiBases ? `Delete ${multiBases.length} selected songs` : 'Delete this song';
  const songLabel = (b) => {
    const m = mergedLibrary.find(x => x.variants.some(v => v.folderName === b));
    return m ? (m.artist ? `${m.title} — ${m.artist}` : m.title) : b;
  };
  delBtn.textContent = multiLabel;
  let armed = false, armTimer = null;
  delBtn.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      delBtn.textContent = multiBases ? `Click again to delete these ${multiBases.length} songs` : 'Click again to confirm delete';
      delBtn.classList.add('armed');
      if (multiBases) {
        delList.innerHTML = `<p><b>These ${multiBases.length} songs will be deleted for good</b> (stems, SOURCE and caches):</p><ul>` +
          multiBases.map(b => `<li>${escapeHtml(songLabel(b))} <small style="opacity:.6">${escapeHtml(b)}</small></li>`).join('') + '</ul>';
        delList.style.display = 'block';
      }
      armTimer = setTimeout(() => {
        armed = false;
        delBtn.textContent = multiLabel;
        delBtn.classList.remove('armed');
        delList.style.display = 'none';
      }, multiBases ? 15000 : 4000);
      return;
    }
    clearTimeout(armTimer);
    if (multiBases) {
      delBtn.disabled = true;
      delBtn.textContent = 'Deleting…';
      const failed = [];
      for (const b of multiBases) {
        try {
          const r = await fetch(`/api/song/${encodeURIComponent(b)}`, {
            method: 'DELETE', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirm: b })
          });
          if (r.ok) { batchSelectedBases.delete(b); }
          else { let d = {}; try { d = await r.json(); } catch (er) {} failed.push(`${songLabel(b)}: ${d.error || 'HTTP ' + r.status}`); }
        } catch (e) { failed.push(`${songLabel(b)}: ${e.message}`); }
      }
      close();
      fetchLibrary();
      if (typeof renderGigSidebar === 'function') renderGigSidebar();
      if (failed.length) alert(`${failed.length} of ${multiBases.length} songs were NOT deleted:\n\n` + failed.join('\n'));
      else showToast(`Deleted ${multiBases.length} songs`);
      return;
    }
    const url = `/api/song/${encodeURIComponent(base)}`;
    try {
      const r = await fetch(url, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: base })   // server still requires this
      });
      let d = null;
      try { d = await r.json(); } catch (er) { d = { error: `bad JSON from server (status ${r.status})` }; }
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      close();
      fetchLibrary();
    } catch (e) {
      // "Failed to fetch" is a TypeError from the fetch() layer itself —
      // server crashed, connection refused, or Chrome aborted the request
      // before it landed. Surface enough detail that the operator can
      // check ./performer.sh status / tail perf-server.log without guessing.
      const isNetErr = (e && e.name === 'TypeError');
      const detail = isNetErr
        ? `Server didn't respond (TypeError: ${e.message}).\n\nURL: ${url}\nFolder: ${base}\n\nThe server may have crashed. Check "./performer.sh status" and the tail of .run/perf-server.log for a timestamped error, then try again.`
        : `${e.message}\n\nURL: ${url}`;
      alert(`Delete failed:\n\n${detail}`);
    }
  });
}

// Client Side Search and Filters
// ── Song grade and singer (Bill 2026-11-28) ─────────────────────────────
// Two one-character fields on every library row, kept in one server file:
// songMarks[<song folder>] = { g: 'A'|'B'|'C'|'', s: 'B'|'M'|'D'|'J'|'' }.
const GRADE_NAMES = { A: 'InTheCan', B: 'InRehearsal', C: 'TBD' };
const SINGER_NAMES = { B: 'Bill', M: 'Matt', D: 'Dan', J: 'JD' };
const MARK_LETTERS = { g: Object.keys(GRADE_NAMES).join(''), s: Object.keys(SINGER_NAMES).join('') };
let songMarks = {};
function songMark(base) { return (base && songMarks[base]) || { g: '', s: '' }; }
function songsOfSinger(letter) {
  return (Array.isArray(mergedLibrary) ? mergedLibrary : []).filter(m => {
    const v = m.variants.find(x => x.type === 'stems');
    return v && songMark(v.folderName).s === letter;
  });
}

async function fetchSongMarks() {
  try {
    const r = await fetch('/api/grades');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    songMarks = (await r.json()).songs || {};
  } catch (e) { console.warn('[grades] not loaded:', e.message); return; }
  if (mergedLibrary.length) applyFilters();
  refreshSingerViews();
}

// Redraw the gig picker, the built-in buttons and the setlist drop-down from
// the lists already in hand (no fetch); returns the slug that stays selected.
function repaintGigPickerFromCache() {
  const cached = readCache(SETLISTS_CACHE_KEY) || [];
  const picker = document.getElementById('gig-picker'), slug = (activeGig && activeGig.slug) || (picker && picker.value);
  paintGigPicker(readCache(GIGS_CACHE_KEY) || [], cached.filter(s => s.origin === 'playlist'), cached.filter(s => (s.origin || 'manual') === 'manual'));
  if (picker && slug) picker.value = slug;
  return slug;
}

// The singer views (Bill Songs … JD Songs, RoundRobin) and their counts follow the singer field.
function refreshSingerViews() {
  try {
    const slug = repaintGigPickerFromCache();
    if (slug in SINGER_GIG_MAP || slug === ROUND_ROBIN_GIG_SLUG || slug in FILTER_GIGS) loadActiveGig(slug);
    else if (typeof renderGigSidebar === 'function') renderGigSidebar();
  } catch (e) { console.warn('[grades] singer views not refreshed:', e); }
}

// The fields and row colours on screen follow the store.
function paintSongMarks() {
  els.songListBody.querySelectorAll('.song-row').forEach(row => {
    const mark = songMark(row.dataset.base);
    row.querySelectorAll('.chr-field').forEach(inp => { inp.value = mark[inp.dataset.field]; });
    Object.keys(SINGER_NAMES).forEach(l => row.classList.toggle('singer-' + l.toLowerCase(), mark.s === l));
  });
}

// field = 'g' (grade) or 's' (singer). A change on a selected row goes to every selected row.
async function setSongMark(base, field, val) {
  const bases = (batchSelectedBases.has(base) && batchSelectedBases.size > 1) ? selectedStemBasesInLibraryOrder() : [base];
  const before = bases.map(b => songMark(b)[field]);
  const put = (b, v) => {
    const e = { ...songMark(b), [field]: v };
    if (e.g || e.s) songMarks[b] = e; else delete songMarks[b];
  };
  bases.forEach(b => put(b, val));
  paintSongMarks();
  try {
    const r = await fetch('/api/grades', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bases, [field === 'g' ? 'grade' : 'singer']: val }),
    });
    if (!r.ok) { let d = {}; try { d = await r.json(); } catch (er) {} throw new Error(d.error || 'HTTP ' + r.status); }
    if (bases.length > 1) showToast(`${field === 'g' ? 'Grade' : 'Singer'} ${val || 'cleared'} on ${bases.length} selected songs`);
  } catch (e) {
    bases.forEach((b, i) => put(b, before[i]));
    paintSongMarks();
    showToast(`Not saved: ${e.message}`);
  }
  if (field === 's') refreshSingerViews();
}

// One listener each for every row's two fields. Typing a letter saves it;
// Enter / ↓ / ↑ move to the same field of the next / previous row.
function setupSongMarkFields() {
  const body = els.songListBody;
  const field = (e) => (e.target.classList && e.target.classList.contains('chr-field') ? e.target : null);
  body.addEventListener('click', e => { if (field(e)) e.stopPropagation(); });
  body.addEventListener('focusin', e => { if (field(e)) e.target.select(); });
  body.addEventListener('input', e => {
    const inp = field(e);
    if (!inp) return;
    const base = inp.closest('.song-row').dataset.base, f = inp.dataset.field;
    const v = inp.value.trim().toUpperCase();
    if (v && !MARK_LETTERS[f].includes(v)) {
      inp.value = songMark(base)[f];
      inp.select();
      showToast(f === 'g' ? 'Grade is A, B or C (or empty)' : 'Singer is B, M, D or J (or empty)');
      return;
    }
    inp.value = v;
    inp.select();
    if (v !== songMark(base)[f]) setSongMark(base, f, v);
  });
  body.addEventListener('keydown', e => {
    const inp = field(e);
    if (!inp || !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const row = inp.closest('.song-row');
    const next = e.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
    const to = next && next.querySelector(`.chr-field[data-field="${inp.dataset.field}"]`);
    if (to) to.focus();
  });
}

// ── Selection → gig/setlist (buttons in the filter bar) ─────────────────
// The selection is the checked rows (batchSelectedBases), ordered as the
// library currently shows them; selected songs that a filter has since
// hidden ride along at the end so nothing silently drops.
function selectedStemBasesInLibraryOrder() {
  const bases = [];
  for (const m of filteredLibrary) {
    const v = m.variants.find(x => x.type === 'stems');
    if (v && v.folderName && batchSelectedBases.has(v.folderName)) bases.push(v.folderName);
  }
  for (const b of batchSelectedBases) if (b && !bases.includes(b)) bases.push(b);
  return bases;
}

function clearLibrarySelection() {
  batchSelectedBases.clear();
  renderLibrary();
  if (typeof renderGigSidebar === 'function') renderGigSidebar();
  syncLibrarySelectAll();
}

// Select-all checkbox atop the Set column: selects every song now listed;
// if ANY songs are selected, it clears the selection instead.
function setupLibrarySelectAll() {
  const cb = document.getElementById('library-select-all');
  if (!cb) return;
  cb.addEventListener('click', (e) => {
    e.stopPropagation();
    if (batchSelectedBases.size) {
      batchSelectedBases.clear();
    } else {
      for (const m of filteredLibrary) {
        const v = m.variants.find(x => x.type === 'stems');
        if (v && v.folderName) batchSelectedBases.add(v.folderName);
      }
    }
    renderLibrary();
    if (typeof renderGigSidebar === 'function') renderGigSidebar();
    syncLibrarySelectAll();
  });
}

function syncLibrarySelectAll() {
  const cb = document.getElementById('library-select-all');
  if (!cb) return;
  const total = filteredLibrary.reduce((n, m) => n + (m.variants.some(x => x.type === 'stems') ? 1 : 0), 0);
  cb.checked = total > 0 && batchSelectedBases.size >= total;
  cb.indeterminate = batchSelectedBases.size > 0 && !cb.checked;
  ['lfb-make-gig', 'lfb-make-setlist', 'lfb-add-setlist', 'lfb-to-jam'].forEach(id => {
    const x = document.getElementById(id);
    if (x) x.disabled = batchSelectedBases.size === 0;
  });
  const delB = document.getElementById('lfb-delete');
  if (delB) {
    delB.disabled = batchSelectedBases.size === 0;
    if (!delB._armed) delB.innerHTML = batchSelectedBases.size ? `Delete ${batchSelectedBases.size}<br>selected` : 'Delete<br>selected';
    else if (!batchSelectedBases.size) disarmLibraryDelete();
  }
}

// ── Top-of-pane Delete + Make setlist (Bill 2026-11-05) ───────────────────
// Both act on the ticked songs. Delete: first press lists every song that
// will go, second press (within 15 s) deletes them for good.
function disarmLibraryDelete() {
  const b = document.getElementById('lfb-delete'), list = document.getElementById('lfb-delete-list');
  if (b) { clearTimeout(b._armTimer); b._armed = false; b.classList.remove('armed'); }
  if (list) { list.style.display = 'none'; list.innerHTML = ''; }
  syncLibrarySelectAll();
}
function _songLabelForBase(b) {
  const m = mergedLibrary.find(x => x.variants.some(v => v.folderName === b));
  return m ? (m.artist ? `${m.title} — ${m.artist}` : m.title) : b;
}
async function onLibraryDeleteSelected() {
  const b = document.getElementById('lfb-delete'), list = document.getElementById('lfb-delete-list');
  const bases = selectedStemBasesInLibraryOrder();
  if (!b || !bases.length) return;
  if (!b._armed) {
    b._armed = true;
    b.classList.add('armed');
    b.innerHTML = `Click again:<br>delete ${bases.length}`;
    list.innerHTML = `<p><b>These ${bases.length} song${bases.length === 1 ? '' : 's'} will be deleted for good</b> (stems, SOURCE and caches):</p><ul>` +
      bases.map(x => `<li>${escapeHtml(_songLabelForBase(x))} <small style="opacity:.6">${escapeHtml(x)}</small></li>`).join('') + '</ul>';
    list.style.display = 'block';
    b._armTimer = setTimeout(disarmLibraryDelete, 15000);
    return;
  }
  clearTimeout(b._armTimer);
  b.disabled = true;
  b.innerHTML = 'Deleting…';
  const failed = [];
  for (const x of bases) {
    try {
      const r = await fetch(`/api/song/${encodeURIComponent(x)}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: x })
      });
      if (r.ok) batchSelectedBases.delete(x);
      else { let d = {}; try { d = await r.json(); } catch (er) {} failed.push(`${_songLabelForBase(x)}: ${d.error || 'HTTP ' + r.status}`); }
    } catch (e) { failed.push(`${_songLabelForBase(x)}: ${e.message}`); }
  }
  b._armed = false;
  b.classList.remove('armed');
  list.style.display = 'none'; list.innerHTML = '';
  batchSelectedBases.clear();
  await fetchLibrary();
  if (typeof renderGigSidebar === 'function') renderGigSidebar();
  syncLibrarySelectAll();
  if (failed.length) alert(`${failed.length} of ${bases.length} songs were NOT deleted:\n\n` + failed.join('\n'));
  else showToast(`Deleted ${bases.length} song${bases.length === 1 ? '' : 's'}`);
}

// "Make setlist from selection": asks for a name, saves a standalone manual
// setlist (shows in the setlist switcher), clears the selection.
async function onMakeSetlistFromSelection(presetBases) {
  // presetBases: the Jam Tracks tab passes its own stemmed selection
  // (Bill 2026-11-08); as a click handler the argument is an Event.
  const bases = Array.isArray(presetBases) ? presetBases : selectedStemBasesInLibraryOrder();
  if (!bases.length) { showToast('No songs selected — check rows or the box atop the Set column'); return; }
  const d = new Date();
  const name = prompt(`Name the new setlist (${bases.length} song${bases.length === 1 ? '' : 's'}):`, `Setlist ${d.getMonth() + 1}/${d.getDate()}`);
  if (!name || !name.trim()) { clearLibrarySelection(); return; }   // clicked: selection clears even when cancelled
  const title = name.trim();
  clearLibrarySelection();
  try {
    const res = await fetch('/api/setlists', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, origin: 'manual', songs: bases, create: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    fetch(`/api/precache/setlist/${encodeURIComponent(data.slug)}`, { method: 'POST' }).catch(() => {});
    await refreshGigList();
    await loadActiveGig(MANUAL_SETLISTS_GIG_SLUG);
    if (activeGig && Array.isArray(activeGig.setlists)) {
      const idx = activeGig.setlists.findIndex(sl => (sl.title || '').trim() === title);
      if (idx >= 0) { activeSetlistIdx = idx; openSetlistIdxs = new Set([idx]); renderGigSidebar(); }
    }
    showToast(`Setlist "${title}" made from ${bases.length} song${bases.length === 1 ? '' : 's'}`);
  } catch (e) { alert(`Couldn't make the setlist: ${e.message}`); }
}

// "Make Gig from selection": new gig, selection split into balanced
// setlists of 15-20 songs (aiming at ~17). Clears the selection.
async function onMakeGigFromSelection() {
  const bases = selectedStemBasesInLibraryOrder();
  if (!bases.length) { showToast('No songs selected — check rows or the box atop the Set column'); return; }
  // 15-20 songs per set (~45-90 min) is a GUIDELINE, not a limit — big
  // selections simply produce more sets.
  const numSets = Math.max(1, Math.round(bases.length / 17.5));
  const per = Math.ceil(bases.length / numSets);
  const setlists = [];
  for (let i = 0; i < bases.length; i += per) {
    setlists.push({ title: `Set ${setlists.length + 1}`, songs: bases.slice(i, i + per).map(b => ({ song_base: b })) });
  }
  const d = new Date();
  const suggested = `Gig ${d.getMonth() + 1}/${d.getDate()} ` +
    `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const title = prompt(`Name the new gig (${bases.length} songs, ${numSets} set${numSets === 1 ? '' : 's'}):`, suggested);
  if (!title || !title.trim()) return;   // cancelled — selection stays
  try {
    const res = await fetch('/api/gigs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: title.trim(), setlists }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'create failed');
    clearLibrarySelection();
    await refreshGigList();
    const picker = document.getElementById('gig-picker');
    if (picker) picker.value = data.slug;
    loadActiveGig(data.slug);
    showToast(`Gig "${title.trim()}": ${bases.length} songs in ${setlists.length} set${setlists.length === 1 ? '' : 's'}`);
  } catch (e) {
    showToast(`Couldn't create gig: ${e.message}`);
  }
}

// "Add setlist from selection": appends one setlist with the selection to
// the CURRENT gig. Clears the selection.
function onAddSetlistFromSelection(presetBases) {
  const bases = Array.isArray(presetBases) ? presetBases : selectedStemBasesInLibraryOrder();
  if (!bases.length) { showToast('No songs selected — check rows or the box atop the Set column'); return; }
  if (!activeGig || !activeGig.slug || activeGig.synthetic || activeGig.readOnly) {
    showToast('Pick a real gig first — built-in lists are read-only');
    return;
  }
  const slTitle = prompt(`Name the new setlist (${bases.length} songs, added to "${activeGig.title}"):`,
    `Set ${activeGig.setlists.length + 1}`);
  if (!slTitle || !slTitle.trim()) { clearLibrarySelection(); return; }   // clicked: selection clears even when cancelled
  activeGig.setlists.push({
    title: slTitle.trim(),
    songs: bases.map(b => ({ song_base: b })),
  });
  scheduleGigSave();
  clearLibrarySelection();
  showToast(`Added "${slTitle.trim()}" (${bases.length} songs) to "${activeGig.title}"`);
}

// ── Suspected duplicates (Bill 2026-11-05) ────────────────────────────────
// Two library songs are suspected duplicates when their titles match after
// dropping bracketed text and tags like "Official Video" / "Remastered",
// AND their artists match (or one contains the other, or one is blank) —
// or when they came from the same YouTube video. Same title by clearly
// different artists (a cover) is not flagged.
function _dupNormTitle(t) {
  const s = String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')
    .replace(/\bofficial\s+(music\s+)?(video|audio)\b|\blyrics?\b|\bremaster(ed)?(\s+\d{4})?\b|\b(hd|hq)\b/g, ' ')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(the|a) /, '');
  return s;
}
function _dupNormArtist(a) {
  return String(a || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');
}
function _dupArtistsCompatible(a, b) {
  if (!a || !b || a === b) return true;
  return (a.length >= 3 && b.includes(a)) || (b.length >= 3 && a.includes(b));
}
let _dupCache = { src: null, len: -1, groupOf: new Map() };
function getDupeGroups() {
  if (_dupCache.src === mergedLibrary && _dupCache.len === mergedLibrary.length) return _dupCache.groupOf;
  const parent = mergedLibrary.map((_, i) => i);
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a, b) => { parent[find(a)] = find(b); };
  const byTitle = new Map(), byVideo = new Map();
  mergedLibrary.forEach((m, i) => {
    const nt = _dupNormTitle(m.title);
    if (nt) { if (!byTitle.has(nt)) byTitle.set(nt, []); byTitle.get(nt).push(i); }
    for (const v of m.variants) {
      const vid = v && v.videoId;
      if (vid && /^[\w-]{11}$/.test(vid)) {
        if (byVideo.has(vid)) union(i, byVideo.get(vid)); else byVideo.set(vid, i);
      }
    }
  });
  for (const idxs of byTitle.values()) {
    for (let x = 0; x < idxs.length; x++) for (let y = x + 1; y < idxs.length; y++) {
      if (_dupArtistsCompatible(_dupNormArtist(mergedLibrary[idxs[x]].artist), _dupNormArtist(mergedLibrary[idxs[y]].artist))) union(idxs[x], idxs[y]);
    }
  }
  const members = new Map();
  mergedLibrary.forEach((_, i) => { const r = find(i); if (!members.has(r)) members.set(r, []); members.get(r).push(i); });
  const groupOf = new Map();   // merged.id → group number (1-based)
  let n = 0;
  for (const idxs of members.values()) {
    if (idxs.length < 2) continue;
    n++;
    for (const i of idxs) groupOf.set(mergedLibrary[i].id, n);
  }
  _dupCache = { src: mergedLibrary, len: mergedLibrary.length, groupOf };
  return groupOf;
}

// True when it started a song: the search box has text and exactly one song is left in the library list.
function playOnlySearchMatch() {
  if (!els.search.value.trim() || filteredLibrary.length !== 1) return false;
  const sect = els.playerHeroSection;      // as the row's play button: open a collapsed player first
  if (sect && sect.classList.contains('player-collapsed') && els.btnCollapsePlayer) els.btnCollapsePlayer.click();
  loadSong(preferredPlayVariant(filteredLibrary[0]), { autoplay: true });
  return true;
}

function applyFilters() {
  const query = els.search.value.toLowerCase().trim();
  // Words in any order, punctuation and accents ignored: "dont", "don’t",
  // "acdc" and "zeppelin rock" all find their songs.
  const normSearch = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/['’‘`"“”]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const qWords = normSearch(query).split(' ').filter(Boolean);
  const format = document.querySelector('.filter-btn.active').id;
  const key = els.filterKey.value;
  const bpmRange = els.filterBpm.value;
  
  filteredLibrary = mergedLibrary.filter(song => {
    const hasStems = song.variants.some(v => v.type === 'stems');
    const titleMatch = song.title.toLowerCase().includes(query);
    const artistMatch = song.artist.toLowerCase().includes(query);
    const keyMatchStr = song.key && song.key.toLowerCase().includes(query);
    // "stems" keyword → songs with a full stem set available for live remix.
    const stemsMatch = hasStems && ('stems'.includes(query) && query.length >= 3);
    // BPM: a bare number matches within ±3; "128bpm"/"128 bpm" also accepted.
    let bpmMatch = false;
    const bpmQ = query.replace(/\s*bpm$/, '');
    if (/^\d{2,3}$/.test(bpmQ) && song.practiceBpm) {
      bpmMatch = Math.abs(song.practiceBpm - parseInt(bpmQ, 10)) <= 3;
    }
    let wordsMatch = false;
    if (qWords.length) {
      const hay = normSearch(song.title + ' ' + song.artist), hayTight = hay.replace(/ /g, '');
      wordsMatch = qWords.every(w => hay.includes(w) || hayTight.includes(w));
    }
    const matchesQuery = !query || titleMatch || artistMatch || keyMatchStr || stemsMatch || bpmMatch || wordsMatch;

    let matchesFormat = true;
    if (format === 'btn-filter-stems') matchesFormat = song.variants.some(v => v.type === 'stems');
    if (format === 'btn-filter-m4a')   matchesFormat = song.variants.some(v => v.type === 'm4a');

    const matchesKey = !key || song.key === key;

    let matchesBpm = true;
    if (bpmRange && song.practiceBpm) {
      if (bpmRange === 'slow')   matchesBpm = song.practiceBpm < 90;
      if (bpmRange === 'medium') matchesBpm = song.practiceBpm >= 90 && song.practiceBpm <= 125;
      if (bpmRange === 'fast')   matchesBpm = song.practiceBpm > 125;
    } else if (bpmRange && !song.practiceBpm) {
      matchesBpm = false;
    }

    // Format-column variant filters: OR semantics — if any chip is active,
    // require the song to have at least one of the chips' variants.
    let matchesVariantChips = true;
    const activeChips = Object.entries(formatVariantFilters).filter(([, v]) => v).map(([k]) => k);
    if (activeChips.length) {
      matchesVariantChips = activeChips.some(code => {
        if (code === 'STEMS') return song.variants.some(v => v.type === 'stems');
        return song.variants.some(v => v.type === 'm4a' && v.variantCode === code);
      });
    }

    const matchesDupes = !libraryDupesOnly || getDupeGroups().has(song.id);
    const notJam = !isJamLibraryRow(song);

    return notJam && matchesQuery && matchesFormat && matchesKey && matchesBpm && matchesVariantChips && matchesDupes;
  });
  
  els.countLabel.textContent = libraryDupesOnly
    ? `Found ${filteredLibrary.length} suspected duplicates`
    : `Found ${filteredLibrary.length} tracks matching filters`;
  applyLibrarySort();
  if (libraryDupesOnly) {
    // Keep each suspected-duplicate group side by side, in the chosen sort order.
    const groupOf = getDupeGroups(), seen = new Set(), regrouped = [];
    for (const m of filteredLibrary) {
      const g = groupOf.get(m.id);
      if (seen.has(g)) continue;
      seen.add(g);
      for (const o of filteredLibrary) if (groupOf.get(o.id) === g) regrouped.push(o);
    }
    filteredLibrary = regrouped;
  }
  renderLibrary();
  if (typeof syncLibrarySelectAll === 'function') syncLibrarySelectAll();
}

// Initialize Web Audio graph
function initAudioCtx() {
  if (audioCtx) return;

  audioCtx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'playback' });
  // Expose for the visualizer (waveform peaks decode reuses this context
  // rather than spinning up its own).
  window.appAudioCtx = audioCtx;
  window.audioElements = audioElements;

  // Probe the OS audio device's output channel count. XR18 selected as the
  // system output reports 18. Anything > 2 unlocks the multi-channel routing
  // UI; <= 2 falls back to plain stereo (everything → channels 0-1).
  outputChannelCount = audioCtx.destination.maxChannelCount || 2;
  if (outputChannelCount > 2) {
    try {
      audioCtx.destination.channelCount = outputChannelCount;
      audioCtx.destination.channelCountMode = 'explicit';
      audioCtx.destination.channelInterpretation = 'discrete';
    } catch (e) {
      // Some browsers reject explicit multi-channel; fall back to stereo.
      console.warn('[audio] destination multi-channel setup rejected:', e.message);
      outputChannelCount = 2;
    }
  }

  analyserNode = audioCtx.createAnalyser();
  analyserNode.fftSize = 256;

  // ChannelMerger accumulates every routed signal; one input per output
  // channel. Stem sources connect into specific input indices to land on
  // specific physical channels.
  masterMerger = audioCtx.createChannelMerger(outputChannelCount);

  masterGainNode = audioCtx.createGain();
  if (els.masterVol) currentMasterVolume = parseFloat(els.masterVol.value);
  masterGainNode.gain.setValueAtTime(effectiveMasterGain(), audioCtx.currentTime);

  // BUG that audited the user's "channels 3-18 are silent" complaint:
  // every intermediate node defaults to channelCount = 2 + interpretation
  // = 'speakers', so an 18-channel signal entering the analyser was being
  // DOWNMIXED to stereo before it ever reached the destination, no matter
  // what destination.channelCount said. Force each intermediate node to
  // pass the full multi-channel signal through:
  if (outputChannelCount > 2) {
    for (const node of [analyserNode, masterGainNode]) {
      try {
        node.channelCount = outputChannelCount;
        node.channelCountMode = 'explicit';
        node.channelInterpretation = 'discrete';
      } catch (e) {
        console.warn('[audio] could not set multi-channel on intermediate:', e.message);
      }
    }
  }
  console.log(`[audio] graph initialized — outputChannelCount=${outputChannelCount}, destination.channelCount=${audioCtx.destination.channelCount}, maxChannelCount=${audioCtx.destination.maxChannelCount}`);

  // Graph: [stem sources] → splitter → masterMerger → analyser → masterGain → destination
  //  (or, with pitch shift active: masterGain → pitchShifter → destination)
  loopFadeNode = audioCtx.createGain();                 // the LoopList's fade out and fade in (loopListPlay); 1 at all other times
  masterMerger.connect(loopFadeNode);
  loopFadeNode.connect(analyserNode);
  analyserNode.connect(masterGainNode);
  masterGainNode.connect(audioCtx.destination);
  // Wire the pitch shifter once the master path exists. setupPitchShifter
  // is a no-op if Tone.js failed to load or if we're on multi-channel out
  // (where pitch shift would downmix the per-stem XR18 routing to stereo).
  setupPitchShifter();

  Object.keys(audioElements).forEach(chan => {
    const ae = audioElements[chan];
    const source = audioCtx.createMediaElementSource(ae);
    const stripGain = audioCtx.createGain();  // pre-split gain (fader value
                                              // × master; set by
                                              // applyMixerVolumes).
    // mediaMute sits between MediaElementSource and stripGain so the
    // LOOPER can silence the original audio WITHOUT disconnecting the
    // graph. Chrome stops advancing currentTime on a captured
    // MediaElement when its source has no output destination, which
    // froze the playhead UI during LOOPER. Keeping the connection but
    // setting mediaMute.gain to 0 silences the audio path while leaving
    // the element happily ticking.
    const mediaMute = audioCtx.createGain();
    mediaMute.gain.value = 1;
    const splitter = audioCtx.createChannelSplitter(2);
    // preFader (2026-11-01): every input of the strip (stem, looper, jam,
    // click, spoken words) joins here, ahead of the fader, so the coloured
    // level fill can read the signal as if the fader were all the way up.
    const preFader = audioCtx.createGain();
    source.connect(mediaMute);
    mediaMute.connect(preFader);
    preFader.connect(stripGain);
    const tone = audioCtx.createBiquadFilter();   // the strip's tone dial (0 dB = flat)
    tone.type = 'highshelf'; tone.frequency.value = TONE_HZ; tone.gain.value = toneDb(mixerState.tone[chan]);
    stripGain.connect(tone);
    tone.connect(splitter);
    // Level tap for the strip's coloured fill (2026-10-28) — PRE-fader
    // since 2026-11-01 (Bill: show every stem's colour whenever it has
    // signal, as if all faders were at 10). Fader, mute and boost don't
    // change it.
    const meter = audioCtx.createAnalyser();
    meter.fftSize = 1024;
    meter.smoothingTimeConstant = 0;
    preFader.connect(meter);
    stripNodes[chan] = { source, mediaMute, preFader, stripGain, tone, splitter, meter };
    trackSources[chan] = source;
  });

  loadRoutingMatrix();
  applyRouting();

  // Expose audio-graph internals on window for DevTools probing. Lets us
  // read stripGain values, master gain, loop buffer count, etc. live
  // from the console without sprinkling more console.log statements.
  window.audioCtx        = audioCtx;
  window.stripNodes      = stripNodes;
  window.masterGainNode  = masterGainNode;
  window.audioElements   = audioElements;
  window.loopBufferSources = loopBufferSources;

  initVisualizer(analyserNode);
}

// ── Pitch shift (master bus) ──────────────────────────────────────────────
// Tone.PitchShift inserted between masterGain and destination so the entire
// mixed signal shifts together while tempo stays constant. Two knobs in the
// mixer header drive it:
//   COARSE: -12..+12 semitones (whole half-steps)
//   FINE:   -50..+50 cents (fractions of a half-step)
// Total = pitchSemis + pitchCents/100, fed to pitchShifter.pitch.
//
// CAVEAT: Tone.PitchShift is stereo. When the laptop is on multi-channel
// output (XR18, 18-ch), inserting the shifter would downmix the per-stem
// channel routing back to stereo and break the band's monitor mix. The
// shifter is therefore SKIPPED in that case — the knobs still hold/save
// their value but the audio graph stays masterGain → destination.

let pitchShifter = null;
// SEMI is now quantized to half-steps from -3 to +3 (13 positions). FINE
// stays as integer cents -50..+50 for fine tuning between half-steps.
const SEMI_MIN = -3;
const SEMI_MAX = 3;
const SEMI_STEP = 0.5;
let pitchSemis = 0;   // -3..+3, step 0.5
let pitchCents = 0;   // -50..+50
let pitchSaveTimer = null;
// loadPitchState used to seed from localStorage; pitch is now per-song, so
// this is a no-op kept only because the boot sequence still calls it. The
// real load happens in loadAutomationForSong from the server response.
function loadPitchState() { /* no-op: pitch is per-song; see loadAutomationForSong */ }

function savePitchState() {
  // Pitch is a per-SESSION control now; nothing persists. No-op.
}

// One rate for the six stems: speed x pitch. Both controls are playbackRate
// based, so they multiply (a lone speed change keeps pitch via preservesPitch;
// once SEMI/FINE are off zero the pitch follows the combined rate).
function applyStemRate() {
  const total = pitchSemis + pitchCents / 100;
  const rate = (playbackSpeed || 1) * Math.pow(2, total / 12);
  const keep = total === 0;
  for (const ae of Object.values(audioElements || {})) {
    try {
      ae.preservesPitch = keep;
      ae.mozPreservesPitch = keep;
      ae.webkitPreservesPitch = keep;
      ae.playbackRate = rate;
    } catch (e) {}
  }
}

function applyPitchToShifter() {
  // playbackRate-based pitch shift. Couples tempo to pitch (~6%/semitone)
  // but works reliably without stalling the media decoder, unlike Tone.js
  // PitchShift between MediaElementSource and stripGain.
  applyStemRate();
  // Drum machine inherits the same rate (combined with playbackSpeed) so
  // SEMI/FINE knobs change the drum loop tempo too.
  try { applyRateToDrumMachine(); } catch (e) {}
  try { applyRateToBackingTrack(); } catch (e) {}
}

// Visualizer mode toggle — flips the waveform between SUM (single combined
// trace) and STEMS (six stacked lanes V/D/B/G/P/O, top→bottom). The choice
// persists across sessions in localStorage. The actual rendering switch
// lives in visualizer.js draw(); this just owns the button + the
// window.__vizMode global the renderer reads.
const VIZ_MODE_KEY = 'simpleStem.vizMode';
function setupVizModeToggle() {
  const btn = document.getElementById('viz-mode-toggle');
  if (!btn) return;
  let mode;
  try { mode = localStorage.getItem(VIZ_MODE_KEY) || 'sum'; } catch (e) { mode = 'sum'; }
  if (mode !== 'sum' && mode !== 'stems') mode = 'sum';
  window.__vizMode = mode;
  btn.textContent = mode.toUpperCase();
  btn.classList.toggle('viz-mode-stems', mode === 'stems');
  btn.addEventListener('click', () => {
    const next = window.__vizMode === 'stems' ? 'sum' : 'stems';
    window.__vizMode = next;
    btn.textContent = next.toUpperCase();
    btn.classList.toggle('viz-mode-stems', next === 'stems');
    try { localStorage.setItem(VIZ_MODE_KEY, next); } catch (e) {}
  });

  // Zoom controls (overlay on canvas top-right). visualizer.js exposes
  // vizZoomIn/Out/Reset/Level on window; we just wire the buttons to
  // them and keep the level badge in sync. Double-click on the canvas
  // and right-click are handled inside visualizer.js directly.
  const zin   = document.getElementById('viz-zoom-in');
  const zout  = document.getElementById('viz-zoom-out');
  const zlvl  = document.getElementById('viz-zoom-level');
  const syncZoomLabel = () => {
    if (zlvl && typeof window.vizZoomLevel === 'function') {
      zlvl.textContent = window.vizZoomLevel() + '×';
    }
  };
  if (zin)  zin.addEventListener('click',  () => { window.vizZoomIn && window.vizZoomIn();    syncZoomLabel(); });
  if (zout) zout.addEventListener('click', () => { window.vizZoomOut && window.vizZoomOut();  syncZoomLabel(); });
  if (zlvl) zlvl.addEventListener('click', () => { window.vizZoomReset && window.vizZoomReset(); syncZoomLabel(); });
  syncZoomLabel();
  // Right-click on the canvas resets zoom inside visualizer.js, but the
  // badge needs to refresh. Polling every 500ms catches it without
  // wiring a custom event for the one-off case.
  setInterval(syncZoomLabel, 500);
}

function setupPitchShifter() {
  // Disabled. Tone.PitchShift between MediaElementSource and stripGain
  // stalls the decoder; the working pitch path is playbackRate (see
  // applyPitchToShifter). The knobs change rate directly; no Web Audio
  // graph rewiring needed. Kept as a callable stub so existing init code
  // doesn't crash.
  console.log('[pitch] shifter disabled — knobs change playbackRate directly');
}

function updatePitchKnobUI(which) {
  const val = which === 'coarse' ? pitchSemis : pitchCents;
  const max = which === 'coarse' ? SEMI_MAX : 50;
  const knob = document.getElementById(`knob-${which}`);
  const valEl = document.getElementById(`val-${which}`);
  if (knob) {
    const indicator = knob.querySelector('.pitch-knob-indicator');
    if (indicator) {
      // Map [-max..+max] linearly to [-135°..+135°] of rotation.
      const rot = (val / max) * 135;
      indicator.style.transform = `rotate(${rot}deg)`;
    }
  }
  if (valEl) {
    let label;
    if (which === 'coarse') {
      // Half-step display: integers as-is, halves as "½".
      const sign = val > 0 ? '+' : (val < 0 ? '-' : '');
      const mag = Math.abs(val);
      const whole = Math.floor(mag);
      const half = (mag - whole) >= 0.25;
      if (val === 0) label = '0';
      else if (whole === 0) label = `${sign}½`;
      else if (half)        label = `${sign}${whole}½`;
      else                  label = `${sign}${whole}`;
    } else {
      label = val > 0 ? `+${val}` : `${val}`;
    }
    valEl.textContent = label;
    valEl.classList.toggle('nonzero', val !== 0);
  }
}

// A song loading takes its own pitch: what SAVE stored, or 0 and 0 (Bill 2026-12-13: "default position 0 ... saved with the song so I can pitch correct per song").
function pitchLoadForSong(semis, cents) {
  const sm = Number(semis), ct = Number(cents);
  pitchSemis = Number.isFinite(sm) ? Math.max(SEMI_MIN, Math.min(SEMI_MAX, Math.round(sm / SEMI_STEP) * SEMI_STEP)) : 0;
  pitchCents = Number.isFinite(ct) ? Math.max(-50, Math.min(50, Math.round(ct))) : 0;
  updatePitchKnobUI('coarse');
  updatePitchKnobUI('fine');
  applyPitchToShifter();
}
function setPitch(which, value) {
  if (which === 'coarse') {
    // Snap to nearest half-step in [-3..+3]. This is the only legal grid
    // for the SEMI knob now — no in-between values.
    const snapped = Math.round(value / SEMI_STEP) * SEMI_STEP;
    pitchSemis = Math.max(SEMI_MIN, Math.min(SEMI_MAX, snapped));
  } else {
    pitchCents = Math.max(-50, Math.min(50, Math.round(value)));
  }
  updatePitchKnobUI(which);
  applyPitchToShifter();
  savePitchState();
  markAutomationDirty();      // SAVE stores the pitch with the song
}

function renderSemiKnobMarks() {
  // Draws 13 tick marks around the SEMI knob — one per legal stop in the
  // [-3, +3] half-step quantization. Index 0..12 maps to values -3, -2.5,
  // -2, -1.5, -1, -0.5, 0, +0.5, +1, +1.5, +2, +2.5, +3. Whole-step ticks
  // render as full digits (-3..+3); half-step ticks render as a short dash.
  // The center tick at value 0 is highlighted.
  const marksHost = document.querySelector('#knob-coarse .semi-knob-marks');
  if (!marksHost) return;
  if (marksHost.childElementCount > 0) return; // already rendered
  const TOTAL = 13;
  const ARC_DEG = 270;
  const RADIUS_PX = 26;
  for (let i = 0; i < TOTAL; i++) {
    const t = i / (TOTAL - 1);
    const deg = -ARC_DEG / 2 + t * ARC_DEG;
    const value = SEMI_MIN + i * SEMI_STEP;        // -3, -2.5, -2, ..., +3
    const isWhole = Number.isInteger(value);
    const isZero  = value === 0;
    const span = document.createElement('span');
    span.className = 'semi-knob-mark'
      + (isWhole ? ' whole' : ' half')
      + (isZero  ? ' zero'  : '');
    if (isWhole) {
      span.textContent = value > 0 ? `+${value}` : `${value}`;
    } else {
      span.textContent = '·';
    }
    span.style.transform = `rotate(${deg}deg) translateY(-${RADIUS_PX}px) rotate(${-deg}deg)`;
    marksHost.appendChild(span);
  }
}

function setupPitchKnobs() {
  renderSemiKnobMarks();

  ['coarse', 'fine'].forEach(which => {
    const knob = document.getElementById(`knob-${which}`);
    if (!knob) return;
    let startY = 0, startVal = 0;
    // Drag sensitivity. COARSE is now 13 positions (-3..+3 in 0.5 steps);
    // 24 px per 0.5-step gives a 144-px sweep for the full range — same
    // total arm motion as the old -12..+12-by-1 design. FINE stays 1 cent/px.
    const PIXELS_PER_STEP = which === 'coarse' ? 24 : 1;
    const VALUE_PER_STEP  = which === 'coarse' ? SEMI_STEP : 1;

    const onMove = e => {
      const y = e.clientY ?? (e.touches && e.touches[0] ? e.touches[0].clientY : 0);
      const dy = startY - y; // dragging up = positive
      const steps = Math.round(dy / PIXELS_PER_STEP);
      setPitch(which, startVal + steps * VALUE_PER_STEP);
    };
    const onUp = () => {
      knob.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onUp);
    };
    const onDown = e => {
      e.preventDefault();
      startY = e.clientY ?? (e.touches && e.touches[0] ? e.touches[0].clientY : 0);
      startVal = which === 'coarse' ? pitchSemis : pitchCents;
      knob.classList.add('dragging');
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('touchmove', onMove, { passive: false });
      window.addEventListener('touchend', onUp);
    };
    knob.addEventListener('mousedown', onDown);
    knob.addEventListener('touchstart', onDown, { passive: false });
    knob.addEventListener('dblclick', () => setPitch(which, 0));
    knob.addEventListener('wheel', e => {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const step = which === 'coarse' ? SEMI_STEP : 1;
      const cur = which === 'coarse' ? pitchSemis : pitchCents;
      setPitch(which, cur + dir * step);
    }, { passive: false });
    knob.addEventListener('keydown', e => {
      const cur = which === 'coarse' ? pitchSemis : pitchCents;
      const step = which === 'coarse' ? SEMI_STEP : 1;
      if (e.key === 'ArrowUp')   { e.preventDefault(); setPitch(which, cur + step); }
      if (e.key === 'ArrowDown') { e.preventDefault(); setPitch(which, cur - step); }
      if (e.key === '0')         { e.preventDefault(); setPitch(which, 0); }
    });
  });

  // -/+ stepper buttons above each knob — one half-step (semi) or one cent
  // (fine) per click. Press-and-hold not implemented; for runs of more than
  // a few units, drag the knob face instead.
  document.querySelectorAll('.pitch-step-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const which = btn.dataset.knob;
      const dir = parseInt(btn.dataset.dir, 10) || 0;
      const step = which === 'coarse' ? SEMI_STEP : 1;
      const cur = which === 'coarse' ? pitchSemis : pitchCents;
      setPitch(which, cur + dir * step);
    });
  });

  // RESET button — zeroes both knobs in one click.
  const resetBtn = document.getElementById('btn-pitch-reset');
  if (resetBtn) {
    resetBtn.addEventListener('click', e => {
      e.preventDefault();
      setPitch('coarse', 0);
      setPitch('fine', 0);
    });
  }

  updatePitchKnobUI('coarse');
  updatePitchKnobUI('fine');
}

// ── Multi-channel routing helpers ─────────────────────────────────────────

// Routing matrix v2: a flat sorted list of selected output channel indices
// per stem. `routingMatrix[chan] = [0, 1]` means "stereo to Out 1-2".
// `[0, 1, 2, 3, 4, 5]` means "6 channels selected; alternate L/R" — L goes
// to even-positioned entries (0, 2, 4), R goes to odd-positioned (1, 3, 5),
// so the selection [0..5] fans L→1,3,5 and R→2,4,6. Single-channel selection
// sums L+R to mono. Lets the user click any combination of channels and get
// a sensible result.
//
// Per-stem "home" channels (0-indexed). The V button is XR18 ch 11, D is
// ch 12, etc. Used by the default routing AND by the Spread preset, which
// re-applies the same mapping so each stem gets L+R+its-own-letter.
const HOME_CHAN = {
  vocals: 10,  // V (ch 11)
  drums:  11,  // D (ch 12)
  bass:   12,  // B (ch 13)
  guitar: 13,  // G (ch 14)
  piano:  14,  // P (ch 15)
  other:  15,  // O (ch 16)
};
function loadRoutingMatrix() {
  routingMatrix = {};
  Object.keys(audioElements).forEach(ch => {
    const home = HOME_CHAN[ch];
    routingMatrix[ch] = home !== undefined ? [0, 1, home] : [0, 1];
  });
  try {
    const raw = localStorage.getItem(ROUTING_STORAGE_KEY);
    if (!raw) return;
    const stored = JSON.parse(raw);
    Object.keys(audioElements).forEach(ch => {
      if (Array.isArray(stored[ch])) {
        const arr = stored[ch]
          .filter(idx => Number.isInteger(idx) && idx >= 0 && idx < 18)
          .sort((a, b) => a - b);
        // Migration for sessions saved before the home-channel default.
        // If the stored routing doesn't already include the home channel,
        // add it so the per-stem button (V on Vocals, D on Drums, etc.)
        // is pre-lit regardless of what was saved earlier.
        const home = HOME_CHAN[ch];
        if (home !== undefined && !arr.includes(home)) arr.push(home);
        arr.sort((a, b) => a - b);
        if (arr.length) {
          routingMatrix[ch] = arr;
        } else {
          routingMatrix[ch] = home !== undefined ? [0, 1, home] : [0, 1];
        }
      }
    });
  } catch (e) {}
}

function saveRoutingMatrix() {
  try { localStorage.setItem(ROUTING_STORAGE_KEY, JSON.stringify(routingMatrix)); } catch (e) {}
}

function applyRouting() {
  if (!masterMerger || !stripNodes) return;
  Object.values(stripNodes).forEach(s => {
    try { s.splitter.disconnect(); } catch (e) {}
  });
  // Iterate every stem strip (not just routingMatrix entries) so that a
  // strip with no matrix entry at all (e.g. piano dropped from a stale
  // saved matrix) still gets the L+R fallback below.
  Object.keys(stripNodes).forEach(chan => {
    const s = stripNodes[chan];
    if (!s) return;
    const routes = routingMatrix[chan] || [];
    const sorted = [...routes].sort((a, b) => a - b);
    // Filter out output indices that don't exist on the current device.
    // When every route is out of range (e.g. a strip whose only target is
    // an XR18 channel while we're in stereo-only mode), fall back to L+R
    // so the stem still produces audible output. Without this fallback,
    // the splitter never connects to anything and the stem is silent
    // even though its meter shows signal.
    const inRange = sorted.filter(out => out < outputChannelCount);
    const fallback = !inRange.length;
    const effective = fallback ? [0, 1] : inRange;
    if (fallback) {
      // Self-heal so the UI matches what we actually routed.
      routingMatrix[chan] = [0, 1];
      console.warn(`[routing] ${chan}: all routes were out of range; fell back to L+R and persisted.`);
    }
    if (effective.length === 1) {
      const out = effective[0];
      try { s.splitter.connect(masterMerger, 0, out); } catch (e) {}
      try { s.splitter.connect(masterMerger, 1, out); } catch (e) {}
    } else {
      effective.forEach((out, i) => {
        try { s.splitter.connect(masterMerger, (i % 2 === 0) !== routingSwapLR ? 0 : 1, out); } catch (e) {}
      });
    }
  });
  // Persist any self-heals from the loop above, then re-render the UI
  // so the buttons match what is actually playing.
  try { saveRoutingMatrix(); } catch (e) {}
  try { renderRoutingButtons(); } catch (e) {}
}

// DevTools helper: print a per-stem dump of routingMatrix, mute/solo
// state, stripGain value, and whether the splitter has any connections.
// Call from console as window.debugRouting().
window.debugRouting = function () {
  const out = [];
  Object.keys(stripNodes || {}).forEach(chan => {
    const s = stripNodes[chan];
    out.push({
      chan,
      routes:      (routingMatrix[chan] || []).join(',') || '(empty)',
      muted:       !!(mixerState && mixerState.muted   && mixerState.muted[chan]),
      soloed:      !!(mixerState && mixerState.soloed  && mixerState.soloed[chan]),
      fader:       mixerState && mixerState.volumes && +mixerState.volumes[chan]?.toFixed?.(3),
      boost:       (mixerState && mixerState.boost    && mixerState.boost[chan]) || 0,
      stripGain:   s && s.stripGain && +s.stripGain.gain.value.toFixed(3),
      mediaMute:   s && s.mediaMute && +s.mediaMute.gain.value.toFixed(3),
    });
  });
  console.table(out);
  console.log('outputChannelCount =', outputChannelCount, 'masterGain =', masterGainNode?.gain?.value);
  return out;
};

function toggleStripChannel(chan, channelIdx) {
  const current = routingMatrix[chan] || [];
  const filtered = current.filter(c => c !== channelIdx);
  if (filtered.length === current.length) filtered.push(channelIdx);
  filtered.sort((a, b) => a - b);
  routingMatrix[chan] = filtered;
  saveRoutingMatrix();
  // Only rebuild THIS stem's splitter connections. The previous
  // applyRouting() rebuild touched all six stems on every click, which
  // caused an audible ~1s stutter on the others. Per-stem rebuild affects
  // only the changed stem.
  applyRoutingForStem(chan);
  renderRoutingGrids();
}

// ── One strip to every amp (*) and one strip round the amps (🍭) — Bill 2026-11-25
// * lights every amp plus L and R for this strip; pressed again it puts back what
// the strip had. 🍭 moves this strip from amp to amp round the ring (V→P→B→D→G→O),
// one step a second, its L and R left as they are; pressed again it stops and puts
// the strip's amps back. A choice in OUTPUT ROUTING ends every strip's swirl.
const stripAllPrev = {};       // chan → its routes before *
const stripSwirl = {};         // chan → { timer, i, prev }
const stripAllOn = (chan) => { const r = routingMatrix[chan] || []; return ALL_AMPS_ROUTES.every(o => r.includes(o)); };
function setStripRoutes(chan, routes, save) {
  routingMatrix[chan] = [...new Set(routes)].sort((a, b) => a - b);
  if (save) saveRoutingMatrix();
  applyRoutingForStem(chan);
  renderRoutingGrids();
}
function stopStripSwirl(chan, restore) {
  const s = stripSwirl[chan];
  if (!s) return;
  clearInterval(s.timer);
  delete stripSwirl[chan];
  if (restore) setStripRoutes(chan, s.prev, true);
}
function stopAllStripSwirls() { Object.keys(stripSwirl).forEach(c => stopStripSwirl(c, false)); }
function toggleStripAll(chan) {
  stopStripSwirl(chan, true);
  if (stripAllOn(chan)) setStripRoutes(chan, stripAllPrev[chan] || defaultRoutes(chan), true);
  else { stripAllPrev[chan] = [...(routingMatrix[chan] || [])]; setStripRoutes(chan, ALL_AMPS_ROUTES, true); }
}
function toggleStripSwirl(chan) {
  if (stripSwirl[chan]) { stopStripSwirl(chan, true); return; }
  if (outputMode === 'swirl') setOutputMode('normal');     // one swirl at a time on a strip
  const s = stripSwirl[chan] = { prev: [...(routingMatrix[chan] || [])], i: Math.max(0, AMP_RING.indexOf(HOME_CHAN[chan])), timer: null };
  const step = () => {
    const keep = (routingMatrix[chan] || []).filter(o => !AMP_RING.includes(o));   // L, R and the numbered outputs stay
    setStripRoutes(chan, [...keep, AMP_RING[s.i++ % AMP_RING.length]], false);
  };
  step();
  s.timer = setInterval(step, SWIRL_STEP_MS);
}

function applyRoutingForStem(chan) {
  const s = stripNodes && stripNodes[chan];
  if (!s || !masterMerger) return;
  try { s.splitter.disconnect(); } catch (e) {}
  const routes = routingMatrix[chan] || [];
  const sorted = [...routes].sort((a, b) => a - b);
  // Filter out any output indices that don't exist on the current device.
  // Without this, a stem whose ONLY routes are XR18 channels (e.g. Piano's
  // home channel 14 = XR18 ch15) goes silent in stereo-only mode.
  const inRange = sorted.filter(out => out < outputChannelCount);
  const fallback = !inRange.length;
  const effective = fallback ? [0, 1] : inRange;
  // Self-heal: when the fallback fires, also write the corrected routing
  // back into routingMatrix so the UI buttons reflect what is actually
  // playing, and the saved matrix stops being broken on the next reload.
  if (fallback) {
    routingMatrix[chan] = [0, 1];
    try { saveRoutingMatrix(); } catch (e) {}
    try { renderRoutingButtons(); } catch (e) {}
    console.warn(`[routing] ${chan}: all routes were out of range; fell back to L+R and persisted.`);
  }
  if (effective.length === 1) {
    const out = effective[0];
    try { s.splitter.connect(masterMerger, 0, out); } catch (e) {}
    try { s.splitter.connect(masterMerger, 1, out); } catch (e) {}
  } else {
    effective.forEach((out, i) => {
      try { s.splitter.connect(masterMerger, (i % 2 === 0) !== routingSwapLR ? 0 : 1, out); } catch (e) {}
    });
  }
}

// Switch macOS default output device server-side via `SwitchAudioSource`
// (the switchaudio-osx Homebrew package). Returns true on success, false
// if the tool isn't installed or the switch failed — caller decides
// whether to surface that to the user. Always re-routes inside the app
// regardless of the OS switch outcome, so the matrix UI stays consistent.
async function switchSystemAudioOutput(deviceName) {
  try {
    const r = await fetch('/api/audio/set-output', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: deviceName }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      console.warn('[audio] set-output failed:', d.error || r.statusText);
      if (d && d.hint) console.warn('[audio]', d.hint);
      return { ok: false, error: d.error || r.statusText, hint: d.hint };
    }
    return { ok: true, switched: !!d.switched, current: d.current };
  } catch (e) {
    console.warn('[audio] set-output threw:', e);
    return { ok: false, error: String(e && e.message || e) };
  }
}

// "Preset: Spread to 6 Stems" — sends Chrome audio to the XR18 AND assigns
// each stem its dedicated XR18 output channel (vocals→ch 11, drums→ch 12,
// bass→ch 13, guitar→ch 14, piano→ch 15, other→ch 16). Result on each
// strip: L, R, and the stem's own letter (V/D/B/G/P/O) are lit. The other
// XR18 channels are reserved for monitor mixes / FOH at the board.
// When the XR18 switch fails, diagnose WHICH failure mode this is and put
// the proven remedy in the operator's face (learned 2026-08-10, after a
// gig-day sequence of wedges): the XR18 is a composite USB device whose
// AUDIO function can crash while MIDI stays up — the device still shows
// on USB but reports 0 audio channels and vanishes from the output list.
// Mac/Logic reboots re-enumerate the same half-dead device; ONLY
// power-cycling the XR18 restarts its audio engine.
async function xr18FailureAdvice() {
  try {
    const s = await fetch('/api/audio/xr18-status').then(r => r.json());
    if (s && s.present && (!s.channels || s.channels === 0)) {
      return 'DIAGNOSIS: the XR18 is visible on USB but reports 0 audio channels — ' +
        'its internal USB audio engine has crashed.\n\n' +
        'FIX: power-cycle the XR18 (proven). Rebooting the Mac or Logic does NOT help.\n' +
        'After it boots, click the XR18 button again.';
    }
    if (s && !s.present) {
      return 'DIAGNOSIS: the XR18 is not on the USB bus at all.\n\n' +
        'FIX: re-seat the USB cable (or swap it), check the XR18 has power, ' +
        'then click the XR18 button again. If it keeps dropping, replace the cable.';
    }
  } catch (e) {}
  return 'Open System Settings → Sound → Output and pick XR18 manually.';
}

async function presetSpreadToSixAux() {
  const res = await switchSystemAudioOutput('XR18');
  if (!res.ok) {
    const hint = res.hint ? `\n\n${res.hint}` : '';
    const advice = await xr18FailureAdvice();
    alert(`Couldn't switch the macOS default output to XR18.\n\n${res.error}${hint}\n\n${advice}\n\nFalling back to in-app routing until then.`);
  }
  Object.keys(audioElements).forEach(ch => {
    const home = HOME_CHAN[ch];
    routingMatrix[ch] = home !== undefined ? [0, 1, home] : [0, 1];
  });
  saveRoutingMatrix();
  applyRouting();
  renderRoutingGrids();
}

// ── Output routing (Bill 2026-11-05) ──────────────────────────────────────
// A radio group, always one selected: Normal / All Amps / Split / Swirl,
// plus a Flip toggle beside Split. The six "amps" are the letter outputs
// around each fader, read clockwise from the top: V(ch11) P(ch15) B(ch13)
// D(ch12) G(ch14) O(ch16). L/R (ch1/2) sit at the sides and never rotate.
//   Normal   each stem on its own amp + L/R (clears Flip)
//   All Amps every stem to every amp + L/R
//   Split    left signal → odd amps (1/3/5) + L, right signal → even amps
//            (2/4/6) + R. With Flip: left → even, right → odd.
//   Swirl    goes to Normal, then every stem — and every drum kit piece —
//            steps to the next amp each second, round and round, until
//            another button is picked.
//   Flip     mirrors left/right: swaps the left/right signal assignment and
//            mirrors O↔P, G↔B, L↔R. Pressing it during Swirl ends the
//            Swirl (back to Normal) and then flips.
// Fader levels and boosts stay with their stem; only destinations change.
// Nothing here touches the song's saved metadata. Pure client-side Web
// Audio rewiring, so it works offline.
const AMP_RING = [10, 14, 12, 11, 13, 15];
const FLIP_LR = { 15: 14, 14: 15, 13: 12, 12: 13, 0: 1, 1: 0 };
const ALL_AMPS_ROUTES = [0, 1, 10, 11, 12, 13, 14, 15];
const LR_LEFT_ROUTES = [0, 10, 12, 14];
const LR_RIGHT_ROUTES = [1, 11, 13, 15];
const SWIRL_STEP_MS = 1000;
const OUTPUT_MODE_KEY = 'simpleStem.outputRouting.v1';
let outputMode = 'normal';       // 'normal' | 'all' | 'split' | 'swirl'
let outputFlipped = false;
let routingSwapLR = false;       // read by applyRouting / applyRoutingForStem
let swirlTimer = null;

function loadOutputMode() {
  try {
    const j = JSON.parse(localStorage.getItem(OUTPUT_MODE_KEY) || 'null');
    if (j && ['normal', 'all', 'split'].includes(j.mode)) outputMode = j.mode;
    outputFlipped = !!(j && j.flipped);
  } catch (e) {}
  routingSwapLR = outputFlipped;
}
function saveOutputMode() {
  try { localStorage.setItem(OUTPUT_MODE_KEY, JSON.stringify({ mode: outputMode === 'swirl' ? 'normal' : outputMode, flipped: outputFlipped })); } catch (e) {}
}

// Each stem on its own amp (V, D, B, G, P, O) plus L/R.
function defaultRoutes(ch) {
  const home = HOME_CHAN[ch];
  return home !== undefined ? [0, 1, home] : [0, 1];
}

// Replace the matrix wholesale, rebuilding only the stems whose routes
// actually changed (a full applyRouting() stutters the untouched stems).
function applyRoutingMatrix(next, save = true) {
  Object.keys(audioElements).forEach(ch => {
    const before = (routingMatrix[ch] || []).join(',');
    const after = [...(next[ch] || [])].sort((a, b) => a - b);
    routingMatrix[ch] = after;
    if (after.join(',') !== before) applyRoutingForStem(ch);
  });
  if (save) saveRoutingMatrix();
  renderRoutingGrids();
  renderRoutingFxButtons();
}

function mapRoutingMatrix(fn) {
  const next = {};
  Object.keys(audioElements).forEach(ch => {
    next[ch] = [...new Set((routingMatrix[ch] || []).map(fn))];
  });
  return next;
}

function rotateRingOnce() {
  return mapRoutingMatrix(out => {
    const i = AMP_RING.indexOf(out);
    return i < 0 ? out : AMP_RING[(i + 1) % AMP_RING.length];
  });
}

function stopSwirl() {
  if (swirlTimer) clearInterval(swirlTimer);
  swirlTimer = null;
  if (typeof kitRingStop === 'function') kitRingStop();     // the kit pieces swirl with the stems (kit-drums.js)
}

// The matrix for a mode, before Flip. Split keeps a jam/SOURCE stereo pair
// left/right: strip 1 carries the left channel, strip 2 the right.
function baseMatrixFor(mode) {
  const next = {};
  Object.keys(audioElements).forEach(ch => {
    if (mode === 'all') next[ch] = [...ALL_AMPS_ROUTES];
    else if (mode === 'split') {
      if (jamMode && ch === 'vocals') next[ch] = [...LR_LEFT_ROUTES];
      else if (jamMode && ch === 'drums') next[ch] = [...LR_RIGHT_ROUTES];
      else next[ch] = [...LR_LEFT_ROUTES, ...LR_RIGHT_ROUTES];
    } else next[ch] = defaultRoutes(ch);
  });
  return next;
}

// Put the current mode + Flip on the wire. Flip also swaps which output
// takes the stem's left vs right channel (applyRouting pairs sorted outputs
// L,R,L,R…; routingSwapLR reverses that), so Split flips even though its set
// of amps is symmetrical.
function applyOutputRouting() {
  const swapChanged = routingSwapLR !== outputFlipped;
  routingSwapLR = outputFlipped;
  const base = baseMatrixFor(outputMode === 'swirl' ? 'normal' : outputMode);
  applyRoutingMatrix(outputFlipped ? mapMatrixFlip(base) : base);
  if (swapChanged) applyRouting();
}
function mapMatrixFlip(m) {
  const next = {};
  Object.keys(m).forEach(ch => { next[ch] = [...new Set(m[ch].map(o => (o in FLIP_LR ? FLIP_LR[o] : o)))]; });
  return next;
}

function setOutputMode(mode) {
  stopSwirl();
  stopAllStripSwirls();
  outputMode = mode;
  if (mode === 'normal' || mode === 'swirl') outputFlipped = false;
  if (mode === 'swirl') {
    applyOutputRouting();           // Normal first
    if (typeof kitRingStart === 'function') kitRingStart();
    swirlTimer = setInterval(() => { applyRoutingMatrix(rotateRingOnce(), false); if (typeof kitRingStep === 'function') kitRingStep(); }, SWIRL_STEP_MS);
    renderRoutingFxButtons();
    return;
  }
  saveOutputMode();
  applyOutputRouting();
}

function toggleOutputFlip() {
  stopAllStripSwirls();
  if (outputMode === 'swirl') {      // Flip ends the Swirl: Normal, then flipped
    stopSwirl();
    outputMode = 'normal';
    outputFlipped = true;
  } else outputFlipped = !outputFlipped;
  saveOutputMode();
  applyOutputRouting();
}

// ── Routing › Input (Bill 2026-11-01) ─────────────────────────────────────
// One-click picks of WHAT plays, beside the amp tricks: SOURCE (the song's
// original stereo, see the SOURCE pill), ALL STEMS, or a stem combination.
// A combination unmutes just those stems, mutes the rest and clears solos;
// mute state is global, so the pick carries over to the next song (the
// same as the mute buttons). Add a combination by adding a row here and a
// button with the same data-input in index.html.
const ROUTING_INPUTS = {
  ALL: ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'],
  D:   ['drums'],
  BD:  ['bass', 'drums'],
  B:   ['bass'],
  BDV: ['bass', 'drums', 'vocals'],
};

function setStemInputs(list) {
  const on = new Set(list);
  CHANNELS.forEach(ch => {
    mixerState.muted[ch] = !on.has(ch);
    mixerState.soloed[ch] = false;
    const m = document.getElementById(`mute-${ch}`);
    const so = document.getElementById(`solo-${ch}`);
    if (m) m.classList.toggle('active', mixerState.muted[ch]);
    if (so) so.classList.remove('active');
  });
  try { applyMixerVolumes(); } catch (e) {}
  try { saveMixerState(); } catch (e) {}
  try { updateClearAllSolosBtn(); } catch (e) {}
  renderRoutingInputButtons();
}

function routingInputSelect(key) {
  if (key === 'SOURCE') {
    if (jamMode && jamMode.kind === 'source') return;
    if (!currentSong || currentSong.type !== 'stems') { showToast('Load a song first, then pick SOURCE.'); return; }
    engageSongSource(currentSong);
    return;
  }
  const list = ROUTING_INPUTS[key];
  if (!list) return;
  if (jamMode && jamMode.kind === 'source') leaveSongSource();
  setStemInputs(list);
}

function currentRoutingInput() {
  if (jamMode && jamMode.kind === 'source') return 'SOURCE';
  if (CHANNELS.some(ch => mixerState.soloed[ch])) return null;
  const on = CHANNELS.filter(ch => !mixerState.muted[ch]).sort().join(',');
  for (const [k, list] of Object.entries(ROUTING_INPUTS)) {
    if ([...list].sort().join(',') === on) return k;
  }
  return null;
}

function renderRoutingInputButtons() {
  const cur = currentRoutingInput();
  document.querySelectorAll('.routing-in').forEach(b => {
    b.classList.toggle('active', b.dataset.input === cur);
  });
}
// Mutes and solos change from many places; keep the highlight honest.
setInterval(() => { try { renderRoutingInputButtons(); renderRoutingFxButtons(); } catch (e) {} }, 1000);
document.addEventListener('click', (e) => {
  const b = e.target && e.target.closest ? e.target.closest('.routing-in') : null;
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  routingInputSelect(b.dataset.input);
});

function bindRoutingFxButtons() {
  const b = document.querySelector('.routing-fx-flip');
  if (b && !b.dataset.fxBound) {
    b.dataset.fxBound = '1';
    b.addEventListener('click', e => { e.stopPropagation(); toggleOutputFlip(); });
  }
}
document.addEventListener('change', (e) => {
  const r = e.target && e.target.matches && e.target.matches('input[name="output-routing"]') ? e.target : null;
  if (r && r.checked) setOutputMode(r.value);
});

function renderRoutingFxButtons() {
  const multi = outputChannelCount > 2;
  // Amp tricks need a multi-channel device; the Input picks always work.
  document.querySelectorAll('.routing-fx input[name="output-routing"]').forEach(r => {
    r.checked = r.value === outputMode;
    r.disabled = !multi;
  });
  const flip = document.querySelector('.routing-fx-flip');
  if (flip) {
    flip.classList.toggle('active', outputFlipped);
    flip.setAttribute('aria-pressed', outputFlipped ? 'true' : 'false');
    flip.disabled = !multi;
  }
}

// ── Click track (v2 — whole-song, source-synced, Other-strip routed) ────
// Rebuilt 2026-07-07 per Bill's spec. One dynamically generated beat grid
// per loaded source (window.songBeatGrid, fitted by the visualizer at
// decode time to the SAME audio the operator sees), consumed four ways:
//   1. CLICK button (next to LOOPER): latching whole-song metronome.
//   2. "+ Click" action beneath the visualizer: click audible for the
//      whole section under the playhead (persisted with the sections).
//   3. "+ Count-in" action: 4 grid beats audible just BEFORE the flagged
//      section; on the first section this arms the song-start count-in.
//   4. MIDI SYNC: 24-ppqn MIDI clock broadcast by the sidecar, tempo
//      slaved to the same grid × current playback rate.
// The click's audio is an oscillator routed through the OTHER channel
// strip's stripGain, so the Other fader / mute / solo / output routing
// control its level and destination (Bill: "this click track audio uses
// the Other track volume/mute/solo/output selector"). The sync source is
// whatever is actually playing — stems, backing track, or drum machine.
// 2026-11-17: the click now plays through the DRUMS strip (clickOutputNode),
// and the clock button has a twin on the Drum fader (#drums-click-btn).
let midiSyncOn = false;               // MIDI SYNC button state
let clickLastScheduledBeat = -1;
let clickLastSongTime = 0;
let clickSchedulerStarted = false;
// Optional manual override for the first-downbeat time — settable via a
// future "tap first beat" button. null = auto from onsets/grid.
let clickBeatOffsetOverride = null;

function getClickGrid() {
  const g = window.songBeatGrid;
  if (g && g.period > 0) return g;
  const bpm = (currentSong && currentSong.practiceBpm) || 120;
  return { bpm, period: 60 / bpm, phase: legacyBeatOffsetSec(), source: 'fallback' };
}

// Binary search: first index in sorted array arr with arr[k] >= x.
function gridLowerBound(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; }
  return lo;
}

// Local beat period near song-time t: for a DP-tracked grid this follows
// the band's drift (average of the surrounding intervals); for a fixed
// grid it's just the global period.
function gridLocalPeriod(g, t) {
  const b = g && g.beats;
  if (!b || b.length < 2) return g ? g.period : 0.5;
  let k = gridLowerBound(b, t);
  const a = Math.max(1, Math.min(k - 1, b.length - 3));
  let sum = 0, n = 0;
  for (let i = a; i < Math.min(a + 4, b.length); i++) { sum += b[i] - b[i - 1]; n++; }
  return n ? sum / n : g.period;
}

// First onset ≥ 50ms — the pre-grid heuristic, kept as the fallback.
function legacyBeatOffsetSec() {
  if (typeof clickBeatOffsetOverride === 'number') return clickBeatOffsetOverride;
  const onsets = window.songOnsetTimes;
  if (Array.isArray(onsets) && onsets.length) {
    for (const t of onsets) { if (t >= 0.05) return t; }
  }
  return 0;
}

// Where the song's first real downbeat lands, snapped to the beat grid
// when one exists. Anchors the song-start count-in.
function getBeatOffsetSec() {
  if (typeof clickBeatOffsetOverride === 'number') return clickBeatOffsetOverride;
  const first = legacyBeatOffsetSec();
  const g = window.songBeatGrid;
  if (g && Array.isArray(g.beats) && g.beats.length) {
    const k = gridLowerBound(g.beats, first);
    const cands = [g.beats[Math.max(0, k - 1)], g.beats[Math.min(k, g.beats.length - 1)]];
    const snapped = Math.abs(cands[0] - first) <= Math.abs(cands[1] - first) ? cands[0] : cands[1];
    if (snapped >= 0 && Math.abs(snapped - first) <= 0.12) return snapped;
  } else if (g && g.period > 0) {
    const n = Math.round((first - g.phase) / g.period);
    const snapped = g.phase + n * g.period;
    if (snapped >= 0 && Math.abs(snapped - first) <= 0.12) return snapped;
  }
  return first;
}

// The Drum strip's fader is the click's output (Bill 2026-11-17; it was the
// Other strip) — the Drum fader, mute, solo and output routing all apply. It
// joins at the fader itself, after the point where the MPL button silences
// the drum stem, so the click still sounds with the MPL as the drum track.
// Falls back to master gain until the strips have been built (first stems init).
function clickOutputNode() {
  const st = (typeof stripNodes === 'object' && stripNodes) ? stripNodes.drums : null;
  return (st && st.stripGain) ? st.stripGain : masterGainNode;
}

// Click timing trim. The automatic outputLatency compensation tried here
// earlier made clicks land ~20 ms EARLY (Bill, Another Brick in the Wall)
// — Chrome's media clock already accounts for device latency, so the
//'compensation' was a double-subtract. Removed. What remains is the
// manual trim knob beneath the visualizer (±5 ms steps, persisted):
//   localStorage 'simpleStem.clickTrimMs'  (positive = clicks later,
//   negative = earlier; default 0). Read live on every click.
function clickSchedulingOffsetSec() {
  let trim = 0;
  try { trim = (parseFloat(localStorage.getItem('simpleStem.clickTrimMs')) || 0) / 1000; } catch (e) {}
  return trim;
}

function clickTrimMs() {
  try { return Math.round(parseFloat(localStorage.getItem('simpleStem.clickTrimMs')) || 0); } catch (e) { return 0; }
}

function setClickTrimMs(v) {
  v = Math.max(-60, Math.min(60, Math.round(v)));
  try { localStorage.setItem('simpleStem.clickTrimMs', String(v)); } catch (e) {}
  const el = document.getElementById('click-trim-val');
  if (el) el.textContent = (v > 0 ? '+' : '') + v + 'ms';
  // The ± buttons now live on the Other strip corners and have no visible
  // readout; surface the current trim in their tooltip so hovering shows it
  // (Bill 2026-07-09).
  const label = (v > 0 ? '+' : '') + v + 'ms';
  const minus = document.getElementById('click-trim-minus');
  const plus  = document.getElementById('click-trim-plus');
  if (minus) minus.title = `Click timing (currently ${label}): shift every click 5ms EARLIER. ±60ms range. Persists per machine.`;
  if (plus)  plus.title  = `Click timing (currently ${label}): shift every click 5ms LATER. ±60ms range. Persists per machine.`;
  return v;
}

function fireClickAt(when, downbeat) {
  when = Math.max(audioCtx.currentTime, when + clickSchedulingOffsetSec());
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = 'triangle';
  osc.frequency.value = downbeat ? 1800 : 1200;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(downbeat ? 0.5 : 0.32, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
  osc.connect(gain);
  gain.connect(clickOutputNode());
  osc.start(when);
  osc.stop(when + 0.08);
}

// Mode-aware playback probe: whatever source is audible drives the click —
// drum machine, backing track, or the stems master.
function clickPlaybackState() {
  const src = (typeof activeSourceEl === 'function') ? activeSourceEl() : null;
  if (src && src.src && !src.paused) {
    return { pos: src.currentTime, rate: src.playbackRate || 1, playing: true };
  }
  for (const ch of CHANNELS) {
    const ae = audioElements[ch];
    if (ae && ae.src && !ae.paused) {
      return { pos: ae.currentTime, rate: ae.playbackRate || 1, playing: true };
    }
  }
  return { pos: 0, rate: 1, playing: false };
}

// Playhead position even while paused (for the +Click/+Count-in actions).
function clickPlayheadPos() {
  const src = (typeof activeSourceEl === 'function') ? activeSourceEl() : null;
  if (src && src.src) return src.currentTime;
  for (const ch of CHANNELS) {
    const ae = audioElements[ch];
    if (ae && ae.src) return ae.currentTime;
  }
  return 0;
}

// Click regions are DERIVED from click-track automation events. Pressing
// the clock button on the OTHER strip drops a 'click-on' or 'click-off'
// action at the playhead (persisted like any other action), and the
// scheduler treats a beat at song-time t as click-active iff the most
// recent click event at-or-before t is 'click-on'. Scrub-safe by
// construction: no state machine to resync after a seek.
function clickStateAt(t) {
  let on = false, last = -1;
  if (Array.isArray(automationEvents)) {
    for (const e of automationEvents) {
      if ((e.type === 'click-on' || e.type === 'click-off') && e.t <= t + 0.001 && e.t >= last) {
        last = e.t;
        on = (e.type === 'click-on');
      }
    }
  }
  return on;
}

// COUNT-IN IN FRONT OF A SPOT (Bill 2026-12-02): "under the visualizer, add a button next to +CLIP that adds a count in in
// front of this spot and make the song start at the count in." + COUNT-IN drops one 'count-start' action on the grid beat
// nearest the playhead (a song has one; a second press elsewhere moves it, a press on it takes it away). Its four beats
// before the spot click, and a song played from the top starts at the first of them instead of at 0:00: the music of
// that bar plays under the count. It is part of the timeline, so SAVE keeps it.
function countStartEvent() { return (Array.isArray(automationEvents) && automationEvents.find(e => e.type === 'count-start')) || null; }
function gridBeatNear(t) {
  const g = getClickGrid();
  if (g && Array.isArray(g.beats) && g.beats.length) { const k = gridLowerBound(g.beats, t), a = g.beats[Math.max(0, k - 1)], b = g.beats[Math.min(g.beats.length - 1, k)]; return Math.abs(a - t) <= Math.abs(b - t) ? a : b; }
  return Math.max(0, g.phase + Math.round((t - g.phase) / g.period) * g.period);
}
function countStartFrom(e) {                                 // where its count-in begins: the fourth grid beat before the spot
  const g = getClickGrid();
  if (g && Array.isArray(g.beats) && g.beats.length) { const k = gridLowerBound(g.beats, e.t - 0.05); if (k >= 4) return g.beats[k - 4]; }
  return Math.max(0, e.t - 4 * g.period);
}
function addCountStartAtPlayhead() {
  if (!automationCurrentBase || !Array.isArray(automationEvents)) { showToast('Load a song first'); return; }
  const spot = Math.round(gridBeatNear(currentPlayheadSec()) * 1000) / 1000, had = countStartEvent(), g = getClickGrid();
  for (let i = automationEvents.length - 1; i >= 0; i--) if (automationEvents[i].type === 'count-start') automationEvents.splice(i, 1);
  const off = had && Math.abs(had.t - spot) < g.period * 0.6;                  // pressed on the one that is there: take it away
  if (!off) { automationEvents.push({ t: spot, type: 'count-start', label: '', fired: true }); automationEvents.sort((a, b) => a.t - b.t); }
  markAutomationDirty();
  try { renderAutomationLane(); } catch (e) {}
  clickLastScheduledBeat = -1;
  const cs = countStartEvent();
  showToast(off ? 'Count-in removed: the song starts at 0:00 again. SAVE keeps it.'
    : `Count-in in front of ${formatTime(spot)}: played from the top, the song now starts at ${formatTime(countStartFrom(cs))} with four clicks. SAVE keeps it.`);
}

// Is a grid beat at song-time t audible? Either the click track is ON at t
// (per the click events), or COUNT-IN is armed and t falls in the 4-beat
// lead-in window before a mid-song click-on point (the song-start lead-in
// is the togglePlayPause pre-roll — beats before t=0 can't play from the
// timeline).
function clickBeatAudible(t, period) {
  if (clickStateAt(t)) return true;
  const cs = countStartEvent();                              // the count-in in front of a spot (+ COUNT-IN): its four beats click
  if (cs && t >= countStartFrom(cs) - 0.02 && t < cs.t - 0.02) return true;
  if (automationCountIn && Array.isArray(automationEvents)) {
    for (const e of automationEvents) {
      if (e.type === 'click-on' && e.t > 0.1 &&
          t >= e.t - 4 * period - 0.02 && t < e.t - 0.02) return true;
    }
  }
  return false;
}

function setupClickTrack() {
  const btn = document.getElementById('btn-click-toggle');
  if (btn) btn.addEventListener('click', () => {
    if (!currentSong || !Array.isArray(automationEvents)) {
      showToast('Load a song first');
      return;
    }
    try { initAudioCtx(); } catch (e) {}
    const pos = clickPlayheadPos();
    const turningOn = !clickStateAt(pos);
    // Turning ON mid-beat quantizes the on-point UP to the next tracked
    // beat, so the click enters cleanly ON the beat instead of starting
    // at whatever instant the button was pressed (Bill 2026-07-07).
    // Turning OFF stays immediate — silence never sounds wrong.
    let evT = Math.round(pos * 1000) / 1000;
    if (turningOn) {
      const g = getClickGrid();
      if (g && g.beats && g.beats.length) {
        const k = gridLowerBound(g.beats, pos + 0.02);
        if (k < g.beats.length) evT = Math.round((g.beats[k] - 0.002) * 1000) / 1000;
      } else if (g && g.period > 0) {
        const n = Math.ceil((pos + 0.02 - g.phase) / g.period);
        evT = Math.round((g.phase + n * g.period - 0.002) * 1000) / 1000;
      }
    }
    automationEvents.push({
      t: evT,
      type: turningOn ? 'click-on' : 'click-off',
      label: '',
      fired: true,
    });
    automationEvents.sort((a, b) => a.t - b.t);
    markAutomationDirty();
    try { renderAutomationLane(); } catch (e) {}
    updateClickButton();
    clickLastScheduledBeat = -1;
    showToast(turningOn
      ? `Click track ON at the next beat (${evT.toFixed(1)}s) — action set into the song`
      : `Click track OFF from ${evT.toFixed(1)}s — action set into the song`);
  });
  const syncBtn = document.getElementById('midi-btn-midi-sync');
  if (syncBtn) syncBtn.addEventListener('click', () => {
    midiSyncOn = !midiSyncOn;
    syncBtn.classList.toggle('active', midiSyncOn);
  });
  // Click trim: ±5 ms steps, ±60 ms range, persisted, applied live. The ±
  // buttons sit on the Other strip header corners. Handled via document-level
  // delegation so they keep working even if the strip DOM gets re-rendered,
  // and each press toasts the new value — the strip has no readout, and a
  // press with zero feedback reads as a dead button (Bill 2026-07-10).
  document.addEventListener('click', (e) => {
    if (!e.target || !e.target.closest) return;
    const minus = e.target.closest('#click-trim-minus');
    const plus  = e.target.closest('#click-trim-plus');
    if (!minus && !plus) return;
    const v = setClickTrimMs(clickTrimMs() + (plus ? 5 : -5));
    const dir = v === 0 ? 'on the beat' : (v > 0 ? 'later' : 'earlier');
    showToast(`Click timing: ${(v > 0 ? '+' : '')}${v}ms (${dir})`);
  });
  setClickTrimMs(clickTrimMs());
  startClickScheduler();
}

// Clock-button state coloring: YELLOW while the click track is ON at the
// playhead, GREEN when a song is loaded and it's ready to press. The
// on-the-beat flash itself is driven by the scheduler tick (clickBeatFlash)
// so it pulses in time with the grid — a visual confirmation that the grid
// is locked to the music before you commit a click-on.
function updateClickButton() {
  const btn = document.getElementById('btn-click-toggle');
  if (!btn) return;
  const onNow = !!currentSong && clickStateAt(clickPlayheadPos());
  btn.classList.toggle('click-live', onNow);
  btn.classList.toggle('click-ready', !!currentSong && !onNow);
  const twin = document.getElementById('drums-click-btn');     // the same button on the Drum fader
  if (twin) { twin.classList.toggle('click-live', onNow); twin.classList.toggle('click-ready', !!currentSong && !onNow); }
}

// Timeline time readout: elapsed (left, mm:ss), total (right), and a
// floating timestamp riding above the slider thumb at the playhead.
// Driven from the click scheduler tick so it tracks WHATEVER source is
// playing (stems / backing / drum machine) and follows seeks while paused.
function formatTimeMMSS(secs) {
  if (!isFinite(secs) || secs < 0) secs = 0;
  const m = Math.floor(secs / 60), s2 = Math.floor(secs % 60);
  return `${String(m).padStart(2, '0')}:${String(s2).padStart(2, '0')}`;
}

function activeDurationSec() {
  if (drumMachineActive) return songDurationSec();      // the song's length, not the loop's
  const src = (typeof activeSourceEl === 'function') ? activeSourceEl() : null;
  if (src && isFinite(src.duration) && src.duration > 0) return src.duration;
  for (const ch of CHANNELS) {
    const ae = audioElements[ch];
    if (ae && ae.src && isFinite(ae.duration) && ae.duration > 0) return ae.duration;
  }
  return (currentSong && (currentSong.duration_sec || currentSong.duration)) || 0;
}

function updateTimelineTimeUI(t) {
  const tt = document.getElementById('timeline-tooltip');
  const cur = document.getElementById('time-current');
  const durEl = document.getElementById('time-duration');
  const dur = activeDurationSec();
  // #time-current / #time-duration use formatTime (m:ss) — the SAME
  // format as the sync-loop writer at els.timeCurrent. Two writers with
  // different formats ("0:00" vs "00:00") alternated four times a second
  // and read as a flashing readout (Bill 2026-08-09). The floating
  // tooltip keeps mm:ss below.
  if (cur) cur.textContent = formatTime(t);
  if (durEl && dur > 0) durEl.textContent = formatTime(dur);
  if (tt) {
    tt.textContent = formatTimeMMSS(t);
    const pct = dur > 0 ? Math.min(100, Math.max(0, (t / dur) * 100)) : 0;
    tt.style.left = pct + '%';
    tt.classList.toggle('flip', pct > 82);
  }
}

function clickBeatFlash(st) {
  const btn = document.getElementById('btn-click-toggle');
  if (!btn) return;
  let flash = false;
  if (st.playing) {
    const g = getClickGrid();
    const b = g.beats;
    if (b && b.length > 1) {
      const k = Math.max(1, gridLowerBound(b, st.pos));
      const prev = b[k - 1], next = b[Math.min(k, b.length - 1)];
      const span = Math.max(0.05, next - prev);
      const frac = (st.pos - prev) / span;
      flash = frac >= 0 && frac < 0.28;
    } else {
      let frac = ((st.pos - g.phase) / g.period) % 1;
      if (frac < 0) frac += 1;
      flash = frac < 0.28;
    }
  }
  btn.classList.toggle('beat-flash', flash);
  const twin = document.getElementById('drums-click-btn');
  if (twin) twin.classList.toggle('beat-flash', flash);
}

// ── MIDI clock sync ──────────────────────────────────────────────────────
// The sidecar owns the actual 24-ppqn clock thread (HTTP can't carry
// 50 msgs/sec). The portal just reconciles: playing → start at the grid's
// effective BPM, rate change → bpm update, paused/stopped → stop.
let midiClockState = { running: false, bpmSent: 0, lastPost: 0, warned: false };

async function midiClockPost(body) {
  try {
    const r = await fetch('/api/midi/clock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    midiClockState.warned = false;
    return true;
  } catch (e) {
    if (!midiClockState.warned) {
      console.warn('[midi-sync] clock post failed (sidecar down?):', e.message);
      showToast('MIDI Sync: sidecar unreachable — start it with ./performer.sh start');
      midiClockState.warned = true;
    }
    return false;
  }
}

function midiClockReconcile(st) {
  if (!midiSyncOn) {
    if (midiClockState.running) { midiClockState.running = false; midiClockPost({ action: 'stop' }); }
    return;
  }
  const g = getClickGrid();
  // Local tempo: with a DP-tracked grid the MIDI clock follows the band's
  // drift instead of broadcasting one global BPM for the whole song.
  const localPeriod = st.playing ? gridLocalPeriod(g, st.pos) : g.period;
  const bpm = Math.round((60 / localPeriod) * (st.rate || 1) * 10) / 10;
  const now = Date.now();
  if (st.playing && !midiClockState.running) {
    midiClockState.running = true; midiClockState.bpmSent = bpm; midiClockState.lastPost = now;
    midiClockPost({ action: 'start', bpm });
  } else if (!st.playing && midiClockState.running) {
    midiClockState.running = false;
    midiClockPost({ action: 'stop' });
  } else if (st.playing && Math.abs(bpm - midiClockState.bpmSent) > 0.5 && now - midiClockState.lastPost > 500) {
    midiClockState.bpmSent = bpm; midiClockState.lastPost = now;
    midiClockPost({ action: 'bpm', bpm });
  }
}

// ── Audio-engine wedge watchdog (2026-08-09) ─────────────────────────────
// Postmortem: coreaudiod stopped consuming samples on the XR18. Chrome
// force-suspended every AudioContext (resume() "succeeds", then Chrome
// re-suspends ~1 s later), the six stem elements froze at their position
// and eventually flipped to MEDIA_ERR_DECODE — and the portal kept
// showing the pause icon with the readout stuck at 00:00. Nothing
// noticed, nothing recovered. Two stages, per Bill's loud-failure rule:
//   Stage 1 (self-heal, silent): transport says playing but the playhead
//     hasn't moved ~2 s → resume the AudioContext and revive any stem
//     element carrying a MediaError (load() → seek back → play()).
//   Stage 2 (operator, loud): still frozen ~5 s → red banner with ONE
//     button, KICK AUDIO ENGINE → POST /api/audio/kick-coreaudio (the
//     software equivalent of re-plugging the XR18 USB cable), wait for
//     re-enumeration, resume, revive, replay from the stuck position.
// The banner clears itself the moment the playhead moves again.
const audioWedge = { lastPos: -1, stalls: 0, healing: false, lastHeal: 0, banner: null };

async function audioWedgeRecoverElements() {
  if (audioCtx && audioCtx.state === 'suspended') {
    try { await audioCtx.resume(); } catch (e) {}
  }
  const jobs = [];
  for (const ch of CHANNELS) {
    const ae = audioElements[ch];
    if (!ae || !ae.src || !ae.error) continue;
    jobs.push(new Promise(res => {
      const t = ae.currentTime || 0;
      const wasPlaying = isPlaying;
      const onOk = () => {
        ae.removeEventListener('canplay', onOk);
        try { ae.currentTime = t; } catch (e) {}
        if (wasPlaying) ae.play().catch(() => {});
        res(true);
      };
      ae.addEventListener('canplay', onOk);
      setTimeout(() => { ae.removeEventListener('canplay', onOk); res(false); }, 5000);
      try { ae.load(); } catch (e) { res(false); }
    }));
  }
  if (jobs.length) {
    console.warn('[audio-wedge] reviving', jobs.length, 'errored stem element(s)');
    await Promise.all(jobs);
  }
}

function audioWedgeBanner(show) {
  if (!show) {
    if (audioWedge.banner) { audioWedge.banner.remove(); audioWedge.banner = null; }
    return;
  }
  if (audioWedge.banner) return;
  const bar = document.createElement('div');
  bar.id = 'audio-wedge-banner';
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;' +
    'background:#c62828;color:#fff;font:600 15px/1.4 system-ui;' +
    'padding:10px 16px;display:flex;align-items:center;gap:14px;justify-content:center;' +
    'box-shadow:0 2px 12px rgba(0,0,0,.4)';
  const msg = document.createElement('span');
  msg.textContent = 'AUDIO ENGINE WEDGED — playback is frozen (output device not consuming samples)';
  const btn = document.createElement('button');
  btn.textContent = 'KICK AUDIO ENGINE';
  btn.style.cssText = 'background:#fff;color:#c62828;border:0;border-radius:6px;' +
    'padding:6px 14px;font:700 14px system-ui;cursor:pointer';
  btn.addEventListener('click', async () => {
    btn.disabled = true; btn.textContent = 'KICKING…';
    try {
      const r = await fetch('/api/audio/kick-coreaudio', { method: 'POST' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || ('HTTP ' + r.status));
      await new Promise(res => setTimeout(res, 4000));
      await audioWedgeRecoverElements();
      if (audioCtx && audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (e) {} }
      if (isPlaying) {
        for (const ch of CHANNELS) {
          const ae = audioElements[ch];
          if (ae && ae.src && ae.paused) ae.play().catch(() => {});
        }
      }
      btn.textContent = 'KICKED — recovering…';
      setTimeout(() => { if (audioWedge.banner) { btn.disabled = false; btn.textContent = 'KICK AUDIO ENGINE'; } }, 6000);
    } catch (e) {
      btn.disabled = false; btn.textContent = 'KICK FAILED — RETRY';
      console.warn('[audio-wedge] kick failed:', e.message);
    }
  });
  bar.appendChild(msg); bar.appendChild(btn);
  document.body.appendChild(bar);
  audioWedge.banner = bar;
  console.warn('[audio-wedge] banner shown — playback frozen, operator action offered');
  // Refine the message if this is the XR18-side crash (device on USB but
  // 0 audio channels): kicking coreaudiod can't fix that — only a power
  // cycle of the XR18 restarts its audio engine.
  (async () => {
    try {
      const s = await fetch('/api/audio/xr18-status').then(r => r.json());
      if (audioWedge.banner === bar && s && s.present && (!s.channels || s.channels === 0)) {
        msg.textContent = 'XR18 USB AUDIO ENGINE CRASHED — power-cycle the XR18 (Mac reboot won\'t help), then press play';
      } else if (audioWedge.banner === bar && s && !s.present) {
        msg.textContent = 'XR18 IS OFF THE USB BUS — re-seat the cable / check power, then press play';
      }
    } catch (e) {}
  })();
}

function audioWedgeWatchdog(st) {
  if (!st.playing) {
    audioWedge.stalls = 0; audioWedge.lastPos = -1;
    audioWedgeBanner(false);
    return;
  }
  const moved = Math.abs(st.pos - audioWedge.lastPos) > 0.05;
  if (moved || audioWedge.lastPos < 0) {
    audioWedge.stalls = 0;
    audioWedgeBanner(false);
  } else {
    audioWedge.stalls++;
  }
  audioWedge.lastPos = st.pos;
  const now = Date.now();
  if (audioWedge.stalls >= 2 && !audioWedge.healing && now - audioWedge.lastHeal > 3000) {
    audioWedge.healing = true; audioWedge.lastHeal = now;
    console.warn('[audio-wedge] playhead frozen at', st.pos.toFixed(2), '— self-heal pass');
    audioWedgeRecoverElements().finally(() => { audioWedge.healing = false; });
  }
  if (audioWedge.stalls >= 5) audioWedgeBanner(true);
}

// ── Cache-prune timed dialog (Bill 2026-08-09) ───────────────────────────
// The server never silently deletes cache entries. When ~/.bt-cache
// exceeds its cap the server arms an eviction plan and this dialog
// surfaces it: cache + disk stats, the oldest-untouched songs slated for
// removal, and a 30-second countdown. Timeout or CLEAN NOW → the plan
// executes (hands-free mid-gig). "I'LL FREE SPACE MYSELF" → nothing is
// deleted and the server stays quiet for 24 h.
let pruneDialogEl = null;

function fmtGB(bytes) { return (bytes / 1e9).toFixed(1) + ' GB'; }

async function checkPrunePending() {
  if (pruneDialogEl) return;
  try {
    const d = await fetch('/api/cache/prune-pending').then(r => r.json());
    if (d && d.pending) showPruneDialog(d.pending);
  } catch (e) {}
}
setInterval(checkPrunePending, 60 * 1000);
setTimeout(checkPrunePending, 8000);

function showPruneDialog(p) {
  if (pruneDialogEl) return;
  const wrap = document.createElement('div');
  wrap.id = 'cache-prune-dialog';
  wrap.style.cssText = 'position:fixed;top:12%;left:50%;transform:translateX(-50%);z-index:99998;' +
    'width:520px;max-width:92vw;background:#263238;color:#eceff1;border-radius:12px;' +
    'box-shadow:0 8px 40px rgba(0,0,0,.5);font:14px/1.5 system-ui;padding:18px 20px;' +
    'border:2px solid #ffb300';
  const days = (used) => Math.max(0, Math.round((Date.now() - used) / 86400000));
  const songList = (p.songs || []).slice(0, 6)
    .map(s => `<div style="display:flex;justify-content:space-between;gap:10px">` +
      `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${s.song.replace(/^STEMS\//, '')}</span>` +
      `<span style="color:#90a4ae;flex:none">${fmtGB(s.bytes)} · untouched ${days(s.oldestUsed)}d</span></div>`)
    .join('');
  const more = (p.songs || []).length > 6 ? `<div style="color:#90a4ae">… and ${p.songs.length - 6} more</div>` : '';
  const disk = p.disk
    ? `${fmtGB(p.disk.freeBytes)} free of ${fmtGB(p.disk.totalBytes)} (${p.disk.capacity} used)`
    : 'unknown';
  wrap.innerHTML =
    `<div style="font-weight:700;font-size:16px;color:#ffb300;margin-bottom:6px">CACHE CLEANUP PENDING</div>` +
    `<div>Stem cache is <b>${fmtGB(p.totalBytes)}</b> — over its ${fmtGB(p.capBytes)} cap by <b>${fmtGB(p.overBytes)}</b>.<br>` +
    `Disk: ${disk}</div>` +
    `<div style="margin:10px 0 4px;color:#90a4ae">Oldest untouched songs slated for removal ` +
    `(${p.planFiles} files, ${fmtGB(p.planBytes)}):</div>` +
    `<div style="max-height:150px;overflow:auto;background:#1c262b;border-radius:8px;padding:8px 10px">${songList}${more}</div>` +
    `<div style="display:flex;align-items:center;gap:12px;margin-top:14px">` +
    `<button id="prune-now-btn" style="background:#ffb300;color:#263238;border:0;border-radius:6px;padding:8px 14px;font:700 14px system-ui;cursor:pointer">CLEAN NOW</button>` +
    `<button id="prune-defer-btn" style="background:transparent;color:#eceff1;border:1px solid #607d8b;border-radius:6px;padding:8px 14px;font:600 14px system-ui;cursor:pointer">I'LL FREE SPACE MYSELF</button>` +
    `<span id="prune-countdown" style="margin-left:auto;color:#90a4ae"></span></div>`;
  document.body.appendChild(wrap);
  pruneDialogEl = wrap;

  let remaining = 30;
  const cd = wrap.querySelector('#prune-countdown');
  cd.textContent = `auto-cleans in ${remaining}s`;
  const timer = setInterval(() => {
    remaining--;
    if (remaining > 0) { cd.textContent = `auto-cleans in ${remaining}s`; return; }
    clearInterval(timer);
    doExecute();
  }, 1000);
  const close = () => { clearInterval(timer); try { wrap.remove(); } catch (e) {} pruneDialogEl = null; };
  const doExecute = async () => {
    cd.textContent = 'cleaning…';
    try {
      const r = await fetch('/api/cache/prune-execute', { method: 'POST' }).then(r => r.json());
      showToast(`Cache cleaned: removed ${r.removed} files, freed ${fmtGB(r.freedBytes || 0)}`);
    } catch (e) { showToast('Cache clean failed: ' + e.message); }
    close();
  };
  wrap.querySelector('#prune-now-btn').addEventListener('click', () => { clearInterval(timer); doExecute(); });
  wrap.querySelector('#prune-defer-btn').addEventListener('click', async () => {
    try { await fetch('/api/cache/prune-defer', { method: 'POST' }); } catch (e) {}
    showToast('Nothing deleted — cache checks paused for 24h so you can free space yourself');
    close();
  });
}

// ── Drum pattern choices (cached) ────────────────────────────────────────
// One fetch of /api/drum-machine/all-grouped feeds every library row's
// drum-pattern pulldown. Families arrive sorted by BPM, patterns sorted
// within each family. A failed fetch clears the memo so the next render
// retries.
let _drumChoicesPromise = null;
function getDrumPatternChoices() {
  if (!_drumChoicesPromise) {
    _drumChoicesPromise = fetch('/api/drum-machine/all-grouped')
      .then(r => r.json())
      .then(d => {
        const fams = (d && Array.isArray(d.families)) ? d.families.slice() : [];
        // Non-conforming filenames (e.g. "63.m4a", Bill 2026-08-20) land
        // in the server's "other" bucket. Surface them as their own
        // optgroup so they are selectable like any pattern; the pick
        // endpoint matches them exactly by name.
        if (d && Array.isArray(d.other) && d.other.length) {
          fams.push({ label: 'Other', patterns: d.other.map(o => ({ label: o.label })) });
        }
        return fams;
      })
      .catch(() => { _drumChoicesPromise = null; return []; });
  }
  return _drumChoicesPromise;
}

// ── The scheduler ────────────────────────────────────────────────────────
// One permanent 60 ms interval (NOT requestAnimationFrame — rAF stops
// entirely when the tab is hidden or the window is covered, which would
// silence the click and freeze the MIDI clock mid-song). Background tabs
// clamp intervals to 1 s, so the look-ahead widens to 1.5 s when hidden;
// Web Audio scheduling stays sample-accurate either way. Each pass reads
// the active source's position, schedules any grid beats inside the
// look-ahead that pass the audibility gates, and reconciles the MIDI
// clock. Beat cursor resets on backward seeks (covers scrub + LOOPER wrap).
let clickBtnSyncCounter = 0;

function startClickScheduler() {
  if (clickSchedulerStarted) return;
  clickSchedulerStarted = true;
  setInterval(() => {
    const st = clickPlaybackState();
    midiClockReconcile(st);
    clickBeatFlash(st);
    ++clickBtnSyncCounter;
    if (clickBtnSyncCounter % 4 === 0) updateTimelineTimeUI(st.playing ? st.pos : clickPlayheadPos());
    if (clickBtnSyncCounter % 8 === 0) updateClickButton();
    if (clickBtnSyncCounter % 16 === 0) { try { audioWedgeWatchdog(st); } catch (e) {} }
    if (!st.playing || !audioCtx) return;
    if (st.pos < clickLastSongTime - 0.1) clickLastScheduledBeat = -1;
    clickLastSongTime = st.pos;
    if (!Array.isArray(automationEvents) || !automationEvents.some(e => e.type === 'click-on' || e.type === 'count-start')) {
      clickLastScheduledBeat = -1;
      return;
    }
    const g = getClickGrid();
    const period = g.period;
    const LOOKAHEAD = (document.visibilityState === 'hidden') ? 1.5 : 0.3;  // song-seconds
    const beats = g.beats;
    if (beats && beats.length) {
      // DP-tracked grid: schedule the explicit beat times.
      let k = gridLowerBound(beats, st.pos - 0.005);
      while (k < beats.length && beats[k] < st.pos + LOOKAHEAD) {
        if (k > clickLastScheduledBeat) {
          const beatT = beats[k];
          if (clickBeatAudible(beatT, gridLocalPeriod(g, beatT))) {
            const delay = (beatT - st.pos) / (st.rate || 1);
            if (delay >= -0.01) {
              const down = ((k - (g.downbeat || 0)) % 4 + 4) % 4 === 0;
              try { fireClickAt(audioCtx.currentTime + Math.max(delay, 0), down); }
              catch (e) {}
            }
          }
          clickLastScheduledBeat = k;
        }
        k++;
      }
    } else {
      let idx = Math.max(0, Math.ceil((st.pos - g.phase - 0.005) / period));
      while (g.phase + idx * period < st.pos + LOOKAHEAD) {
        if (idx > clickLastScheduledBeat) {
          const beatT = g.phase + idx * period;
          if (clickBeatAudible(beatT, period)) {
            const delay = (beatT - st.pos) / (st.rate || 1);
            if (delay >= -0.01) {
              const down = ((idx - (g.downbeat || 0)) % 4 + 4) % 4 === 0;
              try { fireClickAt(audioCtx.currentTime + Math.max(delay, 0), down); }
              catch (e) {}
            }
          }
          clickLastScheduledBeat = idx;
        }
        idx++;
      }
    }
  }, 60);
}

// "Preset: Stereo" — sends Chrome audio back to the built-in Mac speakers
// (or whatever the laptop's default 2-channel output is) AND collapses
// every stem to L+R only. Use when XR18 is unplugged, or for desk-side
// rehearsal where the board isn't needed.
async function presetStereoMain() {
  const res = await switchSystemAudioOutput('MacBook Pro Speakers');
  if (!res.ok) {
    const hint = res.hint ? `\n\n${res.hint}` : '';
    alert(`Couldn't switch the macOS default output to MacBook Pro Speakers.\n\n${res.error}${hint}\n\nFalling back to in-app routing only — open System Settings → Sound → Output and pick the speakers manually.`);
  }
  Object.keys(audioElements).forEach(ch => {
    routingMatrix[ch] = [0, 1];
  });
  saveRoutingMatrix();
  applyRouting();
  renderRoutingGrids();
}

// ── Routing UI ────────────────────────────────────────────────────────────
// Injects a routing button into each channel strip (`Out 1-2` / `Outs 1-2,3-4`).
// Click → popover with one checkbox per output pair (1-2 ... 17-18). Toggling
// re-applies routing immediately so the user can hear it.
function setupRoutingUI() {
  // Inject positional buttons IMMEDIATELY so they're visible before the
  // first play. AudioContext is still gated on a click (browser policy),
  // but the routing DOM doesn't need audio — buttons reflect localStorage
  // state and only show as "disabled" for channels beyond what the active
  // output device supports (defaults to 2 until we know more). On the first
  // user click we revisit to sync outputChannelCount + re-render.
  loadRoutingMatrix();
  loadOutputMode();
  injectStripRoutingButtons();
  bindRoutingFxButtons();
  renderRoutingButtons();
  document.addEventListener('click', maybeInitRoutingUI, { once: false });
}

let routingUIReady = false;
function maybeInitRoutingUI() {
  if (!audioCtx || !masterMerger) return;
  if (!routingUIReady) {
    routingUIReady = true;
    // Buttons may already exist from boot-time inject; re-render to sync
    // their disabled state to the now-known outputChannelCount.
    injectStripRoutingButtons();
    renderRoutingButtons();
  }
  // Always re-render the header info — channel count may have changed since
  // last init (e.g. user plugged in the XR18 mid-session). injectMixerHeaderInfo
  // is idempotent and now self-syncs outputChannelCount from the live
  // destination.channelCount.
  injectMixerHeaderInfo();
}

function injectMixerHeaderInfo() {
  const header = document.querySelector('.mixer-header');
  if (!header) return;
  // Always re-render — channel count can change after the initial init if
  // the user plugged in a multi-channel device after the audio context
  // started, or if they hit the re-probe button.
  let info = header.querySelector('.routing-info');
  if (!info) {
    info = document.createElement('div');
    info.className = 'routing-info';
    header.appendChild(info);
  }
  // Re-read the destination channel count live, then sync the module-scope
  // variable so the rest of the routing code (applyRouting, etc.) sees the
  // current truth.
  const liveCount = (audioCtx && audioCtx.destination && audioCtx.destination.channelCount) || outputChannelCount || 2;
  if (liveCount !== outputChannelCount) {
    outputChannelCount = liveCount;
  }
  // Pre-show readiness UX: until the user has run the Sound Check (or pressed
  // Play, which has the same gesture-activated side effect), the browser
  // hasn't told us the real device channel count. Show an inviting "Run
  // Sound Check" button instead of the cryptic "click to reload" banner —
  // clicking it (a) supplies the user gesture, (b) builds the audio graph,
  // (c) probes the actual max channels, and (d) plays a quick test tone on
  // every XR18 output so the FOH engineer can see audio land on every channel.
  if (!audioCtx) {
    info.innerHTML = `
      <button class="routing-tag soundcheck-cta routing-soundcheck" title="Activate the audio device, detect channel count, and play a brief test tone on each output. Do this before the first song so the band knows the rig is hot.">
        🔊 Run Sound Check
      </button>
    `;
  } else if (outputChannelCount <= 2) {
    const stamp = window.__soundCheckStamp ? ` · checked ${window.__soundCheckStamp}` : '';
    info.innerHTML = `
      <button class="routing-tag stereo-only routing-reprobe" title="Stereo only — XR18 not detected. Make sure it's selected in macOS Sound, then reload.">
        Stereo only · ${outputChannelCount} ch${stamp} · click to reload &amp; re-detect
      </button>
      <button class="btn-secondary routing-soundcheck" title="Re-run the sound check now">Sound Check</button>
    `;
  } else {
    // XR18 (or any multi-channel device) is live. Loud green badge so the
    // band can see at a glance that they ARE routed to the XR18, not the
    // laptop speakers.
    const deviceName = outputChannelCount === 18 ? 'XR18' : `${outputChannelCount}-ch device`;
    const stamp = window.__soundCheckStamp ? ` · checked ${window.__soundCheckStamp}` : '';
    info.innerHTML = `
      <button class="routing-tag multi-active routing-reprobe" title="Switched device? Click to reload the page so Web Audio re-detects the channel count.">
        ● ${deviceName} ACTIVE · ${outputChannelCount} ch out${stamp}
      </button>
      <button class="btn-secondary routing-soundcheck" title="Re-run the sound check — plays a brief test tone on every XR18 output.">Sound Check</button>
      <button class="btn-secondary routing-preset-stereo" title="Send Chrome audio to MacBook Pro Speakers and collapse every stem to L+R. Use when the XR18 isn't plugged in or for desk-side rehearsal.">Preset: Stereo</button>
      <button class="btn-secondary routing-preset-spread" title="Send Chrome audio to the XR18 and light L+R+the stem's own letter on every strip (vocals→V/ch11, drums→D/ch12, bass→B/ch13, guitar→G/ch14, piano→P/ch15, other→O/ch16).">Preset: Spread to 6 Stems</button>
    `;
  }
  const ps = info.querySelector('.routing-preset-stereo');
  const pS = info.querySelector('.routing-preset-spread');
  const reprobe = info.querySelector('.routing-reprobe');
  const sc = info.querySelector('.routing-soundcheck');
  if (ps) ps.addEventListener('click', presetStereoMain);
  if (pS) pS.addEventListener('click', presetSpreadToSixAux);
  if (reprobe) reprobe.addEventListener('click', reprobeAudioDevice);
  if (sc) sc.addEventListener('click', runSoundCheck);
}

// Software equivalent of unplugging the XR18 USB cable. Runs
// `sudo -n killall coreaudiod` server-side; launchd respawns the daemon
// and Core Audio re-binds to the XR18's still-running USB endpoint. Fixes
// the silent-after-app-switch failure mode without touching the board.
// Audio drops for ~1s. Page reloads so the routing badge re-detects.
async function kickCoreaudiod() {
  if (!confirm('First aid: kick Core Audio (sudo killall coreaudiod)? All audio drops for ~1s; the page reloads after.')) return;
  const btn = document.getElementById('btn-kick-coreaudio-mixer');
  if (btn) { btn.disabled = true; btn.classList.add('is-kicking'); btn.title = 'Kicking Core Audio…'; }
  try {
    const r = await fetch('/api/audio/kick-coreaudio', { method: 'POST' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      alert(`Couldn't kick coreaudiod: ${data.error || r.statusText}\n\nIf this is the first time, add a passwordless sudoers entry — see CLAUDE.md / kick-coreaudio docs.`);
      if (btn) { btn.disabled = false; btn.classList.remove('is-kicking'); btn.title = 'First aid: kick Core Audio'; }
      return;
    }
  } catch (e) {
    alert(`Couldn't reach the server: ${e.message}`);
    if (btn) { btn.disabled = false; btn.classList.remove('is-kicking'); btn.title = 'First aid: kick Core Audio'; }
    return;
  }
  // Pre-2026-06-26 this was 1500 ms. The debug log captured an instance
  // where kicking coreaudiod then reloading at 1.5 s gave Chrome's new
  // AudioContext a half-enumerated USB device — XR18 visible but only the
  // 2-channel descriptor available, with the 18-ch descriptor missing for
  // the life of that context. 4 s gives coreaudiod time to fully
  // re-enumerate the XR18 over USB before Chrome's new AudioContext binds.
  setTimeout(() => location.reload(), 4000);
}

// Wire the recovery buttons inside the Stem Mixer Console header.
// Same handlers as the legacy top-of-app buttons — only the location
// changed. Bill: now they sit with the XR18 connection state badge.
document.addEventListener('DOMContentLoaded', () => {
  // Performer / Librarian role toggle in the brand chip. The currently-
  // active role is non-clickable; clicking the inactive role navigates
  // to its dashboard. We pass ?view=<role> so the server-side default
  // (based on hostname) gets overridden — useful for inspecting Librarian
  // state from the Performer machine and vice versa.
  document.querySelectorAll('#brand-role-toggle .brand-role').forEach(el => {
    el.addEventListener('click', () => {
      if (el.classList.contains('brand-role-active')) return;
      const role = el.dataset.role;
      if (role === 'librarian') {
        location.href = '/librarian';
      } else if (role === 'desk') {
        location.href = '/desktop-proto.html';
      } else if (role === 'midi') {
        location.href = '/midi-console.html';
      } else {
        location.href = '/?view=performer';
      }
    });
  });

  const fa = document.getElementById('btn-kick-coreaudio-mixer');
  if (fa) fa.addEventListener('click', kickCoreaudiod);
  const rs = document.getElementById('btn-restart-mixer');
  if (rs) rs.addEventListener('click', restartBackend);
  const tt = document.getElementById('btn-test-tone-mixer');
  // The bell now fires the full 8-step Sound Check (Left, Right, One..Six)
  // instead of just an L+R beep — Bill's "round-the-horn" preference. The
  // old single-beep helper is kept in the file for callers/tests but no
  // longer wired to a button.
  if (tt) tt.addEventListener('click', runSoundCheck);
  // First-gesture audio bootstrap. The routing buttons disable themselves
  // when `outputChannelCount < N`, and outputChannelCount is only honest
  // after audioCtx is created — which requires a user gesture. After
  // every page reload (incl. the one triggered by → XR18 / → Sys Out)
  // the buttons stay disabled until something happens to call initAudioCtx.
  // Latch onto the very first click anywhere so the multichannel UI
  // un-greys without the operator having to play a song first.
  const firstClickInit = () => {
    try {
      window.__hadUserGesture = true;
      initAudioCtx();
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const n = audioCtx && audioCtx.destination && audioCtx.destination.maxChannelCount;
      if (n && n !== outputChannelCount) outputChannelCount = n;
      try { renderRoutingGrids(); } catch (e) {}
    } catch (e) { console.warn('[firstClickInit]', e); }
  };
  document.addEventListener('click', firstClickInit, { once: true, capture: true });
  const swxr = document.getElementById('btn-switch-xr18');
  if (swxr) swxr.addEventListener('click', () => switchOsOutputAndReload('XR18', swxr));
  const swsys = document.getElementById('btn-switch-sysout');
  if (swsys) swsys.addEventListener('click', () => switchOsOutputAndReload('MacBook Pro Speakers', swsys));
  const flash = document.getElementById('btn-flash-cache');
  if (flash) flash.addEventListener('click', (e) => runFlashCache(!!e.shiftKey, flash));
  // Scroll-to-top escape hatch. Watches main-content's scrollTop; reveals
  // the floating button after 220px of scroll so the operator always has a
  // way back to the visualizer even when an inner element traps wheel events.
  const scrollBtn = document.getElementById('scroll-to-top-btn');
  const mainContent = document.querySelector('.main-content');
  if (scrollBtn && mainContent) {
    const SHOW_AT = 220;
    const onScroll = () => {
      scrollBtn.classList.toggle('visible', mainContent.scrollTop > SHOW_AT);
    };
    mainContent.addEventListener('scroll', onScroll, { passive: true });
    scrollBtn.addEventListener('click', () => {
      mainContent.scrollTo({ top: 0, behavior: 'smooth' });
    });
    // Cmd+ArrowUp / Ctrl+ArrowUp = same. Avoids stealing the bare ArrowUp
    // key, which the visualizer + automation lane already use.
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'ArrowUp') {
        const tag = (e.target && e.target.tagName) || '';
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (e.target && e.target.isContentEditable)) return;
        e.preventDefault();
        mainContent.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
    onScroll();
  }
  const snap = document.getElementById('btn-snapshot-state');
  if (snap) snap.addEventListener('click', async () => {
    // Visual feedback BEFORE the async work — pressed state is immediate so
    // the operator knows the click registered even when the server is hung
    // and the snapshot itself is taking a long time to round-trip.
    snap.classList.add('is-snapshotting');
    snap.disabled = true;
    try {
      await captureStateSnapshot('manual');
    } finally {
      snap.classList.remove('is-snapshotting');
      snap.disabled = false;
    }
  });
  // ── XR18 connection-state badge ───────────────────────────────────
  // Asks the server (which runs system_profiler) every 2 seconds whether
  // the XR18 is physically connected AND is macOS's default output
  // device. Works WITHOUT any user gesture, so the badge is honest from
  // page-load second 1. Falls back to the Web Audio channel count when
  // the server endpoint can't answer.
  let _lastXr18Check = 0;
  async function refreshXr18State() {
    const wrap   = document.getElementById('mixer-container');
    const label  = document.getElementById('mixer-xr18-label');
    const stateW = document.getElementById('mixer-xr18-state');
    if (!wrap || !label) return;
    let state = 'unknown', text = '', tip = '';
    try {
      const r = await fetch('/api/audio/xr18-status', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        _lastXr18Check = Date.now();
        if (!d.ok) throw new Error(d.error || 'probe failed');
        if (d.present && d.isDefaultOutput) {
          // The probe tells us — server-side, without any user gesture —
          // how many channels the XR18 has. Pre-AudioContext, this is the
          // ONLY source of truth: `audioCtx.destination.maxChannelCount`
          // won't return the real count until the user has clicked
          // something. Pushing the probe count into `outputChannelCount`
          // here means the per-strip routing buttons (V/D/B/G/P/O, plus
          // the channel-grid 3-18) light up the moment the badge turns
          // green — Bill's "buttons greyed until I press play" complaint.
          try {
            const probeChCount = d.channels || 0;
            if (probeChCount > 0 && outputChannelCount !== probeChCount) {
              outputChannelCount = probeChCount;
              if (typeof renderRoutingGrids === 'function') renderRoutingGrids();
            }
          } catch (e) {}
          // Cross-check the server probe against what Chrome's AudioContext
          // is actually bound to. If the server says XR18 is the default
          // and reports 18 channels, but Chrome's destination only sees 2,
          // the device is ORPHANED: discoverable + nominally default, but
          // the multichannel binding is broken. Confirmed failure mode after
          // kick-coreaudio while the XR18 USB endpoint was already flaky
          // (debug log captured 2026-06-26, snapshots 13-21). Recovery
          // requires physical USB unplug+replug — no software path clears it.
          const chromeMaxCh = (window.audioCtx && audioCtx.destination && audioCtx.destination.maxChannelCount) || 0;
          const probeCh = d.channels || 0;
          if (probeCh >= 6 && chromeMaxCh > 0 && chromeMaxCh < probeCh) {
            state = 'orphaned';
            text  = `⚠ XR18 ORPHANED · probe says ${probeCh} ch but Chrome sees only ${chromeMaxCh} — unplug + replug USB at the board`;
            tip   = `system_profiler reports the XR18 as a ${probeCh}-channel default-output device, but Chrome's AudioContext only enumerated ${chromeMaxCh} channels for it. This usually happens after kick-coreaudio caught the XR18 mid-re-enumeration. Software can't repair this — the only fix is to physically unplug the USB cable at the XR18 end, wait ~5 seconds, replug it, then click → XR18 to force a fresh AudioContext.`;
          } else {
            state = 'connected';
            text  = `● XR18 ACTIVE · ${d.channels || 18} ch out`;
            tip   = `XR18 (${d.deviceName}) is connected AND macOS default output. Chrome sees ${chromeMaxCh || '?'} channels.`;
          }
        } else if (d.present && !d.isDefaultOutput) {
          state = 'disconnected';
          text  = `XR18 connected but NOT default output (now: ${d.defaultOutputName || '?'})`;
          tip   = `XR18 hardware is plugged in, but macOS is sending audio to "${d.defaultOutputName}" instead. Open System Settings → Sound → Output → pick XR18.`;
        } else {
          state = 'disconnected';
          text  = `XR18 NOT DETECTED · check USB, then click first aid →`;
          tip   = `system_profiler does not see the XR18 on any USB bus. Check: USB cable seated at both ends, XR18 powered on. If those look fine, the USB engine may have died — click the red first-aid button to kick coreaudiod.`;
        }
      } else throw new Error(`status ${r.status}`);
    } catch (e) {
      // Server unreachable OR endpoint returned non-2xx. Surface the
      // ACTUAL error in the tooltip so post-mortem isn't guesswork.
      const ch = (typeof outputChannelCount === 'number') ? outputChannelCount : 0;
      const probed = !!(window.audioCtx || window.__soundCheckStamp);
      const errMsg = (e && e.message) || String(e || 'unknown');
      console.warn('[xr18-status] probe failed:', errMsg);
      if (probed && ch >= 6) {
        state = 'connected';   text = `● XR18 ACTIVE · ${ch} ch (server probe down)`;
        tip = `Server probe failed (${errMsg}). Web Audio sees ${ch} channels — assuming XR18 is connected.`;
      } else if (probed) {
        state = 'disconnected'; text = `XR18 NOT DETECTED · ${ch} ch (server probe down)`;
        tip = `Server probe failed (${errMsg}). Web Audio sees only ${ch} channels.`;
      } else {
        state = 'unknown';      text = `XR18 status — server probe failed (${errMsg.slice(0, 40)})`;
        tip = `The /api/audio/xr18-status endpoint isn't responding. Cause: ${errMsg}. Confirm: (1) the server restarted with the latest deploy, (2) the endpoint is in server.js (grep -c xr18-status), (3) curl http://localhost:3000/api/audio/xr18-status from a terminal.`;
      }
    }
    wrap.classList.toggle('xr18-connected',    state === 'connected');
    wrap.classList.toggle('xr18-disconnected', state === 'disconnected');
    wrap.classList.toggle('xr18-orphaned',     state === 'orphaned');
    wrap.classList.toggle('xr18-unknown',      state === 'unknown');
    label.textContent = text;
    if (stateW) stateW.title = tip;
  }
  refreshXr18State();
  setInterval(refreshXr18State, 2000);
  // ── Server heartbeat ──────────────────────────────────────────────
  // Polls /api/health every 3s. If we don't get a successful response
  // for >5s, add body.server-stale so the player-hero-section turns
  // yellow until the next successful ping.
  //
  // CHROME THROTTLING: when this tab is backgrounded for ≥5 min Chrome
  // moves it into "intensive throttling" — setInterval fires once per
  // minute regardless of HEARTBEAT_INTERVAL_MS. The first poll after
  // returning to the tab is often the LAST scheduled one which was
  // already stuck waiting for the throttle slot. That single stuck
  // request can trigger the stale banner even though the server has
  // been responsive the whole time. We address this two ways:
  //   (1) An explicit visibilitychange + focus handler fires an
  //       immediate fresh heartbeat the moment the tab becomes visible.
  //   (2) Every heartbeat is now AbortController-bounded at 4 seconds.
  //       A stuck request can't sit in the queue indefinitely; the next
  //       interval can dispatch a fresh one.
  let lastHealthAt = Date.now();
  let lastHealthFailAt = 0;   // set only when a heartbeat actually errors/times out
  let _heartbeatInFlight = false;
  // Bill 2026-06-28: "Maybe the heartbeat could be 15 or 60 seconds?"
  // Longer interval doesn't FIX Chrome's intensive-throttling (the
  // throttle caps any interval at "once per minute" regardless of the
  // value here), but it does make the app a lighter background-tab
  // citizen and reduces the rate of false-positive "stale" flicker.
  // 10s interval + 25s stale threshold (= 2.5 intervals) is the new
  // balance. visibilitychange + focus listeners (below) handle the
  // resume-from-background case directly, which IS the actual fix.
  const HEARTBEAT_INTERVAL_MS = 10000;
  const STALE_THRESHOLD_MS    = 25000;
  const HEARTBEAT_TIMEOUT_MS  = 8000;
  async function pollHeartbeat() {
    if (_heartbeatInFlight) return;
    _heartbeatInFlight = true;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), HEARTBEAT_TIMEOUT_MS);
    try {
      const r = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal });
      if (r.ok) lastHealthAt = Date.now();
      else lastHealthFailAt = Date.now();
    } catch (e) { lastHealthFailAt = Date.now(); /* timeout / aborted / no-network */ }
    finally {
      clearTimeout(t);
      _heartbeatInFlight = false;
    }
  }
  setInterval(pollHeartbeat, HEARTBEAT_INTERVAL_MS);
  // FALSE-POSITIVE FIX (regression 2026-07-02): "no successful heartbeat in
  // 25s" also fires when Chrome throttles background-tab timers and simply
  // never RAN a heartbeat — the server was fine the whole time. Require
  // positive evidence: a heartbeat must have actually FAILED more recently
  // than the last success before we show the banner. If the timers were
  // merely asleep, the age check alone can't trip it; instead we fire a
  // fresh probe and let its outcome decide.
  setInterval(() => {
    const ageStale = (Date.now() - lastHealthAt) > STALE_THRESHOLD_MS;
    const sawFailure = lastHealthFailAt > lastHealthAt;
    if (ageStale && !sawFailure) pollHeartbeat();  // decide on real evidence
    document.body.classList.toggle('server-stale', ageStale && sawFailure);
  }, 500);
  // The SERVER NOT RESPONDING banner is now the restart target.
  // Bug fix per Bill: arrow "TRY THE RESTART BUTTON →" pointed at empty
  // space. Make the banner itself click-to-restart. The handler is wired
  // at the document level (body-class controls visibility) and we only
  // act if the click hit the pseudo-element region (top-right of the
  // hero-section), which is the only place the body.server-stale ::after
  // appears with pointer-events:auto.
  document.addEventListener('click', (e) => {
    if (!document.body.classList.contains('server-stale')) return;
    const hero = document.querySelector('.player-hero-section, .player-active');
    if (!hero) return;
    const r = hero.getBoundingClientRect();
    const x = e.clientX, y = e.clientY;
    // Pseudo-element sits in the top-right corner of the hero block.
    // Use an envelope generous enough to catch any click on the chip.
    const insideHero = (x >= r.right - 360 && x <= r.right && y >= r.top && y <= r.top + 32);
    if (!insideHero) return;
    e.preventDefault();
    e.stopPropagation();
    restartBackend();
  }, true);
  // Tab regains focus / visibility → immediate fresh heartbeat. This is
  // the recovery path for "I was on another tab for a minute and now the
  // banner is yellow." A single 4s heartbeat clears stale immediately
  // even though Chrome's throttled-interval is still on its slow tick.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      lastHealthAt = Date.now() - (STALE_THRESHOLD_MS - 1000);
      pollHeartbeat();
    }
  });
  window.addEventListener('focus', pollHeartbeat);
});

// Ground-truth XR18-alive check. Plays a short tone on the current default
// output's channels 1+2 (Left+Right). If you hear it, audio is reaching the
// board; if you don't, the XR18 USB endpoint is hung (kick-coreaudio first,
// then power-cycle the board — see the first-aid button tooltip for the
// full escalation path).
let testToneInProgress = false;
async function playXr18TestTone() {
  if (testToneInProgress) return;
  testToneInProgress = true;
  window.__hadUserGesture = true;
  const btn = document.getElementById('btn-test-tone-mixer');
  if (btn) { btn.disabled = true; btn.classList.add('is-testing'); }
  try {
    initAudioCtx();
    if (audioCtx && audioCtx.state === 'suspended') {
      try { await audioCtx.resume(); } catch (e) {}
    }
    if (!audioCtx) {
      alert('Test tone: AudioContext is not available. Try reloading the page.');
      return;
    }
    // Dedicated subgraph so the test doesn't depend on stripNodes existing
    // (cold launch before any song is loaded).
    const detected = audioCtx.destination.maxChannelCount || 2;
    const merger = audioCtx.createChannelMerger(detected);
    try {
      merger.channelCount = detected;
      merger.channelCountMode = 'explicit';
      merger.channelInterpretation = 'discrete';
    } catch (e) {}
    merger.connect(audioCtx.destination);
    const TONE_HZ = 880;
    const TONE_MS = 350;
    const GAIN = 0.35;
    // Two oscillators — one to merger input 0 (L) and one to input 1 (R).
    for (const out of [0, 1]) {
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.frequency.value = TONE_HZ;
      g.gain.setValueAtTime(0, audioCtx.currentTime);
      g.gain.linearRampToValueAtTime(GAIN, audioCtx.currentTime + 0.01);
      g.gain.linearRampToValueAtTime(0, audioCtx.currentTime + TONE_MS / 1000);
      osc.connect(g);
      g.connect(merger, 0, out);
      osc.start();
      osc.stop(audioCtx.currentTime + TONE_MS / 1000 + 0.02);
    }
    await new Promise(r => setTimeout(r, TONE_MS + 80));
    try { merger.disconnect(); } catch (e) {}
  } finally {
    testToneInProgress = false;
    if (btn) { btn.disabled = false; btn.classList.remove('is-testing'); }
  }
}

// "Flash cache" — force every song's six m4a stems into ~/.bt-cache so every
// song in the library plays end-to-end with NO wifi. Press before leaving
// for a gig. The button stays in a "running" state with live progress text
// until the server's precache job finishes. Shift+click forces overwrite
// of existing cache files (use when you suspect cache corruption).
//
// Why a dedicated button: simpleStem's contract is "every song in the
// library plays offline". There is no warming phase. This button is the
// operator's manual confirmation that the rig is gig-ready.
let flashCachePolling = false;
async function runFlashCache(force, btn) {
  if (flashCachePolling) return;
  flashCachePolling = true;
  const origTitle = btn ? btn.title : '';
  if (btn) {
    btn.disabled = true;
    btn.classList.add('is-flashing');
    btn.title = 'Flash cache in progress…';
  }
  const ensureLabel = () => {
    if (!btn) return;
    if (!btn.querySelector('.flash-progress-text')) {
      const span = document.createElement('span');
      span.className = 'flash-progress-text';
      btn.appendChild(span);
    }
  };
  const setProgress = (txt) => {
    ensureLabel();
    const el = btn && btn.querySelector('.flash-progress-text');
    if (el) el.textContent = txt;
  };
  try {
    const start = await fetch('/api/cache/flash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: !!force }),
    });
    if (!start.ok) {
      alert(`Flash-cache start failed: HTTP ${start.status}`);
      return;
    }
    setProgress('starting…');
    // Poll until the job finishes. Server-side mtime+size check makes
    // already-cached files cheap; even a 350-song library finishes in
    // a few seconds when most stems are already on disk.
    while (true) {
      await new Promise(r => setTimeout(r, 1000));
      let state;
      try {
        const r = await fetch('/api/cache/status', { cache: 'no-store' });
        if (!r.ok) throw new Error(`status HTTP ${r.status}`);
        const j = await r.json();
        state = j.state;
      } catch (e) {
        setProgress('status check failed');
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }
      if (!state) continue;
      const pct = state.total ? Math.round((state.done / state.total) * 100) : 0;
      setProgress(`${state.done}/${state.total} (${pct}%)`);
      if (!state.running) {
        const summary = `flash cache ${force ? '(FORCE) ' : ''}done — ` +
          `${state.done} folders · copied ${state.copied} · skipped ${state.skipped} · failed ${state.failed}`;
        console.log('[flash-cache]', summary);
        setProgress(state.failed ? `done · ${state.failed} failed` : 'done ✓');
        setTimeout(() => {
          const el = btn && btn.querySelector('.flash-progress-text');
          if (el) el.remove();
        }, 4000);
        break;
      }
    }
  } catch (e) {
    alert(`Flash-cache failed: ${e.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('is-flashing');
      btn.title = origTitle;
    }
    flashCachePolling = false;
  }
}

// Pure OS-default-output switch (does NOT modify the in-app routing matrix
// the way Preset:Stereo / Preset:Spread do). Used by the two pill buttons
// in the mixer header for fast A/B comparison during XR18 recovery. Snaps
// state to the debug log BEFORE the switch, hits set-output, reloads so
// Chrome rebinds Web Audio to whichever device just became default.
async function switchOsOutputAndReload(deviceName, btn) {
  if (btn) { btn.disabled = true; }
  try {
    await captureStateSnapshot(`pre-switch:${deviceName}`);
    const r = await fetch('/api/audio/set-output', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: deviceName }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      alert(`Couldn't switch to "${deviceName}":\n\n${d.error || r.statusText}\n${d.hint || ''}`);
      if (btn) btn.disabled = false;
      return;
    }
    // Tell the server we're about to reload so the post-reload snapshot
    // can be paired with this transition in the log.
    await captureStateSnapshot(`post-switch-pre-reload:${deviceName}`);
    // ~600 ms gives macOS time to actually flip the device before Chrome
    // rebinds its AudioContext to the new default.
    setTimeout(() => location.reload(), 600);
  } catch (e) {
    alert(`Switch failed: ${e.message}`);
    if (btn) btn.disabled = false;
  }
}

// Capture every observable client-side audio state, POST to the server's
// debug log endpoint so Claude can read it later via the on-disk log file.
// Includes: XR18 probe round-trip, AudioContext state + destination, every
// strip's routing/gain/mute/solo, every audio element's playback state.
// Call with a `label` describing where in the diagnostic protocol this
// snapshot lives (e.g. "pre-switch:XR18", "after-first-aid", "after-usb-replug").
async function captureStateSnapshot(label) {
  const snap = {
    label,
    when: new Date().toISOString(),
    href: location.href,
    audioCtx: null,
    strips: [],
    routingMatrix: null,
    mixerState: null,
    xr18Probe: null,
    boostState: null,
    soundCheckStamp: window.__soundCheckStamp || null,
  };
  try {
    if (audioCtx) {
      snap.audioCtx = {
        state: audioCtx.state,
        sampleRate: audioCtx.sampleRate,
        destMaxCh: audioCtx.destination && audioCtx.destination.maxChannelCount,
        destCh: audioCtx.destination && audioCtx.destination.channelCount,
        destChMode: audioCtx.destination && audioCtx.destination.channelCountMode,
        destSinkId: audioCtx.destination && audioCtx.destination.sinkId,
        outputChannelCount,
        masterGain: masterGainNode && masterGainNode.gain && masterGainNode.gain.value,
      };
    }
    snap.routingMatrix = JSON.parse(JSON.stringify(routingMatrix || {}));
    snap.mixerState = {
      muted: { ...((mixerState && mixerState.muted) || {}) },
      soloed: { ...((mixerState && mixerState.soloed) || {}) },
      volumes: { ...((mixerState && mixerState.volumes) || {}) },
      boost: { ...((mixerState && mixerState.boost) || {}) },
    };
    Object.keys(stripNodes || {}).forEach(k => {
      const s = stripNodes[k];
      const ae = (audioElements || {})[k];
      snap.strips.push({
        stem: k,
        stripGain: s && s.stripGain && s.stripGain.gain && +s.stripGain.gain.value.toFixed(4),
        mediaMute: s && s.mediaMute && s.mediaMute.gain && +s.mediaMute.gain.value.toFixed(4),
        ae: ae ? {
          paused: ae.paused,
          muted: ae.muted,
          volume: ae.volume,
          currentTime: +(ae.currentTime || 0).toFixed(2),
          hasSrc: !!ae.src,
          srcEndsWith: ae.src ? ae.src.slice(-60) : null,
          readyState: ae.readyState,
          networkState: ae.networkState,
        } : null,
      });
    });
  } catch (e) {
    snap.captureError = String(e && e.message || e);
  }
  // Hard 1.5-second cap on the XR18 probe — when the server is wedged
  // (the gig-time hang scenario we're hunting), we still want the snapshot
  // to land + the button to un-press promptly. Server-side log will tell
  // us the real probe result; the snapshot's job is to capture state, not
  // wait for it.
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1500);
    try {
      const r = await fetch('/api/audio/xr18-status', { cache: 'no-store', signal: ctrl.signal });
      if (r.ok) snap.xr18Probe = await r.json();
    } finally { clearTimeout(t); }
  } catch (e) {
    snap.xr18Probe = { error: String(e && e.message || e), timedOut: true };
  }
  // Derive the orphan flag here so the log line shows it without us
  // having to cross-reference fields by eye later.
  try {
    const probeCh = (snap.xr18Probe && snap.xr18Probe.channels) || 0;
    const chromeMaxCh = (snap.audioCtx && snap.audioCtx.destMaxCh) || 0;
    snap.orphaned = !!(
      snap.xr18Probe && snap.xr18Probe.present && snap.xr18Probe.isDefaultOutput &&
      probeCh >= 6 && chromeMaxCh > 0 && chromeMaxCh < probeCh
    );
  } catch (e) {}
  // Same 1.5-second cap on the POST so a wedged server can't keep the
  // snapshot button stuck in its pressed state. The snapshot still ends
  // up in localStorage and the console.log even if the POST never lands.
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1500);
    try {
      await fetch('/api/debug/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snap),
        signal: ctrl.signal,
      });
    } finally { clearTimeout(t); }
    console.log('[snapshot]', label, snap);
  } catch (e) {
    console.warn('[snapshot] POST failed (server may be wedged):', e);
    // Stash the snapshot locally so we can recover it from DevTools
    // even when the server-side log never received it.
    try {
      const buf = JSON.parse(localStorage.getItem('simpleStem.unsentSnapshots') || '[]');
      buf.push(snap);
      // Cap at 50 to bound storage.
      while (buf.length > 50) buf.shift();
      localStorage.setItem('simpleStem.unsentSnapshots', JSON.stringify(buf));
      console.warn('[snapshot] stashed locally — unsent count:', buf.length);
    } catch (er) {}
  }
  return snap;
}

// Sound Check plays a fixed 8-word sequence THROUGH THE SONG MIXER so the
// operator hears each word at the level the band will actually hear it:
//   "Left"  → masterMerger ch 0 (XR18 Out 1, Main L) → master
//   "Right" → masterMerger ch 1 (XR18 Out 2, Main R) → master
//   "One"   → vocals strip  (fader × mute/solo × boost → its routing → master)
//   "Two"   → drums strip
//   "Three" → bass strip
//   "Four"  → guitar strip
//   "Five"  → piano strip
//   "Six"   → other strip
// So "One".."Six" come out of whichever XR18 output(s) each stem is routed
// to, at the stem's current fader level — a muted stem is silent, a boosted
// stem is loud. Left/Right bypass the strips but still ride the master.
// Levels across the room should therefore match except for whatever each
// strip's fader is doing.
const SOUNDCHECK_SEQUENCE = [
  { ch: 0,          word: 'left'  },
  { ch: 1,          word: 'right' },
  { stem: 'vocals', word: 'one'   },
  { stem: 'drums',  word: 'two'   },
  { stem: 'bass',   word: 'three' },
  { stem: 'guitar', word: 'four'  },
  { stem: 'piano',  word: 'five'  },
  { stem: 'other',  word: 'six'   },
];
// Decoded-AudioBuffer cache keyed by word slug. First Sound Check fetches
// + decodes once per word (~150 ms each on first run; server-side cache
// makes the byte fetch instant on subsequent boots). Subsequent Sound
// Checks reuse the decoded buffers in-memory.
const SC_WORD_BUFFER_CACHE = {};
async function fetchSoundCheckWord(slug) {
  if (SC_WORD_BUFFER_CACHE[slug]) return SC_WORD_BUFFER_CACHE[slug];
  const r = await fetch(`/api/audio/soundcheck-word/${encodeURIComponent(slug)}`, { cache: 'force-cache' });
  if (!r.ok) throw new Error(`fetch ${slug}: ${r.status}`);
  const arr = await r.arrayBuffer();
  const buf = await audioCtx.decodeAudioData(arr.slice(0));
  SC_WORD_BUFFER_CACHE[slug] = buf;
  return buf;
}

// Pre-show readiness check.
// 1. Supplies the user-gesture browsers require before they will report the
//    real device channel count.
// 2. Creates the AudioContext (initAudioCtx is gated on the gesture flag).
// 3. Probes destination.maxChannelCount. If the XR18 is selected as system
//    output, this is the moment we learn 18 not 2.
// 4. Walks the fixed 8-step SOUNDCHECK_SEQUENCE — speaks "Left", "Right"
//    onto the master bus and "One".."Six" into the six stem strips, so
//    every word passes through the same gain/routing the song does.
// 5. Updates the badge to "✓ N channels verified at HH:MM" so the band can
//    see at a glance that the rig is hot before downbeat.
let soundCheckInProgress = false;
async function runSoundCheck() {
  if (soundCheckInProgress) return;
  soundCheckInProgress = true;
  window.__hadUserGesture = true;          // we're inside a click handler
  try {
    initAudioCtx();
    if (audioCtx && audioCtx.state === 'suspended') {
      try { await audioCtx.resume(); } catch (e) {}
    }
    if (!audioCtx) {
      alert('Sound Check: could not create AudioContext. Try reloading the page.');
      return;
    }
    // After gesture + resume, re-read max channel count and adopt it.
    const detected = audioCtx.destination.maxChannelCount || 2;
    if (detected !== outputChannelCount) outputChannelCount = detected;
    if (audioCtx.destination.channelCount !== detected) {
      try {
        audioCtx.destination.channelCount = detected;
        audioCtx.destination.channelCountMode = 'explicit';
        audioCtx.destination.channelInterpretation = 'discrete';
      } catch (e) { console.warn('[soundcheck] destination channel set rejected:', e.message); }
    }
    // Banner — temporarily replaces the routing tag while the test runs.
    const tag = document.querySelector('.routing-tag');
    if (tag) {
      tag.textContent = `🔊 Sound check… 0/${detected}`;
      tag.classList.add('soundcheck-running');
    }

    // Inject into the song graph (built by initAudioCtx above, with or
    // without a song loaded): Left/Right → masterMerger ch 0/1; One..Six →
    // the stem's stripGain input, so fader/mute/solo/boost/routing/master
    // all apply exactly as they do to the stem itself.
    const GAP_MS  = 120;
    const SPOKEN_GAIN = 1.0;
    const steps = SOUNDCHECK_SEQUENCE;
    // Pre-fetch every word we'll need, concurrently.
    await Promise.all(steps.map(s => fetchSoundCheckWord(s.word).catch(e => {
      console.warn('[soundcheck] word fetch failed:', s.word, e.message);
    })));
    for (let i = 0; i < steps.length; i++) {
      const { ch, stem, word } = steps[i];
      const buf = SC_WORD_BUFFER_CACHE[word];
      const strip = stem ? (stripNodes && stripNodes[stem]) : null;
      if (stem && !strip) {
        console.warn('[soundcheck] no strip for', stem, '— skipping', word);
        continue;
      }
      const where = stem ? `${stem} → ch ${(routingMatrix[stem] || []).map(c => c + 1).join('+') || '?'}`
                         : `ch ${ch + 1}`;
      if (tag) tag.textContent = `🔊 Sound check… ${i + 1}/${steps.length} "${word}" → ${where}`;
      const flashBtns = stem
        ? document.querySelectorAll(`.${stem}-strip .pos-btn.active`)
        : document.querySelectorAll(`.pos-btn[data-ch="${ch}"]`);
      flashBtns.forEach(b => b.classList.add('soundcheck-flash'));
      let durMs = 600; // safe default if buffer didn't load
      // Mono source for the word: fold any stereo clip to mono first.
      let mono = null;
      if (buf) {
        const src = audioCtx.createBufferSource();
        src.buffer = buf;
        mono = audioCtx.createGain();
        mono.gain.value = SPOKEN_GAIN;
        if (buf.numberOfChannels > 1) {
          const splitter = audioCtx.createChannelSplitter(buf.numberOfChannels);
          const monoMix = audioCtx.createGain();
          monoMix.gain.value = 1 / buf.numberOfChannels;
          src.connect(splitter);
          for (let j = 0; j < buf.numberOfChannels; j++) {
            splitter.connect(monoMix, j, 0);
          }
          monoMix.connect(mono);
        } else {
          src.connect(mono);
        }
        src.start();
        durMs = Math.ceil(buf.duration * 1000);
      } else {
        // Word fetch failed — fall through to a short tone so the channel
        // still gets verified.
        const osc = audioCtx.createOscillator();
        mono = audioCtx.createGain();
        mono.gain.setValueAtTime(0, audioCtx.currentTime);
        mono.gain.linearRampToValueAtTime(0.25, audioCtx.currentTime + 0.01);
        mono.gain.linearRampToValueAtTime(0, audioCtx.currentTime + 0.18);
        osc.frequency.value = 440;
        osc.connect(mono);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.20);
        durMs = 180;
      }
      if (stem) {
        // Present the word as a centred stereo signal (same L/R shape as a
        // stem) so the strip's 2-way splitter and routing treat it like one.
        const stereo = audioCtx.createChannelMerger(2);
        mono.connect(stereo, 0, 0);
        mono.connect(stereo, 0, 1);
        stereo.connect(strip.preFader || strip.stripGain);
      } else {
        mono.connect(masterMerger, 0, ch);
      }
      await new Promise(r => setTimeout(r, durMs + GAP_MS));
      flashBtns.forEach(b => b.classList.remove('soundcheck-flash'));
      try { mono.disconnect(); } catch (e) {}
    }

    if (tag) tag.classList.remove('soundcheck-running');
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    window.__soundCheckStamp = `${hh}:${mm}`;
    // Re-render the header info — picks up the new outputChannelCount, the
    // checked-at stamp, and (if the song graph already exists) re-syncs the
    // routing strip enabled/disabled states.
    try { maybeInitRoutingUI(); } catch (e) {}
    injectMixerHeaderInfo();
    // Re-render routing strips so disabled XR18-channel buttons un-grey.
    try { injectStripRoutingButtons(); renderRoutingButtons(); } catch (e) {}
    if (detected <= 2) {
      alert(`Sound Check finished. Only ${detected} channels detected.\n` +
            `If the XR18 is plugged in, select it as macOS system output and click "click to reload".`);
    }
  } finally {
    soundCheckInProgress = false;
  }
}

// Force the audio context to re-evaluate the destination's maximum channel
// count, set destination.channelCount accordingly, and re-render the routing
// UI. Use this after plugging in a new audio device (XR18, etc.) so the
// portal picks it up without a full page reload.
async function reprobeAudioDevice() {
  // Hard truth about Web Audio: destination.maxChannelCount is captured
  // when the AudioContext is created, and it cannot be changed afterward.
  // No amount of resetting node.channelCount changes what the underlying
  // OS routing reports. The ONLY way to pick up an XR18 (or any multi-
  // channel device) you plugged in mid-session is to:
  //   1. Set the device as your macOS system output (System Settings → Sound)
  //   2. Create a fresh AudioContext, which only happens on page load
  //
  // So this button now:
  //   - Confirms the user has the device selected as system output
  //   - Reloads the page (creating a fresh AudioContext that probes the
  //     now-selected device for its real max channel count)
  //
  // The portal's state (active gig, last song, mixer state) is persisted
  // in localStorage, so reload is fully lossless.
  const cur = audioCtx ? (audioCtx.destination.maxChannelCount || 2) : 'unknown';
  const ok = confirm(
    `This page sees the audio device as ${cur}-channel.\n\n` +
    `Web Audio reads the channel count once when the page loads — it can't be re-detected on the fly. If you've just plugged in your XR18 (or switched system output), you need to reload.\n\n` +
    `1. Make sure XR18 is selected in macOS System Settings → Sound → Output\n` +
    `2. Click OK to reload\n\n` +
    `The portal's state will restore automatically.`
  );
  if (ok) location.reload();
}

const FADER_PRESETS = [100, 75, 50, 10, 5];
function addFaderPresets(chan, fader) {
  const track = fader && fader.closest('.fader-track');
  if (!track || track.querySelector('.fader-presets')) return;
  const col = document.createElement('div');
  col.className = 'fader-presets';
  FADER_PRESETS.forEach(pct => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fader-preset';
    b.dataset.pct = pct;
    b.textContent = pct;
    b.title = `Set ${chan} to ${pct}%`;
    b.addEventListener('click', e => {
      e.stopPropagation();
      fader.value = pct / 100;
      fader.dispatchEvent(new Event('input', { bubbles: true }));
      fader.dispatchEvent(new Event('change', { bubbles: true }));
    });
    col.appendChild(b);
  });
  track.classList.add('has-presets');
  track.appendChild(col);
  fader.addEventListener('input', () => syncFaderPresets(chan));
  syncFaderPresets(chan);
}
function syncFaderPresets(chan) {
  const fader = document.getElementById(`fader-${chan}`);
  const track = fader && fader.closest('.fader-track');
  if (!track) return;
  const pct = Math.round(parseFloat(fader.value) * 100);
  track.querySelectorAll('.fader-preset').forEach(b => b.classList.toggle('active', +b.dataset.pct === pct));
}
// Faders also move without an input event (saved-state restore, fade
// automation); re-check the lit preset twice a second while the mixer shows.
setInterval(() => {
  const mx = document.getElementById('mixer-container');
  if (mx && mx.offsetParent) CHANNELS.forEach(syncFaderPresets);
}, 500);

function injectStripRoutingButtons() {
  // Positional routing layout: each named output channel sits at the position
  // around the fader-container that mirrors its location in the band's
  // hologram-style stem image.
  //
  //         V (top: Vocals — front/center)
  //    O  ┌─────┐  P    (corners: Other / Piano)
  //    L  │fader│  R    (sides: Stereo L/R)
  //    G  └─────┘  B    (corners: Guitar / Bass)
  //         D            (bottom: Drums)
  //         [M][S]
  //         [3-10, 17-18]  (remaining numeric XR18 outputs)
  //
  // Channel indices are 0-based to match routingMatrix; the channel NUMBER
  // shown to the user is ch+1. Buttons above outputChannelCount are visibly
  // disabled but remain present for when an XR18 is plugged in mid-session.
  // Build the layout via nested flex containers — each row's role is
  // established by its parent flex direction + child ordering, no CSS grid
  // template area resolution needed. Bulletproof against per-strip CSS
  // overrides (e.g. inline display: flex set elsewhere).
  const LEFT_BUTTONS = [
    { ch: 15, pos: 'O', label: 'Other (ch 16)' },
    { ch: 0,  pos: 'L', label: 'Stereo Left (ch 1)' },
    { ch: 13, pos: 'G', label: 'Guitar (ch 14)' },
  ];
  const RIGHT_BUTTONS = [
    { ch: 14, pos: 'P', label: 'Piano (ch 15)' },
    { ch: 1,  pos: 'R', label: 'Stereo Right (ch 2)' },
    { ch: 12, pos: 'B', label: 'Bass (ch 13)' },
  ];
  const TOP_BUTTON    = { ch: 10, pos: 'V', label: 'Vocals (ch 11)' };
  const BOTTOM_BUTTON = { ch: 11, pos: 'D', label: 'Drums (ch 12)' };
  const NUMERIC       = [2, 3, 4, 5, 6, 7, 8, 9, 16, 17];

  const makeBtn = (chan, ch, pos, label, extraClass = '') => {
    const btn = document.createElement('button');
    btn.className = `pos-btn pos-${pos}${extraClass ? ' ' + extraClass : ''}`;
    btn.dataset.ch = ch;
    btn.textContent = pos;
    btn.title = `Route ${chan} stem to ${label}`;
    btn.addEventListener('click', e => {
      e.stopPropagation();
      toggleStripChannel(chan, ch);
    });
    return btn;
  };

  document.querySelectorAll('.channel-strip').forEach(strip => {
    if (strip.querySelector('.pos-middle-row')) return;
    const chan = stripChannelName(strip);
    if (!chan) return;
    const fader = strip.querySelector('.fader-container');
    if (!fader) return;

    // Force strip to flex-column regardless of any inline display override
    // (e.g. the `c.style.display = 'flex'` set elsewhere when a stems song
    // loads — we want column flow here, not row).
    strip.style.display = 'flex';
    strip.style.flexDirection = 'column';

    // M/S row belongs UNDER the D button (Bill's spec), not inside the
    // fader-container. Pull it out so we can re-append after bottomRow.
    const channelButtons = fader.querySelector('.channel-buttons');
    if (channelButtons) channelButtons.remove();

    const topRow = document.createElement('div');
    topRow.className = 'pos-top-row';
    const allBtn = document.createElement('button');
    allBtn.className = 'pos-btn pos-all';
    allBtn.textContent = '✱';
    allBtn.title = `All amps: send ${chan} to every amp (V, D, B, G, P, O) and L and R. Click again to put back what it had.`;
    allBtn.addEventListener('click', e => { e.stopPropagation(); toggleStripAll(chan); });
    const swirlBtn = document.createElement('button');
    swirlBtn.className = 'pos-btn pos-swirl';
    swirlBtn.textContent = '🍭';
    swirlBtn.title = `Swirl: move ${chan} from amp to amp round you (V→P→B→D→G→O), one step a second. L and R stay as they are. Click again to stop and put its amps back.`;
    swirlBtn.addEventListener('click', e => { e.stopPropagation(); toggleStripSwirl(chan); });
    topRow.appendChild(allBtn);
    topRow.appendChild(makeBtn(chan, TOP_BUTTON.ch, TOP_BUTTON.pos, TOP_BUTTON.label));
    topRow.appendChild(swirlBtn);

    const middleRow = document.createElement('div');
    middleRow.className = 'pos-middle-row';
    const leftCol = document.createElement('div');
    leftCol.className = 'pos-side-left';
    LEFT_BUTTONS.forEach(b => leftCol.appendChild(makeBtn(chan, b.ch, b.pos, b.label)));
    const rightCol = document.createElement('div');
    rightCol.className = 'pos-side-right';
    RIGHT_BUTTONS.forEach(b => rightCol.appendChild(makeBtn(chan, b.ch, b.pos, b.label)));
    middleRow.appendChild(leftCol);
    middleRow.appendChild(fader);  // moves fader-container INTO middle row
    middleRow.appendChild(rightCol);

    const bottomRow = document.createElement('div');
    bottomRow.className = 'pos-bottom-row';
    // Boost buttons flank the D button: gentle (+5 / +10) for live mix
    // shaping, extreme (+20 / +50) as diagnostic probes -- "what's actually
    // in this stem if I crank it through the noise floor?" +20 dB ≈ 10x,
    // +50 dB ≈ 316x, which WILL clip anything with real content but lets
    // the operator hear faint bleed (e.g. Demucs leaks). Mutually exclusive
    // 5-state latch (off → +N → off; selecting any one turns the others off).
    const makeBoost = (db) => {
      const b = document.createElement('button');
      b.className = `boost-btn boost-${db}` + (db >= 20 ? ' boost-extreme' : '');
      b.textContent = `+${db}`;
      const isExtreme = db >= 20;
      b.title = isExtreme
        ? `Boost this strip by +${db} dB (~${db === 20 ? '10x' : '316x'} gain). DIAGNOSTIC -- will clip real signal. Use to hear faint bleed.`
        : `Boost this strip by +${db} dB. Click again to disable; mutually exclusive with other boost buttons.`;
      b.addEventListener('click', e => {
        e.stopPropagation();
        const cur = mixerState.boost[chan] || 0;
        mixerState.boost[chan] = (cur === db) ? 0 : db;
        strip.querySelectorAll('.boost-btn').forEach(btn => {
          const bdb = parseInt(btn.className.match(/boost-(\d+)/)[1], 10);
          btn.classList.toggle('latched', mixerState.boost[chan] === bdb);
        });
        applyMixerVolumes();
      });
      return b;
    };
    bottomRow.appendChild(makeBoost(5));
    bottomRow.appendChild(makeBoost(10));
    // D on the other five strips (Bill 2026-11-17) is no longer an audio route to the Drums amp:
    // it sends the song's drum sequence to this strip's MIDI channel as notes of the song's key.
    // mpl-drums.js binds the click and paints it; with no data-ch it is not a routing button.
    if (chan === 'drums') bottomRow.appendChild(makeBtn(chan, BOTTOM_BUTTON.ch, BOTTOM_BUTTON.pos, BOTTOM_BUTTON.label));
    else {
      const d = document.createElement('button');
      d.className = 'pos-btn pos-D mpl-send-btn disabled';
      d.dataset.mplSend = chan;
      d.textContent = 'D';
      d.title = 'D: send the drum sequence to this strip as notes';
      bottomRow.appendChild(d);
    }
    bottomRow.appendChild(makeBoost(20));
    bottomRow.appendChild(makeBoost(50));

    const numericRow = document.createElement('div');
    numericRow.className = 'pos-numeric-row';
    NUMERIC.forEach(ch => {
      numericRow.appendChild(makeBtn(chan, ch, ch + 1, `Output ${ch + 1}`, 'pos-numeric'));
    });

    strip.insertBefore(topRow, strip.firstChild);
    strip.appendChild(middleRow);
    strip.appendChild(bottomRow);
    if (channelButtons) strip.appendChild(channelButtons);
    strip.appendChild(makeToneDial(chan[0].toUpperCase() + chan.slice(1), () => mixerState.tone[chan], t => setStripTone(chan, t)));
    strip.appendChild(numericRow);
  });
}

function stripChannelName(strip) {
  for (const ch of Object.keys(audioElements)) {
    if (strip.classList.contains(`${ch}-strip`)) return ch;
  }
  return null;
}

function renderRoutingGrids() {
  document.querySelectorAll('.channel-strip').forEach(strip => {
    const chan = stripChannelName(strip);
    if (!chan) return;
    const routes = routingMatrix[chan] || [];
    strip.querySelectorAll('.pos-btn[data-ch]').forEach(btn => {
      const ch = parseInt(btn.dataset.ch, 10);
      btn.classList.toggle('active', routes.includes(ch));
      btn.disabled = ch >= outputChannelCount;
    });
    const noAmps = outputChannelCount <= 2;                  // a stereo device has no amps to spread over
    const allBtn = strip.querySelector('.pos-all'), swirlBtn = strip.querySelector('.pos-swirl');
    if (allBtn) { allBtn.classList.toggle('active', !noAmps && stripAllOn(chan)); allBtn.disabled = noAmps; }
    if (swirlBtn) { swirlBtn.classList.toggle('active', !!stripSwirl[chan]); swirlBtn.disabled = noAmps; }
  });
  renderRoutingFxButtons();
}

// Alias: legacy call sites still use renderRoutingButtons; route them to the
// new positional renderer. (summarizeRouting was removed with the old
// .strip-routing-grid — the positional layout encodes the routing visually.)
function renderRoutingButtons() { renderRoutingGrids(); }

// Load song into the mixer
// ── Failed-song tracking ──────────────────────────────────────────────────
// Persists which song bases failed to load (404'd stems, missing files,
// decoder rejection). Used by the library + gig sidebar to grey out
// known-bad rows so the operator never accidentally picks one mid-gig.
// Clears on a successful subsequent load — server-side recovery (e.g.
// re-cache, files restored) propagates the moment the file plays cleanly.
const FAILED_SONGS_KEY = 'simpleStem.failedSongs.v1';
let failedSongBases = (() => {
  try {
    const raw = localStorage.getItem(FAILED_SONGS_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch (e) { return new Set(); }
})();
function persistFailedSongs() {
  try { localStorage.setItem(FAILED_SONGS_KEY, JSON.stringify([...failedSongBases])); } catch (e) {}
}
function markSongFailed(base) {
  if (!base) return;
  failedSongBases.add(base);
  persistFailedSongs();
}
function clearSongFailed(base) {
  if (!base) return;
  if (failedSongBases.delete(base)) persistFailedSongs();
}
function isSongFailed(base) { return !!base && failedSongBases.has(base); }

// Heal stale failed markers — Bill 2026-06-30: "if there is no problem
// with the row, fix it so the grey row changes to a regular row."
// Walks the failed set; for every base that now has a healthy stems
// variant in mergedLibrary (cached:true means all six stems are in the
// local bt-cache and known good), clear the marker. Returns the number
// of healed entries so the caller can render a toast. Cheap — runs
// over the local Set, no network.
function healStaleFailedMarkers() {
  if (!failedSongBases.size) return 0;
  let healed = 0;
  const haveLibrary = (mergedLibrary || []).length > 0;
  for (const base of [...failedSongBases]) {
    const m = (mergedLibrary || []).find(x => {
      const sv = x.variants && x.variants.find(v => v.type === 'stems');
      return sv && sv.folderName === base;
    });
    if (!m) { if (haveLibrary) { failedSongBases.delete(base); healed++; } continue; }   // the song is gone (deleted, renamed, an id from an older format)
    const sv = m.variants.find(v => v.type === 'stems');
    if (sv && sv.cached) {
      failedSongBases.delete(base);
      healed++;
    }
  }
  if (healed) persistFailedSongs();
  return healed;
}

// Shown in the player area when a song's stems can't be loaded. Replaces
// the buffering spinner content with a clear, dismissible error so the
// operator can move on to the next song instead of staring at a hung wheel.
function showSongLoadError(base, info) {
  // Per Bill's three invariants — never a modal/dialog/spinner that
  // sits on top of the visualizer. Use the non-blocking toast and
  // auto-unload the song so the operator can immediately click another.
  // The old in-place dialog covered the visualizer and required a
  // "Dismiss" click; this is faster and never blocks the UI.
  const reason = (info && (info.message || info.code))
    ? ` (${String(info.message || info.code)})` : '';
  try {
    showToast(`"${base || 'song'}" failed to load${reason}. Pick another song.`, 4500);
  } catch (e) {}
  try { if (typeof window.__dismissFailedSong === 'function') window.__dismissFailedSong(); } catch (e) {}
}

// "Dismiss" on the Song Files Missing dialog must actually UNLOAD the
// song — not just hide the dialog. Otherwise the failed song stays
// "selected" in the UI (title still shown, currentSong still set), the
// next +Lyric / Section keypress lands on the broken row, and the
// operator has to manually click another song to escape. Real unload:
//   1. stopAudio() tears down every audio element's src + aborts fetches
//   2. currentSong = null clears the playhead-saver target
//   3. hide the dialog
//   4. hide the player-active strip so the operator sees "no song loaded"
//      rather than a half-loaded title bar
window.__dismissFailedSong = function () {
  try { stopAudio(); } catch (e) {}
  try { currentSong = null; } catch (e) {}
  try {
    const box = document.getElementById('player-buffering-indicator');
    if (box) box.style.display = 'none';
  } catch (e) {}
  try {
    const active = document.getElementById('player-active');
    if (active) active.style.display = 'none';
  } catch (e) {}
};

// ── Buffering watchdog ────────────────────────────────────────────────────
// Replaces the bare-inline "wait for every stem's oncanplaythrough" pattern
// that used to live in loadSong / outro / loop-restart. Bill's gig nightmare
// was a spinner that never cleared — one stem's HTTP fetch died silently,
// oncanplaythrough never fired, and the portal sat forever with no way to
// proceed. This helper:
//   1) Renders per-stem progress in the caption ("V✓ D✓ B…  G…  P…  O…")
//      so you can SEE which stem is stuck.
//   2) Soft warns at 8s (caption flips to "Slow load — server may be stalled").
//   3) HARD-DISMISSES the spinner at 15s regardless of canplaythrough state
//      and proceeds with playback. Whatever audio has buffered plays; if it
//      under-runs, HTML5 will pause briefly to re-buffer — annoying, but
//      not stuck. Better than a black-magic spinner.
//   4) Exposes a "Play Anyway" button inside the spinner box that the
//      operator can click at any time to force-dismiss.
// One global watch is active at a time; starting a new watch cancels the
// previous one's timers so a fast song-switch doesn't leak old captions
// or fire stale callbacks.
let _bufferWatchCancel = null;
// Buffering watchdog bounds. Pre-2026-06-28 these were 8s/15s — way over
// Bill's 2-3 sec maximum-hang spec. New defaults: soft warn at 1.5s, hard
// dismiss + onFailure at 3s. With the disk cache always populated and the
// server's sendCachedAudio serving from ~/.bt-cache in milliseconds, a
// healthy click completes in <500 ms. A click that's still buffering at
// 3 seconds is by definition a failure — toast and move on.
function watchBuffering({ activeElements, channels, onReady, onFailure, softWarnMs = 3000, hardTimeoutMs = 8000 }) {
  try { SS_DEBUG.log('watchdog', 'enter', { channels, softWarnMs, hardTimeoutMs, activeCount: activeElements && activeElements.length }); } catch (e) {}
  if (_bufferWatchCancel) { try { _bufferWatchCancel(); } catch (e) {} }
  // Zero-stem edge case: the song's stems object had no usable sources,
  // so there's literally nothing to wait for. Don't show the spinner —
  // call onFailure immediately so the caller can surface the error and
  // grey out the song. Prevents a 15-second wait for an empty array.
  if (!activeElements.length) {
    if (onFailure) onFailure({ code: 'no-stems', message: 'song has no playable stems' });
    return;
  }

  els.buffering.style.display = 'flex';
  // Reset the box contents in case a previous error left a custom message
  // there. Without this the spinner re-appears with stale error text.
  els.buffering.innerHTML = `
    <div class="spinner"></div>
    <span>Buffering Audio...</span>
    <div id="buffering-caption" class="spinner-caption">Waiting on audio stream…</div>
    <button type="button" class="buffering-skip"
            onclick="window.__bufferingPlayAnyway && window.__bufferingPlayAnyway()"
            title="Stop waiting; start with whatever has buffered.">Play Anyway</button>
  `;
  els.bufferingCaption = document.getElementById('buffering-caption');

  const loaded = new Set();
  let finished = false;
  const STEM_LETTER = { vocals:'V', drums:'D', bass:'B', guitar:'G', piano:'P', other:'O' };
  const stemLetter = (c) => STEM_LETTER[c] || ((c || '?')[0] || '?').toUpperCase();

  const renderCaption = (status) => {
    const badges = channels.map(c => loaded.has(c) ? `${stemLetter(c)}✓` : `${stemLetter(c)}…`).join('  ');
    let prefix = '';
    if (status === 'slow')    prefix = 'Slow load — server may be stalled · ';
    if (status === 'timeout') prefix = 'Gave up waiting · proceeding · ';
    if (els.bufferingCaption) els.bufferingCaption.textContent = `${prefix}${badges}`;
  };
  renderCaption();

  const finish = (reason) => {
    if (finished) return;
    finished = true;
    clearTimeout(softTimer);
    clearTimeout(hardTimer);
    clearInterval(refreshTimer);
    els.buffering.style.display = 'none';
    activeElements.forEach(ae => {
      try { ae.oncanplay = null; } catch (e) {}
      try { ae.oncanplaythrough = null; } catch (e) {}
      try { ae.onerror = null; } catch (e) {}
    });
    if (_bufferWatchCancel === cancel) _bufferWatchCancel = null;
    // Release the click gate so the prefetcher can resume.
    _clickInProgress = false;
    try { _stemCacheDrainQueue(); } catch (e) {}
    try { onReady && onReady(reason); } catch (e) { console.warn('[buffering] onReady failed:', e); }
  };
  const fail = (info) => {
    if (finished) return;
    finished = true;
    clearTimeout(softTimer);
    clearTimeout(hardTimer);
    clearInterval(refreshTimer);
    activeElements.forEach(ae => {
      try { ae.oncanplay = null; } catch (e) {}
      try { ae.oncanplaythrough = null; } catch (e) {}
      try { ae.onerror = null; } catch (e) {}
    });
    if (_bufferWatchCancel === cancel) _bufferWatchCancel = null;
    // Release the click gate so the prefetcher can resume.
    _clickInProgress = false;
    try { _stemCacheDrainQueue(); } catch (e) {}
    // We DON'T hide the buffering box — the failure UI lives in the same
    // box. Caller's onFailure should call showSongLoadError() to replace
    // the spinner content with a clear error message.
    try { onFailure && onFailure(info); } catch (e) { console.warn('[buffering] onFailure failed:', e); }
  };
  const cancel = () => {
    if (!finished) {
      finished = true;
      clearTimeout(softTimer); clearTimeout(hardTimer); clearInterval(refreshTimer);
      _clickInProgress = false;
      try { _stemCacheDrainQueue(); } catch (e) {}
    }
  };

  channels.forEach((chan, i) => {
    const ae = activeElements[i];
    try { ae.load(); } catch (e) {}
    // Switched canplaythrough → canplay 2026-06-28. canplaythrough waits
    // for Chrome to be CONFIDENT it can play the whole file without
    // re-buffering, which for a 4-minute song competing with prefetcher
    // requests on the same origin can take seconds. canplay fires the
    // moment we have enough data to start playback — which for a
    // disk-cache-served stem is ~50–200 ms, well under the 3-sec budget.
    // For local cached audio "can start playing" effectively means "is
    // fully loaded" — HTML5 media buffers ahead automatically.
    ae.oncanplay = () => {
      ae.oncanplay = null;
      ae.oncanplaythrough = null;
      loaded.add(chan);
      renderCaption();
      if (loaded.size === activeElements.length) finish('ready');
    };
    // The HTMLMediaElement error event fires on 404, CORS reject, decoder
    // failure, etc. If ANY stem errors we treat the whole song as failed
    // — partial-stem playback would be misleading.
    ae.onerror = () => {
      const code = ae.error && ae.error.code;
      const msg  = ae.error && ae.error.message;
      console.warn(`[buffering] stem '${chan}' error:`, code, msg, ae.src);
      fail({ channel: chan, src: ae.src, code, message: msg || `stem ${chan} failed (code ${code})` });
    };
  });

  const softTimer = setTimeout(() => { if (!finished) renderCaption('slow'); }, softWarnMs);
  const hardTimer = setTimeout(() => {
    if (!finished) {
      const missing = channels.filter(c => !loaded.has(c));
      try {
        SS_DEBUG.log('watchdog', 'hard-timeout', {
          loadedCount: loaded.size, totalCount: activeElements.length,
          loaded: [...loaded], missing,
          perElementState: activeElements.map((ae, i) => ({
            ch: channels[i],
            rs: ae.readyState, ns: ae.networkState,
            err: ae.error ? ae.error.code : null,
            src: ae.src ? ae.src.slice(-50) : '(empty)',
          })),
        });
      } catch (e) {}
      if (!loaded.size) {
        if ((typeof drumMachineActive !== 'undefined' && drumMachineActive) ||
            (typeof backingTrackActive !== 'undefined' && backingTrackActive)) {
          console.warn('[buffering] zero stems loaded but an alternate source (drum/backing) is active — treating as success.');
          finish('alt-source');
          return;
        }
        console.warn('[buffering] hard timeout with zero loaded stems — failing.');
        fail({ code: 'timeout', message: `no stems responded after ${hardTimeoutMs/1000}s` });
      } else {
        console.warn('[buffering] hard timeout — missing stems:', missing, '· proceeding anyway');
        renderCaption('timeout');
        finish('timeout');
      }
    }
  }, hardTimeoutMs);
  const refreshTimer = setInterval(() => { if (!finished) renderCaption(); }, 800);

  _bufferWatchCancel = cancel;
  window.__bufferingPlayAnyway = () => { console.log('[buffering] user clicked Play Anyway'); finish('manual'); };
}

function loadSong(song, opts) {
  opts = opts || {};
  // A song still waiting for Logic Pro stemming has its SOURCE but no stems (Bill 2026-11-23, bug sweep):
  // play the original stereo instead of failing with "no playable stems".
  if (song && song.type === 'stems' && song.folderName && song.stems && !Object.values(song.stems).some(Boolean)) {
    try { clearSongFailed(song.folderName); } catch (e) {}
    try { showToast(`"${song.title || song.folderName}" is waiting for Logic Pro stemming — playing the original stereo.`, 6000); } catch (e) {}
    engageSongSource(song, { autoplay: !!opts.autoplay });
    return;
  }
  // A real song replaces a jam source; every song starts with pans centred.
  try { if (jamMode) exitJam(); } catch (e) {}
  // Instrumentation marker — every loadSong call is tagged with the song
  // identity so the SS_DEBUG timeline shows the trigger point for each
  // chain of audio events that follows.
  try {
    SS_DEBUG.log('loadSong', 'entry', {
      folderName: song && song.folderName,
      title: song && song.title,
      type: song && song.type,
      autoplay: !!opts.autoplay,
      _clickInProgress_before: _clickInProgress,
    });
  } catch (e) {}
  // CLICK GATE — claim the connection pool so the prefetcher yields. The
  // gate is released when the buffering watchdog completes (ready, fail,
  // or cancel) — see finish() / fail() / cancel() inside watchBuffering.
  _clickInProgress = true;
  // Defer AudioContext creation until the FIRST user gesture has actually
  // happened. Browsers freeze destination.maxChannelCount at ctx-creation
  // time, AND they only see the true device channel count after a user
  // gesture has activated audio output. If we create the ctx during boot
  // auto-restore (no user gesture yet), the XR18 reports as 2-ch stereo
  // and stays that way forever — until the user finally clicks something,
  // which used to require a page reload. By deferring init to here-with-
  // gesture (or to togglePlayPause), the FIRST play click finds the XR18.
  const userGestureSeen = !!(window.__hadUserGesture) || !!opts.autoplay;
  if (userGestureSeen) initAudioCtx();
  rememberLastVariantCode(song);

  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume();
  }

  // If we're switching between variants of the SAME song (e.g. STEMS → -V-G),
  // capture the playhead + play state so we can resume at the same spot after
  // the new variant finishes loading. Only when they share a merged group.
  let resumeAt = 0;
  let resumePlaying = false;
  if (currentSong && song && (currentSong.id !== song.id || opts.keepPosition)) {
    const oldMerged = mergedLibrary.find(m => m.variants.some(v => v.id === currentSong.id));
    const newMerged = mergedLibrary.find(m => m.variants.some(v => v.id === song.id));
    if (oldMerged && oldMerged === newMerged) {
      const activeEls = Object.values(audioElements).filter(audioHasSrc);
      if (activeEls.length > 0) {
        resumeAt = activeEls[0].currentTime || 0;
        resumePlaying = isPlaying;
      }
    }
  }
  // Explicit resume point (SOURCE pill going back to the stems, 2026-11-01).
  if (opts.resumeAt > 0) resumeAt = opts.resumeAt;

  els.buffering.style.display = 'none';

  stopAudio();
  
  currentSong = song;
  currentMode = 'full';
  activeLoopNum = null;
  // Reset loop-mode flag — a leftover `isLooping=true` from a previous loop
  // segment was causing the master 'ended' handler to restart playback at 0
  // every time, locking the playhead near the start.
  // Drum-loop variants are meant to repeat forever — engage loop mode by
  // default. For everything else, reset to non-looping (the user can opt in
  // via the loop button if they want).
  isLooping = !!song.isDrumLoop;
  if (els.btnLoop) els.btnLoop.classList.toggle('active', isLooping);

  // Drop the drum machine if it was engaged for the previous song.
  // Otherwise a song-switch would leave the old pattern looping forever.
  if (drumMachineActive) disengageDrumMachine();

  // Reset playback speed to 1.0× on every song load. Carrying a slowed
  // tempo across songs in a setlist is rarely what the operator wants
  // (they slowed Song A for a rehearsal pass, then Song B starts in
  // slo-mo without warning). Mirrors the LOOPER reset above.
  setPlaybackSpeed(1.0);
  if (els.speedSlider) els.speedSlider.value = '1';

  // Restore master gain to the user's slider level (undoes any prior fade-out
  // without overriding the volume they've set on the right-rail slider).
  currentMasterVolume = els.masterVol ? parseFloat(els.masterVol.value) : 1.0;
  // Guarded: when called from auto-restore before any user gesture, audioCtx
  // is intentionally still null (see deferred-init note above). togglePlayPause
  // will set the master gain properly on first play.
  if (audioCtx && masterGainNode) {
    masterGainNode.gain.setValueAtTime(effectiveMasterGain(), audioCtx.currentTime);
  }

  // Active row highlight: a merged row is active when ANY of its variants matches the loaded song.
  document.querySelectorAll('.song-row').forEach(row => {
    const merged = mergedLibrary.find(m => m.id === row.dataset.id);
    const isActive = !!(merged && merged.variants.some(v => v.id === song.id));
    row.classList.toggle('active', isActive);
    // Highlight the active variant chip within that row
    row.querySelectorAll('.format-chip').forEach(chip => {
      chip.classList.toggle('chip-active', chip.dataset.variantId === song.id);
    });
  });
  
  els.playerIdle.style.display = 'none';
  els.playerActive.style.display = 'block';

  // Expose currentSong for the visualizer (beat-grid uses song.practiceBpm).
  window.currentSong = song;
  refreshTabTitle();
  // Remember which song was last loaded so the next app start can resume.
  const _songBaseForRestore = songBaseOf(song);
  let _prevLastSongBase = null;
  if (_songBaseForRestore) {
    try { _prevLastSongBase = localStorage.getItem(LAST_SONG_BASE_KEY); localStorage.setItem(LAST_SONG_BASE_KEY, _songBaseForRestore); } catch (e) {}
  }
  // Lyrics MUST be populated before the automation auto-repair runs,
  // because the repair re-inflates truncated labels by matching them
  // against the cached lyric lines. Reverse from the old order.
  if (typeof refreshLyricsForNewSong === 'function') refreshLyricsForNewSong();
  // Load this song's MIDI automation so the lane shows its markers and the
  // dispatcher fires events during playback.
  automationLoading = loadAutomationForSong(_songBaseForRestore);
  // Kick off server-side precache so subsequent plays of this song are
  // hot. Fire-and-forget; the audio elements still drive the immediate
  // first-play stream. This dramatically reduces the cold-fetch wait for
  // the NEXT song the user clicks if it's already in a setlist.
  const songBaseForPrecache = songBaseOf(song);
  if (songBaseForPrecache) {
    fetch(`/api/precache/stems/${encodeURIComponent(songBaseForPrecache)}`, { method: 'POST' })
      .catch(() => {});
    // Log to Recents so the synthetic __recents__ pseudo-gig shows the
    // last 50 things you actually loaded. Performer-side; survives reloads.
    fetch('/api/recents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base: songBaseForPrecache }),
    }).catch(() => {});
  }
  // Render variant picker (Source: STEMS / -V-G-B / -V-G / DO ...)
  renderVariantPicker(song);
  // Refresh sidebar setlist toggle (+/- depends on whether currentSong is
  // in the active setlist).
  if (typeof renderSidebarSetlist === 'function') renderSidebarSetlist();
  // Recompute waveform peaks for the visualizer. For stems songs we send
  // EVERY stem's URL so the visualizer can decode each one and combine
  // only the currently-audible ones on each render frame (so mute/solo
  // /fader changes are reflected in the envelope). For m4a tracks there's
  // a single source.
  refreshWaveformForSong(song);

  els.trackTitle.textContent = song.title;
  els.trackArtist.textContent = song.artist;
  // Lyrics-installed badge on the player header title (Bill 2026-10-18).
  // Mirrors the orange border on library + sidebar rows so the operator can
  // see lyrics coverage from every song-naming surface.
  try {
    const _songHasLyrics = !!(song && (song.lyrics || (Array.isArray(song.lyrics_chunks) && song.lyrics_chunks.length)));
    els.trackTitle.classList.toggle('has-lyrics', _songHasLyrics);
    if (els.trackArtist) els.trackArtist.classList.toggle('has-lyrics', _songHasLyrics);
  } catch (e) {}
  // OS Now Playing metadata so hardware media keys know a track is live
  // (Bill 2026-10-19).
  try { if (typeof window.updateMediaSessionMetadata === 'function') window.updateMediaSessionMetadata(song); } catch (e) {}
  // Player-pane favorite star — find the stems variant for this song so we
  // can read/write the favorite flag without needing to look up by folder
  // again on every click.
  try {
    const starBtn = document.getElementById('active-track-star');
    if (starBtn) {
      const merged = mergedLibrary.find(m => m.variants.some(v => v.id === song.id));
      const stemsVar = merged && merged.variants.find(v => v.type === 'stems');
      if (stemsVar && stemsVar.folderName) {
        const isFav = !!stemsVar.favorite;
        starBtn.style.display = '';
        starBtn.textContent = isFav ? '★' : '☆';
        starBtn.classList.toggle('on', isFav);
        starBtn.title = isFav ? 'Favorite — click to unstar' : 'Click to favorite';
        starBtn.onclick = async (e) => {
          e.stopPropagation();
          const newVal = !stemsVar.favorite;
          stemsVar.favorite = newVal;
          starBtn.textContent = newVal ? '★' : '☆';
          starBtn.classList.toggle('on', newVal);
          starBtn.title = newVal ? 'Favorite — click to unstar' : 'Click to favorite';
          try {
            await fetch(`/api/song/${encodeURIComponent(stemsVar.folderName)}/favorite`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ favorite: newVal }),
            });
          } catch (err) { console.warn('[favorite] player-pane save failed:', err); }
          if (typeof renderLibrary === 'function') renderLibrary();
          if (typeof renderGigSidebar === 'function') renderGigSidebar();
        };
      } else {
        starBtn.style.display = 'none';
      }
    }
  } catch (e) {}
  els.activeBpm.textContent = song.practiceBpm || '--';
  els.activeKey.textContent = song.key || '--';
  if (els.activeKeySignature) {
    els.activeKeySignature.textContent = song.keySignature ? `(${song.keySignature})` : '';
  }
  // Drum Machine button — ALWAYS visible now. Asks the server to pick the
  // right DRUM_MACHINE/*.m4a for this song: prefers metadata.drum_pattern,
  // falls back to the 110@<bpm> metronome series. Stash the chosen URL on
  // window so the click handler can play it without re-querying. Cache
  // alternates too for the right-click override menu.
  const drumPillEl = document.getElementById('active-meta-drum');
  const drumValEl  = document.getElementById('active-drum-value');
  const drumPattern = song.drum_pattern || song.drumPattern || '';
  if (drumPillEl && drumValEl) {
    drumPillEl.style.display = '';
    drumValEl.textContent = drumPattern || (song.practiceBpm ? `≈${song.practiceBpm}` : '--');
    // Determine the song's remembered playback mode. Precedence:
    //   1. explicit playback_mode field ('stems'|'drum'|'backing')
    //   2. legacy drum_machine_default → treat as 'drum'
    //   3. undefined → 'stems' (no change)
    const rememberedMode =
      (song && song.playback_mode)
      || (currentSong && currentSong.playback_mode)
      || ((song && song.drum_machine_default) || (currentSong && currentSong.drum_machine_default) ? 'drum' : null);
    refreshDrumMachinePick(drumPattern, song.practiceBpm).then(() => {
      // Auto-engage drum machine if the song's last mode was 'drum'.
      // Stems still load in parallel (so a toggle back is instant), but
      // the drum loop is what's routed to the master bus.
      try {
        if (rememberedMode === 'drum' && !drumMachineActive) engageDrumMachine();
      } catch (e) { console.warn('[playback-mode] drum auto-engage failed:', e); }
    }).catch(e => console.warn('[drum-machine] pick failed:', e));
  }
  // Backing-track pick — checks whether the server matched a stereo m4a
  // for this song. If yes, the Backing pill lights up and becomes
  // clickable; if no, it stays greyed. Disengage any prior backing so
  // switching songs doesn't play the old song's backing over the new
  // song's stems.
  if (backingTrackActive) disengageBackingTrack();
  refreshBackingTrackPick(song && song.folderName).then(() => {
    // Auto-engage backing track if the song's last mode was 'backing'
    // AND the server actually matched a file for this song. If not
    // matched, silently fall through — stems will play normally and the
    // pill stays greyed. Next explicit engage → mode is re-persisted.
    try {
      const mode =
        (song && song.playback_mode)
        || (currentSong && currentSong.playback_mode)
        || null;
      if (mode === 'backing' && backingTrackUrl && !backingTrackActive) {
        engageBackingTrack();
      }
    } catch (e) { console.warn('[playback-mode] backing auto-engage failed:', e); }
  }).catch(e => console.warn('[backing-track] pick failed:', e));
  
  // Set all tracks to non-loop browser-wise to prevent wrap stutter
  Object.values(audioElements).forEach(ae => {
    ae.loop = false;
  });

  // Restore last-saved playhead for this song. Hooks loadedmetadata once on
  // the first track that gets a src so we know its duration is known and
  // currentTime assignment will stick. Falls back to 0 (start) when there's
  // no saved value or the saved time exceeds the loaded duration.
  const restoreTo = restorePlayhead(song.id);
  if (restoreTo > 0) {
    let restored = false;
    Object.values(audioElements).forEach(ae => {
      if (restored || !audioHasSrc(ae)) return;
      const onMeta = () => {
        if (restored) return;
        const target = Math.min(restoreTo, (ae.duration || 0) - 0.5);
        if (target > 0) {
          Object.values(audioElements).forEach(other => {
            if (audioHasSrc(other)) other.currentTime = target;
          });
        }
        restored = true;
        ae.removeEventListener('loadedmetadata', onMeta);
      };
      ae.addEventListener('loadedmetadata', onMeta);
      if (ae.readyState >= 1) onMeta();   // already loaded
    });
  }
  
  // Any active LOOPER from the previous song must stop NOW — otherwise its
  // AudioBufferSourceNodes keep looping on top of the new song's audio.
  stopLooperIfActive();

  if (song.type === 'stems') {
    els.trackType.textContent = 'STEMS';
    els.trackType.className = 'badge';
    els.mixerContainer.style.display = 'block';
    tintMixerForLalal(song);

    document.querySelectorAll('.channel-strip').forEach(c => c.style.display = 'grid');

    // CACHE-FIRST CONTRACT (revised 2026-06-28 per Bill's three invariants):
    //   (1) ALL stems live on local disk in ~/.bt-cache. Server serves
    //       from there in ms; healthy click is instant.
    //   (2) If the in-memory Blob cache has this song, use it — that's
    //       the wedge-server insurance path.
    //   (3) Otherwise fall through to the server URL. The buffering
    //       watchdog bounds the wait at 3 seconds; on timeout we toast
    //       and unload, never freeze.
    // Net effect: with the common-case healthy server, click is instant
    // via either path. With a wedged server, cached songs still play
    // (Blob URL is in-memory). Uncached + wedged surfaces a 3-second
    // failure toast instead of a 15-second freeze.
    const folder = song.folderName;
    const cached = stemCache.get(folder);
    try {
      SS_DEBUG.log('loadSong', 'stem-branch', {
        folder,
        cacheState: cached ? cached.state : 'none',
        stemsInSong: Object.keys(song.stems || {}),
      });
    } catch (e) {}
    // Background prefetch for next time, regardless of which path we take.
    ensureSongStemsCached(folder, /* priority */ true);
    CHANNELS.forEach(chan => {
      const fileName = song.stems[chan];
      let src = '';
      let srcKind = 'none';
      if (fileName) {
        if (cached && cached.state === STEM_CACHE_READY && cached.stems[chan]) {
          // Best case: pure in-memory Blob URL. Zero server touch.
          src = cached.stems[chan];
          srcKind = 'blob';
        } else {
          // Fall through to server URL. cache-first inside sendCachedAudio
          // serves from ~/.bt-cache in ms. Watchdog bounds at 3 sec.
          src = `/api/audio/stems/${folder}/${fileName}`;
          srcKind = 'server';
        }
      }
      try { SS_DEBUG.log('src', `${chan} ← ${srcKind}`, { chan, fileName, srcKind }); } catch (e) {}
      setAudioSrc(audioElements[chan], src);
      const strip = document.querySelector(`.${chan}-strip`);
      if (strip) strip.style.display = fileName ? 'flex' : 'none';
    });

    // Per-instrument loop buttons inside each channel strip
    renderChannelLoopButtons(song.loops || []);

    // Synced Jam Loops pane is disabled — loops are managed in the Loop
    // Library tab now. Keep the section hidden regardless of song.loops.
    els.loopsContainer.style.display = 'none';
    if (song.loops && song.loops.length > 0) renderLoopButtons(song.loops);
  } else {
    // M4A Track
    els.trackType.textContent = 'M4A BACKING TRACK';
    els.trackType.className = 'badge m4a-badge';
    
    els.mixerContainer.style.display = 'none';
    els.loopsContainer.style.display = 'none';
    
    // M4A is a single stereo file — route through the 'drums' element as a carrier.
    // Clear ONLY the non-drums channels (clearing then immediately reassigning
    // drums.src in the same tick races on some browsers — abort fires while the
    // new load is already in flight, audio appears to start then immediately ends).
    CHANNELS.forEach(chan => {
      if (chan !== 'drums') setAudioSrc(audioElements[chan], '');
    });
    setAudioSrc(audioElements.drums, `/api/audio/m4a/${encodeURIComponent(song.fileName)}`);

    document.querySelectorAll('.channel-strip').forEach(c => c.style.display = 'none');
  }
  
  // Buffering loader — watchdog-protected + onerror-aware. Per-stem badges
  // replace the generic "Waiting on audio stream" caption. Any stem 404
  // or media error fails the whole song fast (no 15s wait), grey-lists it
  // in the library, and replaces the spinner with a clear error message
  // — never a frozen wheel mid-gig.
  const activeChans   = Object.keys(audioElements).filter(c => audioHasSrc(audioElements[c]));
  const activeElements = activeChans.map(c => audioElements[c]);
  const _songBase = (song && song.folderName) || (song && song.id) || '';
  // Auto-restore (page-load path) — skip the buffering watchdog and the
  // failure toast. Chrome's autoplay policy delays media-element fetch
  // until the FIRST real user gesture, so the 3-s timeout fires every
  // reload even when files are perfectly cached. We just set src and
  // wait for the user to press Play; the watchdog re-engages on every
  // subsequent click (user gesture present). Bill's preference, Q1.
  if (opts.silentRestore) {
    _clickInProgress = false;
    try { _stemCacheDrainQueue(); } catch (e) {}
    return;
  }
  watchBuffering({
    activeElements, channels: activeChans,
    onReady: () => {
      // Successful load — if this song was previously marked failed
      // (server recovered the files), clear the flag and re-render so
      // the row stops looking dead.
      if (_songBase && isSongFailed(_songBase)) {
        clearSongFailed(_songBase);
        if (typeof renderLibrary === 'function') renderLibrary();
      }
      if (resumeAt > 0) {
        activeElements.forEach(el => {
          try {
            const seekTo = Math.min(resumeAt, (el.duration || resumeAt));
            el.currentTime = seekTo;
          } catch (e) {}
        });
        els.timeCurrent.textContent = formatTime(resumeAt);
      }
      if ((resumePlaying || opts.autoplay) && !isPlaying) togglePlayPause();
    },
    onFailure: (info) => {
      console.warn('[loadSong] failed for', _songBase, info);
      markSongFailed(_songBase);
      // a song that would not load is not the one to come back to on the next page load
      try {
        if (localStorage.getItem(LAST_SONG_BASE_KEY) === _songBaseForRestore) {
          if (_prevLastSongBase && _prevLastSongBase !== _songBaseForRestore) localStorage.setItem(LAST_SONG_BASE_KEY, _prevLastSongBase);
          else localStorage.removeItem(LAST_SONG_BASE_KEY);
        }
      } catch (e) {}
      showSongLoadError(_songBase, info);
      // Re-render so the row in the library appears greyed; also the gig
      // sidebar if that render is available.
      try { if (typeof renderLibrary === 'function') renderLibrary(); } catch (e) {}
      try { if (typeof renderGigSidebar === 'function') renderGigSidebar(); } catch (e) {}
      // The audio elements are in a bad state — clear their sources so a
      // subsequent click on a healthy song starts clean.
      activeElements.forEach(ae => { try { setAudioSrc(ae, ''); } catch (e) {} });
    },
  });

  els.timeline.value = 0;
  els.timelineFill.style.width = '0%';
  els.timeCurrent.textContent = resumeAt > 0 ? formatTime(resumeAt) : '0:00';
  els.timeDuration.textContent = '0:00';
  
  const masterAe = activeElements[0];
  if (masterAe) {
    // Set accurate duration from metadata if available on backend, fallback to DOM
    if (song.duration) {
      els.timeDuration.textContent = formatTime(song.duration);
    }
    masterAe.addEventListener('durationchange', () => {
      els.timeDuration.textContent = formatTime(masterAe.duration);
    });
  }
  
  applyMixerVolumes();
  setPlaybackSpeed(playbackSpeed);
}

// Variant picker inside the player. Lets the user switch between STEMS and
// any M4A variants of the same song without going back to the library.
// Drum-loop chips that used to live here are gone — loops are managed in
// the Loop Library tab where the cache state is explicit.
function renderVariantPicker(currentVariant) {
  // All songs are stems now — the source picker is retired. Keep the function
  // (legacy call sites still invoke it) but force the pane hidden and bail.
  const picker = document.getElementById('variant-picker');
  if (picker) picker.style.display = 'none';
  return;
  // The original variant-rendering logic below is unreachable. Left in place
  // until we're sure no future flow needs to bring it back.
  // eslint-disable-next-line no-unreachable
  const chipsEl = document.getElementById('variant-picker-chips');
  if (!picker || !chipsEl) return;

  let merged = mergedLibrary.find(m => m.variants.some(v => v.id === currentVariant.id));
  if (!merged && currentVariant.parentBase) {
    merged = mergedLibrary.find(m => {
      const sv = m.variants.find(v => v.type === 'stems');
      return sv && sv.folderName === currentVariant.parentBase;
    });
  }
  if (!merged || merged.variants.length <= 1) {
    picker.style.display = 'none';
    return;
  }

  picker.style.display = 'flex';
  chipsEl.innerHTML = '';
  merged.variants.forEach(v => {
    const btn = document.createElement('button');
    const isStems = v.type === 'stems';
    const cachedCls = v.cached ? 'chip-cached' : '';
    btn.className = `variant-chip ${isStems ? 'chip-stems' : 'chip-m4a'} ${cachedCls} ${v.id === currentVariant.id ? 'chip-active' : ''}`;
    const icon = isStems ? 'sliders' : (v.cached ? 'play' : 'download');
    const code = isStems ? 'STEMS' : v.variantCode;
    btn.innerHTML = `<i data-lucide="${icon}" style="width:12px;height:12px;"></i> ${code}`;
    btn.title = v.cached
      ? `${v.variantLabel} — cached, plays instantly`
      : `${v.variantLabel} — NOT cached; click will fetch from Drive`;
    btn.addEventListener('click', () => loadSong(v));
    chipsEl.appendChild(btn);
  });

  lucide.createIcons();
}

// Per-channel inline loop buttons used to sit on each strip (1 2 3 4) and
// triggered Drive-side loop fetches that caused spinning-disk stalls during
// playback. We now DISABLE this row entirely — loops are managed only from
// the Loop Library tab (where the cache-on-add behavior makes spinning
// unavoidable until the file is on local disk). The .channel-loops divs
// stay in the DOM for layout continuity but receive no buttons.
function renderChannelLoopButtons(loops) {
  LOOP_CAPABLE_CHANNELS.forEach(chan => {
    const container = document.querySelector(`.channel-loops[data-channel="${chan}"]`);
    if (container) container.innerHTML = '';
  });
}

function updateChannelLoopButtonStates() {
  document.querySelectorAll('.channel-loop-btn').forEach(btn => {
    const active = currentMode === 'loop'
      && parseInt(btn.dataset.loopNum) === activeLoopNum
      && btn.dataset.channel === activeLoopMix;
    btn.classList.toggle('active', active);
  });
}

// Render synchronized jam loop segments
function renderLoopButtons(loops) {
  els.loopGrid.innerHTML = '';
  
  loops.forEach(l => {
    const btn = document.createElement('button');
    btn.className = 'loop-btn hover-glow';
    btn.innerHTML = `
      <span class="loop-btn-title">Loop Segment ${l.loopNum}</span>
      <span class="loop-btn-bars">${l.bars} Bars</span>
    `;
    
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentMode === 'loop' && activeLoopNum === l.loopNum) {
        loadSong(currentSong);
      } else {
        playLoopSegment(l.loopNum);
      }
    });
    
    els.loopGrid.appendChild(btn);
  });
}

// Play tiled loop version
function playLoopSegment(loopNum) {
  if (!currentSong || currentSong.type !== 'stems') return;
  
  stopAudio();
  
  currentMode = 'loop';
  activeLoopNum = loopNum;
  
  // Highlight loop button
  document.querySelectorAll('.loop-btn').forEach((btn, index) => {
    btn.classList.toggle('active', index === (loopNum - 1));
  });
  
  const loopObj = currentSong.loops.find(l => l.loopNum === loopNum);
  if (!loopObj) return;
  
  const folder = currentSong.folderName;

  // Clear all sources, then turn on the ones the active mix wants.
  // The mixer mute/solo buttons let the user toggle individual instruments
  // on/off in real time without reloading.
  CHANNELS.forEach(chan => { setAudioSrc(audioElements[chan], ''); });

  const wantedByMix = {
    both:   ['drums', 'bass', 'guitar', 'piano'],
    drums:  ['drums'],
    bass:   ['bass'],
    guitar: ['guitar'],
    piano:  ['piano']
  };
  const wanted = wantedByMix[activeLoopMix] || wantedByMix.both;

  wanted.forEach(chan => {
    const file = loopObj.files[chan];
    if (file) setAudioSrc(audioElements[chan], `/api/audio/stems/${folder}/${file}`);
  });

  // Show/hide channel strips to match what's playing in loop mode
  CHANNELS.forEach(chan => {
    const strip = document.querySelector(`.${chan}-strip`);
    if (strip) strip.style.display = audioHasSrc(audioElements[chan]) ? 'flex' : 'none';
  });
  
  // Use native gapless looping for loop-segment playback. The programmatic
  // 'ended' restart used to fire prematurely (~0.5s) on short WAVs because
  // oncanplaythrough could refire and HTMLAudioElement's ended event is
  // unreliable on short streamed segments. Native loop=true is gapless and
  // suppresses the ended event entirely, so tracks won't restart short.
  Object.values(audioElements).forEach(ae => { ae.loop = audioHasSrc(ae); });
  
  // Watchdog-protected buffering for the loop-segment path. Same shape as
  // the main loadSong path; auto-starts playback when ready (or when the
  // watchdog gives up).
  const _loopChans = Object.keys(audioElements).filter(c => audioHasSrc(audioElements[c]));
  const _loopActive = _loopChans.map(c => audioElements[c]);
  let _loopStarted = false;
  watchBuffering({
    activeElements: _loopActive, channels: _loopChans,
    onReady: () => { if (!_loopStarted) { _loopStarted = true; togglePlayPause(); } },
  });

  // Enable loop coordinator state
  isLooping = true;
  els.btnLoop.classList.add('active');
  
  const masterAe = _loopActive[0];
  if (masterAe) {
    masterAe.addEventListener('durationchange', () => {
      els.timeDuration.textContent = formatTime(masterAe.duration);
    });
  }
  
  applyMixerVolumes();
  setPlaybackSpeed(playbackSpeed);
  updateChannelLoopButtonStates();
}

// Cooperative sync loop correction
function startSyncLoop() {
  if (syncInterval) clearInterval(syncInterval);
  
  const activeTracks = Object.keys(audioElements).filter(k => audioHasSrc(audioElements[k]));
  if (activeTracks.length === 0) return;
  
  const masterTrack = activeTracks[0];
  const masterAe = audioElements[masterTrack];
  
  syncInterval = setInterval(() => {
    if (!isPlaying) return;

    let masterTime = masterAe.currentTime;

    // (The old section clickIn pre-roll lived here. Replaced 2026-07-07 by
    // the beat-grid click scheduler — startClickScheduler() — which handles
    // whole-song click, +Click sections, and +Count-in lead-ins.)

    // Section LOOPER: while seamless AudioBuffer loop is playing, the
    // MediaElement is silenced but still advances. Rewind it 50ms early
    // so the timeline UI follows the loop. The audio is sample-accurate
    // via the AudioBufferSourceNode; this rewind only affects the
    // displayed playhead + automation event dispatch.
    if (sectionLooperActive && sectionLooperRange && looperMoveT == null) {   // not while you are moving the playhead (looperMoveTo)
      const { startT, endT } = sectionLooperRange;
      if (masterTime >= endT - 0.05) {
        for (const chan of activeTracks) {
          const ae = audioElements[chan];
          if (!ae) continue;
          try {
            ae.currentTime = startT;
            if (ae.paused) ae.play().catch(() => {});
          } catch (e) {}
        }
        automationLastTime = startT;
        automationEvents.forEach(e => { if (e.t >= startT) e.fired = false; });
        masterTime = startT;
      }
    }

    // Update timeline slider — uses the visualizer's current zoom window
    // so the scrubber position matches the visible portion of the
    // waveform. Clamped to [0,100]: when the playhead is outside the
    // window (rare, autoFollow re-centers fast), the slider parks at the
    // nearest edge until autoFollow catches up.
    {
      const _vw = getViewWindow(masterAe.duration);
      const _progress = ((masterTime - _vw.s) / _vw.span) * 100;
      const _clamped  = Math.max(0, Math.min(100, _progress)) || 0;
      els.timeline.value = _clamped;
      els.timelineFill.style.width = `${_clamped}%`;
    }
    els.timeCurrent.textContent = formatTime(masterTime);
    
    // Synchronize rest of faders
    activeTracks.slice(1).forEach(chan => {
      const ae = audioElements[chan];
      const timeDiff = Math.abs(ae.currentTime - masterTime);
      
      if (timeDiff > 0.05) {
        ae.currentTime = masterTime;
      }
      
      if (ae.paused && !masterAe.paused) {
        ae.play().catch(err => console.warn('[audio.play] rejected:', err, 'src=', ae.src));
      }
    });
  }, 100);
}

// Synchronized ended coordinate wraps to solve the stutter loop
function handleMasterTrackEnded() {
  // Song-end auto-save retired (Bill 2026-07-10): actions never auto-save.
  // The ● unsaved dot stays lit until the user hits SAVE.
  const activeTracks = Object.keys(audioElements).filter(k => audioHasSrc(audioElements[k]));

  if (isLooping) {
    // Seamless programmatic loop wrap!
    activeTracks.forEach(chan => {
      audioElements[chan].currentTime = 0;
      audioElements[chan].play().catch(() => {});
    });
  } else {
    // Regular song end
    stopAudio();

    // Gig setlist auto-advance: if we're in setlist-playback mode, jump to
    // the next song in that setlist.
    if (gigPlayingSetlistIdx != null) advanceGigSetlistPlayback({ auto: true });
  }
}

// Play / Pause Coordination
let countInInProgress = false;

async function togglePlayPause() {
  if (!currentSong) return;
  // Re-entry guard: while a count-in pre-roll is awaiting, ignore further
  // toggle requests. Without this, rapid Play presses pile up overlapping
  // pre-rolls and freeze the UI.
  if (countInInProgress) {
    console.warn('[togglePlayPause] count-in in progress; ignoring re-entry');
    return;
  }

  try { initAudioCtx(); } catch (e) { console.warn('[audioCtx] init failed:', e); }
  if (audioCtx && audioCtx.state === 'suspended') {
    try { await audioCtx.resume(); } catch (e) {}
  }

  // UNIFIED TRANSPORT (Bill 2026-07-04): Play/Pause acts on whatever
  // source is ACTIVE. Previously pressing Play while the drum machine ran
  // silently disengaged it and reloaded the stems — confusing and, mid-
  // failure, it collapsed the player. Now the transport controls the
  // engaged source; returning to the six-stem mix is an explicit click on
  // the 6 STEMS pill (or disengaging the drum/backing pill).
  if (drumMachineActive && drumMachineEl) {
    if (drumMachineEl.paused) {
      maybeCountPlayFromBeginning(drumMachineEl);
      drumMachineEl.play().catch(e => console.warn('[transport] drum play failed:', e));
    } else {
      drumMachineEl.pause();
    }
    updateModePills();
    updateTransportIcon();
    return;
  }
  if (backingTrackActive && backingTrackEl) {
    if (backingTrackEl.paused) {
      maybeCountPlayFromBeginning(backingTrackEl);
      backingTrackEl.play().catch(e => console.warn('[transport] backing play failed:', e));
    } else {
      backingTrackEl.pause();
    }
    updateModePills();
    updateTransportIcon();
    return;
  }

  let activeElements = Object.values(audioElements).filter(ae => audioHasSrc(ae));

  if (isPlaying) {
    activeElements.forEach(ae => ae.pause());
    isPlaying = false;
    els.btnPlay.innerHTML = `<i data-lucide="play"></i>`;
    clearInterval(syncInterval);
    stopBeatingVisualizer();
    stopPlayheadSaverAndFlush();
    // Stop the seamless-loop BufferSources too. Pausing the MediaElement
    // alone wasn't enough — the BufferSources run on the AudioContext's
    // own clock and kept playing the loop until the user loaded a new
    // song. Now: hit Stop, LOOPER stops with it (and disengages so the
    // green pill UI also reflects the new state).
    try { stopLooperIfActive(); } catch (e) { console.warn('[stop] looper teardown failed:', e); }
    applyMixerVolumes();
    lucide.createIcons();
    return;
  }

  if (activeElements.length === 0) {
    // stopAudio() (called by engageDrumMachine) clears every audio element's
    // src. When the operator hits Play after a drum-machine session, we
    // need to reload the current song into the elements before starting.
    // loadSong with autoplay:true handles both rehydration and start.
    if (currentSong) {
      console.log('[togglePlayPause] sources empty after stop; reloading currentSong with autoplay');
      loadSong(currentSong, { autoplay: true });
      return;
    }
    console.warn('[togglePlayPause] no active audio elements; nothing to play');
    return;
  }

  const masterAe0 = activeElements[0];
  const isFreshStart = masterAe0.currentTime < 1.5;
  // + COUNT-IN: from the top, the song starts where its count-in begins (countStartFrom), not at 0:00.
  const countStart = isFreshStart && !isPlaying ? countStartEvent() : null;
  if (countStart && countStartFrom(countStart) > 1.5) performSectionSkip(Math.max(0, countStartFrom(countStart) - 0.06));

  // Count-in TRUE PRE-ROLL — aligned to the song's first detected onset.
  //
  // Old algorithm: 4 clicks ending at t=audio-start, audio starts on what
  // would be beat 5. That works ONLY when the audio file's downbeat is at
  // currentTime=0. Real songs start with a silent runup or an anacrusis,
  // so when the count finished, the players hit silence instead of the
  // downbeat -- and they stopped trusting the count-in.
  //
  // New algorithm: detect when the first real downbeat happens (via
  // getBeatOffsetSec(), which walks window.songOnsetTimes -- the same
  // onset table the visual click grid uses, so they always agree). Then
  // project the 4 count clicks BACKWARDS from that moment so beat-1 of
  // the song hits exactly where the count would call "five". Three cases:
  //
  //   firstDownbeat == 0      → audio waits 4 beats (original behavior)
  //   firstDownbeat <  4 beats → audio starts after a short pre-roll;
  //                              click 1 fires before audio.play()
  //   firstDownbeat ≥ 4 beats → audio starts NOW (intro silence covers
  //                              the count); the 4 clicks fire during
  //                              the intro and land right before downbeat.
  //
  // Section-aware: fires if either the legacy song-level automationCountIn
  // is set OR the first section has clickIn=true.
  const firstSectionClickIn = !!(automationSections && automationSections[0] && (automationSections[0].countIn || automationSections[0].clickIn));
  if ((automationCountIn || firstSectionClickIn) && isFreshStart && audioCtx && !countStart) {
    countInInProgress = true;
    els.btnPlay.innerHTML = `<i data-lucide="hash"></i>`;
    els.btnPlay.disabled = true;
    try {
      // COUNT-IN ANCHORS AT t=0 (Bill 2026-07-08: "play 4 clicks before
      // starting the song"). The old version anchored on the first
      // detected downbeat — with the grid now fitted to the DRUMS stem,
      // songs whose drums enter late (Sweet Home Alabama: ~8 s of guitar
      // intro) started their audio immediately and buried the 4 clicks
      // mid-intro. New contract: 4 clicks at the grid tempo, THEN the
      // song starts, with the first grid beat landing one beat after
      // click 4. Wait briefly for the beat grid so the tempo is right.
      if (!window.songBeatGrid) {
        const tWait0 = performance.now();
        while (!window.songBeatGrid && performance.now() - tWait0 < 3000) {
          await new Promise(r => setTimeout(r, 100));
        }
        console.log(`[count-in] waited ${(performance.now() - tWait0).toFixed(0)}ms for beat grid ` +
                    `(${window.songBeatGrid ? 'ready' : 'TIMED OUT — using practiceBpm'})`);
      }
      const g = (typeof getClickGrid === 'function') ? getClickGrid() : null;
      const beatSec = (g && g.period) || (60 / ((currentSong && currentSong.practiceBpm) || 120));
      // First grid beat at/after t=0 — usually a fraction of a beat in.
      const phase = (g && Array.isArray(g.beats) && g.beats.length) ? g.beats[0]
                  : ((g && g.phase >= 0) ? g.phase % beatSec : 0);
      const countDur      = 4 * beatSec;
      const preRollSec    = Math.max(0, countDur - phase);
      const audioStartCtx = audioCtx.currentTime + 0.04 + preRollSec;
      const firstDownbeatCtx = audioStartCtx + phase;

      console.log(`[count-in] beatSec=${beatSec.toFixed(3)}, phase=${phase.toFixed(3)}s, ` +
        `preRoll=${preRollSec.toFixed(3)}s, audio starts in ` +
        `${(audioStartCtx - audioCtx.currentTime).toFixed(3)}s`);

      // Clicks 1..4 land one beat apart, with click 4 exactly one beat
      // before the song's first downbeat. So the player counts
      // "1-2-3-4" and the song says "[1]" right on the next beat.
      for (let i = 1; i <= 4; i++) {
        const t = firstDownbeatCtx - i * beatSec;
        if (t < audioCtx.currentTime) continue;   // skip clicks already in the past
        try { fireClickAt(t, true); }
        catch (e) { console.warn('[count-in] fireClickAt failed:', e); }
      }
      let waitMs = (audioStartCtx - audioCtx.currentTime) * 1000;
      // Sanity-cap to 8 seconds (= 30 BPM × 4) so a NaN or runaway value
      // can't permanently freeze the UI. Anything under 30 BPM is unusual.
      waitMs = Math.max(0, Math.min(8000, isFinite(waitMs) ? waitMs : 0));
      await new Promise(r => setTimeout(r, waitMs));
    } catch (e) {
      console.warn('[count-in] pre-roll failed:', e);
    } finally {
      countInInProgress = false;
      els.btnPlay.disabled = false;
      lucide.createIcons();
    }
  }

  // Play-clip pre-roll. Bill: "If the clip is dropped at the beginning
  // of the visualizer, play the clip before starting the playback of
  // the backing track." Any play-clip event anchored at t <= 0.05
  // counts as a pre-roll: it fires in parallel with any other pre-roll
  // clips, the backing track waits for the longest to end, then plays
  // normally. Fired flag is set so the regular dispatcher doesn't
  // double-fire them once the playhead crosses t=0.
  if (isFreshStart && Array.isArray(automationEvents)) {
    const prerollClips = automationEvents.filter(e =>
      e && e.type === 'play-clip' && typeof e.t === 'number' && e.t <= 0.05);
    if (prerollClips.length) {
      countInInProgress = true;
      els.btnPlay.disabled = true;
      els.btnPlay.innerHTML = `<i data-lucide="hash"></i>`;
      try { initAudioCtx(); } catch (e) {}
      try {
        const promises = prerollClips.map(ev => new Promise(resolve => {
          ev.fired = true;
          const boostDb = Number(ev.boost) || 0;
          const boostGain = Math.pow(10, boostDb / 20);
          const a = new Audio('/api/audio/custom-loop/' + encodeURIComponent(ev.clip || ''));
          a.preload = 'auto';
          a.crossOrigin = 'anonymous';
          a.volume = 1.0;
          if (audioCtx && masterGainNode) {
            try {
              const src = audioCtx.createMediaElementSource(a);
              if (boostGain !== 1.0) {
                const g = audioCtx.createGain();
                g.gain.value = boostGain;
                src.connect(g).connect(masterGainNode);
              } else {
                src.connect(masterGainNode);
              }
            } catch (er) { console.warn('[preroll-clip] wire failed:', er); }
          }
          const done = () => { try { a.removeAttribute('src'); } catch(e) {} resolve(); };
          a.addEventListener('ended', done);
          a.addEventListener('error', done);
          a.play().catch(done);
          // Hard cap so a corrupt file doesn't hang the song forever.
          setTimeout(done, 60000);
        }));
        await Promise.all(promises);
      } catch (e) {
        console.warn('[preroll-clip] pre-roll failed:', e);
      } finally {
        countInInProgress = false;
        els.btnPlay.disabled = false;
        lucide.createIcons();
      }
    }
  }

  const masterTime = masterAe0.currentTime;
  // Bump play_count + last_played_at only when we're starting from the
  // beginning; pause+resume mid-song does NOT count (Bill 2026-07-10).
  maybeCountPlayFromBeginning(masterAe0);
  activeElements.forEach(ae => {
    ae.currentTime = masterTime;
    ae.play().catch(err => console.warn('[audio.play] rejected:', err, 'src=', ae.src));
  });
  isPlaying = true;
  els.btnPlay.innerHTML = `<i data-lucide="pause"></i>`;

  // A LOOPER armed while the transport was stopped engages now.
  if (sectionLooperActive && sectionLooperRange && !Object.keys(loopBufferSources || {}).length) {
    setLooperLabel(sectionLooperRange);
    setupSeamlessLoop(sectionLooperRange.startT, sectionLooperRange.endT).catch(err =>
      console.warn('[loop] seamless setup failed (will fall back to seek):', err)
    );
  }

  startSyncLoop();
  startBeatingVisualizer(currentSong.practiceBpm || 100);
  startPlayheadSaver();

  applyMixerVolumes();
  lucide.createIcons();
}

// ─── Drum Machine button ──────────────────────────────────────────
//
// Top-of-screen Drum / pattern chip is always live. On load we ask the
// server which file under DRUM_MACHINE/ to use for this song:
//   - explicit metadata.drum_pattern → that file (source='exact')
//   - else 110@<bpm> metronome series, nearest match (source='metronome-*')
// Click toggles between backing track and drum loop. While the drum loop
// is engaged the backing track is paused and the drum element plays on
// loop through a dedicated source -> master-gain chain so the mixer's
// master volume + the master mute behaviour still apply.
// Right-click opens an override picker with nearby 110@N patterns.
let drumMachineEl    = null;     // <audio> for the pattern, lazily created
let drumMachineSrc   = null;     // MediaElementSource feeding masterMerger
let drumMachineActive = false;
let drumMachineUrl   = null;     // currently-selected URL (set by refresh)
let drumMachineFile  = null;     // currently-selected filename
let drumMachineAlternates = [];  // alternates for the right-click menu

// DRUM MACHINE SONG CLOCK (Bill 2026-12-10). The pattern is a short loop that wraps every few seconds, so its own
// currentTime says nothing about where the song is. While the drum machine is the source this clock counts song time
// from the start (it runs while the loop plays, holds on pause, goes back to 0 on stop or ⏮). The timeline lane, the
// dispatcher that replays the Drums strip's saved fader and mute moves, the recording of new ones, ⏭ Skip and the
// scrubber all read it, in place of the stems' time. It counts in media time, so the speed and pitch knobs apply.
const drumClock = { pos: 0, t0: 0, running: false };
function drumClockSec() {
  if (!drumClock.running) return drumClock.pos;
  const rate = (drumMachineEl && drumMachineEl.playbackRate) || 1;
  return drumClock.pos + ((performance.now() - drumClock.t0) / 1000) * rate;
}
function drumClockPlay()  { if (drumClock.running) return; drumClock.t0 = performance.now(); drumClock.running = true; }
function drumClockPause() { if (!drumClock.running) return; drumClock.pos = drumClockSec(); drumClock.running = false; }
// Put the clock at `sec` (0 = the top) and make the saved events ahead of it fire again.
function drumClockSeek(sec) {
  const t = Math.max(0, +sec || 0);
  drumClock.pos = t; drumClock.t0 = performance.now();
  automationLastTime = t;
  automationEvents.forEach(e => { e.fired = e.t < t; });
  drumClockPaint(t);
  if (typeof renderAutomationLane === 'function') renderAutomationLane();
}
// The scrubber and the time readout follow the clock (the stems' sync loop does this when the stems play).
function drumClockPaint(t) {
  try {
    const dur = songDurationSec();
    if (dur > 0) {
      const vw = getViewWindow(dur);
      const pct = Math.max(0, Math.min(100, ((t - vw.s) / vw.span) * 100)) || 0;
      els.timeline.value = pct; els.timelineFill.style.width = `${pct}%`;
    }
    els.timeCurrent.textContent = formatTime(t);
  } catch (e) {}
}
setInterval(() => { if (drumMachineActive && drumClock.running) drumClockPaint(drumClockSec()); }, 100);
window.drumClockActive = () => !!drumMachineActive;
window.drumClockSec = drumClockSec;
window.drumClockSeek = drumClockSeek;

function ensureDrumMachineEl() {
  if (drumMachineEl) return drumMachineEl;
  drumMachineEl = new Audio();
  drumMachineEl.preload = 'auto';
  drumMachineEl.loop = true;
  drumMachineEl.crossOrigin = 'anonymous';
  drumMachineEl.addEventListener('play',  () => { drumClockPlay(); try { updateModePills(); updateTransportIcon(); } catch (e) {} });
  drumMachineEl.addEventListener('pause', () => { drumClockPause(); try { updateModePills(); updateTransportIcon(); } catch (e) {} });
  // Wire into the master bus AFTER the user gesture creates audioCtx.
  // wireDrumMachineIntoMaster is called from togglePlayPause's gesture
  // path AND from engageDrumMachine, whichever fires first.
  return drumMachineEl;
}

function wireDrumMachineIntoMaster() {
  if (!audioCtx || !masterGainNode || !drumMachineEl || drumMachineSrc) return;
  try {
    drumMachineSrc = audioCtx.createMediaElementSource(drumMachineEl);
    // Bill 2026-12-10: the drum machine plays THROUGH the Drums strip, the same input the song's drums stem uses, so the
    // strip's fader, M, S, Dark/Bright, boost and speaker routing steer it, and the strip's meter lights. The strip ends
    // in masterMerger → analyser → master, so the visualizer still reads the drum signal. The stems are stopped while the
    // drum machine is the source, so nothing doubles up. Without a Drums strip it falls back to the analyser as before.
    const strip = stripNodes && stripNodes.drums;
    if (strip && (strip.preFader || strip.stripGain)) drumMachineSrc.connect(strip.preFader || strip.stripGain);
    else if (analyserNode) drumMachineSrc.connect(analyserNode);
    else                   drumMachineSrc.connect(masterGainNode);
  } catch (e) { console.warn('[drum-machine] wireToMaster failed:', e); }
}

// Combined rate (master speed × pitch knobs) applied to the drum machine
// so SEMI/FINE/speed work on the drum loop the same way they work on
// stems. Called from setPlaybackSpeed AND applyPitchToShifter.
function applyRateToDrumMachine() {
  if (!drumMachineEl) return;
  try {
    const pitchRate = Math.pow(2, ((pitchSemis || 0) + (pitchCents || 0)/100) / 12);
    const rate = (playbackSpeed || 1) * pitchRate;
    drumMachineEl.preservesPitch = false;
    drumMachineEl.mozPreservesPitch = false;
    drumMachineEl.webkitPreservesPitch = false;
    drumMachineEl.playbackRate = rate;
  } catch (e) {}
}

async function refreshDrumMachinePick(drumPattern, bpm) {
  const q = new URLSearchParams();
  if (drumPattern) q.set('drum_pattern', drumPattern);
  if (bpm) q.set('bpm', String(bpm));
  let resp;
  try {
    resp = await fetch('/api/drum-machine/pick?' + q.toString()).then(r => r.json());
  } catch (e) {
    drumMachineUrl = null; drumMachineFile = null; drumMachineAlternates = [];
    updateDrumChipLabel(null, '?');
    return;
  }
  drumMachineUrl   = resp.url;
  drumMachineFile  = resp.file;
  drumMachineAlternates = resp.alternates || [];
  // Label: pattern name or fallback to the picked file stem
  // Label = the FILE we're actually going to play, not the requested name.
  // Tag tells the operator which kind of fallback (if any) happened:
  //   (none) = explicit exact match
  //   ≈      = closest pattern in the SAME song-BPM family (preferred fallback)
  //   ⏱      = exact metronome (110@bpm) match
  //   m≈     = closest metronome (110@N) — last resort before "any file"
  const fileLabel = (resp.file || '').replace(/\.m4a$/i, '');
  const tag = resp.source === 'exact'           ? ''
            : resp.source === 'family-near'     ? ' ≈'
            : resp.source === 'metronome-exact' ? ' ⏱'
            : resp.source === 'metronome-near'  ? ' m≈'
            : '';
  updateDrumChipLabel(fileLabel + tag);
  // If the drum machine is currently PLAYING, swap to the new file in
  // place. Checking `paused` matters: the old code checked only
  // drumMachineActive (engaged), so a pick refresh after the operator
  // STOPPED the drum machine silently restarted it and the drum pill
  // blinked green forever (Bill 2026-08-17). Engaged-but-stopped now
  // stays stopped; the new file is armed for the next play.
  if (drumMachineActive && drumMachineEl && drumMachineUrl) {
    const wasPlaying = !drumMachineEl.paused;
    drumMachineEl.src = drumMachineUrl;
    if (wasPlaying) drumMachineEl.play().catch(() => {});
  }
}

function updateDrumChipLabel(label, fallback) {
  const v = document.getElementById('active-drum-value');
  if (v) v.textContent = label || fallback || '--';
}

function engageDrumMachine() {
  if (drumMachineActive || !drumMachineUrl) return;
  if (typeof mplDrumsActive !== 'undefined' && mplDrumsActive) disengageMplDrums();
  initAudioCtx();
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  const el = ensureDrumMachineEl();
  wireDrumMachineIntoMaster();
  // FULL STOP of the backing track. Players asked for this at the gig:
  // when they call for "just the drum machine", the backing track shouldn't
  // be lurking paused -- it should be off. Pressing Play after disengaging
  // the drum machine starts the song fresh from the top (or last saved
  // playhead). This is intentional friction so a stem doesn't sneak back
  // in mid-rehearsal.
  if (isPlaying || Object.values(audioElements).some(audioHasSrc)) {
    stopAudio();
  }
  // The stems were just aborted DELIBERATELY (drum loop takes over). A
  // stem-buffering watchdog may still be armed from loadSong — cancel it
  // or it fires "zero loaded stems" and fails the whole song (Blowin' In
  // The Wind wedge, 2026-07-22).
  if (_bufferWatchCancel) { try { _bufferWatchCancel(); } catch (e) {} }
  try { if (els.buffering) els.buffering.style.display = 'none'; } catch (e) {}
  el.src = drumMachineUrl;
  el.currentTime = 0;
  drumMachineActive = true;
  drumClock.running = false; drumClock.pos = 0;      // the song clock starts at the top; the play event below starts it
  automationLastTime = 0; automationEvents.forEach(e => { e.fired = false; });
  el.play().catch(e => console.warn('[drum-machine] play failed:', e));
  // The waveform stays the SONG's (it used to switch to the pattern's few seconds): the timeline, the sections and the
  // saved Drums moves line up on song time, and the playhead follows the song clock.
  // Sync rate to current pitch/speed knobs immediately so the drum loop
  // doesn't start at 1.0x and then jump when the next knob change fires.
  try { applyRateToDrumMachine(); } catch (e) {}
  try { applyRateToBackingTrack(); } catch (e) {}
  // BPM-driven flash. The button gets a CSS var that the keyframes use
  // for animation-duration so the green pulse lands on every beat.
  // Fallback to 120 BPM when the song has no analyzed tempo.
  const pill = document.getElementById('active-meta-drum');
  if (pill) {
    const bpm = (currentSong && Number(currentSong.bpm)) || 120;
    const beat = Math.max(0.18, Math.min(1.5, 60 / bpm));
    pill.style.setProperty('--drum-beat', beat.toFixed(3) + 's');
    pill.classList.add('active');
  }
  const banner = document.getElementById('drum-machine-banner');
  if (banner) banner.classList.add('show');
  if (window.lucide) lucide.createIcons();
}

function disengageDrumMachine() {
  if (!drumMachineActive) return;
  try { drumMachineEl && drumMachineEl.pause(); } catch (e) {}
  if (drumMachineEl) drumMachineEl.currentTime = 0;
  drumMachineActive = false;
  drumClock.running = false; drumClock.pos = 0;
  refreshWaveformForSong(currentSong);   // back to the stems waveform
  const pill = document.getElementById('active-meta-drum');
  if (pill) pill.classList.remove('active');
  const banner = document.getElementById('drum-machine-banner');
  if (banner) banner.classList.remove('show');
  // Backing track stays STOPPED. The operator presses Play (or spacebar)
  // to start it again — explicit gesture, no surprise resume.
}

// ── Sync to GDrive (Bill 2026-12-28) ──────────────────────────────────────
// SAVE and every song-metadata edit land on this computer first and are queued for Google Drive. This
// button shows while anything is queued; pressing it writes the queued keys to Drive. Never automatic,
// and refused while a song is playing.
(function gdriveSyncButton() {
  const btn = document.getElementById('btn-gdrive-sync');
  if (!btn) return;
  const badge = document.getElementById('gdrive-sync-count');
  let queued = 0, busy = false;
  const playing = () => typeof isPlaying !== 'undefined' && !!isPlaying;
  function paint() {
    btn.hidden = queued === 0 && !busy;
    if (badge) badge.textContent = String(queued);
    btn.disabled = busy || playing();
    btn.title = busy ? 'Writing to Google Drive...'
      : playing() ? queued + ' saved item(s) (songs, setlists, gigs, grades, tags, drum votes) are queued for Google Drive. Syncing is off while a song is playing.'
      : 'Sync to GDrive: ' + queued + ' saved item(s) on this computer are not on Google Drive yet. Click to write them.';
  }
  async function refresh() {
    try { const j = await fetch('/api/config-sync/status', { cache: 'no-store' }).then(r => r.json()); queued = (j && j.queued) | 0; } catch (e) { return; }
    paint();
  }
  btn.addEventListener('click', async () => {
    if (playing() || busy) return;
    busy = true; paint();
    try {
      const r = await fetch('/api/config-sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playing: playing() }) });
      const j = await r.json().catch(() => ({}));
      if (typeof showToast === 'function') {
        if (r.status === 409) showToast(j.error || 'Not now.');
        else if (j.ok) showToast('Synced to Google Drive: ' + j.synced + ' item(s)');
        else showToast('Google Drive: ' + j.synced + ' synced, ' + ((j.failed || []).length) + ' failed (' + (((j.failed || [])[0] || {}).error || j.error || 'unknown') + '). Still queued: ' + j.queued);
      }
    } catch (e) { if (typeof showToast === 'function') showToast('Could not reach the server to sync.'); }
    busy = false;
    refresh();
  });
  window.gdriveSyncRefresh = refresh;
  setInterval(refresh, 10000);
  refresh();
})();

// ── WIFI pill (Bill 2026-07-04) ───────────────────────────────────────────
// Shows the Mac radio state; click toggles it via /api/system/wifi. Off at
// gigs: the portal is localhost + cache, XR18 control rides Ethernet.
(function wifiPill() {
  let known = null;
  async function refresh() {
    try {
      const j = await fetch('/api/system/wifi').then(r => r.json());
      if (!j || !j.ok) return;
      known = !!j.on;
      const st = document.getElementById('wifi-pill-state');
      const pill = document.getElementById('wifi-pill');
      if (st) st.textContent = known ? 'ON' : 'OFF';
      if (pill) {
        pill.style.outline = known ? '' : '2px solid #b3541e';
        pill.title = known
          ? 'Wi-Fi is ON. Click to turn it OFF for the gig (portal + XR18 Ethernet control keep working).'
          : 'Wi-Fi is OFF — gig mode. Click to turn it back ON.';
      }
    } catch (e) { /* server restarting; next tick heals */ }
  }
  document.addEventListener('click', async (e) => {
    const pill = e.target && e.target.closest ? e.target.closest('#wifi-pill') : null;
    if (!pill) return;
    e.preventDefault(); e.stopPropagation();
    const want = known === null ? false : !known;
    const st = document.getElementById('wifi-pill-state');
    if (st) st.textContent = '…';
    try {
      const j = await fetch('/api/system/wifi', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ on: want }),
      }).then(r => r.json());
      if (j && j.ok && typeof showToast === 'function') {
        showToast(want ? 'Wi-Fi radio ON' : 'Wi-Fi radio OFF — gig mode');
      }
    } catch (err) { console.warn('[wifi]', err); }
    setTimeout(refresh, 1200);
  });
  refresh();
  setInterval(refresh, 30000);
})();

// ── Playback-source mode plumbing (Bill 2026-07-04) ──────────────────────
// The transport controls the ACTIVE source; the 6 STEMS / DRUM / BACKING
// pills show which one that is (steady outline) and whether it's audibly
// playing (blinking outline).
function activeSourceEl() {
  if (drumMachineActive && drumMachineEl) return drumMachineEl;
  if (backingTrackActive && backingTrackEl) return backingTrackEl;
  return null;
}
function updateTransportIcon() {
  const el = activeSourceEl();
  const playing = el ? !el.paused : isPlaying;
  if (els && els.btnPlay) {
    els.btnPlay.innerHTML = playing ? `<i data-lucide="pause"></i>` : `<i data-lucide="play"></i>`;
    try { lucide.createIcons(); } catch (e) {}
  }
}
function updateModePills() {
  const mode = (typeof mplDrumsActive !== 'undefined' && mplDrumsActive) ? 'mpl'
             : drumMachineActive ? 'drum'
             : (jamMode && jamMode.kind === 'source') ? 'source'
             : backingTrackActive ? 'backing' : 'stems';
  const playing = {
    stems:   isPlaying,
    mpl:     isPlaying,     // MPL DRUMS: the silent stems are the clock, so "playing" is theirs
    drum:    !!(drumMachineEl && !drumMachineEl.paused),
    backing: !!(backingTrackEl && !backingTrackEl.paused),
    source:  !!(backingTrackEl && !backingTrackEl.paused),
  };
  const map = { stems: 'active-meta-stems', drum: 'active-meta-drum', backing: 'active-meta-backing',
                source: 'active-meta-source', mpl: 'active-meta-mpl' };
  for (const [m, id] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.classList.toggle('mode-active', m === mode);
    el.classList.toggle('mode-playing', m === mode && playing[m]);
  }
}
// Safety net: pill state self-heals even if an engage path forgets to call.
setInterval(() => { try { updateModePills(); } catch (e) {} }, 1000);
// 6 STEMS pill: explicit return to the six-stem mixer source. Bound by
// DELEGATION at the document level so it survives any re-render of the
// meta-pill row (a directly-bound listener was observed detached in the
// wild on 2026-07-04).
document.addEventListener('click', (e) => {
  const pill = e.target && e.target.closest ? e.target.closest('#active-meta-stems') : null;
  if (!pill) return;
  e.preventDefault(); e.stopPropagation();
  if (jamMode && jamMode.kind === 'source') { leaveSongSource(); return; }
  // MPL DRUMS (2026-11-17): the stems are loaded and silent — just bring them back.
  if (typeof mplDrumsActive !== 'undefined' && mplDrumsActive) { disengageMplDrums(); return; }
  try {
    if (drumMachineActive) disengageDrumMachine();
    if (backingTrackActive) disengageBackingTrack();
    // Update the LOCAL mode synchronously before loadSong below —
    // persistPlaybackMode only writes currentSong.playback_mode after its
    // PUT round-trip, and loadSong auto-engages the remembered mode, so
    // without this the drum machine re-engaged itself (2026-07-04 bug).
    if (currentSong) currentSong.playback_mode = 'stems';
    persistPlaybackMode('stems');
    // Rehydrate the stems (engaging drum/backing cleared their srcs) so
    // the next Play starts immediately instead of a surprise reload.
    if (currentSong && !Object.values(audioElements).some(audioHasSrc)) {
      loadSong(currentSong, { silentRestore: true });
    }
    updateModePills(); updateTransportIcon();
  } catch (err) { console.warn('[stems-pill]', err); }
});

// SOURCE pill (Bill 2026-11-01): play the song's original stereo
// (<folder>_SOURCE.m4a) instead of the stems — left on strip 1, right on
// strip 2, through the jam path. Nothing of the stem song plays: no stems,
// no automation, no looper, no drum machine. It starts where the stems
// were; clicking SOURCE (or 6 STEMS) again goes back to the stems at the
// same place.
function updateSourcePill() {
  const pill = document.getElementById('active-meta-source');
  if (!pill) return;
  const on = !!(jamMode && jamMode.kind === 'source');
  const can = on || !!(currentSong && currentSong.type === 'stems' && currentSong.folderName);
  pill.classList.toggle('disabled', !can);
  const v = document.getElementById('active-source-value');
  if (v) v.textContent = on ? 'ON' : 'SRC';
}
setInterval(() => { try { updateSourcePill(); } catch (e) {} }, 1000);
async function engageSongSource(song, opts) {
  const base = song && song.folderName;
  if (!base) return;
  if (typeof mplDrumsActive !== 'undefined' && mplDrumsActive) disengageMplDrums();
  const url = `/api/audio/song-source/${encodeURIComponent(base)}`;
  try {
    const r = await fetch(url, { method: 'HEAD' });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || /text\/html/.test(ct)) {
      showToast(r.status === 404
        ? `No original stereo for "${song.title}" yet — the _SOURCE.m4a backfill hasn't reached it.`
        : (/text\/html/.test(ct) ? 'The server is an older version — press ⟳ reset, then try SOURCE again.'
                                  : `Couldn't open the original stereo (${r.status}).`), 6000);
      return;
    }
  } catch (e) { showToast('Server not answering — SOURCE unavailable.'); return; }
  const live = Object.values(audioElements).find(audioHasSrc);
  const startAt = live ? (live.currentTime || 0) : 0;
  const wasPlaying = isPlaying;
  // Strips 1–2 carry SOURCE left/right; an input pick like D or B may have
  // muted them, so open them up (solos off too).
  setStemInputs(['vocals', 'drums']);
  await engageJam({ kind: 'source', song, id: base, file: `${base}_SOURCE.m4a`, srcUrl: url,
                    title: song.title || base, channel: song.artist || '', startAt,
                    duration: song.duration || null, autoplay: wasPlaying || !!(opts && opts.autoplay) });
}
function leaveSongSource() {
  if (!jamMode || jamMode.kind !== 'source') return;
  const song = jamMode.song;
  const at = backingTrackEl ? (backingTrackEl.currentTime || 0) : 0;
  const playing = !!(backingTrackEl && !backingTrackEl.paused);
  exitJam();
  if (song) loadSong(song, { autoplay: playing, resumeAt: at });
}
document.addEventListener('click', (e) => {
  const pill = e.target && e.target.closest ? e.target.closest('#active-meta-source') : null;
  if (!pill) return;
  e.preventDefault(); e.stopPropagation();
  if (jamMode && jamMode.kind === 'source') { leaveSongSource(); return; }
  if (pill.classList.contains('disabled')) return;
  engageSongSource(currentSong);
});

function toggleDrumMachine() {
  if (drumMachineActive) disengageDrumMachine();
  else engageDrumMachine();
  // Persist the resulting mode. If we're now on drum, save 'drum'; if
  // we just turned drum OFF, save 'stems' as the fallback (the operator
  // is back to the six-stem mix). Keeps drum_machine_default in sync
  // via the legacy call so any consumer of the old flag still works.
  persistPlaybackMode(drumMachineActive ? 'drum' : 'stems');
  persistDrumDefault(drumMachineActive);
}

// ═════════════════════════════════════════════════════════════════════
// BACKING-TRACK MODULE (task #127)
// A curator's pre-mixed stereo m4a plays IN PLACE OF the six-stem mix.
// Mirrors the drum-machine flow: mutually exclusive with stems (and
// with the drum machine), single audio element wired into masterMerger
// via a MediaElementSource, same pitch/speed rate control.
// ═════════════════════════════════════════════════════════════════════
let backingTrackEl       = null;
let backingTrackSrc      = null;
let backingTrackActive   = false;
let backingTrackUrl      = null;
let backingTrackFile     = null;

function ensureBackingTrackEl() {
  if (backingTrackEl) return backingTrackEl;
  backingTrackEl = new Audio();
  backingTrackEl.preload = 'auto';
  backingTrackEl.loop = false;      // one-shot; ends when song ends
  backingTrackEl.crossOrigin = 'anonymous';
  backingTrackEl.addEventListener('play',  () => { try { updateModePills(); updateTransportIcon(); } catch (e) {} });
  backingTrackEl.addEventListener('pause', () => { try { updateModePills(); updateTransportIcon(); } catch (e) {} });
  return backingTrackEl;
}
function wireBackingTrackIntoMaster() {
  if (!audioCtx || !masterGainNode || !backingTrackEl || backingTrackSrc) return;
  try {
    backingTrackSrc = audioCtx.createMediaElementSource(backingTrackEl);
    if (analyserNode) backingTrackSrc.connect(analyserNode);
    else              backingTrackSrc.connect(masterGainNode);
  } catch (e) { console.warn('[backing-track] wireToMaster failed:', e); }
}
function applyRateToBackingTrack() {
  if (!backingTrackEl) return;
  try {
    const pitchRate = Math.pow(2, ((pitchSemis || 0) + (pitchCents || 0)/100) / 12);
    const rate = (playbackSpeed || 1) * pitchRate;
    backingTrackEl.preservesPitch = false;
    backingTrackEl.mozPreservesPitch = false;
    backingTrackEl.webkitPreservesPitch = false;
    backingTrackEl.playbackRate = rate;
  } catch (e) {}
}
function updateBackingChipLabel(label) {
  const v = document.getElementById('active-backing-value');
  if (v) v.textContent = label || '--';
  const pill = document.getElementById('active-meta-backing');
  if (pill) pill.classList.toggle('disabled', !label);
}
// Waveform source router (Bill 2026-07-03): the visualizer shows whatever
// is actually SOUNDING. Stems songs feed per-stem URLs; when the backing
// track or the drum machine is engaged, their m4a takes over the display
// (both are mutually exclusive with the stems). Disengaging restores the
// stems waveform via the same helper.
function refreshWaveformForSong(song) {
  if (typeof window.setWaveformStems !== 'function') return;
  if (!song) song = currentSong;
  if (!song) return;
  window.songBpmHint = Number(song.practiceBpm || song.bpm) || null;
  if (song.type === 'm4a' && song.fileName) {
    window.setWaveformStems({ __m4a__: `/api/audio/m4a/${encodeURIComponent(song.fileName)}` });
  } else if (song.type === 'stems' && song.folderName && song.stems) {
    const sources = {};
    for (const ch of CHANNELS) {
      const fn = song.stems[ch];
      if (fn) sources[ch] = `/api/audio/stems/${song.folderName}/${fn}`;
    }
    if (Object.keys(sources).length) window.setWaveformStems(sources);
  }
}

async function refreshBackingTrackPick(songBase) {
  if (!songBase) {
    backingTrackUrl = null; backingTrackFile = null;
    updateBackingChipLabel(null);
    return;
  }
  try {
    const r = await fetch('/api/backing-tracks/pick/' + encodeURIComponent(songBase));
    if (!r.ok) {
      backingTrackUrl = null; backingTrackFile = null;
      updateBackingChipLabel(null);
      return;
    }
    const j = await r.json();
    backingTrackUrl  = j.url;
    backingTrackFile = j.file;
    // Trim the extension + long paths for a compact chip label.
    const shortLabel = (j.file || '').replace(/\.(m4a|mp3)$/i, '').slice(0, 24);
    updateBackingChipLabel(shortLabel);
    if (backingTrackActive && backingTrackEl && backingTrackUrl) {
      backingTrackEl.src = backingTrackUrl;
      backingTrackEl.play().catch(() => {});
    }
  } catch (e) {
    backingTrackUrl = null; backingTrackFile = null;
    updateBackingChipLabel(null);
  }
}
function engageBackingTrack() {
  if (backingTrackActive || !backingTrackUrl) return;
  if (typeof mplDrumsActive !== 'undefined' && mplDrumsActive) disengageMplDrums();
  // Mutually exclusive with the drum machine.
  if (drumMachineActive) disengageDrumMachine();
  initAudioCtx();
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  const el = ensureBackingTrackEl();
  wireBackingTrackIntoMaster();
  // The stereo backing is the WHOLE mix — stop the six stems so we don't
  // pile audio. Same pattern as engageDrumMachine.
  if (isPlaying || Object.values(audioElements).some(audioHasSrc)) {
    stopAudio();
  }
  // Same watchdog cancel as engageDrumMachine — deliberate stem abort.
  if (_bufferWatchCancel) { try { _bufferWatchCancel(); } catch (e) {} }
  try { if (els.buffering) els.buffering.style.display = 'none'; } catch (e) {}
  el.src = backingTrackUrl;
  el.currentTime = 0;
  el.play().catch(e => console.warn('[backing-track] play failed:', e));
  backingTrackActive = true;
  try { applyRateToBackingTrack(); } catch (e) {}
  // Show the backing track's waveform — it's now the only thing sounding.
  if (typeof window.setWaveformStems === 'function') {
    window.songBpmHint = Number(currentSong && currentSong.practiceBpm) || null;
    window.setWaveformStems({ __m4a__: backingTrackUrl });
  }
  const pill = document.getElementById('active-meta-backing');
  if (pill) pill.classList.add('active');
  if (window.lucide) lucide.createIcons();
}
function disengageBackingTrack() {
  if (!backingTrackActive) return;
  try { backingTrackEl && backingTrackEl.pause(); } catch (e) {}
  if (backingTrackEl) backingTrackEl.currentTime = 0;
  backingTrackActive = false;
  refreshWaveformForSong(currentSong);   // back to the stems waveform
  const pill = document.getElementById('active-meta-backing');
  if (pill) pill.classList.remove('active');
}
function toggleBackingTrack() {
  if (backingTrackActive) disengageBackingTrack();
  else if (backingTrackUrl) engageBackingTrack();
  // Persist. Backing engaged → 'backing'; backing disengaged → 'stems'
  // (drum is a separate opt-in; toggling backing off doesn't imply drum).
  persistPlaybackMode(backingTrackActive ? 'backing' : 'stems');
}
// Wire up the pill click.
(function bindBackingTrackPill() {
  const attach = () => {
    const pill = document.getElementById('active-meta-backing');
    if (!pill) { setTimeout(attach, 300); return; }
    pill.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!backingTrackUrl) return;   // no match for current song → no-op
      toggleBackingTrack();
    });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attach);
  } else {
    attach();
  }
})();

// ─── Per-song playback mode persistence (task #129) ───────────────────
// Remembers whether the operator last played this song via the six
// stems, the drum machine, or the pre-made backing track. Next time the
// song loads, that mode auto-engages so recall is one click (or zero).
// Mode is stored in metadata.json as playback_mode ∈ 'stems'|'drum'|'backing'.
// Backward compat: if playback_mode is unset but drum_machine_default is
// true, treat as 'drum' (the previous single-flag behavior).
function persistPlaybackMode(mode) {
  try {
    if (typeof currentSong === 'undefined' || !currentSong) return;
    const base = currentSong.folderName || currentSong.base;
    if (!base) return;
    fetch(`/api/song/${encodeURIComponent(base)}/playback-mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    }).then(r => r.json()).then(j => {
      if (j && j.ok) {
        currentSong.playback_mode = j.playback_mode;
        try {
          const m = (window.mergedLibrary || mergedLibrary || []).find(x => {
            const sv = x.variants && x.variants.find(v => v.type === 'stems');
            return sv && sv.folderName === base;
          });
          if (m) {
            m.playback_mode = j.playback_mode;
            const sv = m.variants && m.variants.find(v => v.type === 'stems');
            if (sv) sv.playback_mode = j.playback_mode;
          }
        } catch (e) {}
      }
    }).catch(() => {});
  } catch (e) {}
}
// PUT /api/song/:base/drum-default { drumDefault } and patch the in-memory
// library variant so a subsequent loadSong sees the new flag without a
// page reload.
function persistDrumDefault(flag) {
  try {
    if (typeof currentSong === 'undefined' || !currentSong) return;
    const base = currentSong.folderName || currentSong.base;
    if (!base) return;
    fetch(`/api/song/${encodeURIComponent(base)}/drum-default`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drumDefault: !!flag }),
    }).then(r => r.json()).then(j => {
      if (j && j.ok) {
        currentSong.drum_machine_default = j.drum_machine_default;
        try {
          const m = (window.mergedLibrary || mergedLibrary || []).find(x => {
            const sv = x.variants && x.variants.find(v => v.type === 'stems');
            return sv && sv.folderName === base;
          });
          if (m) {
            m.drum_machine_default = j.drum_machine_default;
            const sv = m.variants && m.variants.find(v => v.type === 'stems');
            if (sv) sv.drum_machine_default = j.drum_machine_default;
          }
        } catch (e) {}
      }
    }).catch(() => {});
  } catch (e) {}
}

// Right-click context menu: task #128 — now shows ALL drum patterns
// grouped by BPM family. Auto-matched pattern is highlighted at the top
// (marked "current"); every other family is browsable. No filtering —
// Bill can pick a totally different feel mid-rehearsal without
// remembering exact filenames.
let _drumCtxMenuEl = null;
let _drumGroupsCache = null;      // { families: [...], other: [...] }
async function fetchDrumGroups() {
  if (_drumGroupsCache) return _drumGroupsCache;
  try {
    const r = await fetch('/api/drum-machine/all-grouped');
    if (r.ok) _drumGroupsCache = await r.json();
  } catch (e) { /* fall through */ }
  return _drumGroupsCache;
}
async function showDrumContextMenu(x, y) {
  hideDrumContextMenu();
  const groups = await fetchDrumGroups();
  if (!groups || !groups.families || !groups.families.length) {
    // Fall back to the legacy alternates list if the new endpoint fails.
    if (!drumMachineAlternates || drumMachineAlternates.length === 0) return;
    return renderLegacyDrumMenu(x, y);
  }
  const menu = document.createElement('div');
  menu.className = 'drum-machine-menu';
  menu.style.left = `${x}px`;
  menu.style.top  = `${y}px`;
  // Header row surfaces the current pick so it's a one-click reset back
  // to the auto-match after browsing.
  const cur = drumMachineFile || '';
  const parts = [];
  parts.push(`<div class="drum-menu-header">Drum patterns — current: <b>${escapeHtml(cur.replace(/\.m4a$/i, '') || '(none)')}</b></div>`);
  for (const fam of groups.families) {
    parts.push(`<div class="drum-menu-family">${fam.label}</div>`);
    for (const p of fam.patterns) {
      const isCur = (p.filename === cur);
      parts.push(
        `<button class="drum-menu-item${isCur ? ' current' : ''}" data-file="${escapeHtml(p.filename)}">` +
        `<span class="drum-menu-item-label">${escapeHtml(p.label)}</span>` +
        (isCur ? '<span class="drum-menu-item-tag">current</span>' : '') +
        `</button>`
      );
    }
  }
  if (groups.other && groups.other.length) {
    parts.push(`<div class="drum-menu-family">Other</div>`);
    for (const p of groups.other) {
      const isCur = (p.filename === cur);
      parts.push(
        `<button class="drum-menu-item${isCur ? ' current' : ''}" data-file="${escapeHtml(p.filename)}">` +
        `<span class="drum-menu-item-label">${escapeHtml(p.label)}</span>` +
        `</button>`
      );
    }
  }
  menu.innerHTML = parts.join('');
  document.body.appendChild(menu);
  _drumCtxMenuEl = menu;
  // Scroll the current pick into view so Bill sees where he is.
  const curEl = menu.querySelector('.drum-menu-item.current');
  if (curEl && curEl.scrollIntoView) curEl.scrollIntoView({ block: 'center' });
  menu.querySelectorAll('.drum-menu-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.file;
      drumMachineFile = f;
      drumMachineUrl  = `/api/audio/drum-machine/${encodeURIComponent(f)}`;
      updateDrumChipLabel(f.replace(/\.m4a$/i, ''));
      if (drumMachineActive && drumMachineEl) {
        drumMachineEl.src = drumMachineUrl;
        drumMachineEl.play().catch(() => {});
      }
      hideDrumContextMenu();
    });
  });
  setTimeout(() => {
    document.addEventListener('click', hideDrumContextMenu, { once: true });
  }, 0);
}
// Fallback used only if /api/drum-machine/all-grouped errors out.
function renderLegacyDrumMenu(x, y) {
  const menu = document.createElement('div');
  menu.className = 'drum-machine-menu';
  menu.style.left = `${x}px`;
  menu.style.top  = `${y}px`;
  menu.innerHTML = drumMachineAlternates.map(f => {
    const isCurrent = (f === drumMachineFile);
    return `<button class="drum-menu-item${isCurrent ? ' current' : ''}" data-file="${f}">${escapeHtml(f.replace(/\.m4a$/i, ''))}</button>`;
  }).join('');
  document.body.appendChild(menu);
  _drumCtxMenuEl = menu;
  menu.querySelectorAll('.drum-menu-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.file;
      drumMachineFile = f;
      drumMachineUrl  = `/api/audio/drum-machine/${encodeURIComponent(f)}`;
      updateDrumChipLabel(f.replace(/\.m4a$/i, ''));
      if (drumMachineActive && drumMachineEl) {
        drumMachineEl.src = drumMachineUrl;
        drumMachineEl.play().catch(() => {});
      }
      hideDrumContextMenu();
    });
  });
  setTimeout(() => {
    document.addEventListener('click', hideDrumContextMenu, { once: true });
  }, 0);
}
function hideDrumContextMenu() {
  if (_drumCtxMenuEl) { _drumCtxMenuEl.remove(); _drumCtxMenuEl = null; }
}

// Wire the button once the DOM is up. Tolerant of multiple boot passes.
function setupDrumMachineButton() {
  const pill = document.getElementById('active-meta-drum');
  if (!pill || pill.dataset.drumWired === '1') return;
  pill.dataset.drumWired = '1';
  pill.style.cursor = 'pointer';
  pill.addEventListener('click', (e) => {
    e.preventDefault();
    toggleDrumMachine();
  });
  pill.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showDrumContextMenu(e.clientX, e.clientY);
  });
}

// ─── Clip Library: read-only browser ─────────────────────────────────
//
// As of 2026-06-21 the App no longer fetches clips from URLs or trims
// them. That work moved out to the standalone Clip Librarian (see
// clip_librarian/README.md at the simpleStem root). The App reads
// CUSTOM_LOOPS/ on demand via /api/custom-loops/list and surfaces the
// files here with audition + delete buttons. The Sampler panel
// (setupSamplerPanel below) handles per-song clip-as-action wiring.
function setupUrlLoopPanel() {
  const list = document.getElementById('custom-loops-list');
  if (!list) return;

  async function refreshCustomLoopsList() {
    let d;
    try { d = await fetch('/api/custom-loops/list').then(r => r.json()); }
    catch (e) { return; }
    // Tell the Sampler panel (and anything else listening) to refresh too.
    try { window.dispatchEvent(new Event('custom-loops-changed')); } catch (e) {}
    const loops = (d.loops || []).filter(l => !l.file.startsWith('raw_'));
    if (!loops.length) {
      list.innerHTML = '<li class="url-loop-empty">No clips yet. Curate some via the Clip Librarian (clip_librarian/README.md).</li>';
      return;
    }
    list.innerHTML = loops.map(l => `
      <li class="url-loop-row-item" data-file="${escapeHtml(l.file)}">
        <button class="url-loop-play" title="Audition"><i data-lucide="play"></i></button>
        <span class="url-loop-fname">${escapeHtml(l.file)}</span>
        <span class="url-loop-size">${(l.size / 1024).toFixed(0)} KB</span>
        <button class="url-loop-del" title="Delete this clip"><i data-lucide="trash-2"></i></button>
      </li>
    `).join('');
    if (window.lucide) lucide.createIcons();
    list.querySelectorAll('.url-loop-row-item').forEach(row => {
      const file = row.dataset.file;
      row.querySelector('.url-loop-play').addEventListener('click', (e) => {
        e.stopPropagation();
        playCustomLoop(file);
      });
      row.querySelector('.url-loop-del').addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete ${file}?`)) return;
        await fetch('/api/custom-loops/' + encodeURIComponent(file), { method: 'DELETE' });
        refreshCustomLoopsList();
      });
    });
  }

  function playCustomLoop(file) {
    if (window._customLoopAudio) {
      try { window._customLoopAudio.pause(); } catch (e) {}
    }
    const a = new Audio('/api/audio/custom-loop/' + encodeURIComponent(file));
    a.loop = false;
    a.volume = 0.85;
    a.play().catch(e => console.warn('[custom-loop] play failed:', e));
    window._customLoopAudio = a;
  }

  // Public for the Sampler panel: when a new clip lands externally
  // (Drive sync, manual drop), refresh both lists.
  window._refreshCustomLoopsList = refreshCustomLoopsList;

  refreshCustomLoopsList();
}

// ─── Sampler panel ─────────────────────────────────────────────────
//
// Lives in the Drum Loops tab next to the Loop Library. Lets the
// operator turn CUSTOM_LOOPS samples into items inside the currently-
// loaded song's ActionSequences. One song can have many sequences
// (e.g. "Political satire", "Crowd participation"). Each sequence
// holds 0+ items; an item is one sample with:
//   - anchor t (current playhead at time of add, or 0)
//   - kind: 'play-sample'
//   - spec: { loopFile, mode }
//   - trigger: 'auto' (fires when playhead crosses t) or 'manual'
//     (only fires when the operator presses the button at gig time)
//
// Real-time play UI (chips on the main visualizer, armed/disarmed
// toggles) will land in the next iteration. This panel is the
// OFFLINE prep surface.
function setupSamplerPanel() {
  const panel    = document.getElementById('sampler-panel');
  if (!panel) return;
  const targetEl = document.getElementById('sampler-target');
  const asPicker = document.getElementById('sampler-as-picker');
  const asNewBtn = document.getElementById('sampler-as-new');
  const asRenBtn = document.getElementById('sampler-as-rename');
  const asArmEl  = document.getElementById('sampler-as-armed');
  const sampList = document.getElementById('sampler-list');
  const itemsList= document.getElementById('sampler-items-list');

  // Local state. Loaded per song.
  let samplerSong = null;          // currentSong reference at time of load
  let actionSequences = [];        // [{id, label, armed, items: [...]}]
  let activeSeqIdx = -1;
  let saveTimer = null;

  function scheduleSave() {
    if (!samplerSong) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveActionSequences, 350);
  }

  async function saveActionSequences() {
    if (!samplerSong) return;
    const base = songBaseOf(samplerSong);
    if (!base) return;
    try {
      await fetch(`/api/song/${encodeURIComponent(base)}/action-sequences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionSequences }),
      });
    } catch (e) { console.warn('[sampler] save failed:', e); }
  }

  // Pull the song's actionSequences from the server. Creates a default
  // sequence if the song has none yet so the picker is never empty.
  async function loadForCurrentSong() {
    samplerSong = currentSong || null;
    if (!samplerSong) {
      targetEl.textContent = 'no song loaded';
      actionSequences = []; activeSeqIdx = -1;
      renderSeqPicker(); renderItems();
      return;
    }
    targetEl.textContent = (samplerSong.title || samplerSong.folderName || 'song');
    const base = songBaseOf(samplerSong);
    if (!base) return;
    try {
      const d = await fetch(`/api/song/${encodeURIComponent(base)}/action-sequences`).then(r => r.json());
      actionSequences = Array.isArray(d.actionSequences) ? d.actionSequences : [];
    } catch (e) {
      console.warn('[sampler] load failed:', e);
      actionSequences = [];
    }
    if (!actionSequences.length) {
      actionSequences.push({
        id: 'as_' + Date.now() + '_' + Math.random().toString(36).slice(2,6),
        label: 'Default',
        armed: true,
        items: [],
      });
    }
    activeSeqIdx = 0;
    renderSeqPicker(); renderItems();
  }

  function renderSeqPicker() {
    asPicker.innerHTML = actionSequences.map((s, i) =>
      `<option value="${i}">${escapeHtml(s.label || '(untitled)')}</option>`).join('');
    asPicker.value = String(activeSeqIdx);
    const cur = actionSequences[activeSeqIdx];
    asArmEl.checked = cur ? cur.armed !== false : true;
  }

  function renderItems() {
    if (!itemsList) return;
    const cur = actionSequences[activeSeqIdx];
    if (!cur || !cur.items.length) {
      itemsList.innerHTML = '<li class="empty-state">No items yet. Pick a sample on the left and hit + Add.</li>';
      return;
    }
    itemsList.innerHTML = cur.items.map((it, i) => {
      const tlabel = (typeof it.t === 'number') ? formatTime(it.t) : 'manual';
      const fname = (it.spec && it.spec.loopFile) || '?';
      return `
        <li class="sampler-item" data-i="${i}">
          <span class="sampler-item-t">${tlabel}</span>
          <span class="sampler-item-label">${escapeHtml(it.label || fname)}</span>
          <span class="sampler-item-file">${escapeHtml(fname)}</span>
          <span class="sampler-item-mode">${escapeHtml(it.spec && it.spec.mode || 'overlay')}</span>
          <span class="sampler-item-trigger">${it.trigger === 'manual' ? 'M' : 'A'}</span>
          <button class="sampler-item-del" title="Remove"><i data-lucide="x"></i></button>
        </li>
      `;
    }).join('');
    if (window.lucide) lucide.createIcons();
    itemsList.querySelectorAll('.sampler-item').forEach(li => {
      const i = Number(li.dataset.i);
      li.querySelector('.sampler-item-del').addEventListener('click', () => {
        cur.items.splice(i, 1);
        renderItems(); scheduleSave();
      });
    });
  }

  async function refreshSampleList() {
    let d;
    try { d = await fetch('/api/custom-loops/list').then(r => r.json()); }
    catch (e) { return; }
    const loops = (d.loops || []).filter(l => !l.file.startsWith('raw_'));
    if (!loops.length) {
      sampList.innerHTML = '<div class="empty-state">No samples yet. Snip one above.</div>';
      return;
    }
    sampList.innerHTML = loops.map(l => `
      <div class="sampler-row" data-file="${escapeHtml(l.file)}">
        <button class="sampler-play"  title="Audition"><i data-lucide="play"></i></button>
        <span class="sampler-fname">${escapeHtml(l.file.replace(/\.m4a$/i, ''))}</span>
        <button class="sampler-add"   title="Add to current sequence at playhead"><i data-lucide="plus"></i></button>
      </div>
    `).join('');
    if (window.lucide) lucide.createIcons();
    sampList.querySelectorAll('.sampler-row').forEach(row => {
      const file = row.dataset.file;
      row.querySelector('.sampler-play').addEventListener('click', () => auditionSample(file));
      row.querySelector('.sampler-add').addEventListener('click', () => addSampleToActiveSequence(file));
    });
  }

  function auditionSample(file) {
    if (window._samplerAuditionAudio) {
      try { window._samplerAuditionAudio.pause(); } catch (e) {}
    }
    const a = new Audio('/api/audio/custom-loop/' + encodeURIComponent(file));
    a.volume = 0.85;
    a.play().catch(e => console.warn('[sampler audition] play failed:', e));
    window._samplerAuditionAudio = a;
  }

  function addSampleToActiveSequence(file) {
    if (!samplerSong) { alert('Load a song first.'); return; }
    if (activeSeqIdx < 0 || !actionSequences[activeSeqIdx]) { alert('Pick or create an ActionSequence first.'); return; }
    const cur = actionSequences[activeSeqIdx];

    // Default anchor = current playhead in active audio elements (rounded
    // to 0.1s for readability). 0 if no song is playing yet.
    let t = 0;
    try {
      const ae = Object.values(audioElements).find(a => audioHasSrc(a));
      if (ae) t = Math.max(0, Math.round((ae.currentTime || 0) * 10) / 10);
    } catch (e) {}

    const label = prompt(`Label for "${file}" (e.g. "fake quote", optional)?`, '') || '';
    const trigger = confirm('Auto-fire when the playhead crosses this time?\nOK = auto, Cancel = manual button only') ? 'auto' : 'manual';

    cur.items.push({
      id: 'it_' + Date.now() + '_' + Math.random().toString(36).slice(2,6),
      t: trigger === 'auto' ? t : undefined,
      kind: 'play-sample',
      label: label.trim(),
      spec: { loopFile: file, mode: 'overlay' },
      trigger,
    });
    renderItems(); scheduleSave();
  }

  // Wire ActionSequence picker + add/rename + armed toggle
  asPicker.addEventListener('change', () => {
    activeSeqIdx = Number(asPicker.value);
    renderSeqPicker(); renderItems();
  });
  asNewBtn.addEventListener('click', () => {
    if (!samplerSong) { alert('Load a song first.'); return; }
    const label = prompt('Name for the new ActionSequence (e.g. "Political satire"):', '') || '';
    if (!label.trim()) return;
    actionSequences.push({
      id: 'as_' + Date.now() + '_' + Math.random().toString(36).slice(2,6),
      label: label.trim(),
      armed: true,
      items: [],
    });
    activeSeqIdx = actionSequences.length - 1;
    renderSeqPicker(); renderItems(); scheduleSave();
  });
  asRenBtn.addEventListener('click', () => {
    const cur = actionSequences[activeSeqIdx];
    if (!cur) return;
    const next = prompt('Rename ActionSequence:', cur.label || '');
    if (next === null) return;
    cur.label = next.trim() || cur.label;
    renderSeqPicker(); scheduleSave();
  });
  asArmEl.addEventListener('change', () => {
    const cur = actionSequences[activeSeqIdx];
    if (!cur) return;
    cur.armed = asArmEl.checked;
    scheduleSave();
  });

  // Hook song-load -> reload sequences. The drum-machine pill already
  // listens for song load via refreshDrumMachinePick; piggyback on a
  // simple observer: poll currentSong every 500ms and reload when its
  // id changes. Cheap and avoids wiring into the loadSong path.
  let lastSongId = null;
  setInterval(() => {
    const id = currentSong && currentSong.id;
    if (id !== lastSongId) {
      lastSongId = id;
      loadForCurrentSong();
    }
  }, 500);

  refreshSampleList();
  // Refresh the sample list when the snip panel saves a new file. The
  // snip panel calls refreshCustomLoopsList() after each save; mirror
  // that into this panel via a window-level event so both update.
  window.addEventListener('custom-loops-changed', refreshSampleList);
}

// Stop Audio
function stopAudio() {
  isPlaying = false;
  els.btnPlay.innerHTML = `<i data-lucide="play"></i>`;
  clearInterval(syncInterval);
  stopBeatingVisualizer();
  // Persist final playhead before audios get torn down + ;src cleared below.
  stopPlayheadSaverAndFlush();

  // Abort any in-flight loop/audio fetches so a slow Drive read doesn't
  // keep blocking the UI after Stop is pressed. See abortInFlightFetches
  // for what gets cancelled.
  abortInFlightFetches();

  // Stop the LOOPER's AudioBufferSources too (Bill 2026-11-06, Green-Eyed
  // Lady): they run on the AudioContext clock, so clearing the media
  // elements below leaves them looping forever — the tab had to be killed.
  try { stopLooperIfActive(); } catch (e) { console.warn('[stop] looper teardown failed:', e); }

  Object.values(audioElements).forEach(ae => {
    try {
      ae.pause();
      ae.currentTime = 0;
      // Clearing the src tears down any pending HTTP request the element
      // had open — the browser cancels rather than waits for Drive to
      // finish responding.
      ae.removeAttribute('src');
      ae.load();
    } catch (e) { /* ignore */ }
  });

  // Stop any combo-of-loops playback from the Loop Library sequence.
  stopCombo();
  if (drumLoopAudio) {
    try { drumLoopAudio.pause(); drumLoopAudio.removeAttribute('src'); drumLoopAudio.load(); }
    catch (e) {}
    drumLoopPlayingId = null;
  }

  els.timeline.value = 0;
  els.timelineFill.style.width = '0%';
  els.timeCurrent.textContent = '0:00';

  applyMixerVolumes();
  lucide.createIcons();
}

// AbortController shared by precache + cache-status fetches so a single
// Stop press can cancel everything Drive-bound that's still in flight.
let driveFetchAbort = new AbortController();
function abortInFlightFetches() {
  try { driveFetchAbort.abort(); } catch (e) {}
  driveFetchAbort = new AbortController();
}

// Click timeline to seek — drag scrubs WITHIN the current zoom window.
// At zoom=1 this is the whole song; at higher zoom, it's the magnified
// slice around the playhead. To seek outside the window, right-click on
// the canvas to reset zoom to 1x.
// Moving the playhead (click or drag on the visualizer, or the timeline slider) snaps to the nearest measure start;
// with Option held, to the nearest quarter note (beat) instead (Bill 2026-12-07). Shift or Control moves it exactly,
// where the pointer is (SETSTART needs a place the grid does not know yet). A time outside the beat grid, before its first
// beat or after its last, is left as it is, so 0:00 stays reachable; a song with no grid is not snapped.
const playheadMods = { alt: false, shift: false, ctrl: false };
['pointerdown', 'pointermove', 'mousedown', 'mousemove', 'keydown', 'keyup'].forEach(ev => document.addEventListener(ev, (e) => {
  playheadMods.alt = !!e.altKey; playheadMods.shift = !!e.shiftKey; playheadMods.ctrl = !!e.ctrlKey;
}, true));
function snapPlayheadTime(t, mods) {
  const m = mods || playheadMods;
  if (m.shift || m.ctrl || !Number.isFinite(t)) return t;
  const g = window.songBeatGrid;
  const grid = m.alt ? (g && Array.isArray(g.beats) && g.beats.length >= 2 ? g.beats : null) : songDownbeats();
  if (!grid || grid.length < 2 || t < grid[0] || t > grid[grid.length - 1]) return t;
  return Math.round(nearestIn(grid, t) * 1000) / 1000;
}
window.snapPlayheadTime = snapPlayheadTime;
function seekAudio(e) {
  let pct = parseFloat(e.target.value);
  if (drumMachineActive) {                              // the scrubber moves the drum machine's song clock
    const dur = songDurationSec();
    if (dur > 0) { const vw = getViewWindow(dur); drumClockSeek(snapPlayheadTime(vw.s + (pct / 100) * vw.span)); }
    return;
  }
  const activeElements = Object.values(audioElements).filter(ae => audioHasSrc(ae));
  if (activeElements.length === 0) return;

  const _vw = getViewWindow(activeElements[0].duration);
  let targetTime = _vw.s + (pct / 100) * _vw.span;
  const snapped = snapPlayheadTime(targetTime);
  if (snapped !== targetTime && _vw.span > 0) {              // the thumb goes to the measure / beat it snapped to
    targetTime = snapped;
    pct = ((snapped - _vw.s) / _vw.span) * 100;
    e.target.value = pct;
  }

  looperMoveTo(targetTime);
  activeElements.forEach(ae => {
    ae.currentTime = targetTime;
  });

  els.timeCurrent.textContent = formatTime(targetTime);
  els.timelineFill.style.width = `${pct}%`;
}

// Re-render the section bands / lane / candidate hints whenever the
// visualizer's zoom window changes. Without this hook, the canvas would
// update on every zoom but the bands would stay at the previous scale
// until the next save or song-load — exactly the bug Bill flagged.
window.addEventListener('viz-window-changed', () => {
  try { if (typeof renderAutomationLane === 'function') renderAutomationLane(); } catch (e) {}
});

// Skip past the current section to the next boundary on the yellow lane.
// CALLED BY the ⏩ chevron button. Two side effects, both intentional:
//   1) DROPS a 'skip-section' automation event at the current playhead
//      (persisted on Save, fires on subsequent playbacks of this song).
//   2) Performs the skip RIGHT NOW so the user sees what the action will do.
// If the playhead is in the LAST section (no boundary after it), the skip
// runs the song's natural end-of-song handler instead — which auto-saves
// and (if we're inside a setlist) advances to the next song.
// No-op when the song has zero sections at all (no boundaries means
// nothing to skip past).
function skipToNextSection() {
  const active = Object.values(audioElements).filter(ae => audioHasSrc(ae));
  if (!active.length && !drumMachineActive) return;
  const sections = (automationSections || []).slice().sort((a, b) => a.t - b.t);
  if (!sections.length) return;
  const now = drumMachineActive ? drumClockSec() : (active[0].currentTime || 0);
  const next = sections.find(s => s.t > now + 0.25);
  const target = next ? next.t : null;     // null = no boundary after now → end-of-song
  const label = next ? `skip → ${formatTime(target)}` : 'skip → end of song';
  // (1) Drop the persistent action at the playhead.
  if (typeof automationEvents !== 'undefined' && automationCurrentBase) {
    const ev = { t: Math.round(now * 1000) / 1000, type: 'skip-section', label };
    automationEvents.push(ev);
    automationEvents.sort((a, b) => a.t - b.t);
    markAutomationDirty();
  }
  // (2) Execute the effect now.
  if (target !== null) performSectionSkip(target);
  else endSongNow();
}

// Triggers the same code path the audio element's natural 'ended' event
// would — auto-saves the lane, stops audio, advances the setlist if we're
// inside one. Used by skip-section actions that fall past the last
// boundary so a "skip" recorded near the end of a song still moves the gig
// forward cleanly.
function endSongNow() {
  if (typeof handleMasterTrackEnded === 'function') {
    try { handleMasterTrackEnded(); } catch (e) { console.warn('[skip] endSongNow failed:', e); }
  }
}

// Shared seek-to-section-boundary primitive. Called both by the chevron
// button (immediate preview) and by fireAutomationEvent on playback when a
// 'skip-section' event fires from the lane. Keeps every consumer's timeline
// in lockstep and skips automation events whose t lies in the jumped-over
// window so they don't all fire at once on landing.
function performSectionSkip(targetSec) {
  if (drumMachineActive) { drumClockSeek(targetSec); return; }      // the drum machine's song clock jumps; the loop keeps going
  const active = Object.values(audioElements).filter(ae => audioHasSrc(ae));
  if (!active.length) return;
  looperMoveTo(targetSec);
  active.forEach(ae => { try { ae.currentTime = targetSec; } catch (e) {} });
  automationLastTime = targetSec;
  automationEvents.forEach(e => { e.fired = e.t < targetSec; });
  const dur = active[0].duration || 0;
  if (dur > 0) {
    const pct = (targetSec / dur) * 100;
    els.timeline.value = pct;
    els.timelineFill.style.width = `${pct}%`;
  }
  els.timeCurrent.textContent = formatTime(targetSec);
  if (typeof renderAutomationLane === 'function') renderAutomationLane();
}

// Playback Speed control
function setPlaybackSpeed(speed) {
  playbackSpeed = speed;
  if (els.speedDisplay) els.speedDisplay.textContent = `${speed.toFixed(2)}x`;
  if (els.speedDisplayMini) els.speedDisplayMini.textContent = `${speed.toFixed(2)}x`;

  applyStemRate();
  // Drum machine follows the same speed so tempo adjustments apply to it.
  try { applyRateToDrumMachine(); } catch (e) {}
  try { applyRateToBackingTrack(); } catch (e) {}
}

// Loop mode toggle
function toggleLooping() {
  isLooping = !isLooping;
  els.btnLoop.classList.toggle('active', isLooping);
}

// Mixer Math faders
// Master UNSOLO button: visible ONLY when at least one strip is soloed.
// Styled to match a pressed per-strip Solo button (same yellow palette
// as .solo-btn.active) so the operator sees it as part of the solo
// group. Clicking it drops every solo at once.
// SetAllFader: "The buttons should be highlighted when all controls are at its level. So when 50% is pressed, all faders are
// 50%, the button border colors green until the levels are adjusted, then the button is unbordered" (Bill 2026-12-03).
// Looked at five times a second, so a fader moved by hand, by the timeline, by a saved mix or by another song counts too.
// The faders are read as they show: the six strips, and the six kit pieces while the kit row is on the page.
function setAllFaderPaint() {
  const shown = CHANNELS.map(chan => { const f = document.getElementById(`fader-${chan}`); return f ? parseFloat(f.value) : NaN; })
    .concat((typeof kitFaderLevels === 'function' && kitFaderLevels()) || []).map(v => Math.round(v * 100));
  document.querySelectorAll('.all-levels-btn').forEach(b => b.classList.toggle('at-level', shown.length > 0 && shown.every(v => v === +b.dataset.pct)));
}
function updateClearAllSolosBtn() {
  const btn = document.getElementById('btn-clear-all-solos');
  if (!btn) return;
  const anyActive = (mixerState && mixerState.soloed && Object.values(mixerState.soloed).some(Boolean))
    || (typeof kitSoloing === 'function' && kitSoloing())      // a soloed drum kit piece is a solo too (kit-drums.js)
    || (window.lalalBank && window.lalalBank.soloing());       // and a soloed LALAL.AI stem of the lower bank (lalal-bank.js)
  btn.classList.toggle('idle', !anyActive);                     // always in the mixer header (Bill 2026-12-01), dim while nothing is soloed
  btn.title = 'Click to drop every solo at once';
  const um = document.getElementById('btn-clear-all-mutes');
  if (um) um.classList.toggle('idle', !(CHANNELS.some(c => mixerState.muted[c]) || (typeof kitMuted === 'function' && kitMuted()) || (window.lalalBank && window.lalalBank.muted())));
}

function applyMixerVolumes() {
  try { updateClearAllSolosBtn(); } catch (e) {}                // every mute and solo change comes through here: UNSOLO and UNMUTE follow
  // M4A playback uses the drums element as a single-track carrier — bypass
  // the multitrack mixer (mute/solo/faders) so leftover stems state can't
  // silence it. The mixer UI is hidden in M4A mode anyway.
  // Master volume is applied as a multiplier on every element's own volume.
  // This rides the same HTMLMediaElement.volume path the per-stem faders use
  // (which is proven to work), so the master control is reliable regardless of
  // Web Audio graph quirks. clamp to [0,1].
  const master = Math.max(0, Math.min(1, currentMasterVolume));

  const m4aMode = currentSong && currentSong.type === 'm4a';
  if (m4aMode) {
    Object.keys(audioElements).forEach(chan => {
      audioElements[chan].volume = (chan === 'drums') ? master : 0;
    });
    return;
  }

  // A soloed drum kit piece is a solo like a stem's: every stem that is not soloed is silent (kit-drums.js).
  const isSoloActive = Object.values(mixerState.soloed).some(Boolean) || (typeof kitSoloing === 'function' && kitSoloing()) || !!(window.lalalBank && window.lalalBank.soloing());

  Object.keys(audioElements).forEach(chan => {
    const ae = audioElements[chan];
    const strip = document.querySelector(`.${chan}-strip`);

    let targetVolume = mixerState.volumes[chan];

    if (mixerState.muted[chan]) {
      targetVolume = 0;
    } else if (isSoloActive && !mixerState.soloed[chan]) {
      targetVolume = 0;
    }

    // stripGain is the single source of truth for the audible level.
    // ae.volume is INTENTIONALLY left at its default 1.0 — Chrome
    // double-attenuates (applies element.volume AND any downstream
    // gain node) for captured MediaElement audio, so writing fader x
    // master to ae.volume here was making the normal-playback path
    // (fader x master)^2 quiet relative to the LOOPER's BufferSource
    // path (which doesn't go through ae). LOOPER then sounded amplified
    // even though it was just at the correct level.
    if (ae.volume !== 1) { try { ae.volume = 1; } catch (e) {} }
    // Per-strip boost multiplier: +5 dB ≈ 1.778x, +10 dB ≈ 3.162x. The
    // boost is applied on top of the fader x master product so engaging
    // a boost lifts the channel without changing fader position or the
    // recorded automation values.
    const boostDb = (mixerState.boost && mixerState.boost[chan]) || 0;
    const boostMul = boostDb ? Math.pow(10, boostDb / 20) : 1;
    if (stripNodes && stripNodes[chan] && stripNodes[chan].stripGain) {
      stripNodes[chan].stripGain.gain.value = targetVolume * master * boostMul;
    }

    if (strip) {
      if (targetVolume > 0 && isPlaying) {
        strip.classList.add('active-playing');
      } else {
        strip.classList.remove('active-playing');
      }
    }
  });
}

/* ==========================================
   VERSION / SELF-UPDATE
   Shows the running version; if a newer VERSION has synced to disk,
   reveals an Update button that restarts the Performer into it.
   ========================================== */
// ── Lyrics — two-mode workflow ───────────────────────────────────────────
// MODE 1 (PLACEMENT): no lyric-line actions on the timeline yet. Each
//   press of + Lyric drops the next cached line at the playhead. The
//   overlay (positioned over the stem mixer console) persistently shows
//   what was just placed so Bill can see his progress while tapping.
// MODE 2 (PLAYBACK):  lyric-line actions exist on the timeline. Press
//   toggles the playback overlay on/off. Each line auto-fades after
//   LYRIC_LINE_LIFETIME_MS so the screen doesn't drown in stacked lines.
//   Any click on the overlay also dismisses it (revealing the mixer).
// Right-click (or Shift / Cmd / Ctrl-click) on the button at any time
// re-opens the editor regardless of mode.
const LYRIC_TAP_BUNDLE_MS = 2000;
const LYRIC_LINE_LIFETIME_MS = 3500;   // each line auto-fades after ~3.5s
// Show each lyric-line N ms BEFORE the playhead crosses its action time
// so the singer has visual prep. Bill's tap-along records the moment the
// line is heard; without lead time the display lands too late to be
// useful. Visual placement on the lane stays at e.t (where Bill tapped) —
// only the FIRE TIME is advanced.
const LYRIC_LOOK_AHEAD_SEC = 1.0;
// localStorage key for the user's "show vs. hide lyrics overlay" preference.
// The flag persists across songs and sessions — once Bill hides the overlay,
// it stays hidden until he explicitly turns it back on. Rationale: when the
// band knows the songs, the overlay is just visual noise covering the mixer.
const LYRICS_PLAYBACK_OFF_KEY = 'simpleStem.lyricsPlaybackOff';
function loadLyricsPlaybackOffPref() {
  return true;   // default OFF until the song's own flag loads
}
// Per-song (2026-12-09): the overlay on/off flag is part of the song's saved mix (song-mix.js, `lyrics.show`), so SAVE
// stores it and the song comes up as it was left (missing = off). The unsaved dot lights when it changes. The old global
// localStorage key is no longer read or written.
let lyricsState = {
  fetching:     false,    // genius fetch in flight
  cachedLines:  [],       // flat array of next-to-drop lines for the song
  cursor:       0,        // index into cachedLines[]
  lastTapAt:    0,        // ms timestamp; used to decide replace vs append
  activeLines:  [],       // [{text, addedAt}] — what the overlay is showing
  playbackOff:  loadLyricsPlaybackOffPref(), // restored from localStorage
  placedStack:  [],       // [eventRef, ...] in tap order — backs Backspace undo
  placedCount:  0,        // monotonic — only ++ on tap, -- on Backspace undo
};
// CURSOR IS NOW SESSION-TRACKED (placedCount), no longer derived from
// the lyric-line count on the lane. Reason: Bill needs to be able to
// DELETE a placed lyric-line marker (Delete key, or the marker's × UI)
// without that line jumping back into the "next to place" queue. A
// derived cursor decrements on splice, which re-queues whatever line
// the user just intentionally removed — the opposite of what they want.
//
// Contract for placedCount:
//   - ++ on +Lyric tap (onLyricTap)
//   - -- on Backspace undo (undoLastLyricTap)
//   - reset to 0 on song load + on CLEAR
//   - all other splice paths (Delete key, marker × button) DO NOT touch it
//
// On song load we snap placedCount up to the existing lyric-line count
// so a half-tapped song reopens at the right cursor position.
function lyricsHasPlacedActions() {
  return Array.isArray(automationEvents) && automationEvents.some(e => e.type === 'lyric-line');
}
function lyricsCursor() {
  // Snap up to the on-disk count if it's somehow ahead of placedCount
  // (e.g. fresh page load before any reset path has run).
  let n = 0;
  if (Array.isArray(automationEvents)) {
    for (const e of automationEvents) if (e.type === 'lyric-line') n++;
  }
  return Math.max(lyricsState.placedCount || 0, n);
}
function lyricsAllPlaced() {
  return lyricsState.cachedLines.length > 0
      && lyricsCursor() >= lyricsState.cachedLines.length;
}

// Event-delegated lyric handler. Bound on the document so it can't be
// broken by anything that happens (or fails) earlier in the init chain.
// Both left-click and right-click are delegated; the right-click skips
// the tap and goes straight to the editor.
document.addEventListener('click', (e) => {
  if (!e.target || !e.target.closest) return;
  if (e.target.closest('#midi-btn-add-lyric')) {
    console.log('[lyric] delegated click hit (+ Lyric)');
    onLyricTap(e);
    return;
  }
  if (e.target.closest('#midi-btn-lyrics-auto')) {
    autoPlaceLyrics();
    return;
  }
  if (e.target.closest('#midi-btn-lyrics-clear')) {
    clearPlacedLyrics();
    return;
  }
  if (e.target.closest('#midi-btn-lyrics-show')) {
    console.log('[lyric] delegated click hit (Show/Hide)');
    lyricsState.playbackOff = !lyricsState.playbackOff;
    _renderLyricDisplay();
    return;
  }
}, false);
document.addEventListener('contextmenu', (e) => {
  const btn = e.target && e.target.closest && e.target.closest('#midi-btn-add-lyric');
  if (!btn) return;
  e.preventDefault();
  console.log('[lyric] delegated right-click hit');
  openLyricsModal('edit');
}, false);
console.log('[lyric] document-level delegation installed');

function setupLyrics() {
  // Tick that ages out lines on the playback overlay. Cheap enough to
  // run unconditionally; if no lines are alive the inner render no-ops.
  setInterval(_renderLyricDisplay, 250);
  // Backspace → undo the most recent lyric tap. Pops the placed event
  // off the stack, removes it from the lane, and rewinds the cursor by
  // one so the next + Lyric press re-drops that same line. Ignored
  // while focus is in an input/textarea so the editor's Backspace
  // continues to delete characters normally.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Backspace') return;
    const tag = (e.target && e.target.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (e.target && e.target.isContentEditable)) return;
    if (!currentSong || !automationCurrentBase) return;
    if (!lyricsState.placedStack.length) return;
    e.preventDefault();           // suppress the browser's "go back" gesture
    undoLastLyricTap();
  });
  if (els.lyricsModal) {
    els.lyricsModal.querySelectorAll('[data-close-lyrics-modal]').forEach(b =>
      b.addEventListener('click', closeLyricsModal));
    if (els.lyricsModalSave)  els.lyricsModalSave.addEventListener('click', onLyricsModalSave);
    if (els.lyricsModalPaste) els.lyricsModalPaste.addEventListener('input', _refreshLyricsLineCount);
    const sh = document.getElementById('lyrics-strip-headers');
    const sb = document.getElementById('lyrics-strip-blanks');
    if (sh) sh.addEventListener('click', stripLyricsHeaders);
    if (sb) sb.addEventListener('click', stripLyricsBlanks);
    console.log('[lyric] modal helpers wired');
  }
}

// Called from loadSong on every song change so the per-song tap cursor
// and active-line state resets. Also seeds cachedLines from the loaded
// song's metadata.json passthrough so we don't have to wait for a fetch
// on every tap of a song that's already enriched.
function refreshLyricsForNewSong() {
  lyricsState.cursor = 0;
  lyricsState.lastTapAt = 0;
  lyricsState.activeLines = [];
  // Honor the persisted Show/Hide preference across song loads. The user's
  // overlay choice is global ("I'm past the lyric-coaching phase"), not
  // per-song — so loading a new song should NOT reset it to visible.
  lyricsState.playbackOff = loadLyricsPlaybackOffPref();
  lyricsState.placedStack = [];
  lyricsState.cachedLines = _normalizeLyrics(currentSong && currentSong.lyrics);
  // Snap placedCount to whatever's already on disk for this song, so
  // a song reopened mid-tap resumes at the right line. Deletions after
  // this point are session-local and won't roll the counter back.
  let _placedNow = 0;
  if (Array.isArray(automationEvents)) {
    for (const e of automationEvents) if (e.type === 'lyric-line') _placedNow++;
  }
  lyricsState.placedCount = _placedNow;
  _renderLyricDisplay();
  // Background: if the library row didn't have lyrics, ask the server
  // to read metadata.json fresh. The library is sourced from CATALOG.json
  // which lags whenever lyrics get saved on the Performer, so we always
  // re-confirm against disk for the currently-loaded song. Fire-and-
  // forget; updates state when it lands.
  if (currentSong && currentSong.folderName && !(currentSong.lyrics && currentSong.lyrics.trim())) {
    fetch(`/api/song/${encodeURIComponent(currentSong.folderName)}/lyrics`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d || !d.lyrics) return;
        if (!currentSong || currentSong.folderName !== d.folderName && !currentSong.lyrics) {
          // Defensive: song may have changed during the fetch. Only apply
          // if the operator is still on the same song.
        }
        currentSong.lyrics = d.lyrics;
        currentSong.lyrics_chunks = d.lyrics_chunks;
        currentSong.lyrics_source = d.source || null;
        lyricsState.cachedLines = _normalizeLyrics(d.lyrics);
        _renderLyricDisplay();
        console.log('[lyric] prefetched lyrics from disk for', currentSong.folderName);
        // Now that cachedLines is populated, re-run the truncation-repair
        // pass on any lyric-line actions already loaded from disk. Catches
        // the race where loadAutomationForSong finished before the lyrics
        // prefetch did.
        if (Array.isArray(automationEvents) && automationEvents.length) {
          let healed = 0;
          for (const e of automationEvents) {
            if (e.type !== 'lyric-line' || !(e.text || '').trim()) continue;
            const prefix = e.text.replace(/[……]+$/, '').trim();
            if (prefix.length >= 60) continue;
            const match = lyricsState.cachedLines.find(line => line.startsWith(prefix));
            if (match && match.length > e.text.length) {
              e.text = match;
              healed++;
            }
          }
          if (healed > 0) {
            console.log(`[lyric] post-prefetch re-inflated ${healed} truncated action(s)`);
            renderAutomationLane();
            markAutomationDirty();
          }
        }
      })
      .catch(() => { /* network/404; silent */ });
  }
}

function _normalizeLyrics(text) {
  if (!text) return [];
  return text.split(/\r?\n/)
    .map(s => s.trim())
    .filter(s => s && !/^\[.*\]$/.test(s));  // strip blanks + [Verse 1] headers
}

// Main click handler — three states based on lyric data:
//   - No song / no cached lyrics → editor.
//   - Shift / Ctrl / Meta click   → always editor (re-edit existing).
//   - PLACEMENT MODE (no lyric-line actions exist yet) → drop next line
//     at the playhead. Operator can tap-along during playback or place
//     while paused; either works.
//   - PLAYBACK MODE  (lyric-line actions exist)        → toggle the
//     playback overlay on/off. The actions themselves fire automatically
//     on playback; the button just shows/hides the display.
async function onLyricTap(e) {
  console.log('[lyric] tap', {
    song: currentSong && currentSong.folderName,
    cachedLines: lyricsState.cachedLines.length,
    cursor: lyricsCursor(),
    mods: e ? { shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey } : null,
  });
  if (!currentSong) { alert('Load a song first.'); return; }
  // Modifier click → editor (re-edit existing lyrics without right-click).
  if (e && (e.shiftKey || e.ctrlKey || e.metaKey)) {
    openLyricsModal('edit');
    return;
  }
  // Self-heal: if the in-memory cache is empty but the song actually has
  // lyrics on disk (refresh between save + next tap, or initial library
  // load didn't include them yet), re-derive from currentSong.lyrics. If
  // that's empty too, fall back to the API as a last resort so the very
  // next click after Save Just Works.
  if (!lyricsState.cachedLines.length && currentSong.lyrics) {
    console.log('[lyric] self-heal: re-deriving cachedLines from currentSong.lyrics');
    lyricsState.cachedLines = _normalizeLyrics(currentSong.lyrics);
    lyricsState.cursor = 0;
  }
  if (!lyricsState.cachedLines.length) {
    // Read straight from metadata.json on disk. The library row may be
    // stale because CATALOG.json (the canonical index) hasn't been
    // rebuilt since the lyrics were saved — catalog.py runs daily on
    // the Librarian, so freshly-saved lyrics aren't in the catalog until
    // the next rebuild. The per-song endpoint bypasses that.
    try {
      const r = await fetch(`/api/song/${encodeURIComponent(currentSong.folderName)}/lyrics`, { cache: 'no-store' });
      if (r.ok) {
        const data = await r.json();
        if (data && data.lyrics) {
          console.log('[lyric] self-heal: pulled lyrics from disk');
          currentSong.lyrics = data.lyrics;
          currentSong.lyrics_chunks = data.lyrics_chunks;
          currentSong.lyrics_source = data.source || null;
          lyricsState.cachedLines = _normalizeLyrics(data.lyrics);
          lyricsState.cursor = 0;
        }
      }
    } catch (er) { console.warn('[lyric] self-heal /api/song/.../lyrics failed:', er); }
  }
  // Still empty after self-heal? → open the editor to curate.
  if (!lyricsState.cachedLines.length) {
    openLyricsModal('initial');
    return;
  }

  // + Lyric is ALWAYS placement now. Show/Hide is a separate button.
  // Past the last cached line → prompt to re-open the editor.
  // Use placedCount (monotonic) — Delete-key on a placed marker must
  // NOT shift the cursor backward.
  const cur = lyricsState.placedCount || 0;
  if (cur >= lyricsState.cachedLines.length) {
    // Nothing left to place — either the lyrics file returned 0 usable
    // lines (Wicked Game hit this: all-bracket / whitespace file) or every
    // line has already been dropped.
    //
    // If lyric-line events are ALREADY scattered on the visualizer, this
    // click is destructive: pressing Fetch Lyrics means the operator is
    // about to redo the pass. Confirm intent BEFORE opening the editor.
    //
    // IMPORTANT (Bill 2026-07-10): don't wipe anything yet. If the operator
    // cancels the editor after confirming here, the placed lyrics should
    // still be there — the wipe only happens in onLyricsModalSave when
    // new lyrics are actually committed. We just mark the intent with a
    // one-shot flag so the save path knows not to double-confirm.
    //
    // Bill 2026-11-27: with every line placed the button is greyed out and a
    // click only says so. Clear Lyrics takes the lines off; right-click (or a
    // modifier click, above) still opens the editor to change the text.
    if (lyricsState.cachedLines.length) {
      showToast('Every lyric line is placed. Clear Lyrics takes them off the timeline so you can place them again.');
      return;
    }
    openLyricsModal('initial');
    return;
  }
  const now = Date.now();
  const playhead = currentPlayheadSec();
  const mode = (now - lyricsState.lastTapAt) <= LYRIC_TAP_BUNDLE_MS ? 'append' : 'replace';
  // Read cachedLines[cur] BEFORE pushing — cur is derived from current
  // lyric-line count, and after push the next derived cursor will be
  // cur+1 automatically.
  const text = lyricsState.cachedLines[cur];
  const ev = {
    t: Math.round(playhead * 1000) / 1000,
    type: 'lyric-line',
    text,
    mode,
    label: text.length > 30 ? text.slice(0, 28) + '…' : text,
  };
  if (typeof automationEvents !== 'undefined') {
    automationEvents.push(ev);
    automationEvents.sort((a, b) => a.t - b.t);
    if (typeof renderAutomationLane === 'function') renderAutomationLane();
    if (typeof markAutomationDirty === 'function') markAutomationDirty();
  }
  // Record this tap on the undo stack so Backspace can pop the last
  // placement. Holds an event reference; if save runs between push and
  // pop the indexOf will fail (new objects) and undoLastLyricTap falls
  // back to text-match.
  lyricsState.placedStack.push(ev);
  lyricsState.placedCount = (lyricsState.placedCount || 0) + 1;
  // Live-fire so the operator sees the placement land in the overlay.
  try { fireAutomationEvent(ev); } catch (er) { console.warn('[lyric] live fire failed:', er); }
  lyricsState.lastTapAt = now;
}

// Clear Lyrics (Bill 2026-11-27): take every placed lyric line of this song off the
// timeline. The lyrics text stays, so the button goes back to Place Lyrics (n). Saved at
// once, like the wipe when new lyrics are loaded: an unsaved wipe would come back on reload.
async function clearPlacedLyrics() {
  const n = automationEvents.filter(e => e.type === 'lyric-line').length;
  if (!n) return;
  if (!confirm(`Remove the ${n} placed lyric line${n === 1 ? '' : 's'} from this song's timeline?\n\nThe lyrics text is kept, ready to be placed again.`)) return;
  automationEvents = automationEvents.filter(e => e.type !== 'lyric-line');
  lyricsState.placedCount = 0;
  lyricsState.placedStack = [];
  lyricsState.lastTapAt = 0;
  lyricsState.activeLines = [];
  markAutomationDirty();
  try { renderAutomationLane(); } catch (e) {}
  _renderLyricDisplay();
  if (automationCurrentBase) {
    try { await saveAutomationForSong(automationCurrentBase, automationEvents); }
    catch (er) { console.warn('[lyric] saving the cleared lyric lines failed:', er); showToast('Cleared on screen, but not saved: press SAVE.'); return; }
  }
  showToast(`Cleared ${n} placed lyric line${n === 1 ? '' : 's'}. Place Lyrics starts again from the first line.`);
}

// Auto Place (Bill 2026-12-07): the server times the song's lyric lines from its vocal stem, or its SOURCE
// when the stem is weak or missing (lyricplace.py --one, a background job we poll). The lines replace the placed
// ones on the timeline in memory only: SAVE is the only commit.
const lyricsAutoState = { busy: false, text: '' };
async function autoPlaceLyrics() {
  if (lyricsAutoState.busy) return;
  const base = automationCurrentBase;
  const lines = currentSong ? _normalizeLyrics(currentSong.lyrics) : [];
  if (!base || !lines.length) { showToast('This song has no lyrics text yet. Right-click Place Lyrics to paste them first.'); return; }
  const have = automationEvents.filter(e => e.type === 'lyric-line').length;
  if (have && !confirm(`Replace the ${have} lyric line${have === 1 ? '' : 's'} already placed with automatically placed ones?`)) return;
  const url = `/api/song/${encodeURIComponent(base)}/lyrics-autoplace`;
  const t0 = Date.now();
  lyricsAutoState.busy = true; lyricsAutoState.text = 'starting'; _refreshLyricButtonLabel();
  try {
    let r = await (await fetch(url, { method: 'POST' })).json();
    while (r.state === 'running' || r.state === 'none') {
      lyricsAutoState.text = r.progress || 'working'; _refreshLyricButtonLabel();
      await new Promise(ok => setTimeout(ok, 1500));
      if (Date.now() - t0 > 20 * 60 * 1000) throw new Error('it took longer than 20 minutes');
      r = await (await fetch(url)).json();
    }
    const res = r.result;
    if (!res || !res.ok) { showToast('Auto Place: ' + ((res && res.message) || 'no answer from the server')); return; }
    if (automationCurrentBase !== base) { showToast('Auto Place finished for the song you left. Run it again on this one.'); return; }
    const placed = res.lines.map(l => ({ t: l.t, type: 'lyric-line', text: l.text, mode: 'replace', label: l.label }));
    automationEvents = automationEvents.filter(e => e.type !== 'lyric-line').concat(placed);
    automationEvents.sort((a, b) => a.t - b.t);
    lyricsState.cachedLines = lines;
    lyricsState.placedCount = placed.length;
    lyricsState.placedStack = [];
    lyricsState.lastTapAt = 0;
    lyricsState.activeLines = [];
    markAutomationDirty();
    try { renderAutomationLane(); } catch (e) {}
    _renderLyricDisplay();
    const pct = Math.round(res.confidence * 100);
    showToast(`Auto placed ${placed.length} lyric line${placed.length === 1 ? '' : 's'} from the ${res.source === 'vocals' ? 'vocal stem' : 'SOURCE'} (${pct}% of lines timed by their own words${res.guessed ? `, ${res.guessed} guessed` : ''}).`
      + (res.confidence < 0.85 ? ' Lower than usual: check them by ear.' : '') + ' Press SAVE to keep them.');
  } catch (er) {
    console.warn('[lyric] auto place failed:', er);
    showToast('Auto Place failed: ' + (er && er.message ? er.message : er));
  } finally {
    lyricsAutoState.busy = false; _refreshLyricButtonLabel();
  }
}

// Undo the most recent lyric tap. Removes the event from the lane,
// decrements the cursor so the next + Lyric press re-drops that same
// line, and yanks the line from the active overlay if it's still alive.
// Bound to Backspace; ignored while focus is in an input/textarea/select.
function undoLastLyricTap() {
  if (!lyricsState.placedStack.length) {
    // No stack entry — fall back to "remove last lyric-line by t".
    // Covers the case where a save round-trip wiped the references.
    if (Array.isArray(automationEvents)) {
      let lastIdx = -1, lastT = -Infinity;
      for (let i = 0; i < automationEvents.length; i++) {
        const e = automationEvents[i];
        if (e.type === 'lyric-line' && e.t > lastT) { lastT = e.t; lastIdx = i; }
      }
      if (lastIdx < 0) return false;
      automationEvents.splice(lastIdx, 1);
      lyricsState.placedCount = Math.max(0, (lyricsState.placedCount || 0) - 1);
      lyricsState.lastTapAt = 0;
      if (typeof renderAutomationLane === 'function') renderAutomationLane();
      if (typeof markAutomationDirty === 'function') markAutomationDirty();
      _renderLyricDisplay();
      console.log('[lyric] undo (fallback): cursor now', lyricsCursor());
      return true;
    }
    return false;
  }
  const ev = lyricsState.placedStack.pop();
  // Remove the event from the lane. If the reference is stale (save
  // rebuilt automationEvents with new objects between push and pop),
  // match by t + text + mode instead. placedCount decrements here —
  // this IS the explicit "rewind" gesture.
  if (typeof automationEvents !== 'undefined') {
    let idx = automationEvents.indexOf(ev);
    if (idx < 0 && ev) {
      idx = automationEvents.findIndex(e =>
        e.type === 'lyric-line' &&
        Math.abs((e.t || 0) - (ev.t || 0)) < 0.005 &&
        (e.text || '') === (ev.text || '') &&
        (e.mode || '') === (ev.mode || ''));
    }
    if (idx >= 0) automationEvents.splice(idx, 1);
  }
  lyricsState.placedCount = Math.max(0, (lyricsState.placedCount || 0) - 1);
  // If the event's line is still showing on the overlay, pull it back.
  const text = (ev && ev.text) || '';
  if (text) {
    const i = lyricsState.activeLines.findIndex(l => l.text === text);
    if (i >= 0) lyricsState.activeLines.splice(i, 1);
  }
  // Allow the next tap to be treated as a fresh "replace" if Bill
  // pauses to undo and resume — don't accidentally append onto a
  // partially-undone block.
  lyricsState.lastTapAt = 0;
  if (typeof renderAutomationLane === 'function') renderAutomationLane();
  if (typeof markAutomationDirty === 'function') markAutomationDirty();
  _renderLyricDisplay();
  console.log('[lyric] undo: cursor now', lyricsCursor());
  return true;
}

// Lyric-line dispatcher — called from fireAutomationEvent when an event
// of type 'lyric-line' fires during playback (or from the live-fire on
// placement). Pushes the line onto activeLines with a timestamp; the
// render tick ages it out after LYRIC_LINE_LIFETIME_MS.
function fireLyricLine(e) {
  const text = e.text || '';
  // No-op for empty-text events (legacy L0 actions or any future regression
  // that strips text). The auto-fade after LYRIC_LINE_LIFETIME_MS handles
  // clearing — we don't want a corrupt event to silently wipe what's on
  // screen.
  if (!text.trim()) {
    console.log('[lyric] fire: skip (empty text — likely a stripped/legacy action)', { t: e.t });
    return;
  }
  console.log('[lyric] fire:', { t: e.t, mode: e.mode, text: text.slice(0, 40), playbackOff: lyricsState.playbackOff });
  const now = Date.now();
  if (e.mode === 'replace') {
    lyricsState.activeLines = [{ text, addedAt: now }];
  } else {
    lyricsState.activeLines.push({ text, addedAt: now });
  }
  _renderLyricDisplay();
  if (typeof mplLyricSpeak === 'function') mplLyricSpeak(text, e.mode);   // the vocal MPL button speaks the line
}

// Scrub-sync: called from the visualizer's seekAllAudioTo whenever the
// playhead is dragged / clicked. Reconstructs what the overlay would show
// AT that moment under normal playback and paints it, so the operator can
// see which lyric line lives at the position they're pointing at.
//
// Rules:
//   - Consider only lyric-line events with non-empty text and t <= target.
//   - The visible "burst" starts at the most-recent 'replace' event at or
//     before target. All 'append' events between that replace and target
//     are stacked on top, in order. (This mirrors fireLyricLine's behavior
//     during real playback.)
//   - If no replace exists before target, show the single latest append
//     alone. If no lyric event exists before target at all, clear.
//   - addedAt is set to now so the age-out timer in _renderLyricDisplay
//     gives the operator the full LYRIC_LINE_LIFETIME_MS to read it before
//     it fades — same as any freshly-fired line during playback.
function syncLyricsToPlayhead(t) {
  if (typeof mplLyricSpeakStop === 'function') mplLyricSpeakStop();   // a scrub: whatever was being spoken is behind us
  if (typeof automationEvents === 'undefined' || !Array.isArray(automationEvents)) return;
  const target = Number(t) || 0;
  const events = automationEvents
    .filter(e => e && e.type === 'lyric-line' && (e.text || '').trim() && Number(e.t) <= target)
    .sort((a, b) => Number(a.t) - Number(b.t));
  if (!events.length) {
    lyricsState.activeLines = [];
    _renderLyricDisplay();
    return;
  }
  let startIdx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].mode === 'replace') { startIdx = i; break; }
  }
  const burst = startIdx >= 0 ? events.slice(startIdx) : [events[events.length - 1]];
  const now = Date.now();
  lyricsState.activeLines = burst.map(e => ({ text: e.text, addedAt: now }));
  _renderLyricDisplay();
}
window.syncLyricsToPlayhead = syncLyricsToPlayhead;

// Keeps the + Lyric button label in sync with the current state:
//   no lyrics file              → "Fetch Lyrics"
//   lyrics file, no placements  → "+ Lyric"
//   lyrics file + placements    → "Show Lyrics" / "Hide Lyrics" toggle
// Called from _renderLyricDisplay so it auto-runs every 250ms tick AND
// on every state change without needing to remember to call it.
function _refreshLyricButtonLabel() {
  // + Lyric button — always placement mode; label shows remaining
  // cached-line count.
  const btn = document.getElementById('midi-btn-add-lyric');
  if (btn) {
    btn.classList.remove('mode-fetch', 'mode-place', 'mode-show', 'mode-done');
    // usable lines: the queue, or (before a click has built the queue) what the song's lyrics text holds
    const total = lyricsState.cachedLines.length || (currentSong ? _normalizeLyrics(currentSong.lyrics).length : 0);
    const remaining = Math.max(0, total - lyricsCursor());
    // Three states (Bill 2026-11-27): Fetch = the song has no lyrics, Place = lines are
    // waiting to be placed, greyed out = every line is on the lane already (Clear Lyrics,
    // the button beside it, takes them off again).
    let label, mode, title;
    if (!currentSong) {
      label = 'Place Lyrics'; mode = 'mode-place'; title = 'Load a song first.';
    } else if (!total) {
      label = 'Fetch Lyrics'; mode = 'mode-fetch';
      title = 'This song has no lyrics yet. Click to open the editor and paste them.';
    } else if (remaining === 0) {
      label = 'Lyrics Placed'; mode = 'mode-done';
      title = 'Every lyric line of this song is placed. Clear Lyrics takes them off the timeline so they can be placed again. Right-click to edit the lyrics text.';
    } else {
      label = `Place Lyrics (${remaining})`; mode = 'mode-place';
      title = 'Drop the next lyric line at the playhead. Tap multiple times within 2s to stack; tap after >2s to replace. Right-click to re-open the lyrics editor.';
    }
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.add(mode);
    if (btn.title !== title) btn.title = title;
    btn.setAttribute('aria-disabled', mode === 'mode-done' ? 'true' : 'false');
  }
  // Show/Hide Lyrics — separate button. Only visible when this song has
  // lyric actions placed (otherwise nothing to show). Label flips with
  // playbackOff state.
  const showBtn = document.getElementById('midi-btn-lyrics-show');
  if (showBtn) {
    const hasActions = lyricsHasPlacedActions();
    if (hasActions) {
      showBtn.style.display = '';
      showBtn.textContent = lyricsState.playbackOff ? 'Show Lyrics' : 'Hide Lyrics';
    } else {
      showBtn.style.display = 'none';
    }
  }
  const clearBtn = document.getElementById('midi-btn-lyrics-clear');
  if (clearBtn) clearBtn.style.display = lyricsHasPlacedActions() ? '' : 'none';
  const autoBtn = document.getElementById('midi-btn-lyrics-auto');
  if (autoBtn) {
    const hasText = !!(currentSong && _normalizeLyrics(currentSong.lyrics).length);
    autoBtn.style.display = hasText ? '' : 'none';
    const label = lyricsAutoState.busy ? `Placing: ${lyricsAutoState.text}` : 'Auto Place';
    if (autoBtn.textContent !== label) autoBtn.textContent = label;
    autoBtn.setAttribute('aria-disabled', lyricsAutoState.busy ? 'true' : 'false');
  }
}

// Build the overlay (if missing) and paint the current lyrics state.
// Called on every state change AND from a 250ms tick to handle the
// time-based fade. The overlay is positioned over the stem mixer
// console; in playback mode lines auto-fade, in placement mode the
// most-recently-placed line is shown without a fade until the next
// drop replaces or appends.
function _renderLyricDisplay() {
  _refreshLyricButtonLabel();
  const ov = _ensureLyricsDisplay();
  if (!ov) return;

  // Age out lines older than LIFETIME — but only when we're in PLAYBACK
  // mode (actions exist on the timeline). In placement mode the operator
  // is curating, so we keep the most recent block visible until the next
  // tap replaces it.
  const inPlayback = lyricsHasPlacedActions();
  if (inPlayback) {
    const cutoff = Date.now() - LYRIC_LINE_LIFETIME_MS;
    lyricsState.activeLines = lyricsState.activeLines.filter(l => l.addedAt >= cutoff);
  }

  // playbackOff (clicked or button-toggled) suppresses the overlay even
  // when there are active lines. In placement mode playbackOff has no
  // effect — the operator always wants to see what they just placed.
  const visible = lyricsState.activeLines.length > 0 && (!inPlayback || !lyricsState.playbackOff);

  if (!visible) { ov.style.display = 'none'; return; }
  const body = ov.querySelector('.lyrics-display-body');
  if (body) body.textContent = lyricsState.activeLines.map(l => l.text).join('\n');
  ov.classList.toggle('mode-playback', inPlayback);
  ov.classList.toggle('mode-placement', !inPlayback);
  ov.style.display = 'flex';
  _fitLyricsOverlay(ov);
}

// Bill 2026-10-23: the overlay must not cover the strips' lower controls.
// Stop it just above the highest visible +5 / +10 boost row so the boost
// buttons, M / S, and the output-number row stay exposed and clickable.
// Re-measured on every render (250 ms tick), so it tracks resizes and
// mixer collapse. No boost row found → full cover, as before.
function _fitLyricsOverlay(ov) {
  const mixer = ov.parentElement;
  const tops = mixer ? [...mixer.querySelectorAll('.pos-bottom-row')]
    .filter(r => r.offsetParent).map(r => r.getBoundingClientRect().top) : [];
  if (!tops.length) { ov.style.bottom = ''; return; }
  const exposed = mixer.getBoundingClientRect().bottom - Math.min(...tops) + 4;
  ov.style.bottom = Math.max(0, Math.round(exposed)) + 'px';
}

// Build (or return existing) overlay element absolutely-positioned over
// the stem mixer console. Self-injecting so it works regardless of
// static HTML state.
function _ensureLyricsDisplay() {
  let ov = document.getElementById('lyrics-overlay');
  if (ov && document.body.contains(ov)) return ov;
  const mixer = document.getElementById('mixer-container');
  if (!mixer) return null;
  // Make sure mixer-container can host an absolute child.
  if (getComputedStyle(mixer).position === 'static') mixer.style.position = 'relative';
  ov = document.createElement('div');
  ov.id = 'lyrics-overlay';
  ov.className = 'lyrics-overlay';
  ov.style.display = 'none';
  ov.innerHTML = `<div class="lyrics-display-body">—</div>`;
  // Click anywhere on the overlay during playback dismisses it. The
  // operator can re-show by pressing the + Lyric button again.
  ov.addEventListener('click', () => {
    if (lyricsHasPlacedActions()) {
      lyricsState.playbackOff = true;
      _renderLyricDisplay();
    }
  });
  mixer.appendChild(ov);
  return ov;
}

// ─── Lyrics editor modal (fetch / paste / curate) ────────────────────────
// Self-injecting: if the static HTML doesn't carry the modal markup
// (Drive sync lag, stale browser cache, etc.), we build it on first open
// and stash it in #lyrics-modal-mount. Subsequent opens reuse the same
// nodes. This removes the dependency on the static HTML being current —
// the moment app.js loads, the lyrics editor works.
function _ensureLyricsModal() {
  if (els.lyricsModal && document.body.contains(els.lyricsModal)) return els.lyricsModal;
  // Always inject (replacing any stale static markup) so the layout
  // updates as we ship. The legacy #lyrics-modal in index.html has been
  // removed; the only modal is the one this function paints.
  let m = document.getElementById('lyrics-modal');
  if (m) m.remove();   // wipe any prior version (re-inject keeps wiring fresh)
  console.log('[lyric] injecting lyrics-modal');
  const mount = document.createElement('div');
  mount.id = 'lyrics-modal-mount';
  mount.innerHTML = `
    <div id="lyrics-modal" class="midi-modal" style="display:none;">
      <div class="midi-modal-backdrop" data-close-lyrics-modal></div>
      <div class="midi-modal-card lyrics-modal-card-wide">
        <h3 id="lyrics-modal-title">Lyrics editor</h3>
        <div class="midi-modal-status" id="lyrics-modal-status"></div>
        <div class="lyrics-modal-grid">
          <!-- LEFT COLUMN: search + tools. Each button opens a NEW
               BROWSER WINDOW (popup features set) so the search result
               doesn't get lost in the operator's tab strip. -->
          <div class="lyrics-modal-left">
            <div class="lyrics-modal-section-label">Search the web</div>
            <button type="button" id="lyrics-search-google"   class="lyrics-search-btn lyrics-search-google"   title='Open google.com/search?q=lyrics <title> <artist> in a NEW WINDOW.'>Google</button>
            <button type="button" id="lyrics-search-ug"       class="lyrics-search-btn lyrics-search-ug"       title='Open Ultimate Guitar search for this song in a NEW WINDOW.'>Ultimate Guitar</button>
            <button type="button" id="lyrics-search-azlyrics" class="lyrics-search-btn lyrics-search-az"       title='Open AZLyrics search for this song in a NEW WINDOW.'>AZLyrics</button>
            <div class="lyrics-modal-section-label" style="margin-top:14px;">lyrics.txt on disk</div>
            <button type="button" id="lyrics-open-txt"        class="lyrics-search-btn lyrics-search-txt"      title="Create STEMS/<song>/lyrics.txt (empty if needed) and open it in TextEdit. Paste lyrics there, save, then click Reload from disk.">📝 Open lyrics.txt</button>
            <button type="button" id="lyrics-reload-txt"      class="lyrics-search-btn lyrics-search-reload"   title="Re-read lyrics.txt from disk into the textarea on the right.">Reload from disk</button>
            <!-- "Fetch from Genius" retired 2026-06-27 + DOM stub deleted 2026-06-28. -->
            <span id="lyrics-txt-status" style="opacity:0.7; font-size:11px;"></span>
          </div>
          <!-- RIGHT COLUMN: the textarea + counter + strip helpers. -->
          <div class="lyrics-modal-right">
            <label for="lyrics-modal-paste" style="font-size:12px; opacity:0.8;">Lyrics — one line per displayed line:</label>
            <textarea id="lyrics-modal-paste" placeholder="Paste lyrics here, or use Open lyrics.txt to curate in TextEdit. Each line you want displayed on screen goes on its own row."></textarea>
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:6px;">
              <span id="lyrics-modal-count" class="lyrics-line-count">0 displayable lines</span>
              <button type="button" id="lyrics-strip-headers" class="btn-secondary" title="Remove [Verse 1] / [Chorus] / [Bridge] header lines">Strip headers</button>
              <button type="button" id="lyrics-strip-blanks" class="btn-secondary" title="Collapse blank lines">Strip blanks</button>
            </div>
          </div>
        </div>
        <div class="midi-modal-buttons">
          <button id="lyrics-modal-cancel" class="btn-secondary" data-close-lyrics-modal>Cancel</button>
          <button id="lyrics-modal-save"   class="btn-primary">Save lyrics</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(mount);
  m = mount.querySelector('#lyrics-modal');
  els.lyricsModal         = m;
  els.lyricsModalPaste    = m.querySelector('#lyrics-modal-paste');
  els.lyricsModalStatus   = m.querySelector('#lyrics-modal-status');
  els.lyricsModalSave     = m.querySelector('#lyrics-modal-save');
  // Wire handlers — idempotent dataset guard so re-injection doesn't
  // double-bind. The handlers reference the (now valid) els references.
  // Re-injected every open, so wire fresh every time. Re-injection guard
  // not needed.
  m.querySelectorAll('[data-close-lyrics-modal]').forEach(b => b.addEventListener('click', closeLyricsModal));
  els.lyricsModalSave.addEventListener('click', onLyricsModalSave);
  els.lyricsModalPaste.addEventListener('input', _refreshLyricsLineCount);
  m.querySelector('#lyrics-strip-headers').addEventListener('click', stripLyricsHeaders);
  m.querySelector('#lyrics-strip-blanks').addEventListener('click', stripLyricsBlanks);
  const openTxt   = m.querySelector('#lyrics-open-txt');
  const reloadTxt = m.querySelector('#lyrics-reload-txt');
  if (openTxt)   openTxt.addEventListener('click', onLyricsOpenTxt);
  if (reloadTxt) reloadTxt.addEventListener('click', onLyricsReloadTxt);
  // Search buttons — each opens a NEW BROWSER WINDOW (popup features
  // force Chrome to open a window rather than a tab) at the right URL
  // for the currently-loaded song.
  const wireSearch = (id, urlBuilder) => {
    const b = m.querySelector('#' + id);
    if (!b) return;
    b.addEventListener('click', () => {
      const title  = (currentSong && currentSong.title)  || '';
      const artist = (currentSong && currentSong.artist) || '';
      const url = urlBuilder(title, artist);
      // popup=yes + width/height forces a separate window on Chrome.
      try { window.open(url, '_blank', 'popup=yes,width=1100,height=820,noopener'); }
      catch (e) { console.warn('[lyric] window.open blocked:', e); }
    });
  };
  wireSearch('lyrics-search-google', (t, a) =>
    `https://www.google.com/search?q=${encodeURIComponent(`lyrics ${t} ${a}`.trim())}`);
  wireSearch('lyrics-search-ug',     (t, a) =>
    `https://www.ultimate-guitar.com/search.php?search_type=title&value=${encodeURIComponent(`${t} ${a}`.trim())}`);
  wireSearch('lyrics-search-azlyrics', (t, a) =>
    `https://search.azlyrics.com/search.php?q=${encodeURIComponent(`${t} ${a}`.trim())}`);
  return m;
}

function openLyricsModal(mode = 'initial') {
  const modal = _ensureLyricsModal();
  if (!modal) { console.warn('[lyric] could not create modal'); return; }
  const songTitle = (currentSong && currentSong.title) || (currentSong && currentSong.folderName) || 'this song';
  const titleEl = modal.querySelector('#lyrics-modal-title');
  // Artist too (Bill 2026-11-02): several songs share a title (Heartbreaker).
  const songArtist = (currentSong && currentSong.artist) || '';
  if (titleEl) titleEl.textContent = `Lyrics editor — ${songTitle}${songArtist ? ` by ${songArtist}` : ''}`;
  const autoOnly = mode !== 'edit' && _isAutoLyrics(currentSong);
  els.lyricsModalPaste.value = autoOnly ? '' : ((currentSong && currentSong.lyrics) || '');
  if (autoOnly) {
    els.lyricsModalStatus.innerHTML = `Only old auto-fetched lyrics on file — they don't count. Use Google / Ultimate Guitar / AZLyrics on the left, then paste the lyrics here; <strong>Save</strong> replaces the old ones.`;
  } else if (mode === 'edit') {
    els.lyricsModalStatus.innerHTML = `Edit the lyrics file. One line per displayed line. <strong>Save</strong> overwrites. Use the Google / Ultimate Guitar / AZLyrics buttons on the left to open a search in a new window, then paste here. Right-click the + Lyric button to re-open this editor anytime.`;
  } else if (currentSong && currentSong.lyrics) {
    els.lyricsModalStatus.innerHTML = `Lyrics already cached. Edit + <strong>Save</strong> to overwrite, or close to start tapping along.`;
  } else {
    els.lyricsModalStatus.innerHTML = `No lyrics file yet. Use Google / Ultimate Guitar / AZLyrics on the left to open a search in a new window, then paste the result here (one line per displayed line).`;
  }
  // Wire the search links to point at THIS song's title + artist.
  // target=_blank opens each in a new tab so Bill can copy from there
  // and switch back to paste into the textarea below.
  //  - Google Lyrics: search query "Lyrics <title> <artist>"
  //  - Ultimate Chords: Ultimate Guitar's title-search endpoint
  const title  = (currentSong && currentSong.title)  || '';
  const artist = (currentSong && currentSong.artist) || '';
  const qGoogleLyrics = encodeURIComponent(`Lyrics ${title} ${artist}`.trim());
  const qUG           = encodeURIComponent(`${title} ${artist}`.trim());
  const linkGoogle = modal.querySelector('#lyrics-search-google-lyrics');
  const linkUG     = modal.querySelector('#lyrics-search-ultimate-chords');
  if (linkGoogle) linkGoogle.href = `https://www.google.com/search?q=${qGoogleLyrics}`;
  if (linkUG)     linkUG.href     = `https://www.ultimate-guitar.com/search.php?search_type=title&value=${qUG}`;
  modal.style.display = 'flex';
  _refreshLyricsLineCount();
  setTimeout(() => { try { els.lyricsModalPaste.focus(); } catch (e) {} }, 50);
}
function closeLyricsModal() {
  const m = els.lyricsModal || document.getElementById('lyrics-modal');
  if (m) m.style.display = 'none';
}

// Live counter — recomputes the displayed-line count as Bill types or
// pastes. Drops blank lines and [Verse 1] / [Chorus] headers, same
// rule used by the tap engine, so the count is honest.
function _refreshLyricsLineCount() {
  const count = _normalizeLyrics(els.lyricsModalPaste.value || '').length;
  const counter = document.getElementById('lyrics-modal-count');
  if (counter) {
    counter.textContent = `${count} displayable line${count === 1 ? '' : 's'}`;
    counter.classList.toggle('warn', count === 0);
  }
}

// Helpers a user can click while curating pasted lyrics.
function stripLyricsHeaders() {
  if (!els.lyricsModalPaste) return;
  els.lyricsModalPaste.value = els.lyricsModalPaste.value
    .split(/\r?\n/)
    .filter(l => !/^\s*\[[^\]]+\]\s*$/.test(l))
    .join('\n');
  _refreshLyricsLineCount();
}
function stripLyricsBlanks() {
  if (!els.lyricsModalPaste) return;
  els.lyricsModalPaste.value = els.lyricsModalPaste.value
    .split(/\r?\n/)
    .map(l => l.replace(/\s+$/, ''))
    .filter(l => l.trim())
    .join('\n');
  _refreshLyricsLineCount();
}
// "Open lyrics.txt + Google" — server creates STEMS/<base>/lyrics.txt
// (empty if needed), opens it in the default text editor via `open -t`,
// and returns the Google search URL which we open in a new tab. Bill
// pastes from Google into TextEdit, saves the file, then clicks
// "Reload from disk" to pull the new content back into the modal.
async function onLyricsOpenTxt() {
  const base = currentSong && currentSong.folderName;
  if (!base) return;
  const status = document.getElementById('lyrics-txt-status');
  if (status) status.textContent = 'opening lyrics.txt…';
  try {
    const r = await fetch(`/api/song/${encodeURIComponent(base)}/lyrics-file/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: (currentSong && currentSong.title) || '',
        artist: (currentSong && currentSong.artist) || '',
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (status) status.textContent = `error: ${data.error || r.statusText}`;
      return;
    }
    if (status) status.textContent = `opened: ${data.path}`;
    // (No longer auto-opens Google here — the dedicated Google button
    // in the left column handles that on demand.)
  } catch (e) {
    if (status) status.textContent = `failed: ${e.message}`;
  }
}

// "Reload from disk" — pull the latest lyrics.txt content into the
// modal's textarea. Used after Bill pastes + saves in TextEdit and
// wants to commit to simpleStem without re-typing.
async function onLyricsReloadTxt() {
  const base = currentSong && currentSong.folderName;
  if (!base) return;
  const status = document.getElementById('lyrics-txt-status');
  if (status) status.textContent = 'reading lyrics.txt…';
  try {
    const r = await fetch(`/api/song/${encodeURIComponent(base)}/lyrics-file`, { cache: 'no-store' });
    if (r.status === 404) {
      if (status) status.textContent = 'no lyrics.txt yet — click Open first.';
      return;
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok || typeof data.text !== 'string') {
      if (status) status.textContent = `error: ${(data && data.error) || r.statusText}`;
      return;
    }
    els.lyricsModalPaste.value = data.text;
    if (status) status.textContent = `loaded ${data.size} bytes from lyrics.txt`;
    _refreshLyricsLineCount();
  } catch (e) {
    if (status) status.textContent = `failed: ${e.message}`;
  }
}

// onLyricsModalFetch and its server endpoint /api/song/:base/fetch-lyrics
// were retired 2026-06-27 (lyrics auto-fetch off) and the DOM stub
// deleted 2026-06-28. Paste workflow is the only path now — left/middle
// search buttons open new windows, user pastes the result into the
// textarea, Save persists it to lyrics.txt + metadata.json.lyrics.
// ─── Fill-missing-lyrics workflow (Bill 2026-10-23) ─────────────────────
// Library button "Fill missing lyrics" walks every song with no pasted
// lyrics, A to Z: loads it and opens the lyrics editor. Save → next song.
// Skip → next song (asked again next run). Skip for all → marks
// metadata.json lyrics_skip so later runs leave it out. Cancel (or the
// backdrop) stops the run.
const lyricsBatch = { active: false, queue: [], index: 0, saved: 0, skipped: 0 };

// Old auto-fetched lyrics don't count as lyrics (only pasted ones do —
// lyrics_source 'manual' or a lyrics.txt). Unknown source = treat as real.
function _isAutoLyrics(song) {
  const src = song && song.lyrics_source;
  return !!(song && song.lyrics && String(song.lyrics).trim() && src && src !== 'manual' && src !== 'lyrics.txt');
}

function _lyricsBatchCandidates() {
  return (mergedLibrary || [])
    .map(m => m && m.variants && m.variants.find(v => v && v.type === 'stems'))
    .filter(v => v && v.folderName && !(v.lyrics && String(v.lyrics).trim()) && !v.lyrics_skip)
    .sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
}
async function startLyricsBatch() {
  if (lyricsBatch.active) return;
  // Ask the server which songs still need lyrics, from disk (2026-11-02):
  // the library list lags behind saves and Skip-for-all marks. Falls back
  // to the library list if the server can't answer.
  let queue = null;
  showToast('Checking which songs still need lyrics…', 2500);
  try {
    const r = await fetch('/api/lyrics/missing', { cache: 'no-store' });
    const j = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
    if (j && j.ok && Array.isArray(j.bases)) {
      const want = new Set(j.bases);
      queue = (mergedLibrary || [])
        .map(m => m && m.variants && m.variants.find(v => v && v.type === 'stems'))
        .filter(v => v && v.folderName && want.has(v.folderName))
        .sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    }
  } catch (e) {}
  if (!queue) queue = _lyricsBatchCandidates();
  if (!queue.length) { showToast('Every song already has lyrics (or is marked Skip for all).'); return; }
  if (!confirm(`${queue.length} song${queue.length === 1 ? ' has' : 's have'} no lyrics. Go through them now, A to Z?\n\n` +
      `Save — saves and moves to the next song\nSkip — moves on; it comes up again next time\n` +
      `Skip for all — marks the song so it never comes up again\nCancel — stops`)) return;
  Object.assign(lyricsBatch, { active: true, queue, index: 0, saved: 0, skipped: 0 });
  _lyricsBatchOpenCurrent();
}
async function _lyricsBatchOpenCurrent() {
  while (lyricsBatch.active && lyricsBatch.index < lyricsBatch.queue.length) {
    const song = lyricsBatch.queue[lyricsBatch.index];
    // The library list can lag behind disk (CATALOG.json), so confirm on
    // disk: pasted lyrics already there → move on without asking.
    try {
      const r = await fetch(`/api/song/${encodeURIComponent(song.folderName)}/lyrics`, { cache: 'no-store' });
      const d = r.ok ? await r.json() : null;
      if (d && d.lyrics && String(d.lyrics).trim() && (d.source === 'manual' || d.source === 'lyrics.txt')) {
        song.lyrics = d.lyrics;
        lyricsBatch.index++;
        continue;
      }
      // Old auto-fetched lyrics: hand them to the song up front, marked as
      // such, so the editor says so and Save doesn't call them "saved
      // lyrics" (Bill 2026-11-02: it said no lyrics, then "already has").
      if (d && d.lyrics) {
        song.lyrics = d.lyrics;
        song.lyrics_chunks = d.lyrics_chunks || null;
        song.lyrics_source = d.source || 'auto';
      }
    } catch (e) {}
    if (!lyricsBatch.active) return;
    try { loadSong(song, { silentRestore: true }); } catch (e) { console.warn('[lyrics-batch] load failed', e); }
    openLyricsModal('initial');
    _lyricsBatchDecorateModal();
    return;
  }
  stopLyricsBatch('done');
}
function _lyricsBatchDecorateModal() {
  const m = els.lyricsModal || document.getElementById('lyrics-modal');
  if (!m) return;
  const t = m.querySelector('#lyrics-modal-title');
  if (t) t.textContent += `  ·  ${lyricsBatch.index + 1} of ${lyricsBatch.queue.length}`;
  const row = m.querySelector('.midi-modal-buttons');
  const save = m.querySelector('#lyrics-modal-save');
  if (!row || !save) return;
  if (!row.querySelector('#lyrics-batch-skip')) {
    const mk = (id, label, title, fn) => {
      const b = document.createElement('button');
      b.id = id; b.type = 'button'; b.className = 'btn-secondary lyrics-batch-btn';
      b.textContent = label; b.title = title;
      b.addEventListener('click', fn);
      row.insertBefore(b, save);
    };
    mk('lyrics-batch-skip', 'Skip', 'Move to the next song without saving. This song comes up again next run.', () => lyricsBatchSkip(false));
    mk('lyrics-batch-skip-all', 'Skip for all', 'Mark this song (an instrumental, say) so future runs never ask again.', () => lyricsBatchSkip(true));
  }
  row.querySelectorAll('.lyrics-batch-btn').forEach(b => { b.style.display = ''; });
  save.textContent = 'Save & next';
}
async function lyricsBatchSkip(forAll) {
  if (!lyricsBatch.active) return;
  const song = lyricsBatch.queue[lyricsBatch.index];
  if (forAll && song) {
    try {
      const r = await fetch(`/api/song/${encodeURIComponent(song.folderName)}/lyrics-skip`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skip: true }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      song.lyrics_skip = true;
    } catch (e) {
      showToast(`Couldn't mark "${song.title}" Skip for all: ${e.message}`);
      return;
    }
  }
  lyricsBatch.skipped++;
  lyricsBatchAdvance();
}
function lyricsBatchAdvance() {
  if (!lyricsBatch.active) return;
  lyricsBatch.index++;
  closeLyricsModal();
  _lyricsBatchOpenCurrent();
}
function stopLyricsBatch(why) {
  if (!lyricsBatch.active) return;
  lyricsBatch.active = false;
  closeLyricsModal();
  document.querySelectorAll('.lyrics-batch-btn').forEach(b => { b.style.display = 'none'; });
  const save = document.getElementById('lyrics-modal-save');
  if (save) save.textContent = 'Save lyrics';
  const { saved, skipped } = lyricsBatch;
  const left = Math.max(0, lyricsBatch.queue.length - lyricsBatch.index);
  showToast(why === 'done'
    ? `Lyrics pass done — ${saved} saved, ${skipped} skipped.`
    : `Lyrics pass stopped — ${saved} saved, ${skipped} skipped, ${left} still to do.`, 6000);
  try { if (typeof renderLibrary === 'function') renderLibrary(); } catch (e) {}
}
// Start button + Cancel/backdrop, by delegation so they survive re-renders
// and the modal's re-injection.
document.addEventListener('click', (e) => {
  const t = e.target;
  if (!t || !t.closest) return;
  if (t.closest('#lfb-fill-lyrics')) { e.preventDefault(); startLyricsBatch(); return; }
  if (lyricsBatch.active && t.closest('[data-close-lyrics-modal]')) stopLyricsBatch('cancelled');
}, true);

async function onLyricsModalSave() {
  const base = currentSong && currentSong.folderName;
  if (!base) return;
  const text = (els.lyricsModalPaste.value || '').trim();
  if (!text) { alert('Paste lyrics first or hit Fetch.'); return; }
  // Saving new lyrics is a REPLACE operation: it overwrites the saved
  // lyrics AND wipes every placed lyric-line action so the operator can
  // re-place. If the song already has lyrics, verify the intent first
  // (Bill 2026-07-10 — a full placement pass is real work; never destroy
  // one without asking).
  const placedNow = (Array.isArray(automationEvents) ? automationEvents : [])
    .filter(e => e.type === 'lyric-line').length;
  const hadLyrics = !!(currentSong.lyrics && String(currentSong.lyrics).trim()) && !_isAutoLyrics(currentSong);
  if (hadLyrics || placedNow) {
    const parts = [];
    if (hadLyrics) parts.push('saved lyrics');
    if (placedNow) parts.push(`${placedNow} lyric line${placedNow === 1 ? '' : 's'} placed on the timeline`);
    if (!confirm(`This song already has ${parts.join(' and ')}.\n\nReplace with the pasted lyrics? The placed lyric lines will be cleared so you can re-place them.`)) return;
  }
  els.lyricsModalSave.disabled = true;
  try {
    // Save BOTH to metadata.json (existing path, populates lyrics_chunks)
    // AND to lyrics.txt (operator-curated source of truth). Failures on
    // either are surfaced but the other still attempts to land.
    fetch(`/api/song/${encodeURIComponent(base)}/lyrics-file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    }).catch(e => console.warn('[lyric] lyrics-file save failed:', e));
    const r = await fetch(`/api/song/${encodeURIComponent(base)}/lyrics`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lyrics: text }),
    });
    const data = await r.json().catch(() => ({}));
    console.log('[lyric] save response', { ok: r.ok, status: r.status, lyrics_len: (data.lyrics || '').length, chunkCount: data.chunkCount });
    if (!r.ok) { alert(`Save failed: ${data.error || r.statusText}`); return; }
    // Use the response lyrics if the server returned them; otherwise fall
    // back to what we just pasted (so a server-side response shape change
    // can't silently empty cachedLines).
    const persisted = (data && data.lyrics) || text;
    currentSong.lyrics = persisted;
    currentSong.lyrics_source = 'manual';
    currentSong.lyrics_chunks = data.lyrics_chunks || null;
    lyricsState.cachedLines = _normalizeLyrics(persisted);
    lyricsState.cursor = 0;
    console.log('[lyric] cachedLines populated:', lyricsState.cachedLines.length, 'lines');
    // Loading lyrics is a REPLACE operation (Bill 2026-07-07): the operator
    // is about to re-place lines across the song, and placements from an
    // earlier pass would double up on screen. Wipe them now — INCLUDING the
    // session placement counters. lyricsCursor() is max(placedCount,
    // on-disk events), so leaving placedCount alone after a completed pass
    // made "remaining" stick at 0 and locked the button in Fetch mode
    // (Bill's 2026-07-08 bug: second fetch couldn't place).
    const stale = automationEvents.filter(e => e.type === 'lyric-line').length;
    if (stale) {
      automationEvents = automationEvents.filter(e => e.type !== 'lyric-line');
      markAutomationDirty();
      try { renderAutomationLane(); } catch (e) {}
      // Persist the wipe now. The operator just CONFIRMED the replace, and
      // with the song-end auto-save retired an unsaved in-memory wipe would
      // resurrect the stale placements (tied to the OLD lyrics) on the next
      // load. Other unsaved actions ride along — acceptable for a confirmed
      // destructive op; the alternative is stale-lyric zombies.
      if (automationCurrentBase) {
        try { await saveAutomationForSong(automationCurrentBase, automationEvents); }
        catch (er) { console.warn('[lyric] persisting lyric-line wipe failed:', er); }
      }
      showToast(`Cleared ${stale} previously placed lyric line${stale === 1 ? '' : 's'} — fresh placement pass`);
      console.log('[lyric] replace-mode: cleared', stale, 'placed lyric-line actions');
    }
    lyricsState.placedCount = 0;
    lyricsState.placedStack = [];
    lyricsState.lastTapAt = 0;
    lyricsState.activeLines = [];
    if (typeof _renderLyricDisplay === 'function') _renderLyricDisplay();
    closeLyricsModal();
    if (lyricsBatch.active) { lyricsBatch.saved++; lyricsBatchAdvance(); }
  } finally {
    els.lyricsModalSave.disabled = false;
  }
}

// (currentPlayheadSec exists elsewhere in this file; lyric tap uses it.)

function setupVersionWatch() {
  if (els.btnUpdate) els.btnUpdate.addEventListener('click', applyUpdate);
  if (els.btnRestart) els.btnRestart.addEventListener('click', restartBackend);
  checkVersion();
  setInterval(checkVersion, 30000);   // poll every 30s
}

// Manual restart — same dispatch path as applyUpdate() but no version-staged
// guard. The server spawns `performer.sh restart` detached, so this process
// goes down, the script kills the runner + the server, then starts both back
// up. We poll /api/version until the new process answers, then reload. The
// button is a circle icon (top header, next to Gig Mode); we spin the icon
// via .is-restarting and disable the button while in flight.
async function restartBackend() {
  if (!confirm('Restart the backend (performer.sh restart)? Playback will stop briefly.')) return;
  if (els.btnRestart) { els.btnRestart.disabled = true; els.btnRestart.classList.add('is-restarting'); els.btnRestart.title = 'Restarting…'; }
  // Per Bill's bug report: "Restart didn't unstick it — it likely just
  // re-pings the dead server." The fix is to ALSO tear down the local
  // worker state, so when the new server comes up the prefetcher rebuilds
  // from a clean slate instead of carrying stale blob URLs / in-flight
  // promises that point at the dead process. Stop any in-flight playback
  // so the next song-click can't re-use a half-loaded element.
  try { stopAudio(); } catch (e) {}
  try { resetStemCache(); } catch (e) {}
  showToast('Restarting backend… cache reset, worker respawning.', 4000);
  try { await fetch('/api/restart', { method: 'POST' }); }
  catch (e) { /* server is dying — expected */ }
  let tries = 0;
  const poll = setInterval(async () => {
    tries++;
    try {
      const r = await fetch('/api/version', { cache: 'no-store' });
      if (r.ok) { clearInterval(poll); location.reload(); return; }
    } catch (e) { /* still down */ }
    if (els.btnRestart) els.btnRestart.title = `Restarting… ${tries}s`;
    if (tries > 60) {
      clearInterval(poll);
      if (els.btnRestart) {
        els.btnRestart.disabled = false;
        els.btnRestart.classList.remove('is-restarting');
        els.btnRestart.title = 'Restart timed out — click to try again';
      }
    }
  }, 1000);
}

// ── Tab title + "first and only" marker (Bill 2026-11-05) ─────────────────
// Tab reads the loaded song's title ("Mark5" when none; "Mark5 Librarian" on the Librarian).
// Open simpleStem tabs of this browser (same address) find each other over a
// BroadcastChannel: alone → "· only"; with others → "· #1 of 2" for the
// oldest, "· #2 of 2" for the next, and so on. Tabs opened via a different
// address (localhost vs 127.0.0.1) are separate and not seen.
let tabTitleBase = 'Mark5';
const instChannel = ('BroadcastChannel' in window) ? new BroadcastChannel('simplestem-instances') : null;
const instSelf = { id: Math.random().toString(36).slice(2), born: Date.now() };
const instPeers = new Map();   // id → { born, seen }
function refreshTabTitle() {
  const now = Date.now();
  for (const [id, p] of instPeers) if (now - p.seen > 150000) instPeers.delete(id);
  const all = [instSelf, ...instPeers.values()].sort((a, b) => a.born - b.born || String(a.id).localeCompare(String(b.id)));
  const n = all.length;
  const rank = all.findIndex(x => x === instSelf) + 1;
  const head = (window.currentSong && window.currentSong.title) ? String(window.currentSong.title) : tabTitleBase;
  document.title = n <= 1 ? `${head} · only` : `${head} · #${rank} of ${n}`;
}
if (instChannel) {
  const say = (type) => { try { instChannel.postMessage({ type, id: instSelf.id, born: instSelf.born }); } catch (e) {} };
  instChannel.onmessage = (ev) => {
    const m = ev.data || {};
    if (!m.id || m.id === instSelf.id) return;
    if (m.type === 'bye') instPeers.delete(m.id);
    else {
      instPeers.set(m.id, { born: m.born, seen: Date.now() });
      if (m.type === 'hello') say('here');
    }
    refreshTabTitle();
  };
  say('hello');
  setInterval(() => { say('here'); refreshTabTitle(); }, 20000);
  window.addEventListener('pagehide', () => say('bye'));
}

// ── Rename the song from the header (Bill 2026-12-17) ───────────────────
// Double-click the title or the artist: two boxes replace them. Enter renames the song's folder and
// files on the server, Esc cancels. Letters, digits, spaces and hyphens only (the server checks again).
const SONG_NAME_RE = /^[\p{L}\p{N}](?:[\p{L}\p{N} -]*[\p{L}\p{N}])?$/u;
function songNameProblem(raw, label) {
  const v = String(raw).normalize('NFC').replace(/ {2,}/g, ' ').trim();
  if (!v) return label + ' is empty';
  if (v.length > 80) return label + ' is longer than 80 characters';
  if (SONG_NAME_RE.test(v)) return '';
  const bad = [...new Set(v.match(/[^\p{L}\p{N} -]/gu) || [])].map(c => (/[\u0000-\u001f\u007f-\u009f]/.test(c) ? 'a control character' : '"' + c + '"'));
  return label + ': letters, digits, spaces and hyphens only' + (bad.length ? ' (not ' + bad.join(' ') + ')' : ' (no hyphen at the start or end)');
}
function startSongRename() {
  const song = currentSong;
  if (!song || song.type !== 'stems' || !song.folderName) { showToast('Only a song with stems can be renamed.'); return; }
  if (isPlaying) { showToast('Stop playback before renaming the song.'); return; }
  if (document.getElementById('song-rename-box') || !els.trackTitle) return;
  const parts = [els.trackTitle, document.getElementById('active-track-sep'), els.trackArtist];
  const box = document.createElement('span');
  box.id = 'song-rename-box';
  box.className = 'song-rename-box';
  const mk = (value, label) => {
    const el = document.createElement('input');
    el.type = 'text'; el.value = value || ''; el.maxLength = 90; el.spellcheck = false; el.autocomplete = 'off';
    el.setAttribute('aria-label', label);
    return el;
  };
  const tIn = mk(song.title, 'Song title'), aIn = mk(song.artist, 'Artist');
  const sep = document.createElement('span'); sep.textContent = ' \u2014 ';
  const msg = document.createElement('div'); msg.className = 'song-rename-msg';
  msg.textContent = 'Enter renames the song and its folder. Esc cancels.';
  box.append(tIn, sep, aIn, msg);
  parts.forEach(p => { if (p) p.style.display = 'none'; });
  els.trackTitle.parentElement.appendChild(box);
  let busy = false;
  const close = () => { box.remove(); parts.forEach(p => { if (p) p.style.display = ''; }); };
  const check = () => {
    const bad = songNameProblem(tIn.value, 'Title') || songNameProblem(aIn.value, 'Artist');
    tIn.classList.toggle('bad', !!songNameProblem(tIn.value, 'Title'));
    aIn.classList.toggle('bad', !!songNameProblem(aIn.value, 'Artist'));
    msg.classList.toggle('bad', !!bad);
    msg.textContent = bad || 'Enter renames the song and its folder. Esc cancels.';
    return !bad;
  };
  const submit = async () => {
    if (busy || !check()) return;
    const title = tIn.value.normalize('NFC').replace(/ {2,}/g, ' ').trim(), artist = aIn.value.normalize('NFC').replace(/ {2,}/g, ' ').trim();
    if (title === song.title && artist === song.artist) { close(); return; }
    busy = true; msg.textContent = 'Renaming\u2026'; tIn.disabled = aIn.disabled = true;
    const old = song.folderName;
    try {
      const r = await fetch('/api/song/' + encodeURIComponent(old) + '/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, artist }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { msg.textContent = j.error || ('The rename failed (' + r.status + ')'); msg.classList.add('bad'); busy = false; tIn.disabled = aIn.disabled = false; return; }
      close();
      try { if (localStorage.getItem(LAST_SONG_BASE_KEY) === old) localStorage.setItem(LAST_SONG_BASE_KEY, j.base); } catch (e) {}
      await fetchLibrary(false);
      loadSongByBase(j.base, false);
      showToast('Renamed to "' + j.title + ' \u2014 ' + j.artist + '"' + (j.repointed ? ' (' + j.repointed + ' setlist entries updated)' : ''), 5000);
    } catch (e) {
      msg.textContent = 'The rename did not go through: ' + e.message; msg.classList.add('bad'); busy = false; tIn.disabled = aIn.disabled = false;
    }
  };
  box.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); if (!busy) close(); }
  });
  box.addEventListener('keyup', (ev) => ev.stopPropagation());
  box.addEventListener('input', check);
  box.addEventListener('focusout', () => setTimeout(() => { if (!busy && box.isConnected && !box.contains(document.activeElement)) close(); }, 150));
  tIn.focus(); tIn.select();
  check();
}
if (els.trackTitle) {
  els.trackTitle.title = els.trackArtist.title = 'Double-click to rename this song (its folder and files are renamed too)';
  els.trackTitle.addEventListener('dblclick', startSongRename);
  if (els.trackArtist) els.trackArtist.addEventListener('dblclick', startSongRename);
}

async function checkVersion() {
  if (!els.versionRunning) return;
  try {
    const res = await fetch('/api/version');
    if (!res.ok) return;
    const v = await res.json();
    // Version string already carries its own prefix (V1.MMDDHHMM); don't
    // re-prefix with a lowercase 'v' the way the older YYMMDD:HHMM format did.
    const stamp = String(v.running || '');
    const stampAvail = String(v.available || '');
    els.versionRunning.textContent = stamp;
    const brandV = document.getElementById('brand-version');
    if (brandV) brandV.textContent = stamp;
    // Identity-aware title: "simpleStem V1.MMDDHHMM" (the Librarian says so)
    // so a tab switcher can tell at a glance which machine each tab is talking to.
    // We learn the machine from /api/identity (set on the server by
    // hostname detection); fall back to "Performer" since this page is
    // index.html, which is the Performer's default view.
    try {
      const r = await fetch('/api/identity', { cache: 'no-store' });
      const j = r.ok ? await r.json() : { machine: 'performer' };
      const role = (j.machine === 'librarian') ? 'Librarian' : 'Performer';
      tabTitleBase = role === 'Librarian' ? 'Mark5 Librarian' : 'Mark5';
    } catch (e) {
      tabTitleBase = 'Mark5';
    }
    refreshTabTitle();
    if (els.btnUpdate) {
      if (v.updateAvailable) {
        els.btnUpdate.style.display = 'inline-flex';
        els.btnUpdate.title = `Update available: ${stamp} → ${stampAvail} (restart to apply)`;
        if (els.updateLabel) els.updateLabel.textContent = `Update → ${stampAvail}`;
      } else {
        els.btnUpdate.style.display = 'none';
      }
    }
  } catch (e) { /* server may be restarting; keep last shown */ }
}

async function applyUpdate() {
  if (!confirm('Restart the Performer to apply the update? Playback will stop briefly.')) return;
  if (els.updateLabel) els.updateLabel.textContent = 'Restarting…';
  els.btnUpdate.disabled = true;
  try {
    await fetch('/api/update', { method: 'POST' });
  } catch (e) { /* the server is going down — expected */ }
  // Poll until the server answers again, then reload into the new version.
  let tries = 0;
  const poll = setInterval(async () => {
    tries++;
    try {
      const r = await fetch('/api/version', { cache: 'no-store' });
      if (r.ok) { clearInterval(poll); location.reload(); }
    } catch (e) { /* still down */ }
    if (tries > 40) { clearInterval(poll); els.updateLabel.textContent = 'Restart timed out'; els.btnUpdate.disabled = false; }
  }, 1000);
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function humanBytes(n) {
  if (n == null || isNaN(n)) return '—';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(1)} ${u[i]}`;
}

// Mixer state persistence — survives reload AND is fixed across all songs.
// (User: "when I play I either need the drums or not for all songs.")
function saveMixerState() {
  try { localStorage.setItem('bt_mixer_state', JSON.stringify(mixerState)); } catch (e) {}
}
function loadMixerState() {
  try {
    const raw = localStorage.getItem('bt_mixer_state');
    if (!raw) return;
    const ms = JSON.parse(raw);
    if (ms && ms.volumes) Object.assign(mixerState.volumes, ms.volumes);
    if (ms && ms.muted)   Object.assign(mixerState.muted,   ms.muted);
    if (ms && ms.soloed)  Object.assign(mixerState.soloed,  ms.soloed);
    if (ms && ms.tone)    CHANNELS.forEach(c => { if (typeof ms.tone[c] === 'number') mixerState.tone[c] = toneClamp(ms.tone[c]); });

    // Sync the DOM faders / buttons to the restored state
    CHANNELS.forEach(chan => {
      const fader = document.getElementById(`fader-${chan}`);
      const val   = document.getElementById(`val-${chan}`);
      const mute  = document.getElementById(`mute-${chan}`);
      const solo  = document.getElementById(`solo-${chan}`);
      if (fader) fader.value = mixerState.volumes[chan];
      if (val)   val.textContent = `${Math.round(mixerState.volumes[chan] * 100)}%`;
      if (mute)  mute.classList.toggle('active', !!mixerState.muted[chan]);
      if (solo)  solo.classList.toggle('active', !!mixerState.soloed[chan]);
    });
    document.querySelectorAll('.channel-strip .tone-row').forEach(r => { if (r.paint) r.paint(); });
  } catch (e) { console.warn('mixer state restore failed', e); }
}

// Remaining time in the playing set (Bill 2026-07-22): rest of the
// current song from the playhead + full duration of every song after
// it. Rendered in the playing setlist's transport, ticked every 1 s.
function songDurationForBase(base) {
  if (!base) return 0;
  const m = (mergedLibrary || []).find(mm => (mm.variants || []).some(v => v.folderName === base));
  return (m && Number(m.duration)) || 0;
}
function updateSetRemaining() {
  const el = document.querySelector('.gig-setlist-transport.playing .ss-tr-remain');
  if (!el) return;
  if (gigPlayingSetlistIdx == null || gigPlayingSongIdx == null || !activeGig) { el.textContent = ''; return; }
  const sl = activeGig.setlists && activeGig.setlists[gigPlayingSetlistIdx];
  if (!sl || !sl.songs) { el.textContent = ''; return; }
  let remain = 0;
  const curBase = sl.songs[gigPlayingSongIdx] && sl.songs[gigPlayingSongIdx].song_base;
  const curDur = songDurationForBase(curBase);
  let playhead = 0;
  try {
    const anyEl = Object.values(audioElements).find(ae => ae.src && ae.duration);
    if (anyEl) playhead = anyEl.currentTime || 0;
  } catch (e) {}
  remain += Math.max(0, curDur - playhead);
  for (let i = gigPlayingSongIdx + 1; i < sl.songs.length; i++) {
    remain += songDurationForBase(sl.songs[i] && sl.songs[i].song_base);
  }
  const mm = Math.floor(remain / 60), ss = Math.floor(remain % 60);
  el.textContent = remain > 0 ? `${mm}:${String(ss).padStart(2, '0')} left` : '';
}
setInterval(updateSetRemaining, 1000);

/* ===============================
   DASHBOARD INPUT EVENT SETUP
   =============================== */

function setupEventListeners() {
  // Search inputs
  els.search.addEventListener('input', () => {
    els.clearSearch.style.display = els.search.value ? 'block' : 'none';
    applyFilters();
  });
  
  // Return in the search box with exactly one song left (Bill 2026-12-07: "if and only if there is only one song that
  // matches the search criteria and the user hits return at the end of the search term, select and play the song"):
  // it plays, as the song's play button does. Two or more, none, or an empty box: Return does nothing.
  els.search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (playOnlySearchMatch()) { e.preventDefault(); els.search.blur(); }
  });

  els.clearSearch.addEventListener('click', () => {
    els.search.value = '';
    els.clearSearch.style.display = 'none';
    applyFilters();
  });
  
  // Format Toggles
  [els.filterAll, els.filterStems, els.filterM4a].forEach(btn => {
    btn.addEventListener('click', () => {
      [els.filterAll, els.filterStems, els.filterM4a].forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      applyFilters();
    });
  });
  
  // Filters dropdown
  els.filterKey.addEventListener('change', applyFilters);
  els.filterBpm.addEventListener('change', applyFilters);
  
  // View mode toggles
  els.btnListView.addEventListener('click', () => {
    els.btnListView.classList.add('active');
    els.btnGridView.classList.remove('active');
    els.libraryContainer.classList.remove('grid-mode');
    els.libraryContainer.classList.add('list-mode');
  });
  
  els.btnGridView.addEventListener('click', () => {
    els.btnGridView.classList.add('active');
    els.btnListView.classList.remove('active');
    els.libraryContainer.classList.remove('list-mode');
    els.libraryContainer.classList.add('grid-mode');
  });
  
  // Player Controls
  els.btnPlay.addEventListener('click', togglePlayPause);
  els.btnStop.addEventListener('click', () => {
    // Stop acts on the ACTIVE source: drum/backing = pause + rewind (the
    // source stays engaged and armed); stems = full stopAudio teardown.
    const src = (typeof activeSourceEl === 'function') && activeSourceEl();
    if (src) {
      try { src.pause(); src.currentTime = 0; } catch (e) {}
      if (drumMachineActive) drumClockSeek(0);          // stop puts the drum machine's song clock back at the top
      updateModePills(); updateTransportIcon();
      return;
    }
    stopAudio();
  });
  // ⏮ Beginning: seek every active stem to 0 (keep play/pause state).
  if (els.btnGoBeginning) {
    els.btnGoBeginning.addEventListener('click', () => {
      // If a count-in is mid-flight, abort it cleanly so the back button
      // doesn't end up racing the awaited audio start.
      if (countInInProgress) {
        countInInProgress = false;
        if (els.btnPlay) els.btnPlay.disabled = false;
      }
      if (drumMachineActive) { try { drumMachineEl.currentTime = 0; } catch (e) {} drumClockSeek(0); }     // ⏮ on the drum machine: the loop and the song clock go back to the top
      Object.keys(audioElements || {}).forEach(chan => {
        const ae = audioElements[chan];
        if (audioHasSrc(ae)) { try { ae.currentTime = 0; } catch (e) {} }
      });
      els.timeline.value = 0;
      els.timelineFill.style.width = '0%';
      els.timeCurrent.textContent = '0:00';
      automationLastTime = 0;
      automationEvents.forEach(e => { e.fired = false; });
      renderAutomationLane();
    });
  }
  // ⏭ Next song: advance through the currently active gig setlist. If no
  // setlist is playing, advances within the active gig sidebar setlist.
  if (els.btnGoNext) {
    els.btnGoNext.addEventListener('click', () => {
      if (typeof gigSetlistJump === 'function' && activeGig &&
          activeGig.setlists && activeGig.setlists[activeSetlistIdx]) {
        gigSetlistJump(activeSetlistIdx, +1);
      }
    });
  }
  // ⏩ Next section: skip past drum solos, bridges, jams — anything between
  // the playhead and the next section boundary on the yellow lane. No-op
  // if the song has no sections or we're already past the last one.
  if (els.btnNextSection) {
    els.btnNextSection.addEventListener('click', skipToNextSection);
  }
  els.btnLoop.addEventListener('click', toggleLooping);
  
  els.timeline.addEventListener('input', seekAudio);
  
  // Playback Speed controls
  els.speedSlider.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    setPlaybackSpeed(val);
  });
  
  els.speedPresets.forEach(btn => {
    btn.addEventListener('click', () => {
      const val = parseFloat(btn.dataset.speed);
      els.speedPresets.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      els.speedSlider.value = val;
      setPlaybackSpeed(val);
    });
  });
  
  // Player section collapse/expand — frees up the song list on large displays
  if (els.btnCollapsePlayer) {
    els.btnCollapsePlayer.addEventListener('click', () => {
      const sect = els.playerHeroSection;
      if (!sect) return;
      sect.classList.toggle('player-collapsed');
      const collapsed = sect.classList.contains('player-collapsed');
      els.btnCollapsePlayer.innerHTML = collapsed
        ? `<i data-lucide="chevrons-down"></i>`
        : `<i data-lucide="chevrons-up"></i>`;
      els.btnCollapsePlayer.title = collapsed ? 'Expand player' : 'Collapse player';
      localStorage.setItem('bt_player_collapsed', collapsed ? '1' : '0');
      lucide.createIcons();
    });
    // Restore state
    if (localStorage.getItem('bt_player_collapsed') === '1') {
      els.btnCollapsePlayer.click();
    }
  }

  // Mixer-only collapse: keep the player section visible (title/BPM/key
  // remain) but hide the visualizer, timeline, source picker, and faders.
  // Useful when you've configured the mix and just need a heads-up display.
  const btnCollapseMixer = document.getElementById('btn-collapse-mixer');
  if (btnCollapseMixer) {
    const sect = els.playerHeroSection;
    const sync = () => {
      const collapsed = sect && sect.classList.contains('mixer-collapsed');
      btnCollapseMixer.innerHTML = collapsed
        ? `<i data-lucide="chevrons-down"></i>`
        : `<i data-lucide="chevrons-up"></i>`;
      btnCollapseMixer.title = collapsed ? 'Expand mixer' : 'Collapse mixer (keep title/BPM/key)';
      if (window.lucide) lucide.createIcons();
    };
    btnCollapseMixer.addEventListener('click', () => {
      if (!sect) return;
      sect.classList.toggle('mixer-collapsed');
      localStorage.setItem('bt_mixer_collapsed', sect.classList.contains('mixer-collapsed') ? '1' : '0');
      sync();
    });
    if (localStorage.getItem('bt_mixer_collapsed') === '1' && sect) {
      sect.classList.add('mixer-collapsed');
    }
    sync();
  }

  // Playback speed popover
  if (els.btnSpeedDialog && els.speedPopover) {
    els.btnSpeedDialog.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = els.speedPopover.style.display === 'block';
      els.speedPopover.style.display = open ? 'none' : 'block';
    });
    if (els.btnSpeedClose) {
      els.btnSpeedClose.addEventListener('click', () => {
        els.speedPopover.style.display = 'none';
      });
    }
    // Click outside to close
    document.addEventListener('click', (e) => {
      if (els.speedPopover.style.display !== 'block') return;
      if (!els.speedPopover.contains(e.target) && e.target !== els.btnSpeedDialog && !els.btnSpeedDialog.contains(e.target)) {
        els.speedPopover.style.display = 'none';
      }
    });
  }

  // Mixer faders
  CHANNELS.forEach(chan => {
    const fader = document.getElementById(`fader-${chan}`);
    // `input` fires continuously during a drag — apply the audible change
    // and update mixerState/UI, but DON'T record an automation event yet.
    fader.addEventListener('input', (e) => {
      const vol = parseFloat(e.target.value);
      mixerState.volumes[chan] = vol;
      document.getElementById(`val-${chan}`).textContent = `${Math.round(vol * 100)}%`;
      applyMixerVolumes();
      saveMixerState();
    });
    // `change` fires once when the user releases the slider (or types a new
    // value). THIS is when we record a single fade event capturing the
    // final value — so a 20%→80% drag becomes one V8 marker, not six.
    fader.addEventListener('change', (e) => {
      if (!automationCurrentBase) return;
      const vol = parseFloat(e.target.value);
      const lvl = Math.max(0, Math.min(10, Math.round(vol * 100) / 10));
      recordFadeEvent(chan, lvl);
    });

    // Preset buttons beside the fader (Bill 2026-11-13): 100 / 75 / 50 /
    // 10 / 5 % in a column on the track's right edge, top to bottom like
    // the fader itself. A click sets the fader exactly as a drag would
    // (input → audible + saved, change → one automation event); the button
    // matching the current level lights up.
    addFaderPresets(chan, fader);

    const muteBtn = document.getElementById(`mute-${chan}`);
    muteBtn.addEventListener('click', () => {
      mixerState.muted[chan] = !mixerState.muted[chan];
      muteBtn.classList.toggle('active', mixerState.muted[chan]);
      applyMixerVolumes();
      saveMixerState();
      // Record a fade event capturing the new state: muted = level 0,
      // unmuted = restore to current fader level.
      if (automationCurrentBase) {
        if (mixerState.muted[chan]) {
          recordFadeEvent(chan, 0);
        } else {
          const lvl = Math.max(1, Math.min(10, Math.round((mixerState.volumes[chan] || 0.8) * 10)));
          recordFadeEvent(chan, lvl);
        }
      }
    });

    const soloBtn = document.getElementById(`solo-${chan}`);
    soloBtn.addEventListener('click', () => {
      mixerState.soloed[chan] = !mixerState.soloed[chan];
      soloBtn.classList.toggle('active', mixerState.soloed[chan]);
      applyMixerVolumes();
      saveMixerState();
      updateClearAllSolosBtn();
    });
  });

  // Master SOLO clear: one-click "drop every solo." Enabled only while
  // at least one strip is soloed; otherwise greyed out. Lives in the
  // mixer-header row next to the collapse arrow so it sits with the
  // mixer-level (not strip-level) controls.
  const clearSolosBtn = document.getElementById('btn-clear-all-solos');
  if (clearSolosBtn) {
    clearSolosBtn.addEventListener('click', () => {
      let cleared = 0;
      Object.keys(mixerState.soloed).forEach(chan => {
        if (mixerState.soloed[chan]) cleared++;
        mixerState.soloed[chan] = false;
        const b = document.getElementById(`solo-${chan}`);
        if (b) b.classList.remove('active');
      });
      if (typeof kitClearSolos === 'function' && kitClearSolos()) cleared++;   // the drum kit pieces' solos too
      if (window.lalalBank && window.lalalBank.clearSolos()) cleared++;         // the LALAL.AI lower bank's too
      if (cleared) {
        applyMixerVolumes();
        saveMixerState();
      }
      updateClearAllSolosBtn();
    });
    updateClearAllSolosBtn();
  }
  // SetAllFader (Bill 2026-12-02 and 12-03): "add a 50% button that puts all levels at 50%, a 75% button", then "50% and 75%
  // should apply to drum sub stems also. Call this subsystem "SetAllFader" ... Add a 25% and 100%". Each of the six stem faders
  // moves as it does for the preset beside it (heard, kept, one event on the timeline; a strip on its MPL moves its MPL level),
  // and the six drum kit pieces move with them (kitSetAll, kit-drums.js).
  document.querySelectorAll('.all-levels-btn').forEach(b => b.addEventListener('click', () => {
    CHANNELS.forEach(chan => {
      const fader = document.getElementById(`fader-${chan}`);
      if (!fader) return;
      fader.value = +b.dataset.pct / 100;
      fader.dispatchEvent(new Event('input', { bubbles: true }));
      fader.dispatchEvent(new Event('change', { bubbles: true }));
    });
    if (typeof kitSetAll === 'function') kitSetAll(+b.dataset.pct / 100);
    b.blur();
    setAllFaderPaint();
  }));
  setInterval(setAllFaderPaint, 200);
  // Master MUTE clear (Bill 2026-12-01): "an unsolo button and unmute button to turn off all the mutes and solo
  // buttons ... in the stem mixer header area so it is clear it applies to the stem mixer console".
  const clearMutesBtn = document.getElementById('btn-clear-all-mutes');
  if (clearMutesBtn) {
    clearMutesBtn.addEventListener('click', () => {
      CHANNELS.forEach(chan => { if (mixerState.muted[chan]) { const b = document.getElementById(`mute-${chan}`); if (b) b.click(); } });   // as a click on each M: heard, kept, and on the timeline
      if (typeof kitClearMutes === 'function') kitClearMutes();                                                                           // the drum kit pieces' mutes too
      if (window.lalalBank) window.lalalBank.clearMutes();                                                                                // the LALAL.AI lower bank's too
      updateClearAllSolosBtn();
    });
  }
  
  // Reset Faders button removed per Bill — kept null-guard in case any other
  // call site still references btnResetMixer (none currently). Faders stay
  // wherever the user puts them, persisted in mixerState.

  [els.loopMixBoth, els.loopMixDrums, els.loopMixBass].forEach(btn => {
    btn.addEventListener('click', () => {
      [els.loopMixBoth, els.loopMixDrums, els.loopMixBass].forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      
      if (btn === els.loopMixBoth) activeLoopMix = 'both';
      if (btn === els.loopMixDrums) activeLoopMix = 'drums';
      if (btn === els.loopMixBass) activeLoopMix = 'bass';
      
      if (currentMode === 'loop' && isPlaying) {
        playLoopSegment(activeLoopNum);
      }
    });
  });
}

// Poll /api/cache-status periodically to update the "READY" chip / green
// format-chip background on any rows whose cache state changed. Cheap —
// server just stats sentinel files. Polled every 8s while the m4a precache
// is still filling, then every 20s once steady.
let _cacheStatusInterval = null;
async function cacheStatusRefresh() {
  try {
    const r = await fetch('/api/cache-status');
    if (!r.ok) return;
    const body = await r.json();
    const stemsCached = body.cached || {};
    const m4aCached   = body.m4a   || {};
    let dirty = false;
    for (const s of songLibrary) {
      let isCached;
      if (s.type === 'stems')    isCached = !!stemsCached[s.folderName];
      else if (s.type === 'm4a') isCached = !!m4aCached[s.fileName];
      else continue;
      if (!!s.cached !== isCached) {
        s.cached = isCached;
        dirty = true;
      }
    }
    if (dirty) {
      mergedLibrary = mergeByTitleArtist(songLibrary);
      window.mergedLibrary = mergedLibrary;
      mergedLibrary.sort((a, b) => a.title.localeCompare(b.title));
      applyFilters();
    }
  } catch (e) { /* offline / server down — silent */ }
}

function startCacheStatusPoll() {
  // Poll fast initially (every 4s while the precache is still filling chips),
  // then back off to every 20s once the rate of change slows.
  let fastTicksRemaining = 60;  // ~4 minutes of fast polling on cold start
  const tick = async () => {
    await cacheStatusRefresh();
    fastTicksRemaining--;
    const next = fastTicksRemaining > 0 ? 4000 : 20000;
    _cacheStatusInterval = setTimeout(tick, next);
  };
  tick();
}

// Relative time formatter — "3m ago", "2h ago"
function timeAgo(iso) {
  try {
    const then = new Date(iso).getTime();
    const sec = Math.max(1, Math.floor((Date.now() - then) / 1000));
    if (sec < 60)   return `${sec}s ago`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
    return `${Math.floor(sec / 86400)}d ago`;
  } catch (e) { return ''; }
}

// Wall clock — a small digital readout in #player-top-bar at the top-right
// of the main pane, persistent across idle/active player states.
function startWallClock() {
  const digital  = document.getElementById('analog-clock-digital');
  // Legacy text element kept hidden — also update it so anything still
  // reading wall-clock.textContent continues to work.
  const legacyEl = document.getElementById('wall-clock');
  if (!digital && !legacyEl) return;
  const days   = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const tick = () => {
    const d = new Date();
    const m = d.getMinutes();
    const h = d.getHours() % 12;
    const ampm = d.getHours() >= 12 ? 'PM' : 'AM';
    const h12  = h === 0 ? 12 : h;
    const mm   = m < 10 ? `0${m}` : `${m}`;
    const text = `${days[d.getDay()]} ${h12}:${mm} ${ampm}`;
    if (digital) digital.textContent = text;
    if (legacyEl) legacyEl.textContent = `${days[d.getDay()]} ${months[d.getMonth()]} ${d.getDate()}  ${h12}:${mm} ${ampm}`;
  };
  tick();
  setInterval(tick, 1000);
}

// Utility formattings (secs -> MM:SS)
function formatTime(secs) {
  if (isNaN(secs)) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// ── MIDI automation ─────────────────────────────────────────────────────────
// Per-song MIDI events that fire as the playhead crosses their timestamps.
// Events live in the song's metadata.json under .automation. The portal lets
// the user click on the lane below the visualizer to drop new events; a small
// modal lets them pick Program Change / CC, channel, value, etc. At playback
// time a 30Hz polling loop reads the master audio element's currentTime and
// posts any newly-crossed events to /api/midi/send → midi_sidecar.py → wire.
//
// Device → port-name mapping. The sidecar matches by substring (case
// insensitive) against the OS's MIDI output ports. The Helix shows up as
// "HX Stomp" / "Helix" / "Helix Native" on USB-C. Logic Pro receives via
// the IAC Driver bus the user has set up in Audio MIDI Setup. XR18 shows up
// as "XR18" over USB.
const MIDI_PORT_FOR_DEVICE = { helix: 'helix', logic: 'IAC', xr18: 'XR18' };

let automationEvents      = [];   // [{t, device, type, channel, ..., label, fired}]
let automationLastTime    = 0;    // for forward-only event firing
let automationDispatchTimer = null;
let automationEditingIdx  = null; // null = adding; otherwise index into events
let automationCurrentBase = null; // which song's events we're showing
let automationLoading = null;     // promise of the current song's loadAutomationForSong
// In-memory edits NEVER auto-save (Bill 2026-07-10: the song-end auto-save
// is retired). The user explicitly commits via the SAVE button; CLEAR and a
// confirmed lyrics-replace also persist their own wipe. `automationDirty`
// tracks whether the current in-memory state differs from metadata.json.
let automationDirty       = false;
let automationLastSavedJSON = '[]';  // canonical snapshot to compare against

// EVERY SONG HAS A START STATE (Bill 2026-12-10: "maybe all songs should have an init state, default 50%, so it doesn't just
// inherit the previously played song state"). A song with no INIT starts with the six stems at 50%, none muted, nothing
// soloed (the drum kit's and the lower bank's solos too), whatever the strips held before or the song's last SAVE
// stored for them. INIT on the lane sets the song's own start state; the toolbar says "no INIT" until it does.
function songStartDefaultStems() {
  const unsolo = document.getElementById('btn-clear-all-solos');
  if (unsolo) unsolo.click();
  for (const chan of CHANNELS) { mixerState.volumes[chan] = 0.5; mixerState.muted[chan] = false; mixerState.soloed[chan] = false; }
  saveMixerState(); loadMixerState();                       // the faders, M and S follow the state
  applyMixerVolumes();
  if (typeof mixBaseline !== 'undefined' && mixBaseline !== null && typeof mixBaselineSet === 'function') mixBaselineSet();   // not a change of yours
}

async function loadAutomationForSong(songBase) {
  // Stop then Play loads the same song again: its unsaved dividers, actions and count-in stay as they are.
  if (songBase && songBase === automationCurrentBase && automationDirty) {
    automationLastTime = 0;
    automationEvents.forEach(e => { e.fired = false; });     // the last run's fired flags would keep INIT and every move from firing again
    return;
  }
  automationCurrentBase = songBase;
  automationLastTime = 0;
  // Reset the LOOPER on every song load. Otherwise the loop range from the
  // previous song carries over into the new one — the button looks active
  // and the sync loop tries to wrap the playhead at the old endT, even if
  // the new song has no sections defined at all.
  sectionLooperActive = false;
  sectionLooperRange = null;
  looperExtra = 0;
  automationLoop = null; savedLoopSpent = false;
  renderLooperExtra();
  songMixLoopEnd();
  const looperBtn = document.getElementById('btn-section-looper');
  const looperLabel = document.getElementById('looper-section-text');
  if (looperBtn) looperBtn.classList.remove('active');
  if (looperLabel) looperLabel.textContent = 'no section';
  try { showSeamPanel(false); } catch (e) {}
  if (!songBase) {
    automationEvents = [];
    automationSections = [];
    automationCountIn = false;
    automationLastSavedJSON = '[]';
    automationDirty = false;
    renderAutomationLane();
    refreshAutomationToolbar();
    refreshCountInButton();
    return;
  }
  try {
    const r = await fetch(`/api/song/${encodeURIComponent(songBase)}/automation`);
    const d = await r.json();
    const events = d.automation || [];
    // ── Lyric-line auto-repair ──────────────────────────────────────────
    // Songs saved before the server fix had `text` and `mode` stripped by
    // the whitelist. The label field WAS preserved (truncated to 28-30
    // chars + ellipsis), so we can resurrect each line in two passes:
    //   1. Copy label → text (truncated form).
    //   2. If the loaded song has cached lyrics on disk, find the FULL
    //      cached line that starts with the truncated prefix and replace
    //      `text` with the complete line. This restores lyrics that were
    //      cut at the 28-char label cap.
    // Repaired events get marked dirty so the next SAVE persists the
    // recovered text and the corruption clears for good. Freshly-saved
    // events with full text round-trip untouched.
    const cached = (lyricsState && Array.isArray(lyricsState.cachedLines)) ? lyricsState.cachedLines : [];
    let repairedFromLabel = 0, repairedFromCache = 0;
    for (const e of events) {
      if (e.type !== 'lyric-line') continue;
      const text = (e.text || '').trim();
      const label = (e.label || '').trim();
      // Pass 1: text empty + label populated → take the label.
      if (!text && label) {
        e.text = label.replace(/[……]+$/, '').trim();
        if (!e.mode) e.mode = 'replace';
        repairedFromLabel++;
      }
      // Pass 2: text looks truncated (matches a cached line as prefix).
      // Reinflate to the full line. Runs on both freshly-restored events
      // AND on previously-saved-but-truncated events.
      if (cached.length && e.text) {
        const prefix = e.text.replace(/[……]+$/, '').trim();
        if (prefix.length < 60) {                     // skip likely-complete lines
          const match = cached.find(line => line.startsWith(prefix));
          if (match && match !== e.text && match.length > e.text.length) {
            e.text = match;
            repairedFromCache++;
          }
        }
      }
    }
    if (repairedFromLabel || repairedFromCache) {
      console.log(`[lyric] auto-repair: ${repairedFromLabel} from label, ${repairedFromCache} reinflated from lyrics cache`);
    }
    automationEvents = events.map(e => ({ ...e, fired: false }));
    // The lyric cursor resumes after the lines already on the lane. refreshLyricsForNewSong
    // counted them before this fetch answered, so it saw none: the button then read
    // "Fetch Lyrics" while a click quietly dropped line 1 again at the playhead.
    if (typeof lyricsState !== 'undefined') lyricsState.placedCount = automationEvents.filter(e => e.type === 'lyric-line').length;
    if ((repairedFromLabel || repairedFromCache) && typeof markAutomationDirty === 'function') {
      markAutomationDirty();
    }
    automationSections = Array.isArray(d.sections) ? d.sections.slice() : [];
    automationCountIn = !!d.countIn;
    pitchLoadForSong(d.pitch_semis, d.pitch_cents);
    automationLoop = loopNorm(d.loop);
    savedLoopSpent = false;
    if (automationLoop) { looperExtra = automationLoop.extra; renderLooperExtra(); setLooperCycles(automationLoop.cycles || Infinity); }   // LOOPER shows what the song will do
    if (automationCurrentBase === songBase) songMixApply(d.mix || null, songBase);   // the strips as SAVE left them for this song
    setCachedBeatGrid(songBase, d.beat_grid);
    automationLastSavedJSON = JSON.stringify({ a: events, s: automationSections, c: automationCountIn, l: automationLoop, p: [pitchSemis, pitchCents] });
    // Pitch is per-song again (Bill 2026-12-13): the knobs took this song's saved values above, 0 for a song with none.
  } catch (e) {
    automationEvents = [];
    automationSections = [];
    automationCountIn = false;
    automationLoop = null;
    automationLastSavedJSON = '[]';
  }
  refreshCountInButton();
  // The freshly-loaded state matches the saved snapshot.
  automationDirty = false;
  if (automationCurrentBase === songBase && !automationEvents.some(e => e.type === 'init')) songStartDefaultStems();
  renderAutomationLane();
  refreshAutomationToolbar();
  renderLooperFrame();
  // Init-block semantics: fire every t === 0 action right now, before the
  // user touches play. A skip-section at 0 jumps the playhead past the
  // intro; a fade at 0 sets the initial mix; etc. The playback tick is
  // also patched to fire t=0 events on the first tick after play starts,
  // so this is belt-and-suspenders: if a song hasn't loaded its audio
  // yet, the tick will catch it; if it has, the user sees the effect now.
  automationEvents.forEach(e => {
    if (e.t === 0 && !e.fired) {
      try { fireAutomationEvent(e); } catch (er) { console.warn('[automation] t=0 init failed:', er); }
      e.fired = true;
    }
  });
}

async function saveAutomationForSong(songBase, events) {
  // Strip the transient `fired` flag before sending.
  const clean = events.map(({ fired, ...rest }) => rest);
  const r = await fetch(`/api/song/${encodeURIComponent(songBase)}/automation`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    // every strip's settings go with the song too (song-mix.js)
    body: JSON.stringify({ automation: clean, sections: automationSections, countIn: automationCountIn, loop: automationLoop, pitch_semis: pitchSemis, pitch_cents: pitchCents, mix: songMixStored() }),
  });
  if (!r.ok) throw new Error((await r.json()).error || 'save failed');
  const d = await r.json();
  const saved = d.automation || [];
  const savedSections = Array.isArray(d.sections) ? d.sections : automationSections;
  const savedCountIn = !!d.countIn;
  automationEvents = saved.map(e => ({ ...e, fired: false }));
  automationSections = savedSections;
  automationCountIn = savedCountIn;
  automationLoop = loopNorm(d.loop);
  automationLastSavedJSON = JSON.stringify({ a: saved, s: savedSections, c: savedCountIn, l: automationLoop, p: [pitchSemis, pitchCents] });
  songMixSaved();
  automationDirty = false;
  try { if (window.gdriveSyncRefresh) window.gdriveSyncRefresh(); } catch (e) {}   // the save is queued for Drive: show the button
  // Fresh-stems graduation: saving an init means levels are set — pull
  // the 🆕 pill off the library row and drop off the Fresh Stems list.
  if (saved.some(e => e.type === 'init') && freshBases.has(songBase)) {
    freshBases.delete(songBase);
    try { if (typeof renderLibrary === 'function') renderLibrary(); } catch (e) {}
  }
  renderAutomationLane();
  refreshAutomationToolbar();
  refreshCountInButton();
}

// Updates the lane toolbar — counter, "● unsaved" dot, button enable states.
// Called whenever the in-memory event list changes.
function refreshAutomationToolbar() {
  const counter = document.getElementById('midi-lane-counter');
  const dirty   = document.getElementById('midi-lane-dirty');
  const saveBtn = document.getElementById('midi-btn-save-actions');
  const clearBtn = document.getElementById('midi-btn-clear-actions');
  if (!counter) return;
  const noInit = !!automationCurrentBase && !automationEvents.some(e => e.type === 'init');
  counter.textContent = `${automationEvents.length} action${automationEvents.length === 1 ? '' : 's'}` + (noInit ? ' · no INIT' : '');
  counter.title = noInit ? 'This song has no INIT: it starts with every stem at 50%, unmuted. Set the faders and press INIT, then SAVE, to give it its own start.' : '';
  const initB = document.getElementById('midi-btn-init-state');
  if (initB) initB.classList.toggle('needs-init', noInit);
  if (dirty)  dirty.style.display = automationDirty ? '' : 'none';
  if (saveBtn) saveBtn.disabled = !automationCurrentBase || !automationDirty;
  // CLEAR is always available when a song is loaded — even with 0 visible
  // actions, the user might want to wipe sections (or just be sure).
  if (clearBtn) {
    clearBtn.disabled = !automationCurrentBase;
    // Yellow background when there's actually something to clear so the
    // dark-red text becomes readable. Empty timeline reverts to the
    // subtle danger style.
    clearBtn.classList.toggle('has-actions', automationEvents.length > 0);
  }
}

// Mark the in-memory event list as differing from what's on disk. Triggered
// by adds, deletes, drags, and modal commits. Cheap JSON compare so the dot
// reliably clears when the user undoes their changes manually.
function markAutomationDirty() {
  const cleanNow = automationEvents.map(({ fired, ...rest }) => rest);
  const nowJSON = JSON.stringify({ a: cleanNow, s: automationSections, c: automationCountIn, l: automationLoop, p: [pitchSemis, pitchCents] });
  automationDirty = (nowJSON !== automationLastSavedJSON) || songMixDirty();   // or a strip setting changed (song-mix.js)
  refreshAutomationToolbar();
}

// Reflect the current automationCountIn value on the toggle button (active
// class + tooltip).
function refreshCountInButton() {
  const btn = document.getElementById('btn-count-in-toggle');
  if (!btn) return;
  btn.classList.toggle('active', !!automationCountIn);
  btn.title = automationCountIn
    ? 'Count-in: ON — Play triggers 4 clicks before audio starts. Click to disable.'
    : 'Count-in: OFF — Play starts audio immediately. Click to enable for this song.';
}

// Play 4 clicks at the song's BPM, then resolve. Each click is a downbeat
// pitch (1800 Hz) for an obvious "1-2-3-4" pre-roll. Uses the same
// fireClickAt + audioCtx that the click track does.
function playCountIn() {
  return new Promise((resolve) => {
    if (!audioCtx) initAudioCtx();
    if (!audioCtx) { resolve(); return; }
    const bpm = (currentSong && currentSong.practiceBpm) || 120;
    const beatSec = 60 / bpm;
    const start = audioCtx.currentTime + 0.05;
    for (let i = 0; i < 4; i++) fireClickAt(start + i * beatSec, true);
    // Resolve right BEFORE the 4th-beat onset so audio can start
    // synchronously with what the player perceives as beat 1.
    const totalMs = 4 * beatSec * 1000;
    setTimeout(resolve, totalMs + 50);
  });
}

function songDurationSec() {
  // Try the master audio first (most accurate), fall back to currentSong's
  // duration field. Returns 0 if we don't know yet.
  try {
    const tracks = Object.keys(audioElements || {}).filter(k => audioHasSrc(audioElements[k]));
    if (tracks.length) {
      const d = audioElements[tracks[0]].duration;
      if (d && isFinite(d) && d > 0) return d;
    }
  } catch (e) {}
  // Library rows carry `duration` (catalog field name); older code paths
  // used `duration_sec`. Check both — reading only duration_sec left this
  // fallback permanently 0 for library-loaded songs, so any moment the
  // audio elements couldn't answer (teardown at song end, drum-machine
  // engage) reported "no duration" and blanked the automation lane.
  if (currentSong && (currentSong.duration_sec || currentSong.duration)) {
    return currentSong.duration_sec || currentSong.duration;
  }
  return 0;
}

// Map stem name → block letter shown on a mute/unmute marker.
const STEM_LETTER = { vocals: 'V', drums: 'D', bass: 'B', guitar: 'G', piano: 'P', other: 'O' };
const LETTER_STEM = Object.fromEntries(Object.entries(STEM_LETTER).map(([k,v]) => [v.toLowerCase(), k]));

// Marker labels.
//   Fade      → "<L><level>"     e.g. V0 (mute), V4 (40%), V10 (100%)
//   Mute (legacy)   → "<L>0"     (treated as level 0)
//   Unmute (legacy) → "<L>10"    (treated as level 10)
//   PC        → "M<ch>P<prog>"   e.g. M4P12
//   CC        → "M<ch>C<ctrl>"   e.g. M4C7
//   Note On   → "M<ch>N<note>"   e.g. M4N60
//   Note Off  → "M<ch>n<note>"   e.g. M4n60  (lowercase n = off)
function eventMarkerLabel(e) {
  if (e.type === 'init')   return 'I';
  if (e.type === 'mute')   return `${faderLetter(e.stem)}0`;
  if (e.type === 'unmute') return `${faderLetter(e.stem)}10`;
  if (e.type === 'fade') {
    const lvl = (typeof e.level === 'number') ? e.level
              : (typeof e.value === 'number') ? Math.round(e.value * 10)
              : '?';
    return `${faderLetter(e.stem)}${lvl}`;
  }
  if (e.type === 'skip-section') return '⏩';
  if (e.type === 'click-on')  return '⏱+';
  if (e.type === 'count-start') return '4▶';
  if (e.type === 'click-off') return '⏱−';
  if (e.type === 'lyric-line') return e.mode === 'append' ? 'L+' : 'L';
  if (e.type === 'amp-program')    return 'A' + (AMP_PROGRAM_GLYPH[e.program] || '?');
  if (e.type === 'amp-rotate-on')  return e.dir === 'right' ? 'A↻' : 'A↺';
  if (e.type === 'amp-rotate-off') return 'A⏹';
  const ch = e.channel || 1;
  if (e.type === 'pc')       return `M${ch}P${e.program ?? '?'}`;
  if (e.type === 'cc')       return `M${ch}C${e.controller ?? '?'}`;
  if (e.type === 'note_on')  return `M${ch}N${e.note ?? '?'}`;
  if (e.type === 'note_off') return `M${ch}n${e.note ?? '?'}`;
  return e.type || '?';
}

// CSS class suffix so the marker can be color-coded by type. For fade
// events the color depends on the level (0 = red, 10 = green, in-between
// = yellow/amber).
function eventClass(e) {
  if (e.type === 'init')   return 'evt-init';
  if (e.type === 'mute')   return 'evt-mute';
  if (e.type === 'unmute') return 'evt-unmute';
  if (e.type === 'fade') {
    const lvl = (typeof e.level === 'number') ? e.level : 5;
    if (lvl <= 0) return 'evt-mute';
    if (lvl >= 10) return 'evt-unmute';
    return 'evt-fade-mid';
  }
  if (e.type === 'skip-section') return 'evt-skip';
  if (e.type === 'click-on')     return 'evt-unmute';
  if (e.type === 'count-start')  return 'evt-unmute';
  if (e.type === 'click-off')    return 'evt-mute';
  if (e.type === 'lyric-line')   return 'evt-lyric';
  if (e.type === 'amp-program' || e.type === 'amp-rotate-on') return 'evt-amp';
  if (e.type === 'amp-rotate-off') return 'evt-amp-off';
  return 'evt-midi';
}

// One-line description for the tooltip.
function eventSummary(e) {
  if (e.type === 'pc')      return `MIDI PC ${e.program} ch${e.channel} → ${e.device || '?'}`;
  if (e.type === 'cc')      return `MIDI CC ${e.controller}=${e.value} ch${e.channel} → ${e.device || '?'}`;
  if (e.type === 'mute')    return `MUTE ${e.stem}`;
  if (e.type === 'unmute')  return `UNMUTE ${e.stem}`;
  if (e.type === 'fade')    return (typeof e.level === 'number') ? `FADER ${e.stem} to level ${e.level} (of 10)` : `FADE ${e.stem} ${e.from}→${e.to} over ${e.duration}s`;
  if (e.type === 'skip-section') return 'SKIP to next section';
  if (e.type === 'click-on')  return 'CLICK TRACK ON from here (audible on the Drums strip)';
  if (e.type === 'count-start') return 'COUNT-IN: four clicks before this spot; played from the top, the song starts at the count-in';
  if (e.type === 'click-off') return 'CLICK TRACK OFF from here';
  if (e.type === 'lyric-line') return `${e.mode === 'append' ? 'APPEND' : 'REPLACE'} lyric: ${(e.text || '').slice(0, 40)}`;
  if (e.type === 'amp-program') {
    const name = AMP_PROGRAM_LABEL[e.program] || e.program || '?';
    return `AMPS → ${name}${e.step ? ` (step ${e.step})` : ''}`;
  }
  if (e.type === 'amp-rotate-on') {
    return `AMPS ROTATE ${e.dir === 'right' ? 'RIGHT ↻' : 'LEFT ↺'} — ${AMP_PROGRAM_LABEL[e.program] || e.program || 'split by stem'}, one shift every ${e.period || 1}s`;
  }
  if (e.type === 'amp-rotate-off') return 'AMPS ROTATE OFF — settles the program at step 0';
  return e.type || 'event';
}

// Program ids come from the sidecar registry (GET /api/xr18/amp-programs);
// these two maps are display-only sugar for the lane. An id with no entry
// still renders — it just gets '?' and its raw id — so the sidecar stays the
// single source of truth for which programs exist.
const AMP_PROGRAM_LABEL = {
  'reset': 'RESET (wedges carry nothing)',
  'lr-odd-even': 'All on · Main L→1/3/5, R→2/4/6',
  'split-by-stem': 'Split by stem',
};
const AMP_PROGRAM_GLYPH = { 'reset': '0', 'lr-odd-even': 'LR', 'split-by-stem': 'S' };

// Index of the currently-selected marker, or null. Used by the Delete key
// handler so the user can point-and-delete an action.
let automationSelectedIdx = null;

// Max rows that the pane can stack vertically. Markers whose horizontal
// span overlaps with a marker in the same row are pushed to the next row.
const AUTOMATION_MAX_ROWS = 5;
const AUTOMATION_ROW_HEIGHT = 14;   // px — matches .midi-event-marker height
const AUTOMATION_ROW_GAP    = 2;    // px between rows
const AUTOMATION_MARKER_MIN_GAP_PX = 4;  // markers closer than this stack

function renderAutomationLane() {
  try { ensureSectionStrip(); } catch (e) {}
  const lane = document.getElementById('midi-lane');
  const markers = document.getElementById('midi-lane-markers');
  const bands   = document.getElementById('midi-lane-bands');
  if (!lane || !markers) return;
  const dur = songDurationSec();
  // Duration unknown (audio elements torn down mid-transition)? KEEP the
  // last paint instead of wiping. Clearing before this guard was the
  // "my lyric placements vanished!" bug (Bill 2026-07-24): the events
  // were safe in automationEvents, but one transient no-duration render
  // blanked every marker until the next song load.
  if (!dur) { refreshAutomationToolbar(); return; }
  markers.innerHTML = '';
  if (bands) bands.innerHTML = '';

  // Section bands overlay the FULL visualizer canvas (their own container).
  // Markers stack at the lane's bottom anchor.
  if (bands) {
    renderSectionBands(bands, dur);
    renderLooperFrame();
  }

  // Pass 1 — compute each event's x position (px) so we can detect
  // horizontal collisions for row assignment. Uses the zoom window so a
  // 16x view shows the markers stretched across the full lane width;
  // events outside the visible window are filtered out by the pct guard.
  const laneWidth = lane.clientWidth || 1;
  const { s: _vs, span: _vspan } = getViewWindow(dur);
  const positioned = automationEvents.map((e, idx) => {
    const pct = ((e.t - _vs) / _vspan) * 100;
    const xpx = ((e.t - _vs) / _vspan) * laneWidth;
    return { idx, e, pct, xpx };
  }).filter(p => p.pct >= 0 && p.pct <= 100);

  // Pass 2 — assign each event a row by checking which row last had a
  // marker that's already past (with a small min-gap). Walking events in
  // time order keeps row assignment stable.
  const rowLastX = new Array(AUTOMATION_MAX_ROWS).fill(-Infinity);
  positioned.forEach(p => {
    let row = 0;
    for (; row < AUTOMATION_MAX_ROWS; row++) {
      if (p.xpx - rowLastX[row] > AUTOMATION_MARKER_MIN_GAP_PX) break;
    }
    if (row >= AUTOMATION_MAX_ROWS) row = AUTOMATION_MAX_ROWS - 1; // overflow → last row
    p.row = row;
    rowLastX[row] = p.xpx;
  });

  // Pass 3 — paint.
  positioned.forEach(p => {
    const { idx, e, pct, row } = p;
    const node = document.createElement('div');
    let cls = `midi-event-marker ${eventClass(e)}`;
    if (e.fired) cls += ' fired';
    if (idx === automationSelectedIdx) cls += ' selected';
    node.className = cls;
    node.style.left = pct + '%';
    node.style.top = (row * (AUTOMATION_ROW_HEIGHT + AUTOMATION_ROW_GAP) + 2) + 'px';
    node.dataset.idx = String(idx);
    node.dataset.row = String(row);
    const label = eventMarkerLabel(e);
    const tip = `${e.label ? e.label + ' · ' : ''}${eventSummary(e)} @ ${e.t.toFixed(2)}s`;
    node.title = tip;
    node.innerHTML = `<span class="midi-event-letter">${escapeHtml(label)}</span>`;
    attachMarkerHandlers(node, idx);
    markers.appendChild(node);
  });
  refreshAutomationToolbar();
}

// Color palette for section markers, keyed 1..9.
const SECTION_COLORS = {
  1: { name: 'Intro',  bg: 'rgba(46, 204, 113, 0.18)' },    // light green
  2: { name: 'Verse',  bg: 'rgba(79, 156, 240, 0.18)' },    // light blue
  3: { name: 'Chorus', bg: 'rgba(231, 76, 60, 0.18)' },     // light red
  4: { name: 'Bridge', bg: 'rgba(155, 89, 182, 0.18)' },    // light purple
  5: { name: 'Solo',   bg: 'rgba(243, 156, 18, 0.18)' },    // light orange
  6: { name: 'Pre',    bg: 'rgba(241, 196, 15, 0.18)' },    // light yellow
  7: { name: 'Outro',  bg: 'rgba(26, 188, 156, 0.18)' },    // light teal
  8: { name: 'Break',  bg: 'rgba(149, 165, 166, 0.18)' },   // light gray
  9: { name: 'Tag',    bg: 'rgba(236, 64, 122, 0.18)' },    // light pink
};

// Render section bands + their labels + the draggable black dividers at
// each section's t (which marks the END of that section). The first
// section runs from 0 to its t; subsequent sections run from the prior
// section's t to their own.
// Map a song-time (sec) to a 0-100 percentage inside the currently visible
// zoom window. At zoom=1 this is identical to `(t/dur)*100` — at higher
// zoom levels it stretches the timeline so sections, automation markers,
// scrubber, and waveform all share one time axis (Logic-style).
function getViewWindow(dur) {
  const vs = (typeof window.vizVisibleStartSec === 'function') ? window.vizVisibleStartSec() : 0;
  const ve = (typeof window.vizVisibleEndSec   === 'function') ? window.vizVisibleEndSec()   : dur;
  const safeDur = dur || 0;
  if (!safeDur || ve <= vs) return { s: 0, e: safeDur, span: safeDur || 1 };
  return { s: vs, e: ve, span: ve - vs };
}
function timePctInView(t, dur) {
  const { s, span } = getViewWindow(dur);
  return ((t - s) / span) * 100;
}

function renderSectionBands(container, dur) {
  const sections = (automationSections || []).slice().sort((a, b) => a.t - b.t);
  if (!sections.length) return;
  const { s: vs, e: ve, span } = getViewWindow(dur);
  let prevT = 0;
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    const color = SECTION_COLORS[s.color];
    if (!color) { prevT = s.t; continue; }
    // Clip the band [prevT, s.t] to the visible window [vs, ve]. Skip
    // bands that fall entirely outside the zoom range.
    const t0 = Math.max(prevT, vs);
    const t1 = Math.min(s.t, ve);
    if (t1 > t0) {
      const startPct = ((t0 - vs) / span) * 100;
      const widthPct = ((t1 - t0)    / span) * 100;
      const band = document.createElement('div');
      band.className = 'automation-section-band';
      band.style.left  = startPct + '%';
      band.style.width = widthPct + '%';
      band.style.background = color.bg;
      const clickInBadge = s.clickIn ? ' <span class="section-click-in-badge" title="4-beat click pre-roll before this section">♩♩♩♩</span>' : '';
      band.title = `${color.name} (#${s.color}) — ${prevT.toFixed(1)}s → ${s.t.toFixed(1)}s${s.clickIn ? ' · click 4 beats in' : ''}`;
      band.innerHTML = `<span class="automation-section-label" data-section-idx="${i}" title="Click to change section type / click-in">${escapeHtml(color.name)}${clickInBadge}</span>`;
      container.appendChild(band);
      const labelEl = band.querySelector('.automation-section-label');
      if (labelEl) labelEl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openSectionPicker(i, labelEl);
      });
    }
    // Divider at s.t — render only if it falls inside the zoom window.
    if (s.t >= vs && s.t <= ve) {
      const dividerPct = ((s.t - vs) / span) * 100;
      const divider = document.createElement('div');
      divider.className = 'automation-section-divider';
      divider.style.left = dividerPct + '%';
      divider.dataset.idx = String(i);
      divider.title = `${color.name} ends at ${s.t.toFixed(2)}s — drag to retime`;
      attachSectionDividerHandlers(divider, i);
      container.appendChild(divider);
    }
    prevT = s.t;
  }
}

// Removes the divider at `i` so the PREVIOUS section absorbs what was
// the following section (per user spec). End-of-list divider: just drop.
function deleteSectionDividerAt(i) {
  if (i < 0 || i >= automationSections.length) return;
  if (i + 1 < automationSections.length) {
    automationSections[i].t = automationSections[i + 1].t;
    automationSections.splice(i + 1, 1);
  } else {
    automationSections.splice(i, 1);
  }
  renderAutomationLane();
  markAutomationDirty();
}

// Drag a section's end-position divider horizontally to retime it.
// Behavior per user spec:
//   - Click selects the divider (sticky orange highlight)
//   - Drag moves it (snaps to the nearest downbeat)
//   - Delete / Backspace removes the selected divider; previous section
//     extends through what was the following one
//   - Right-click also deletes for muscle memory from earlier rounds
//   - Click anywhere off a divider deselects
function attachSectionDividerHandlers(node, idx) {
  let downX = 0, dragging = false, startTime = 0, lastDragRawT = null, lastMods = null;
  const overlay = document.getElementById('automation-overlay');

  node.title = 'Drag to move: left lands on the earlier measure, right on the next one. Option = nearest quarter note, Control = exactly where you drop it. Hover + press Delete to remove.';

  // Hover → track which divider is "armed" so the global Delete handler
  // knows which one to remove. mouseenter/leave fire even when the
  // divider's hit box overlaps siblings, unlike :hover-only CSS rules.
  node.addEventListener('mouseenter', () => { hoveredSectionDividerIdx = idx; });
  node.addEventListener('mouseleave', () => {
    if (hoveredSectionDividerIdx === idx) hoveredSectionDividerIdx = null;
  });

  // Right-click also deletes — kept for muscle memory from earlier rounds.
  node.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.ctrlKey) return;                  // Control-drag (exact placement) is a right-click on a Mac: do not delete
    deleteSectionDividerAt(idx);
  });

  node.addEventListener('mousedown', (ev) => {
    ev.stopPropagation();
    downX = ev.clientX;
    const downInStrip = isInSectionStrip(ev.clientY);
    lastTouchedDividerT = automationSections[idx] ? automationSections[idx].t : null;
    dragging = false;
    startTime = automationSections[idx]?.t || 0;
    const onMove = (mv) => {
      const dx = mv.clientX - downX;
      if (!dragging && Math.abs(dx) < 3) return;
      dragging = true;
      const dur = songDurationSec();
      // Drag math is in VISIBLE-WINDOW seconds, not whole-song seconds.
      // When zoomed in to a 10-s window the same pixel moves the divider
      // 20x more finely than at zoom=1; without this, dragging a single
      // pixel jumps the divider by full-song proportion.
      const { span } = getViewWindow(dur);
      const r = overlay.getBoundingClientRect();
      const newT = Math.max(0, Math.min(dur, startTime + (dx / r.width) * span));
      // the marker follows the pointer measure by measure (snapSectionDirected), not freely
      const liveZoom = (dur > 0 && span > 0) ? (dur / span) : 1;
      lastMods = { alt: mv.altKey, exact: mv.ctrlKey || mv.shiftKey };
      automationSections[idx].t = snapSectionDrag(newT, startTime, lastMods, {
        maxWindow: Math.max(0.05, Math.min(2.0, span * 0.04)), allowBeatFallback: liveZoom < 10 });
      lastDragRawT = newT;
      // Live reposition matches the visible-window mapping the rest of the
      // lane uses, so the divider tracks the cursor on zoomed timelines.
      node.style.left = timePctInView(automationSections[idx].t, dur) + '%';
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      // Marker strip (2026-10-28): a plain click on a divider up in the
      // strip deletes it.
      if (!dragging && downInStrip) { deleteSectionDividerAt(idx); return; }
      if (dragging) {
        // The dropped marker snaps to the beat grid (snapSectionDirected): the
        // measure line on the side it was dragged to, the beat grid past ~10x
        // zoom, where the user is fine-tuning a loop boundary.
        const dur = songDurationSec();
        const { span } = getViewWindow(dur);
        const zoomFactor = (dur > 0 && span > 0) ? (dur / span) : 1;
        const dynWindow = Math.max(0.05, Math.min(2.0, span * 0.04));
        const allowBeatSnap = zoomFactor < 10;
        const snappedT = snapSectionDrag(
          lastDragRawT != null ? lastDragRawT : automationSections[idx].t, startTime, lastMods,
          { maxWindow: dynWindow, allowBeatFallback: allowBeatSnap }
        );
        automationSections[idx].t = snappedT;
        // Slide-over-merge: if the dragged divider landed within 0.4 s of
        // ANOTHER divider, that's a "remove the underlying one" gesture.
        // Per user spec: "If sliding a separator over the top of an
        // existing separator, this is the same as removing the underlying
        // separator." Look for the closest other section and, if it's
        // within the merge window, drop it. The dragged one wins (keeps
        // its color/label).
        const MERGE_WINDOW = 0.4;
        const myTime = automationSections[idx].t;
        lastTouchedDividerT = myTime;
        for (let j = automationSections.length - 1; j >= 0; j--) {
          if (j === idx) continue;
          if (Math.abs(automationSections[j].t - myTime) < MERGE_WINDOW) {
            automationSections.splice(j, 1);
            if (j < idx) idx--;        // index shifts left
          }
        }
        automationSections.sort((a, b) => a.t - b.t);
        renderAutomationLane();
        markAutomationDirty();
        // If the LOOPER is currently engaged and the moved divider was a
        // bound of the looped section (either its start divider or its
        // end divider), re-engage with the new bounds. Otherwise the
        // user is dragging boundaries on a different section and the
        // loop is unrelated.
        if (sectionLooperActive && sectionLooperRange) {
          const playheadT = currentPlayheadSec();
          const rawRange = looperRawRange(playheadT, looperExtra ? sectionLooperRange.firstIdx : undefined);
          const newRange = rawRange && downbeatLockRange(rawRange);
          if (newRange && (
            Math.abs(newRange.startT - sectionLooperRange.startT) > 0.001 ||
            Math.abs(newRange.endT   - sectionLooperRange.endT)   > 0.001
          )) {
            sectionLooperRange = newRange;
            newRange.origStartT = rawRange.startT;
            newRange.origEndT = rawRange.endT;
            setLooperLabel(newRange);
            // Re-setup with the new bounds — generation counter in
            // setupSeamlessLoop guarantees the OLD buffer sources are
            // aborted, AND the latest tearDown call would have killed
            // them anyway. We don't tearDown explicitly here because
            // setupSeamlessLoop's generation bump + fresh wiring is
            // enough; the previous gen's sources stop at next event tick.
            tearDownSeamlessLoop();
            setupSeamlessLoop(newRange.startT, newRange.endT).catch(err =>
              console.warn('[loop] re-setup after divider drag failed:', err)
            );
          }
        }
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

// Per-song section markers ({t, color: 1..9}). Loaded alongside automation
// events and persisted in the same metadata.json save.
let automationSections = [];

// Hover-tracked deletion for section dividers.
//   Mouse enters a divider → highlight + remember idx
//   Mouse leaves          → unhighlight + forget
//   Delete / Backspace    → if a divider is currently hovered, remove it
//                           (previous section extends through what was
//                            the following section)
// Click + drag on the divider still moves it.
let hoveredSectionDividerIdx = null;

function setupSectionDividerKeyboard() {
  window.addEventListener('keydown', (e) => {
    if (hoveredSectionDividerIdx == null) return;
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    const tgt = e.target;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' ||
                tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
    e.preventDefault();
    deleteSectionDividerAt(hoveredSectionDividerIdx);
    hoveredSectionDividerIdx = null;
  });
}

// Per-song count-in flag. When true, pressing Play first plays 4 clicks at
// the song's BPM, then starts audio (and turns off the click track if it
// was on). Stored alongside automation in metadata.json so the count-in is
// remembered across sessions.
let automationCountIn = false;

// THE LOOP SAVED WITH THE SONG (Bill 2026-12-12): "save how a section or sections are looped at the time of saving - store this
// with the song so the song starts and enters the loop and executes the looping until the count is done or until the user
// presses the looper off and then the song continues to the end." automationLoop is {startT, endT, extra, cycles} (cycles 0 =
// until LOOPER is pressed off) or null. Only your own hand on the LOOPER button and its - / + changes it; the count running out
// does not (the song stays as you saved it). Playing the song engages it when the playhead reaches it (savedLoopTick).
let automationLoop = null;
let savedLoopSpent = false;          // the saved loop has been engaged on this pass: it will not engage again until the song is played from before it
function loopNorm(o) {
  if (!o || !Number.isFinite(o.startT) || !Number.isFinite(o.endT) || !(o.endT > o.startT)) return null;
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return { startT: r3(o.startT), endT: r3(o.endT), extra: Math.max(0, parseInt(o.extra, 10) || 0), cycles: Math.max(0, parseInt(o.cycles, 10) || 0) };
}

// LOOPER state. When `sectionLooperActive` is true, audio plays through a
// per-stem Web Audio AudioBufferSourceNode with `loop=true` — sample-
// accurate looping with NO decoder gap. The MediaElement keeps advancing
// (its audio path is disconnected from stripGain so it's silent) so the
// existing timeline / automation sync code keeps working.
let sectionLooperActive = false;
let sectionLooperRange  = null;
let looperExtra         = 0;    // sections looped together with the first one (the - / + beside LOOPER)
let loopBufferSources   = {};   // chan → AudioBufferSourceNode
let loopStartedAtCtxT   = 0;
let loopInitialOffset   = 0;
let loopPlaybackRate    = 1;    // media playbackRate captured at engage (SEMI/FINE)
let loopSyncTimer       = null; // keeps MediaElements pinned to the loop position

// Find the section that contains time `t` — returns {startT, endT, color}.
// If `t` is between two section boundaries, this is the band running from
// the prior section's end to the next section's end. If no sections exist,
// returns null. If t is past the last section, the range extends to song end.
// The LOOPER's span before the downbeat lock: the section at t, and the
// next looperExtra sections with it (Bill 2026-11-30: "this and the next
// $count sections looped together"). `idx` names the first section by its
// number from the top of the song instead of by t: while a span of several
// sections loops, the playhead may be in any of them.
let looperIdxHint = null;     // set while the saved loop engages: the first section by its number (savedLoopTick)
function looperRawRange(t, idx) {
  if (idx == null && looperIdxHint != null) idx = looperIdxHint;
  const cuts = (automationSections || []).slice().sort((a, b) => a.t - b.t);
  if (!cuts.length) return null;
  const ends = cuts.map(c => c.t);
  const dur = songDurationSec();
  if (dur > ends[ends.length - 1]) ends.push(dur);      // the tail after the last divider
  const i = Number.isInteger(idx) && idx < ends.length ? idx : ends.findIndex((e, k) => t >= (k ? ends[k - 1] : 0) && t < e);
  if (i < 0) return null;
  const last = Math.min(i + looperExtra, ends.length - 1);
  return { startT: i ? ends[i - 1] : 0, endT: ends[last], color: cuts[i] ? cuts[i].color : null, firstIdx: i, sections: last - i + 1 };
}
// LOOPER DASHBOARD (Bill 2026-11-30): while the LOOPER is on, which cycle is
// playing, how far into it the playhead is, and how long the loop has played.
// A cycle is counted each time the playhead goes back to the top, so it also
// counts with the MPL drums, where no audio buffers loop. The tick stops
// itself once the LOOPER is off, whichever way it went off.
let looperCycles = Infinity;       // times round the loop before LOOPER lets go (the - / + left of LOOPER); Infinity = until it is turned off (Bill 2026-12-07)
let looperHandoffOverride = null;  // where the song goes on from when the cycles run out: the end of the looped span
let looperDash = null;   // { cycle, total, lastPos, lastAt, timer }
const mmss = (sec) => { const n = Math.max(0, Math.floor(sec)); return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0'); };
function looperDashStart() {
  if (looperDash) clearInterval(looperDash.timer);
  looperDash = { cycle: 1, total: 0, lastPos: null, lastAt: performance.now(), timer: setInterval(looperDashTick, 200) };
  looperDashTick();
}
// THE GREEN BORDERS (Bill 2026-12-02): "I need looper to show it is pressed with a big green border that matches the color
// and size of the looped area ... If a loop is playing, color the loop in green border also, color the looper pane in green
// border. When looper is off, all of these borders go away." The LOOPER button's own border comes with its `active` class
// (styles.css); here the LOOPER pane and the LoopList button of the loop that is on get theirs. Called by the dashboard's
// tick, which runs while the LOOPER is on and once more when it has gone off, whichever way it went off.
function paintLooperBorders() {
  const r = sectionLooperRange, on = !!(sectionLooperActive && r), base = currentSong && currentSong.folderName;
  const card = document.querySelector('.looper-card'), seam = document.getElementById('loop-seam-panel');
  if (card) card.classList.toggle('looper-on', on);
  if (seam) seam.classList.toggle('looper-on', on);        // "The Looper Seam should be highlighted in looper"
  const dash = document.getElementById('looper-dash');
  if (dash) dash.classList.toggle('looper-on', on);        // the cycle / time pane too (Bill 2026-12-04: a border round each looper pane)
  const near = (b, s, e) => Math.abs(+b.dataset.startT - s) < 0.6 && Math.abs(+b.dataset.endT - e) < 0.6;
  document.querySelectorAll('.loop-bank-btn').forEach(b => {
    b.classList.toggle('loop-playing', on && b.dataset.base === base && (near(b, r.startT, r.endT) || near(b, r.origStartT, r.origEndT)));
  });
}
function looperDashTick() {
  const d = looperDash, r = sectionLooperRange, el = document.getElementById('looper-dash');
  paintLooperBorders();
  if (!d || !el) return;
  if (!sectionLooperActive || !r) { clearInterval(d.timer); clearTimeout(d.exitTimer); looperDash = null; el.style.display = 'none'; return; }
  const now = performance.now(), len = r.endT - r.startT;
  const pos = Math.min(len, Math.max(0, currentPlayheadSec() - r.startT));
  if (isPlaying) {
    d.total += (now - d.lastAt) / 1000;
    if (d.lastPos != null && pos < d.lastPos - len / 2) d.cycle++;
    d.lastPos = pos;
  }
  d.lastAt = now;
  // The cycles are used up: in the last one, a moment before it wraps, set the exit for the wrap itself.
  if (isPlaying && Number.isFinite(looperCycles) && d.cycle >= looperCycles && !d.exitTimer && len - pos <= 0.45) {
    const ae = Object.values(audioElements).find(a => a && audioHasSrc(a)), rate = (ae && ae.playbackRate) || 1;
    d.exitTimer = setTimeout(() => {
      if (looperDash !== d || !sectionLooperActive || !sectionLooperRange) return;
      looperHandoffOverride = sectionLooperRange.endT;       // on from the end of the section, not from the top of it
      toggleSectionLooper();                                  // the same as pressing LOOPER again
      looperHandoffOverride = null;
    }, Math.max(0, (len - pos) / rate * 1000));
  }
  document.getElementById('looper-dash-cycle').textContent = d.cycle + (Number.isFinite(looperCycles) ? ' / ' + looperCycles : '');
  document.getElementById('looper-dash-pos').textContent = mmss(pos);
  document.getElementById('looper-dash-len').textContent = '/ ' + mmss(len);
  document.getElementById('looper-dash-total').textContent = mmss(d.total);
  el.style.display = '';
}
// The - / + beside LOOPER. A LOOPER that is on takes the new span at once,
// from the same first section; it stops at the last section of the song.
function setLooperExtra(n) {
  looperExtra = Math.max(0, n);
  const raw = sectionLooperActive && sectionLooperRange ? looperRawRange(currentPlayheadSec(), sectionLooperRange.firstIdx) : null;
  if (raw) {
    looperExtra = raw.sections - 1;
    const nr = downbeatLockRange(raw);
    nr.origStartT = raw.startT;
    nr.origEndT = raw.endT;
    sectionLooperRange = nr;
    setLooperLabel(nr);
    if (isPlaying) setupSeamlessLoop(nr.startT, nr.endT).catch(err => console.warn('[loop] re-arm failed:', err));
    renderSeamEditor();
  }
  renderLooperExtra();
}
// The - / + left of LOOPER: how many cycles before it lets go. Down from ∞ (the default: until it is turned off):
// 64, 32, 16, 8, 4, 2, 1. Never 0: down is greyed out at 1, up at ∞ (Bill 2026-12-07).
const LOOPER_CYCLE_STEPS = [1, 2, 4, 8, 16, 32, 64, Infinity];
function setLooperCycles(n) {
  looperCycles = LOOPER_CYCLE_STEPS.includes(n) ? n : Infinity;
  n = looperCycles;
  const el = document.getElementById('looper-cycles-count');
  if (el) { el.textContent = Number.isFinite(n) ? String(n) : '∞'; el.classList.toggle('on', Number.isFinite(n)); }
  const up = document.getElementById('btn-looper-cycles-more'), down = document.getElementById('btn-looper-cycles-less');
  if (up) up.disabled = n === Infinity;
  if (down) down.disabled = n === 1;
  const d = looperDash;
  if (d) { clearTimeout(d.exitTimer); d.exitTimer = null; }     // re-decided on the next tick
}
function renderLooperExtra() {
  const el = document.getElementById('looper-extra-count');
  if (!el) return;
  el.textContent = String(looperExtra + 1);                       // sections looped together: 1 = this one alone
  el.classList.toggle('on', looperExtra > 0);
  const less = document.getElementById('btn-looper-less');
  if (less) less.disabled = looperExtra <= 0;                     // at least one section
}
// LOOPER on: a heavy frame on the timeline round what is looping.
function renderLooperFrame() {
  paintSavedLoopPending();
  const bands = document.getElementById('midi-lane-bands');
  if (!bands) return;
  bands.querySelectorAll('.looper-frame').forEach(e => e.remove());
  const pend = savedLoopPendingRange(), r = sectionLooperActive ? sectionLooperRange : pend, dur = songDurationSec();
  if (!(sectionLooperActive || pend) || !r || !dur) return;
  const { s: vs, e: ve, span } = getViewWindow(dur);
  const t0 = Math.max(r.startT, vs), t1 = Math.min(r.endT, ve);
  if (t1 <= t0) return;
  const f = document.createElement('div');
  f.className = 'looper-frame' + (r.startT < vs ? ' cut-left' : '') + (r.endT > ve ? ' cut-right' : '');
  f.style.left = ((t0 - vs) / span) * 100 + '%';
  f.style.width = ((t1 - t0) / span) * 100 + '%';
  bands.appendChild(f);
}
// What SAVE stores: the loop as it stands now. Called after your own press of LOOPER (on: this loop; off: no loop) or of a - / +.
function loopDraftSync(off) {
  const r = sectionLooperRange;
  if (off) automationLoop = null;
  else if (sectionLooperActive && r && !window.spiralSavedMutes) {      // the drum spiral's loops are not the song's
    automationLoop = loopNorm({ startT: r.origStartT != null ? r.origStartT : r.startT, endT: r.origEndT != null ? r.origEndT : r.endT,
      extra: Math.max(0, (r.sections || 1) - 1), cycles: Number.isFinite(looperCycles) ? looperCycles : 0 });
  } else if (automationLoop) automationLoop = loopNorm({ ...automationLoop, cycles: Number.isFinite(looperCycles) ? looperCycles : 0 });   // LOOPER off: only the count follows
  markAutomationDirty();
  renderLooperFrame();
}
// A saved loop that has not engaged yet (the song is loaded, or playing towards it) shows as LOOPER on: green button, green frame on
// its section, the LOOPER pane bordered (Bill 2026-12-12: the song opens with the looper on and its section in a green border).
let savedLoopPaintKey = '';
function savedLoopPendingRange() {
  const L = automationLoop;
  if (!L || sectionLooperActive || savedLoopSpent || window.spiralSavedMutes || !currentSong || currentSong.folderName !== automationCurrentBase) return null;
  return { startT: L.startT, endT: L.endT, cycles: L.cycles };
}
function paintSavedLoopPending() {
  if (sectionLooperActive) return;
  const p = savedLoopPendingRange();
  const btn = document.getElementById('btn-section-looper'), card = document.querySelector('.looper-card'), label = document.getElementById('looper-section-text');
  if (btn) btn.classList.toggle('active', !!p);
  if (card) card.classList.toggle('looper-on', !!p);
  if (label && p) {
    label.textContent = `saved loop · ${p.startT.toFixed(2)}s → ${p.endT.toFixed(2)}s · ${p.cycles ? p.cycles + ' time' + (p.cycles === 1 ? '' : 's') : 'until LOOPER is off'} — waiting for it`;
    label.classList.add('looper-active-label');
  }
}
// Play enters the saved loop: when the playhead gets to its start (or the song is played from inside it) LOOPER goes on with the
// saved count; the count running out, or LOOPER pressed off, lets the song go on to the end. It engages once per pass.
// Its first section is the one whose divider is at the loop's start (looperIdxHint tells looperRawRange so, whichever section the playhead is in).
function savedLoopTick() {
  const L = automationLoop;
  const pk = JSON.stringify(savedLoopPendingRange());
  if (pk !== savedLoopPaintKey) { savedLoopPaintKey = pk; renderLooperFrame(); }      // the waiting loop's green border comes and goes with the state
  if (!L || sectionLooperActive || window.spiralSavedMutes) return;
  if (!currentSong || currentSong.folderName !== automationCurrentBase) return;
  const t = currentPlayheadSec();
  if (savedLoopSpent && t < (L.startT > 0.7 ? L.startT - 0.5 : 0.2)) savedLoopSpent = false;     // back before the loop: it waits for it again
  if (!isPlaying || countInInProgress || savedLoopSpent || t < L.startT || t >= L.endT - 0.3) return;
  const starts = [0].concat((automationSections || []).map(c => c.t).sort((a, b) => a - b));
  const i = starts.findIndex(x => Math.abs(x - L.startT) < 0.3);
  if (i < 0) return;                                                            // the dividers have moved since the save: no loop here
  savedLoopSpent = true;
  looperExtra = L.extra; renderLooperExtra(); setLooperCycles(L.cycles || Infinity);
  looperIdxHint = i;
  try { toggleSectionLooper(); } finally { looperIdxHint = null; }
}
setInterval(savedLoopTick, 50);
function toggleSectionLooper(forcedRange) {          // forcedRange: the drum spiral's loop (drum-spiral.js), in place of the song's section here
  const btn = document.getElementById('btn-section-looper');
  const label = document.getElementById('looper-section-text');
  if (!sectionLooperActive) {
    const t = currentPlayheadSec();
    // the LOOPER button passes its click event here: only a real range (startT and endT numbers) counts
    const forced = forcedRange && Number.isFinite(forcedRange.startT) && Number.isFinite(forcedRange.endT) ? forcedRange : null;
    const rawRange = forced || looperRawRange(t);
    if (!rawRange) {
      if (label) label.textContent = 'no section here';
      return;
    }
    // Loop edges lock to the nearest downbeats (whole bars); the marker
    // times are kept so "Write to markers" can move the dividers there.
    const range = downbeatLockRange(rawRange);
    sectionLooperRange = range;
    sectionLooperActive = true;
    looperDashStart();
    songMixLoopStart();   // what is changed on the strips during the loop is not the song's (song-mix.js)
    if (btn) btn.classList.add('active');
    if (label) label.classList.add('looper-active-label');
    setLooperLabel(range);
    sectionLooperRange.origEndT = rawRange.endT;
    sectionLooperRange.origStartT = rawRange.startT;
    showSeamPanel(true);
    // Transport stopped (Bill 2026-11-06): only ARM the loop. Starting the
    // BufferSources here played the section on its own with isPlaying
    // false, so the transport had no way to stop it. Play engages it.
    if (!isPlaying) {
      if (label) label.textContent = label.textContent + ' — armed, press Play';
      return;
    }
    setupSeamlessLoop(range.startT, range.endT).catch(err =>
      console.warn('[loop] seamless setup failed (will fall back to seek):', err)
    );
  } else {
    sectionLooperActive = false;
    sectionLooperRange = null;
    if (btn) btn.classList.remove('active');
    if (label) {
      label.textContent = 'play through';
      label.classList.remove('looper-active-label', 'looper-recording-disabled');
    }
    showSeamPanel(false);
    tearDownSeamlessLoop();
    songMixLoopEnd();
    renderLooperFrame();
  }
}

// ── Seam nudge (Bill 2026-07-30, Wicked Game): live takes drift from the
// stored bpm, so a section marker placed on a novelty peak can sit a beat
// off the musical bar — the loop then stumbles over an extra beat at the
// seam. These trim the RUNNING loop's end by ±1 beat (instant, ear-
// driven), and "set marker" writes the fix back to the section divider
// so SAVE makes it permanent.
function loopSeamNudge(dir) {
  if (!sectionLooperActive || !sectionLooperRange) return;
  const v = currentSong || {};
  const bpm = v.practiceBpm || v.bpm || 120;
  const beat = 60 / bpm;
  const newEnd = sectionLooperRange.endT + dir * beat;
  if (newEnd <= sectionLooperRange.startT + beat) return;
  sectionLooperRange.endT = newEnd;
  const label = document.getElementById('looper-section-text');
  if (label) {
    const trim = ((sectionLooperRange.endT - sectionLooperRange.origEndT) / beat).toFixed(1).replace(/\.0$/, '');
    label.textContent = `${sectionLooperRange.startT.toFixed(1)}s → ${sectionLooperRange.endT.toFixed(1)}s (seam ${trim > 0 ? '+' : ''}${trim} beat)`;
  }
  setupSeamlessLoop(sectionLooperRange.startT, sectionLooperRange.endT).catch(() => {});
  renderSeamEditor();
  renderLooperFrame();
}
// "Write to markers": move the dividers that bound the loop to the adjusted
// start / end (seam editor ms nudges, snaps, ±beat). SAVE persists.
function loopSeamWrite() {
  const r = sectionLooperRange;
  if (!sectionLooperActive || !r) return;
  const near = (t) => (automationSections || []).find(x => Math.abs(x.t - t) < 0.05);
  const round = (t) => Math.round(t * 10000) / 10000;
  const done = [], missing = [];
  if (r.origEndT != null && Math.abs(r.endT - r.origEndT) > 1e-6) {
    const m = near(r.origEndT);
    if (m) { m.t = round(r.endT); r.origEndT = r.endT; done.push(`end → ${m.t.toFixed(3)}s`); }
    else missing.push('end (the loop runs to the end of the song)');
  }
  if (r.origStartT != null && Math.abs(r.startT - r.origStartT) > 1e-6) {
    const m = r.origStartT > 0.001 ? near(r.origStartT) : null;
    if (m) { m.t = round(r.startT); r.origStartT = r.startT; done.push(`start → ${m.t.toFixed(3)}s`); }
    else missing.push('start (the loop starts at the top of the song)');
  }
  if (!done.length && !missing.length) { showToast('The loop edges already match the markers.'); return; }
  if (done.length) {
    automationSections.sort((a, b) => a.t - b.t);
    automationDirty = true;
    try { markAutomationDirty(); } catch (e) {}
    try { renderAutomationLane(); refreshAutomationToolbar(); } catch (e) {}
  }
  showToast((done.length ? 'Moved divider ' + done.join(', ') + ' — press SAVE to keep it.' : '') +
            (missing.length ? ' No divider to move at the ' + missing.join(' or ') + '.' : ''));
}

// ─── Loop seam editor (Bill 2026-10-28) ─────────────────────────────────
// While LOOPER runs: the drum stem around the loop END (orange) laid over
// the drum stem around the loop START (blue), both centred on the wrap and
// drawn sample by sample, so the hits that meet at the seam can be lined
// up. START / END nudge ±1 / ±10 ms or snap to the nearest drum attack;
// each change re-arms the running loop. "Write to markers" moves the
// dividers; SAVE keeps them.
const SEAM_KEEP_SEC = 0.75;   // audio kept either side of each edge
let seamView = null;          // { sr, half, startT, endT, chan, startData, endData }
let seamRearmTimer = null;

function captureSeamView(items, startT, endT) {
  const it = items.find(x => x.chan === 'drums') || items[0];
  if (!it) { seamView = null; return; }
  const fb = it.fullBuffer, sr = it.sr, nch = fb.numberOfChannels;
  const half = Math.round(SEAM_KEEP_SEC * sr);
  const slice = (centerT) => {
    const c = Math.round(centerT * sr);
    const out = new Float32Array(2 * half);
    for (let ch = 0; ch < nch; ch++) {
      const d = fb.getChannelData(ch);
      for (let i = 0; i < 2 * half; i++) {
        const k = c - half + i;
        if (k >= 0 && k < d.length) out[i] += d[k] / nch;
      }
    }
    return out;
  };
  seamView = { sr, half, startT, endT, chan: it.chan, startData: slice(startT), endData: slice(endT) };
}

function showSeamPanel(on) {
  const p = document.getElementById('loop-seam-panel');
  if (!p) return;
  p.style.display = on ? '' : 'none';
  if (!on) { seamView = null; return; }
  renderSeamEditor();
}

function seamWindowSec() {
  const sel = document.getElementById('seam-window');
  const ms = sel ? parseInt(sel.value, 10) : 150;
  return (ms > 0 ? ms : 150) / 1000;
}

function renderSeamEditor() {
  const panel = document.getElementById('loop-seam-panel');
  if (!panel || panel.style.display === 'none') return;
  const r = sectionLooperRange;
  const info = document.getElementById('seam-info');
  if (r && info) {
    const v = currentSong || {};
    const bpm = v.practiceBpm || v.bpm || 0;
    const len = r.endT - r.startT;
    const beats = bpm ? ` = ${(len / (60 / bpm)).toFixed(2)} beats @ ${Math.round(bpm)} BPM` : '';
    info.textContent = `start ${r.startT.toFixed(3)}s · end ${r.endT.toFixed(3)}s · length ${len.toFixed(3)}s${beats}` +
                       (seamView ? ` · showing ${seamView.chan}` : '');
  }
  const cv = document.getElementById('seam-canvas');
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.fillStyle = '#0d1117'; g.fillRect(0, 0, W, H);
  const mid = H / 2, cx = W / 2;
  const win = seamWindowSec();
  // ms grid
  const step = win <= 0.03 ? 0.005 : win <= 0.06 ? 0.01 : win <= 0.2 ? 0.025 : 0.1;
  g.fillStyle = 'rgba(255,255,255,0.35)'; g.font = '10px sans-serif'; g.textAlign = 'center';
  for (let t = -Math.floor(win / step) * step; t <= win + 1e-9; t += step) {
    const x = cx + (t / win) * (W / 2);
    g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(Math.round(x), 0, 1, H);
    if (Math.abs(t) > 1e-9) { g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillText(`${t > 0 ? '+' : ''}${Math.round(t * 1000)}`, x, H - 3); }
  }
  g.fillStyle = 'rgba(255,255,255,0.06)'; g.fillRect(0, Math.round(mid), W, 1);
  if (!seamView || !r) {
    g.fillStyle = 'rgba(255,255,255,0.6)'; g.textAlign = 'center';
    g.fillText('waiting for the loop audio…', cx, mid - 6);
    return;
  }
  const sv = seamView, sr = sv.sr;
  // Sample index into a slice for time x (s) relative to edge edgeT.
  const idxOf = (centerT, edgeT, x) => sv.half + Math.round((edgeT + x - centerT) * sr);
  // Normalise to the loudest sample on screen (either wave).
  let peak = 1e-4;
  for (const [data, c, e] of [[sv.endData, sv.endT, r.endT], [sv.startData, sv.startT, r.startT]]) {
    const a = Math.max(0, idxOf(c, e, -win)), b = Math.min(data.length, idxOf(c, e, win));
    for (let i = a; i < b; i++) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
  }
  const amp = (H / 2 - 12) / peak;
  // pass 'faint' = the part of each wave the loop does NOT play (the song
  // carrying on past the end / leading into the start); pass 'bold' = the
  // part that plays. Faint first so both bold halves sit on top.
  const draw = (data, centerT, edgeT, rgb, boldLeft, pass) => {
    for (let px = 0; px < W; px++) {
      const x0 = ((px / W) * 2 - 1) * win, x1 = (((px + 1) / W) * 2 - 1) * win;
      const plays = boldLeft ? (x0 < 0) : (x0 >= 0);
      if ((pass === 'bold') !== plays) continue;
      let i0 = idxOf(centerT, edgeT, x0), i1 = Math.max(i0 + 1, idxOf(centerT, edgeT, x1));
      if (i1 <= 0 || i0 >= data.length) continue;
      i0 = Math.max(0, i0); i1 = Math.min(data.length, i1);
      let lo = 0, hi = 0;
      for (let i = i0; i < i1; i++) { const v = data[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      g.fillStyle = `rgba(${rgb},${plays ? 0.95 : 0.4})`;
      const y0 = mid - hi * amp, y1 = mid - lo * amp;
      g.fillRect(px, y0, 1, Math.max(1, y1 - y0));
    }
  };
  for (const pass of ['faint', 'bold']) {
    draw(sv.endData, sv.endT, r.endT, '255,159,67', true, pass);      // plays BEFORE the wrap
    draw(sv.startData, sv.startT, r.startT, '79,179,255', false, pass); // plays AFTER the wrap
  }
  g.fillStyle = '#ffffff'; g.fillRect(Math.round(cx) - 1, 0, 2, H);
  g.textAlign = 'left'; g.fillStyle = 'rgba(255,159,67,0.95)'; g.fillText('← loop end', 6, 12);
  g.textAlign = 'right'; g.fillStyle = 'rgba(79,179,255,0.95)'; g.fillText('loop start →', W - 6, 12);
}

// Re-arm the running loop with the edited edges (debounced so a burst of
// clicks re-decodes once). The editor redraws immediately from the audio
// it already holds.
function seamRearm() {
  renderSeamEditor();
  clearTimeout(seamRearmTimer);
  seamRearmTimer = setTimeout(() => {
    const r = sectionLooperRange;
    if (!sectionLooperActive || !r) return;
    const label = document.getElementById('looper-section-text');
    if (label) label.textContent = `${r.startT.toFixed(3)}s → ${r.endT.toFixed(3)}s (seam edited — Write to markers, then SAVE)`;
    setupSeamlessLoop(r.startT, r.endT).catch(err => console.warn('[seam] re-arm failed:', err));
  }, 250);
}

function seamNudge(edge, ms) {
  const r = sectionLooperRange;
  if (!sectionLooperActive || !r) return;
  const d = ms / 1000, round = (t) => Math.round(t * 100000) / 100000;
  if (edge === 'start') {
    const v = round(Math.max(0, r.startT + d));
    if (v >= r.endT - 0.25) return;
    r.startT = v;
  } else {
    const dur = songDurationSec() || Infinity;
    const v = round(Math.min(dur, r.endT + d));
    if (v <= r.startT + 0.25) return;
    r.endT = v;
  }
  seamRearm();
}

// Onset near relT (s, relative to the slice centre): the biggest 2 ms
// rise in the 1 ms envelope within ±win, walked back to where the hit
// starts (15 % of its level). Returns seconds relative to the centre, or
// null when nothing stands out.
function findOnsetNear(data, sr, half, relT, win) {
  const sm = Math.max(1, Math.round(sr * 0.001)), lag = 2 * sm;
  const c = half + Math.round(relT * sr), w = Math.round(win * sr);
  const a = Math.max(lag + sm, c - w), b = Math.min(data.length - 1, c + w);
  const env = (i) => { let m = 0; for (let k = i - sm; k <= i; k++) { const v = Math.abs(data[k]); if (v > m) m = v; } return m; };
  let best = 0, bi = -1;
  const stride = Math.max(1, Math.round(sm / 4));
  for (let i = a; i <= b; i += stride) {
    const rise = env(i) - env(i - lag);
    if (rise > best) { best = rise; bi = i; }
  }
  if (bi < 0 || best < 0.01) return null;
  const lvl = env(bi);
  let j = bi;
  const back = Math.max(1, Math.round(sm / 8));
  while (j > a - lag && env(j) > 0.15 * lvl) j -= back;
  return (j - half) / sr;
}

function seamSnap(edge) {
  const r = sectionLooperRange, sv = seamView;
  if (!sectionLooperActive || !r) return;
  if (!sv) { showToast('Still loading the loop audio — try again in a moment.'); return; }
  const isStart = edge === 'start';
  const data = isStart ? sv.startData : sv.endData;
  const centerT = isStart ? sv.startT : sv.endT;
  const cur = isStart ? r.startT : r.endT;
  const rel = findOnsetNear(data, sv.sr, sv.half, cur - centerT, 0.03);
  if (rel == null) { showToast(`No clear drum hit within 30 ms of the loop ${edge}.`); return; }
  const t = Math.round((centerT + rel) * 100000) / 100000;
  if (isStart) { if (t >= r.endT - 0.25) return; r.startT = Math.max(0, t); }
  else { if (t <= r.startT + 0.25) return; r.endT = t; }
  seamRearm();
}

document.addEventListener('click', (e) => {
  const t = e.target;
  if (!t || !t.closest) return;
  const nb = t.closest('[data-seam]');
  if (nb) { const [edge, ms] = nb.dataset.seam.split(':'); seamNudge(edge, parseFloat(ms)); return; }
  const sb = t.closest('[data-seam-snap]');
  if (sb) { seamSnap(sb.dataset.seamSnap); return; }
});
document.addEventListener('change', (e) => {
  if (e.target && e.target.id === 'seam-window') renderSeamEditor();
});
window.addEventListener('resize', () => { try { renderSeamEditor(); } catch (e) {} });

// ─── Beat grid cache, downbeats, bar nudges (Bill 2026-10-28) ───────────
// The visualizer beat-tracks the drums stem (beats + which beat is the 1,
// from the kick). The first load saves that grid to metadata.json; later
// loads use the saved one, so markers, the looper and the click agree.
let cachedBeatGrid = null;          // { base, grid } from metadata.json
let beatGridMetaLoadedFor = null;   // song whose metadata has been read
let pendingComputedGrid = null;     // computed before the metadata arrived
let lastTouchedDividerT = null;     // divider the arrow keys act on

function applyCachedBeatGrid() {
  if (!cachedBeatGrid || !currentSong || currentSong.folderName !== cachedBeatGrid.base) return false;
  const g = window.songBeatGrid;
  if (g && g.source === 'cached' && g.base === cachedBeatGrid.base) return true;
  const c = cachedBeatGrid.grid, b = c.beats;
  const period = b.length > 1 ? (b[b.length - 1] - b[0]) / (b.length - 1) : 60 / (c.bpm || 120);
  window.songBeatGrid = {
    bpm: c.bpm || 60 / period, period, phase: b[0], beats: b.slice(),
    downbeat: (c.downbeat | 0), source: 'cached', fit: c.fit || 'drums', base: cachedBeatGrid.base,
  };
  return true;
}
function saveComputedBeatGrid(base, g) {
  if (!g || g.fit !== 'drums' || !Array.isArray(g.beats) || g.beats.length < 8) return;
  // The fit can put the first beat a few ms before 0 s, and the server refuses
  // a grid with a beat before 0, so such a song never got its grid saved (nine
  // songs, found 2026-11-30). That beat moves to 0; earlier ones are dropped,
  // the downbeats staying where they are.
  const beats = g.beats.map(t => Math.round(t * 1000) / 1000);
  let downbeat = g.downbeat | 0;
  if (beats.length > 1 && beats[0] < 0 && beats[0] > -0.05 && beats[1] > 0) beats[0] = 0;
  while (beats.length && beats[0] < 0) { beats.shift(); downbeat = (downbeat + 3) % 4; }
  const body = {
    beats, downbeat, bpm: Math.round((g.bpm || 0) * 100) / 100,
    source: g.source || '', fit: g.fit,
  };
  fetch(`/api/song/${encodeURIComponent(base)}/beat-grid`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(r => { if (r.ok && !cachedBeatGrid) cachedBeatGrid = { base, grid: body }; }).catch(() => {});
}
function setCachedBeatGrid(base, bg) {
  beatGridMetaLoadedFor = base;
  cachedBeatGrid = (bg && Array.isArray(bg.beats) && bg.beats.length >= 8) ? { base, grid: bg } : null;
  if (applyCachedBeatGrid()) return;
  if (pendingComputedGrid && pendingComputedGrid.base === base) saveComputedBeatGrid(base, pendingComputedGrid.grid);
  pendingComputedGrid = null;
}
// Called by visualizer.js each time it fits a grid for the loaded song.
window.onSongBeatGrid = function (g) {
  if (applyCachedBeatGrid()) return;          // the saved grid wins
  const base = currentSong && currentSong.type === 'stems' ? currentSong.folderName : null;
  if (!base || !g) return;
  if (beatGridMetaLoadedFor !== base) { pendingComputedGrid = { base, grid: g }; return; }
  saveComputedBeatGrid(base, g);
};

function songDownbeats() {
  const g = window.songBeatGrid;
  if (!g || !Array.isArray(g.beats) || g.beats.length < 4) return null;
  const out = [];
  for (let k = (((g.downbeat | 0) % 4) + 4) % 4; k < g.beats.length; k += 4) out.push(g.beats[k]);
  return out.length >= 2 ? out : null;
}
// SETSTART (Bill 2026-12-07: "some songs like Relax do not start right away or on the beat ... force the 1st downbeat so
// section markers line up with the music on the measure boundaries, remove all things prior to the marker, prompt for
// confirmation"). The playhead is made the song's first downbeat: the tracked beats from the one nearest to it on are
// kept (keeping their tempo drift) and moved so that beat sits exactly at the playhead, as beat 1 of bar 1; the beats
// before it go. Every action, section marker and lyric line before it goes too (the INIT state stays; the section that
// was playing at that point moves to it, so the song still starts in a section). Times are not shifted: the audio,
// the MPL and everything after the playhead stay where they are. Saved at once, the grid and the timeline together.
function setStartPlan(T) {
  const g = window.songBeatGrid, dur = songDurationSec() || 0;
  let beats = null, bpm = (g && g.bpm) || (currentSong && (currentSong.practiceBpm || currentSong.bpm)) || 120;
  if (g && Array.isArray(g.beats) && g.beats.length >= 8) {
    const b = g.beats; let k = gridLowerBound(b, T);
    if (k > 0 && (k >= b.length || T - b[k - 1] <= b[k] - T)) k--;
    const delta = T - b[k];
    beats = b.slice(k).map(x => Math.round((x + delta) * 1000) / 1000);
  }
  if (!beats || beats.length < 8) {                    // no tracked grid (or the playhead is near its end): a regular one
    const per = (g && g.period > 0) ? g.period : 60 / bpm;
    beats = [];
    for (let t = T; t < (dur || T + 600) + per; t += per) beats.push(Math.round(t * 1000) / 1000);
  }
  if (beats.length < 8) return null;
  const period = (beats[beats.length - 1] - beats[0]) / (beats.length - 1);
  return { beats, period, bpm: Math.round((60 / period) * 100) / 100, fit: (g && g.fit) || 'drums' };
}
async function setStartAtPlayhead() {
  const base = automationCurrentBase;
  if (!base || !currentSong || currentSong.type !== 'stems') { showToast('Load a stemmed song first.'); return; }
  const T = Math.round(currentPlayheadSec() * 1000) / 1000;
  const EPS = 0.0005;
  const before = automationEvents.filter(e => e.type !== 'init' && e.t < T - EPS);
  const nLyric = before.filter(e => e.type === 'lyric-line').length, nAct = before.length - nLyric;
  const secBefore = automationSections.filter(s => s.t < T - EPS);
  const plan = setStartPlan(T);
  if (!plan) { showToast('SETSTART: too little of the song is left after the playhead to hold a beat grid.'); return; }
  const mm = Math.floor(T / 60), ss = (T - mm * 60).toFixed(2).padStart(5, '0');
  const parts = [];
  if (nAct) parts.push(`${nAct} action${nAct === 1 ? '' : 's'}`);
  if (nLyric) parts.push(`${nLyric} lyric line${nLyric === 1 ? '' : 's'}`);
  if (secBefore.length) parts.push(`${secBefore.length} section marker${secBefore.length === 1 ? '' : 's'} (the one playing here moves to this spot)`);
  if (!confirm(`Make ${mm}:${ss} the first downbeat of this song?\n\n`
    + `The beat grid starts here and bars count from this beat (about ${plan.bpm} bpm). `
    + (parts.length ? `Everything before it is removed: ${parts.join(', ')}.` : 'Nothing before it is on the timeline.')
    + `\n\nThe audio is not changed and nothing after this spot moves. It is saved at once.`)) return;
  const body = { beats: plan.beats, downbeat: 0, bpm: plan.bpm, source: 'setstart', fit: plan.fit };
  try {
    const r = await fetch(`/api/song/${encodeURIComponent(base)}/beat-grid`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || ('HTTP ' + r.status));
  } catch (er) { alert(`SETSTART: the beat grid was not saved (${er.message}). Nothing was changed.`); return; }
  cachedBeatGrid = { base, grid: body };
  window.songBeatGrid = { bpm: plan.bpm, period: plan.period, phase: plan.beats[0], beats: plan.beats.slice(), downbeat: 0, source: 'cached', fit: plan.fit, base };
  clickLastScheduledBeat = -1;
  // the section playing at T moves to T; the others before it go
  const cover = secBefore.length ? secBefore[secBefore.length - 1] : null;
  automationSections = automationSections.filter(s => s.t >= T - EPS);
  if (cover && !automationSections.some(s => s.t < T + 0.3)) { cover.t = T; automationSections.unshift(cover); }
  automationEvents = automationEvents.filter(e => e.type === 'init' || e.t >= T - EPS);
  lyricsState.placedCount = automationEvents.filter(e => e.type === 'lyric-line').length;
  lyricsState.placedStack = []; lyricsState.lastTapAt = 0; lyricsState.activeLines = [];
  automationSelectedIdx = null;
  try { renderAutomationLane(); } catch (e) {}
  try { _renderLyricDisplay(); } catch (e) {}
  markAutomationDirty();
  try { await saveAutomationForSong(base, automationEvents); }
  catch (er) { showToast(`First downbeat set at ${mm}:${ss}, but the timeline was not saved: press SAVE.`); return; }
  showToast(`First downbeat set at ${mm}:${ss}: bars now count from here` + (parts.length ? `; removed ${parts.join(', ')} before it.` : '.'));
}

function nearestIn(arr, t) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < t) lo = m + 1; else hi = m; }
  if (lo <= 0) return arr[0];
  if (lo >= arr.length) return arr[arr.length - 1];
  return (t - arr[lo - 1] <= arr[lo] - t) ? arr[lo - 1] : arr[lo];
}
// Lock a section's loop edges to the nearest downbeats and count its
// bars. Only edges within three quarters of a beat of a downbeat snap, so
// a divider you deliberately moved by a beat (Shift+arrow — the tracker
// picked the wrong 1) is left where you put it. No grid → unchanged, bars
// unknown. (Half a beat until 2026-11-30: Werewolves of London, verse 1 —
// its divider sits 0.51 beat before the bar line, so the start stayed put
// while the end snapped, and the loop ran 8 bars and half a beat.)
function downbeatLockRange(range) {
  const db = songDownbeats();
  if (!db) return { ...range, bars: null };
  const bar = (db[db.length - 1] - db[0]) / (db.length - 1);
  const snap = (t) => { const n = nearestIn(db, t); return Math.abs(n - t) <= bar * 3 / 16 ? n : t; };
  let s = snap(range.startT), e = snap(range.endT);
  if (e - s < bar * 0.5) { s = range.startT; e = range.endT; }
  // Counted along the grid, not by the song's mean bar: the tempo drifts, and
  // over a span of several sections the mean is a beat or more out.
  const at = (t) => { let i = 0; while (i < db.length - 2 && db[i + 1] <= t) i++; return i + (t - db[i]) / (db[i + 1] - db[i]); };
  const bars = Math.round((at(e) - at(s)) * 4) / 4;   // to the beat
  return { ...range, startT: s, endT: e, bars };
}
function setLooperLabel(range) {
  const label = document.getElementById('looper-section-text');
  if (!label || !range) return;
  const name = (SECTION_COLORS[range.color]?.name || 'section') + (range.sections > 1 ? ' +' + (range.sections - 1) : '');
  const bars = range.bars ? ` · ${range.bars} bar${range.bars === 1 ? '' : 's'}${Number.isInteger(range.bars) ? '' : ' (not whole bars)'}` : '';
  label.textContent = `${name}${bars} · ${range.startT.toFixed(2)}s → ${range.endT.toFixed(2)}s`;
  renderLooperFrame();
}
// After a divider moves while LOOPER runs, re-lock and re-arm the loop.
function rearmLooperFromMarkers() {
  if (!sectionLooperActive || !sectionLooperRange) return;
  const raw = looperRawRange(currentPlayheadSec(), looperExtra ? sectionLooperRange.firstIdx : undefined);
  if (!raw) return;
  const nr = downbeatLockRange(raw);
  if (Math.abs(nr.startT - sectionLooperRange.startT) < 0.001 && Math.abs(nr.endT - sectionLooperRange.endT) < 0.001) return;
  nr.origStartT = raw.startT;
  nr.origEndT = raw.endT;
  sectionLooperRange = nr;
  setLooperLabel(nr);
  setupSeamlessLoop(nr.startT, nr.endT).catch(err => console.warn('[loop] re-arm failed:', err));
  renderSeamEditor();
}
// ←/→ move the hovered (or last clicked) divider one bar; Shift = one beat.
function moveDividerByGrid(idx, dir, unit) {
  const s = automationSections[idx];
  if (!s) return;
  const g = window.songBeatGrid;
  const grid = unit === 'bar' ? songDownbeats() : (g && Array.isArray(g.beats) ? g.beats : null);
  let newT = null;
  if (grid && grid.length) {
    if (dir > 0) newT = grid.find(x => x > s.t + 0.01);
    else for (let k = grid.length - 1; k >= 0; k--) if (grid[k] < s.t - 0.01) { newT = grid[k]; break; }
  } else {
    const v = currentSong || {};
    const beat = 60 / (v.practiceBpm || v.bpm || 120);
    newT = s.t + dir * (unit === 'bar' ? 4 : 1) * beat;
  }
  if (newT == null) return;
  const sorted = automationSections.slice().sort((a, b) => a.t - b.t);
  const pos = sorted.indexOf(s);
  const prev = sorted[pos - 1], next = sorted[pos + 1];
  const dur = songDurationSec() || Infinity;
  if (newT <= (prev ? prev.t + 0.05 : 0.05) || newT >= (next ? next.t - 0.05 : dur - 0.05)) return;
  s.t = Math.round(newT * 1000) / 1000;
  lastTouchedDividerT = s.t;
  renderAutomationLane();
  markAutomationDirty();
  rearmLooperFromMarkers();
}
window.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tgt = e.target;
  if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
  let idx = (hoveredSectionDividerIdx != null && automationSections[hoveredSectionDividerIdx]) ? hoveredSectionDividerIdx : null;
  if (idx == null && lastTouchedDividerT != null) {
    const i = automationSections.findIndex(x => Math.abs(x.t - lastTouchedDividerT) < 0.001);
    if (i >= 0) idx = i;
  }
  if (idx == null) return;
  e.preventDefault();
  moveDividerByGrid(idx, e.key === 'ArrowRight' ? 1 : -1, e.shiftKey ? 'beat' : 'bar');
});

// ─── Level-filled fader panes (Bill 2026-10-28) ─────────────────────────
// Each strip's background fills from the bottom with its stem's colour
// (the waveform lane colours) to the height of that channel's live,
// post-fader level.
const STEM_LEVEL_RGB = {
  vocals: '233, 30, 99', drums: '46, 204, 113', bass: '41, 128, 185',
  guitar: '241, 196, 15', piano: '156, 39, 176', other: '255, 152, 0',
};
const stripLevelHold = {};
let stripLevelBuf = null, stripLevelLastT = 0;
function tickStripLevels(now) {
  requestAnimationFrame(tickStripLevels);
  if (now - stripLevelLastT < 33) return;            // ~30 fps is plenty
  stripLevelLastT = now;
  for (const chan of Object.keys(STEM_LEVEL_RGB)) {
    const strip = document.querySelector(`.channel-strip.${chan}-strip`);
    if (!strip || !strip.offsetParent) continue;
    let fill = strip.querySelector(':scope > .strip-level-fill');
    if (!fill) {
      fill = document.createElement('div');
      fill.className = 'strip-level-fill';
      fill.style.setProperty('--lvl-rgb', STEM_LEVEL_RGB[chan]);
      strip.insertBefore(fill, strip.firstChild);
    }
    let lvl = 0;
    const m = typeof stripNodes !== 'undefined' && stripNodes && stripNodes[chan] && stripNodes[chan].meter;
    if (m) {
      if (!stripLevelBuf || stripLevelBuf.length !== m.fftSize) stripLevelBuf = new Float32Array(m.fftSize);
      m.getFloatTimeDomainData(stripLevelBuf);
      let sum = 0;
      for (let i = 0; i < stripLevelBuf.length; i++) sum += stripLevelBuf[i] * stripLevelBuf[i];
      const rms = Math.sqrt(sum / stripLevelBuf.length);
      const db = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
      lvl = Math.min(1, Math.max(0, (db + 50) / 44));   // −50 dBFS → empty, −6 dBFS → full
    }
    const prev = stripLevelHold[chan] || 0;
    const v = lvl >= prev ? lvl : prev * 0.85 + lvl * 0.15;   // fast up, slow fall
    stripLevelHold[chan] = v;
    fill.style.height = (v * 100).toFixed(1) + '%';
  }
}
requestAnimationFrame(tickStripLevels);

// ─── Section marker strip (Bill 2026-10-28) ─────────────────────────────
// The strip along the top of the waveform (where the section labels sit)
// is the marker strip: click an empty spot to add a divider there, click a
// divider up in the strip to delete it, drag a divider to move it, click a
// label to pick its name. A click on the waveform itself still seeks.
function ensureSectionStrip() {
  const canvas = document.getElementById('visualizer-canvas');
  const wrap = canvas && canvas.parentElement;
  if (!wrap) return null;
  let strip = document.getElementById('section-strip');
  if (!strip) {
    strip = document.createElement('div');
    strip.id = 'section-strip';
    strip.className = 'section-strip';
    strip.title = 'Section markers: click to add a divider here · click a divider up here to delete it · drag a divider to move it · click a label to name the section';
    strip.addEventListener('click', onSectionStripClick);
    wrap.insertBefore(strip, wrap.firstChild);
  }
  strip.style.height = Math.max(14, canvas.offsetTop) + 'px';
  return strip;
}
function isInSectionStrip(clientY) {
  const s = document.getElementById('section-strip');
  if (!s) return false;
  const r = s.getBoundingClientRect();
  return clientY >= r.top && clientY <= r.bottom;
}
function onSectionStripClick(ev) {
  if (!automationCurrentBase) { showToast('Load a song first.'); return; }
  const dur = songDurationSec();
  if (!dur) return;
  const overlay = document.getElementById('automation-overlay');
  const rect = (overlay || ev.currentTarget).getBoundingClientRect();
  if (!rect.width) return;
  const { s: vs, span } = getViewWindow(dur);
  addSectionDividerAt(vs + ((ev.clientX - rect.left) / rect.width) * span);
}
function addSectionDividerAt(rawT) {
  const dur = songDurationSec();
  if (!dur) return;
  // Same zoom-scaled snap as a divider drag: the nearest downbeat at 1×,
  // the nearest beat when zoomed in for fine placement.
  const { span } = getViewWindow(dur);
  const zoomFactor = span > 0 ? dur / span : 1;
  const t = snapSectionTime(rawT, {
    maxWindow: Math.max(0.05, Math.min(2.0, span * 0.04)),
    allowBeatFallback: zoomFactor < 10,
  });
  if (t <= 0.05 || t >= dur - 0.05) return;
  if ((automationSections || []).some(s => Math.abs(s.t - t) < 0.2)) return;   // already a divider there
  const next = automationSections.slice().sort((a, b) => a.t - b.t).find(s => s.t > t);
  // The split-off part keeps the name of the section it came from; a
  // divider after the last one starts as Verse. Click the label to rename.
  automationSections.push({ t, color: next ? next.color : 2 });
  automationSections.sort((a, b) => a.t - b.t);
  lastTouchedDividerT = t;
  renderAutomationLane();
  markAutomationDirty();
}

// Stored so we can restore the volumes the user had before LOOPER engaged.
let loopSavedAEVolumes = {};
// Monotonic counter — every setup invocation captures the current value,
// every tearDown bumps it. If a setup finds the counter changed under
// its feet, it was aborted (user toggled the LOOPER while async work
// was in flight) and must clean up any sources it already created.
let loopGeneration = 0;
// EVERY BufferSourceNode the LOOPER has ever created lives here until it's
// stopped + disconnected. tearDown walks this set as the source of truth
// so orphan sources from cancelled-mid-decode setups can't keep playing.
const allLoopBufferSources = new Set();
const LOOP_LEAD = 0.05;      // s: loop buffers are started this far ahead on the audio clock, all at one instant
let loopRunning = null;      // { startT, endT } of the loop that is sounding
// Stop every loop buffer at `when` on the audio clock (the instant their successors start).
function loopStopAt(when) {
  for (const old of allLoopBufferSources) {
    old.onended = () => { try { old.disconnect(); } catch (e) {} };
    try { old.stop(when); } catch (e) { try { old.disconnect(); } catch (x) {} }
  }
  allLoopBufferSources.clear();
}

async function setupSeamlessLoop(startT, endT) {
  if (!audioCtx) return;
  // MPL DRUMS (2026-11-17): the stems are silent clocks, so there is no audio to loop from
  // buffers. The sync loop's rewind at the section end does the looping; the drums follow it.
  if (typeof mplDrumsActive !== 'undefined' && mplDrumsActive) return;
  const myGen = ++loopGeneration;
  // Decode all 6 stems IN PARALLEL. The old code awaited each one
  // sequentially — for ~300 ms decode × 6 stems that was the "2 second
  // silence at engage" the user reported. Parallel decode collapses
  // that to ~300 ms, plus the actual buffer-source wiring is now
  // synchronous so all six stems start at the SAME audioCtx instant
  // (no perceptible lead-in stagger).
  // KIT on: the six drum pieces loop too, beside the drum stem (kit-drums.js).
  const items = Object.keys(audioElements).map(chan => ({ chan, ae: audioElements[chan], nodes: stripNodes[chan] }))
    .concat(typeof kitLoopItems === 'function' ? kitLoopItems() : []);
  const decoded = await Promise.all(items.map(async ({ chan, ae, nodes }) => {
    if (!ae || !ae.src) return null;
    if (!nodes) return null;
    try {
      const resp = await fetch(ae.src);
      if (myGen !== loopGeneration) return null;       // aborted mid-flight
      const arr = await resp.arrayBuffer();
      if (myGen !== loopGeneration) return null;
      const fullBuffer = await audioCtx.decodeAudioData(arr);
      if (myGen !== loopGeneration) return null;
      const sr = fullBuffer.sampleRate;
      const startSample = Math.max(0, Math.floor(startT * sr));
      const endSample = Math.min(fullBuffer.length, Math.floor(endT * sr));
      const loopLen = endSample - startSample;
      if (loopLen <= 0) return null;
      return { chan, ae, nodes, fullBuffer, startSample, loopLen, sr };
    } catch (e) {
      console.warn(`[loop] decode failed for ${chan}:`, e.message);
      return null;
    }
  }));

  // If we were aborted between dispatch and now, do nothing — tearDown
  // already ran (or is about to). Don't create sources we can't track.
  if (myGen !== loopGeneration) return;

  const anyAe = Object.values(audioElements).find(a => a && audioHasSrc(a));
  const mediaRate = (anyAe && anyAe.playbackRate) || 1;

  // Seam editor: keep a sample-accurate view of the drums around both edges.
  try { captureSeamView(decoded.filter(Boolean), startT, endT); renderSeamEditor(); } catch (e) {}

  // The pieces loop only as a full set of six.
  const kitLoops = decoded.filter(x => x && x.chan.startsWith('kit:')).length === 6;
  const sources = {};
  const built = [];
  for (const item of decoded.filter(Boolean)) {
    const { chan, ae, nodes, fullBuffer, startSample, loopLen, sr } = item;
    if (chan.startsWith('kit:') && !kitLoops) continue;
    const buf = audioCtx.createBuffer(fullBuffer.numberOfChannels, loopLen, sr);
    // 8 ms equal-power crossfade at the seam (Bill 2026-10-28): the loop's
    // last 8 ms blend into the audio just BEFORE the loop start, so the
    // wrap lands on a continuous waveform — no click.
    const xf = Math.min(Math.round(0.008 * sr), Math.floor(loopLen / 4), startSample);
    for (let ch = 0; ch < fullBuffer.numberOfChannels; ch++) {
      const full = fullBuffer.getChannelData(ch);
      const d = buf.getChannelData(ch);
      d.set(full.subarray(startSample, startSample + loopLen));
      for (let i = 0; i < xf; i++) {
        const w = ((i + 1) / xf) * Math.PI / 2;
        const k = loopLen - xf + i;
        d[k] = d[k] * Math.cos(w) + full[startSample - xf + i] * Math.sin(w);
      }
    }
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = loopLen / sr;
    try { src.playbackRate.value = mediaRate; } catch (e) {}
    built.push({ chan, nodes, src, len: loopLen / sr });
  }

  // ONE START TIME FOR EVERY BUFFER (Bill 2026-12-02: "the snare is slightly delayed from the drum snare hit causing a
  // slight echo maybe 25ms"). Each buffer used to start "now" as soon as it had been cut, and cutting the next one took
  // a few ms, so every stem and piece started a little after the one before it: the snare piece, eighth in line, played
  // 21 ms behind the drum stem, second in line (measured on Runnin' Down a Dream), and longer loops spread further.
  // Now all of them are cut first and then started at one set time on the audio clock, LOOP_LEAD ahead, and the stems
  // and pieces playing from their files go silent at that same time.
  const t0 = audioCtx.currentTime + LOOP_LEAD;
  // Where in the loop they start: where the song is — or, when this very loop is already sounding (the drum pieces
  // joining it, a re-arm), where the loop is, so it plays on without a jump.
  let rawOffset = anyAe ? (anyAe.currentTime - startT) + LOOP_LEAD * mediaRate : 0;
  if (allLoopBufferSources.size && loopRunning && loopRunning.startT === startT && loopRunning.endT === endT && endT > startT) {
    rawOffset = (loopInitialOffset + (t0 - loopStartedAtCtxT) * loopPlaybackRate) % (endT - startT);
  }
  // Re-arm (seam nudges, Write, divider drags): the previous loop's sources stop at the instant the new ones start.
  loopStopAt(t0);
  for (const { chan, nodes, src, len } of built) {
    // Silence the MediaElement path via mediaMute (NOT a disconnect)
    // so Chrome keeps advancing currentTime — which the sync loop reads
    // to animate the playhead. The BufferSource feeds stripGain in
    // parallel; mediaMute=0 means the MediaElement audio adds nothing.
    if (nodes.mediaMute) { try { nodes.mediaMute.gain.setValueAtTime(0, t0); } catch (e) { nodes.mediaMute.gain.value = 0; } }
    src._to = nodes.preFader || nodes.stripGain;          // where it plays: loopRephase starts its successor there
    src.connect(src._to);
    src.start(t0, Math.max(0, Math.min(len, rawOffset)));
    sources[chan] = src;
    allLoopBufferSources.add(src);
  }

  // One last abort check — tearDown could have fired during the sync
  // wiring above (it's fast but not zero-latency on slow devices).
  if (myGen !== loopGeneration) {
    for (const src of Object.values(sources)) {
      try { src.stop(); src.disconnect(); } catch (e) {}
      allLoopBufferSources.delete(src);
    }
    return;
  }

  loopBufferSources = sources;
  if (typeof kitLoopSet === 'function') kitLoopSet(kitLoops);
  loopStartedAtCtxT = t0;
  loopPlaybackRate = mediaRate;
  loopInitialOffset = Math.max(0, Math.min(endT - startT, rawOffset));
  loopRunning = { startT, endT };

  // PLAYHEAD FIX (Bill 2026-07-03): the muted MediaElements keep playing
  // LINEARLY, so after the first wrap the playhead used to walk out of the
  // section (and could reach song end → auto-advance mid-loop!), and
  // disengage "skipped" back to the real loop position. Pin the media
  // elements to the audible loop position a few times a second — the
  // timeline UI reads media currentTime, so the playhead now follows the
  // loop exactly, wraps included, and disengage hands off with no jump.
  const sectionLen = endT - startT;
  let cyclesCounted = 0;   // LoopList: whole trips round this loop so far
  if (loopSyncTimer) clearInterval(loopSyncTimer);
  loopSyncTimer = setInterval(() => {
    if (myGen !== loopGeneration || !audioCtx || sectionLen <= 0) return;
    if (looperMoveT != null) return;                         // you are moving the playhead: do not pull it back (looperFollowSeek)
    const elapsed = Math.max(0, audioCtx.currentTime - loopStartedAtCtxT) * loopPlaybackRate;   // 0 until the buffers start (LOOP_LEAD)
    const cyclesDone = Math.floor(elapsed / sectionLen);
    if (cyclesDone < cyclesCounted) cyclesCounted = cyclesDone;   // the loop was started again from another spot (loopRephase)
    if (cyclesDone > cyclesCounted) { noteLoopCycles(cyclesDone - cyclesCounted); cyclesCounted = cyclesDone; }
    const posT = startT + (((loopInitialOffset + elapsed) % sectionLen) + sectionLen) % sectionLen;
    for (const ae of Object.values(audioElements)) {
      if (!ae || !audioHasSrc(ae)) continue;
      if (Math.abs(ae.currentTime - posT) > 0.3) {
        try { ae.currentTime = posT; } catch (e) {}
      }
    }
  }, 250);

  console.log(`[loop] engaged gen=${myGen}: ${Object.keys(sources).length} stems, ` +
              `region ${startT.toFixed(2)}s → ${endT.toFixed(2)}s, rate ${mediaRate.toFixed(3)}`);
}

// MOVING THE PLAYHEAD WHILE THE LOOPER RUNS (Bill 2026-12-02): "In looper mode I want to be able to move the live playing
// playhead and it keeps popping back to the original position". The loop sounds from buffers on their own clock: the timer
// above pinned the silent media elements back to that clock four times a second, and the sync loop sent a playhead that
// was past the loop's end back to its top, so a move of yours was undone. Now everything that moves the playhead for you
// (the timeline, a click on the waveform, the arrow keys, the section keys, a section skip, a voice command) says so first,
// with looperMoveTo(). While a move is pending neither of the two pulls the playhead back, and then the loop follows:
// inside the looped span the buffers start again from that spot; outside it the LOOPER takes the section you moved to,
// as it would when switched on there. With the transport stopped the armed loop moves to that section too.
let looperMoveT = null, looperMoveTimer = null;      // where you are moving the playhead to, until the loop has followed
function looperMoveTo(T) {
  if (!sectionLooperActive || !sectionLooperRange || !(T >= 0)) return;
  looperMoveT = T;
  clearTimeout(looperMoveTimer);
  looperMoveTimer = setTimeout(looperFollowSeek, 120);       // a drag along the timeline is one move
}
function looperFollowSeek() {
  const T = looperMoveT, r = sectionLooperRange;
  looperMoveT = null;
  if (T == null || !sectionLooperActive || !r) return;
  if (T >= r.startT && T < r.endT) {
    const P = currentPlayheadSec();                          // the stems have played on a little since the move
    if (audioCtx && Object.keys(loopBufferSources || {}).length) loopRephase((P >= r.startT && P < r.endT ? P : T) - r.startT);
    return;
  }
  const raw = looperRawRange(T);
  if (!raw) return;
  const nr = downbeatLockRange(raw);
  nr.origStartT = raw.startT; nr.origEndT = raw.endT;
  sectionLooperRange = nr;
  setLooperLabel(nr);
  if (isPlaying) setupSeamlessLoop(nr.startT, nr.endT).catch(err => console.warn('[loop] could not follow the playhead:', err));
  renderSeamEditor();
}
// Start every loop buffer again from `offset` seconds into the loop, all at the same instant.
function loopRephase(offset) {
  const next = {}, t0 = audioCtx.currentTime + LOOP_LEAD, olds = Object.entries(loopBufferSources);
  loopStopAt(t0);
  for (const [chan, old] of olds) {
    const src = audioCtx.createBufferSource();
    src.buffer = old.buffer; src.loop = true; src.loopStart = 0; src.loopEnd = old.loopEnd;
    try { src.playbackRate.value = old.playbackRate.value; } catch (e) {}
    src._to = old._to; src.connect(src._to);
    src.start(t0, Math.max(0, Math.min(old.loopEnd, offset)));
    allLoopBufferSources.add(src);
    next[chan] = src;
  }
  loopBufferSources = next;
  loopStartedAtCtxT = t0;
  loopInitialOffset = offset;
}

function tearDownSeamlessLoop() {
  // Bump the generation so any in-flight setupSeamlessLoop bails out
  // before it creates buffer sources we can't track.
  loopGeneration++;
  if (loopSyncTimer) { clearInterval(loopSyncTimer); loopSyncTimer = null; }

  // Compute the audible position WITHIN the section so we can hand the
  // playhead off to the MediaElement after teardown. Scale elapsed time
  // by the loop playback rate (SEMI/FINE) or the handoff lands early.
  let handoffT = null;
  if (audioCtx && sectionLooperRange && loopBufferSources && Object.keys(loopBufferSources).length > 0) {
    const sectionLen = sectionLooperRange.endT - sectionLooperRange.startT;
    if (sectionLen > 0) {
      const elapsed = (audioCtx.currentTime - loopStartedAtCtxT) * (loopPlaybackRate || 1);
      const offsetInSection = ((loopInitialOffset + elapsed) % sectionLen + sectionLen) % sectionLen;
      handoffT = sectionLooperRange.startT + offsetInSection;
    }
  }

  if (looperHandoffOverride != null && handoffT !== null) handoffT = looperHandoffOverride;   // the cycles ran out: the song goes on from the end of the loop

  // Stop + disconnect EVERY BufferSource the LOOPER ever made.
  for (const src of allLoopBufferSources) {
    try { src.stop(); } catch (e) {}
    try { src.disconnect(); } catch (e) {}
  }
  allLoopBufferSources.clear();

  // Un-mute the MediaElement path on every strip so regular playback is
  // audible again. We never disconnected source → mediaMute → stripGain
  // (that's what froze the playhead), so there's nothing to reconnect —
  // just lift the mute.
  for (const chan of Object.keys(audioElements)) {
    const nodes = stripNodes && stripNodes[chan];
    if (nodes && nodes.mediaMute) {
      try { nodes.mediaMute.gain.cancelScheduledValues(0); } catch (e) {}       // a loop that was about to start
      try { nodes.mediaMute.gain.value = (typeof mplDrumsActive !== 'undefined' && mplDrumsActive) ? 0 : 1; } catch (e) {}   // MPL DRUMS keeps the stems silent
    }
  }

  // Restore per-stem MediaElement.volume values we saved at engage time
  // (in case anything reads them — the audible path doesn't, but other
  // code might).
  for (const [chan, vol] of Object.entries(loopSavedAEVolumes)) {
    const ae = audioElements[chan];
    if (ae && typeof vol === 'number') {
      try { ae.volume = vol; } catch (e) {}
    }
  }

  // Snap MediaElements to the audible handoff position so the timeline
  // UI and the audio agree.
  if (handoffT !== null && Number.isFinite(handoffT)) {
    for (const ae of Object.values(audioElements)) {
      if (!ae || !audioHasSrc(ae)) continue;
      try { ae.currentTime = handoffT; } catch (e) {}
    }
  }

  loopSavedAEVolumes = {};
  loopBufferSources = {};
  loopRunning = null;
  if (typeof kitLoopSet === 'function') kitLoopSet(false);   // the pieces go back to their elements
  loopStartedAtCtxT = 0;
  loopInitialOffset = 0;
  loopPlaybackRate = 1;
}

// Public helper: any code path that swaps the playing song should call this
// FIRST so the AudioBufferSourceNodes carrying the previous song's loop don't
// keep playing on top of the new song.
function stopLooperIfActive() {
  if (sectionLooperActive) {
    sectionLooperActive = false;
    sectionLooperRange = null;
    const btn = document.getElementById('btn-section-looper');
    const label = document.getElementById('looper-section-text');
    if (btn) btn.classList.remove('active');
    if (label) label.textContent = 'no section';
    renderLooperFrame();
  }
  tearDownSeamlessLoop();
  songMixLoopEnd();
}

// Click → select (Delete removes it); double-click → edit modal; drag →
// retime. Single-click within ~3px and 250ms is a click; otherwise a drag.
function attachMarkerHandlers(node, idx) {
  let downX = 0, downT = 0, dragging = false, startTime = 0;
  const lane = document.getElementById('midi-lane');
  node.addEventListener('mousedown', (ev) => {
    ev.stopPropagation();
    downX = ev.clientX;
    downT = Date.now();
    dragging = false;
    startTime = automationEvents[idx]?.t || 0;
    const onMove = (mv) => {
      const dx = mv.clientX - downX;
      if (!dragging && Math.abs(dx) < 3) return;
      dragging = true;
      const dur = songDurationSec();
      const r = lane.getBoundingClientRect();
      const newT = Math.max(0, Math.min(dur, startTime + (dx / r.width) * dur));
      automationEvents[idx].t = Math.round(newT * 100) / 100;
      node.style.left = ((automationEvents[idx].t / dur) * 100) + '%';
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (dragging) {
        automationEvents.sort((a, b) => a.t - b.t);
        automationSelectedIdx = null;
        renderAutomationLane();
        markAutomationDirty();
      } else if (Date.now() - downT < 250) {
        // Short click → select (Delete key removes it).
        automationSelectedIdx = idx;
        renderAutomationLane();
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
  // Double-click → open edit modal for fine-grained edits.
  node.addEventListener('dblclick', (ev) => {
    ev.stopPropagation();
    openMidiModal(idx);
  });
}

// Delete-key removes the currently selected marker. Wired in setupMidiUI.
function deleteSelectedMarker() {
  if (automationSelectedIdx == null) return;
  if (automationSelectedIdx < 0 || automationSelectedIdx >= automationEvents.length) return;
  automationEvents.splice(automationSelectedIdx, 1);
  automationSelectedIdx = null;
  renderAutomationLane();
  markAutomationDirty();
}

function currentPlayheadSec() {
  if (drumMachineActive) return drumClockSec();      // the drum machine's song clock
  try {
    const tracks = Object.keys(audioElements || {}).filter(k => audioHasSrc(audioElements[k]));
    if (tracks.length) return audioElements[tracks[0]].currentTime || 0;
  } catch (e) {}
  // Fall back to slider position scaled by known duration
  const dur = songDurationSec();
  const pct = parseFloat(document.getElementById('player-timeline').value) || 0;
  return (pct / 100) * dur;
}

function openMidiModal(idx) {
  const modal = document.getElementById('midi-modal');
  if (!modal) return;
  automationEditingIdx = (idx === null || idx === undefined) ? null : idx;
  let e;
  if (automationEditingIdx === null) {
    // Default action: last type the user picked + last params they used
    // for THAT type, so the dialog opens already showing "what I just
    // did, again." User spec: "click MIDI and the default should be
    // Program Change if that was the last action. Further, if the
    // program change message was last set to MIDI channel 4 and Program
    // #6, then that should be the default."
    const lastType   = loadLastActionType();
    const lastByType = loadLastByType();
    const lastChByDev = loadChannelByDevice();
    const defaults   = lastByType[lastType] || {};
    const device     = defaults.device || 'helix';
    e = Object.assign(
      {
        t: currentPlayheadSec(),
        device, type: lastType,
        channel: lastChByDev[device] || defaults.channel || 4,
        program: 0, controller: 7, value: 100, label: '',
      },
      defaults,
      { t: currentPlayheadSec(), label: '' }   // time + label always fresh
    );
    document.getElementById('midi-modal-title').textContent = 'Add Action';
    document.getElementById('midi-btn-delete').style.display = 'none';
  } else {
    e = automationEvents[automationEditingIdx];
    document.getElementById('midi-modal-title').textContent = 'Edit Action';
    document.getElementById('midi-btn-delete').style.display = 'inline-block';
  }
  document.getElementById('midi-f-time').value     = Number(e.t || 0).toFixed(2);
  document.getElementById('midi-f-device').value   = e.device || 'helix';
  document.getElementById('midi-f-type').value     = e.type   || 'pc';
  document.getElementById('midi-f-channel').value  = e.channel || 4;
  document.getElementById('midi-f-program').value  = e.program ?? 0;
  document.getElementById('midi-f-controller').value = e.controller ?? 7;
  document.getElementById('midi-f-value').value    = e.value ?? 100;
  document.getElementById('midi-f-label').value    = e.label || '';
  const stemSel = document.getElementById('midi-f-stem');
  if (stemSel && e.stem && ![...stemSel.options].some(o => o.value === e.stem)) stemSel.add(new Option(e.stem, e.stem));      // a kit piece or an extra
  if (stemSel) stemSel.value = e.stem || 'vocals';
  const clipSel = document.getElementById('midi-f-clip');
  if (clipSel) {
    // populatePlayClipPicker is async; pre-stash the saved value so it
    // is restored when the list arrives.
    if (e.clip) clipSel.value = e.clip;
    populatePlayClipPicker().then(() => {
      if (e.clip) clipSel.value = e.clip;
    });
  }
  const clipBoostSel = document.getElementById('midi-f-clip-boost');
  if (clipBoostSel) clipBoostSel.value = String(e.boost != null ? e.boost : 0);
  // Amp program fields. Same async shape as the clip picker: pre-stash the
  // saved value so it survives the registry fetch replacing the options.
  const ampSel = document.getElementById('midi-f-amp-program');
  if (ampSel) {
    const want = e.program || (e.type === 'amp-rotate-on' ? 'split-by-stem' : 'lr-odd-even');
    ampSel.value = want;
    populateAmpProgramPicker().then(() => { ampSel.value = want; });
  }
  const ampStepSel = document.getElementById('midi-f-amp-step');
  if (ampStepSel) ampStepSel.value = String(e.step != null ? e.step : 0);
  const ampDirSel = document.getElementById('midi-f-amp-dir');
  if (ampDirSel) ampDirSel.value = (e.dir === 'right') ? 'right' : 'left';
  const ampPerSel = document.getElementById('midi-f-amp-period');
  if (ampPerSel) ampPerSel.value = String(e.period != null ? e.period : 1);
  midiModalTypeChanged();
  modal.style.display = 'flex';
  document.getElementById('midi-modal-status').textContent = '';
  document.getElementById('midi-modal-status').className = 'midi-modal-status';
  // Fresh watermark so the label-as-shorthand auto-sync starts clean,
  // then prime the field with the current shorthand.
  if (typeof window.__resetShorthandWatermark === 'function') window.__resetShorthandWatermark();
  if (typeof window.__updateShorthandPreview === 'function') window.__updateShorthandPreview();
}

function closeMidiModal() {
  const m = document.getElementById('midi-modal');
  if (m) m.style.display = 'none';
  automationEditingIdx = null;
}

// ─── + CLIP quick-drop modal ───────────────────────────────────────
// Lightweight alternative to openMidiModal for the common case of
// "drop a Play Clip action at the playhead." Picks the clip + an
// anchor mode (start-at-playhead vs end-at-playhead) and writes a
// {type:'play-clip', t, clip, label} event into automationEvents.
async function openClipQuickModal() {
  const modal = document.getElementById('clip-quick-modal');
  if (!modal) return;
  const sel    = document.getElementById('clip-quick-file');
  const labelEl= document.getElementById('clip-quick-label');
  const boostEl= document.getElementById('clip-quick-boost');
  const statusEl = document.getElementById('clip-quick-status');
  document.getElementById('clip-anchor-start').checked = true;
  labelEl.value = '';
  if (boostEl) boostEl.value = '0';
  statusEl.textContent = '';
  statusEl.className = 'midi-modal-status';
  // Pull the clip list. Skip raw_*.m4a scratch captures.
  try {
    const d = await fetch('/api/custom-loops/list').then(r => r.json());
    const clips = (d.loops || []).filter(l => !l.file.startsWith('raw_'));
    sel.innerHTML = clips.length
      ? clips.map(c => `<option value="${escapeHtml(c.file)}">${escapeHtml(c.file.replace(/\.m4a$/i, ''))}</option>`).join('')
      : '<option value="">(no clips yet — snip one first)</option>';
  } catch (e) {
    console.warn('[clip-quick] list failed:', e);
    sel.innerHTML = '<option value="">(failed to load clip list)</option>';
  }
  modal.style.display = 'flex';
  sel.focus();
}
function closeClipQuickModal() {
  const m = document.getElementById('clip-quick-modal');
  if (m) m.style.display = 'none';
}
// Resolve the duration of a CUSTOM_LOOPS file by loading its metadata
// in a transient Audio element. Used by "Clip ends at playhead" so we
// can place the event at (playhead - clip duration).
function getClipDuration(file) {
  return new Promise((resolve, reject) => {
    const a = new Audio('/api/audio/custom-loop/' + encodeURIComponent(file));
    a.addEventListener('loadedmetadata', () => {
      if (isFinite(a.duration) && a.duration > 0) resolve(a.duration);
      else reject(new Error('duration not finite'));
    });
    a.addEventListener('error', () => reject(new Error('audio load error')));
  });
}
async function dropPlayClipAtPlayhead() {
  const sel    = document.getElementById('clip-quick-file');
  const file   = sel.value;
  const status = document.getElementById('clip-quick-status');
  if (!file) { status.textContent = 'Pick a clip first.'; status.className = 'midi-modal-status error'; return; }
  const anchor = document.querySelector('input[name="clip-quick-anchor"]:checked')?.value || 'start';
  let t = currentPlayheadSec();
  if (anchor === 'end') {
    try {
      const dur = await getClipDuration(file);
      t = Math.max(0, t - dur);
    } catch (e) {
      console.warn('[clip-quick] duration lookup failed; falling back to playhead:', e);
    }
  }
  const labelRaw = (document.getElementById('clip-quick-label').value || '').trim();
  const boostEl  = document.getElementById('clip-quick-boost');
  const boost    = boostEl ? (Number(boostEl.value) || 0) : 0;
  const boostTag = boost ? ` (+${boost}dB)` : '';
  const label = labelRaw
    || `clip ${file.replace(/\.m4a$/i, '')}${anchor === 'end' ? ' (ends here)' : ''}${boostTag}`;
  // Push the event into the in-memory timeline + persist on next save.
  if (typeof automationEvents === 'undefined') return;
  const ev = { t: Math.round(t * 1000) / 1000, type: 'play-clip', clip: file, label, boost };
  automationEvents.push(ev);
  automationEvents.sort((a, b) => a.t - b.t);
  if (typeof renderAutomationLane === 'function') renderAutomationLane();
  if (typeof markAutomationDirty === 'function') markAutomationDirty();
  closeClipQuickModal();
}
// Wire close handlers + Save once the DOM is ready. Idempotent.
function setupClipQuickModalOnce() {
  const modal = document.getElementById('clip-quick-modal');
  if (!modal || modal.dataset.wired === '1') return;
  modal.dataset.wired = '1';
  modal.querySelectorAll('[data-close-clip-modal]').forEach(el =>
    el.addEventListener('click', closeClipQuickModal));
  const saveBtn = document.getElementById('clip-quick-save');
  if (saveBtn) saveBtn.addEventListener('click', dropPlayClipAtPlayhead);
}

function midiModalTypeChanged() {
  const t = document.getElementById('midi-f-type').value;
  const isStem = (t === 'mute' || t === 'unmute');
  const isNote = (t === 'note_on' || t === 'note_off');
  const isClip = (t === 'play-clip');
  const isAmp    = (t === 'amp-program');
  const isAmpRot = (t === 'amp-rotate-on');
  const isAmpAny = (isAmp || isAmpRot || t === 'amp-rotate-off');
  document.querySelectorAll('.midi-row-pc').forEach(n => n.style.display = t === 'pc' ? 'grid' : 'none');
  document.querySelectorAll('.midi-row-cc').forEach(n => n.style.display = t === 'cc' ? 'grid' : 'none');
  document.querySelectorAll('.midi-row-cc-preset').forEach(n => n.style.display = t === 'cc' ? 'grid' : 'none');
  document.querySelectorAll('.midi-row-note').forEach(n => n.style.display = isNote ? 'grid' : 'none');
  document.querySelectorAll('.midi-row-stem').forEach(n => n.style.display = isStem ? 'grid' : 'none');
  document.querySelectorAll('.midi-row-clip').forEach(n => n.style.display = isClip ? 'grid' : 'none');
  // Amp rows: the program picker shows for a one-shot program AND for a
  // rotation (a rotation rotates *some* program); Step is one-shot only, since
  // a rotation computes its own step from song time.
  document.querySelectorAll('.midi-row-amp').forEach(n => n.style.display = (isAmp || isAmpRot) ? 'grid' : 'none');
  document.querySelectorAll('.midi-row-amp-step').forEach(n => n.style.display = isAmp ? 'grid' : 'none');
  document.querySelectorAll('.midi-row-amp-rot').forEach(n => n.style.display = isAmpRot ? 'grid' : 'none');
  // MIDI-only fields (Device + Channel) only apply to MIDI types.
  document.querySelectorAll('.midi-row').forEach(row => {
    const lbl = row.querySelector('label')?.textContent;
    if (!lbl) return;
    const midiOnly = (lbl === 'Device' || lbl === 'Channel');
    if (midiOnly) row.style.display = (isStem || isClip || isAmpAny) ? 'none' : 'grid';
  });
  if (isStem) {
    const labelEl = document.getElementById('midi-f-label');
    const stem = document.getElementById('midi-f-stem')?.value || 'vocals';
    if (!labelEl.value || /^(mute|unmute) /.test(labelEl.value)) {
      labelEl.value = `${t} ${stem}`;
    }
  }
  if (isClip) {
    // Refresh the clip dropdown every time the user picks Play Clip.
    populatePlayClipPicker();
    const labelEl = document.getElementById('midi-f-label');
    const fname = document.getElementById('midi-f-clip')?.value || '';
    if (fname && (!labelEl.value || /\bclip\b/i.test(labelEl.value))) {
      labelEl.value = `clip ${fname.replace(/\.m4a$/i, '')}`;
    }
  }
}

// Populate the Play Clip dropdown with every CUSTOM_LOOPS sample on disk
// (skipping raw_*.m4a scratch files). Idempotent -- safe to call on
// every modal open or type-change.
async function populatePlayClipPicker() {
  const sel = document.getElementById('midi-f-clip');
  if (!sel) return;
  const currentVal = sel.value;
  try {
    const d = await fetch('/api/custom-loops/list').then(r => r.json());
    const clips = (d.loops || []).filter(l => !l.file.startsWith('raw_'));
    sel.innerHTML = '<option value="">(no clip selected)</option>' + clips.map(c => {
      const nice = c.file.replace(/\.m4a$/i, '');
      return `<option value="${escapeHtml(c.file)}">${escapeHtml(nice)}</option>`;
    }).join('');
    if (currentVal) sel.value = currentVal;
  } catch (e) { console.warn('[play-clip picker] list failed:', e); }
}

function readMidiModalForm() {
  const type = document.getElementById('midi-f-type').value;
  const out = {
    t: parseFloat(document.getElementById('midi-f-time').value) || 0,
    type,
    label: document.getElementById('midi-f-label').value.trim(),
  };
  if (type === 'pc' || type === 'cc' || type === 'note_on' || type === 'note_off') {
    out.device  = document.getElementById('midi-f-device').value;
    out.channel = parseInt(document.getElementById('midi-f-channel').value, 10) || 1;
    if (type === 'pc') {
      out.program = parseInt(document.getElementById('midi-f-program').value, 10) || 0;
    } else if (type === 'cc') {
      out.controller = parseInt(document.getElementById('midi-f-controller').value, 10) || 0;
      out.value      = parseInt(document.getElementById('midi-f-value').value, 10) || 0;
    } else {
      out.note     = parseInt(document.getElementById('midi-f-note').value, 10) || 60;
      out.velocity = parseInt(document.getElementById('midi-f-velocity').value, 10) || 100;
    }
  } else if (type === 'mute' || type === 'unmute') {
    out.stem = document.getElementById('midi-f-stem').value;
  } else if (type === 'play-clip') {
    out.clip = document.getElementById('midi-f-clip').value || '';
    const boostEl = document.getElementById('midi-f-clip-boost');
    out.boost = boostEl ? Number(boostEl.value) || 0 : 0;
  } else if (type === 'amp-program') {
    // Falls back to 'reset', deliberately: if the picker somehow has no value
    // the safe default is closing the wedges, not opening all six.
    out.program = document.getElementById('midi-f-amp-program').value || 'reset';
    out.step = parseInt(document.getElementById('midi-f-amp-step').value, 10) || 0;
  } else if (type === 'amp-rotate-on') {
    out.program = document.getElementById('midi-f-amp-program').value || 'split-by-stem';
    out.dir = document.getElementById('midi-f-amp-dir').value === 'right' ? 'right' : 'left';
    out.period = Number(document.getElementById('midi-f-amp-period').value) || 1;
  }
  // amp-rotate-off carries nothing beyond t — the region end is the whole event.
  return out;
}

// Keyboard shortcut: while a song is loaded, V/D/B/G/P/O record a fade
// event at the current playhead. Toggles between mute (level 0) and the
// stem's current fader level. Events accumulate in memory only — the user
// commits with SAVE ACTIONS, or playback's `ended` handler auto-saves when
// the song reaches the end.
function recordStemToggleAtPlayhead(stem) {
  if (!automationCurrentBase) return;
  const t = currentPlayheadSec();
  // Look at the most recent fade event for this stem before now.
  let lastLevel = null;
  for (const e of automationEvents) {
    if (e.stem !== stem || e.t > t + 0.01) continue;
    if (e.type === 'fade')   lastLevel = (typeof e.level === 'number') ? e.level : null;
    else if (e.type === 'mute')   lastLevel = 0;
    else if (e.type === 'unmute') lastLevel = 10;
  }
  // Toggle: if last was muted (or no history), next is current fader value.
  // Otherwise next is mute. This is the V0 ↔ V<currentFader> toggle.
  const curVol = mixerState.volumes?.[stem] ?? 0.8;
  const curLevel = Math.max(0, Math.min(10, Math.round(curVol * 10)));
  const nextLevel = (lastLevel === 0 || lastLevel == null) ? Math.max(1, curLevel) : 0;
  recordFadeEvent(stem, nextLevel, t);
}

// Append a fade event to the in-memory timeline AND apply it immediately.
// Used by the keyboard shortcut, by fader-drag recording, and by mute
// button presses while a song is loaded.
function recordFadeEvent(stem, level, atTime) {
  if (!automationCurrentBase) return;
  if (drumMachineActive && stem !== 'drums') return;   // the other stems are silent while the drum machine plays: only the Drums strip rides the timeline
  // Recording lock during section LOOPER: while a section is looping the
  // playhead is pinned to startT (the underlying MediaElement is silenced),
  // so any fader move while looping would land EVERY event at the loop
  // start — and as soon as the loop wraps, the dispatcher would refire its
  // own automation events on top of yours. Per user spec (regression Q2c)
  // we just refuse to record while looping and surface a visible banner.
  if (sectionLooperActive) {
    const lbl = document.getElementById('looper-section-text');
    if (lbl) {
      // Briefly flash a warning. The label restores itself when the looper
      // disengages (toggleSectionLooper rewrites it).
      lbl.classList.add('looper-recording-disabled');
      lbl.dataset.lastWarn = String(Date.now());
      setTimeout(() => {
        if (Date.now() - Number(lbl.dataset.lastWarn || 0) >= 1400) {
          lbl.classList.remove('looper-recording-disabled');
        }
      }, 1500);
    }
    return;
  }
  const t = (typeof atTime === 'number') ? atTime : currentPlayheadSec();
  const ev = { t, type: 'fade', stem, level: Math.max(0, Math.min(10, level)), fired: true };
  // Dedup window: collapse multiple fader landings within the SAME SECOND
  // into one event holding the FINAL value. Two fader moves > 1s apart on
  // the same stem stay as two distinct envelope points. Per user spec:
  // "ramp consolidated to 1 event if fades are in the same second."
  const NEAR = 1.0;
  const recent = automationEvents.findLast?.(e => e.type === 'fade' && e.stem === stem && Math.abs(e.t - t) < NEAR);
  if (recent) {
    recent.level = ev.level;
  } else {
    automationEvents.push(ev);
    automationEvents.sort((a, b) => a.t - b.t);
  }
  renderAutomationLane();
  markAutomationDirty();
  // Apply audibly. Use the same handler the dispatcher uses so the gain
  // node, mute button, and fader slider all stay in sync.
  fireAutomationEvent(ev).catch(()=>{});
}

// A focused button or checkbox clicks itself on the space key's release; the keydown above already did the work.
window.addEventListener('keyup', (e) => {
  if ((e.key === ' ' || e.code === 'Space') && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const t = e.target;
    if (t && (t.tagName === 'BUTTON' || (t.tagName === 'INPUT' && ['range', 'checkbox', 'radio', 'button'].includes(t.type)))) e.preventDefault();
  }
}, true);
function setupStemHotkeys() {
  const stemMap = { v: 'vocals', d: 'drums', b: 'bass', g: 'guitar', p: 'piano', o: 'other' };
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // Don't fire when typing in an input/select/textarea/contenteditable.
    const tgt = e.target;
    const isSpace = e.key === ' ' || e.code === 'Space';
    // Space still starts/stops after a click on a fader, the autoplay box or a button (Bill 2026-12-10); only a box you
    // type words or numbers into, a menu or a text area keeps the key.
    const typing = tgt && (tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable ||
      (tgt.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(tgt.type)));
    if (typing) return;
    // Spacebar — transport play/pause. Works regardless of whether a song
    // is loaded yet; the play button handles the no-song case itself.
    if (isSpace) {
      e.preventDefault();
      if (e.repeat) return;                  // a held key does not flip it again and again
      const btn = document.getElementById('btn-play-pause');
      if (btn) btn.click();
      return;
    }
    if (!automationCurrentBase) return;   // no song loaded → ignore everything below
    const k = e.key;
    // Stem mute/unmute toggle: V/D/B/G/P/O
    const stem = stemMap[k.toLowerCase()];
    if (stem) {
      e.preventDefault();
      recordStemToggleAtPlayhead(stem);
      return;
    }
    // Section boundary: 1..9 → drops a section marker at the current
    // playhead with the corresponding color. The colored band fills from
    // the previous section's t (or 0) to this section's t.
    if (k >= '1' && k <= '9') {
      e.preventDefault();
      recordSectionAtPlayhead(parseInt(k, 10));
      return;
    }
    // M → open the MIDI event modal pre-filled at the current playhead.
    // (Replaces the empty-lane-click trigger which conflicted with the
    // section divider grab.)
    if (k.toLowerCase() === 'm') {
      e.preventDefault();
      openMidiModal(null);
      const timeEl = document.getElementById('midi-f-time');
      if (timeEl) timeEl.value = currentPlayheadSec().toFixed(2);
    }
  });
}

// ───────────────────────────────────────────────────────────────────
// GLOBAL KEYBOARD SHORTCUTS — for Keyboard Maestro / offline testing.
// Every shortcut documented in the cheat-sheet overlay (press '?').
// Conventions:
//   - All use Cmd (Mac) / Ctrl (Win-Linux) so KM can bind them
//     directly without conflicting with browser-native shortcuts.
//   - Shortcuts that move FOCUS to an input then let the operator
//     keep typing — no Enter required to "commit" the focus jump.
//   - Shortcuts that mutate state (add to setlist, toggle drum)
//     work on the currently-loaded song.
// ───────────────────────────────────────────────────────────────────
function setupGlobalKeyboardShortcuts() {
  // Helper: focus an element by id, scroll into view, select existing text.
  const focusEl = (id) => {
    const el = document.getElementById(id);
    if (!el) return false;
    try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
    try { el.focus(); if (el.select) el.select(); } catch (e) {}
    return true;
  };

  const SHORTCUTS = [
    { keys: ['cmd+s'],       label: 'Focus search bar',                         action: () => focusEl('song-search') },
    { keys: ['cmd+g'],       label: 'Focus gig picker',                         action: () => { const b = document.querySelector('.switcher-radio-btn.active') || document.querySelector('.switcher-radio-btn'); if (b) b.focus(); } },
    { keys: ['+'],           label: 'Add current song to active setlist',       action: () => addCurrentSongToActiveSetlist() },
    { keys: ['-'],           label: 'Remove current song from active setlist',  action: () => removeCurrentSongFromActiveSetlist() },
    { keys: ['cmd+.'],       label: 'Toggle drum machine (persists per song)', action: () => { if (typeof toggleDrumMachine === 'function') toggleDrumMachine(); } },
    { keys: ['cmd+]'],       label: 'Next song in setlist',                     action: () => kbNextInSetlist() },
    { keys: ['cmd+['],       label: 'Previous song in setlist',                 action: () => kbPrevInSetlist() },
    { keys: ['cmd+l'],       label: 'Focus YouTube URL paste (ingest)',         action: () => focusEl('yt-url') },
    { keys: ['cmd+shift+u'], label: 'Toggle Performer ↔ Librarian view',        action: () => { location.href = location.pathname.endsWith('/librarian') ? '/' : '/librarian'; } },
    { keys: ['cmd+shift+f'], label: 'Toggle favorite star on current song',     action: () => kbToggleFavorite() },
    { keys: ['cmd+shift+r'], label: 'Restart server',                           action: () => kbServerRestart() },

    // === Stem mixer shortcuts (added round 2) ===
    { keys: ['cmd+1'],       label: 'Mute Vocals',                              action: () => kbToggleStem('vocals', 'mute') },
    { keys: ['cmd+2'],       label: 'Mute Drums',                               action: () => kbToggleStem('drums',  'mute') },
    { keys: ['cmd+3'],       label: 'Mute Bass',                                action: () => kbToggleStem('bass',   'mute') },
    { keys: ['cmd+4'],       label: 'Mute Guitar',                              action: () => kbToggleStem('guitar', 'mute') },
    { keys: ['cmd+5'],       label: 'Mute Piano',                               action: () => kbToggleStem('piano',  'mute') },
    { keys: ['cmd+6'],       label: 'Mute Other',                               action: () => kbToggleStem('other',  'mute') },
    { keys: ['cmd+shift+1'], label: 'Solo Vocals',                              action: () => kbToggleStem('vocals', 'solo') },
    { keys: ['cmd+shift+2'], label: 'Solo Drums',                               action: () => kbToggleStem('drums',  'solo') },
    { keys: ['cmd+shift+3'], label: 'Solo Bass',                                action: () => kbToggleStem('bass',   'solo') },
    { keys: ['cmd+shift+4'], label: 'Solo Guitar',                              action: () => kbToggleStem('guitar', 'solo') },
    { keys: ['cmd+shift+5'], label: 'Solo Piano',                               action: () => kbToggleStem('piano',  'solo') },
    { keys: ['cmd+shift+6'], label: 'Solo Other',                               action: () => kbToggleStem('other',  'solo') },

    // === Playhead navigation ===
    { keys: ['cmd+arrowright'], label: 'Nudge playhead +5 s',                   action: () => kbNudgePlayhead(+5) },
    { keys: ['cmd+arrowleft'],  label: 'Nudge playhead −5 s',                   action: () => kbNudgePlayhead(-5) },
    { keys: ['cmd+j'],          label: 'Jump to next section',                  action: () => kbJumpSection(+1) },
    { keys: ['cmd+shift+j'],    label: 'Jump to previous section',              action: () => kbJumpSection(-1) },

    // === Tap-tempo + utility ===
    { keys: ['cmd+t'],          label: 'Tap tempo (4+ taps to set BPM)',        action: () => kbTapTempo() },
    { keys: ['cmd+shift+p'],    label: 'Flash cache (gig-prep precache)',       action: () => kbFlashCache() },
    { keys: ['cmd+shift+;'],    label: 'Take a snapshot (debug)',               action: () => kbSnapshot() },
    { keys: ['cmd+shift+/'],    label: 'Toggle lyrics overlay',                 action: () => kbToggleLyrics() },
    { keys: ['/'],              label: 'Quick-search (vim-style /)',            action: () => focusEl('song-search') },

    // === META combos — chain ordinary shortcuts with 1-second spacing
    // so Keyboard Maestro can run them as one macro. The names are
    // chosen to be memorable and OS-clash-free. Each calls runMeta()
    // with an array of [delayMs, actionFn] pairs.
    { keys: ['cmd+shift+m'], label: 'META: mute every stem (1 s spacing)',
      action: () => runMeta([
        [0,    () => kbToggleStem('vocals','mute')],
        [800,  () => kbToggleStem('drums', 'mute')],
        [1600, () => kbToggleStem('bass',  'mute')],
        [2400, () => kbToggleStem('guitar','mute')],
        [3200, () => kbToggleStem('piano', 'mute')],
        [4000, () => kbToggleStem('other', 'mute')],
      ]) },
    { keys: ['cmd+shift+n'], label: 'META: next song + auto-play (1 s)',
      action: () => runMeta([
        [0,    () => kbNextInSetlist()],
        [1000, () => kbTransportPlay()],
      ]) },
    { keys: ['cmd+shift+d'], label: 'META: toggle drum + play (1 s)',
      action: () => runMeta([
        [0,    () => { if (typeof toggleDrumMachine === 'function') toggleDrumMachine(); }],
        [1000, () => kbTransportPlay()],
      ]) },
    { keys: ['cmd+shift+b'], label: 'META: bounce through 4 songs (3 s each)',
      action: () => runMeta([
        [0,    () => kbTransportPlay()],
        [3000, () => kbNextInSetlist()],
        [6000, () => kbNextInSetlist()],
        [9000, () => kbNextInSetlist()],
      ]) },
    { keys: ['cmd+shift+a'], label: 'META: A/B test — drum, 2 s, stems',
      action: () => runMeta([
        [0,    () => { if (typeof toggleDrumMachine === 'function') toggleDrumMachine(); }],
        [2000, () => { if (typeof toggleDrumMachine === 'function') toggleDrumMachine(); }],
      ]) },

    { keys: ['?'],           label: 'Show this shortcut cheat-sheet',           action: () => showShortcutOverlay() },
  ];

  // Build a lookup from canonical string ("cmd+shift+=") to action.
  const lookup = {};
  for (const sc of SHORTCUTS) {
    for (const k of sc.keys) lookup[k.toLowerCase()] = sc;
  }
  window._simpleStemShortcuts = SHORTCUTS;

  // Canonicalize a KeyboardEvent into "cmd+shift+key" with key lowercased.
  // Special case: when ONLY shift is held (no cmd/ctrl/alt), use the
  // produced character directly. So pressing shift+= (which types "+")
  // canon-izes to "+" not "shift++". Same for ?, !, etc. This is what
  // lets us bind bare + as the add-to-setlist shortcut without colliding
  // with Cmd+Shift+= (which Chrome reserves for zoom-in).
  function canon(e) {
    const parts = [];
    const hasHardModifier = e.metaKey || e.ctrlKey || e.altKey;
    if (hasHardModifier) {
      if (e.metaKey || e.ctrlKey) parts.push('cmd');
      if (e.shiftKey) parts.push('shift');
      if (e.altKey)   parts.push('alt');
    }
    let k = (e.key || '').toLowerCase();
    if (k === ' ') k = 'space';
    parts.push(k);
    return parts.join('+');
  }

  // True when the keystroke targets a text input — bare-key shortcuts
  // (no Cmd/Ctrl/Alt) should NEVER hijack typing. Modifier shortcuts
  // (Cmd+S etc) DO fire from inputs since the user opted in by holding
  // a modifier.
  function isInputTarget(tgt) {
    return tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' ||
                   tgt.tagName === 'TEXTAREA' || tgt.isContentEditable);
  }

  window.addEventListener('keydown', (e) => {
    const key = canon(e);
    const sc = lookup[key];
    if (!sc) return;
    const isBareKey = !(e.metaKey || e.ctrlKey || e.altKey);
    if (isBareKey && isInputTarget(e.target)) return;   // don't hijack typing
    e.preventDefault();
    e.stopPropagation();
    try { sc.action(); } catch (err) { console.warn('[shortcut] action failed:', sc.label, err); }
  }, true);

  console.log('[shortcuts] installed — press ? for cheat sheet');
}

// === Action helpers — keep small + self-contained so each shortcut is
// safe to call from anywhere (even before the library has loaded).

function addCurrentSongToActiveSetlist() {
  try {
    if (typeof currentSong === 'undefined' || !currentSong) {
      showToast('No song loaded'); return;
    }
    const base = currentSong.folderName || currentSong.base;
    if (!base) return;
    if (!activeGig || !Array.isArray(activeGig.setlists)) {
      showToast('No active gig'); return;
    }
    const sl = activeGig.setlists[activeSetlistIdx || 0];
    if (!sl) { showToast('No active setlist'); return; }
    sl.songs = sl.songs || [];
    if (sl.songs.some(s => s.song_base === base)) {
      showToast('Already in setlist'); return;
    }
    sl.songs.push({ song_base: base });
    if (typeof renderGigSidebar === 'function') renderGigSidebar();
    if (typeof scheduleGigSave === 'function') scheduleGigSave();
    showToast(`Added "${currentSong.title}" to ${sl.title || 'setlist'}`);
  } catch (e) { console.warn(e); }
}

function removeCurrentSongFromActiveSetlist() {
  try {
    if (typeof currentSong === 'undefined' || !currentSong) return;
    const base = currentSong.folderName || currentSong.base;
    if (!base || !activeGig) return;
    const sl = activeGig.setlists && activeGig.setlists[activeSetlistIdx || 0];
    if (!sl || !sl.songs) return;
    const before = sl.songs.length;
    sl.songs = sl.songs.filter(s => s.song_base !== base);
    if (sl.songs.length === before) { showToast('Song was not in setlist'); return; }
    if (typeof renderGigSidebar === 'function') renderGigSidebar();
    if (typeof scheduleGigSave === 'function') scheduleGigSave();
    showToast(`Removed "${currentSong.title}"`);
  } catch (e) { console.warn(e); }
}

function kbNextInSetlist() {
  try {
    if (typeof gigSetlistJump === 'function' && activeGig) gigSetlistJump(activeSetlistIdx || 0, +1);
  } catch (e) {}
}
function kbPrevInSetlist() {
  try {
    if (typeof gigSetlistPrev === 'function' && activeGig) gigSetlistPrev(activeSetlistIdx || 0);
  } catch (e) {}
}
function kbToggleFavorite() {
  try {
    if (typeof currentSong === 'undefined' || !currentSong) return;
    const base = currentSong.folderName || currentSong.base;
    const next = !currentSong.favorite;
    fetch(`/api/song/${encodeURIComponent(base)}/favorite`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ favorite: next }),
    }).then(r => r.json()).then(j => {
      if (j && j.ok) {
        currentSong.favorite = j.favorite;
        currentSong.favorited_at = j.favorited_at;
        if (typeof renderLibrary === 'function') renderLibrary();
        showToast(j.favorite ? '★ Starred' : '☆ Unstarred');
      }
    });
  } catch (e) {}
}
function kbServerRestart() {
  if (confirm('Restart the Mark5 server? Audio will cut out for ~2 seconds.')) {
    fetch('/api/restart', { method: 'POST' }).catch(() => {});
  }
}

// === STEM MIXER helpers ===

// Toggle mute or solo on a single stem channel. Reuses the existing
// click handlers on the on-screen M/S buttons so the visual state stays
// in sync with the shortcut path (no separate code path to maintain).
function kbToggleStem(channel, kind) {
  const klass = kind === 'mute' ? 'mute-btn' : 'solo-btn';
  const strip = document.querySelector(`.${channel}-strip`);
  if (!strip) { showToast(`No strip for ${channel}`); return; }
  const btn = strip.querySelector('.' + klass);
  if (btn) btn.click();
}

// === PLAYHEAD ===

function kbNudgePlayhead(deltaSec) {
  try {
    const els = Object.values(audioElements || {}).filter(a => a && a.src);
    if (!els.length) return;
    const base = els[0];
    const t = Math.max(0, Math.min((base.duration || 0) - 0.1, (base.currentTime || 0) + deltaSec));
    looperMoveTo(t);
    for (const a of els) { try { a.currentTime = t; } catch (e) {} }
  } catch (e) {}
}

function kbJumpSection(dir) {
  try {
    if (!automationSections || !automationSections.length) {
      showToast('No sections defined');
      return;
    }
    const els = Object.values(audioElements || {}).filter(a => a && a.src);
    if (!els.length) return;
    const now = els[0].currentTime || 0;
    const sorted = automationSections.map(s => Number(s.t) || 0).sort((a,b) => a-b);
    let target = null;
    if (dir > 0) target = sorted.find(t => t > now + 0.25);
    else         target = [...sorted].reverse().find(t => t < now - 0.25);
    if (target == null) { showToast(dir > 0 ? 'No next section' : 'No previous section'); return; }
    looperMoveTo(target);
    for (const a of els) { try { a.currentTime = target; } catch (e) {} }
  } catch (e) {}
}

// === TAP TEMPO ===
// Press Cmd+T 4+ times in rhythm. After the 4th tap, average the
// inter-tap intervals to compute BPM and apply it to the current song.
// Idle for 2 s resets the buffer so a new sequence can start.
let _tapTimes = [];
let _tapResetTimer = null;
function kbTapTempo() {
  const now = performance.now();
  if (_tapResetTimer) clearTimeout(_tapResetTimer);
  // Drop taps older than 2 s — they belong to a previous attempt.
  _tapTimes = _tapTimes.filter(t => now - t < 2000);
  _tapTimes.push(now);
  if (_tapTimes.length >= 4) {
    const intervals = [];
    for (let i = 1; i < _tapTimes.length; i++) intervals.push(_tapTimes[i] - _tapTimes[i-1]);
    const avgMs = intervals.reduce((a,b) => a+b, 0) / intervals.length;
    const bpm = Math.round(60000 / avgMs);
    if (bpm >= 40 && bpm <= 240) {
      showToast(`Tap tempo: ${bpm} BPM (${_tapTimes.length} taps)`);
      // Drive the drum machine to this BPM if it's engaged.
      if (drumMachineActive && typeof refreshDrumMachinePick === 'function') {
        refreshDrumMachinePick(null, bpm).catch(() => {});
      }
      window._lastTapBpm = bpm;
    } else {
      showToast(`Tap tempo: ${bpm} BPM out of range`);
    }
  } else {
    showToast(`Tap ${_tapTimes.length}/4 …`);
  }
  _tapResetTimer = setTimeout(() => { _tapTimes = []; }, 2500);
}

// === UTILITY shortcuts ===

function kbFlashCache() {
  fetch('/api/cache/flash', { method: 'POST' })
    .then(r => r.json())
    .then(j => showToast(j && j.started ? 'Flash cache started' : 'Flash already running'))
    .catch(() => showToast('Flash cache failed'));
}
function kbSnapshot() {
  // the debug snapshot of the audio state, the same as the camera button in the Stem Mixer Console
  const b = document.getElementById('btn-snapshot-state');
  if (b) { b.click(); showToast('Snapshot of the audio state written to the debug log'); }
  else showToast('Snapshot button not on this page');
}
function kbToggleLyrics() {
  // Reuse the Show Lyrics button so we stay in sync with the UI. It is
  // hidden when the song has no lyric actions placed.
  const btn = document.getElementById('midi-btn-lyrics-show');
  if (btn && btn.style.display !== 'none') btn.click();
  else showToast('No lyrics for current song');
}
function kbTransportPlay() {
  // Toggle play/pause via the on-screen Play button so existing logic
  // (audio context resume, playhead saver, etc.) all runs as if a real
  // click happened.
  togglePlayPause();
}

// === META combo runner ===
// Bill's request: chain ordinary shortcuts with 1-second spacing so a
// single Keyboard Maestro macro fires a multi-step workflow. Each item
// is [delayMs, actionFn]. Delays are absolute from the start of the
// meta — so [0, ...], [1000, ...], [2000, ...] runs three actions
// 1 second apart. Returns immediately; uses setTimeout for scheduling
// so the operator can interrupt with any other shortcut mid-stream.
function runMeta(steps) {
  if (!Array.isArray(steps)) return;
  const startedAt = performance.now();
  showToast(`META: ${steps.length} steps over ${Math.round((steps[steps.length-1][0])/1000)}s`);
  for (const [delay, fn] of steps) {
    setTimeout(() => { try { fn(); } catch (e) { console.warn('[meta] step failed:', e); } }, delay);
  }
}

// Cheat-sheet overlay — appended to body the first time '?' fires; toggled
// on subsequent presses. Click anywhere outside the panel to dismiss.
function showShortcutOverlay() {
  let overlay = document.getElementById('simpleStem-shortcut-overlay');
  if (overlay) { overlay.remove(); return; }
  overlay = document.createElement('div');
  overlay.id = 'simpleStem-shortcut-overlay';
  overlay.innerHTML = `
    <div class="ss-shortcut-panel">
      <div class="ss-shortcut-title">Keyboard Shortcuts <span class="ss-shortcut-hint">(press <kbd>?</kbd> to close)</span></div>
      <table class="ss-shortcut-table">
        ${(window._simpleStemShortcuts || []).map(sc =>
          `<tr><td>${sc.keys.map(k => '<kbd>' + k.replace(/\+/g,'</kbd> + <kbd>') + '</kbd>').join('  or  ')}</td><td>${sc.label}</td></tr>`
        ).join('')}
      </table>
      <div class="ss-shortcut-foot">Tip: many of these are bindable in Keyboard Maestro for fully-automated regression flows.</div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);
}

// Open the picker popup near `anchor` to change section `idx`'s color/label.
// Renders all 9 SECTION_COLORS as a small grid; clicking one updates the
// section, closes the picker, and triggers a re-render + dirty flag.
function openSectionPicker(idx, anchor) {
  const picker = document.getElementById('section-picker');
  const grid = document.getElementById('section-picker-grid');
  if (!picker || !grid) return;
  grid.innerHTML = '';
  const current = automationSections[idx]?.color;
  for (let k = 1; k <= 9; k++) {
    const c = SECTION_COLORS[k];
    if (!c) continue;
    const cell = document.createElement('button');
    cell.className = 'section-picker-cell' + (k === current ? ' active' : '');
    cell.style.background = c.bg.replace(/,\s*0\.18\s*\)/, ',0.65)');  // brighter for the picker
    cell.innerHTML = `<span class="section-picker-num">${k}</span><span class="section-picker-name">${escapeHtml(c.name)}</span>`;
    cell.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (automationSections[idx]) {
        automationSections[idx].color = k;
        renderAutomationLane();
        markAutomationDirty();
      }
      closeSectionPicker();
    });
    grid.appendChild(cell);
  }
  // Click-in toggle: 4-beat pre-roll click before this section starts.
  // For section 0 (starts at t=0) that's a silent pre-roll before audio.
  // For mid-song sections it fires as the playhead approaches.
  const clickInRow = document.createElement('div');
  clickInRow.className = 'section-picker-clickin-row';
  const isOn = !!automationSections[idx]?.clickIn;
  clickInRow.innerHTML =
    `<button class="section-picker-clickin-btn${isOn ? ' active' : ''}" type="button">` +
    `<span class="section-picker-clickin-icon">♩♩♩♩</span>` +
    `<span class="section-picker-clickin-label">Click 4 beats in</span>` +
    `<span class="section-picker-clickin-state">${isOn ? 'ON' : 'OFF'}</span>` +
    `</button>`;
  clickInRow.querySelector('button').addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!automationSections[idx]) return;
    automationSections[idx].clickIn = !automationSections[idx].clickIn;
    renderAutomationLane();
    markAutomationDirty();
    closeSectionPicker();
  });
  grid.appendChild(clickInRow);
  // Position near the anchor (clicked label). Use viewport coords.
  const r = anchor.getBoundingClientRect();
  picker.style.display = 'block';
  // Defer placement so we can read the picker's own dimensions.
  requestAnimationFrame(() => {
    const pr = picker.getBoundingClientRect();
    let left = r.left + r.width / 2 - pr.width / 2;
    let top  = r.bottom + 6;
    left = Math.max(8, Math.min(window.innerWidth - pr.width - 8, left));
    if (top + pr.height + 8 > window.innerHeight) top = r.top - pr.height - 6;
    picker.style.left = `${left}px`;
    picker.style.top  = `${top}px`;
  });
}

function closeSectionPicker() {
  const picker = document.getElementById('section-picker');
  if (picker) picker.style.display = 'none';
}

// Backdrop click closes the picker (added once at boot).
document.addEventListener('click', (ev) => {
  const picker = document.getElementById('section-picker');
  if (!picker || picker.style.display === 'none') return;
  if (!picker.contains(ev.target)) closeSectionPicker();
}, true);

// Snap a time value to the nearest beat. Two-pass approach:
//
//   Pass 1 — BPM math:     beat = offset + N × (60/BPM). Gives a regular grid
//                          aligned to the song's first downbeat.
//   Pass 2 — Onset refine: search `window.songOnsetTimes` (peaks detected by
//                          the visualizer, dominated by drum hits) for an
//                          actual onset within ±100 ms of the grid beat.
//                          Use the onset's exact time if found — this
//                          accounts for slight BPM drift and avoids "off by
//                          a tick" snap when the song isn't perfectly to
//                          a metronome.
//
// Returns `t` rounded to 0.01s if BPM is missing.
function snapTimeToBeat(t) {
  const bpm = currentSong && currentSong.practiceBpm;
  if (!bpm) return Math.round(t * 100) / 100;
  const beatSec = 60 / bpm;
  const offset = (typeof getBeatOffsetSec === 'function') ? getBeatOffsetSec() : 0;
  const beatNum = Math.max(0, Math.round((t - offset) / beatSec));
  const gridT = offset + beatNum * beatSec;

  // Pass 2: snap to the nearest detected onset if one sits close to gridT.
  const WINDOW = 0.1;  // ±100 ms
  const onsets = window.songOnsetTimes;
  if (Array.isArray(onsets) && onsets.length) {
    let best = null, bestDist = WINDOW;
    for (const ot of onsets) {
      const d = Math.abs(ot - gridT);
      if (d < bestDist) { bestDist = d; best = ot; }
      else if (ot - gridT > WINDOW) break;
    }
    if (best !== null) return Math.max(0, Math.round(best * 100) / 100);
  }
  return Math.max(0, Math.round(gridT * 100) / 100);
}

// Section-specific snap. A marker ALWAYS lands on the beat grid, so a looped
// section has no seam (Bill 2026-11-29):
//   - normally the nearest 1 (downbeat lock, Bill 2026-10-28: every section
//     is whole bars);
//   - past 10× zoom (opts.allowBeatFallback=false, a fine-placement drag)
//     the nearest beat — finer, but still on the grid (it used to stay raw);
//   - a song with no beat grid: the regular snapTimeToBeat (BPM grid + onset
//     refine).
function snapSectionTime(t, opts) {
  const fine = !!(opts && opts.allowBeatFallback === false);
  const g = window.songBeatGrid;
  const grid = fine ? (g && Array.isArray(g.beats) && g.beats.length >= 2 ? g.beats : null) : songDownbeats();
  if (grid) return Math.max(0, Math.round(nearestIn(grid, t) * 1000) / 1000);
  return snapTimeToBeat(t);
}

// Section marker DRAG snap (Bill 2026-12-07: "when I grab a section marker I want it to move to the next closest
// measure, and when user drags to the left, it should find the next earlier measure from the section marker being
// dragged. Dragging to the right should find the next measure coming up"). The marker goes to a measure line on
// the side it is dragged to: dragged left of where it started, the last measure line at or before the pointer;
// dragged right, the first at or after it. So even a small drag moves it one whole measure instead of staying put.
// Past ~10x zoom it is the beat grid, as snapSectionTime. No grid: the nearest, as before.
function snapSectionDirected(t, startT, opts) {
  const fine = !!(opts && opts.allowBeatFallback === false);
  const g = window.songBeatGrid;
  const grid = fine ? (g && Array.isArray(g.beats) && g.beats.length >= 2 ? g.beats : null) : songDownbeats();
  const dir = t < startT ? -1 : t > startT ? 1 : 0;
  if (!grid || !dir) return snapSectionTime(t, opts);
  const EPS = 0.005;                                   // a pointer within 5 ms of a line counts as on it
  let lo = 0, hi = grid.length;                        // first index with grid[i] >= t - EPS
  while (lo < hi) { const m = (lo + hi) >> 1; if (grid[m] < t - EPS) lo = m + 1; else hi = m; }
  let i;
  if (dir > 0) i = Math.min(lo, grid.length - 1);      // first line at or after the pointer
  else {                                               // last line at or before the pointer
    i = lo;
    while (i < grid.length && grid[i] <= t + EPS) i++;
    i = Math.max(0, i - 1);
  }
  return Math.max(0, Math.round(grid[i] * 1000) / 1000);
}

// Section marker drag (Bill 2026-12-07): measure by measure as above; with Option the nearest quarter note (beat);
// with Control (or Shift) exactly where the pointer is, no snap. The modifiers are those of the last mouse move,
// so the marker lands where it was last drawn.
function snapSectionDrag(t, startT, mods, opts) {
  if (mods && mods.exact) return Math.max(0, Math.round(t * 1000) / 1000);
  if (mods && mods.alt) return snapSectionTime(t, { allowBeatFallback: false });
  return snapSectionDirected(t, startT, opts);
}

// Append a section marker at the current playhead. If a section already
// exists very close to now, overwrite its color rather than adding a new
// one (so the user can fix a fat-finger key press). The boundary is
// quantized to the nearest beat so loop wraps stay rhythmic.
function recordSectionAtPlayhead(color) {
  if (!automationCurrentBase) return;
  if (!SECTION_COLORS[color]) return;
  const rawT = currentPlayheadSec();
  const t = snapSectionTime(rawT);
  const NEAR = 0.3;
  const existing = automationSections.find(s => Math.abs(s.t - t) < NEAR);
  if (existing) {
    existing.color = color;
  } else {
    automationSections.push({ t, color });
    automationSections.sort((a, b) => a.t - b.t);
  }
  renderAutomationLane();
  markAutomationDirty();
}

// Single entry point used by the dispatcher. Routes by type:
//   pc / cc    → MIDI sidecar (out over wire to Helix/Logic/XR18)
//   mute       → flip mixerState.muted[stem] on, repaint mute button
//   unmute     → flip mixerState.muted[stem] off, repaint
//   fade       → stub for now; ramps come later
async function fireAutomationEvent(e) {
  // INIT — apply the captured initial state to every stem in one shot.
  if (e.type === 'init' && e.state && typeof e.state === 'object') {
    for (const [stem, level] of Object.entries(e.state)) {
      applyFadeToStem(stem, level);
    }
    return;
  }
  // Legacy mute/unmute: treat as fade to 0 or 10.
  if (e.type === 'mute' || e.type === 'unmute') {
    return applyFadeToStem(e.stem, e.type === 'mute' ? 0 : 10);
  }
  // Modern fade event: level is 0..10 inclusive (0 = muted, 10 = 100%).
  if (e.type === 'fade') {
    const lvl = (typeof e.level === 'number') ? e.level
              : (typeof e.value === 'number') ? Math.round(e.value * 10) : 0;
    return applyFadeToStem(e.stem, lvl);
  }
  if (e.type === 'pc' || e.type === 'cc' || e.type === 'note_on' || e.type === 'note_off') {
    return sendMidiNow(e);
  }
  if (e.type === 'play-clip') {
    return firePlayClip(e);
  }
  // LYRIC-LINE — show a line of lyrics in the visualizer overlay. Mode
  // 'replace' starts a fresh display; 'append' stacks under the previous
  // (Bill taps multiple lines within 2 s to build up a chorus block).
  if (e.type === 'lyric-line') {
    return fireLyricLine(e);
  }
  // CLICK-ON / CLICK-OFF — click regions are derived from these events by
  // the click scheduler (clickStateAt), so firing is a no-op beyond
  // refreshing the clock button on the Other strip.
  if (e.type === 'click-on' || e.type === 'click-off') {
    try { updateClickButton(); } catch (err) {}
    return;
  }
  if (e.type === 'count-start') return;                      // the click scheduler and Play read it; nothing fires at the spot itself
  // SKIP-SECTION — jump the playhead to the next section boundary defined
  // on the yellow lane. Computed dynamically at fire time so if the user
  // edits sections later the skip still goes where intended (next one).
  // If there's no boundary after this event's time we run the song's
  // end-of-song handler, which advances the setlist when applicable.
  if (e.type === 'skip-section') {
    const sections = (automationSections || []).slice().sort((a, b) => a.t - b.t);
    const next = sections.find(s => s.t > e.t + 0.25);
    if (next) performSectionSkip(next.t);
    else endSongNow();
    return;
  }
  // AMP-PROGRAM — put the six XR18 monitor wedges into a named program.
  if (e.type === 'amp-program') {
    return applyAmpProgram(e.program, e.step || 0, { verify: true });
  }
  // AMP-ROTATE-ON / -OFF — like click-on/click-off, these are region markers,
  // not the thing that does the work. The rotation scheduler below derives the
  // live step from song time, so firing them just settles the boundary state.
  if (e.type === 'amp-rotate-on') {
    // Region ENTRY is verified. The ticks that follow are fire-and-forget, so
    // entry is the only chance to discover that the board isn't listening —
    // without this the whole rotation would write into the void with nothing
    // but a console warning (EX-8's exception is the ticks, not the entry).
    // Committing the cursor at step 0 also stops the scheduler from
    // immediately re-sending the same matrix on its next tick.
    const prog = e.program || 'split-by-stem';
    const r = await applyAmpProgram(prog, 0, { verify: true });
    ampRotateLastKey = (r && r.ok) ? `${e.t}:${prog}:0` : null;
    return;
  }
  if (e.type === 'amp-rotate-off') {
    ampRotateResetCursor();
    return applyAmpProgram(e.program || ampRotateProgramBefore(e.t), 0, { verify: true });
  }
}

// ─── XR18 amp programs on the timeline ───────────────────────────────────
// A program is a complete state of the wedge send matrix; the registry, the 48
// OSC writes and their readback verification all live in the sidecar (see
// docs/14_XR18_CONTROL.md and CONTRACTS EX-7/8/9). The browser only ever names
// a program and a step.
//
// `fast: true` skips the sidecar's readback verification and is ONLY for
// rotation ticks: a verified program is 48 writes x 2 round trips, which cannot
// fit in a 1 Hz tick. Entry and exit are verified; the ticks between are
// trusted, and because every tick re-sends the whole matrix a dropped UDP
// datagram self-corrects on the next one.
let ampProgramCache = { program: null, step: 0 };   // cache, never truth
async function applyAmpProgram(program, step, opts) {
  if (!program) return;
  const fast = !!(opts && opts.fast);
  let r;
  try {
    r = await fetch('/api/xr18/amp-program', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ program, step: step || 0, fast }),
    }).then(res => res.json());
  } catch (err) { r = { error: err.message }; }
  if (!r || !r.ok) {
    // 409 means a walk is already running — expected when a verified program
    // and a rotation tick race at a region boundary, and harmless: the next
    // tick re-sends the whole matrix anyway. Don't shout about it.
    const busy = /already running/i.test(r && r.error || '');
    if (!busy) {
      ampProgramCache = { program: r && r.partial ? '?' : ampProgramCache.program, step: 0 };
      console.warn('[amps] program failed:', r && r.error);
      if (!fast) showToast(`⚠ Amps: ${(r && r.error) || 'no answer'}${r && r.partial ? ' — PARTIAL' : ''}`);
    }
    return r;
  }
  ampProgramCache = { program, step: step || 0 };
  try { localStorage.setItem('simpleStem.ampProgram.v1', JSON.stringify(ampProgramCache)); } catch (err) {}
  return r;
}

// Fill the program picker from the sidecar registry so the board's
// capabilities stay the single source of truth (the hardcoded <option>s in
// index.html are only the offline fallback). Cached for the session: the
// registry is a constant, and the modal opens often.
let _ampRegistry = null;
async function populateAmpProgramPicker() {
  const sel = document.getElementById('midi-f-amp-program');
  if (!sel) return;
  if (!_ampRegistry) {
    try {
      const r = await fetch('/api/xr18/amp-programs').then(res => res.json());
      if (r && r.ok && Array.isArray(r.programs) && r.programs.length) _ampRegistry = r.programs;
    } catch (err) { /* offline: keep the fallback options */ }
  }
  if (!_ampRegistry) return;
  const keep = sel.value;
  sel.innerHTML = _ampRegistry.map(p =>
    `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)} · ${escapeHtml(p.desc)}</option>`
  ).join('');
  sel.value = keep;
}

// Which program is rotating at song-time t, or null. Pure function of the
// event list and t — the same construction as clickStateAt(): the most recent
// rotate event at-or-before t decides, so scrubbing, looping and pausing are
// all correct with no state machine to resync.
function ampRotateStateAt(t) {
  let live = null;
  for (const e of automationEvents) {
    if (e.t > t) break;                      // automationEvents is sorted by t
    if (e.type === 'amp-rotate-on')  live = e;
    else if (e.type === 'amp-rotate-off') live = null;
  }
  return live;
}
function ampRotateProgramBefore(t) {
  const on = ampRotateStateAt(t - 0.001);
  return (on && on.program) || 'split-by-stem';
}
// Which rotation step should be live at song-time t. floor() of elapsed
// periods, signed by direction: 'left' walks the stems counter-clockwise
// around the ring (a decreasing step), 'right' clockwise.
function ampRotateStepAt(t, on) {
  const period = (on.period > 0) ? on.period : 1;
  const n = Math.floor((t - on.t) / period);
  return (on.dir === 'right') ? n : -n;
}

let ampRotateLastKey = null;
function ampRotateResetCursor() { ampRotateLastKey = null; }

// The scheduler. A separate interval from the 33 Hz automation dispatcher
// because this is a sustained region, not a one-shot: the dispatcher latches
// `fired` and never looks at an event again, which is exactly the model a
// rotation does not fit. 100 ms is plenty — the floor on `period` is 250 ms,
// so a step boundary can never be missed, and each tick is a no-op unless the
// computed step actually changed.
let ampRotateTimer = null;
function startAmpRotateScheduler() {
  if (ampRotateTimer) return;
  ampRotateTimer = setInterval(() => {
    if (!automationEvents.length) return;
    let masterAe = null;
    try {
      const tracks = Object.keys(audioElements || {}).filter(k => audioHasSrc(audioElements[k]));
      if (tracks.length) masterAe = audioElements[tracks[0]];
    } catch (err) {}
    if (!masterAe || masterAe.paused) { ampRotateLastKey = null; return; }
    const on = ampRotateStateAt(masterAe.currentTime);
    if (!on) { ampRotateLastKey = null; return; }
    const step = ampRotateStepAt(masterAe.currentTime, on);
    const key = `${on.t}:${on.program}:${step}`;
    if (key === ampRotateLastKey) return;          // same step, nothing to send
    ampRotateLastKey = key;
    applyAmpProgram(on.program || 'split-by-stem', step, { fast: true }).then(r => {
      // Roll the cursor back if the tick didn't land, so the NEXT tick retries
      // this same step. Without this one dropped tick is permanent: a tick only
      // fires when the computed step CHANGES, so nothing would ever re-send it,
      // and the wedges would sit on a stale step for the rest of the region.
      if (!r || !r.ok) ampRotateLastKey = null;
    });
  }, 100);
}

// Stem ducking — drops every channel strip's gain to 50% of its current
// value during clip playback so the clip sits clearly on top of the
// backing track. Reference-counted (multiple clips overlapping all
// share the ducked state) and snapshot-based so the original values
// restore cleanly even if the operator nudges a fader during a clip.
let _activeClipCount = 0;
let _duckedSnapshot = null;
const STEM_DUCK_FACTOR = 0.5;
const STEM_DUCK_RAMP_SEC = 0.12;
function startStemDucking() {
  if (_activeClipCount === 0 && audioCtx && stripNodes) {
    _duckedSnapshot = {};
    const now = audioCtx.currentTime;
    Object.keys(stripNodes).forEach(stem => {
      const s = stripNodes[stem];
      if (!s || !s.stripGain || !s.stripGain.gain) return;
      try {
        const v = s.stripGain.gain.value;
        _duckedSnapshot[stem] = v;
        s.stripGain.gain.cancelScheduledValues(now);
        s.stripGain.gain.setValueAtTime(v, now);
        s.stripGain.gain.linearRampToValueAtTime(v * STEM_DUCK_FACTOR, now + STEM_DUCK_RAMP_SEC);
      } catch (er) { /* gain.value may be unsupported on some nodes; ignore */ }
    });
  }
  _activeClipCount++;
}
function endStemDucking() {
  _activeClipCount = Math.max(0, _activeClipCount - 1);
  if (_activeClipCount === 0 && audioCtx && stripNodes && _duckedSnapshot) {
    const now = audioCtx.currentTime;
    Object.keys(_duckedSnapshot).forEach(stem => {
      const s = stripNodes[stem];
      if (!s || !s.stripGain || !s.stripGain.gain) return;
      try {
        s.stripGain.gain.cancelScheduledValues(now);
        s.stripGain.gain.setValueAtTime(s.stripGain.gain.value, now);
        s.stripGain.gain.linearRampToValueAtTime(_duckedSnapshot[stem], now + STEM_DUCK_RAMP_SEC);
      } catch (er) {}
    });
    _duckedSnapshot = null;
  }
}

// Play a CUSTOM_LOOPS sample. Bill 2026-07-09: this is now a full
// PAUSE → CLIP → RESUME sequence, not a ducking overlay. When the clip
// fires, whatever transport was running (stems, drum machine, or backing
// track) pauses; the clip plays through the master gain bus; on the
// clip's `ended` event, if we paused a source we resume it.
function firePlayClip(e) {
  const file = e && e.clip;
  if (!file) { console.warn('[play-clip] no clip selected'); return; }
  // Boost in dB → linear gain. 0 dB = 1.0, +5 dB ≈ 1.78, +10 dB ≈ 3.16,
  // +20 dB = 10.0. Web Audio gain has no hard ceiling but the audio
  // device's headroom does, so a soft hot clip will clip at the top.
  const boostDb = (e && Number(e.boost)) || 0;
  const boostGain = Math.pow(10, boostDb / 20);
  // Snapshot which transport (if any) is currently playing so we can
  // resume it after the clip. We pause the ACTIVE source only — no
  // sense unpausing the stem elements if the drum machine was running.
  //
  // EXCEPTION (Bill 2026-07-11): pre-roll semantics. A clip whose event
  // time is at or before ~0.05s is a "before the song starts" clip and is
  // handled by the dedicated pre-roll block in togglePlayPause — the clip
  // plays, THEN stems play. If firePlayClip pauses the newly-started
  // stems from an atZeroNow dispatcher tick, the resume kicks them from
  // currentTime≈0 which the dispatcher can misread and re-fire the same
  // clip event, producing the loop at 00:00 Bill saw. Skip the pause
  // logic entirely for pre-roll clips — just play the audio and be done.
  const isPreRollClip = e && typeof e.t === 'number' && e.t <= 0.05;
  let resumeFn = null;
  try {
    if (isPreRollClip) {
      // no-op — let the pre-roll block own transport control at t=0.
    } else if (drumMachineActive && drumMachineEl && !drumMachineEl.paused) {
      drumMachineEl.pause();
      resumeFn = () => { try { drumMachineEl.play().catch(() => {}); } catch (er) {} };
    } else if (backingTrackActive && backingTrackEl && !backingTrackEl.paused) {
      backingTrackEl.pause();
      resumeFn = () => { try { backingTrackEl.play().catch(() => {}); } catch (er) {} };
    } else if (isPlaying) {
      const active = Object.values(audioElements).filter(ae => audioHasSrc(ae));
      active.forEach(ae => { try { ae.pause(); } catch (er) {} });
      isPlaying = false;
      try { if (els && els.btnPlay) els.btnPlay.innerHTML = `<i data-lucide="play"></i>`; } catch (er) {}
      resumeFn = () => {
        try {
          if (typeof togglePlayPause === 'function' && !isPlaying) togglePlayPause();
        } catch (er) {}
      };
    }
  } catch (er) { console.warn('[play-clip] pause-master failed:', er); }
  try {
    if (!audioCtx) initAudioCtx();
    const a = new Audio('/api/audio/custom-loop/' + encodeURIComponent(file));
    a.preload = 'auto';
    a.crossOrigin = 'anonymous';
    a.volume = 1.0;
    if (audioCtx && masterGainNode) {
      try {
        const src = audioCtx.createMediaElementSource(a);
        if (boostGain !== 1.0) {
          const g = audioCtx.createGain();
          g.gain.value = boostGain;
          src.connect(g).connect(masterGainNode);
        } else {
          src.connect(masterGainNode);
        }
      } catch (er) {
        // createMediaElementSource throws if the element is already
        // wired; fall back to direct element output.
        console.warn('[play-clip] createMediaElementSource failed:', er);
      }
    }
    let endedFired = false;
    const onEnded = () => {
      if (endedFired) return;
      endedFired = true;
      try { a.removeAttribute('src'); a.load(); } catch (er) {}
      if (resumeFn) { const r = resumeFn; resumeFn = null; r(); }
    };
    a.addEventListener('ended', onEnded);
    a.addEventListener('error', onEnded);
    a.play().catch(er => {
      console.warn('[play-clip] play failed:', er);
      // Play failed → resume whatever we paused so the operator isn't
      // left with a silent transport.
      onEnded();
    });
  } catch (er) {
    console.warn('[play-clip] fire failed:', er);
    if (resumeFn) resumeFn();
  }
}

// Apply a fade level to a stem: level 0 = mute on + fader 0, level n in
// 1..10 = mute off + fader at n*10%. Updates mixerState, the visible
// mute/fader controls, and triggers applyMixerVolumes so the audio
// hardware/Web Audio gain nodes follow.
// The faders besides the six stems (Bill 2026-12-11: "all faders should be the same"): the kit pieces and the extras row register
// an adapter here, { has(id), letter(id), levels(), apply(id, level) }, and their strips ride the timeline (INIT, fades, mutes) as the stems do.
function faderAdapterFor(id) { return Object.values(window.faderAdapters || {}).find(a => a.has(id)) || null; }
function faderLetter(id) { const a = STEM_LETTER[id] ? null : faderAdapterFor(id); return STEM_LETTER[id] || (a && a.letter(id)) || '?'; }
function applyFadeToStem(stem, level) {
  if (stem && mixerState.muted && !(stem in mixerState.muted)) { const ad = faderAdapterFor(stem); if (ad) ad.apply(stem, level); return; }
  if (!stem || !mixerState.muted || !(stem in mixerState.muted)) return;
  level = Math.max(0, Math.min(10, Math.round(level * 10) / 10));
  const wantMute = (level === 0);
  const vol = wantMute ? 0 : (level / 10);
  if (mixerState.muted[stem] !== wantMute) {
    mixerState.muted[stem] = wantMute;
    const btn = document.getElementById(`mute-${stem}`);
    if (btn) btn.classList.toggle('active', wantMute);
  }
  // Only set fader if we're unmuting (or fading to a specific value).
  // For mute, we don't reset the user's prior fader position.
  if (!wantMute) {
    mixerState.volumes[stem] = vol;
    const fader = document.getElementById(`fader-${stem}`);
    const val = document.getElementById(`val-${stem}`);
    if (fader) fader.value = vol;
    if (val) val.textContent = `${Math.round(vol * 100)}%`;
  }
  if (typeof applyMixerVolumes === 'function') applyMixerVolumes();
  if (typeof saveMixerState === 'function') saveMixerState();
}

// The six stems as the timeline leaves them at song time T (Bill 2026-12-10: the stems started muted although the
// mute was to come later): the INIT state first, then every fade, mute and unmute at or before T, in time order.
// A stem the timeline never touches before T is left as it stands. Used when the playhead goes back (or play starts
// again) so the strips show the start of the song and not where the last run left them. The Drums-only case (drum
// machine as the source) moves just the Drums strip, as the dispatcher does.
function automationApplyStemsAt(T) {
  const lvl = {};
  for (const e of automationEvents) {
    if (e.type === 'init' && e.state && typeof e.state === 'object') Object.assign(lvl, e.state);
  }
  const moves = automationEvents.filter(e => (e.type === 'fade' || e.type === 'mute' || e.type === 'unmute') && e.stem && e.t <= T)
    .sort((a, b) => a.t - b.t);
  for (const e of moves) {
    lvl[e.stem] = e.type === 'mute' ? 0 : e.type === 'unmute' ? 10
      : (typeof e.level === 'number') ? e.level : (typeof e.value === 'number') ? Math.round(e.value * 10) : 0;
  }
  for (const [stem, level] of Object.entries(lvl)) {
    if (drumMachineActive && stem !== 'drums') continue;
    applyFadeToStem(stem, level);
  }
}

async function sendMidiNow(event) {
  // Translate device key → port substring the sidecar can match.
  const portNeedle = MIDI_PORT_FOR_DEVICE[event.device] || event.device || '';
  const body = { port: portNeedle, type: event.type, channel: event.channel };
  if (event.type === 'pc') body.program = event.program;
  else if (event.type === 'cc') { body.controller = event.controller; body.value = event.value; }
  const r = await fetch('/api/midi/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

// Remember what the user picked last time so the dialog opens with their
// most recent choices instead of starting from scratch. Keyed by action
// type so PC and CC each keep their own "last values."
const LAST_TYPE_KEY    = 'simpleStem.midiLastType.v1';
const LAST_BY_TYPE_KEY = 'simpleStem.midiLastByType.v1';
const CH_BY_DEVICE_KEY = 'simpleStem.midiChannelByDevice.v1';

function loadLastActionType() {
  try { return localStorage.getItem(LAST_TYPE_KEY) || 'pc'; } catch (e) { return 'pc'; }
}
function saveLastActionType(t) {
  try { localStorage.setItem(LAST_TYPE_KEY, t); } catch (e) {}
}
function loadLastByType() {
  try {
    const raw = localStorage.getItem(LAST_BY_TYPE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) { return {}; }
}
function saveLastByType(m) {
  try { localStorage.setItem(LAST_BY_TYPE_KEY, JSON.stringify(m)); } catch (e) {}
}
function loadChannelByDevice() {
  try {
    const raw = localStorage.getItem(CH_BY_DEVICE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) { return {}; }
}
function saveChannelByDevice(m) {
  try { localStorage.setItem(CH_BY_DEVICE_KEY, JSON.stringify(m)); } catch (e) {}
}
// Bump these stores after a successful Save.
function recordActionDefaults(a) {
  if (!a || !a.type) return;
  saveLastActionType(a.type);
  const m = loadLastByType();
  m[a.type] = Object.assign({}, a);
  delete m[a.type].t;       // time is per-event, not a default
  delete m[a.type].label;   // label is per-event, not a default
  delete m[a.type].fired;
  saveLastByType(m);
  if (a.device && a.channel != null) {
    const c = loadChannelByDevice();
    c[a.device] = a.channel;
    saveChannelByDevice(c);
  }
}

function setupMidiUI() {
  setupMidiActionRow();
  const lane = document.getElementById('midi-lane');
  if (!lane) return;
  lane.addEventListener('click', (e) => {
    if (e.target.closest('.midi-event-marker')) return;
    if (e.target.closest('.automation-section-divider')) return;
    // Empty-lane click no longer opens the MIDI modal — the cross-hair
    // cursor was getting in the way of grabbing section dividers and
    // section labels. Use the 'M' keyboard shortcut instead.
    automationSelectedIdx = null;
    renderAutomationLane();
  });

  // Delete key removes the selected marker. Skip if a text input is focused.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    const tgt = e.target;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' ||
                tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
    if (automationSelectedIdx == null) return;
    e.preventDefault();
    deleteSelectedMarker();
  });

  // Re-render the lane whenever the active audio element learns its
  // duration. Without this the lane stays empty until the playback loop
  // happens to repaint (i.e. user presses play). With it, markers paint
  // as soon as the first stem's `loadedmetadata` fires.
  Object.values(audioElements || {}).forEach(ae => {
    ae.addEventListener('loadedmetadata', () => renderAutomationLane());
    ae.addEventListener('durationchange', () => renderAutomationLane());
  });

  document.getElementById('midi-f-type').addEventListener('change', () => {
    midiModalTypeChanged();
    // Switch in the remembered defaults for the newly-picked type so the
    // form mirrors what the user did the LAST time they used this type.
    const newType = document.getElementById('midi-f-type').value;
    const lastByType = loadLastByType();
    const d = lastByType[newType];
    if (d) {
      if (d.device  != null) document.getElementById('midi-f-device').value  = d.device;
      if (d.channel != null) document.getElementById('midi-f-channel').value = d.channel;
      if (d.program != null && document.getElementById('midi-f-program'))
        document.getElementById('midi-f-program').value = d.program;
      if (d.controller != null && document.getElementById('midi-f-controller'))
        document.getElementById('midi-f-controller').value = d.controller;
      if (d.value != null && document.getElementById('midi-f-value'))
        document.getElementById('midi-f-value').value = d.value;
      if (d.note != null && document.getElementById('midi-f-note'))
        document.getElementById('midi-f-note').value = d.note;
      if (d.velocity != null && document.getElementById('midi-f-velocity'))
        document.getElementById('midi-f-velocity').value = d.velocity;
      if (d.stem != null && document.getElementById('midi-f-stem'))
        document.getElementById('midi-f-stem').value = d.stem;
    }
    updateShorthandPreview();
  });
  // When the user picks a different device, reload the channel they last
  // used WITH THAT device — so "I always send to my Helix on ch4 and my
  // XR18 on ch5" stays sticky.
  document.getElementById('midi-f-device').addEventListener('change', () => {
    const dev = document.getElementById('midi-f-device').value;
    const m = loadChannelByDevice();
    if (m[dev] != null) document.getElementById('midi-f-channel').value = m[dev];
    updateShorthandPreview();
  });
  // Live shorthand preview — refresh whenever any modal input changes.
  // Covers channel/program/controller/value/note/velocity/stem.
  const previewFields = [
    'midi-f-channel', 'midi-f-program', 'midi-f-controller',
    'midi-f-value', 'midi-f-note', 'midi-f-velocity', 'midi-f-stem',
    'midi-f-device',
  ];
  for (const id of previewFields) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener('input',  updateShorthandPreview);
    el.addEventListener('change', updateShorthandPreview);
  }
  // CC quick-pick: when the user selects a common controller from the
  // preset dropdown, write it into the Controller field. They can still
  // edit it afterward.
  const ccPreset = document.getElementById('midi-f-cc-preset');
  if (ccPreset) {
    ccPreset.addEventListener('change', () => {
      if (!ccPreset.value) return;
      document.getElementById('midi-f-controller').value = ccPreset.value;
      // Don't auto-fill the label anymore — the user wanted the shorthand
      // (e.g. M4C121=0) to be the saved value when label is left blank.
      updateShorthandPreview();
    });
  }
  document.getElementById('midi-btn-cancel').addEventListener('click', closeMidiModal);
  document.querySelector('#midi-modal .midi-modal-backdrop').addEventListener('click', closeMidiModal);

  // Modal "Save" commits the event into the IN-MEMORY list only. The
  // user explicitly persists via the SAVE ACTIONS button on the lane
  // toolbar, or the song-end auto-save handles it. This matches how the
  // user described the workflow: build up the timeline live, then commit.
  document.getElementById('midi-btn-save').addEventListener('click', () => {
    if (!automationCurrentBase) {
      const s = document.getElementById('midi-modal-status');
      s.textContent = 'No song loaded.';
      s.className = 'midi-modal-status error';
      return;
    }
    const ev = readMidiModalForm();
    // The Label field already carries the shorthand by default (the form
    // syncs as the user types), so usually .label is non-empty. If the
    // user blanked it on purpose, fall back to the shorthand so the
    // timeline chip still reads something.
    if (!ev.label) ev.label = actionShorthand(ev);
    if (automationEditingIdx === null) automationEvents.push(ev);
    else automationEvents[automationEditingIdx] = ev;
    automationEvents.sort((a, b) => a.t - b.t);
    // Remember per-type defaults + per-device channel so the next open
    // of this dialog starts where we left off.
    recordActionDefaults(ev);
    renderAutomationLane();
    markAutomationDirty();
    closeMidiModal();
  });

  document.getElementById('midi-btn-delete').addEventListener('click', () => {
    if (automationEditingIdx === null) return;
    automationEvents.splice(automationEditingIdx, 1);
    renderAutomationLane();
    markAutomationDirty();
    closeMidiModal();
  });

  // INIT — snapshot the current mixer state as a single 'init' event at t=0
  // AND clear every adjustment made across the song (click on/off, MIDI, fades,
  // mutes...) so the current faders are the starting state and nothing moves
  // them afterwards. Placed lyric lines are left alone (Bill 2026-12-07: "Init
  // should set the current fader settings to be the starting state for the
  // song AND it should clear all adjustments across the song but leave Lyrics
  // alone"). Bill 2026-07-10: the old INIT wiped the whole timeline and ate a
  // full Tainted Love lyrics pass; lyrics are only removed by Clear Lyrics or
  // by a confirmed lyrics replace. Section markers are not events and stay. A block 'I' marker renders
  // at the left edge to indicate the saved initial state. Like every other
  // edit, INIT is in-memory until the user hits SAVE.
  const initBtn = document.getElementById('midi-btn-init-state');
  if (initBtn) {
    initBtn.addEventListener('click', () => {
      if (!automationCurrentBase) return;
      const STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
      const state = {};
      for (const stem of STEMS) {
        if (!(stem in (mixerState.volumes || {}))) continue;
        const vol = mixerState.volumes[stem];
        const muted = mixerState.muted[stem];
        state[stem] = muted ? 0 : Math.max(0, Math.min(10, Math.round(vol * 100) / 10));
      }
      for (const ad of Object.values(window.faderAdapters || {})) Object.assign(state, ad.levels());      // the kit pieces and the extras row
      const hadInit = automationEvents.some(e => e.type === 'init');
      const clearedN = automationEvents.filter(e => e.type !== 'init' && e.type !== 'lyric-line').length;
      automationEvents = automationEvents.filter(e => e.type === 'lyric-line');
      automationEvents.unshift({ t: 0, type: 'init', state, fired: false });
      automationSelectedIdx = null;
      renderAutomationLane();
      markAutomationDirty();
      showToast((hadInit ? 'INIT state updated from the current mix' : 'INIT state captured from the current mix')
        + (clearedN ? `, ${clearedN} other action${clearedN === 1 ? '' : 's'} cleared` : '') + ' (lyrics kept) — hit SAVE to persist');
    });
  }

  const setStartBtn = document.getElementById('midi-btn-set-start');
  if (setStartBtn) setStartBtn.addEventListener('click', () => { setStartAtPlayhead(); });

  // ── MIDI action row: +Action and +Clip ──

  // Shorthand the user can read at a glance. Format follows Bill's
  // example "M4P12" (MIDI channel 4, Program 12).
  function actionShorthand(a) {
    if (!a) return '';
    if (a.type === 'pc') return `M${a.channel}P${a.program}`;
    if (a.type === 'cc') return `M${a.channel}C${a.controller}=${a.value}`;
    if (a.type === 'note_on')  return `M${a.channel}N+${a.note}v${a.velocity}`;
    if (a.type === 'note_off') return `M${a.channel}N-${a.note}`;
    if (a.type === 'mute')     return `${(a.stem||'?')[0].toUpperCase()}-mute`;
    if (a.type === 'unmute')   return `${(a.stem||'?')[0].toUpperCase()}-on`;
    if (a.type === 'fade')     return `${(a.stem||'?')[0].toUpperCase()}${a.level}`;
    return a.type || '?';
  }

  function setupMidiActionRow() {
    const addBtn = document.getElementById('midi-btn-add-event');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        if (!automationCurrentBase) { alert('Load a song first.'); return; }
        openMidiModal(null);
        const timeEl = document.getElementById('midi-f-time');
        if (timeEl) timeEl.value = currentPlayheadSec().toFixed(2);
        // Re-render shorthand preview from current field values.
        updateShorthandPreview();
      });
    }
    // + CLIP button: quick-drop a Play Clip action without going through
    // the full Action editor. Opens a focused modal that asks only for
    // the clip and anchor mode (start-at-playhead or end-at-playhead).
    const countBtn = document.getElementById('midi-btn-add-countin');
    if (countBtn) countBtn.addEventListener('click', () => { countBtn.blur(); addCountStartAtPlayhead(); });
    const clipBtn = document.getElementById('midi-btn-add-clip');
    if (clipBtn) {
      clipBtn.addEventListener('click', () => {
        if (!automationCurrentBase) { alert('Load a song first.'); return; }
        openClipQuickModal();
      });
    }
  }
  window.__actionShorthand   = actionShorthand;

  // Per user spec: the shorthand is now the DEFAULT VALUE of the Label
  // field — it tracks the form as you type. The user can overwrite the
  // label with anything they want, and we only re-sync when the label is
  // empty or still matches the previously-derived shorthand. This keeps
  // a user-typed "Big Lead Patch" from being clobbered when they nudge
  // the channel after typing.
  let _lastAutoShorthand = '';
  function updateShorthandPreview() {
    const labelEl = document.getElementById('midi-f-label');
    if (!labelEl) return;
    try {
      const a = readMidiModalForm();
      const sh = actionShorthand(a) || '';
      if (!labelEl.value || labelEl.value === _lastAutoShorthand) {
        labelEl.value = sh;
      }
      _lastAutoShorthand = sh;
    } catch (e) { /* ignore */ }
  }
  // Reset the auto-sync watermark when the modal opens so the first
  // re-sync after edit takes hold cleanly.
  window.__resetShorthandWatermark = () => { _lastAutoShorthand = ''; };
  window.__updateShorthandPreview = updateShorthandPreview;

  // Lane toolbar — SAVE ACTIONS commits in-memory events to metadata.json;
  // CLEAR ACTIONS wipes them (and saves the empty list so the wipe sticks).
  document.getElementById('midi-btn-save-actions').addEventListener('click', async () => {
    if (!automationCurrentBase) return;
    try {
      await saveAutomationForSong(automationCurrentBase, automationEvents);
      const n = automationEvents.length;
      showToast(`Saved ${n} action${n === 1 ? '' : 's'} (incl. lyrics) to the song`);
    } catch (err) {
      alert(`Save failed: ${err.message}`);
    }
  });
  // ACCEPT button removed 2026-07-22 (Bill) — candidates still auto-seed
  // when a song has zero saved sections, and SAVE persists sections along
  // with actions/lyrics/count-in via saveAutomationForSong.

  // NEXT ▶ — jump to the next song in the library that has zero saved
  // sections, so you can work through the catalog without manually picking.
  // Uses the existing /api/song/:base/automation endpoint to peek at each
  // candidate before loading audio — cheap, no autoplay.
  document.getElementById('midi-btn-next-unsectioned').addEventListener('click', async () => {
    if (!mergedLibrary || !mergedLibrary.length) { alert('Library still loading.'); return; }
    // Build an ordered list of stems-having songs, starting AFTER the current.
    const stemsRows = mergedLibrary
      .map(m => m.variants.find(v => v.type === 'stems'))
      .filter(Boolean);
    const curBase = automationCurrentBase;
    const startIdx = curBase ? stemsRows.findIndex(v => v.folderName === curBase) : -1;
    const ordered = [
      ...stemsRows.slice(startIdx + 1),
      ...stemsRows.slice(0, Math.max(0, startIdx + 1)),
    ];
    for (const v of ordered) {
      try {
        const r = await fetch(`/api/song/${encodeURIComponent(v.folderName)}/automation?_=${Date.now()}`);
        const d = await r.json();
        const has = Array.isArray(d.sections) && d.sections.length > 0;
        if (!has) {
          loadSong(v, { autoplay: false });
          return;
        }
      } catch (e) { /* keep walking */ }
    }
    alert('Every song in the library already has at least one section marker.');
  });

  document.getElementById('midi-btn-clear-actions').addEventListener('click', async () => {
    if (!automationCurrentBase) return;
    // CLEAR removes the tags across the visualizer and nothing else (Bill 2026-12-07: "do not adjust anything on
    // clear except the removal of tags"): every action, the INIT marker included, goes; the faders, mutes and solos
    // are NOT touched. Placed lyric lines stay ("Clear should NOT delete lyrics"; Clear Lyrics takes them off) and so
    // do the section markers (Intro/Verse/Chorus/etc., structural cues, not automation). INIT sets a new starting state.
    // (Until 2026-12-07 the INIT was kept: Bill 2026-07-10, "CLEAR must not touch it".)
    const kept = automationEvents.filter(e => e.type === 'lyric-line');
    const clearedN = automationEvents.length - kept.length;
    automationEvents = kept;
    renderAutomationLane();
    markAutomationDirty();
    try {
      // saveAutomationForSong reads the current automationSections at send
      // time, so they ride along untouched; the strips, as they are, go with it as the song's mix.
      await saveAutomationForSong(automationCurrentBase, automationEvents);
      showToast(`Cleared ${clearedN} action${clearedN === 1 ? '' : 's'} (the faders were not touched; sections and placed lyrics kept)`);
    } catch (err) {
      alert(`Clear-save failed: ${err.message}. Local state cleared but disk still has old data.`);
    }
  });

  document.getElementById('midi-btn-test').addEventListener('click', async () => {
    const ev = readMidiModalForm();
    const s = document.getElementById('midi-modal-status');
    // Amp actions are OSC, not MIDI — sendMidiNow would fail with a confusing
    // port error. Fire them through the same handler the dispatcher uses so
    // Test send actually moves the wedges, which is the point of testing it.
    if (ev.type === 'amp-program' || ev.type === 'amp-rotate-on' || ev.type === 'amp-rotate-off') {
      try {
        await fireAutomationEvent(ev.type === 'amp-rotate-on'
          ? { ...ev, type: 'amp-program', step: 0 } : ev);
        s.textContent = ev.type === 'amp-rotate-on'
          ? `sent ${ev.program} at step 0 (rotation itself only runs during playback)`
          : `sent ${ev.program || 'reset'} to the XR18 wedges`;
        s.className = 'midi-modal-status ok';
      } catch (err) {
        s.textContent = `amp program failed: ${err.message}`;
        s.className = 'midi-modal-status error';
      }
      return;
    }
    try {
      const r = await sendMidiNow(ev);
      if (r.ok) {
        s.textContent = `sent to ${r.sent_to}`;
        s.className = 'midi-modal-status ok';
      } else {
        s.textContent = `error: ${r.error || 'unknown'}` +
          (r.available ? ` (ports: ${r.available.join(', ') || 'none'})` : '');
        s.className = 'midi-modal-status error';
      }
    } catch (err) {
      s.textContent = `send failed: ${err.message}`;
      s.className = 'midi-modal-status error';
    }
  });

  // Playhead-driven dispatcher. 30 Hz is enough for tight cueing without
  // hammering the sidecar. Re-renders the lane only when an event fires (so
  // the marker turns green). Seek-back resets `fired` flags for events past
  // the new position so they fire again when crossed.
  automationDispatchTimer = setInterval(() => {
    if (!automationEvents.length) return;
    let masterAe = null;
    let now, drumOnly = false;
    if (drumMachineActive && drumMachineEl) {
      // The drum machine is the source: the song clock drives the dispatcher, and only the Drums strip's moves fire.
      if (!drumClock.running) return;
      now = drumClockSec(); drumOnly = true;
    } else {
    try {
      const tracks = Object.keys(audioElements || {}).filter(k => audioHasSrc(audioElements[k]));
      if (tracks.length) masterAe = audioElements[tracks[0]];
    } catch (e) {}
    if (!masterAe || masterAe.paused) return;
    now = masterAe.currentTime;
    }
    if (now + 0.05 < automationLastTime) {
      automationEvents.forEach(e => { if (e.t >= now) e.fired = false; });
      automationApplyStemsAt(now);        // the strips as the timeline has them at this spot, not as the last run left them
      renderAutomationLane();
    }
    let anyFired = false;
    for (const e of automationEvents) {
      if (drumOnly && !((e.type === 'fade' || e.type === 'mute' || e.type === 'unmute') && e.stem === 'drums') && !(e.type === 'init' && e.state && e.state.drums != null)) continue;
      // Normal forward sweep: events whose time falls inside (lastTime, now].
      // Plus init-block semantics: any t === 0 event fires on the FIRST tick
      // after play begins (lastTime is still 0, now has just advanced past
      // it). The strict-> in the normal predicate would otherwise skip t=0
      // events forever because 0 > 0 is false.
      // LYRIC LOOK-AHEAD: lyric-line events fire LYRIC_LOOK_AHEAD_SEC
      // (1 s) before their tap time so the singer gets visual prep. Visual
      // position on the lane stays at e.t; only the dispatch boundary moves.
      const effectiveT = (e.type === 'lyric-line') ? e.t - LYRIC_LOOK_AHEAD_SEC : e.t;
      const inWindow  = effectiveT > automationLastTime && effectiveT <= now;
      const atZeroNow = e.t === 0 && automationLastTime === 0 && now > 0;
      if (!e.fired && (inWindow || atZeroNow)) {
        if (drumOnly && e.type === 'init') applyFadeToStem('drums', e.state.drums);     // the saved start level of the Drums strip
        else fireAutomationEvent(e).catch(err => console.warn('[automation] fire failed:', err));
        e.fired = true;
        anyFired = true;
      }
    }
    automationLastTime = now;
    if (anyFired) renderAutomationLane();
  }, 33);
  // The amp-rotation scheduler runs alongside, on its own cadence. It cannot
  // live in the loop above: that loop latches `fired` per event and never
  // revisits it, which is precisely the model a sustained region does not fit.
  startAmpRotateScheduler();
}

// ──────────────────────────────────────────────────────────────────────────
// AI Setlist Builder (v3 — multi-bot)
//
// Operator types or dictates a gig description, picks which chatbots
// to query via checkboxes (Claude / ChatGPT / Gemini / DeepSeek /
// Perplexity / Grok 3 — all on by default, persisted to localStorage),
// then clicks Generate. The server writes the prompt to disk and kicks
// off a Keyboard Maestro macro that drives each selected bot's web UI
// in Chrome. The browser polls every 4 s and renders each bot's reply
// in its own card as it lands. Each card has its own Save button so
// the operator can pick whichever flow they like best.
//
// Manual-paste fallback: each pending bot card carries a textarea +
// Submit button. If the operator doesn't have a macro for that bot
// (or it's misbehaving), they can run the chat themselves, paste the
// reply into the textarea, hit Submit. The portal writes it to the
// per-bot response file and the next poll picks it up like a macro
// would have.
async function setupAiSetlistBuilder() {
  const promptEl    = document.getElementById('ai-setlist-prompt');
  const goBtn       = document.getElementById('btn-ai-setlist-generate');
  const micBtn      = document.getElementById('btn-ai-setlist-mic');
  const statusEl    = document.getElementById('ai-setlist-status');
  const checkboxesEl= document.getElementById('ai-bot-checkboxes');
  const resultsEl   = document.getElementById('ai-setlist-results');
  if (!promptEl || !goBtn || !checkboxesEl || !resultsEl) return;

  // ── Chatbot checkboxes ────────────────────────────────────────────
  // Fetch the supported bot list from the server (single source of
  // truth) and render checkboxes. Selection persists to localStorage.
  const BOTS_KEY = 'simpleStem.aiSetlistBots';
  let bots = [];
  try {
    const r = await fetch('/api/setlist/ai-bots');
    const d = await r.json();
    bots = d.bots || [];
  } catch (e) { console.warn('[ai-setlist] bot list fetch failed:', e); }
  if (!bots.length) {
    bots = [
      { id: 'claude',     name: 'Claude' },
      { id: 'chatgpt',    name: 'ChatGPT' },
      { id: 'gemini',     name: 'Gemini' },
      { id: 'deepseek',   name: 'DeepSeek' },
      { id: 'perplexity', name: 'Perplexity' },
      { id: 'grok',       name: 'Grok 3' },
    ];
  }
  // Load saved selection; default to all selected.
  let selected;
  try {
    const raw = localStorage.getItem(BOTS_KEY);
    selected = raw ? JSON.parse(raw) : null;
  } catch (e) { selected = null; }
  if (!Array.isArray(selected) || !selected.length) selected = bots.map(b => b.id);
  checkboxesEl.innerHTML = bots.map(b => `
    <label class="ai-bot-checkbox">
      <input type="checkbox" value="${b.id}" ${selected.includes(b.id) ? 'checked' : ''}>
      <span class="ai-bot-name">${escapeHtml(b.name)}</span>
    </label>
  `).join('');
  checkboxesEl.addEventListener('change', () => {
    const chosen = Array.from(checkboxesEl.querySelectorAll('input[type="checkbox"]:checked')).map(c => c.value);
    try { localStorage.setItem(BOTS_KEY, JSON.stringify(chosen)); } catch (e) {}
  });
  function readSelectedBots() {
    return Array.from(checkboxesEl.querySelectorAll('input[type="checkbox"]:checked')).map(c => c.value);
  }

  let pollTimer = null;
  let currentJobBots = [];

  // ── Voice input + microphone panel ─────────────────────────────────
  // Two parallel mic captures, same pattern HOLODECK uses:
  //
  //   (a) navigator.mediaDevices.getUserMedia → AudioContext → AnalyserNode
  //       drives the VU meter, RMS/peak readouts, AudioCtx state, stream
  //       state — proves the system is HEARING the operator even when the
  //       speech engine is misbehaving.
  //
  //   (b) Web Speech API SpeechRecognition handles the actual transcription;
  //       interim results stream into the "Heard" line live, final results
  //       commit into the prompt textarea.
  //
  // Mic device picker writes to its own localStorage key (aiSetlistMicId)
  // so the operator can use a different mic here than HOLODECK uses.
  const panelEl   = document.getElementById('aism-panel');
  const stateEl   = document.getElementById('aism-state');
  const micSelect = document.getElementById('aism-mic-select');
  const vuEl      = document.getElementById('aism-vu');
  const vuDbEl    = document.getElementById('aism-vu-db');
  const rmsEl     = document.getElementById('aism-rms');
  const peakRawEl = document.getElementById('aism-peak');
  const streamEl  = document.getElementById('aism-stream');
  const actxEl    = document.getElementById('aism-actx');
  const heardEl   = document.getElementById('aism-heard');
  const AISM_KEY  = 'aiSetlistMicId';
  const AISM_VU_SEGMENTS = 20;

  if (vuEl && !vuEl.children.length) {
    vuEl.innerHTML = Array.from({ length: AISM_VU_SEGMENTS },
      (_, i) => `<span class="aism-vu-seg" data-i="${i}"></span>`).join('');
  }
  // Populate the mic dropdown at boot. Labels are anonymous ("microphone
  // 1", etc) until the operator grants mic permission once; clicking
  // Speak the first time will re-populate with real device names.
  populateAismMicList().catch(() => {});

  async function populateAismMicList() {
    if (!micSelect) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter(d => d.kind === 'audioinput');
      let saved = '';
      try { saved = localStorage.getItem(AISM_KEY) || ''; } catch (e) {}
      micSelect.innerHTML = '<option value="">(default)</option>' + mics.map((d, i) => {
        const label = (d.label || `microphone ${i + 1}`).replace(/[<>"&]/g, '');
        const selected = d.deviceId === saved ? ' selected' : '';
        return `<option value="${d.deviceId}"${selected}>${label}</option>`;
      }).join('');
    } catch (e) { console.warn('[ai-setlist mic] enumerateDevices failed:', e); }
  }

  let micRecognition = null;
  let micActive      = false;
  let micStream      = null;
  let micAudioCtx    = null;
  let micAnalyser    = null;
  let micRAF         = 0;
  let micRestartReq  = false;
  let committedLen   = 0;
  let _diagFrame     = 0;

  function setAismState(text, cls) {
    if (!stateEl) return;
    stateEl.textContent = text;
    stateEl.className = 'aism-state ' + (cls || '');
  }
  function setAismVU(level) {
    if (!vuEl) return;
    const segs = vuEl.querySelectorAll('.aism-vu-seg');
    const lit = Math.round(level * AISM_VU_SEGMENTS);
    segs.forEach((s, i) => s.classList.toggle('lit', i < lit));
    if (vuDbEl) {
      const db = level > 0.001 ? Math.max(-40, Math.min(0, 20 * Math.log10(level))).toFixed(0) : null;
      vuDbEl.textContent = db === null ? '-∞' : (db + ' dB');
    }
  }
  function drawAismMeter() {
    if (!micAnalyser) return;
    const data = new Uint8Array(micAnalyser.frequencyBinCount);
    micAnalyser.getByteTimeDomainData(data);
    let sum = 0, peakRaw = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
      const av = Math.abs(data[i] - 128);
      if (av > peakRaw) peakRaw = av;
    }
    const rms = Math.sqrt(sum / data.length);
    const level = Math.min(1, rms * 4);
    setAismVU(level);
    // Slow the numeric readouts so they're legible (~4 Hz).
    if ((_diagFrame++ & 15) === 0) {
      if (rmsEl)     rmsEl.textContent = rms.toFixed(3);
      if (peakRawEl) peakRawEl.textContent = String(peakRaw);
      if (actxEl)    actxEl.textContent = micAudioCtx ? micAudioCtx.state : '—';
      if (streamEl && micStream) {
        const t = micStream.getAudioTracks()[0];
        streamEl.textContent = t
          ? `${t.readyState} · ${(t.label || '(no label)').slice(0, 32)}${t.muted ? ' · OS-muted' : ''}`
          : 'no track';
      }
    }
    micRAF = requestAnimationFrame(drawAismMeter);
  }

  async function startAismMic() {
    if (micActive) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      setStatus('Voice recognition not supported in this browser.', 'err');
      return;
    }
    // Chrome enforces ONE active SpeechRecognition per page. If HOLODECK
    // is currently listening, the new SR call immediately ends (onstart
    // → onaudiostart → onaudioend → onend with null error). Stop HOLODECK
    // first to free the engine.
    try {
      if (window.HOLODECK && typeof window.HOLODECK.stop === 'function') {
        console.log('[aism] stopping HOLODECK to free the Web Speech engine');
        window.HOLODECK.stop();
        await new Promise(r => setTimeout(r, 300));
      }
    } catch (e) { console.warn('[aism] HOLODECK.stop() failed:', e); }
    setAismState('● requesting mic…', 'on');

    // Picker drives the VU meter via { deviceId: { exact: X } }. Without
    // `exact`, Chrome treats the deviceId as a soft preference and silently
    // falls back to its own chosen default (often the first audio device,
    // which on this rig is the XR18 — silent when powered off).
    //
    // `exact` does NOT affect Web Speech. SR is independently hard-bound
    // to Chrome's per-site default mic, configured at
    // chrome://settings/content/microphone. So the picker controls VU,
    // Chrome's per-site setting controls SR — two separate dials.
    let savedMic = '';
    try { savedMic = localStorage.getItem(AISM_KEY) || ''; } catch (e) {}
    const constraints = savedMic
      ? { audio: { deviceId: { exact: savedMic } } }
      : { audio: true };
    console.log('[aism] requesting mic with constraints:', JSON.stringify(constraints));
    try {
      micStream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (e) {
      console.warn('[ai-setlist mic] getUserMedia failed:', e);
      setAismState('✗ mic blocked', 'err');
      setStatus('Microphone permission denied or device unavailable.', 'err');
      return;
    }
    populateAismMicList();

    try {
      micAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (micAudioCtx.state === 'suspended') {
        try { await micAudioCtx.resume(); } catch (e) {}
      }
      const src = micAudioCtx.createMediaStreamSource(micStream);
      micAnalyser = micAudioCtx.createAnalyser();
      micAnalyser.fftSize = 256;
      micAnalyser.smoothingTimeConstant = 0.5;
      src.connect(micAnalyser);
      drawAismMeter();
    } catch (e) { console.warn('[ai-setlist mic] meter init failed:', e); }

    // Speech recognition. Interim results stream into the "Heard" line
    // live so the operator sees what the engine thinks they're saying.
    // Only final results commit into the prompt textarea.
    //
    // Diagnostics: every lifecycle event logs to the console with the
    // [aism] tag, and the state badge reflects what stage the engine is
    // in. If VU is moving but text isn't appearing, the badge will say
    // why -- e.g. "✗ not-allowed", "✗ network", or "● running (no result yet)".
    committedLen = promptEl.value.length;
    let lastRecogError = null;
    let resultsSeen    = 0;
    micRecognition = new SR();
    micRecognition.continuous     = true;
    micRecognition.interimResults = true;
    micRecognition.lang           = 'en-US';
    micRecognition.onstart      = () => { console.log('[aism] recog onstart');      setAismState('● running (no result yet)', 'on'); };
    micRecognition.onaudiostart = () => { console.log('[aism] recog onaudiostart'); };
    micRecognition.onspeechstart= () => { console.log('[aism] recog onspeechstart');setAismState('● hearing speech', 'on'); };
    micRecognition.onspeechend  = () => { console.log('[aism] recog onspeechend'); };
    micRecognition.onaudioend   = () => { console.log('[aism] recog onaudioend'); };
    micRecognition.onnomatch    = () => { console.log('[aism] recog onnomatch'); };
    micRecognition.onresult = (ev) => {
      resultsSeen++;
      console.log('[aism] recog onresult', resultsSeen, 'results so far');
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        const txt = (r[0].transcript || '').trim();
        if (r.isFinal) {
          const sep = promptEl.value.length && !promptEl.value.endsWith(' ') ? ' ' : '';
          promptEl.value = promptEl.value + sep + txt;
          committedLen = promptEl.value.length;
          if (heardEl) {
            heardEl.textContent = txt;
            heardEl.classList.remove('interim');
          }
          setAismState('✓ committed phrase', 'on');
        } else {
          const sep = committedLen && promptEl.value[committedLen - 1] !== ' ' ? ' ' : '';
          promptEl.value = promptEl.value.slice(0, committedLen) + sep + txt;
          if (heardEl) {
            heardEl.textContent = txt + ' …';
            heardEl.classList.add('interim');
          }
          setAismState('● hearing speech', 'on');
        }
      }
      promptEl.scrollTop = promptEl.scrollHeight;
    };
    // Reset the no-speech counter every time real speech is heard, so
    // a brief silent stretch doesn't accumulate into the "stop trying"
    // threshold. onspeechstart is the trustworthy signal here.
    const _origSpeechStart = micRecognition.onspeechstart;
    micRecognition.onspeechstart = (ev) => {
      noSpeechStreak = 0;
      if (typeof _origSpeechStart === 'function') _origSpeechStart(ev);
    };
    let noSpeechStreak = 0;
    micRecognition.onerror = (ev) => {
      lastRecogError = ev.error || 'unknown';
      console.warn('[aism] recog onerror:', lastRecogError, ev);
      if (lastRecogError === 'no-speech') {
        noSpeechStreak++;
        if (noSpeechStreak === 1) {
          // First no-speech is normal — Web Speech fires it after every
          // silent stretch, even mid-session. Don't alarm the operator.
          setAismState('● listening (waiting for speech)', 'on');
        } else if (noSpeechStreak >= 3) {
          // Three in a row strongly implies SR is bound to a silent mic.
          // Web Speech ignores the picker — it uses Chrome's per-site
          // default. The fix is at chrome://settings/content/microphone.
          setAismState('✗ no speech — open chrome://settings/content/microphone and set the right mic', 'err');
          micRestartReq = false;
        }
      } else {
        setAismState('✗ ' + lastRecogError, 'err');
      }
    };
    micRecognition.onend = () => {
      console.log('[aism] recog onend (last error:', lastRecogError, ')');
      const PERMANENT = new Set(['not-allowed', 'service-not-allowed', 'language-not-supported']);
      if (PERMANENT.has(lastRecogError)) {
        console.warn('[aism] permanent recognition error, not restarting:', lastRecogError);
        setAismState('✗ ' + lastRecogError + ' (mic stopped)', 'err');
        return;
      }
      if (micActive && micRestartReq) {
        // Back off slightly on no-speech to avoid log spam, otherwise
        // restart quickly.
        const delay = lastRecogError === 'no-speech' ? 500 : 200;
        setTimeout(() => {
          try { micRecognition && micRecognition.start(); }
          catch (e) { console.warn('[aism] restart failed:', e); }
        }, delay);
      }
    };
    try {
      micRecognition.start();
      console.log('[aism] recog.start() called (continuous=true interim=true lang=en-US)');
    }
    catch (e) {
      console.warn('[aism] recog.start() threw:', e);
      setAismState('✗ start threw: ' + e.message, 'err');
    }

    micActive = true;
    micRestartReq = true;
    micBtn.classList.add('active');
    const lab = micBtn.querySelector('.ai-mic-label');
    if (lab) lab.textContent = 'Listening…';
    setAismState('● listening', 'on');
  }

  function stopAismMic() {
    micActive = false;
    micRestartReq = false;
    try { micRecognition && micRecognition.stop(); } catch (e) {}
    try { micStream && micStream.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { micAudioCtx && micAudioCtx.close(); } catch (e) {}
    cancelAnimationFrame(micRAF);
    micRecognition = null;
    micStream      = null;
    micAudioCtx    = null;
    micAnalyser    = null;
    setAismVU(0);
    if (micBtn) {
      micBtn.classList.remove('active');
      const lab = micBtn.querySelector('.ai-mic-label');
      if (lab) lab.textContent = 'Speak';
    }
    setAismState('○ stopped', '');
  }

  if (micBtn) {
    micBtn.addEventListener('click', () => {
      if (micActive) stopAismMic();
      else startAismMic();
    });
  }

  if (micSelect) {
    micSelect.addEventListener('change', async (e) => {
      const deviceId = e.target.value;
      try { localStorage.setItem(AISM_KEY, deviceId); } catch (er) {}
      if (micActive) {
        stopAismMic();
        await new Promise(r => setTimeout(r, 150));
        startAismMic();
      }
    });
  }

  // ── Generate (fires off one KBM job per selected bot) ──────────────
  goBtn.addEventListener('click', async () => {
    const description = (promptEl.value || '').trim();
    if (!description) {
      setStatus('Type or dictate a description first.', 'err');
      return;
    }
    const chosen = readSelectedBots();
    if (!chosen.length) {
      setStatus('Select at least one chatbot to query.', 'err');
      return;
    }
    cancelPolling();
    goBtn.disabled = true;
    setStatus(`Submitting to ${chosen.length} bot(s) via the KBM bridge…`, 'loading');
    currentJobBots = chosen.slice();
    // Don't render cards yet — wait until we have a jobId so the paste
    // fallback in each pending card actually points somewhere.
    try {
      const r = await fetch('/api/setlist/ai-generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description, bots: chosen }),
      });
      const d = await r.json();
      if (!r.ok) {
        setStatus('✗ ' + (d.error || 'submit failed'), 'err');
        goBtn.disabled = false;
        return;
      }
      const jobId = d.job_id;
      setStatus(`Job ${jobId} submitted to ${chosen.length} bot(s) (library ${d.library_size} songs). Waiting…`, 'loading');
      attachJobToCards(jobId);
      pollTimer = setInterval(() => pollOnce(jobId), 4000);
      pollOnce(jobId);
    } catch (e) {
      setStatus('✗ ' + e.message, 'err');
      goBtn.disabled = false;
    }
  });

  async function pollOnce(jobId) {
    try {
      const r = await fetch('/api/setlist/ai-generate/poll/' + encodeURIComponent(jobId));
      const d = await r.json();
      // d = { overall: 'pending'|'partial'|'ready', elapsed_sec, library_size, bots: { id: {status, ...} } }
      renderResults(d, currentJobBots, jobId);
      if (d.overall === 'ready' || d.overall === 'failed') {
        cancelPolling();
        goBtn.disabled = false;
        const readyCount = Object.values(d.bots || {}).filter(b => b.status === 'ready').length;
        setStatus(`✓ ${readyCount}/${currentJobBots.length} bot(s) returned a setlist in ${d.elapsed_sec}s. Pick the one you like.`, readyCount ? 'ok' : 'err');
      } else if (d.overall === 'partial') {
        const readyCount = Object.values(d.bots || {}).filter(b => b.status === 'ready').length;
        setStatus(`${readyCount}/${currentJobBots.length} ready (${d.elapsed_sec}s) — still waiting on others…`, 'loading');
      } else {
        setStatus(`Waiting for replies… (${d.elapsed_sec}s)`, 'loading');
      }
    } catch (e) {
      console.warn('[ai-setlist poll]', e);
    }
  }
  function cancelPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  // ── Render the per-bot result cards ────────────────────────────────
  // `botStatusMap` may be null (initial pending render) or the server's
  // poll payload. `botIds` is the list of bots we asked for; we always
  // render a card per bot so the order stays stable.
  function renderResults(d, botIds, jobId) {
    if (!botIds || !botIds.length) {
      resultsEl.style.display = 'none';
      resultsEl.innerHTML = '';
      return;
    }
    const botMap = (d && d.bots) || {};
    const elapsed = d ? d.elapsed_sec : 0;
    const byId = Object.fromEntries(bots.map(b => [b.id, b]));
    resultsEl.style.display = '';
    resultsEl.innerHTML = botIds.map(id => {
      const meta = byId[id] || { id, name: id };
      const state = botMap[id] || { status: 'pending' };
      return renderBotCard(meta, state, elapsed, jobId);
    }).join('');
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
    // Wire each card
    botIds.forEach(id => {
      const state = botMap[id] || { status: 'pending' };
      wireBotCard(id, state, jobId);
    });
  }

  function renderBotCard(meta, state, elapsed, jobId) {
    const status = state.status || 'pending';
    let badge = '<span class="ai-bot-badge pending"><i data-lucide="loader"></i> Waiting</span>';
    if (status === 'ready') badge = '<span class="ai-bot-badge ok"><i data-lucide="check-circle"></i> Ready</span>';
    else if (status === 'error') badge = '<span class="ai-bot-badge err"><i data-lucide="alert-triangle"></i> Failed</span>';

    let body = '';
    if (status === 'pending') {
      body = `
        <div class="ai-bot-pending">
          <p class="ai-bot-pending-msg">${jobId ? `Waiting for ${escapeHtml(meta.name)} to reply (${elapsed}s elapsed)…` : 'Will start when you click Generate.'}</p>
          ${jobId ? `
            <details class="ai-bot-paste-fallback">
              <summary>Or paste the reply yourself</summary>
              <textarea class="ai-bot-paste" data-bot="${meta.id}" rows="6" placeholder="Paste the chatbot's full reply (JSON block included) and click Submit."></textarea>
              <button class="btn-secondary ai-bot-paste-btn" data-bot="${meta.id}" type="button">Submit pasted reply</button>
              <span class="ai-bot-paste-status" data-bot="${meta.id}"></span>
            </details>` : ''}
        </div>`;
    } else if (status === 'error') {
      body = `
        <div class="ai-bot-error">
          <p class="ai-bot-error-msg">${escapeHtml(state.error || 'Reply could not be parsed.')}</p>
          ${state.raw ? `<details><summary>Raw reply (first 800 chars)</summary><pre class="ai-bot-raw">${escapeHtml(state.raw)}</pre></details>` : ''}
          ${jobId ? `
            <details class="ai-bot-paste-fallback" open>
              <summary>Paste a corrected reply</summary>
              <textarea class="ai-bot-paste" data-bot="${meta.id}" rows="6" placeholder="Paste the JSON-bearing reply and click Submit."></textarea>
              <button class="btn-secondary ai-bot-paste-btn" data-bot="${meta.id}" type="button">Submit pasted reply</button>
              <span class="ai-bot-paste-status" data-bot="${meta.id}"></span>
            </details>` : ''}
        </div>`;
    } else {
      // ready
      const setlist = state.setlist || [];
      const rationale = (state.rationale || '') + (state.dropped_unknown_count
        ? ` (Note: dropped ${state.dropped_unknown_count} song(s) the AI proposed that aren't in the library.)`
        : '');
      body = `
        <div class="ai-bot-summary">≈ ${state.total_minutes || 0} min total · ${setlist.length} songs</div>
        <div class="ai-setlist-rationale-card">
          <div class="ai-rationale-label"><i data-lucide="book-open-text"></i> Flow rationale</div>
          <p class="ai-setlist-rationale">${escapeHtml(rationale)}</p>
        </div>
        <div class="ai-setlist-table-wrap">
          <table class="ai-setlist-table">
            <thead>
              <tr>
                <th>Time</th><th>Song</th><th>Artist</th><th>Singer</th>
                <th>Key</th><th>BPM</th><th>Dur</th>
              </tr>
            </thead>
            <tbody>
              ${setlist.map(s => `
                <tr>
                  <td class="ai-col-time">${escapeHtml(s.time || '')}</td>
                  <td class="ai-col-title">${escapeHtml(s.title || '')}</td>
                  <td class="ai-col-artist">${escapeHtml(s.artist || '')}</td>
                  <td class="ai-col-singer">${escapeHtml(s.singer || '')}</td>
                  <td class="ai-col-key">${escapeHtml(s.key || '')}</td>
                  <td class="ai-col-bpm">${s.bpm != null ? s.bpm : '—'}</td>
                  <td class="ai-col-dur">${s.duration_min != null ? s.duration_min : '—'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="ai-setlist-save">
          <input type="text" class="ai-setlist-save-name" data-bot="${meta.id}" placeholder="Save as… (e.g. '${escapeHtml(meta.name)} — Stand Up for Science')" maxlength="80">
          <button class="btn-secondary ai-setlist-savebtn" data-bot="${meta.id}" type="button">
            <i data-lucide="save"></i> Save ${escapeHtml(meta.name)}'s setlist
          </button>
          <span class="ai-setlist-save-status" data-bot="${meta.id}"></span>
        </div>`;
    }
    return `
      <section class="ai-bot-card ${status}" data-bot="${meta.id}">
        <header class="ai-bot-card-head">
          <h3>${escapeHtml(meta.name)}</h3>
          ${badge}
        </header>
        ${body}
      </section>`;
  }

  function attachJobToCards(jobId) {
    // After generate, re-render so cards know which jobId to send
    // paste requests to. We call renderResults again with no payload,
    // which just rebuilds pending cards but now with jobId wired in.
    renderResults(null, currentJobBots, jobId);
  }

  function wireBotCard(botId, state, jobId) {
    if (state.status === 'ready') {
      const saveBtn  = resultsEl.querySelector(`.ai-setlist-savebtn[data-bot="${botId}"]`);
      const nameEl2  = resultsEl.querySelector(`.ai-setlist-save-name[data-bot="${botId}"]`);
      const statusEl2= resultsEl.querySelector(`.ai-setlist-save-status[data-bot="${botId}"]`);
      if (saveBtn) {
        saveBtn.addEventListener('click', async () => {
          const songs = (state.setlist || []).map(s => s.song_base).filter(Boolean);
          if (!songs.length) {
            statusEl2.textContent = 'Nothing to save.';
            statusEl2.className = 'ai-setlist-save-status err';
            return;
          }
          const botName = (bots.find(b => b.id === botId) || {}).name || botId;
          const title = (nameEl2.value || '').trim() || `${botName} setlist ${new Date().toLocaleDateString()}`;
          saveBtn.disabled = true;
          statusEl2.textContent = 'Saving…';
          statusEl2.className = 'ai-setlist-save-status loading';
          try {
            const r = await fetch('/api/setlists', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title, songs, create: true }),
            });
            const d = await r.json();
            if (!r.ok) {
              statusEl2.textContent = '✗ ' + (d.error || 'failed');
              statusEl2.className = 'ai-setlist-save-status err';
              return;
            }
            statusEl2.textContent = `✓ Saved as "${title}" — open Manual Setlists to play.`;
            statusEl2.className = 'ai-setlist-save-status ok';
            try { refreshGigList(); } catch (e) {}
          } catch (e) {
            statusEl2.textContent = '✗ ' + e.message;
            statusEl2.className = 'ai-setlist-save-status err';
          } finally {
            saveBtn.disabled = false;
          }
        });
      }
    }
    // Manual paste fallback wiring (present for pending + error states)
    if (jobId && (state.status === 'pending' || state.status === 'error')) {
      const pasteBtn   = resultsEl.querySelector(`.ai-bot-paste-btn[data-bot="${botId}"]`);
      const pasteArea  = resultsEl.querySelector(`.ai-bot-paste[data-bot="${botId}"]`);
      const pasteStatus= resultsEl.querySelector(`.ai-bot-paste-status[data-bot="${botId}"]`);
      if (pasteBtn && pasteArea) {
        pasteBtn.addEventListener('click', async () => {
          const text = (pasteArea.value || '').trim();
          if (!text) {
            pasteStatus.textContent = 'Paste the reply first.';
            return;
          }
          pasteBtn.disabled = true;
          pasteStatus.textContent = 'Submitting…';
          try {
            const r = await fetch(`/api/setlist/ai-generate/paste/${encodeURIComponent(jobId)}/${encodeURIComponent(botId)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text }),
            });
            const d = await r.json();
            if (!r.ok) {
              pasteStatus.textContent = '✗ ' + (d.error || 'submit failed');
              return;
            }
            pasteStatus.textContent = '✓ Got it — refreshing on next poll.';
            // Trigger an immediate poll so the card flips to ready right away
            pollOnce(jobId);
          } catch (e) {
            pasteStatus.textContent = '✗ ' + e.message;
          } finally {
            pasteBtn.disabled = false;
          }
        });
      }
    }
  }

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = 'ai-setlist-status ' + (cls || '');
  }
}

// ══════════════════════════════════════════════════════════════════════
// GIG BUILDER — task #132/#133
// Modal launched from the gig-picker header. Filters mergedLibrary by
// roster + tags + backing-mode; each song row has a per-song mode chip
// (opens a picker) and four 1/2/3/4 radios that append to a setlist and
// remove the song from the visible library. AI populate button calls
// POST /api/gig-builder/build. Accept POSTs a new gig; Discard is client-
// only. Everything is offline-safe.
// ══════════════════════════════════════════════════════════════════════
(function initGigBuilder(){
  const ROSTER_ALL = ['Bill','Matt','Dan','JD','Mark','Joyce'];
  const ROSTER_INI = { Bill: 'B', Matt: 'M', Dan: 'D', JD: 'J', Mark: '#' };
  const PRESETS = {
    duo:   ['Bill','Matt'],
    trio:  ['Bill','Matt','Dan'],
    power: ['Bill','Matt','Mark'],
    full:  ['Bill','Matt','Dan','Mark'],
    fullj: ['Bill','Matt','Dan','Mark','Joyce'],
  };
  const DEFAULT_TAGS = ['upbeat','slow','protest','harmonies','singalong','crowd','opener','closer'];
  const KEYS = ['C','C#','Db','D','D#','Eb','E','F','F#','G','G#','Ab','A','A#','Bb','B',
                'Cm','C#m','Dbm','Dm','D#m','Ebm','Em','Fm','F#m','Gm','G#m','Abm','Am','A#m','Bbm','Bm'];
  const REQ_OPTIONS = ['','B','BM','BMD','BM#','BMD#','BMD#J','BMDJ','BMDJ#'];
  const STORAGE_KEY = 'gigBuilder.state.v1';

  let state = {
    open: false,
    title: '',
    roster: ['Bill','Matt','Dan'],
    purpose: 'practice',
    tagsAll: new Set(),
    showModes: new Set(['6STEMS','DRUM','BACKING','NONE']),
    sets: [[], [], [], []],
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved) {
      state.roster = saved.roster || state.roster;
      state.purpose = saved.purpose || state.purpose;
      state.tagsAll = new Set(saved.tagsAll || []);
      state.showModes = new Set(saved.showModes || [...state.showModes]);
    }
  } catch (e) {}
  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        roster: state.roster,
        purpose: state.purpose,
        tagsAll: [...state.tagsAll],
        showModes: [...state.showModes],
      }));
    } catch (e) {}
  }

  const overlay = document.createElement('div');
  overlay.className = 'gb-overlay';
  overlay.innerHTML = `
    <div class="gb-modal">
      <div class="gb-hdr">
        <h2><i data-lucide="sparkles"></i>Gig Builder</h2>
        <input class="gb-title" placeholder="Gig title — e.g. Sunday Practice Nov 2026" />
        <span class="gb-total-mm">0 min total</span>
        <span class="grow"></span>
        <button class="gb-ai primary"><i data-lucide="sparkles"></i>AI populate</button>
        <button class="gb-clear"><i data-lucide="x"></i>Clear</button>
        <button class="gb-accept accept"><i data-lucide="check"></i>Accept</button>
        <button class="gb-discard close" title="Discard draft, close"><i data-lucide="x"></i></button>
      </div>
      <div class="gb-filter">
        <div class="row">
          <span class="lbl">Tonight</span>
          <span class="gb-roster"></span>
          <span class="lbl" style="margin-left:8px;">Presets</span>
          <button class="gb-preset" data-p="duo">Duo</button>
          <button class="gb-preset" data-p="trio">Trio</button>
          <button class="gb-preset" data-p="power">Power Trio</button>
          <button class="gb-preset" data-p="full">Full</button>
          <button class="gb-preset" data-p="fullj">Full+Joyce</button>
          <span class="lbl" style="margin-left:8px;">Purpose</span>
          <label class="gb-purpose"><input type="radio" name="gb-p" value="practice">Practice</label>
          <label class="gb-purpose"><input type="radio" name="gb-p" value="gig">Gig</label>
        </div>
        <div class="row">
          <span class="lbl">Tags</span>
          <span class="gb-tags"></span>
        </div>
        <div class="row">
          <span class="lbl">Show</span>
          <span class="gb-modeflt"></span>
          <span class="grow" style="flex:1;"></span>
          <span class="gb-libcount" style="font-size:11px;color:var(--text-secondary);"></span>
        </div>
      </div>
      <div class="gb-body">
        <div class="gb-lib">
          <div class="gb-libr-hdr">
            <div>Title / Artist</div>
            <div>Sng</div>
            <div>Req</div>
            <div>Key</div>
            <div>Dur</div>
            <div>▶</div>
            <div>Stale</div>
            <div>Backing</div>
            <div style="text-align:center;">To set</div>
          </div>
          <div class="gb-libr-body"></div>
        </div>
        <div class="gb-sets"></div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const modeMenu = document.createElement('div');
  modeMenu.className = 'gb-modepop';
  modeMenu.style.display = 'none';
  document.body.appendChild(modeMenu);

  const el = {
    overlay,
    title: overlay.querySelector('.gb-title'),
    totalMm: overlay.querySelector('.gb-total-mm'),
    roster: overlay.querySelector('.gb-roster'),
    tags: overlay.querySelector('.gb-tags'),
    modeflt: overlay.querySelector('.gb-modeflt'),
    libCount: overlay.querySelector('.gb-libcount'),
    libBody: overlay.querySelector('.gb-libr-body'),
    setsBody: overlay.querySelector('.gb-sets'),
  };

  function fmt(sec){ return `${Math.floor(sec/60)}:${String(Math.round(sec%60)).padStart(2,'0')}`; }
  function fmtMin(sec){ return Math.round(sec/60); }
  function inAnySet(base){ return state.sets.some(s => s.some(x => x.song_base === base)); }
  // BUG-3 FIX: library variants use `duration` (seconds), server metadata
  // uses `duration_sec`. When served from CATALOG.json, only `duration` is
  // present. Defensive read against either field so the Builder works
  // regardless of which server path filled the row.
  function dur(row){ return (row && (row.duration_sec || row.duration)) || 0; }
  function keyShort(row){
    if (row.key_short) return row.key_short;
    const m = /^([A-G](?:#|b)?)\s*(major|minor)?$/.exec((row.key || '').trim());
    if (m) return (m[2] === 'minor') ? `${m[1]}m` : m[1];
    return row.key || '';
  }
  function currentMode(row){
    const m = row.playback_mode;
    if (m === 'drum') return 'DRUM';
    if (m === 'backing') return 'BACKING';
    if (m === 'stems') return '6STEMS';
    if (row.drum_machine_default) return 'DRUM';
    return '6STEMS';
  }
  function reqCompact(row){
    if (row.band_required_compact) return row.band_required_compact;
    if (Array.isArray(row.band_required)) {
      const MAP = { Bill:'B', Matt:'M', Dan:'D', JD:'J', Mark:'#' };
      const chars = new Set();
      for (const n of row.band_required) if (MAP[n]) chars.add(MAP[n]);
      return 'BMDJ#'.split('').filter(c => chars.has(c)).join('');
    }
    return '';
  }
  function capabilitySet(){
    const caps = new Set();
    for (const n of state.roster) if (ROSTER_INI[n]) caps.add(ROSTER_INI[n]);
    return caps;
  }
  function songSatisfiesRoster(row){
    const caps = capabilitySet();
    const req = reqCompact(row);
    if (!req) return true;
    for (const ch of req) {
      if (ch === '#' && !caps.has('#')) {
        const hasDrum = !!row.drum_pattern;
        // Backing-track availability isn't in libraryCache directly; heuristic:
        // if the mode is BACKING or the song has a matched backing track, allow.
        if (!hasDrum) return false;
      } else if (!caps.has(ch)) return false;
    }
    return true;
  }
  function readinessOk(row){
    const g = songMark(row.folderName).g || 'C';   // no grade counts as TBD
    return state.purpose === 'gig'
      ? (g === 'A' || g === 'B')
      : (g === 'B' || g === 'C');
  }
  function tagsOk(row){
    if (!state.tagsAll.size) return true;
    const tags = row.tags || [];
    for (const t of state.tagsAll) if (!tags.includes(t)) return false;
    return true;
  }
  function modeOk(row){
    if (state.showModes.size === 4) return true;
    return state.showModes.has(currentMode(row));
  }
  function stemsRows(){
    // BUG-1 FIX: mergedLibrary is a module-scoped `let` in the same script,
    // not on window. In classic (non-module) <script> loading, `let` at
    // top level creates a "script scope" variable — reachable by bare
    // name from any other code in the same file, but NOT visible on the
    // window object. Our IIFE is in the same file, so a bare reference
    // works. Guarded with typeof so a rename or removal degrades to an
    // empty library instead of throwing ReferenceError.
    const src = (typeof mergedLibrary !== 'undefined' && Array.isArray(mergedLibrary)) ? mergedLibrary : [];
    const rows = [];
    for (const m of src) {
      const sv = m.variants && m.variants.find(v => v.type === 'stems');
      if (sv) rows.push(sv);
    }
    return rows;
  }
  function filteredPool(){
    return stemsRows().filter(r =>
      !inAnySet(r.folderName)
      && songSatisfiesRoster(r)
      && readinessOk(r)
      && tagsOk(r)
      && modeOk(r)
    );
  }

  function renderChrome(){
    el.roster.innerHTML = ROSTER_ALL.map(n => {
      const on = state.roster.includes(n);
      const ini = ROSTER_INI[n] ? `<span class="ini">${ROSTER_INI[n]}</span>` : '';
      return `<label class="gb-chk"><input type="checkbox" data-r="${n}" ${on?'checked':''}>${n}${ini}</label>`;
    }).join(' ');
    el.roster.querySelectorAll('input[data-r]').forEach(cb => {
      cb.addEventListener('change', e => {
        const n = e.target.dataset.r;
        if (e.target.checked) state.roster.push(n);
        else state.roster = state.roster.filter(x => x !== n);
        persist(); renderAll();
      });
    });
    overlay.querySelectorAll('input[name="gb-p"]').forEach(r => {
      r.checked = (r.value === state.purpose);
      r.addEventListener('change', e => { state.purpose = e.target.value; persist(); renderAll(); });
    });
    overlay.querySelectorAll('.gb-preset').forEach(b => {
      b.addEventListener('click', () => {
        state.roster = PRESETS[b.dataset.p].slice();
        persist(); renderAll();
      });
    });
    // Aggregate available tags from library + defaults
    const seen = new Set(DEFAULT_TAGS);
    for (const r of stemsRows()) if (Array.isArray(r.tags)) r.tags.forEach(t => seen.add(t));
    el.tags.innerHTML = [...seen].sort().map(t => {
      const on = state.tagsAll.has(t) ? 'on' : '';
      return `<button class="gb-theme ${on}" data-t="${t}">${t}</button>`;
    }).join(' ');
    el.tags.querySelectorAll('.gb-theme').forEach(b => {
      b.addEventListener('click', () => {
        const t = b.dataset.t;
        if (state.tagsAll.has(t)) state.tagsAll.delete(t);
        else state.tagsAll.add(t);
        persist(); renderAll();
      });
    });
    el.modeflt.innerHTML = ['6STEMS','DRUM','BACKING','NONE'].map(m => {
      const on = state.showModes.has(m) ? '' : 'off';
      return `<button class="gb-modef ${on}" data-m="${m}">${m}</button>`;
    }).join(' ');
    el.modeflt.querySelectorAll('.gb-modef').forEach(b => {
      b.addEventListener('click', () => {
        const m = b.dataset.m;
        if (state.showModes.has(m)) state.showModes.delete(m);
        else state.showModes.add(m);
        persist(); renderAll();
      });
    });
  }

  function renderLibrary(){
    const pool = filteredPool();
    const totalMin = fmtMin(pool.reduce((a,r) => a + dur(r), 0));
    el.libCount.textContent = `${pool.length} songs · ${totalMin} min available`;
    if (!pool.length) {
      el.libBody.innerHTML = '<div class="gb-empty">no songs match — loosen a tag or × one from a set</div>';
      return;
    }
    el.libBody.innerHTML = pool.map(r => {
      const b = r.folderName || '';
      const mode = currentMode(r);
      const req = reqCompact(r);
      const kShort = keyShort(r);
      const keyOpts = KEYS.map(k => `<option value="${k}" ${k===kShort?'selected':''}>${k}</option>`).join('');
      const reqOpts = REQ_OPTIONS.map(x => `<option value="${x}" ${x===req?'selected':''}>${x || '(any)'}</option>`).join('');
      const staleStr = staleLabel(r.last_played_at);
      return `
        <div class="gb-libr" data-base="${b}">
          <div class="tt">${escapeHtml(r.title || b)}<span class="art">${escapeHtml(r.artist || '')}</span></div>
          <div class="mono">${songMark(b).s}</div>
          <select data-req="${b}">${reqOpts}</select>
          <select data-key="${b}">${keyOpts}</select>
          <div class="mono">${fmt(dur(r))}</div>
          <div class="mono">${r.play_count || 0}</div>
          <div class="mono">${staleStr}</div>
          <div><span class="gb-modechip ${mode==='6STEMS'?'':mode}" data-mode-for="${b}">${modeLabel(r, mode)}</span></div>
          <div class="gb-rad">${[0,1,2,3].map(i => `<span data-t="${b}" data-set="${i}" title="Send to Set ${i+1}">${i+1}</span>`).join('')}</div>
        </div>
      `;
    }).join('');
    el.libBody.querySelectorAll('[data-req]').forEach(s => {
      s.addEventListener('change', async e => {
        const base = s.dataset.req;
        const val = e.target.value;
        try {
          const rr = await fetch(`/api/song/${encodeURIComponent(base)}/requires`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requires: val }),
          });
          if (rr.ok) {
            const row = stemsRows().find(x => x.folderName === base);
            if (row) row.band_required_compact = val;
            renderAll();
          }
        } catch (err) {}
      });
    });
    el.libBody.querySelectorAll('[data-key]').forEach(s => {
      s.addEventListener('change', async e => {
        const base = s.dataset.key;
        const val = e.target.value;
        try {
          const rr = await fetch(`/api/song/${encodeURIComponent(base)}/key`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: val }),
          });
          if (rr.ok) {
            const j = await rr.json();
            const row = stemsRows().find(x => x.folderName === base);
            if (row) { row.key = j.key; row.key_short = j.key_short; }
          }
        } catch (err) {}
      });
    });
    el.libBody.querySelectorAll('.gb-modechip').forEach(c => {
      c.addEventListener('click', e => { e.stopPropagation(); openModePop(c, c.dataset.modeFor); });
    });
    el.libBody.querySelectorAll('.gb-rad span').forEach(r => {
      r.addEventListener('click', () => {
        const base = r.dataset.t;
        const idx = +r.dataset.set;
        const row = stemsRows().find(x => x.folderName === base);
        if (!row) return;
        state.sets[idx].push({
          song_base: base,
          title: row.title || base,
          artist: row.artist || '',
          singer: SINGER_NAMES[songMark(base).s] || '',
          key: keyShort(row) || row.key || '',
          duration_sec: dur(row),
          mode: currentMode(row),
        });
        // Flash the target setlist header for feedback
        const hdr = el.setsBody.querySelectorAll('.gb-set-hdr')[idx];
        if (hdr) { hdr.classList.add('flash'); setTimeout(() => hdr.classList.remove('flash'), 600); }
        renderAll();
      });
    });
  }

  function staleLabel(iso){
    if (!iso) return '—';
    const d = (Date.now() - new Date(iso).getTime()) / 86400000;
    if (d < 1) return 'today';
    if (d < 14) return `${Math.round(d)}d`;
    if (d < 60) return `${Math.round(d/7)}wk`;
    return `${Math.round(d/30)}mo`;
  }
  function modeLabel(row, m){
    if (m === 'DRUM' && row.drum_pattern) return row.drum_pattern;
    return m;
  }
  function escapeHtml(s){
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function openModePop(anchor, base){
    const row = stemsRows().find(x => x.folderName === base); if (!row) return;
    const rect = anchor.getBoundingClientRect();
    const cur = currentMode(row);
    const options = [
      { id:'6STEMS', label:'6STEMS', hint:'stems 6-ch', avail:true },
      { id:'DRUM', label:'DRUM', hint:row.drum_pattern || 'no pattern', avail:!!row.drum_pattern },
      { id:'BACKING', label:'BACKING', hint:'stereo 2-ch', avail:true },
      { id:'NONE', label:'NONE', hint:'', avail:true },
    ];
    modeMenu.innerHTML = options.map(o => {
      const cls = ['gb-modepop-opt', o.id===cur?'on':'', !o.avail?'na':''].join(' ');
      return `<div class="${cls}" data-pick="${o.id}">${o.label}<span class="hint">${escapeHtml(o.hint)}</span></div>`;
    }).join('');
    modeMenu.style.display = 'block';
    modeMenu.style.left = rect.left + 'px';
    modeMenu.style.top = (rect.bottom + 4) + 'px';
    modeMenu.querySelectorAll('.gb-modepop-opt').forEach(op => {
      op.addEventListener('click', async () => {
        if (op.classList.contains('na')) return;
        const pick = op.dataset.pick;
        const modeStr = pick === '6STEMS' ? 'stems' : pick === 'DRUM' ? 'drum' : pick === 'BACKING' ? 'backing' : 'stems';
        try {
          await fetch(`/api/song/${encodeURIComponent(base)}/playback-mode`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: modeStr }),
          });
          row.playback_mode = modeStr;
        } catch (e) {}
        modeMenu.style.display = 'none';
        renderAll();
      });
    });
    setTimeout(() => {
      document.addEventListener('click', function h(ev){
        if (!modeMenu.contains(ev.target)) { modeMenu.style.display='none'; document.removeEventListener('click', h); }
      });
    }, 0);
  }

  function renderSets(){
    let totalSec = 0;
    el.setsBody.innerHTML = state.sets.map((set, idx) => {
      const secs = set.reduce((a, s) => a + dur(s), 0);
      totalSec += secs;
      const mins = fmtMin(secs);
      const remaining = 50 - mins;
      const meta = set.length === 0 ? '0 songs · 0 min · target 50 min' :
        (remaining >= 0 ? `${set.length} songs · ${mins} min · ${remaining} min to target`
                        : `${set.length} songs · ${mins} min · +${-remaining} over 50 min`);
      const overClass = remaining < 0 ? 'over' : '';
      return `
        <div class="gb-set">
          <div class="gb-set-hdr">
            <span class="sn">Set ${idx+1}</span>
            <span class="sm ${overClass}">${meta}</span>
          </div>
          ${set.length ? set.map((s, i) => `
            <div class="gb-setrow">
              <span class="idx">${i+1}</span>
              <div class="tt">${escapeHtml(s.title)}<span class="art">${escapeHtml(s.artist)}</span></div>
              <span class="mono">${escapeHtml((s.singer || '').slice(0,1))}</span>
              <span class="mono">${escapeHtml(reqCompact(stemsRows().find(x => x.folderName === s.song_base) || {}) || '')}</span>
              <span class="mono">${escapeHtml(s.key)}</span>
              <span class="mono">${fmt(dur(s))}</span>
              <span class="mono"></span>
              <div><span class="gb-modechip ${s.mode==='6STEMS'?'':s.mode}" data-mode-for-set="${idx}:${i}">${s.mode}</span></div>
              <span class="btns">
                <button class="up" data-s="${idx}" data-i="${i}" ${i===0?'style="opacity:0.3;pointer-events:none;"':''}><i data-lucide="chevron-up"></i></button>
                <button class="dn" data-s="${idx}" data-i="${i}" ${i===set.length-1?'style="opacity:0.3;pointer-events:none;"':''}><i data-lucide="chevron-down"></i></button>
                <button class="rm" data-s="${idx}" data-i="${i}" title="Return to library"><i data-lucide="x"></i></button>
              </span>
            </div>
          `).join('') : '<div class="gb-set-empty">empty — click a 1·2·3·4 in the library above</div>'}
        </div>
      `;
    }).join('');
    el.totalMm.textContent = `${fmtMin(totalSec)} min total`;
    el.setsBody.querySelectorAll('.up').forEach(b => b.addEventListener('click', e => {
      const si = +e.currentTarget.dataset.s, i = +e.currentTarget.dataset.i;
      [state.sets[si][i-1], state.sets[si][i]] = [state.sets[si][i], state.sets[si][i-1]];
      renderAll();
    }));
    el.setsBody.querySelectorAll('.dn').forEach(b => b.addEventListener('click', e => {
      const si = +e.currentTarget.dataset.s, i = +e.currentTarget.dataset.i;
      [state.sets[si][i+1], state.sets[si][i]] = [state.sets[si][i], state.sets[si][i+1]];
      renderAll();
    }));
    el.setsBody.querySelectorAll('.rm').forEach(b => b.addEventListener('click', e => {
      const si = +e.currentTarget.dataset.s, i = +e.currentTarget.dataset.i;
      state.sets[si].splice(i, 1); renderAll();
    }));
    if (window.lucide) lucide.createIcons();
  }

  function renderAll(){ renderChrome(); renderLibrary(); renderSets(); }

  overlay.querySelector('.gb-clear').addEventListener('click', () => { state.sets = [[],[],[],[]]; renderAll(); });
  overlay.querySelector('.gb-discard').addEventListener('click', async () => {
    // Task #136 — if AI populate auto-saved a draft, Discard removes it
    // so the sidebar doesn't keep pointing at an abandoned draft.
    if (state._draftSlug) {
      try { await fetch(`/api/gigs/${encodeURIComponent(state._draftSlug)}`, { method: 'DELETE' }); } catch (e) {}
      state._draftSlug = null;
      await refreshGigList();
    }
    close();
  });
  overlay.querySelector('.gb-title').addEventListener('input', e => { state.title = e.target.value; });
  overlay.querySelector('.gb-ai').addEventListener('click', async () => {
    // Restrict the server-side query engine to whatever's currently in
    // the client's filtered pool — so tag/mode filters carry through.
    const pool = filteredPool();
    const bases = pool.map(r => r.folderName);
    try {
      const rr = await fetch('/api/gig-builder/build', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: state.title,
          roster: state.roster,
          purpose: state.purpose,
          set_count: 4,
          target_minutes: 50,
          modes: [...state.showModes],
          tags_all: [...state.tagsAll],
          song_bases: bases,
        }),
      });
      if (!rr.ok) throw new Error(await rr.text());
      const j = await rr.json();
      const setsRaw = (j.draft && j.draft.setlists) || [];
      state.sets = [[], [], [], []];
      for (let i = 0; i < 4; i++) {
        state.sets[i] = (setsRaw[i] && setsRaw[i].songs) ? setsRaw[i].songs.map(s => ({
          song_base: s.song_base,
          title: s.title,
          artist: s.artist,
          singer: s.singer,
          key: s.key,
          duration_sec: dur(s),
          mode: (s.mode || '6STEMS').toUpperCase(),
        })) : [];
      }
      renderAll();
      // Task #136 — Bill's expectation: after AI populate, the draft
      // shows in the gig sidebar immediately (not just in the modal).
      // Auto-save the draft with a "Draft …" title if none set, refresh
      // the sidebar so it renders the setlists, and keep the modal open
      // so the operator can keep tweaking.
      await autoSaveDraft();
    } catch (e) {
      if (typeof showToast === 'function') showToast(`Build failed: ${e.message || e}`, 3500);
    }
  });

  // Auto-save the current sets to a real gig so the sidebar can show
  // them while the operator continues tweaking. Called from AI populate.
  // Reuses the same gig by remembered slug so repeated AI populates
  // don't stack up as multiple gigs.
  async function autoSaveDraft(){
    const setlists = state.sets.map((set, i) => ({
      title: `Set ${i+1}`,
      songs: set.map(s => ({ song_base: s.song_base })),
    })).filter(sl => sl.songs.length);
    if (!setlists.length) return;
    if (!state.title || !state.title.trim()) {
      const d = new Date();
      const stamp = `${d.toLocaleDateString(undefined, {month:'short', day:'numeric'})} ${d.toTimeString().slice(0,5)}`;
      state.title = `Draft ${stamp}`;
      overlay.querySelector('.gb-title').value = state.title;
    }
    try {
      // If we already saved this draft once, delete the previous slug
      // before re-posting so the sidebar reflects the new title/sets.
      // Simpler than a PATCH endpoint and avoids server-side changes.
      if (state._draftSlug) {
        try { await fetch(`/api/gigs/${encodeURIComponent(state._draftSlug)}`, { method: 'DELETE' }); }
        catch (e) {}
      }
      let rr = await fetch('/api/gigs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: state.title, setlists }),
      });
      // 409 → title already exists on disk from a prior session; make it unique.
      if (rr.status === 409) {
        state.title = state.title + ' ' + Math.floor(Math.random() * 90 + 10);
        overlay.querySelector('.gb-title').value = state.title;
        rr = await fetch('/api/gigs', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: state.title, setlists }),
        });
      }
      const j = await rr.json();
      if (!rr.ok) throw new Error(j.error || 'save failed');
      state._draftSlug = j.slug || state._draftSlug;
      await refreshGigList();
      if (typeof loadActiveGig === 'function' && j.slug) await loadActiveGig(j.slug);
      if (typeof showToast === 'function') showToast(`Draft in sidebar: "${state.title}"`, 2000);
    } catch (e) {
      console.warn('[gig-builder] auto-save failed:', e);
    }
  }

  overlay.querySelector('.gb-accept').addEventListener('click', async () => {
    const title = (state.title || '').trim();
    if (!title) { if (typeof showToast === 'function') showToast('Give the gig a title first', 2500); return; }
    const setlists = state.sets.map((set, i) => ({
      title: `Set ${i+1}`,
      songs: set.map(s => ({ song_base: s.song_base })),
    })).filter(sl => sl.songs.length);
    if (!setlists.length) { if (typeof showToast === 'function') showToast('At least one setlist must have a song', 2500); return; }
    try {
      // Task #136 — if a draft was auto-saved during AI populate, replace
      // it in place rather than creating a duplicate. Delete-then-post is
      // the simplest approach (no server change), and the draft slug
      // gets released back to whatever title the operator finalized on.
      if (state._draftSlug) {
        try { await fetch(`/api/gigs/${encodeURIComponent(state._draftSlug)}`, { method: 'DELETE' }); } catch (e) {}
        state._draftSlug = null;
      }
      const rr = await fetch('/api/gigs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, setlists }),
      });
      const j = await rr.json();
      if (!rr.ok) throw new Error(j.error || 'save failed');
      close();
      await refreshGigList();
      if (typeof loadActiveGig === 'function' && j.slug) await loadActiveGig(j.slug);
      if (typeof showToast === 'function') showToast(`"${title}" saved`, 2000);
    } catch (e) {
      if (typeof showToast === 'function') showToast(`Save failed: ${e.message || e}`, 4000);
    }
  });

  function open(){
    state.open = true; overlay.classList.add('open');
    state.title = state.title || `Practice ${new Date().toLocaleDateString()}`;
    overlay.querySelector('.gb-title').value = state.title;
    renderAll();
    if (window.lucide) lucide.createIcons();
  }
  function close(){
    state.open = false; overlay.classList.remove('open');
    modeMenu.style.display = 'none';
  }
  window.openGigBuilder = open;

  function wireTrigger(){
    const btn = document.getElementById('gig-builder-btn');
    if (!btn) { setTimeout(wireTrigger, 300); return; }
    btn.addEventListener('click', open);
    if (window.lucide) lucide.createIcons();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireTrigger);
  else wireTrigger();
})();

// ═════════════════════════════════════════════════════════════════════════
// OVERDUB LOOPER (Bill 2026-07-05) — loop-record/overdub on top of the
// section LOOPER. The looper provides the clock (loopStartedAtCtxT /
// loopInitialOffset / loopPlaybackRate on the shared audioCtx); this module
// records takes from a capture device (BlackHole 2ch = Logic's LOOP bus),
// punches in/out on loop-cycle boundaries, layers takes sample-locked, and
// auto-saves every kept take to STEMS/<base>/loops/<session>/ as fast-start
// m4a + loop.json. Monitoring stays in hardware (XR18→amps) — this module
// never routes the input to the speakers, so there is no feedback path and
// no monitoring latency. Capture alignment is handled by the latency trim.
// ═════════════════════════════════════════════════════════════════════════
(function overdubLooper() {
  const $ = id => document.getElementById(id);
  const od = {
    stream: null, srcNode: null, worklet: null, muteTap: null,
    testOsc: null, testGain: null, testMode: false,
    cap: null,             // {ch0:[],ch1:[],samples,firstCtxTime,sr}
    state: 'idle',         // idle|armed|recording|take-ready
    punchInCtx: 0, punchOutCtx: null,
    pending: null,         // {buffer, cycles, node, gainNode}
    layers: [],            // {name,file,buffer,node,gainNode,muted,chip}
    session: null,         // {id, base, sectionStart, sectionEnd}
    autoloadedFor: null,
    maxCycles: 8,
  };
  const latMs = () => Math.max(0, Number($('od-latency') && $('od-latency').value) || 0);
  try { const saved = localStorage.getItem('simpleStem.odLatencyMs'); if (saved !== null && $('od-latency')) $('od-latency').value = saved; } catch (e) {}
  const status = t => { const el = $('od-status'); if (el) el.textContent = t; };
  const loopLen = () => sectionLooperRange ? (sectionLooperRange.endT - sectionLooperRange.startT) : 0;
  const loopRate = () => loopPlaybackRate || 1;
  const loopPos = (t) => { const L = loopLen(); if (L <= 0) return 0; const p = (loopInitialOffset + (t - loopStartedAtCtxT) * loopRate()) % L; return (p + L) % L; };
  const nextTopCtx = (t) => t + (loopLen() - loopPos(t)) / loopRate();
  const cycleWall = () => loopLen() / loopRate();

  const WORKLET_SRC = `
    class OdRecorder extends AudioWorkletProcessor {
      constructor(){ super(); this.blocks = 0; }
      process(inputs){
        const inp = inputs[0];
        if (inp && inp.length) {
          const c0 = inp[0] ? new Float32Array(inp[0]) : new Float32Array(128);
          // MUST be a distinct buffer: transferring the same ArrayBuffer
          // twice throws DataCloneError and silently kills the processor
          // (found 2026-07-05 with a mono test source).
          const c1 = inp[1] ? new Float32Array(inp[1]) : new Float32Array(c0);
          let peak = 0;
          for (let i=0;i<c0.length;i++){ const a=Math.abs(c0[i]); if(a>peak)peak=a; }
          this.port.postMessage({c0, c1, peak}, [c0.buffer, c1.buffer]);
        }
        return true;
      }
    }
    registerProcessor('od-recorder', OdRecorder);`;

  let workletReady = null;
  function ensureWorklet() {
    if (workletReady) return workletReady;
    initAudioCtx();
    const blob = new Blob([WORKLET_SRC], { type: 'application/javascript' });
    workletReady = audioCtx.audioWorklet.addModule(URL.createObjectURL(blob));
    return workletReady;
  }

  function startCapture(sourceNode) {
    od.cap = { ch0: [], ch1: [], samples: 0, firstCtxTime: null, sr: audioCtx.sampleRate };
    od.worklet = new AudioWorkletNode(audioCtx, 'od-recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    od.worklet.onprocessorerror = (e) => { console.warn('[overdub] worklet processor error', e); status('CAPTURE ERROR — worklet died; press REC to retry'); resetToIdle(); stopCaptureKeepStream(); };
    od.worklet.port.onmessage = (e) => {
      const { c0, c1, peak } = e.data;
      if (od.cap.firstCtxTime === null) od.cap.firstCtxTime = audioCtx.currentTime - (c0.length / od.cap.sr);
      od.cap.ch0.push(c0); od.cap.ch1.push(c1); od.cap.samples += c0.length;
      const m = $('od-meter-fill'); if (m) m.style.width = Math.min(100, Math.round(peak * 130)) + '%';
      if (od.state === 'recording' && od.punchOutCtx !== null) {
        const doneCtx = od.punchOutCtx + latMs()/1000 + 0.25;
        const capturedThrough = od.cap.firstCtxTime + od.cap.samples / od.cap.sr;
        if (capturedThrough >= doneCtx) assembleTake();
      }
      if (od.state === 'recording' && od.punchOutCtx === null) {
        const cyclesIn = (audioCtx.currentTime - od.punchInCtx) / cycleWall();
        if (cyclesIn >= od.maxCycles) { od.punchOutCtx = nextTopCtx(audioCtx.currentTime); status('max cycles — punching out at loop top'); }
      }
    };
    od.muteTap = audioCtx.createGain(); od.muteTap.gain.value = 0;
    sourceNode.connect(od.worklet);
    od.worklet.connect(od.muteTap); od.muteTap.connect(audioCtx.destination);
  }
  function stopCapture() {
    try { od.worklet && od.worklet.disconnect(); } catch (e) {}
    try { od.muteTap && od.muteTap.disconnect(); } catch (e) {}
    try { od.srcNode && od.srcNode.disconnect(); } catch (e) {}
    try { od.testOsc && od.testOsc.stop(); } catch (e) {}
    try { od.testGain && od.testGain.disconnect(); } catch (e) {}
    od.worklet = null; od.muteTap = null; od.testOsc = null; od.testGain = null;
    const m = $('od-meter-fill'); if (m) m.style.width = '0%';
  }

  function capSlice(fromCtx, toCtx) {
    const sr = od.cap.sr;
    const shift = latMs() / 1000;
    let i0 = Math.round((fromCtx + shift - od.cap.firstCtxTime) * sr);
    let i1 = Math.round((toCtx + shift - od.cap.firstCtxTime) * sr);
    i0 = Math.max(0, i0); i1 = Math.min(od.cap.samples, i1);
    const n = Math.max(0, i1 - i0);
    const out0 = new Float32Array(n), out1 = new Float32Array(n);
    let acc = 0;
    for (let b = 0; b < od.cap.ch0.length && acc < i1; b++) {
      const blk0 = od.cap.ch0[b], blk1 = od.cap.ch1[b];
      const bStart = acc, bEnd = acc + blk0.length;
      if (bEnd > i0) {
        const sA = Math.max(i0, bStart), sB = Math.min(i1, bEnd);
        for (let s = sA; s < sB; s++) { out0[s - i0] = blk0[s - bStart]; out1[s - i0] = blk1[s - bStart]; }
      }
      acc = bEnd;
    }
    return { out0, out1, n, sr };
  }

  function assembleTake() {
    const cycles = Math.max(1, Math.round((od.punchOutCtx - od.punchInCtx) / cycleWall()));
    const { out0, out1, n, sr } = capSlice(od.punchInCtx, od.punchOutCtx);
    if (n < sr * 0.2) { status('take too short — discarded'); resetToIdle(); return; }
    const buf = audioCtx.createBuffer(2, n, sr);
    buf.getChannelData(0).set(out0); buf.getChannelData(1).set(out1);
    stopCaptureKeepStream();
    od.pending = { buffer: buf, cycles };
    startLayerNode(od.pending, true);
    od.state = 'take-ready';
    $('od-rec').classList.remove('od-recording', 'od-armed');
    $('od-keep').disabled = false; $('od-discard').disabled = false;
    status(`take ready — ${cycles} cycle(s), ${ (n/sr).toFixed(1) }s. KEEP or DISCARD (it is playing in the loop now)`);
  }
  function stopCaptureKeepStream() {
    try { od.worklet && od.worklet.disconnect(); } catch (e) {}
    try { od.muteTap && od.muteTap.disconnect(); } catch (e) {}
    try { od.testOsc && od.testOsc.stop(); } catch (e) {}
    try { od.testGain && od.testGain.disconnect(); } catch (e) {}
    od.worklet = null; od.muteTap = null; od.testOsc = null; od.testGain = null;
    const m = $('od-meter-fill'); if (m) m.style.width = '0%';
  }

  function startLayerNode(layer, isPreview) {
    const src = audioCtx.createBufferSource();
    src.buffer = layer.buffer;
    src.loop = true; src.loopStart = 0; src.loopEnd = layer.buffer.duration;
    const g = audioCtx.createGain(); g.gain.value = 1;
    src.connect(g); g.connect(masterGainNode);
    const at = nextTopCtx(audioCtx.currentTime);
    src.start(at, 0);
    layer.node = src; layer.gainNode = g;
    try { allLoopBufferSources.add(src); } catch (e) {}
    return layer;
  }
  function stopLayerNode(layer) {
    try { layer.node && layer.node.stop(); } catch (e) {}
    try { layer.node && layer.node.disconnect(); } catch (e) {}
    try { layer.gainNode && layer.gainNode.disconnect(); } catch (e) {}
    try { allLoopBufferSources.delete(layer.node); } catch (e) {}
    layer.node = null; layer.gainNode = null;
  }

  function resetToIdle() {
    od.state = 'idle'; od.punchOutCtx = null; od.pending = null; od.cap = null;
    const rec = $('od-rec'); if (rec) rec.classList.remove('od-armed', 'od-recording');
    if ($('od-keep')) $('od-keep').disabled = true;
    if ($('od-discard')) $('od-discard').disabled = true;
    if ($('od-undo')) $('od-undo').disabled = od.layers.length === 0;
  }

  function wavEncode(buffer) {
    const n = buffer.length, sr = buffer.sampleRate, ch = 2;
    const bytes = 44 + n * ch * 2;
    const ab = new ArrayBuffer(bytes); const v = new DataView(ab);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, bytes - 8, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * ch * 2, true);
    const c0 = buffer.getChannelData(0), c1 = buffer.getChannelData(1);
    let o = 44;
    for (let i = 0; i < n; i++) {
      v.setInt16(o, Math.max(-1, Math.min(1, c0[i])) * 0x7FFF, true); o += 2;
      v.setInt16(o, Math.max(-1, Math.min(1, c1[i])) * 0x7FFF, true); o += 2;
    }
    return ab;
  }

  function ensureSession() {
    const base = currentSong && (currentSong.folderName || currentSong.base);
    if (!od.session || od.session.base !== base ||
        Math.abs(od.session.sectionStart - sectionLooperRange.startT) > 0.5) {
      const d = new Date();
      const id = 'od_' + d.toISOString().slice(0, 19).replace(/[-:T]/g, '').slice(0, 14);
      od.session = { id, base, sectionStart: sectionLooperRange.startT, sectionEnd: sectionLooperRange.endT };
    }
    const lbl = $('od-session-label'); if (lbl) lbl.textContent = od.session.id + ' · ' + od.layers.length + ' layer(s)';
    return od.session;
  }

  async function saveLayer(layer) {
    const sess = ensureSession();
    const wav = wavEncode(layer.buffer);
    const q = new URLSearchParams({
      name: layer.name, sectionStart: sess.sectionStart, sectionEnd: sess.sectionEnd,
      bpm: (currentSong && currentSong.practiceBpm) || '', cycles: layer.cycles || 1,
      rate: loopRate(), latencyMs: latMs(),
    });
    const r = await fetch(`/api/loop-session/${encodeURIComponent(sess.base)}/${sess.id}/layer?` + q, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: wav,
    }).then(x => x.json()).catch(e => ({ ok: false, error: String(e) }));
    if (r && r.ok) { layer.file = r.layer.file; status(`saved ${r.layer.file}`); }
    else { status('SAVE FAILED: ' + (r && r.error)); if (typeof showToast === 'function') showToast('Overdub save failed — layer is only in memory'); }
    const lbl = $('od-session-label'); if (lbl) lbl.textContent = od.session.id + ' · ' + od.layers.length + ' layer(s)';
  }

  function addLayerChip(layer) {
    const wrap = $('od-layers'); if (!wrap) return;
    const chip = document.createElement('div');
    chip.className = 'od-layer-chip';
    chip.innerHTML = `<span class="od-layer-name">${layer.name}</span>` +
      `<button class="od-layer-btn od-mute" title="Mute/unmute this layer">M</button>` +
      `<button class="od-layer-btn od-del" title="Delete this layer (removes the saved file)">✕</button>`;
    chip.querySelector('.od-mute').addEventListener('click', () => {
      layer.muted = !layer.muted;
      if (layer.gainNode) layer.gainNode.gain.value = layer.muted ? 0 : 1;
      chip.classList.toggle('od-muted', layer.muted);
    });
    chip.querySelector('.od-del').addEventListener('click', () => deleteLayer(layer));
    layer.chip = chip;
    wrap.appendChild(chip);
  }
  async function deleteLayer(layer) {
    stopLayerNode(layer);
    if (layer.chip) layer.chip.remove();
    od.layers = od.layers.filter(l => l !== layer);
    if (layer.file && od.session) {
      await fetch(`/api/loop-session/${encodeURIComponent(od.session.base)}/${od.session.id}/layer/${layer.file}`, { method: 'DELETE' }).catch(() => {});
    }
    if ($('od-undo')) $('od-undo').disabled = od.layers.length === 0;
    const lbl = $('od-session-label'); if (lbl && od.session) lbl.textContent = od.session.id + ' · ' + od.layers.length + ' layer(s)';
  }

  async function fillInputs() {
    try {
      const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
      tmp.getTracks().forEach(t => t.stop());
      const devs = await navigator.mediaDevices.enumerateDevices();
      const sel = $('od-input');
      sel.innerHTML = '<option value="">choose input…</option>';
      devs.filter(d => d.kind === 'audioinput').forEach(d => {
        const o = document.createElement('option');
        o.value = d.deviceId; o.textContent = d.label || d.deviceId.slice(0, 12);
        if (/blackhole/i.test(d.label)) o.textContent = '★ ' + o.textContent;
        sel.appendChild(o);
      });
      const bh = [...sel.options].find(o => /blackhole/i.test(o.textContent));
      if (bh) { sel.value = bh.value; sel.dispatchEvent(new Event('change')); }
      status('pick the capture input (★ = BlackHole, Logic’s LOOP bus)');
    } catch (e) { status('mic permission denied — TEST mode still works'); }
  }

  async function openStream(deviceId) {
    if (od.stream) { od.stream.getTracks().forEach(t => t.stop()); od.stream = null; }
    try { od.srcNode && od.srcNode.disconnect(); } catch (e) {}
    initAudioCtx();
    od.stream = await navigator.mediaDevices.getUserMedia({ audio: {
      deviceId: { exact: deviceId },
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      channelCount: 2,
    }});
    od.srcNode = audioCtx.createMediaStreamSource(od.stream);
    od.testMode = false;
    status('input live — engage LOOPER, then ● REC');
  }

  function makeTestSource() {
    // Synthetic beeps on every beat of the loop, injected straight into the
    // capture graph (never to the speakers). Exercises the ENTIRE chain —
    // punch quantization, slicing, latency trim, save, reload — without an
    // instrument. Beeps land ON the grid, so after a TEST take the layer
    // should click perfectly with the drum stem; if it sounds early/late,
    // adjust the latency trim.
    const bpm = (currentSong && currentSong.practiceBpm) || 120;
    const beat = 60 / bpm / loopRate();
    od.testGain = audioCtx.createGain(); od.testGain.gain.value = 0;
    od.testOsc = audioCtx.createOscillator(); od.testOsc.type = 'square'; od.testOsc.frequency.value = 880;
    od.testOsc.connect(od.testGain);
    const t0 = nextTopCtx(audioCtx.currentTime);
    for (let b = 0; b < Math.ceil((od.maxCycles + 1) * loopLen() / (60 / bpm)); b++) {
      const t = t0 + b * beat;
      od.testGain.gain.setValueAtTime(0.0, t);
      od.testGain.gain.linearRampToValueAtTime(0.7, t + 0.003);
      od.testGain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    }
    od.testOsc.start();
    od.testMode = true;
    return od.testGain;
  }

  async function armRec(useTest) {
    if (!sectionLooperActive || loopLen() <= 0) {
      if (typeof showToast === 'function') showToast('Engage the LOOPER on a section first');
      return;
    }
    if (od.state === 'recording') {
      od.punchOutCtx = nextTopCtx(audioCtx.currentTime);
      status('punching out at the loop top…');
      return;
    }
    if (od.state !== 'idle') return;
    await ensureWorklet();
    let source;
    if (useTest) source = makeTestSource();
    else if (od.srcNode) source = od.srcNode;
    else { if (typeof showToast === 'function') showToast('Pick a capture input first (or use TEST)'); return; }
    startCapture(source);
    od.state = 'armed';
    $('od-rec').classList.add('od-armed');
    od.punchInCtx = nextTopCtx(audioCtx.currentTime);
    od.punchOutCtx = null;
    status('armed — punching in at the loop top…');
    const tick = setInterval(() => {
      if (od.state === 'armed' && audioCtx.currentTime >= od.punchInCtx) {
        od.state = 'recording';
        $('od-rec').classList.remove('od-armed'); $('od-rec').classList.add('od-recording');
        status('● recording — press REC again to punch out (auto after ' + od.maxCycles + ' cycles)');
      }
      if (od.state !== 'armed' && od.state !== 'recording') clearInterval(tick);
    }, 50);
  }

  function keepTake() {
    if (od.state !== 'take-ready' || !od.pending) return;
    const layer = od.pending;
    layer.name = 'take' + (od.layers.length + 1);
    layer.muted = false;
    od.layers.push(layer);
    addLayerChip(layer);
    saveLayer(layer);
    od.pending = null;
    resetToIdle();
    status('layer kept + saving — ● REC for the next instrument');
  }
  function discardTake() {
    if (od.state !== 'take-ready' || !od.pending) return;
    stopLayerNode(od.pending);
    od.pending = null;
    resetToIdle();
    status('take discarded — ● REC to try again');
  }
  function undoLayer() {
    if (!od.layers.length) return;
    deleteLayer(od.layers[od.layers.length - 1]);
    status('last layer removed');
  }

  async function tryAutoload() {
    const base = currentSong && (currentSong.folderName || currentSong.base);
    if (!base || !sectionLooperActive) return;
    const key = base + '@' + sectionLooperRange.startT.toFixed(1);
    if (od.autoloadedFor === key) return;
    od.autoloadedFor = key;
    const r = await fetch('/api/loop-session/' + encodeURIComponent(base)).then(x => x.json()).catch(() => null);
    if (!r || !r.ok || !r.sessions.length) return;
    const match = r.sessions.find(s => Math.abs(s.sectionStart - sectionLooperRange.startT) < 0.5 && s.layers.length);
    if (!match) return;
    status(`found session ${match.sessionId} (${match.layers.length} layers) — loading…`);
    od.session = { id: match.sessionId, base, sectionStart: match.sectionStart, sectionEnd: match.sectionEnd };
    for (const l of match.layers) {
      try {
        const ab = await fetch(`/api/audio/loop-layer/${encodeURIComponent(base)}/${match.sessionId}/${l.file}`).then(x => x.arrayBuffer());
        const buf = await audioCtx.decodeAudioData(ab);
        const layer = { buffer: buf, cycles: l.cycles, name: l.name || ('take' + l.n), file: l.file, muted: false };
        startLayerNode(layer, false);
        od.layers.push(layer);
        addLayerChip(layer);
      } catch (e) { console.warn('[overdub] layer load failed', l.file, e); }
    }
    if ($('od-undo')) $('od-undo').disabled = od.layers.length === 0;
    const lbl = $('od-session-label'); if (lbl) lbl.textContent = od.session.id + ' · ' + od.layers.length + ' layer(s)';
    status(od.layers.length + ' saved layer(s) loaded — they join at the next loop top');
  }

  function teardownAll() {
    stopCapture();
    if (od.pending) { stopLayerNode(od.pending); od.pending = null; }
    od.layers.forEach(stopLayerNode);
    od.layers.forEach(l => l.chip && l.chip.remove());
    od.layers = [];
    od.autoloadedFor = null;
    resetToIdle();
    const lbl = $('od-session-label'); if (lbl) lbl.textContent = '';
  }

  let wasActive = false;
  setInterval(() => {
    const active = !!sectionLooperActive;
    if (active && !wasActive) { status('LOOPER engaged — pick input or TEST, then ● REC'); tryAutoload(); }
    if (!active && wasActive) { teardownAll(); status('engage LOOPER on a section to overdub'); }
    wasActive = active;
  }, 500);

  document.addEventListener('click', (e) => {
    const hit = id => e.target && e.target.closest && e.target.closest('#' + id);
    if (hit('od-rec'))      { e.preventDefault(); armRec(false); }
    else if (hit('od-test')){ e.preventDefault(); armRec(true); }
    else if (hit('od-keep')){ e.preventDefault(); keepTake(); }
    else if (hit('od-discard')) { e.preventDefault(); discardTake(); }
    else if (hit('od-undo')) { e.preventDefault(); undoLayer(); }
  });
  const sel = $('od-input');
  if (sel) {
    sel.addEventListener('mousedown', function once() {
      if (sel.options.length <= 1) fillInputs();
    });
    sel.addEventListener('change', () => { if (sel.value) openStream(sel.value).catch(e => status('input open failed: ' + e.message)); });
  }
  window.__od = od;   // debug/testing handle
  const lat = $('od-latency');
  if (lat) lat.addEventListener('change', () => { try { localStorage.setItem('simpleStem.odLatencyMs', lat.value); } catch (e) {} });
})();

// ── Activity log poller (Bill 2026-07-09) ─────────────────────────────
// Polls /api/activity every 3s (or 8s when the tab is hidden) and paints
// the newest events at the top of the #activity-log pane below the Song
// Library. Uses the seq cursor to fetch only new rows after the first
// full-buffer paint.
(function initActivityLog() {
  const log = document.getElementById('activity-log');
  const sub = document.getElementById('activity-sub');
  const clr = document.getElementById('activity-clear');
  if (!log) return;
  // Local view state — a browser-side "hidden until this seq" so clear-view
  // can hide older rows without touching the server buffer.
  let hiddenBelowSeq = 0;
  let latestSeq = 0;
  const rows = new Map();  // seq -> DOM element (newest first insertion)

  const fmtTime = (iso) => {
    try {
      const d = new Date(iso);
      const p = n => String(n).padStart(2, '0');
      return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    } catch (e) { return '??:??:??'; }
  };

  const render = () => {
    if (!rows.size) {
      log.innerHTML = '<div class="activity-empty">no activity yet</div>';
      if (sub) sub.textContent = 'waiting for first event…';
      return;
    }
    const visible = [...rows.entries()].filter(([seq]) => seq > hiddenBelowSeq);
    if (!visible.length) {
      log.innerHTML = '<div class="activity-empty">view cleared — new events will appear here</div>';
      if (sub) sub.textContent = `${rows.size} row(s) hidden`;
      return;
    }
    visible.sort((a, b) => b[0] - a[0]);
    log.innerHTML = '';
    for (const [, el] of visible) log.appendChild(el);
    if (sub) sub.textContent = `${visible.length} recent event(s) · newest first`;
  };

  const addEntry = (e) => {
    if (!e || rows.has(e.seq)) return;
    const row = document.createElement('div');
    row.className = 'activity-row level-' + (e.level || 'info');
    row.innerHTML =
      `<span class="activity-ts">${fmtTime(e.ts)}</span>` +
      `<span class="activity-cat">${(e.category || 'sys').replace(/[<>&]/g, '')}</span>` +
      `<span class="activity-msg"></span>`;
    row.querySelector('.activity-msg').textContent = e.message || '';
    rows.set(e.seq, row);
    if (rows.size > 400) {
      // Trim oldest so the DOM doesn't grow forever.
      const oldest = [...rows.keys()].sort((a, b) => a - b)[0];
      rows.delete(oldest);
    }
    if (e.seq > latestSeq) latestSeq = e.seq;
  };

  const poll = async () => {
    try {
      const r = await fetch(`/api/activity?since=${latestSeq}`, { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      if (Array.isArray(j.entries) && j.entries.length) {
        for (const e of j.entries) addEntry(e);
        render();
      } else if (!rows.size && !latestSeq) {
        // First poll returned empty — render the empty state so the pane
        // doesn't look broken.
        render();
      }
    } catch (e) { /* server may be restarting */ }
  };

  clr?.addEventListener('click', () => { hiddenBelowSeq = latestSeq; render(); });

  poll();
  const tick = () => { poll(); scheduleNext(); };
  const scheduleNext = () => {
    const ms = document.hidden ? 8000 : 3000;
    setTimeout(tick, ms);
  };
  scheduleNext();
})();
