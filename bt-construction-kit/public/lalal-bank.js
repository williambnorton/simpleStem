// LALAL.AI STEMS — the lower bank of faders for a song whose stems are LALAL.AI's (Bill 2026-12-04: "the UI when
// displaying the LALAL.AI stems should use the LALAL.AI stem names embedded in the file names on the lower bank of faders,
// so even though LALAL has other stems like percussion it does not have hi-hat").
//
// LALAL.AI splits a song into vocals, drum, bass, piano, guitar, electric_guitar, acoustic_guitar, synthesizer, strings
// and wind. The six on the top bank are vocals, drums, bass, guitar, piano and other; the rest of what it found are the
// "extras", kept beside the six as extra_<name>.m4a (stemmers/adopt.py copies them and writes lalal_bank.json:
// { stemmer, kit, extras:[name...] }). This row has one strip per extra, titled with the name from the file name, and
// takes the place of the Logic drum-kit row when the song's drum stem is LALAL's (kit:false): LALAL has no kick, snare,
// toms, hi-hat or cymbals, so those faders are not shown for it.
//
// A strip: fader (80% = the stem as it is), M, the amp buttons L R V D B G P O, and a level fill. The extras overlap
// the six (the synthesizer is also in Other, an electric guitar in Guitar), so every fader starts at 0%: raise one to hear it
// and lower the stem it comes from. They follow the Drums strip's transport, as the kit pieces do. No S, no tone dial and
// no LOOPER join yet.
(function () {
  const UNITY = 0.8, PRESETS = [100, 75, 50, 10, 5];
  const OUTS = { L: 0, R: 1, V: 10, D: 11, B: 12, G: 13, P: 14, O: 15 };
  const RGB = ['26, 188, 156', '52, 152, 219', '155, 89, 182', '241, 196, 15', '230, 126, 34', '231, 76, 60'];
  const st = { vol: {}, mute: {}, routes: {}, boost: {}, label: {} };      // by extra name: this song's settings. SAVE keeps them with the song (song-mix.js: snapshot, put); another song starts from put()
  const save = () => {};                                                    // nothing is kept in the browser any more: the song is what keeps them (Bill 2026-12-11)
  const vol = (n) => (typeof st.vol[n] === 'number' ? st.vol[n] : 0);
  const routes = (n) => (Array.isArray(st.routes[n]) ? st.routes[n] : ['L', 'R']);
  const label = (n) => n.replace(/_/g, ' ');
  const labelOf = (n) => (st.label && st.label[n]) || label(n);                // the song's own name for the strip, else the stem's
  const isAlt = (n) => /^(logic|lalal)_(vocals|drums|bass|guitar|piano|other)$/.test(n);       // the other stemmer's version of one of the six

  const solo = {};                  // by extra name; not kept across songs
  const info = {};                  // folder -> { kit, extras } | 'none' | 'asking'
  let folder = null, extras = [], greyed = [], dropped = [], els = {}, nodes = null, probe = null, lvlBuf = null, nudge = {};

  // Asked by kit-drums.js before it loads a song's pieces: false until the answer is in, and false for a LALAL drum stem.
  function ask(f) {
    if (!f) return;
    if (info[f]) return;
    info[f] = 'asking';
    fetch('/api/audio/stems/' + encodeURIComponent(f) + '/lalal_bank.json', { cache: 'no-store' })
      .then(r => (r.ok && /json/.test(r.headers.get('content-type') || '') ? r.json() : null))
      .then(j => { info[f] = j && Array.isArray(j.extras) ? { kit: j.kit !== false, extras: j.extras.filter(n => /^[a-z0-9_]+$/.test(n)), levels: (j.levels && typeof j.levels === 'object') ? j.levels : {}, lalal: !!j.lalal } : 'none'; })
      .catch(() => { setTimeout(() => { delete info[f]; }, 3000); });
  }
  // Bill 2026-12-11: the row holds six faders, the six stems with the strongest signal; a stem with no signal is greyed, and
  // is replaced when there are more stems with signal than faders. A level (mean dB of the whole song) comes from lalal_bank.json;
  // a stem with no level on file counts as present.
  const SLOTS = 6, PRESENT_DB = -50, EXTRA_NAMES = ['synthesizer', 'strings', 'wind', 'electric_guitar', 'acoustic_guitar'];
  function plan(i) {
    const slots = Object.keys(i.levels).length ? SLOTS : Infinity;      // a bank file written before levels were kept shows every stem, as before
    const lv = (n) => (typeof i.levels[n] === 'number' ? i.levels[n] : 0);
    const have = i.extras.slice().sort((a, b) => lv(b) - lv(a));
    const play = have.filter(n => lv(n) >= PRESENT_DB).slice(0, slots);
    const seen = new Set(have);
    const quiet = have.filter(n => lv(n) < PRESENT_DB).concat(i.lalal ? EXTRA_NAMES.filter(n => !seen.has(n)) : []);   // on file but silent, or asked of LALAL.AI and not found
    return { play, grey: quiet.slice(0, Math.max(0, slots - play.length)), dropped: have.filter(n => lv(n) >= PRESENT_DB).slice(slots) };
  }
  function kitAllowed(f) {
    ask(f);
    const i = info[f];
    return i === 'none' || (!!i && i !== 'asking' && i.kit);
  }

  function unload() {
    for (const n of Object.keys(els)) { try { els[n].pause(); URL.revokeObjectURL(els[n].src); els[n].removeAttribute('src'); els[n].load(); } catch (e) {} }
    for (const n of Object.keys(solo)) delete solo[n];
    extras = []; greyed = []; dropped = []; folder = null; probe = null; paint();
  }
  function load(f, names, grey, drop) {
    probe = f;
    const base = '/api/audio/stems/' + encodeURIComponent(f) + '/extra_';
    Promise.all(names.map(n => fetch(base + n + '.m4a').then(r => { if (!r.ok) throw new Error(n + ' ' + r.status); return r.blob(); }))).then(blobs => {
      if (probe !== f) return;
      folder = f; extras = names.slice(); greyed = (grey || []).slice(); dropped = (drop || []).slice();
      names.forEach((n, i) => {
        const el = els[n] || (els[n] = new Audio()); el.preload = 'auto';
        el.src = URL.createObjectURL(blobs[i]); el.load();
      });
      build(); apply(); paint();
    }).catch(e => { console.warn('[lalal-bank] extras not loaded:', e && e.message); });
  }

  function wire() {
    for (const n of extras) {
      if (nodes && nodes[n]) continue;
      nodes = nodes || {};
      const src = audioCtx.createMediaElementSource(els[n]);
      const fader = audioCtx.createGain(), split = audioCtx.createChannelSplitter(2), mono = audioCtx.createGain();
      mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'speakers';
      src.connect(fader); fader.connect(split); fader.connect(mono);
      const meter = audioCtx.createAnalyser(); meter.fftSize = 1024; meter.smoothingTimeConstant = 0; src.connect(meter);
      nodes[n] = { fader, split, mono, meter, src };
    }
    apply(); for (const n of extras) route(n);
  }
  function apply() {
    if (!nodes) return;
    const stemSolo = (typeof mixerState !== 'undefined' && Object.values(mixerState.soloed).some(Boolean))
      || (typeof kitSoloing === 'function' && kitSoloing());        // a soloed kit piece is a solo too (bug 5, 2026-12-16)
    const anySolo = extras.some(n => solo[n]);
    for (const n of extras) if (nodes[n]) {
      const off = st.mute[n] || ((anySolo || stemSolo) && !solo[n]);     // a solo anywhere silences what is not soloed
      nodes[n].fader.gain.value = off ? 0 : vol(n) / UNITY * Math.pow(10, (st.boost[n] || 0) / 20);
    }
  }
  function route(n) {
    const o = nodes && nodes[n]; if (!o) return;
    try { o.split.disconnect(); } catch (e) {}
    try { o.mono.disconnect(); } catch (e) {}
    let outs = routes(n).filter(k => k in OUTS && OUTS[k] < outputChannelCount);
    if (!outs.length && routes(n).length) outs = ['L', 'R'];
    for (const k of outs) {
      if (k === 'L') o.split.connect(masterMerger, 0, 0);
      else if (k === 'R') o.split.connect(masterMerger, 1, 1);
      else o.mono.connect(masterMerger, 0, OUTS[k]);
    }
  }

  function build() {
    const host = document.querySelector('.faders-container'); if (!host) return;
    let panel = document.getElementById('lalal-panel');
    if (!panel) {
      panel = document.createElement('div'); panel.id = 'lalal-panel'; panel.className = 'kit-panel on'; panel.style.display = 'none';
      host.insertAdjacentElement('afterend', panel);
      panel.addEventListener('click', onClick);
      panel.addEventListener('input', onInput);
      panel.addEventListener('dblclick', onRename);
      panel.addEventListener('change', (e) => { const f = e.target.closest('.lb-fader'); if (f) rec(f.closest('.kit-strip').dataset.lb, false); });
    }
    const out = (n, k) => `<button class="pos-btn pos-${k} kit-out" data-out="${k}" title="${label(n)} → ${k === 'L' ? 'left main' : k === 'R' ? 'right main' : 'amp ' + k}">${k}</button>`;
    const boost = (n, db) => `<button type="button" class="boost-btn boost-${db} lb-boost${db >= 20 ? ' boost-extreme' : ''}" data-db="${db}" title="${db >= 20
      ? `Boost ${label(n)} by +${db} dB (~${db === 20 ? '10x' : '316x'} gain). DIAGNOSTIC: it will clip real signal. Use it to hear faint bleed.`
      : `Boost ${label(n)} by +${db} dB. Click again to switch it off; one boost at a time.`}">+${db}</button>`;
    panel.innerHTML = `
      <div class="kit-head">
        <span class="kit-title">${extras.some(isAlt) ? 'EXTRA STEMS' : 'LALAL.AI STEMS'}</span>
        <span class="kit-status">Stems LALAL.AI found beside the six, named as in their files${extras.some(isAlt) ? ', and the same stem from the other stemmer (logic vocals, lalal guitar ...)' : ''}. They overlap the six (the synthesizer is also in Other), so they start at 0%: raise one to hear it, lower the stem it comes from. LALAL.AI has no kick, snare, toms, hi-hat or cymbals. The row shows the strongest six; a greyed strip has no signal in this song${dropped.length ? '; not shown, weaker: ' + dropped.map(label).join(', ') : ''}.</span>
      </div>
      <div class="kit-strips">${extras.map((n, i) => `
        <div class="kit-strip" data-lb="${n}">
          <div class="strip-level-fill" style="--lvl-rgb: ${RGB[i % RGB.length]};"></div>
          <div class="pos-top-row">${out(n, 'V')}</div>
          <div class="pos-middle-row">
            <div class="pos-side-left">${out(n, 'O')}${out(n, 'L')}${out(n, 'G')}</div>
            <div class="fader-container">
              <div class="channel-header"><span class="channel-name" title="Double-click to rename this strip for this song. SAVE keeps the name with the song; an empty name puts &quot;${label(n)}&quot; back.">${labelOf(n)}</span></div>
              <div class="fader-track has-presets">
                <input type="range" class="vertical-slider lb-fader" min="0" max="1" step="0.01" title="${label(n)} level — 80% is the stem as LALAL.AI made it">
                <div class="fader-presets">${PRESETS.map(v => `<button type="button" class="fader-preset" data-pct="${v}" title="Set ${label(n)} to ${v}%">${v}</button>`).join('')}</div>
              </div>
              <div class="fader-value"></div>
            </div>
            <div class="pos-side-right">${out(n, 'P')}${out(n, 'R')}${out(n, 'B')}</div>
          </div>
          <div class="pos-bottom-row">${boost(n, 5)}${boost(n, 10)}${out(n, 'D')}${boost(n, 20)}${boost(n, 50)}</div>
          <div class="channel-buttons"><button class="mute-btn lb-mute" title="Mute ${label(n)}.">M</button><button class="solo-btn lb-solo" title="Solo ${label(n)}: everything that is not soloed goes silent, the six stems too.">S</button></div>
        </div>`).join('')}${greyed.map(n => `
        <div class="kit-strip lb-grey" style="opacity:.35;pointer-events:none;" title="${label(n)}: no signal in this song">
          <div class="fader-container"><div class="channel-header"><span class="channel-name">${label(n)}</span></div><div class="fader-value">no signal</div></div>
        </div>`).join('')}
      </div>`;
  }
  function onClick(e) {
    const b = e.target.closest('button'); if (!b) return;
    const strip = b.closest('.kit-strip'), n = strip && strip.dataset.lb; if (!n) return;
    if (b.classList.contains('kit-out')) {
      const k = b.dataset.out, r = routes(n); st.routes[n] = r.includes(k) ? r.filter(x => x !== k) : r.concat(k); route(n);
    } else if (b.classList.contains('fader-preset')) { st.vol[n] = +b.dataset.pct / 100; apply(); rec(n, false); }
    else if (b.classList.contains('lb-mute')) { st.mute[n] = !st.mute[n]; apply(); rec(n, true); }
    else if (b.classList.contains('lb-solo')) { solo[n] = !solo[n]; apply(); try { applyMixerVolumes(); updateClearAllSolosBtn(); } catch (e) {} }
    else if (b.classList.contains('lb-boost')) { const db = +b.dataset.db; st.boost[n] = st.boost[n] === db ? 0 : db; apply(); }
    else return;
    save(); paint();
  }
  function onRename(e) {
    const el = e.target.closest('.channel-name'), strip = el && el.closest('.kit-strip[data-lb]'), n = strip && strip.dataset.lb;
    if (!n || el.querySelector('input')) return;
    const inp = document.createElement('input');
    inp.type = 'text'; inp.maxLength = 12; inp.value = st.label[n] || ''; inp.placeholder = label(n); inp.className = 'channel-name-edit';
    let done = false;
    const end = (keep) => { if (done) return; done = true; const v = inp.value.trim().slice(0, 12); inp.remove(); if (keep) { if (v && v !== label(n)) st.label[n] = v; else delete st.label[n]; } paint(); };
    inp.addEventListener('keydown', (k) => { k.stopPropagation(); if (k.key === 'Enter') end(true); else if (k.key === 'Escape') end(false); });
    inp.addEventListener('blur', () => end(true));
    el.textContent = ''; el.appendChild(inp); inp.focus(); inp.select();
  }
  function onInput(e) {
    const f = e.target.closest('.lb-fader'); if (!f) return;
    st.vol[f.closest('.kit-strip').dataset.lb] = parseFloat(f.value); apply(); save(); paint();
  }
  function paint() {
    const panel = document.getElementById('lalal-panel'); if (!panel) return;
    panel.style.display = extras.length && folder ? '' : 'none';
    const stereo = typeof outputChannelCount !== 'undefined' && outputChannelCount <= 2;
    for (const strip of panel.querySelectorAll('.kit-strip[data-lb]')) {
      const n = strip.dataset.lb, v = vol(n), pct = Math.round(v * 100), r = routes(n);
      for (const b of strip.querySelectorAll('.kit-out')) { b.classList.toggle('active', r.includes(b.dataset.out)); b.disabled = stereo && OUTS[b.dataset.out] > 1; }
      const nm = strip.querySelector('.channel-name');
      if (nm && !nm.querySelector('input') && nm.textContent !== labelOf(n)) nm.textContent = labelOf(n);
      const f = strip.querySelector('.lb-fader');
      if (document.activeElement !== f || Math.abs(parseFloat(f.value) - v) > 0.004) f.value = v;
      strip.querySelector('.fader-value').textContent = pct + '%';
      for (const b of strip.querySelectorAll('.fader-preset')) b.classList.toggle('active', +b.dataset.pct === pct);
      strip.querySelector('.lb-mute').classList.toggle('active', !!st.mute[n]);
      strip.querySelector('.lb-solo').classList.toggle('active', !!solo[n]);
      for (const b of strip.querySelectorAll('.lb-boost')) b.classList.toggle('latched', st.boost[n] === +b.dataset.db);
    }
  }

  // the extras go where the Drums strip's element goes
  function tick() {
    const want = (typeof currentSong !== 'undefined' && currentSong && currentSong.type === 'stems' && currentSong.folderName) || null;
    if (want !== folder && want !== probe) {
      if (folder || probe) unload();
      if (want) {
        ask(want);
        const i = info[want];
        if (i && i !== 'asking' && i !== 'none' && i.extras.length) { const p = plan(i); if (p.play.length) load(want, p.play, p.grey, p.dropped); else probe = want; } else if (i === 'none') probe = want;
      }
    }
    if (!folder || !extras.length) return;
    if (nodes) apply();                                     // a stem's solo or unsolo changes what the extras do
    if (!nodes || extras.some(n => !nodes[n])) {
      if (typeof audioCtx === 'undefined' || !audioCtx || typeof masterMerger === 'undefined' || !masterMerger) return;
      wire();
    }
    const d = audioElements.drums;
    const playing = audioHasSrc(d) && !d.paused && !d.ended, t = d.currentTime, rate = d.playbackRate;
    for (const n of extras) {
      const el = els[n];
      if (el.preservesPitch !== d.preservesPitch) el.preservesPitch = d.preservesPitch;
      if (el.readyState < 1) continue;
      const ahead = el.currentTime - t, off = Math.abs(ahead); let r = rate;
      if (!playing) { if (!el.paused) el.pause(); if (off > 0.02 && !el.seeking) el.currentTime = t; nudge[n] = false; }
      else if (el.paused) { el.currentTime = t; el.play().catch(() => {}); }
      else if (off > 0.25) { if (!el.seeking) el.currentTime = t; nudge[n] = false; }
      else { if (off > 0.005) nudge[n] = true; else if (off < 0.0015) nudge[n] = false; if (nudge[n]) r = rate * (ahead > 0 ? 0.97 : 1.03); }
      if (el.playbackRate !== r) el.playbackRate = r;
    }
  }
  const hold = {}; let lastT = 0;
  function levels(now) {
    requestAnimationFrame(levels);
    if (now - lastT < 33) return; lastT = now;
    const panel = document.getElementById('lalal-panel');
    if (!panel || !panel.offsetParent || !nodes) return;
    for (const n of extras) {
      if (!nodes[n]) continue;
      const m = nodes[n].meter; let lvl = 0;
      if (!els[n].paused) {
        if (!lvlBuf || lvlBuf.length !== m.fftSize) lvlBuf = new Float32Array(m.fftSize);
        m.getFloatTimeDomainData(lvlBuf);
        let sum = 0; for (let i = 0; i < lvlBuf.length; i++) sum += lvlBuf[i] * lvlBuf[i];
        const rms = Math.sqrt(sum / lvlBuf.length), db = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
        lvl = Math.min(1, Math.max(0, (db + 50) / 44));
      }
      const prev = hold[n] || 0, v = lvl >= prev ? lvl : prev * 0.85 + lvl * 0.15; hold[n] = v;
      const fill = panel.querySelector(`.kit-strip[data-lb="${n}"] > .strip-level-fill`);
      if (fill) fill.style.height = (v * 100).toFixed(1) + '%';
    }
  }

  // What SAVE keeps with the song (song-mix.js): by extra name, the strips that are not as a new song has them.
  const soloOf = (n) => typeof solo === 'object' && !!solo[n];
  function snapshot() {
    const names = new Set([].concat(Object.keys(st.vol), Object.keys(st.mute), Object.keys(st.routes), Object.keys(st.boost || {}), Object.keys(st.label || {}), typeof solo === 'object' ? Object.keys(solo) : []));
    const out = {};
    for (const n of [...names].sort()) {
      const x = { vol: vol(n), mute: !!st.mute[n], solo: soloOf(n), boost: (st.boost && st.boost[n]) || 0, routes: routes(n).slice().sort(), label: (st.label && st.label[n]) || '' };
      if (x.vol || x.mute || x.solo || x.boost || x.label || x.routes.join('') !== 'LR') out[n] = x;
    }
    return out;
  }
  // A song has loaded (or the LOOPER put the strips back): the strips are what its mix says; nothing there = a new song's start (0%, no M, no S, speakers L and R).
  function put(obj) {
    st.vol = {}; st.mute = {}; st.routes = {}; st.boost = {}; st.label = {};
    if (typeof solo === 'object') for (const k of Object.keys(solo)) delete solo[k];
    for (const [n, x] of Object.entries(obj || {})) {
      if (!/^[a-z0-9_]+$/.test(n) || !x || typeof x !== 'object') continue;
      st.vol[n] = typeof x.vol === 'number' ? Math.max(0, Math.min(1, x.vol)) : 0;
      st.mute[n] = !!x.mute; st.boost[n] = +x.boost || 0;
      st.routes[n] = Array.isArray(x.routes) ? x.routes.filter(k => k in OUTS) : ['L', 'R'];
      if (x.label) st.label[n] = String(x.label).slice(0, 12);
      if (x.solo && typeof solo === 'object') solo[n] = true;
    }
    if (folder && extras.length) build();
    apply(); for (const n of extras) route(n); paint();
  }
  const soloing = () => !!folder && extras.some(n => solo[n]);
  const muted = () => !!folder && extras.some(n => st.mute[n]);
  const clearSolos = () => { const had = soloing(); for (const n of Object.keys(solo)) solo[n] = false; if (had) { apply(); paint(); } return had; };
  const clearMutes = () => { const had = muted(); for (const n of Object.keys(st.mute)) st.mute[n] = false; if (had) { apply(); save(); paint(); } return had; };
  // THE TIMELINE (Bill 2026-12-11: "all faders should be the same"): an extras strip's fader and M ride the song's timeline as the
  // six stems do (INIT, fade events, mute; app.js applyFadeToStem asks this adapter). Its id there is extra_<name>. Level 0 is mute, 10 is 100%.
  const lvlOf = (n) => (st.mute[n] ? 0 : Math.max(0, Math.min(10, Math.round(vol(n) * 100) / 10)));
  function rec(n, fromMute) {
    if (typeof recordFadeEvent !== 'function' || typeof automationCurrentBase === 'undefined' || !automationCurrentBase) return;
    if (fromMute && !st.mute[n] && !vol(n)) return;           // a strip at 0% has nothing to unmute
    recordFadeEvent('extra_' + n, st.mute[n] ? 0 : fromMute ? Math.max(1, Math.min(10, Math.round(vol(n) * 10))) : lvlOf(n));
  }
  window.faderAdapters = window.faderAdapters || {};
  window.faderAdapters.extras = {
    has: (id) => /^extra_[a-z0-9_]+$/.test(id),
    letter: (id) => { const t = labelOf(id.slice(6)).slice(0, 2); return t.charAt(0).toUpperCase() + t.slice(1); },
    levels: () => { const o = {}; if (folder) for (const n of extras) if (vol(n) > 0 || st.mute[n]) o['extra_' + n] = lvlOf(n); return o; },      // a strip at 0% is left out: INIT would only mute it
    apply: (id, level) => {
      const n = id.slice(6); level = Math.max(0, Math.min(10, Math.round(level * 10) / 10));
      st.mute[n] = level === 0; if (level > 0) st.vol[n] = level / 10;
      apply(); paint();
    },
  };
  window.lalalBank = { snapshot, put, src: (n) => (nodes && nodes[n] ? nodes[n].src : null), gain: (n) => (nodes && nodes[n] ? nodes[n].fader.gain.value : null), soloing, muted, clearSolos, clearMutes, kitAllowed, el: (n) => els[n], state: () => ({ folder, extras: extras.slice(), greyed: greyed.slice(), dropped: dropped.slice(), vol: Object.assign({}, st.vol), info: info[folder] || null }), set: (n, v) => { st.vol[n] = v; apply(); paint(); } };
  requestAnimationFrame(levels);
  setInterval(() => { try { tick(); } catch (e) { console.warn('[lalal-bank]', e); } }, 100);
})();
