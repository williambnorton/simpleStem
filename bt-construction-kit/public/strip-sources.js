// STRIP SOURCES — which version of a stem a strip plays (Bill 2026-12-07: "move the MPL button to a checkbox and add the
// LogicPro and LALAL.AI check box to select the file(s)/sequences being played back; I want to see if they line up and if
// the stems are qualitatively different").
//
// Under the M and S buttons of each of the six strips: three checkboxes, Logic, LALAL and MPL.
//   Logic / LALAL  the stem made by that stemmer. One of the two is the stem in use (stems_from.json); the other is the
//                  other stemmer's version of the same stem, kept beside it as extra_logic_<stem>.m4a /
//                  extra_lalal_<stem>.m4a by `adopt.py --bank` and loaded by lalal-bank.js (which also keeps it in step
//                  with the Drums strip). A box is greyed when the song has no such stem.
//   MPL            this song's MPL part for the strip, as the old MPL button did (mpl-drums.js still does the work; its
//                  button is hidden and this box drives it).
// Ticked sources play AT ONCE, summed ahead of the strip's fader, so the strip's fader, M, S, tone and routing act on
// whatever is ticked. Nothing ticked = the strip is silent. MPL ticked with no stem ticked = the MPL in place of the stem
// (the old MPL button); MPL with a stem ticked = both (the old MPL+). Ticks belong to the song up: every song starts with
// the stem in use ticked and the rest off. The visualizer draws the ticked sources (see visualizer.js, stripSources.ticks).
//
// How it plugs in: the stem's MediaElementSource is re-pointed through a gate (gain 0 or 1) into the strip's mediaMute,
// and the other stemmer's source (lalal-bank.js, lalalBank.src) goes through a second gate into the same node. The LOOPER
// replaces mediaMute's audio with the stem buffers it plays, so while it runs it plays the stem in use, ticks or not.
(function () {
  const CHS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
  const SET_LABEL = { logic: 'Logic', lalal: 'LALAL' };
  const state = { folder: null, ready: false, primary: {}, ticks: {}, saved: {}, last: {}, cur: {}, peaksFor: {} };
  const gate = { prim: {}, alt: {} };                     // GainNodes: by strip / by extra name
  const want = {};                                        // the gain last asked of each gate

  const folderNow = () => (typeof currentSong !== 'undefined' && currentSong && currentSong.type === 'stems' && currentSong.folderName) || null;
  const mplBtn = (ch) => (ch === 'drums' ? document.getElementById('mpl-drums-strip') : document.querySelector('.mpl-part-btn[data-mpl-part="' + ch + '"]'));
  const mplMode = (ch) => (typeof mplStripMode === 'function' ? mplStripMode(ch) : 'off');
  const stemTicked = (ch) => { const t = state.ticks[ch]; return !!t && (t.logic || t.lalal); };

  // the other stemmer's version of a stem, once lalal-bank.js has it loaded
  function altOf(ch) {
    const b = window.lalalBank; if (!b) return null;
    const s = b.state(); if (!s || s.folder !== state.folder) return null;
    const n = (s.extras || []).find(x => x === 'logic_' + ch || x === 'lalal_' + ch);
    if (!n) return null;
    const set = n.split('_')[0];
    return set === state.primary[ch] ? null : { name: n, set };
  }

  // ---- the song up: which stemmer made each stem -------------------------------------------------------------------
  function newSong(f) {
    state.folder = f; state.ready = false; state.primary = {}; state.ticks = {}; state.saved = {}; state.last = {}; state.cur = {}; state.peaksFor = {};
    if (typeof window.vizClearAltPeaks === 'function') window.vizClearAltPeaks();
    if (!f) return;
    fetch('/api/audio/stems/' + encodeURIComponent(f) + '/stems_from.json', { cache: 'no-store' })
      .then(r => (r.ok && /json/.test(r.headers.get('content-type') || '') ? r.json() : null)).catch(() => null)
      .then(j => {
        if (state.folder !== f) return;
        const m = (j && (j.stems || j)) || {};
        for (const ch of CHS) {
          state.primary[ch] = /^lalal/.test(String(m[ch] || '')) ? 'lalal' : 'logic';
          state.ticks[ch] = { logic: state.primary[ch] === 'logic', lalal: state.primary[ch] === 'lalal' };
        }
        state.ready = true;
      });
  }

  // ---- the audio: a gate on each source, ahead of the strip's fader ------------------------------------------------
  function wire() {
    const sn = window.stripNodes, ac = window.audioCtx;
    if (!sn || !ac) return;
    for (const ch of CHS) {
      const n = sn[ch]; if (!n || !n.source || !n.mediaMute) continue;
      if (!gate.prim[ch]) {
        const g = ac.createGain();
        g.gain.value = state.ready && state.ticks[ch] ? (state.ticks[ch][state.primary[ch]] ? 1 : 0) : 1;
        try { n.source.disconnect(n.mediaMute); } catch (e) {}
        n.source.connect(g); g.connect(n.mediaMute);
        gate.prim[ch] = g; want['p:' + ch] = g.gain.value;
      }
      const a = altOf(ch);
      if (a && !gate.alt[a.name]) {
        const src = window.lalalBank && window.lalalBank.src(a.name);
        if (src) {
          const g = ac.createGain(); g.gain.value = 0;
          src.connect(g); g.connect(n.mediaMute);
          gate.alt[a.name] = g; want['a:' + a.name] = 0;
        }
      }
    }
  }
  function setGate(g, key, v) {
    if (!g || want[key] === v) return;
    want[key] = v;
    try { g.gain.setTargetAtTime(v, window.audioCtx.currentTime, 0.008); } catch (e) { g.gain.value = v; }
  }
  function apply() {
    for (const ch of CHS) {
      const t = state.ticks[ch], a = altOf(ch);
      if (gate.prim[ch] && state.ready && t) setGate(gate.prim[ch], 'p:' + ch, t[state.primary[ch]] ? 1 : 0);
      for (const name of Object.keys(gate.alt)) {
        if (!name.endsWith('_' + ch)) continue;
        setGate(gate.alt[name], 'a:' + name, a && a.name === name && t && t[a.set] ? 1 : 0);   // a stale gate from another song stays shut
      }
    }
  }

  // ---- the boxes ---------------------------------------------------------------------------------------------------
  function build() {
    for (const ch of CHS) {
      const st = document.querySelector('.channel-strip.' + ch + '-strip');
      const cb = st && st.querySelector(':scope > .channel-buttons');       // app.js moves M / S out of the fader box under the routing buttons
      if (!cb || st.querySelector(':scope > .ss-row')) continue;
      const row = document.createElement('div');
      row.className = 'ss-row'; row.dataset.ss = ch; row.style.display = 'none';
      row.innerHTML = ['logic', 'lalal', 'mpl'].map(s =>
        '<label class="ss-box ss-' + s + '" data-set="' + s + '"><input type="checkbox"><span>' + (SET_LABEL[s] || 'MPL') + '</span></label>').join('');
      cb.insertAdjacentElement('afterend', row);
    }
  }
  function onChange(e) {
    const box = e.target.closest && e.target.closest('.ss-box'); if (!box) return;
    const row = box.closest('.ss-row'), ch = row.dataset.ss, set = box.dataset.set, on = e.target.checked;
    if (set === 'mpl') {
      const stems = stemTicked(ch);
      if (ch === 'drums') { if (on) mplDrumsStripOn(stems); else mplDrumsStripOff(); }
      else if (on) mplPartOn(ch, stems); else mplPartOff(ch);
    } else {
      if (!state.ticks[ch]) return;
      state.ticks[ch][set] = on;
      if (mplMode(ch) !== 'off') { const stems = stemTicked(ch); if (ch === 'drums') mplDrumsStripOn(stems); else mplPartOn(ch, stems); }   // replace <-> both
    }
    sync(); apply();
  }

  // Everything the boxes show comes from state: the MPL box from mpl-drums.js, the stem boxes from the ticks.
  function sync() {
    build();
    for (const ch of CHS) {
      const row = document.querySelector('.ss-row[data-ss="' + ch + '"]'); if (!row) continue;
      const show = !!state.folder && state.ready;
      row.style.display = show ? '' : 'none';
      if (!show) { state.cur[ch] = null; continue; }
      const t = state.ticks[ch], a = altOf(ch), mode = mplMode(ch), last = state.last[ch] || 'off';
      // an MPL in place of the stem takes the stem's ticks away, and gives them back when the MPL goes
      if (mode === 'replace' && last !== 'replace') { state.saved[ch] = Object.assign({}, t); t.logic = t.lalal = false; }
      else if (mode !== 'replace' && last === 'replace' && !stemTicked(ch)) {          // back from the MPL alone: the ticks it took, or the stem in use
        const sv = state.saved[ch];
        Object.assign(t, sv && (sv.logic || sv.lalal) ? sv : { [state.primary[ch]]: true });
      }
      if (mode === 'both' && !stemTicked(ch)) t[state.primary[ch]] = true;
      state.last[ch] = mode;
      for (const s of ['logic', 'lalal']) {
        const box = row.querySelector('.ss-' + s), inp = box.querySelector('input');
        const have = s === state.primary[ch] || (a && a.set === s);
        if (!have) t[s] = false;
        inp.checked = !!t[s]; inp.disabled = !have; box.classList.toggle('off', !have);
        box.title = !have
          ? 'This song has no ' + SET_LABEL[s] + ' ' + ch + ' stem on file here. To add it beside the stem in use: python3 stemmers/adopt.py "<song folder>" --bank (needs that stemmer\'s set in STEMMERS/).'
          : 'Play the ' + SET_LABEL[s] + ' ' + ch + ' stem' + (s === state.primary[ch] ? ' (the one in use).' : ' (the other stemmer\'s version, in step with the song).') +
            ' Tick more than one to hear them together; nothing ticked is silent.';
      }
      const mb = mplBtn(ch), mbox = row.querySelector('.ss-mpl'), minp = mbox.querySelector('input');
      mbox.classList.toggle('none', !mb || mb.classList.contains('none'));
      minp.checked = mode !== 'off';
      minp.disabled = !!mb && mb.classList.contains('disabled') && mode === 'off';
      mbox.classList.toggle('off', minp.disabled);
      mbox.querySelector('span').textContent = (mb && mb.textContent.trim()) || 'MPL';
      mbox.title = mb ? mb.title : '';
      state.cur[ch] = { primary: !!t[state.primary[ch]], alt: !!(a && t[a.set]), primarySet: state.primary[ch], altSet: a ? a.set : null };
      // the visualizer needs the other stemmer's waveform once
      if (a && !state.peaksFor[ch] && window.lalalBank && typeof window.vizSetAltPeaks === 'function') {
        const el = window.lalalBank.el(a.name);
        if (el && el.src) { state.peaksFor[ch] = a.name; window.vizSetAltPeaks(ch, el.src, state.folder); }
      }
    }
  }

  function tick() {
    const f = folderNow();
    if (f !== state.folder) newSong(f);
    sync(); wire(); apply();
  }

  document.addEventListener('change', onChange);
  const css = document.createElement('style');
  css.textContent =
    '.ss-row{display:flex;flex-wrap:wrap;justify-content:center;gap:3px 9px;margin:7px 0 2px;font-size:10.5px;font-weight:800;letter-spacing:.2px;color:var(--text-dim,#667)}' +
    '.ss-box{display:inline-flex;align-items:center;gap:3px;cursor:pointer;white-space:nowrap;user-select:none;-webkit-user-select:none}' +
    '.ss-box input{margin:0;width:13px;height:13px;cursor:pointer}' +
    '.ss-box.off{opacity:.38}.ss-box.off,.ss-box.off input{cursor:not-allowed}.ss-box.none{display:none}' +
    '.ss-logic input{accent-color:#2e86c1}.ss-lalal input{accent-color:#d9822b}.ss-mpl input{accent-color:#37b26c}' +
    '.channel-strip .channel-buttons>.mpl-part-btn,#mpl-drums-strip{display:none!important}';
  document.head.appendChild(css);

  // for the visualizer: what the strip plays, as of the last look (a small object, not rebuilt per frame)
  window.stripSources = {
    ticks: (ch) => state.cur[ch] || null,
    state: () => ({ folder: state.folder, ready: state.ready, primary: Object.assign({}, state.primary), ticks: JSON.parse(JSON.stringify(state.ticks)) }),
    gates: () => ({ prim: gate.prim, alt: gate.alt }),
  };
  setInterval(() => { try { tick(); } catch (e) { console.warn('[strip-sources]', e); } }, 100);
})();
