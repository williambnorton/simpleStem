/* drum-designer.js — THE DRUM DESIGNER (Bill 2026-12-01: "create a drum designer"; his choices: built in
   Mark5, beats for a jam). One screen over the drum row the song is playing (or the drum row open in the MPL
   Player's editor):
     the step grid   a lane for each drum, a column for each sixteenth. Click or drag to put hits in and take
                     them out with the chosen pen (Hit, Loud ^, Soft v). A hit that swings is drawn leaning.
     lane buttons    1/4, 1/8, 1/16 and 3+3+2 (the dotted walk) fill a lane in one click; x empties it.
     the feel wheels the four of drum-feel.js. Here each wheel changes only what it is about and leaves the
                     rest of the grid alone: BEAT the kick and snare lanes, CYMBAL the time-keeping lanes,
                     SWING the lean, FILL the end of the row.
   Every change is written as the row's MPL and takes over at once (mplDesk.write, mpl-player.js). Undo steps
   back; nothing reaches the song file until Save in the MPL Player. */
(function () {
  if (typeof document === 'undefined') return;
  const D = () => window.mplDesk;
  const LANES = [49, 51, 46, 42, 50, 45, 38, 36];           // always shown, top to bottom as on a drum staff
  const NAMES = { 49: ['Crash', 'cym'], 57: ['Crash 2', 'cym'], 55: ['Splash', 'cym'], 52: ['China', 'cym'], 51: ['Ride', 'cym'], 59: ['Ride 2', 'cym'], 53: ['Ride bell', 'cym'],
                  46: ['Open hat', 'hat'], 42: ['Closed hat', 'hat'], 44: ['Pedal hat', 'hat'], 54: ['Tambourine', 'perc'], 56: ['Cowbell', 'perc'], 70: ['Maracas', 'perc'], 39: ['Clap', 'perc'],
                  50: ['High tom', 'tom'], 48: ['High tom 2', 'tom'], 47: ['Mid tom', 'tom'], 45: ['Low tom', 'tom'], 43: ['Floor tom', 'tom'], 41: ['Floor tom 2', 'tom'],
                  37: ['Rim', 'snare'], 38: ['Snare', 'snare'], 40: ['Snare 2', 'snare'], 36: ['Kick', 'kick'], 35: ['Kick 2', 'kick'] };
  const ORDER = [49, 57, 55, 52, 51, 59, 53, 46, 42, 44, 54, 56, 70, 39, 50, 48, 47, 45, 43, 41, 37, 38, 40, 36, 35];
  const HUE = { cym: '#ffd166', hat: '#35c9c0', tom: '#ff9f43', snare: '#ff6b81', kick: '#2ecc71', perc: '#b38cff' };
  const CYMS = new Set([42, 44, 46, 51, 53, 54]);            // what the CYMBAL wheel writes
  const PENS = [[0, 'Hit', 'A click puts in a plain hit.'], [1, 'Loud', 'A click puts in an accent (^).'], [-1, 'Soft', 'A click puts in a ghost note (v).']];
  const FILLS = [['1/4', 4, [0], 'a hit on every beat'], ['1/8', 2, [0], 'a hit on every eighth'], ['1/16', 1, [0], 'a hit on every sixteenth'], ['3+3+2', 8, [0, 3, 6], 'the dotted walk: dotted eighth, dotted eighth, eighth']];
  const CW = 24, RH = 26, HEAD = 22, WM = 8;
  let el = null, open = false, M = null, pen = 0, stay = false, drag = null, over = false, msg = '', lastStep = -2, timer = null, feelSig = '', headSig = '', laneSig = '';

  const mk = (tag, css, txt) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; };
  const BTN = 'padding:3px 9px;border-radius:5px;border:1px solid #4b3b6b;background:#221a33;color:#e6defa;cursor:pointer;font:12px system-ui,sans-serif';
  const lit = (b, on) => { b.style.background = on ? '#c084fc' : '#221a33'; b.style.color = on ? '#15131c' : '#e6defa'; };
  const lane = (n) => ({ note: n, name: (NAMES[n] || ['Note ' + n])[0], hue: HUE[(NAMES[n] || [0, 'perc'])[1]] });

  /* the row as steps: [{ notes: Map(MIDI note → loudness mark), ticks }] — the same shape feelSteps gives */
  function load(force) {
    const d = D(), m = d && d.song();
    if (!m) { M = null; return; }
    const id = stay && M && M.folder === m.folder ? M.id : d.row(m);
    if (id == null) { M = { folder: m.folder, id: null, bad: 'No drum row is playing here. Open one in the MPL Player (click its name) and it appears.' }; return; }
    const src = d.src(m, id);
    if (!force && M && M.id === id && M.folder === m.folder && M.src === src) return;
    const base = { folder: m.folder, id, src, name: d.name(m, id), bpm: m.bpm };
    let ev;
    try { ev = d.events(m, id); } catch (e) { M = Object.assign(base, { bad: base.name + ' does not read as MPL: ' + ((e && e.message) || e) }); return; }
    const N = Math.round(ev.beats * 4);
    if (!(N > 0) || Math.abs(N - ev.beats * 4) > 1e-6 || ev.launches) { M = Object.assign(base, { bad: base.name + ' is not a plain row of whole sixteenths, so it cannot be drawn as steps.' }); return; }
    const steps = Array.from({ length: N }, () => ({ notes: new Map(), ticks: 0 }));
    for (const e of ev.events) {
      const st = Math.max(0, Math.min(N - 1, Math.round(e.b * 4)));
      steps[st].ticks = Math.round((e.b - st / 4) * 24);
      e.notes.forEach((n, k) => steps[st].notes.set(n, e.dyns[k] || 0));
    }
    const seen = new Set(LANES);
    steps.forEach(s => s.notes.forEach((dy, n) => seen.add(n)));
    const rank = (n) => { const k = ORDER.indexOf(n); return k < 0 ? 100 + n : k; };
    M = Object.assign(base, { N, steps, lanes: [...seen].sort((a, b) => rank(a) - rank(b)).map(lane) });
  }
  /* the grid → the row's MPL, sounding at once */
  function commit(note) {
    const d = D(), m = d && d.song();
    if (!m || !M || M.bad) return;
    const err = d.write(M.id, feelStepsSrc(M.steps, M.N, d.prefix(m, M.id), d.noteName));
    if (err) { msg = 'Not used: ' + err; load(true); } else { M.src = d.src(m, M.id); msg = note || ''; }
    paint(true);
  }
  function fillLane(n, every, offs) {
    if (!M || M.bad) return;
    M.steps.forEach((s, i) => { if (offs.includes(i % every)) s.notes.set(n, pen); else s.notes.delete(n); });
    commit(lane(n).name + ': ' + (every === 8 ? '3+3+2' : 'every ' + (every === 4 ? 'beat' : every === 2 ? 'eighth' : 'sixteenth')) + '.');
  }
  function clearLane(n) { if (!M || M.bad) return; M.steps.forEach(s => s.notes.delete(n)); commit(lane(n).name + ' emptied.'); }
  /* a wheel moved: only its own part of the grid changes */
  function wheel(key, at) {
    const d = D();
    if (!d || !M || M.bad) return;
    const F0 = JSON.parse(JSON.stringify(d.feel()));
    d.setFeel(key, at);
    const F = d.feel(), N = M.N, L0 = feelFillLen(F0, N), L = feelFillLen(F, N);
    const A = feelSteps(F, N), plain = feelSteps(Object.assign({}, F, { fill: { i: F.fill.i, r: 0 } }), N);
    const mine = key === 'beat' ? (n) => n === 36 || n === 38 : (n) => CYMS.has(n);
    M.steps.forEach((s, i) => {
      const inFill = i >= N - L;
      if (key === 'fill') {
        if (inFill) s.notes = new Map(A[i].notes); else if (i >= N - L0) s.notes = new Map(plain[i].notes);
        if (i === 0 && !inFill) { if (L > 0) s.notes.set(49, 0); else if (L0 > 0) s.notes.delete(49); }      // the crash that answers the fill
      } else if (key !== 'swing' && !inFill) {
        for (const n of [...s.notes.keys()]) if (mine(n)) s.notes.delete(n);
        for (const [n, dy] of plain[i].notes) if (mine(n)) s.notes.set(n, dy);
      }
      if (key === 'swing' || F.swing.r >= 0.12) s.ticks = feelTicks(F, i, s.notes);
    });
    const seen = new Set(M.lanes.map(l => l.note));
    M.steps.forEach(s => s.notes.forEach((dy, n) => { if (!seen.has(n)) { seen.add(n); M.lanes.push(lane(n)); } }));
    const rank = (n) => { const k = ORDER.indexOf(n); return k < 0 ? 100 + n : k; };
    M.lanes.sort((a, b) => rank(a.note) - rank(b.note));
    commit(feelLabel(F) + '.');
  }

  /* ── the screen ─────────────────────────────────────────────────────────────────────────── */
  function build() {
    el = { box: mk('div', 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9100;max-height:88vh;display:none;flex-direction:column;gap:8px;padding:10px 12px;' +
                          'background:#15131c;color:#e6e6e6;border:1px solid #c084fc;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.6);font:13px/1.35 system-ui,sans-serif') };
    el.box.id = 'drum-designer';
    // head: what is on the bench, then the tools
    el.head = mk('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:8px');
    el.title = mk('div', 'font:700 14px system-ui,sans-serif;letter-spacing:.04em;color:#e6defa', 'DRUM DESIGNER');
    el.sub = mk('div', 'flex:1 1 220px;min-width:0;color:#b9b2cc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
    el.hear = mk('button', BTN); el.hear.type = 'button';
    el.hear.addEventListener('click', () => { const d = D(); if (d && !d.heard()) { const b = [...document.querySelectorAll('.drums-strip .mpl-strip-btn')].find(x => !x.closest('.kit-strip')); if (b) b.click(); } paint(true); });
    el.pens = mk('div', 'display:flex');
    el.pen = PENS.map(([v, name, tip], k) => {
      const b = mk('button', BTN + ';border-radius:' + (k === 0 ? '5px 0 0 5px' : k === PENS.length - 1 ? '0 5px 5px 0' : '0') + (k ? ';border-left-width:0' : ''), name);
      b.type = 'button'; b.title = tip + ' A click on a hit of the same kind takes it out. Drag along a lane to do several.';
      b.addEventListener('click', () => { pen = v; paint(true); });
      el.pens.appendChild(b); return b;
    });
    el.stay = mk('button', BTN, 'Stay on this row'); el.stay.type = 'button';
    el.stay.title = 'Lit: the designer keeps this row while the song moves on to other drum rows. Unlit: it follows the drum row that is playing.';
    el.stay.addEventListener('click', () => { stay = !stay; paint(true); });
    el.undo = mk('button', BTN, 'Undo'); el.undo.type = 'button';
    el.undo.title = 'Step back one change (the MPL Player\'s Undo).';
    el.undo.addEventListener('click', () => { const d = D(); if (d) d.undo(); msg = 'Undone.'; load(true); paint(true); });
    el.close = mk('button', BTN, 'Close'); el.close.type = 'button';
    el.close.addEventListener('click', () => toggle(false));
    el.head.append(el.title, el.sub, el.hear, el.pens, el.stay, el.undo, el.close);
    // body: the grid, the wheels beside it
    el.body = mk('div', 'display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start;overflow:auto;min-height:0');
    el.grid = mk('div', 'display:flex;flex:1 1 520px;min-width:0;border:1px solid #2c2540;border-radius:8px;background:#1b1727');
    el.names = mk('div', 'flex:0 0 auto;border-right:1px solid #2c2540');
    el.scroll = mk('div', 'flex:1 1 0;min-width:0;overflow-x:auto;overflow-y:hidden');
    el.cv = mk('canvas', 'display:block;cursor:pointer;touch-action:none');
    el.scroll.appendChild(el.cv);
    el.grid.append(el.names, el.scroll);
    el.bad = mk('div', 'flex:1 1 520px;padding:18px;border:1px dashed #4b3b6b;border-radius:8px;color:#e6defa');
    el.wheels = mk('div', 'display:grid;grid-template-columns:repeat(2,150px);gap:8px 10px;flex:0 0 auto');
    el.wcv = {};
    for (const w of FEEL_WHEELS) {
      const col = mk('div', 'display:flex;flex-direction:column;align-items:center;gap:1px');
      const cv = mk('canvas', 'width:150px;height:150px;cursor:crosshair'); cv.width = cv.height = 180;
      cv.title = w.title + ': round the wheel = which kind; ' + w.hint + '. It changes only its own part of the grid.';
      cv.addEventListener('click', (e) => { const at = feelPick(cv, w, e, WM); if (at) wheel(w.key, at); });
      col.append(mk('div', 'font:700 11px system-ui,sans-serif;letter-spacing:.08em;color:#e6defa', w.title), cv, mk('div', 'font-size:10.5px;color:#b9b2cc', w.hint));
      el.wcv[w.key] = cv; el.wheels.appendChild(col);
    }
    el.body.append(el.grid, el.bad, el.wheels);
    // foot: the MPL this grid is, and what just happened
    el.mpl = mk('div', 'font:12px ui-monospace,Menlo,monospace;color:#cfc6e6;white-space:nowrap;overflow-x:auto;padding:5px 8px;border:1px solid #2c2540;border-radius:6px;background:#100e17;margin-right:36px');
    el.mpl.title = 'The row\'s MPL as the grid writes it. Edit the text itself in the MPL Player.';
    el.msg = mk('div', 'font-size:12px;color:#e6defa;min-height:16px');
    el.box.append(el.head, el.body, el.mpl, el.msg);
    document.body.appendChild(el.box);
    // the pen on the grid
    const cellAt = (e) => {
      if (!M || M.bad) return null;
      const b = el.cv.getBoundingClientRect(), i = Math.floor((e.clientX - b.left) / CW), y = e.clientY - b.top - HEAD, r = Math.floor(y / RH);
      return y >= 0 && i >= 0 && i < M.N && r >= 0 && r < M.lanes.length ? { i, r } : null;
    };
    const put = (i) => { const s = M.steps[i]; if (drag.erase) s.notes.delete(drag.n); else s.notes.set(drag.n, pen); draw(); };
    el.cv.addEventListener('pointerdown', (e) => {
      const at = cellAt(e); if (!at) return;
      const n = M.lanes[at.r].note;
      drag = { r: at.r, n, erase: M.steps[at.i].notes.get(n) === pen };
      try { el.cv.setPointerCapture(e.pointerId); } catch (x) {}
      put(at.i);
    });
    el.cv.addEventListener('pointermove', (e) => { if (!drag) return; const at = cellAt(e); if (at && at.r === drag.r) put(at.i); });
    const end = () => { if (!drag) return; drag = null; commit(''); };
    el.cv.addEventListener('pointerup', end);
    el.cv.addEventListener('pointercancel', end);
    el.scroll.addEventListener('pointerenter', () => { over = true; });
    el.scroll.addEventListener('pointerleave', () => { over = false; });
  }
  function names() {
    const sig = M && !M.bad ? M.lanes.map(l => l.note).join(',') : '';
    if (sig === laneSig) return;
    laneSig = sig;
    el.names.textContent = '';
    if (!sig) return;
    el.names.appendChild(mk('div', 'height:' + HEAD + 'px;box-sizing:border-box;padding:4px 8px 0;font:600 10px system-ui,sans-serif;letter-spacing:.08em;color:#8f86a8', 'FILL A LANE'));
    for (const l of M.lanes) {
      const row = mk('div', 'height:' + RH + 'px;box-sizing:border-box;display:flex;align-items:center;gap:4px;padding:0 6px;border-top:1px solid #2c2540');
      row.append(mk('span', 'flex:0 0 9px;height:9px;border-radius:2px;background:' + l.hue), mk('span', 'flex:0 0 74px;font-size:12px;color:#e6e6e6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis', l.name));
      for (const [txt, every, offs, tip] of FILLS) {
        const b = mk('button', 'height:18px;padding:0 5px;border-radius:4px;border:1px solid #3a2f55;background:#221a33;color:#cfc6e6;cursor:pointer;font:10.5px system-ui,sans-serif', txt);
        b.type = 'button'; b.title = l.name + ': ' + tip + ', with the chosen pen.';
        b.addEventListener('click', () => fillLane(l.note, every, offs));
        row.appendChild(b);
      }
      const x = mk('button', 'height:18px;width:18px;padding:0;border-radius:4px;border:1px solid #3a2f55;background:#221a33;color:#cfc6e6;cursor:pointer;font:11px system-ui,sans-serif', '×');
      x.type = 'button'; x.title = 'Empty the ' + l.name + ' lane.';
      x.addEventListener('click', () => clearLane(l.note));
      row.appendChild(x);
      el.names.appendChild(row);
    }
  }
  function stepNow() {
    const d = D(), m = d && d.song();
    if (!m || !M || M.bad) return -1;
    const s = d.step(m, M.id);
    return s == null || s < 0 || s >= M.N ? -1 : Math.floor(s);
  }
  function draw() {
    if (!M || M.bad) return;
    const cv = el.cv, W = M.N * CW + 1, H = HEAD + M.lanes.length * RH + 1, k = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(W * k) || cv.height !== Math.round(H * k)) { cv.width = Math.round(W * k); cv.height = Math.round(H * k); cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
    const c = cv.getContext('2d');
    c.setTransform(k, 0, 0, k, 0, 0);
    c.clearRect(0, 0, W, H);
    for (let i = 0; i < M.N; i += 4) { c.fillStyle = (i / 4) % 2 ? '#1b1727' : '#211c31'; c.fillRect(i * CW, HEAD, 4 * CW, H - HEAD); }       // beats, light and dark
    c.font = '600 10px system-ui,sans-serif'; c.textBaseline = 'middle';
    for (let i = 0; i < M.N; i++) {                                                                                                          // the count
      const x = i * CW;
      if (i % 16 === 0) { c.fillStyle = '#e6defa'; c.fillText('Bar ' + (i / 16 + 1), x + 4, HEAD / 2); }
      else if (i % 4 === 0) { c.fillStyle = '#b9b2cc'; c.fillText(String((i % 16) / 4 + 1), x + 4, HEAD / 2); }
      else if (i % 4 === 2) { c.fillStyle = '#6f6788'; c.fillText('&', x + 4, HEAD / 2); }
      c.fillStyle = i % 16 === 0 ? 'rgba(192,132,252,.75)' : i % 4 === 0 ? '#4b3b6b' : '#2c2540';
      c.fillRect(x, i % 16 === 0 ? 0 : HEAD, 1, H);
    }
    c.fillStyle = '#2c2540';
    M.lanes.forEach((l, r) => c.fillRect(0, HEAD + r * RH, W, 1));
    M.lanes.forEach((l, r) => {
      for (let i = 0; i < M.N; i++) {
        const s = M.steps[i]; if (!s.notes.has(l.note)) continue;
        const dy = s.notes.get(l.note), soft = dy < 0, loud = dy > 0, lean = Math.max(-CW / 2, Math.min(CW / 2, s.ticks / 6 * CW));
        const x = i * CW + (soft ? 7 : 3) + lean, y = HEAD + r * RH + (soft ? 9 : loud ? 3 : 5), w = CW - (soft ? 13 : 5), h = RH - (soft ? 17 : loud ? 5 : 9);
        c.globalAlpha = soft ? 0.6 : 1; c.fillStyle = l.hue;
        c.beginPath(); if (c.roundRect) c.roundRect(x, y, w, h, 3); else c.rect(x, y, w, h); c.fill();
        if (loud) { c.fillStyle = '#fff'; c.fillRect(x + 2, y + 2, w - 4, 2); }                                                           // an accent wears a white bar
        c.globalAlpha = 1;
      }
    });
    if (lastStep >= 0) { c.fillStyle = 'rgba(0,230,118,.20)'; c.fillRect(lastStep * CW, 0, CW, H); c.fillStyle = '#00e676'; c.fillRect(lastStep * CW, 0, CW, 2); }
  }
  function paint(force) {
    if (!el || !open) return;
    const d = D(), ok = M && !M.bad;
    el.grid.style.display = ok ? 'flex' : 'none';
    el.bad.style.display = ok ? 'none' : 'block';
    el.bad.textContent = !d ? 'The MPL Player is not loaded.' : !M ? 'This song has no MPL, so there is no drum row to design. Pick a song whose Drums strip has an MPL button.' : (M.bad || '');
    const heard = !!(d && d.heard()), F = d ? d.feel() : null;
    const sig = [ok ? M.id + '|' + M.src : '-', heard, pen, stay, msg, el.bad.textContent].join('\u0001');
    if (force || sig !== headSig) {
      headSig = sig;
      el.sub.textContent = ok ? M.name + ' · ' + (M.N % 16 ? M.N + ' sixteenths' : (M.N / 16) + (M.N === 16 ? ' bar' : ' bars')) + ' · ' + Math.round(M.bpm) + ' bpm · every change sounds at once' : '';
      el.hear.textContent = heard ? 'Drums: MPL' : 'Drums play the stem — hear the MPL';
      el.hear.title = heard ? 'The Drums strip is playing its MPL, so you hear this grid.' : 'The Drums strip is playing the recording. Click to switch it to the MPL so you hear this grid.';
      el.hear.style.background = heard ? '#12301f' : '#4a2a12'; el.hear.style.borderColor = heard ? '#2ecc71' : '#ff9f43'; el.hear.style.color = heard ? '#9ff0bf' : '#ffd9ae';
      el.pen.forEach((b, k) => lit(b, PENS[k][0] === pen));
      lit(el.stay, stay);
      el.mpl.textContent = ok ? M.src : '';
      el.mpl.style.display = ok ? 'block' : 'none';
      el.msg.textContent = msg || (ok ? 'Click a square to put a hit in or take it out. Drag along a lane for several. The wheels each change their own part.' : '');
      names();
      draw();
    }
    const fs = F ? JSON.stringify(F) : '';
    if (F && fs !== feelSig) { feelSig = fs; for (const w of FEEL_WHEELS) feelDraw(el.wcv[w.key], w, F[w.key], WM); }
  }
  function tick() {
    if (!open) return;
    if (!drag) load(false);
    const s = stepNow();
    if (s !== lastStep) {
      lastStep = s; draw();
      // a long row scrolls with the playing bar, unless the pointer is on the grid (you are working there)
      const x = s * CW, sc = el.scroll;
      if (s >= 0 && !over && (x < sc.scrollLeft || x + CW > sc.scrollLeft + sc.clientWidth)) sc.scrollLeft = Math.floor(s / 16) * 16 * CW;
    }
    paint(false);
  }
  function toggle(on) {
    open = on == null ? !open : !!on;
    if (open && !el) build();
    if (!el) return;
    el.box.style.display = open ? 'flex' : 'none';
    clearInterval(timer); timer = null;
    if (open) { msg = ''; headSig = ''; feelSig = ''; laneSig = '\u0000'; load(true); paint(true); timer = setInterval(tick, 60); }
  }
  window.drumDesigner = { toggle, isOpen: () => open };
})();
