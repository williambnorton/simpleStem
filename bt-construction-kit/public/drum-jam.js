/* drum-jam.js — DRUMJAM (Bill 2026-12-01): "I want to be able to create a drum track by clicking on hierarchy
   elements - straight or blues swing and tempo should be enough to start. Let's add a DrumJam panel to allow user
   to click and get basic drum tracks with sliders and buttons to adjust for the song. Make it easy to add a second
   and third drum sequence with fills between." His choices: it replaces the Drum Designer; a click switches
   sequences; the sound is Logic or built-in, with a switch.
     It has its own Start / Stop and tempo: no song, no transport, no MPL file is needed.
     A click on a beat in the hierarchy (feel, then beat) sets the chosen sequence and starts the drums.
     Sliders and buttons adjust that sequence: Busy, Swing, which cymbal keeps time and how fast.
     Up to three sequences. A click on another one plays the fill to the end of the bar and the new sequence
     starts on the next downbeat, with a crash. "Fill now" does the same and stays on the sequence.
     Sound: Logic (notes on MIDI channel 10 through the IAC bus, as the MPL drums go) or built-in drum sounds
     made in the browser, which go where the Drums strip is routed.
   The beats are the ones of drum-feel.js (feelSteps); nothing here is random.
   THE WINDOW: the DrumJam button opens a browser window with the MPL Player on the left (when the song has an
   MPL) and DrumJam on the right; closing it puts the MPL Player back in the page. The code keeps running in the
   Performer page, so that page stays open. If the browser refuses the window, DrumJam opens over the page. */
(function () {
  if (typeof document === 'undefined') return;
  /* THE HIERARCHY: feel → beat. beat = the row of FEEL_BEATS; cym and swing = [kind, how far out] on the
     CYMBAL and SWING wheels of drum-feel.js: what a click on the beat sets, before the sliders move them. */
  const TREE = [
    { feel: 'Straight', beats: [
      { name: 'Backbeat', beat: 0, cym: [0, 0.5], swing: [0, 0], says: 'kick on 1 and 3, snare on 2 and 4' },
      { name: 'Four on the floor', beat: 1, cym: [1, 0.5], swing: [0, 0], says: 'kick on every beat, open hat on the off-beats' },
      { name: 'Half-time', beat: 2, cym: [0, 0.5], swing: [0, 0], says: 'one snare a bar, on 3' },
      { name: 'Driving 8ths', beat: 7, cym: [0, 0.5], swing: [0, 0], says: 'kick on every eighth, snare on 2 and 4' },
      { name: 'Double kick', beat: 8, cym: [0, 0.5], swing: [0, 0], says: 'two kicks on 1 and two on 3, snare on 2 and 4' },
      { name: 'Off-beat kick', beat: 9, cym: [0, 0.5], swing: [0, 0], says: 'kick on 1, then on the "and" of 2 and of 3' },
      { name: 'Kick only', beat: 6, cym: [0, 0.5], swing: [0, 0], says: 'kick on 1 and 3, no snare; Busy to the right puts it on every beat' },
      { name: 'Snare on four', beat: 10, cym: [0, 0.5], swing: [0, 0], says: 'snare and kick on every beat' }] },
    { feel: 'Blues / swing', beats: [
      { name: 'Blues shuffle', beat: 3, cym: [2, 0.5], swing: [0, 1], says: 'ride in shuffled eighths' },
      { name: 'Swing 8ths', beat: 0, cym: [0, 0.5], swing: [0, 0.65], says: 'a backbeat with the off-beat eighths late' },
      { name: 'Swing 16ths', beat: 0, cym: [0, 0.85], swing: [1, 0.7], says: 'sixteenth hats, every second one late' },
      { name: 'Slow blues (12/8)', beat: 3, cym: [2, 0.85], swing: [2, 0.6], says: 'three ride hits to the beat' }] },
    { feel: 'Dotted', beats: [
      { name: 'Dotted kick (3+3+2)', beat: 4, cym: [0, 0.5], swing: [0, 0], says: 'the kick walks in dotted eighths' }] },
    { feel: 'Train', beats: [
      { name: 'Train', beat: 5, cym: [4, 0.15], swing: [0, 0], says: 'snare on every "and"' }] },
    { feel: 'Leaning', beats: [
      { name: 'Laid back', beat: 0, cym: [0, 0.5], swing: [3, 0.7], says: 'a backbeat with the snare a little late' },
      { name: 'Pushed', beat: 0, cym: [0, 0.5], swing: [4, 0.7], says: 'a backbeat with the kick a little early' }] },
    { feel: 'Half-time', beats: [
      { name: 'Half-time, two kicks', beat: 11, cym: [0, 0.5], swing: [0, 0], says: 'kick on 1 and 2, snare on 3' },
      { name: 'One drop', beat: 12, cym: [0, 0.5], swing: [0, 0], says: 'reggae: kick and snare together on 3, nothing on 1' }] },
  ];
  const CYMS = ['Closed hat', 'Open + closed', 'Ride', 'Ride + bell', 'Pedal hat', 'Tambourine'];       // the CYMBAL wheel's kinds, in its order
  const RATES = [['quarters', 0.15], ['8ths', 0.5], ['16ths', 0.85]];
  const FILL_KINDS = ['Snare', 'Toms down', 'Toms up', 'Snare → toms', 'Stops'];                    // the FILL wheel's kinds, in its order
  const FILL_LENS = [['1 beat', 4, 0.3], ['2 beats', 8, 0.6], ['1 bar', 16, 0.9]];
  const KEY = 'performer.drumJam.v1', CH = 10, LEAD = 320;
  const seqOf = (g, b) => { const t = TREE[g].beats[b]; return { g, b, busy: 0.5, swing: t.swing[1], cymI: t.cym[0], cymR: t.cym[1] }; };
  const J = { bpm: 120, out: 'built', vol: 0.8, sel: 0, seqs: [seqOf(0, 0)], fill: { kind: 0, len: 0 } };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s && Array.isArray(s.seqs) && s.seqs.length && s.seqs.every(q => TREE[q.g] && TREE[q.g].beats[q.b])) Object.assign(J, s, { sel: 0 });
  } catch (e) {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(J)); } catch (e) {} };

  /* ── the beat ───────────────────────────────────────────────────────────────────────────── */
  /* a sequence as the feel wheels' settings; fillLen > 0 asks for a fill that long (in sixteenths) */
  const feelOf = (q, fillLen) => {
    const t = TREE[q.g].beats[q.b], fl = FILL_LENS.find(x => x[1] === fillLen);
    return { beat: { i: t.beat, r: q.busy }, cym: { i: q.cymI, r: q.cymR }, swing: { i: t.swing[0], r: q.swing },
             fill: { i: Math.max(0, J.fill.kind), r: fl && J.fill.kind >= 0 ? fl[2] : 0 } };
  };
  /* two bars of it (the second bar of a busy beat has a little more kick); with a fill, the second bar ends in it */
  const pat = new Map();
  function bars(q, fillLen) {
    const k = JSON.stringify([q, fillLen, J.fill.kind]);
    if (!pat.has(k)) { if (pat.size > 60) pat.clear(); pat.set(k, q.custom ? customSteps(q, fillLen) : feelSteps(feelOf(q, fillLen), 32)); }
    return pat.get(k);
  }
  /* A sequence can hold a pattern of the SONG GROOVES library (drum-library.js) instead of a beat of the hierarchy:
     q.custom = { name, K, S }, kick and snare in ticks of a bar (24 to the beat). The cymbal and the fill stay the sequence's own. */
  const nameOf = (q) => q.custom ? q.custom.name : TREE[q.g].beats[q.b].name;
  function customSteps(q, fillLen) {
    const F = feelOf(q, fillLen); F.beat = { i: 6, r: 0 }; F.swing = { i: 0, r: 0 };
    const st = feelSteps(F, 32), from = 32 - feelFillLen(F, 32);
    st.forEach((x, i) => { if (i < from) { x.notes.delete(36); x.notes.delete(38); } });
    const put = (ticks, note) => ticks.forEach(t => { const s = Math.round(t / 6); for (const bar of [0, 1]) { const i = bar * 16 + s % 16; if (i < from) { st[i].notes.set(note, 0); st[i].ticks = Math.round(t - s * 6); } } });
    put(q.custom.K, 36); put(q.custom.S, 38);
    return st;
  }
  /* drum-library.js: a pattern of the song library into the chosen sequence, at the song's tempo, and the drums play */
  function usePattern(p, bpm) {
    if (!el) build();
    const q = cur();
    q.custom = { name: String(p.name || 'Song groove').slice(0, 40), K: p.K.slice(0, 32).map(Number), S: p.S.slice(0, 32).map(Number) };
    if (bpm) J.bpm = Math.max(40, Math.min(240, Math.round(bpm)));
    changed('Sequence ' + (J.sel + 1) + ': ' + q.custom.name + ', from the song grooves. The cymbal and fill buttons still apply; a click on a beat goes back to the hierarchy.');
    if (!E.on) start();
  }

  /* ── the clock ──────────────────────────────────────────────────────────────────────────── */
  const E = { on: false, gen: 0, tag: '', T: 0, bar: 0, step: 0, seq: 0, cur: { fill: 0, then: null }, next: null, crash: false,
              marks: [], beat: -1, shown: 0, sent: 0, err: '' };
  let timer = null;
  function start() {
    if (E.on) return;
    try { initAudioCtx(); if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); } catch (e) {}
    Object.assign(E, { on: true, gen: E.gen + 1, T: performance.now() + 120, bar: 0, step: 0, seq: J.sel, cur: { fill: 0, then: null }, next: null, crash: false, marks: [], beat: -1, shown: J.sel, sent: 0, err: '' });
    E.tag = 'jam' + E.gen; logicAt = 0;
    timer = setInterval(pump, 25);
    pump(); paint();
  }
  function stop() {
    if (!E.on) return;
    E.on = false; clearInterval(timer); timer = null;
    fetch('/api/midi/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag: E.tag, flush: true }) }).catch(() => {});
    if (typeof macKitCancel === 'function') macKitCancel(E.tag);
    E.marks = []; E.beat = -1;
    paint();
  }
  /* go to sequence k (or stay, for "Fill now") through a fill that ends on a bar line */
  function go(k) {
    if (!E.on) { E.seq = k; return; }
    const L = J.fill.kind < 0 ? 0 : FILL_LENS[J.fill.len][1], plan = { fill: L, then: k };
    if (E.step <= 16 - L && E.cur.then == null) { E.cur = plan; E.next = null; } else if (E.cur.then != null && E.step <= 16) { E.cur.then = k; E.next = null; } else E.next = plan;
  }
  /* every 25 ms: send what sounds in the next third of a second */
  function pump() {
    const lead = document.hidden ? 1500 : LEAD, now = performance.now();
    if (E.T < now - 500) E.T = now + 60;                      // the page slept: pick the beat up again, no burst
    while (E.on && E.T < now + lead) {
      const q = J.seqs[E.seq] || J.seqs[0], stepMs = 15000 / J.bpm;
      const row = bars(q, E.cur.fill), s = row[(E.cur.fill ? 16 : (E.bar % 2) * 16) + E.step];
      const notes = new Map(E.cur.fill && E.step < 16 - E.cur.fill ? bars(q, 0)[(E.bar % 2) * 16 + E.step].notes : s.notes);
      if (E.step === 0 && E.crash) { notes.set(49, 0); E.crash = false; }
      if (notes.size) emit(notes, E.T + s.ticks / 6 * stepMs);
      if (E.step % 4 === 0) E.marks.push({ T: E.T, beat: E.step / 4, seq: E.seq });
      E.T += stepMs;
      if (++E.step === 16) {
        E.step = 0; E.bar++;
        if (E.cur.then != null) { if (E.cur.fill) E.crash = true; E.seq = Math.min(E.cur.then, J.seqs.length - 1); }
        E.cur = E.next || { fill: 0, then: null }; E.next = null;
      }
    }
  }
  const LOUD = (dy) => dy > 0 ? 1 : dy === 0 ? 0.8 : dy === -1 ? 0.5 : 0.32;
  function emit(notes, T) {
    const wait = Math.max(0, T - performance.now());
    for (const [n, dy] of notes) {
      const vel = LOUD(dy) * J.vol;
      if (vel <= 0) continue;
      if (J.out !== 'built' && macOn()) { const r = macKitMidi({ type: 'note_on', channel: CH, note: n, velocity: Math.max(1, Math.min(127, Math.round(vel * 125))), at: Date.now() + wait, tag: E.tag }); E.err = (r && r.error) || ''; continue; }
      if (J.out === 'built') { try { voice(n, vel, audioCtx.currentTime + wait / 1000); } catch (e) { E.err = 'The built-in sounds need the audio engine: ' + ((e && e.message) || e); } continue; }
      const at = Date.now() + wait, body = { port: 'IAC', channel: CH, note: n, tag: E.tag };
      fetch('/api/midi/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ type: 'note_on', velocity: Math.max(1, Math.min(127, Math.round(vel * 125))), at }, body)) })
        .then(r => r.json()).then(r => { if (r && !r.error) { E.sent++; E.err = ''; } else E.err = 'Logic did not get the notes: ' + ((r && r.error) || 'no reply from the MIDI sidecar'); })
        .catch(e => { E.err = 'Logic did not get the notes: ' + e.message; });
      fetch('/api/midi/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ type: 'note_off', velocity: 0, at: at + 70 }, body)) }).catch(() => {});
    }
  }

  /* ── the built-in sounds: a plain drum machine made of sine sweeps and filtered noise ────── */
  let bus = null, hissBuf = null;
  function out() {
    if (bus && bus.merger === masterMerger) return bus.gain;
    const gain = audioCtx.createGain();
    const routes = (typeof routingMatrix !== 'undefined' && routingMatrix.drums && routingMatrix.drums.length ? routingMatrix.drums : [0, 1, 11]).filter(o => o < outputChannelCount);
    (routes.length ? routes : [0, 1]).forEach(o => gain.connect(masterMerger, 0, o));        // where the Drums strip goes: L, R and its amp
    bus = { gain, merger: masterMerger };
    return gain;
  }
  function voice(n, vel, t) {
    const ac = audioCtx, o = out();
    if (!hissBuf) { hissBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate); const d = hissBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    const env = (g0, dur) => { const g = ac.createGain(); g.gain.setValueAtTime(g0 * vel, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur); g.connect(o); return g; };
    const tone = (f0, f1, dur, g0, type) => { const s = ac.createOscillator(); s.type = type || 'sine'; s.frequency.setValueAtTime(f0, t); s.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.6); s.connect(env(g0, dur)); s.start(t); s.stop(t + dur + 0.03); };
    const hiss = (freq, dur, g0) => { const s = ac.createBufferSource(), f = ac.createBiquadFilter(); s.buffer = hissBuf; f.type = 'highpass'; f.frequency.value = freq; s.connect(f); f.connect(env(g0, dur)); s.start(t, Math.random()); s.stop(t + dur + 0.03); };
    if (n === 36 || n === 35) { tone(150, 42, 0.32, 1); tone(900, 200, 0.03, 0.3); }
    else if (n === 38 || n === 40) { tone(220, 150, 0.12, 0.45, 'triangle'); hiss(1500, 0.2, 0.7); }
    else if (n === 37) tone(800, 600, 0.04, 0.5, 'square');
    else if (n === 42) hiss(7500, 0.05, 0.35);
    else if (n === 44) hiss(6500, 0.04, 0.22);
    else if (n === 46) hiss(6500, 0.32, 0.33);
    else if (n === 51 || n === 59) { hiss(5200, 0.45, 0.16); tone(3400, 3300, 0.2, 0.05, 'triangle'); }
    else if (n === 53) { tone(2600, 2580, 0.45, 0.16, 'triangle'); tone(3900, 3880, 0.3, 0.07, 'triangle'); }
    else if (n === 49 || n === 57 || n === 55 || n === 52) hiss(3500, 1.3, 0.4);
    else if (n === 50 || n === 48) tone(200, 110, 0.38, 0.9);
    else if (n === 47) tone(160, 88, 0.38, 0.9);
    else if (n === 45) tone(125, 69, 0.4, 0.9);
    else if (n === 43 || n === 41) tone(95, 52, 0.42, 0.9);
    else hiss(9000, 0.1, 0.3);
  }

  /* Logic takes the notes without a word even when it has no project open (Bill 2026-12-01: "I play the drum jam
     and hear nothing"). So while the drums go to Logic, ask the Logic bridge every few seconds when Logic was last
     heard from, and say so when it has been quiet. It is a hint: an idle project can be quiet too. */
  /* THE SOUND (Bill 2026-12-02): DrumJam follows MPL SOUND in the routing row — Logic, or the Mac Music kit's spoken drums
     (mac-kit.js) — unless its own Built-in drum machine is chosen here. Its Logic and Mac kit buttons set MPL SOUND. */
  const macOn = () => typeof macKitOn === 'function' && macKitOn();
  let logicAt = 0, logicHint = '';
  function logicCheck() {
    if (!E.on || J.out === 'built' || macOn()) { if (logicHint) { logicHint = ''; paint(); } return; }
    if (logicAt && performance.now() - logicAt < 5000) return;
    logicAt = performance.now();
    fetch('/api/logic/health').then(r => r.json()).then((h) => {
      const age = h && h.ok && h.logic_seen ? +h.logic_age_sec : null, quiet = age == null || age > 30;
      const was = logicHint;
      logicHint = !quiet ? '' : 'If you hear nothing: the notes are going to Logic, but Logic has ' + (age == null ? 'not been heard from' : 'been quiet for ' + (age > 90 ? Math.round(age / 60) + ' min' : Math.round(age) + ' s')) +
        '. Check that a Logic project with a drum kit on MIDI channel 10 is open, or click Built-in.';
      if (logicHint !== was) paint();
    }).catch(() => {});
  }

  /* ── what the buttons do ────────────────────────────────────────────────────────────────── */
  let el = null, open = false, win = null, msg = '', taps = [], ui = null;
  const cur = () => J.seqs[J.sel] || J.seqs[0];
  const changed = (note) => { save(); if (note != null) msg = note; paint(); };
  function setBpm(v, note) { J.bpm = Math.max(40, Math.min(240, Math.round(v))); changed(note == null ? '' : note); }
  function pickBeat(g, b) {
    const t = TREE[g].beats[b], q = cur();
    delete q.custom;
    Object.assign(q, { g, b, swing: t.swing[1], cymI: t.cym[0], cymR: t.cym[1] });
    changed('Sequence ' + (J.sel + 1) + ': ' + TREE[g].feel + ' › ' + t.name + ' (' + t.says + ').');
    if (!E.on) start();
  }
  function pickSeq(k) {
    if (k >= J.seqs.length) { J.seqs.push(JSON.parse(JSON.stringify(cur()))); k = J.seqs.length - 1; msg = 'Sequence ' + (k + 1) + ' starts as a copy of ' + (J.sel + 1) + ': pick its beat and move its sliders.'; }
    else msg = '';
    const was = J.sel; J.sel = k;
    if (E.on && (k !== E.seq || E.cur.then != null || E.next)) { go(k); if (k !== was) msg = (msg ? msg + ' ' : '') + (J.fill.kind < 0 ? 'It starts on the next bar.' : 'The fill leads into it.'); }
    else if (!E.on) E.seq = k;
    changed(null);
  }
  function dropSeq(k) {
    if (J.seqs.length < 2) return;
    J.seqs.splice(k, 1);
    if (J.sel >= J.seqs.length || J.sel > k) J.sel = Math.max(0, J.sel - 1);
    if (E.seq >= J.seqs.length || E.seq > k) E.seq = Math.max(0, E.seq - 1);
    E.cur.then = null; E.next = null; E.shown = E.seq;
    changed('Sequence ' + (k + 1) + ' removed.');
  }
  function tap() {
    const now = performance.now();
    taps = taps.filter(t => now - t < 2500).concat(now).slice(-5);
    if (taps.length >= 3) setBpm(60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1)), 'Tapped: ' + Math.round(60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1))) + ' bpm.');
    else { msg = 'Tap ' + (3 - taps.length) + ' more.'; paint(); }
  }
  const songBpm = () => { try { return Math.round((currentSong && (currentSong.practiceBpm || currentSong.originalBpm)) || 0); } catch (e) { return 0; } };

  /* ── the panel ──────────────────────────────────────────────────────────────────────────── */
  const mk = (tag, css, txt) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; };
  const BTN = 'padding:4px 10px;border-radius:6px;border:1px solid #4b3b6b;background:#221a33;color:#e6defa;cursor:pointer;font:12px system-ui,sans-serif;white-space:nowrap';
  const LBL = 'flex:0 0 76px;font:700 11px system-ui,sans-serif;letter-spacing:.08em;color:#b9b2cc';
  const ROW = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px';
  const lit = (b, on) => { b.style.background = on ? '#c084fc' : '#221a33'; b.style.color = on ? '#15131c' : '#e6defa'; b.style.borderColor = on ? '#c084fc' : '#4b3b6b'; };
  const FLOAT = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9100;max-height:88vh;';
  const DOCK = 'position:static;flex:1 1 0;min-width:0;height:100%;box-sizing:border-box;';
  const BOX = 'flex-direction:column;gap:10px;padding:12px 14px;overflow:auto;background:#15131c;color:#e6e6e6;border:1px solid #c084fc;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.6);font:13px/1.35 system-ui,sans-serif';
  const btn = (txt, tip, fn, css) => { const b = mk('button', BTN + (css || ''), txt); b.type = 'button'; b.title = tip; b.addEventListener('click', fn); return b; };
  function slider(label, tip, get, set, words) {
    const row = mk('div', ROW), inp = mk('input', 'flex:1 1 160px;min-width:120px;accent-color:#c084fc'), val = mk('span', 'flex:0 0 78px;font-size:12px;color:#e6defa');
    inp.type = 'range'; inp.min = '0'; inp.max = '100'; inp.step = '1'; inp.title = tip; inp.id = 'drumjam-' + label.toLowerCase();
    inp.addEventListener('input', () => { set(+inp.value / 100); changed(''); });
    row.append(mk('span', LBL, label.toUpperCase()), inp, val);
    return { row, paint: () => { const v = get(); if (document.activeElement !== inp && inp.ownerDocument.activeElement !== inp) inp.value = String(Math.round(v * 100)); val.textContent = words(v); } };
  }
  function build() {
    el = { box: mk('div', FLOAT + 'display:none;' + BOX) };
    el.box.id = 'drum-jam';
    el.box.addEventListener('click', (e) => { const b = e.target && e.target.closest ? e.target.closest('button') : null; if (b) b.blur(); });   // Space stays play / pause
    // head: start, the beat, the sound
    el.go = btn('', 'Start or stop the drums. They have their own clock: no song has to be playing.', () => { if (E.on) stop(); else start(); }, ';font:700 14px system-ui,sans-serif;padding:7px 18px;min-width:108px');
    el.dots = mk('div', 'display:flex;gap:5px;align-items:center');
    el.dot = [0, 1, 2, 3].map(() => { const d = mk('span', 'width:13px;height:13px;border-radius:50%;background:#2c2540;border:1px solid #4b3b6b'); el.dots.appendChild(d); return d; });
    el.outs = mk('div', 'display:flex');
    el.out = [['logic', 'Logic', 'Notes on MIDI channel 10 to Logic, as the MPL drums go. Logic needs a project open with a drum kit on that channel. Sets MPL SOUND in the routing row to Logic.'],
      ['mac', 'Mac kit', 'The Mac Music kit: the drums as spoken syllables (boom, kah, tick) from the Mac\'s speech voice. They go where the Drums strip is routed. Sets MPL SOUND in the routing row to Mac Music kit.'],
      ['built', 'Built-in', 'DrumJam\'s own plain drum-machine sounds, whatever MPL SOUND says. They go where the Drums strip is routed (L, R and its amp). Logic is not needed.']]
      .map(([v, name, tip], k) => { const b = btn(name, tip, () => { J.out = v === 'built' ? 'built' : 'follow'; if (v !== 'built' && typeof mplSoundSet === 'function') mplSoundSet(v); logicAt = 0; logicHint = ''; changed(v === 'built' ? 'Built-in sounds.' : v === 'mac' ? 'Sound from the Mac Music kit.' : 'Sound from Logic.'); },
        ';border-radius:' + (k === 0 ? '6px 0 0 6px' : k === 2 ? '0 6px 6px 0;border-left-width:0' : '0;border-left-width:0')); el.outs.appendChild(b); return { v, b }; });
    el.vol = slider('Volume', 'How loud the drums are: the level of the built-in sounds, the velocity of the notes to Logic.', () => J.vol, (v) => { J.vol = v; }, (v) => Math.round(v * 100) + ' %');
    el.vol.row.style.flex = '1 1 240px';
    el.head = mk('div', ROW + ';gap:12px');
    el.head.append(mk('div', 'font:700 15px system-ui,sans-serif;letter-spacing:.06em;color:#e6defa', 'DRUMJAM'), el.go, el.dots, mk('span', 'font:700 11px system-ui,sans-serif;letter-spacing:.08em;color:#b9b2cc', 'SOUND'), el.outs, el.vol.row);
    el.close = btn('Close', 'Close DrumJam. The drums stop.', () => toggle(false));
    el.winBtn = btn('⧉ Window', 'Put DrumJam in a window of its own, with the MPL Player beside it. Closing the window brings it back to this tab.', () => { if (!launch()) { msg = 'The browser did not open a window: allow pop-ups for this page.'; paint(); } });
    el.head.append(el.winBtn, el.close);
    // tempo
    el.bpm = mk('input', 'flex:1 1 220px;min-width:140px;accent-color:#c084fc'); el.bpm.type = 'range'; el.bpm.min = '40'; el.bpm.max = '240'; el.bpm.step = '1'; el.bpm.id = 'drumjam-tempo';
    el.bpm.title = 'Tempo in beats a minute. It changes while the drums play.';
    el.bpm.addEventListener('input', () => setBpm(+el.bpm.value));
    el.bpmVal = mk('span', 'flex:0 0 76px;font:700 15px system-ui,sans-serif;color:#e6defa');
    el.song = btn('', 'Take the tempo of the song that is loaded.', () => { const b = songBpm(); if (b) setBpm(b, 'Tempo of the song: ' + b + ' bpm.'); });
    el.tempo = mk('div', ROW);
    el.tempo.append(mk('span', LBL, 'TEMPO'), btn('−', 'One beat a minute slower.', () => setBpm(J.bpm - 1)), el.bpm, btn('+', 'One beat a minute faster.', () => setBpm(J.bpm + 1)), el.bpmVal,
      btn('Tap', 'Tap the beat three times or more.', tap), el.song);
    // sequences and the fill between them
    el.seqs = mk('div', ROW);
    el.fillRow = mk('div', ROW);
    el.fillBtn = [-1, 0, 1, 2, 3, 4].map((kind) => ({ kind, b: btn(kind < 0 ? 'none' : FILL_KINDS[kind].toLowerCase(), kind < 0 ? 'No fill: a new sequence just starts on the next bar.' : 'The fill played into a new sequence, and by Fill now.', () => { J.fill.kind = kind; changed(''); }) }));
    el.lenBtn = FILL_LENS.map(([word], len) => ({ len, b: btn(word, 'The fill takes the last ' + word + ' before the bar line.', () => { J.fill.len = len; changed(''); }) }));
    el.fillNow = btn('Fill now', 'Play the fill to the end of this bar and carry on with the same sequence.', () => { if (E.on) { go(E.seq); msg = 'Fill.'; paint(); } }, ';border-color:#ff9f43;color:#ffd9ae');
    el.fillRow.append(mk('span', LBL, 'FILL'), ...el.fillBtn.map(x => x.b), mk('span', 'width:8px'), ...el.lenBtn.map(x => x.b), mk('span', 'width:8px'), el.fillNow);
    // the chosen sequence: its beat from the hierarchy, then the sliders
    el.editHead = mk('div', 'font:700 12px system-ui,sans-serif;color:#e6defa;border-top:1px solid #2c2540;padding-top:10px');
    el.tree = mk('div', 'display:flex;flex-wrap:wrap;gap:8px 18px;align-items:flex-start');
    el.leaf = [];
    TREE.forEach((grp, g) => {
      const col = mk('div', 'display:flex;flex-direction:column;gap:4px;min-width:150px');
      col.appendChild(mk('div', 'font:700 11px system-ui,sans-serif;letter-spacing:.08em;color:#b9b2cc', grp.feel.toUpperCase()));
      grp.beats.forEach((t, b) => { const x = btn(t.name, grp.feel + ' › ' + t.name + ': ' + t.says + '. A click sets this sequence and starts the drums.', () => pickBeat(g, b), ';text-align:left'); col.appendChild(x); el.leaf.push({ g, b, x }); });
      el.tree.appendChild(col);
    });
    el.busy = slider('Busy', 'How much kick and snare: left is the bare beat, right adds kicks and then ghost notes.', () => cur().busy, (v) => { cur().busy = v; }, (v) => v < 0.34 ? 'simple' : v < 0.67 ? 'medium' : 'busy');
    el.swing = slider('Swing', 'How far the time leans: left is straight. What leans depends on the beat (off-beat eighths, sixteenths, the snare or the kick).', () => cur().swing, (v) => { cur().swing = v; }, (v) => v < 0.12 ? 'straight' : Math.round(v * 100) + ' %');
    el.cymRow = mk('div', ROW);
    el.cym = CYMS.map((name, i) => ({ i, b: btn(name.toLowerCase(), 'What keeps time: ' + name.toLowerCase() + '.', () => { cur().cymI = i; changed(''); }) }));
    el.rate = RATES.map(([word, r]) => ({ r, b: btn(word, 'The cymbal plays ' + word + '.', () => { cur().cymR = r; changed(''); }) }));
    el.cymRow.append(mk('span', LBL, 'CYMBAL'), ...el.cym.map(x => x.b), mk('span', 'width:8px'), ...el.rate.map(x => x.b));
    el.mpl = mk('div', 'font:12px ui-monospace,Menlo,monospace;color:#cfc6e6;white-space:nowrap;overflow-x:auto;padding:5px 8px;border:1px solid #2c2540;border-radius:6px;background:#100e17;user-select:all');
    el.mpl.title = 'One bar of this sequence as MPL, to copy into a song\'s drum row.';
    el.msg = mk('div', 'font-size:12px;color:#e6defa;min-height:16px');
    el.box.append(el.head, el.tempo, el.seqs, el.fillRow, el.editHead, el.tree, el.busy.row, el.swing.row, el.cymRow, el.mpl, el.msg);
    document.body.appendChild(el.box);
  }
  function paintSeqs() {
    const sig = J.seqs.length + '|' + J.seqs.map(q => q.g + '.' + q.b).join(',');
    if (el.seqSig !== sig) {
      el.seqSig = sig; el.seqs.textContent = ''; el.seqBtn = [];
      el.seqs.appendChild(mk('span', LBL, 'SEQUENCE'));
      for (let k = 0; k < 3; k++) {
        const q = J.seqs[k], wrap = mk('span', 'display:inline-flex');
        const b = btn('', q ? 'Play and adjust sequence ' + (k + 1) + '. While the drums play, the fill leads into it and it starts on the next bar line.' : 'Add sequence ' + (k + 1) + ', as a copy of the one chosen now.',
          () => pickSeq(k), ';font:700 13px system-ui,sans-serif;padding:7px 14px;min-width:150px;text-align:left' + (q && J.seqs.length > 1 ? ';border-radius:6px 0 0 6px' : '') + (q ? '' : ';border-style:dashed;color:#b9b2cc'));
        wrap.appendChild(b);
        if (q && J.seqs.length > 1) wrap.appendChild(btn('×', 'Remove sequence ' + (k + 1) + '.', () => dropSeq(k), ';border-left-width:0;border-radius:0 6px 6px 0;padding:7px 8px'));
        el.seqs.appendChild(wrap); el.seqBtn.push(b);
        if (!q) break;
      }
    }
    el.seqBtn.forEach((b, k) => {
      const q = J.seqs[k]; if (!q) { b.textContent = '+ Sequence ' + (k + 1); return; }
      const playing = E.on && E.shown === k, queued = E.on && ((E.cur.then === k && E.seq !== k) || (E.next && E.next.then === k && E.seq !== k));
      b.textContent = (k + 1) + '  ' + nameOf(q) + (playing ? '  ●' : queued ? '  …' : '');
      b.style.background = playing ? '#12301f' : J.sel === k ? '#3a2a5c' : '#221a33';
      b.style.borderColor = playing ? '#2ecc71' : J.sel === k ? '#c084fc' : '#4b3b6b';
      b.style.color = playing ? '#9ff0bf' : '#e6defa';
    });
  }
  function paint() {
    if (!el || !open) return;
    const q = cur(), t = TREE[q.g].beats[q.b];
    el.go.textContent = E.on ? '■  Stop' : '▶  Start';
    el.go.style.background = E.on ? '#4a1620' : '#12301f'; el.go.style.borderColor = E.on ? '#ff6b81' : '#2ecc71'; el.go.style.color = E.on ? '#ffc2cc' : '#9ff0bf';
    el.out.forEach(x => lit(x.b, x.v === (J.out === 'built' ? 'built' : macOn() ? 'mac' : 'logic')));
    el.vol.paint();
    if (el.bpm.ownerDocument.activeElement !== el.bpm) el.bpm.value = String(J.bpm);
    el.bpmVal.textContent = J.bpm + ' bpm';
    const sb = songBpm(); el.song.textContent = sb ? 'Song: ' + sb : 'Song'; el.song.disabled = !sb; el.song.style.opacity = sb ? '1' : '.45';
    paintSeqs();
    el.fillBtn.forEach(x => lit(x.b, J.fill.kind === x.kind));
    el.lenBtn.forEach(x => { lit(x.b, J.fill.len === x.len); x.b.style.opacity = J.fill.kind < 0 ? '.45' : '1'; });
    el.fillNow.style.opacity = E.on && J.fill.kind >= 0 ? '1' : '.45';
    el.editHead.textContent = 'Sequence ' + (J.sel + 1) + ':  ' + (q.custom ? 'Song groove › ' + q.custom.name : TREE[q.g].feel + ' › ' + t.name) + '  ·  click a beat to change it';
    el.leaf.forEach(x => lit(x.x, !q.custom && x.g === q.g && x.b === q.b));
    el.busy.paint(); el.swing.paint();
    el.busy.row.style.opacity = el.swing.row.style.opacity = q.custom ? '.35' : '1';      // a song groove is played as it is
    el.cym.forEach(x => lit(x.b, q.cymI === x.i));
    el.rate.forEach(x => lit(x.b, q.cymR === x.r));
    const name = window.mplDesk && window.mplDesk.noteName;
    el.mpl.textContent = !name ? '' : q.custom ? feelStepsSrc(bars(q, 0).slice(0, 16), 16, 'm10,', name) : feelSrc(feelOf(q, 0), 16, 'm10,', name);
    el.mpl.style.display = name ? 'block' : 'none';
    el.close.style.display = win || host() ? 'none' : '';
    el.winBtn.style.display = win ? 'none' : '';
    el.msg.textContent = E.err || logicHint || msg || (E.on ? 'Playing sequence ' + (E.shown + 1) + ' at ' + J.bpm + ' bpm.' : 'Click a beat and the drums start. Start and Stop are at the top; Space still plays and pauses the song.');
    el.msg.style.color = E.err ? '#ffb4a8' : logicHint ? '#ffd9ae' : '#e6defa';
  }
  /* the beat lights and the sequence that is sounding now */
  function blink() {
    if (!open) return;
    if (win && win.closed) { shut(); return; }
    const now = performance.now(); let hit = null;
    while (E.marks.length && E.marks[0].T <= now) hit = E.marks.shift();
    if (hit) { E.beat = hit.beat; if (E.shown !== hit.seq) { E.shown = hit.seq; paint(); } }
    el.dot.forEach((d, k) => { const on = E.on && E.beat === k; d.style.background = on ? (k === 0 ? '#ffd166' : '#00e676') : '#2c2540'; });
    if (win && el.left) el.left.style.display = window.mplDesk && window.mplDesk.song() ? 'flex' : 'none';
    if (E.err && el.msg.textContent !== E.err) paint();
    logicCheck();
  }
  function show(on) {
    open = on;
    el.box.style.display = open ? 'flex' : 'none';
    clearInterval(ui); ui = null;
    if (open) { msg = ''; el.seqSig = ''; paint(); ui = setInterval(blink, 40); } else stop();
  }
  /* the window: MPL Player on the left, DrumJam on the right */
  function launch() {
    let w = null;
    const sw = Math.max(1100, Math.min(2200, (screen.availWidth || 1700) - 80)), sh = Math.max(700, Math.min(1200, (screen.availHeight || 1000) - 80));
    try { w = window.open('', 'mark5-mpl-drums', 'popup=yes,width=' + sw + ',height=' + sh + ',left=40,top=40'); } catch (e) {}
    if (!w) return false;
    const doc = w.document;
    doc.open(); doc.write('<!doctype html><html style="height:100%;color-scheme:dark"><head><meta charset="utf-8"><title>Mark5 · MPL Player and DrumJam</title></head>' +
      '<body style="margin:0;height:100%;box-sizing:border-box;padding:10px;display:flex;gap:10px;background:#0c0a11;color:#e6e6e6;font:13px/1.35 system-ui,sans-serif;overflow:hidden"></body></html>'); doc.close();
    const left = doc.createElement('div'), right = doc.createElement('div');
    left.style.cssText = 'flex:0 1 44%;min-width:380px;max-width:900px;min-height:0;display:flex';
    right.style.cssText = 'flex:1 1 0;min-width:0;min-height:0;display:flex';
    doc.body.append(left, right);
    win = w; el.left = left;
    if (window.mplDesk && window.mplDesk.dock) left.appendChild(window.mplDesk.dock(true));
    el.box.style.cssText = DOCK + 'display:flex;' + BOX;
    right.appendChild(el.box);
    // keys pressed in the window are the Performer's keys (Space = play / pause), except while typing or on a slider
    doc.addEventListener('keydown', (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')) return;
      const c = new KeyboardEvent('keydown', { key: e.key, code: e.code, keyCode: e.keyCode, which: e.which, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat, bubbles: true, cancelable: true });
      if (!document.body.dispatchEvent(c)) e.preventDefault();
    });
    w.addEventListener('pagehide', () => { if (win === w) shut(); });
    show(true);
    try { w.focus(); } catch (e) {}
    return true;
  }
  /* THE TAB (Bill 2026-12-01: "I want the drum jam more easily accessible and a larger surface"): DrumJam sits in the
     DrumJam tab beside Song Library and Clip Library; the pill and the MPL Player's button go there. It goes on playing
     when another tab is shown. "⧉ Window" still puts it in a window with the MPL Player. */
  const host = () => document.getElementById('drumjam-tab');
  function mount() {
    const h = host(); if (!h || (win && !win.closed)) return;
    if (!el) build();
    el.box.style.cssText = 'position:static;display:flex;' + BOX;
    h.insertBefore(el.box, h.firstChild);
    if (!open) show(true); else paint();
  }
  { const tab = document.querySelector('.tab-btn[data-tab="drumjam"]'); if (tab) tab.addEventListener('click', mount); }
  function shut() {                                          // the window is gone, or going: the MPL Player goes back to the page
    const w = win;
    win = null;
    if (el && host()) { el.left = null; stop(); mount(); }                                    // back into the DrumJam tab
    else if (el) { el.left = null; el.box.style.cssText = FLOAT + 'display:none;' + BOX; document.body.appendChild(el.box); show(false); }
    if (window.mplDesk && window.mplDesk.dock) window.mplDesk.dock(false);
    try { if (w && !w.closed) w.close(); } catch (e) {}
  }
  function toggle(on) {
    if (win && !win.closed) { if (on === false) shut(); else { try { win.focus(); } catch (e) {} } return; }
    const tab = document.querySelector('.tab-btn[data-tab="drumjam"]');
    if (tab && host()) { if (on !== false) { tab.click(); host().scrollIntoView({ behavior: 'smooth', block: 'start' }); } return; }     // DrumJam lives in its tab
    const want = on == null ? !open : !!on;
    if (!el) build();
    if (want && launch()) return;
    show(want);                                              // no window (the browser refused it): over the page
    if (want) { msg = 'The browser did not open a window, so DrumJam is over the page. Allow pop-ups for this page to get the window.'; paint(); }
  }
  window.addEventListener('pagehide', () => { stop(); try { if (win && !win.closed) win.close(); } catch (e) {} });
  window.drumJam = { toggle, usePattern, stop, hit: (n, vel, t) => { try { voice(n, vel, t); } catch (e) {} }, bus: () => { initAudioCtx(); return out(); }, isOpen: () => open, inWindow: () => !!(win && !win.closed), playing: () => E.on, state: () => JSON.parse(JSON.stringify({ J, seq: E.seq, bar: E.bar, step: E.step, sent: E.sent, err: E.err })) };
})();
