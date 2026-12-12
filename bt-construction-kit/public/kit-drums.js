// (Bill 2026-12-04: a song whose drum stem is LALAL.AI's has no kit row; lalal-bank.js shows LALAL.AI's own stems there.)
// DRUM KIT (Bill 2026-11-21): the Logic Pro 13 kit pieces of a song — kick, snare,
// hi-hat, toms, cymbals, percussion (in the song folder, beside the six stems) — each on its own fader
// and spread around the six amps. Shown only for a song that has the pieces.
//
// With KIT on, the six pieces play WITH the whole drum stem (Bill 2026-11-30: "I'd like kit on to keep
// the full drum track playing as well. That might be sent to the mains"; until then they played in
// its place). They follow the drum stem's transport, and the Drums strip stays their master: its
// fader, S and boost scale all six; its M silences the whole stem and leaves the pieces playing.
// "Stem → mains" puts the whole stem on L and R and each piece on its amp alone, so nothing is doubled. Each piece has a strip like a stem's: the ring of amp buttons,
// a fader with its preset buttons (80% is the level the piece has in the drum stem),
// M and S, and a level fill. In the LOOPER the pieces loop from their own buffers in place
// beside the drum stem's loop (Bill 2026-11-29). Where the app silences the drum stem for MPL
// drums the pieces are silent too.
//
// KIT is ON by default (Bill 2026-11-23). While the Drums strip is an MPL strip (INPUT ROUTING:
// MPL, or its MPL button) the row is shown for every song with a drum MPL and its faders are MPL
// faders: each sets how hard that drum's notes of the drum sequence play (80% = as written), with
// its own value (kit.mplVol); M and S among the pieces are shared with the audio pieces.
//
// Each strip also has (Bill 2026-11-23): the boost buttons +5 +10 +20 +50 dB of the stem strips; an MPL
// button that swaps the piece's audio for its own transcription (<piece>_MPL.json, every hit where it was
// found) with the transcription's accuracy against the audio — hold or Option-click for both together;
// a blue LED that lights on each MPL note; and, while its fader is an MPL fader, speaker buttons that are
// Logic tracks (kit.mplRoute; mpl-drums.js does the sending).

const KIT_PIECES = [
  { id: 'kick',       label: 'Kick',    amp: 'D', rgb: '46, 204, 113' },   // the drum amp, where the whole kit used to be
  { id: 'snare',      label: 'Snare',   amp: 'V', rgb: '231, 76, 60' },    // straight across the circle from the kick
  { id: 'toms',       label: 'Toms',    amp: 'G', rgb: '230, 126, 34' },
  { id: 'hihat',      label: 'Hi-Hat',  amp: 'P', rgb: '241, 196, 15' },
  { id: 'cymbals',    label: 'Cymbals', amp: 'O', rgb: '52, 152, 219' },
  { id: 'percussion', label: 'Perc',    amp: 'B', rgb: '155, 89, 182' },
];
// Merger input for each button — the same indices the strips use (HOME_CHAN in app.js).
const KIT_OUT = { L: 0, R: 1, V: 10, D: 11, B: 12, G: 13, P: 14, O: 15 };
const KIT_KEY = 'performer.kit.v2';
const KIT_TICK_MS = 40;
const KIT_UNITY = 0.8;       // where a fader rests, like the stem faders: the piece at the level it has in the drum stem
const KIT_PRESETS = [100, 75, 50, 10, 5];

const kit = { on: true, v3: true, vol: {}, mplVol: {}, mute: {}, solo: {}, routes: {}, mplRoute: {}, boost: {}, tone: {}, label: {} };      // label: the song's name for a piece (SAVE keeps it, song-mix.js); not kept across songs   // v3: saved since ON became the default
let kitSong = null;          // folder whose pieces are loaded into the elements
let kitProbe = null;         // folder being asked "do you have kit pieces?"
let kitFailed = false;       // a piece of kitSong would not load
let kitNodes = null;         // audio graph, built once the app's graph exists
let kitWasLive = null, kitWasMpl = null, kitWasReady = null;
const kitMpl = () => typeof mplFaderOn === 'function' && mplFaderOn('drums');
const kitPieceMode = (id) => (typeof mplKitMpl !== 'undefined' && mplKitMpl[id]) || 'off';       // the piece's own MPL button: off / replace / both
const kitMplFader = (id) => kitMpl() || kitPieceMode(id) === 'replace';                          // is this strip's fader an MPL fader now
let kitSig = '';
let kitBadSince = 0, kitHadAll = false, kitLastG = -1, kitHoldUntil = 0;
const kitEls = {};
const kitNudge = {};

function kitSpread() { const r = {}; for (const p of KIT_PIECES) r[p.id] = ['L', 'R', p.amp]; return r; }

(function kitLoadState() {
  kit.routes = kitSpread();
  for (const p of KIT_PIECES) { kit.vol[p.id] = KIT_UNITY; kit.mplVol[p.id] = KIT_UNITY; kit.mute[p.id] = false; kit.solo[p.id] = false; kit.mplRoute[p.id] = ['D']; kit.boost[p.id] = 0; kit.tone[p.id] = 0; }
  try {
    const s = JSON.parse(localStorage.getItem(KIT_KEY) || 'null');
    if (!s) return;
    kit.on = s.v3 ? !!s.on : true;            // a state saved before ON was the default says nothing about what Bill wants now
    for (const p of KIT_PIECES) {
      if (typeof (s.vol || {})[p.id] === 'number') kit.vol[p.id] = Math.max(0, Math.min(1, s.vol[p.id]));
      if (typeof (s.mplVol || {})[p.id] === 'number') kit.mplVol[p.id] = Math.max(0, Math.min(1, s.mplVol[p.id]));
      kit.mute[p.id] = !!(s.mute || {})[p.id]; kit.solo[p.id] = !!(s.solo || {})[p.id];
      const r = (s.routes || {})[p.id];
      if (Array.isArray(r)) kit.routes[p.id] = r.filter(k => k in KIT_OUT);
      const mr = (s.mplRoute || {})[p.id];
      if (Array.isArray(mr)) kit.mplRoute[p.id] = mr.filter(k => 'VDBGPO'.includes(k));
      if (typeof (s.tone || {})[p.id] === 'number') kit.tone[p.id] = Math.max(-1, Math.min(1, s.tone[p.id]));
    }
  } catch (e) {}
})();
function kitSave() {
  const routes = Object.assign({}, kit.routes);
  for (const id of Object.keys(kitSwirl)) routes[id] = kitSwirl[id].prev;      // a swirling piece is saved with the amps it had before
  if (kitRing) Object.assign(routes, kitRing);                                 // and so are all six while the whole rig swirls
  try { localStorage.setItem(KIT_KEY, JSON.stringify(Object.assign({}, kit, { routes }))); } catch (e) {}
}

// * and 🍭 on a kit strip (Bill 2026-11-25), as on the six stem strips: * lights every amp plus L and R
// (again: back to what the piece had); 🍭 moves the piece from amp to amp, one step a second, L and R left alone.
const KIT_RING = ['V', 'P', 'B', 'D', 'G', 'O'], KIT_ALL = ['L', 'R', 'V', 'D', 'B', 'G', 'P', 'O'];
const kitAllPrev = {}, kitSwirl = {};
const kitAllOn = (id) => KIT_ALL.every(k => (kit.routes[id] || []).includes(k));
function kitSwirlStop(id, restore) {
  const s = kitSwirl[id]; if (!s) return;
  clearInterval(s.timer); delete kitSwirl[id];
  if (restore) { kit.routes[id] = s.prev; kitApplyRoutes(id); }
}
function kitSwirlStart(id) {
  const piece = KIT_PIECES.find(p => p.id === id);
  const s = kitSwirl[id] = { prev: [...(kit.routes[id] || [])], i: Math.max(0, KIT_RING.indexOf(piece.amp)), timer: null };
  const step = () => {
    kit.routes[id] = (kit.routes[id] || []).filter(k => k === 'L' || k === 'R').concat(KIT_RING[s.i++ % KIT_RING.length]);
    kitApplyRoutes(id); kitPaint();
  };
  step();
  s.timer = setInterval(step, 1000);
}
// OUTPUT ROUTING › Swirl (Bill 2026-11-30: "Swirl should include the drum sub-channels, sending their
// destinations around the speaker loop. It should behave like the other stems"): app.js calls these as
// it starts the Swirl, on each of its steps and when it ends. Every amp a piece is on moves one place
// round the ring, L and R stay, and the pieces get their own amps back when the Swirl ends.
let kitRing = null;          // the pieces' amps before the Swirl
function kitRingStart() {
  KIT_PIECES.forEach(p => kitSwirlStop(p.id, true));
  kitRing = {};
  for (const p of KIT_PIECES) kitRing[p.id] = [...(kit.routes[p.id] || [])];
}
function kitRingStep() {
  if (!kitRing) return;
  for (const p of KIT_PIECES) {
    kit.routes[p.id] = (kit.routes[p.id] || []).map(k => { const i = KIT_RING.indexOf(k); return i < 0 ? k : KIT_RING[(i + 1) % KIT_RING.length]; });
    kitApplyRoutes(p.id);
  }
  kitPaint();
}
function kitRingStop() {
  if (!kitRing) return;
  for (const p of KIT_PIECES) { kit.routes[p.id] = kitRing[p.id]; kitApplyRoutes(p.id); }
  kitRing = null;
  kitPaint();
}
// the piece's own dial plus the Drums strip's dial, which moves all six
function kitApplyTone() {
  if (!kitNodes) return;
  const d = typeof mixerState !== 'undefined' && mixerState.tone ? +mixerState.tone.drums || 0 : 0;
  for (const p of KIT_PIECES) kitNodes.piece[p.id].tone.gain.setTargetAtTime(toneDb((kit.tone[p.id] || 0) + d), audioCtx.currentTime, 0.02);
}

for (const p of KIT_PIECES) {
  const el = new Audio();
  el.preload = 'auto';
  el.addEventListener('error', () => {
    if (!kitSong || kitFailed || !el.getAttribute('src')) return;
    kitFailed = true;
    try { showToast('Drum kit pieces for this song would not load — playing the whole drum stem.'); } catch (e) {}
  });
  kitEls[p.id] = el;
}

function kitSongWanted() {
  const f = (typeof currentSong !== 'undefined' && currentSong && currentSong.type === 'stems' && currentSong.folderName) || null;
  // LALAL.AI's drum stem has no kit pieces (Bill 2026-12-04): such a song gets the LALAL.AI STEMS row (lalal-bank.js) instead
  if (f && window.lalalBank && !window.lalalBank.kitAllowed(f)) return null;
  return f;
}

// Does this song have kit pieces? One small request per song load; a song without them answers 404.
// The six pieces are then fetched whole and played from memory (Bill 2026-11-29). As six more
// streams beside the six stems, a piece could hang in its first seek on the first Play after a
// page load (stalled, never ready), and the whole drum stem played in place of the pieces until
// the next pause and Play.
function kitCheckSong(folder) {
  kitProbe = folder;
  kitUnload();
  if (window.noSignalReset) window.noSignalReset('kit');
  if (!folder) return;
  const base = `/api/audio/stems/${encodeURIComponent(folder)}/`;
  fetch(base + 'kick.m4a', { method: 'HEAD' }).then(r => {
    if (kitProbe !== folder || !r.ok || /text\/html/.test(r.headers.get('content-type') || '')) return;
    return Promise.all(KIT_PIECES.map(p => fetch(base + p.id + '.m4a').then(f => { if (!f.ok) throw new Error(p.id + ' ' + f.status); return f.blob(); }))).then(blobs => {
      if (kitProbe !== folder) return;
      kitSong = folder; kitFailed = false; kitHadAll = false; kitBadSince = 0;
      KIT_PIECES.forEach((p, i) => { kitEls[p.id].src = URL.createObjectURL(blobs[i]); kitEls[p.id].load(); });
      kitPaint();
      kitLoopJoin();
      if (window.noSignalMeasureKit) window.noSignalMeasureKit(KIT_PIECES.map((p, i) => [p.id, blobs[i]]));      // a piece with no signal is greyed (no-signal.js)
    });
  }).catch(e => { console.warn('[kit] pieces not loaded:', e && e.message); });
}
function kitUnload() {
  if (!kitSong) return;
  kitSong = null; kitFailed = false;
  for (const p of KIT_PIECES) { const el = kitEls[p.id]; try { el.pause(); URL.revokeObjectURL(el.src); el.removeAttribute('src'); el.load(); } catch (e) {} }
  kitPaint();
}

function kitWire() {
  const n = { piece: {} };
  for (const p of KIT_PIECES) {
    const src = audioCtx.createMediaElementSource(kitEls[p.id]);
    const gate = audioCtx.createGain();                             // closed while the LOOPER plays the piece from its loop buffer
    const fader = audioCtx.createGain();
    const group = audioCtx.createGain(); group.gain.value = 0;      // follows the Drums strip
    const split = audioCtx.createChannelSplitter(2);
    const mono = audioCtx.createGain();                             // an amp gets left + right, halved
    mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'speakers';
    const tone = audioCtx.createBiquadFilter(); tone.type = 'highshelf'; tone.frequency.value = TONE_HZ;      // the piece's tone dial
    src.connect(gate); gate.connect(fader); fader.connect(tone); tone.connect(group); group.connect(split); group.connect(mono);
    const meter = audioCtx.createAnalyser(); meter.fftSize = 1024; meter.smoothingTimeConstant = 0;   // the strip's level fill, pre-fader
    src.connect(meter);
    n.piece[p.id] = { gate, fader, tone, group, split, mono, meter };
  }
  kitNodes = n;
  kitApplyFaders();
  kitApplyTone();
  for (const p of KIT_PIECES) kitApplyRoutes(p.id);
  // follow the drum stem's transport at once, not a tick later
  for (const ev of ['play', 'pause', 'seeking', 'ratechange']) audioElements.drums.addEventListener(ev, () => { try { kitTick(); } catch (e) {} });
}

// LOOPER (Bill 2026-11-29): with KIT on, the six pieces loop from their own buffers in place of
// the drum stem's loop, so their faders, M and S — and a muted Drums strip — work in a loop as
// they do in the song. setupSeamlessLoop (app.js) takes the pieces from kitLoopItems, shaped like
// its stems (the gate is the piece's mediaMute, its fader the place the loop buffer plugs in),
// and reports through kitLoopSet whether all six are looping.
let kitLooping = false;
function kitLoopItems() {
  if (!kitNodes || !kit.on || !kitSong || kitFailed) return [];
  return KIT_PIECES.map(p => ({ chan: 'kit:' + p.id, ae: kitEls[p.id], nodes: { mediaMute: kitNodes.piece[p.id].gate, preFader: kitNodes.piece[p.id].fader } }));
}
function kitLoopSet(on) {
  kitLooping = on;
  if (!on && kitNodes) for (const p of KIT_PIECES) { const g = kitNodes.piece[p.id].gate.gain; try { g.cancelScheduledValues(0); } catch (e) {} g.value = 1; }
  kitLastG = -1;
  try { kitTick(); } catch (e) {}
}
// The LOOPER is looping the stems without the pieces, and now the pieces can play: they join the loop.
// (Bill 2026-12-02: "the kick drum has a flashing signal shown behind the fader but when i solo it I get nothing".
// A LoopList button starts its loop as soon as the song plays, before the six pieces have been fetched; the loop then
// ran on the drum stem alone with the pieces silent for as long as it played, their level fills still moving, and a
// solo on a piece silenced everything else.) Called when the pieces arrive and when KIT is switched on.
function kitLoopJoin() {
  if (kitLooping || !kit.on || !kitSong || kitFailed) return;
  if (typeof sectionLooperActive === 'undefined' || !sectionLooperActive || !sectionLooperRange || !isPlaying) return;
  if (!kitNodes) { try { kitTick(); } catch (e) {} }
  setupSeamlessLoop(sectionLooperRange.startT, sectionLooperRange.endT).catch(e => console.warn('[kit] pieces could not join the loop:', e && e.message));
}

// SOLO on a piece (Bill 2026-11-30: "hitting solo on drum sub-stem does not solo, muting the other
// channels as it does with the other faders"): a soloed piece is a solo like a stem's. Everything
// that is not soloed is silent: the other pieces, the whole drum stem and the other five stems (and
// their MPL). It counts only while the kit row is in use, so a solo left on a piece cannot silence
// a song that has no pieces. app.js (applyMixerVolumes, the "clear solos" button) and mpl-drums.js
// ask kitSoloing(); the tick below re-applies the stems when the answer changes.
// MUTE on a piece silences that piece only; the whole drum stem keeps playing.
function kitSoloing() {
  return KIT_PIECES.some(p => kit.solo[p.id]) && (kitMpl() || (!!kit.on && !!kitSong && !kitFailed));
}
let kitWasSoloing = false;
function kitClearSolos() {                 // the mixer's "clear solos" button; true when a piece was soloed
  const had = KIT_PIECES.some(p => kit.solo[p.id]);
  for (const p of KIT_PIECES) kit.solo[p.id] = false;
  if (had) { kitWasSoloing = false; kitApplyFaders(); kitSave(); kitPaint(); }
  return had;
}

// SetAllFader (app.js; Bill 2026-12-03: "50% and 75% should apply to drum sub stems also"): the six pieces' faders as they
// show (a piece on its MPL shows its MPL level), or null while the kit row is not on the page; and all six to one level, as
// a click on each piece's preset would.
function kitShown() { const p = document.getElementById('kit-panel'); return !!p && p.style.display !== 'none'; }
function kitFaderLevels() { return kitShown() ? KIT_PIECES.map(p => (kitMplFader(p.id) ? kit.mplVol : kit.vol)[p.id]) : null; }
function kitSetAll(v) {
  if (!kitShown()) return;
  for (const p of KIT_PIECES) (kitMplFader(p.id) ? kit.mplVol : kit.vol)[p.id] = v;
  kitApplyFaders(); kitSave(); kitPaint();
}
function kitMuted() { return KIT_PIECES.some(p => kit.mute[p.id]); }
function kitClearMutes() {                 // the mixer's UNMUTE button; true when a piece was muted
  const had = kitMuted();
  for (const p of KIT_PIECES) kit.mute[p.id] = false;
  if (had) { kitApplyFaders(); kitSave(); kitPaint(); }
  return had;
}

// The level the Drums strip gives the pieces: its fader, its boost and the
// master, and silence when another stem is soloed and neither Drums nor a
// piece is — but NOT its mute (Bill 2026-11-29: "jam along with the hi-hat
// alone"). Muting the drum track leaves the pieces to their own M and S.
function kitGroupLevel() {
  const dn = stripNodes.drums, pieceSolo = kitSoloing();
  if (!mixerState.muted.drums && !(pieceSolo && !mixerState.soloed.drums)) return dn.stripGain.gain.value;   // as the strip plays, another stem's solo included
  if (Object.values(mixerState.soloed).some(Boolean) && !mixerState.soloed.drums && !pieceSolo) return 0;
  const boostDb = (mixerState.boost && mixerState.boost.drums) || 0;
  return mixerState.volumes.drums * Math.max(0, Math.min(1, currentMasterVolume)) * Math.pow(10, boostDb / 20);
}

// Among the six pieces M and S work as they do among the six stems.
function kitApplyFaders() {
  if (!kitNodes) return;
  const anySolo = KIT_PIECES.some(p => kit.solo[p.id]);
  for (const p of KIT_PIECES) {
    const off = kit.mute[p.id] || (anySolo && !kit.solo[p.id]) || kitPieceMode(p.id) === 'replace';   // its MPL is playing in its place
    kitNodes.piece[p.id].fader.gain.value = off ? 0 : kit.vol[p.id] / KIT_UNITY * Math.pow(10, (kit.boost[p.id] || 0) / 20);
  }
}
function kitApplyRoutes(id) {
  if (!kitNodes) return;
  const n = kitNodes.piece[id];
  try { n.split.disconnect(); } catch (e) {}
  try { n.mono.disconnect(); } catch (e) {}
  let outs = (kit.routes[id] || []).filter(k => KIT_OUT[k] < outputChannelCount);
  // every lit amp is missing on this audio device (stereo only): keep the piece audible on L+R
  if (!outs.length && (kit.routes[id] || []).length) outs = ['L', 'R'];
  for (const k of outs) {
    if (k === 'L') n.split.connect(masterMerger, 0, 0);
    else if (k === 'R') n.split.connect(masterMerger, 1, 1);
    else n.mono.connect(masterMerger, 0, KIT_OUT[k]);
  }
}

// All six pieces able to play. A piece that is briefly not ready (a seek) does not
// bring the whole stem back; one that stays that way for 400 ms does.
function kitReady() {
  if (!kitSong || kitFailed) return false;
  let ok = true;
  for (const p of KIT_PIECES) { const el = kitEls[p.id]; if (el.error || el.readyState < (el.paused ? 2 : 3)) ok = false; }
  if (ok) { kitHadAll = true; kitBadSince = 0; return true; }
  if (!kitHadAll) return false;
  if (!kitBadSince) kitBadSince = performance.now();
  return performance.now() - kitBadSince < 400;
}

function kitTick() {
  const mpl = kitMpl();
  const sig = mpl + '|' + KIT_PIECES.map(p => kitPieceMode(p.id) + (typeof mplAcc === 'function' ? mplAcc(p.id) : '')).join(',') + '|' + (typeof mplRouteOf === 'function' ? mplRouteOf('drums').has('D') : '');
  if (mpl !== kitWasMpl || sig !== kitSig) { kitWasMpl = mpl; kitSig = sig; kitApplyFaders(); kitPaint(); }
  const want = kitSongWanted();
  if (want !== kitProbe) kitCheckSong(want);
  const rdy = !!kit.on && kitReady();
  if (rdy !== kitWasReady) { kitWasReady = rdy; kitPaint(); }   // status must not wait for the first Play to build the audio graph
  const soloing = kitSoloing();                                // KIT on or off, another song, a saved mix: the stems follow
  if (soloing !== kitWasSoloing) { kitWasSoloing = soloing; try { applyMixerVolumes(); updateClearAllSolosBtn(); } catch (e) {} }
  if (!kitNodes) {
    if (typeof audioCtx === 'undefined' || !audioCtx || !stripNodes || !stripNodes.drums || !masterMerger) return;
    kitWire();
  }
  if (!kitSong && kitWasLive === false && kitLastG === 0) return;      // nothing to play, graph already at rest
  const dn = stripNodes.drums, d = audioElements.drums;
  const live = kit.on && (kitLooping || kitReady());   // the loop buffers do not wait on the elements
  if (live !== kitWasLive) { kitWasLive = live; kitPaint(); }
  const stem = (kitLooping ? 1 : dn.mediaMute.gain.value) * dn.preFader.gain.value;   // 0 while the app has the drum stem silenced (MPL drums; a LOOPER running without the pieces)
  const g = live ? kitGroupLevel() * stem : 0;
  if (g !== kitLastG && performance.now() >= kitHoldUntil) {
    kitLastG = g;
    for (const p of KIT_PIECES) kitNodes.piece[p.id].group.gain.setTargetAtTime(g, audioCtx.currentTime, 0.012);
  }

  // transport: the pieces go where the drum stem goes
  const follow = kit.on && kitSong && !kitFailed;
  const playing = follow && audioHasSrc(d) && !d.paused && !d.ended;
  const t = d.currentTime, rate = d.playbackRate;
  for (const p of KIT_PIECES) {
    const el = kitEls[p.id];
    if (!follow) { if (!el.paused) el.pause(); continue; }
    if (el.preservesPitch !== d.preservesPitch) el.preservesPitch = d.preservesPitch;
    if (el.readyState < 1) continue;
    const ahead = el.currentTime - t, off = Math.abs(ahead);
    let r = rate;
    if (!playing) {
      if (!el.paused) el.pause();
      if (off > 0.02 && !el.seeking) el.currentTime = t;
      kitNudge[p.id] = false;
    } else if (el.paused) {
      el.currentTime = t;
      el.play().catch(() => {});
    } else if (off > 0.25) {
      if (!el.seeking) el.currentTime = t;            // a seek or a loop: jump
      kitNudge[p.id] = false;
    } else {
      // a few ms out (each element starts in its own time): close the gap by ear-safe speed, not a jump
      if (off > 0.005) kitNudge[p.id] = true; else if (off < 0.0015) kitNudge[p.id] = false;
      if (kitNudge[p.id]) r = rate * (ahead > 0 ? 0.97 : 1.03);
    }
    if (el.playbackRate !== r) el.playbackRate = r;
  }
}

// INPUT ROUTING (mpl-drums.js) switches the stems on a downbeat, set on the audio clock: the pieces go
// silent, or come back, with the drum stem at `when`; the tick leaves their level alone until just after.
function kitGateAt(stemOn, when) {
  if (!kitNodes) return;
  const dn = stripNodes.drums;
  const g = stemOn && kit.on && (kitLooping || kitReady()) ? kitGroupLevel() * (kitLooping ? 1 : dn.mediaMute.gain.value) : 0;
  for (const p of KIT_PIECES) { const gp = kitNodes.piece[p.id].group.gain; try { gp.cancelScheduledValues(when); gp.setValueAtTime(g, when); } catch (e) {} }
  kitHoldUntil = performance.now() + (when - audioCtx.currentTime) * 1000 + 30;
}
function kitGateCancel() {
  if (!kitNodes) return;
  for (const p of KIT_PIECES) { try { kitNodes.piece[p.id].group.gain.cancelScheduledValues(0); } catch (e) {} }
  kitHoldUntil = 0; kitLastG = -1;
}

// ── panel: a second row of strips, built like the stem strips ─────────────
function kitBuild() {
  const host = document.querySelector('.faders-container');
  if (!host || document.getElementById('kit-panel')) return;
  const panel = document.createElement('div');
  panel.id = 'kit-panel'; panel.className = 'kit-panel'; panel.style.display = 'none';
  const out = (p, k) => `<button class="pos-btn pos-${k} kit-out" data-out="${k}" title="${p.label} → ${k === 'L' ? 'left main' : k === 'R' ? 'right main' : 'amp ' + k}">${k}</button>`;
  const boost = (p, db) => `<button class="boost-btn boost-${db} kit-boost${db >= 20 ? ' boost-extreme' : ''}" data-db="${db}" title="${db >= 20
    ? `Boost ${p.label} by +${db} dB (~${db === 20 ? '10x' : '316x'} gain). DIAGNOSTIC: it will clip real signal. Use it to hear faint bleed.`
    : `Boost ${p.label} by +${db} dB. Click again to switch it off; one boost at a time.`}">+${db}</button>`;
  panel.innerHTML = `
    <div class="kit-head">
      <span class="kit-title">DRUM KIT</span>
      <button id="kit-on" class="kit-on" title="KIT: play this song's six drum pieces (Logic Pro 13 stems) with the whole drum stem, each on its own fader and amp. The Drums strip's fader and S control all six; its M silences the whole stem and leaves the pieces.">KIT OFF</button>
      <span id="kit-status" class="kit-status"></span>
      <button id="kit-spread" class="kit-preset" title="Spread: one piece on each amp round the circle — kick D, snare V, toms G, hi-hat P, cymbals O, percussion B — and every piece on L and R.">Spread</button>
      <button id="kit-home" class="kit-preset" title="Drum amp: every piece on the drum amp (D) and L and R, as the whole drum stem plays.">Drum amp</button>
      <button id="kit-mains" class="kit-preset" title="Stem → mains: the whole drum stem on L and R only, and each piece on its own amp only (kick D, snare V, toms G, hi-hat P, cymbals O, percussion B), so the mains carry the full kit and nothing plays twice in one speaker.">Stem → mains</button>
    </div>
    <div class="kit-strips">${KIT_PIECES.map(p => `
      <div class="kit-strip" data-kit="${p.id}">
        <div class="strip-level-fill" style="--lvl-rgb: ${p.rgb};"></div>
        <div class="pos-top-row"><button class="pos-btn pos-all kit-all" title="All amps: send the ${p.label} to every amp (V, D, B, G, P, O) and L and R. Click again to put back what it had.">✱</button>${out(p, 'V')}<button class="pos-btn pos-swirl kit-swirl" title="Swirl: move the ${p.label} from amp to amp round you (V→P→B→D→G→O), one step a second. L and R stay as they are. Click again to stop and put its amps back.">🍭</button></div>
        <div class="pos-middle-row">
          <div class="pos-side-left">${out(p, 'O')}${out(p, 'L')}${out(p, 'G')}</div>
          <div class="fader-container">
            <div class="channel-header"><span class="channel-icon text-green"><i data-lucide="drum"></i></span><span class="channel-name" title="Double-click to rename this piece for this song. SAVE keeps the name with the song; an empty name puts &quot;${p.label}&quot; back.">${p.label}</span><span class="mpl-led" data-led="${p.id}" title="Lights each time one of this piece's MPL notes sounds."></span></div>
            <div class="fader-track has-presets">
              <input type="range" class="vertical-slider kit-fader" min="0" max="1" step="0.01" title="${p.label} level — 80% is the level it has in the drum stem">
              <div class="fader-presets">${KIT_PRESETS.map(v => `<button type="button" class="fader-preset" data-pct="${v}" title="Set ${p.label} to ${v}%">${v}</button>`).join('')}</div>
            </div>
            <div class="fader-value"></div>
          </div>
          <div class="pos-side-right">${out(p, 'P')}${out(p, 'R')}${out(p, 'B')}</div>
        </div>
        <div class="pos-bottom-row">${boost(p, 5)}${boost(p, 10)}${out(p, 'D')}${boost(p, 20)}${boost(p, 50)}</div>
        <div class="channel-buttons">
          <button class="mute-btn kit-mute" title="Mute ${p.label}. The whole drum stem keeps playing.">M</button>
          <button class="solo-btn kit-solo" title="Solo ${p.label}: everything that is not soloed goes silent — the other pieces, the whole drum stem and the other stems.">S</button>
          <button class="mpl-strip-btn kit-mpl none">MPL</button>
        </div>
      </div>`).join('')}
    </div>`;
  host.insertAdjacentElement('afterend', panel);
  try { lucide.createIcons(); } catch (e) {}
  for (const strip of panel.querySelectorAll('.kit-strip')) {
    const id = strip.dataset.kit, label = KIT_PIECES.find(p => p.id === id).label;
    strip.appendChild(makeToneDial(label, () => kit.tone[id] || 0, (t) => { kit.tone[id] = t; kitApplyTone(); kitSave(); }));
  }

  // Bill 2026-12-11: "make all fader renamable and keep these names with the song". A double-click on a piece's name renames it for this song.
  panel.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.channel-name'), strip = el && el.closest('.kit-strip'), id = strip && strip.dataset.kit;
    if (!id || el.querySelector('input')) return;
    const dflt = KIT_PIECES.find(p => p.id === id).label;
    const inp = document.createElement('input');
    inp.type = 'text'; inp.maxLength = 12; inp.value = kit.label[id] || ''; inp.placeholder = dflt; inp.className = 'channel-name-edit';
    let done = false;
    const end = (keep) => { if (done) return; done = true; const v = inp.value.trim().slice(0, 12); inp.remove(); if (keep) { if (v && v !== dflt) kit.label[id] = v; else delete kit.label[id]; } el.textContent = kit.label[id] || dflt; kitPaint(); };
    inp.addEventListener('keydown', (k) => { k.stopPropagation(); if (k.key === 'Enter') end(true); else if (k.key === 'Escape') end(false); });
    inp.addEventListener('blur', () => end(true));
    el.textContent = ''; el.appendChild(inp); inp.focus(); inp.select();
  });
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const strip = b.closest('.kit-strip'), id = strip && strip.dataset.kit;
    if (b.id === 'kit-on') { kit.on = !kit.on; kitLoopJoin(); }
    else if (b.id === 'kit-spread') { KIT_PIECES.forEach(p => kitSwirlStop(p.id)); kit.routes = kitSpread(); KIT_PIECES.forEach(p => kitApplyRoutes(p.id)); }
    else if (b.id === 'kit-home') { for (const p of KIT_PIECES) { kitSwirlStop(p.id); kit.routes[p.id] = ['L', 'R', 'D']; kitApplyRoutes(p.id); } }
    else if (b.id === 'kit-mains') {
      for (const p of KIT_PIECES) { kitSwirlStop(p.id); kit.routes[p.id] = [p.amp]; kitApplyRoutes(p.id); }
      stopStripSwirl('drums', false); setStripRoutes('drums', [KIT_OUT.L, KIT_OUT.R], true);
    }
    else if (id && b.classList.contains('kit-all') && kitMplFader(id)) {          // an MPL fader: every Logic track, or back to the drum track
      const all = 'VDBGPO'.split('').every(k => (kit.mplRoute[id] || []).includes(k));
      kit.mplRoute[id] = all ? ['D'] : 'VDBGPO'.split('');
    }
    else if (id && b.classList.contains('kit-all')) {
      kitSwirlStop(id, true);
      if (kitAllOn(id)) kit.routes[id] = kitAllPrev[id] || ['L', 'R', KIT_PIECES.find(p => p.id === id).amp];
      else { kitAllPrev[id] = kit.routes[id] || []; kit.routes[id] = [...KIT_ALL]; }
      kitApplyRoutes(id);
    }
    else if (id && b.classList.contains('kit-swirl')) {
      if (kitSwirl[id]) kitSwirlStop(id, true); else kitSwirlStart(id);
    }
    else if (id && b.classList.contains('kit-out') && kitMplFader(id)) {          // an MPL fader: the speakers are Logic tracks
      const k = b.dataset.out, r = kit.mplRoute[id] || [];
      if (k === 'L' || k === 'R') { try { showToast('In MPL mode the sound comes from Logic: pick one of its tracks (V, D, B, G, P, O)'); } catch (x) {} return; }
      kit.mplRoute[id] = r.includes(k) ? r.filter(x => x !== k) : r.concat(k);
    }
    else if (id && b.classList.contains('kit-out')) {
      const k = b.dataset.out, r = kit.routes[id] || [];
      kit.routes[id] = r.includes(k) ? r.filter(x => x !== k) : r.concat(k);
      kitApplyRoutes(id);
    }
    else if (id && b.classList.contains('kit-boost')) { const db = +b.dataset.db; kit.boost[id] = kit.boost[id] === db ? 0 : db; kitApplyFaders(); }
    else if (id && b.classList.contains('kit-mpl')) {
      if (typeof mplHoldFired === 'function' && mplHoldFired(e)) return;        // the hold already switched it to MPL+
      if (b.classList.contains('disabled') || typeof mplKitPieceSet !== 'function') return;
      const m = kitPieceMode(id);
      mplKitPieceSet(id, m === 'both' || (m === 'replace' && !e.altKey) ? 'off' : e.altKey ? 'both' : 'replace');
      return;
    }
    else if (id && b.classList.contains('fader-preset')) { (kitMplFader(id) ? kit.mplVol : kit.vol)[id] = +b.dataset.pct / 100; kitApplyFaders(); kitRecord(id, false); }
    else if (id && b.classList.contains('kit-mute')) { kit.mute[id] = !kit.mute[id]; kitApplyFaders(); updateClearAllSolosBtn(); kitRecord(id, true); }
    else if (id && b.classList.contains('kit-solo')) { kit.solo[id] = !kit.solo[id]; kitApplyFaders(); kitWasSoloing = kitSoloing(); applyMixerVolumes(); updateClearAllSolosBtn(); }
    else return;
    kitSave(); kitPaint();
  });
  panel.addEventListener('change', (e) => {            // a fader let go: one fade event on the timeline, as for the stems
    const f = e.target.closest('.kit-fader'); if (f) kitRecord(f.closest('.kit-strip').dataset.kit, false);
  });
  panel.addEventListener('input', (e) => {
    const f = e.target.closest('.kit-fader'); if (!f) return;
    const id = f.closest('.kit-strip').dataset.kit;
    (kitMplFader(id) ? kit.mplVol : kit.vol)[id] = parseFloat(f.value); kitApplyFaders(); kitSave(); kitPaint();
  });
  kitPaint();
}

// THE TIMELINE (Bill 2026-12-11: "all faders should be the same"): a piece's fader and M ride the song's timeline as the six
// stems do: INIT holds the level it starts at, a fader let go or M records a fade event, and play steers it back (app.js
// applyFadeToStem asks this adapter). Level 0 is mute, 10 is 100%; the fader is the piece's own, not its MPL fader.
const kitLevel = (id) => (kit.mute[id] ? 0 : Math.max(0, Math.min(10, Math.round((kit.vol[id] || 0) * 100) / 10)));
function kitRecord(id, fromMute) {
  if (typeof recordFadeEvent !== 'function' || typeof automationCurrentBase === 'undefined' || !automationCurrentBase || kitMplFader(id)) return;
  recordFadeEvent(id, kit.mute[id] ? 0 : fromMute ? Math.max(1, Math.min(10, Math.round((kit.vol[id] || 0.8) * 10))) : kitLevel(id));
}
const KIT_LETTER = { kick: 'Ki', snare: 'Sn', toms: 'To', hihat: 'Hh', cymbals: 'Cy', percussion: 'Pc' };
window.faderAdapters = window.faderAdapters || {};
window.faderAdapters.kit = {
  has: (id) => Object.prototype.hasOwnProperty.call(KIT_LETTER, id),
  letter: (id) => KIT_LETTER[id] || '?',
  levels: () => { const o = {}; if (kitSong) for (const p of KIT_PIECES) o[p.id] = kitLevel(p.id); return o; },
  apply: (id, level) => {
    if (!Object.prototype.hasOwnProperty.call(KIT_LETTER, id)) return;
    level = Math.max(0, Math.min(10, Math.round(level * 10) / 10));
    kit.mute[id] = level === 0; if (level > 0) kit.vol[id] = level / 10;
    kitApplyFaders(); kitSave(); kitPaint();
    try { updateClearAllSolosBtn(); } catch (e) {}
  },
};

function kitPaint() {
  const panel = document.getElementById('kit-panel'); if (!panel) return;
  const mpl = kitMpl();
  panel.style.display = kitSong || mpl ? '' : 'none';
  if (!kitSong && !mpl) return;
  const live = kit.on && kitReady();
  panel.classList.toggle('on', kit.on || mpl);
  panel.classList.toggle('mpl-mode', mpl);
  const on = document.getElementById('kit-on');
  on.textContent = kit.on ? 'KIT ON' : 'KIT OFF'; on.classList.toggle('active', kit.on);
  document.getElementById('kit-status').textContent =
    mpl ? 'MPL: each fader sets how hard that drum\'s notes play (80% = as written). M and S work among the pieces; the Drums fader and S control them all (M on Drums does not mute the pieces).'
    : !kit.on ? 'Off — the whole drum stem is playing alone. Click KIT to add the six pieces on their own faders and amps.'
    : kitFailed ? 'The pieces would not load — the whole drum stem is playing alone.'
    : !live ? 'Loading the six pieces… the whole drum stem plays alone until they are ready.'
    : 'Six pieces with the whole drum stem. The Drums fader and S control them all; M on Drums silences the whole stem and leaves the pieces (each has its own M and S).';
  const stereo = typeof outputChannelCount !== 'undefined' && outputChannelCount <= 2;
  for (const strip of panel.querySelectorAll('.kit-strip')) {
    const id = strip.dataset.kit, mf = kitMplFader(id), pm = kitPieceMode(id), vol = mf ? kit.mplVol : kit.vol;
    const nm = strip.querySelector('.channel-name'), own = kit.label[id] || KIT_PIECES.find(p => p.id === id).label;      // the song's name for the piece
    if (nm && !nm.querySelector('input') && nm.textContent !== own) nm.textContent = own;
    const r = (mf ? kit.mplRoute[id] : kit.routes[id]) || [];
    strip.classList.toggle('mpl-fader', mf); strip.classList.toggle('mpl-piece', mpl || pm !== 'off');
    for (const b of strip.querySelectorAll('.kit-out')) {
      const k = b.dataset.out;
      b.classList.toggle('active', r.includes(k) && !(mf && k === 'D' && typeof mplRouteOf === 'function' && !mplRouteOf('drums').has('D')));
      b.disabled = mf ? (k === 'L' || k === 'R') : (stereo && KIT_OUT[k] > 1);      // no such output on this audio device, as on the stem strips; no Logic track for L and R
    }
    const ab = strip.querySelector('.kit-all'), sb = strip.querySelector('.kit-swirl');
    ab.classList.toggle('active', mf ? 'VDBGPO'.split('').every(k => r.includes(k)) : (!stereo && kitAllOn(id))); ab.disabled = !mf && stereo;
    sb.classList.toggle('active', !mf && !!kitSwirl[id]); sb.disabled = mf || stereo;
    for (const b of strip.querySelectorAll('.kit-boost')) b.classList.toggle('latched', kit.boost[id] === +b.dataset.db);
    const mb = strip.querySelector('.kit-mpl');
    if (mb) {
      const has13 = typeof mplL13 === 'function' && !!mplL13(), acc = typeof mplAcc === 'function' ? mplAcc(id) : null, label = (KIT_PIECES.find(p => p.id === id) || {}).label;
      mb.classList.toggle('none', !has13);
      mb.classList.toggle('disabled', acc == null);
      mb.classList.toggle('active', pm !== 'off'); mb.classList.toggle('both', pm === 'both');
      mb.textContent = (pm === 'both' ? 'MPL+' : 'MPL') + (acc != null ? ' ' + Math.round(acc) + '%' : ' —');
      mb.title = acc == null ? 'No transcription of the ' + label + ' for this song: Logic found nothing in that piece.'
        : pm === 'both' ? 'MPL+: the ' + label + ' audio and its MPL transcription play together, so you can hear how well they line up. Click to turn the MPL off.'
        : pm === 'replace' ? 'The ' + label + ' is playing as MPL (its transcription, ' + Math.round(acc) + '% of its hits within 30 ms of the audio) in place of its audio. Click for the audio again.'
        : 'MPL: swap the ' + label + ' audio for its MPL transcription (every hit where it was found; ' + Math.round(acc) + '% of them within 30 ms of the audio), as MIDI on channel 10. Click again for the audio. Hold the button (or Option-click) to hear both together.';
    }
    const f = strip.querySelector('.kit-fader'), pct = Math.round(vol[id] * 100);
    if (document.activeElement !== f || Math.abs(parseFloat(f.value) - vol[id]) > 0.004) f.value = vol[id];
    strip.querySelector('.fader-value').textContent = pct + '%';
    for (const b of strip.querySelectorAll('.fader-preset')) b.classList.toggle('active', +b.dataset.pct === pct);
    strip.querySelector('.kit-mute').classList.toggle('active', kit.mute[id]);
    strip.querySelector('.kit-solo').classList.toggle('active', kit.solo[id]);
  }
}

// level fill behind each strip, like the stems' (pre-fader, fast up, slow fall)
const kitLevelHold = {}; let kitLevelBuf = null, kitLevelLastT = 0;
function kitLevels(now) {
  requestAnimationFrame(kitLevels);
  if (now - kitLevelLastT < 33) return;
  kitLevelLastT = now;
  const panel = document.getElementById('kit-panel');
  if (!panel || !panel.offsetParent || !kitNodes) return;
  for (const p of KIT_PIECES) {
    const m = kitNodes.piece[p.id].meter; let lvl = 0;
    if (kitWasLive) {
      if (!kitLevelBuf || kitLevelBuf.length !== m.fftSize) kitLevelBuf = new Float32Array(m.fftSize);
      m.getFloatTimeDomainData(kitLevelBuf);
      let sum = 0; for (let i = 0; i < kitLevelBuf.length; i++) sum += kitLevelBuf[i] * kitLevelBuf[i];
      const rms = Math.sqrt(sum / kitLevelBuf.length), db = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
      lvl = Math.min(1, Math.max(0, (db + 50) / 44));
    }
    const prev = kitLevelHold[p.id] || 0, v = lvl >= prev ? lvl : prev * 0.85 + lvl * 0.15;
    kitLevelHold[p.id] = v;
    const fill = panel.querySelector(`.kit-strip[data-kit="${p.id}"] > .strip-level-fill`);
    if (fill) fill.style.height = (v * 100).toFixed(1) + '%';
  }
}

kitBuild();
requestAnimationFrame(kitLevels);
setInterval(() => { try { kitTick(); } catch (e) { console.warn('[kit]', e); } }, KIT_TICK_MS);
