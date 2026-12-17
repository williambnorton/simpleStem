// SONG MIX (Bill 2026-11-29): "The most valuable Intellectual Property is the settings for each
// of these channels." SAVE stores every strip's settings with the song (metadata.json `mix`,
// through the same request as the timeline), and loading the song puts them back:
//   - the six stems and the six kit pieces: level, M, S, boost, tone, speaker buttons; the stems' strip names
//   - KIT on/off and the output mode (Normal / All Amps / Split, Flip)
//   - MPL: which strips and pieces are switched to MPL, the MPL fader levels and MPL tracks
// A song that has never been saved starts from the default setup (songMixDefault). The stems' levels and mutes
// also live on the timeline (INIT and the fade markers), which goes on steering them while
// the song plays; so they count towards the unsaved-changes dot only once you move one yourself (mixStemsTouched).
//
// LOOPER (Bill 2026-11-30): "during a loop, I may drop instruments as part of play, not to be
// permanent to the song." The strips are noted when the LOOPER goes on and put back when it
// goes off; while it is on, the dot and SAVE see the strips as they were before the loop.
const MIX_STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
let mixBase = null;         // the song the baseline belongs to
let mixBaselineFull = null; // the same, with the stems' levels and mutes too (only compared once you have moved one)
let mixStemsTouched = false; // you moved a stem fader or mute yourself since the song loaded or saved (the timeline's own moves do not count)
let mixBaseline = null;     // the saved (or as-loaded) settings the unsaved dot compares with; null: not settled yet
let mixPendingMpl = null;   // { base, mpl }: saved MPL switches waiting for the song's MPL (and a first click)
let mixWasDirty = false;
let mixLoopSnap = null;     // the strips as they stood when the LOOPER went on

// STRIP NAMES (Bill 2026-12-01): "Allow me to rename the channels and remember the new label in the fader settings
// JSON file for the song. The Other channel is sometimes an organ or special effects. I want to label it as such."
// A double-click on a strip's name renames it. The name belongs to the song: it is part of the mix that SAVE stores,
// and a song without one shows the stem's own name.
const mixLabels = {};       // stem → the song's name for its strip (absent: the stem's own name)
const MIX_NAMES = {};       // stem → the name the strip is built with
const mixLabelEl = (s) => document.querySelector('.channel-strip.' + s + '-strip .channel-name');
function mixLabelPaint() {
  for (const s of MIX_STEMS) {
    const el = mixLabelEl(s);
    if (!el || el.querySelector('input')) continue;
    const txt = mixLabels[s] || MIX_NAMES[s];
    if (jamLabelsSaved && jamLabelsSaved[s] != null) jamLabelsSaved[s] = txt;      // a jam track has its own name on the strip for now
    else if (el.textContent !== txt) el.textContent = txt;
  }
}
function mixLabelSet(s, name) {
  name = String(name || '').trim().slice(0, 12);
  if (name && name !== MIX_NAMES[s]) mixLabels[s] = name; else delete mixLabels[s];
  if (mixLoopSnap) mixLoopSnap.stems[s].label = mixLabels[s] || '';               // a name given during a loop is the song's all the same
  mixLabelPaint();
}
function mixLabelEdit(s) {
  const el = mixLabelEl(s);
  if (!el || el.querySelector('input') || (jamLabelsSaved && jamLabelsSaved[s] != null)) return;
  const inp = document.createElement('input');
  inp.type = 'text'; inp.maxLength = 12; inp.value = mixLabels[s] || ''; inp.placeholder = MIX_NAMES[s];
  inp.className = 'channel-name-edit';
  let done = false;
  const end = (keep) => { if (done) return; done = true; inp.remove(); if (keep) mixLabelSet(s, inp.value); else mixLabelPaint(); };
  inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); });
  inp.addEventListener('blur', () => end(true));
  el.textContent = ''; el.appendChild(inp); inp.focus(); inp.select();
}
for (const s of MIX_STEMS) {
  const el = mixLabelEl(s);
  if (!el) continue;
  MIX_NAMES[s] = el.textContent;
  el.title = 'Double-click to rename this strip for this song (for example Other → Organ). SAVE stores the name with the song; an empty name puts "' + MIX_NAMES[s] + '" back.';
  el.addEventListener('dblclick', (e) => { e.preventDefault(); mixLabelEdit(s); });
}

// The extras row (lalal-bank.js) keeps this song's strips: level, M, S, boost, speakers and the name Bill gave each.
const mixExtrasSnap = () => (typeof lalalBank !== 'undefined' && lalalBank.snapshot ? lalalBank.snapshot() : {});
const mixExtrasPut = (e) => { if (typeof lalalBank !== 'undefined' && lalalBank.put) lalalBank.put(e || {}); };

function songMixSnapshot() {
  const swirlAll = outputMode === 'swirl', normal = swirlAll ? baseMatrixFor('normal') : null;   // a swirl is saved as the amps it started from
  const pend = mixPendingMpl && mixPendingMpl.base === mixBase ? mixPendingMpl.mpl : null;
  const stems = {}, pieces = {}, mpl = { strips: {}, pieces: {}, src: {}, vol: {}, route: {} };
  for (const s of MIX_STEMS) {
    stems[s] = {
      vol: mixerState.volumes[s], mute: !!mixerState.muted[s], solo: !!mixerState.soloed[s],
      boost: mixerState.boost[s] || 0, tone: mixerState.tone[s] || 0, label: mixLabels[s] || '',
      routes: [...(swirlAll ? normal[s] : stripSwirl[s] ? stripSwirl[s].prev : (routingMatrix[s] || []))].sort((a, b) => a - b),
    };
    mpl.strips[s] = pend ? pend.strips[s] : mplStripMode(s);
    mpl.src[s] = pend ? pend.src[s] : mplSrc[s];
    mpl.vol[s] = mplVol[s];
    mpl.route[s] = [...(mplSwirl[s] ? mplSwirl[s].prev : mplRouteOf(s))].sort();
  }
  for (const p of KIT_PIECES) {
    const id = p.id;
    pieces[id] = {
      vol: kit.vol[id], mute: !!kit.mute[id], solo: !!kit.solo[id], boost: kit.boost[id] || 0, tone: kit.tone[id] || 0,
      routes: [...(kitSwirl[id] ? kitSwirl[id].prev : kit.routes[id])], mplVol: kit.mplVol[id], mplRoute: [...kit.mplRoute[id]], label: kit.label[id] || '',
    };
    mpl.pieces[id] = pend ? pend.pieces[id] : mplKitPieceMode(id);
  }
  return { v: 1, stems, kit: { on: !!kit.on, pieces }, output: { mode: swirlAll ? 'normal' : outputMode, flipped: !!outputFlipped }, extras: mixExtrasSnap(), mpl, lyrics: { show: !lyricsState.playbackOff } };
}
// What the unsaved dot looks at: everything but the stems' levels and mutes (the timeline's).
function mixDirtyView(m) {
  const c = JSON.parse(JSON.stringify(m));
  for (const s of MIX_STEMS) { delete c.stems[s].vol; delete c.stems[s].mute; }
  for (const id of Object.keys(c.kit.pieces)) { delete c.kit.pieces[id].vol; delete c.kit.pieces[id].mute; }      // the kit pieces and the extras ride the timeline too
  for (const n of Object.keys(c.extras || {})) {
    const x = c.extras[n]; delete x.vol; delete x.mute;
    if (!x.solo && !x.boost && !x.label && x.routes.slice().sort().join('') === 'LR') delete c.extras[n];
  }
  return JSON.stringify(c);
}
// What belongs to the song right now: the strips, or during a loop the strips from before it.
function songMixStored() { return mixLoopSnap || songMixSnapshot(); }
function songMixDirty() {
  if (mixBaseline === null || mixBase !== automationCurrentBase) return false;
  const m = songMixStored();
  return mixDirtyView(m) !== mixBaseline || (mixStemsTouched && JSON.stringify(m) !== mixBaselineFull);
}
// A hand on the stem faders or the mute buttons (2026-12-09): "all fader state should be saved with the song, both first
// and second row". The timeline steers these two while the song plays, so only your own (trusted) clicks and drags count.
document.addEventListener('input', (e) => { if (e.isTrusted && e.target.closest && e.target.closest('#mixer-container')) mixStemsTouched = true; }, true);
document.addEventListener('click', (e) => { if (e.isTrusted && e.target.closest && e.target.closest('#mixer-container')) mixStemsTouched = true; }, true);
function mixBaselineSet() { const m = songMixStored(); mixBaseline = mixDirtyView(m); mixBaselineFull = JSON.stringify(m); mixStemsTouched = false; }
function songMixSaved() { mixBaselineSet(); mixWasDirty = false; }
function songMixLoopStart() { if (!mixLoopSnap) mixLoopSnap = songMixSnapshot(); }
function songMixLoopEnd() {
  const m = mixLoopSnap;
  if (!m) return;
  mixLoopSnap = null;
  mixPut(m);
  mixMplSet(m.mpl);
}

// THE DEFAULT SETUP (Bill 2026-12-02): "Make the default setting, the setup used for new songs, all faders at 50%, Other
// label is "?", Normal speaker distribution, dark/bright in the middle, MPL 0% if no MPL exists, no mute and no solo".
// A song that has never been saved starts from it; it used to keep the strips as the song before left them. The six stem
// faders and the MPL faders go to 50% (the MPL faders to 0% once the song turns out to have no MPL: the 700 ms watch
// below), no boost, every stem on its own speakers, the output mode Normal and not flipped. The kit pieces keep their
// levels and speaker buttons; their mutes and solos go off. The Other strip is named "?" until the song names it.
let mixFresh = null;        // the song that started from the default setup and still waits to hear whether it has an MPL
function songMixDefault() {
  const m = songMixSnapshot();
  for (const s of MIX_STEMS) { Object.assign(m.stems[s], { vol: 0.5, mute: false, solo: false, boost: 0, tone: 0, label: '', routes: [] }); m.mpl.vol[s] = 0.5; }
  for (const p of KIT_PIECES) { m.kit.pieces[p.id].mute = false; m.kit.pieces[p.id].solo = false; m.kit.pieces[p.id].label = ''; }
  m.extras = {};
  m.output = { mode: 'normal', flipped: false };
  m.lyrics = { show: false };
  return m;
}
function lyricsShowSet(show) { lyricsState.playbackOff = !show; _renderLyricDisplay(); }
// A song has loaded: `mix` is what SAVE stored for it, or null.
function songMixApply(mix, base) {
  mixBase = base; mixBaseline = null; mixStemsTouched = false; mixPendingMpl = null; mixWasDirty = false;
  for (const s of MIX_STEMS) delete mixLabels[s];           // the strip names are the song's: another song starts from the stems' names
  mixLabelPaint();
  mixFresh = null;
  if (!mix || mix.v !== 1) { mixPut(songMixDefault()); mixFresh = base; lyricsShowSet(false); return; }      // never saved: the default setup
  mixPut(mix);
  lyricsShowSet(!!(mix.lyrics && mix.lyrics.show));            // the Show/Hide Lyrics button as SAVE left it
  // the MPL switches go on once the song's MPL has loaded (songMixMplTry)
  mixPendingMpl = { base, mpl: mix.mpl };
  mixBaselineSet();
}
// Set the strips from a mix: everything but the MPL switches.
function mixPut(mix) {
  // the six stems
  for (const s of MIX_STEMS) {
    const x = mix.stems[s];
    mixerState.volumes[s] = x.vol; mixerState.muted[s] = x.mute; mixerState.soloed[s] = x.solo;
    mixerState.boost[s] = x.boost; mixerState.tone[s] = x.tone;
    if (x.label) mixLabels[s] = x.label; else delete mixLabels[s];
  }
  mixLabelPaint();
  saveMixerState(); loadMixerState();                       // the faders, M, S and tone dials follow the state
  for (const s of MIX_STEMS) {
    setStripTone(s, mix.stems[s].tone);
    document.querySelectorAll('.channel-strip.' + s + '-strip .boost-btn').forEach(b => {
      b.classList.toggle('latched', mixerState.boost[s] === parseInt(b.className.match(/boost-(\d+)/)[1], 10));
    });
  }
  applyMixerVolumes();
  // speaker buttons and the output mode
  stopSwirl(); stopAllStripSwirls();
  outputMode = mix.output.mode; outputFlipped = mix.output.flipped; saveOutputMode();
  const swap = routingSwapLR !== outputFlipped;
  routingSwapLR = outputFlipped;
  const next = {};
  for (const s of MIX_STEMS) next[s] = mix.stems[s].routes.length ? mix.stems[s].routes : defaultRoutes(s);
  applyRoutingMatrix(next);
  if (swap) applyRouting();
  // the six kit pieces
  kit.on = mix.kit.on;
  for (const p of KIT_PIECES) {
    const id = p.id, x = mix.kit.pieces[id];
    kitSwirlStop(id, false);
    if (x.label) kit.label[id] = x.label; else delete kit.label[id];
    kit.vol[id] = x.vol; kit.mute[id] = x.mute; kit.solo[id] = x.solo; kit.boost[id] = x.boost; kit.tone[id] = x.tone;
    kit.routes[id] = x.routes; kit.mplVol[id] = x.mplVol; kit.mplRoute[id] = x.mplRoute.length ? x.mplRoute : ['D'];
    kitApplyRoutes(id);
  }
  kitApplyFaders(); kitApplyTone(); kitSave(); kitPaint();
  mixExtrasPut(mix.extras);                                 // the extras row: the song's own settings and names
  // MPL levels and tracks
  for (const s of MIX_STEMS) {
    mplVol[s] = mix.mpl.vol[s];
    mplSwirlStop(s);
    mplRoute[s] = new Set(mix.mpl.route[s].length ? mix.mpl.route[s] : [MPL_HOME[s]]);
  }
  try { localStorage.setItem(MPL_VOL_KEY, JSON.stringify(mplVol)); } catch (e) {}
  mplFaderPaint();
  updateClearAllSolosBtn();                                 // UNSOLO and UNMUTE in the mixer header follow
}
// Set the MPL switches of the strips and pieces as their buttons would.
function mixMplSet(m) {
  for (const s of MIX_STEMS) if (m.src[s] !== mplSrc[s]) mplSrcSet(s, m.src[s]);
  for (const s of MIX_STEMS) {
    const want = m.strips[s];
    if (mplStripMode(s) === want) continue;
    if (s === 'drums') { if (want === 'off') mplDrumsStripOff(); else mplDrumsStripOn(want === 'both'); }
    else if (want === 'off') mplPartOff(s);
    else mplPartOn(s, want === 'both');
  }
  for (const q of KIT_PIECES) if (mplKitPieceMode(q.id) !== m.pieces[q.id]) mplKitPieceSet(q.id, m.pieces[q.id]);
}
// The saved MPL switches go on as their buttons would. They build the audio graph, which has to
// wait for a first click (the XR18's channel count is read then), and they need the song's MPL.
function songMixMplTry() {
  const p = mixPendingMpl;
  if (!p) return;
  if (!currentSong || currentSong.folderName !== p.base) { mixPendingMpl = null; return; }
  if (!window.__hadUserGesture || mplDrumsF.lastFolder !== p.base || mplDrumsF.loading) return;
  mixPendingMpl = null;
  mixMplSet(p.mpl);
  mixBaselineSet();                                         // a switch this song has no MPL for is not a change of yours
}
setInterval(() => {
  try {
    songMixMplTry();
    if (!automationCurrentBase || automationCurrentBase !== mixBase) return;
    // a song with nothing saved: its starting point is how the strips stand once the song change has settled
    if (mixBaseline === null) {
      if (mplDrumsF.lastFolder !== mixBase || mplDrumsF.loading) return;
      if (mixFresh === mixBase && !mplDrums && !mplDrumsF.retryAt) {          // the default setup, and the song has no MPL: its MPL faders at 0%
        for (const s of MIX_STEMS) mplVol[s] = 0;
        try { localStorage.setItem(MPL_VOL_KEY, JSON.stringify(mplVol)); } catch (e) {}
        mplFaderPaint();
      }
      mixFresh = null;
      mixBaselineSet();
      return;
    }
    const d = songMixDirty();
    if (d !== mixWasDirty) { mixWasDirty = d; markAutomationDirty(); }
  } catch (e) { console.warn('[mix]', e); }
}, 700);
