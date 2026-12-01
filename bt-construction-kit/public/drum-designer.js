/* drum-designer.js — THE DRUM DESIGNER (Bill 2026-12-01: "create a drum designer"; his choices: built in
   Mark5, beats for a jam). The drum row the song is playing (or the drum row open in the MPL Player's editor):
     the drum machine  a hierarchy of settings: feel, then beat, then how much (simple, medium, busy). One click
                       on a leaf sets kick and snare, the time-keeping cymbal and the swing together. FILL is a
                       second short list: which fill, and how long. A choice changes only its own part of the
                       grid: hand-drawn toms, crashes and (for a beat) the fill stay.
     the step grid     a lane for each drum, a column for each sixteenth. Click or drag to put hits in and take
                       them out with the chosen pen (Hit, Loud ^, Soft v). A hit that swings is drawn leaning.
     lane buttons      1/4, 1/8, 1/16 and 3+3+2 (the dotted walk) fill a lane in one click; x empties it.
   THE WINDOW (Bill 2026-12-01: "I want the MPL Player and the drum designer to be in separate larger pane";
   his choices: a window of their own, one pane, side by side). The Designer button opens a browser window with
   the MPL Player on the left and the designer on the right; closing it puts the MPL Player back in the page.
   The code keeps running in the Performer page, so that page has to stay open. If the browser refuses the
   window, the designer opens over the page as before.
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
  const CYMS = new Set([42, 44, 46, 51, 53, 54]);            // the time-keeping lanes a beat writes
  const PENS = [[0, 'Hit', 'A click puts in a plain hit.'], [1, 'Loud', 'A click puts in an accent (^).'], [-1, 'Soft', 'A click puts in a ghost note (v).']];
  const FILLS = [['1/4', 4, [0], 'a hit on every beat'], ['1/8', 2, [0], 'a hit on every eighth'], ['1/16', 1, [0], 'a hit on every sixteenth'], ['3+3+2', 8, [0, 3, 6], 'the dotted walk: dotted eighth, dotted eighth, eighth']];
  /* THE HIERARCHY: feel → beat → how much. beat = the row of FEEL_BEATS; cym and swing = [spoke, how far out]
     on the CYMBAL and SWING wheels of drum-feel.js (cym: under 0.3 quarters, under 0.7 eighths, above sixteenths). */
  const TREE = [
    { feel: 'Straight', beats: [
      { name: 'Backbeat', beat: 0, cym: [0, 0.5], swing: [0, 0], says: 'kick on 1 and 3, snare on 2 and 4, closed hat in eighths' },
      { name: 'Four on the floor', beat: 1, cym: [1, 0.5], swing: [0, 0], says: 'kick on every beat, open hat on the off-beats' },
      { name: 'Half-time', beat: 2, cym: [0, 0.5], swing: [0, 0], says: 'one snare a bar, on 3' }] },
    { feel: 'Swung', beats: [
      { name: 'Blues shuffle', beat: 3, cym: [2, 0.5], swing: [0, 1], says: 'ride in shuffled eighths, kick pick-ups where a shuffle puts them' },
      { name: 'Swing 8ths', beat: 0, cym: [0, 0.5], swing: [0, 0.65], says: 'a backbeat with the off-beat eighths late' },
      { name: 'Swing 16ths', beat: 0, cym: [0, 0.85], swing: [1, 0.7], says: 'sixteenth hats, every second one late' },
      { name: 'Triplets (12/8)', beat: 3, cym: [2, 0.85], swing: [2, 0.6], says: 'three ride hits to the beat' }] },
    { feel: 'Dotted', beats: [
      { name: 'Dotted kick (3+3+2)', beat: 4, cym: [0, 0.5], swing: [0, 0], says: 'the kick walks in dotted eighths under a backbeat' }] },
    { feel: 'Train', beats: [
      { name: 'Train', beat: 5, cym: [4, 0.15], swing: [0, 0], says: 'snare on every "and", pedal hat on the beat' }] },
    { feel: 'Leaning', beats: [
      { name: 'Laid back', beat: 0, cym: [0, 0.5], swing: [3, 0.7], says: 'a backbeat with the snare a little late' },
      { name: 'Pushed', beat: 0, cym: [0, 0.5], swing: [4, 0.7], says: 'a backbeat with the kick a little early' }] },
  ];
  const AMOUNTS = [['simple', 0.15], ['medium', 0.5], ['busy', 0.9]];
  const FILL_KINDS = ['Snare', 'Toms down', 'Toms up', 'Snare → toms', 'Stops'];      // the FILL wheel's spokes, in its order
  const FILL_LENS = [['1 beat', 0.3], ['2 beats', 0.6], ['1 bar', 0.9]];
  const CW = 24, RH = 26, HEAD = 22;
  let el = null, open = false, win = null, M = null, pen = 0, stay = false, drag = null, over = false, msg = '', lastStep = -2, timer = null, headSig = '', laneSig = '';
  let pick = null, fill = { kind: -1, len: 0 };              // the leaf chosen (feel, beat, amount indexes) and the fill

  const mk = (tag, css, txt) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; };
  const BTN = 'padding:3px 9px;border-radius:5px;border:1px solid #4b3b6b;background:#221a33;color:#e6defa;cursor:pointer;font:12px system-ui,sans-serif';
  const CHIP = 'height:20px;padding:0 7px;border-radius:10px;border:1px solid #3a2f55;background:#221a33;color:#cfc6e6;cursor:pointer;font:11px system-ui,sans-serif;white-space:nowrap';
  const lit = (b, on) => { b.style.background = on ? '#c084fc' : '#221a33'; b.style.color = on ? '#15131c' : (b.dataset.dim ? '#cfc6e6' : '#e6defa'); b.style.borderColor = on ? '#c084fc' : (b.dataset.dim ? '#3a2f55' : '#4b3b6b'); };
  const lane = (n) => ({ note: n, name: (NAMES[n] || ['Note ' + n])[0], hue: HUE[(NAMES[n] || [0, 'perc'])[1]] });
  const rank = (n) => { const k = ORDER.indexOf(n); return k < 0 ? 100 + n : k; };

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
  /* a setting chosen: next holds the parts it sets ({ beat, cym, swing } for a leaf, { fill } for the fill list),
     as places on the feel wheels. Only those parts of the grid change. */
  function setFeel(next, note) {
    const d = D();
    if (!d || !M || M.bad) return false;
    const F0 = JSON.parse(JSON.stringify(d.feel()));
    for (const k of Object.keys(next)) d.setFeel(k, next[k]);
    const F = d.feel(), N = M.N, L0 = feelFillLen(F0, N), L = feelFillLen(F, N);
    const A = feelSteps(F, N), plain = feelSteps(Object.assign({}, F, { fill: { i: F.fill.i, r: 0 } }), N);
    const mine = (n) => (!!next.beat && (n === 36 || n === 38)) || (!!next.cym && CYMS.has(n));
    M.steps.forEach((s, i) => {
      const inFill = i >= N - L;
      if (next.fill) {
        if (inFill) s.notes = new Map(A[i].notes); else if (i >= N - L0) s.notes = new Map(plain[i].notes);
        if (i === 0 && !inFill) { if (L > 0) s.notes.set(49, 0); else if (L0 > 0) s.notes.delete(49); }      // the crash that answers the fill
      }
      if ((next.beat || next.cym) && !inFill) {
        for (const n of [...s.notes.keys()]) if (mine(n)) s.notes.delete(n);
        for (const [n, dy] of plain[i].notes) if (mine(n)) s.notes.set(n, dy);
      }
      if (next.swing || F.swing.r >= 0.12) s.ticks = feelTicks(F, i, s.notes);
    });
    const seen = new Set(M.lanes.map(l => l.note));
    M.steps.forEach(s => s.notes.forEach((dy, n) => { if (!seen.has(n)) { seen.add(n); M.lanes.push(lane(n)); } }));
    M.lanes.sort((a, b) => rank(a.note) - rank(b.note));
    commit(note);
    return true;
  }
  function chooseBeat(g, b, a) {
    const t = TREE[g].beats[b];
    if (setFeel({ beat: { i: t.beat, r: AMOUNTS[a][1] }, cym: { i: t.cym[0], r: t.cym[1] }, swing: { i: t.swing[0], r: t.swing[1] } },
                TREE[g].feel + ' › ' + t.name + ' › ' + AMOUNTS[a][0] + ': ' + t.says + '.')) pick = { g, b, a };
    paint(true);
  }
  function chooseFill(kind, len) {
    const d = D(); if (!d) return;
    const cur = d.feel().fill;
    if (setFeel({ fill: { i: kind < 0 ? cur.i : kind, r: kind < 0 ? 0 : FILL_LENS[len][1] } },
                kind < 0 ? 'No fill.' : 'Fill: ' + FILL_KINDS[kind] + ', the last ' + FILL_LENS[len][0] + ' of the row.')) fill = { kind, len };
    paint(true);
  }

  /* ── the screen ─────────────────────────────────────────────────────────────────────────── */
  const FLOAT = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9100;max-height:88vh;';
  const DOCK = 'position:static;flex:1 1 0;min-width:0;height:100%;box-sizing:border-box;';
  const BOX = 'flex-direction:column;gap:8px;padding:10px 12px;background:#15131c;color:#e6e6e6;border:1px solid #c084fc;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.6);font:13px/1.35 system-ui,sans-serif';
  function build() {
    el = { box: mk('div', FLOAT + 'display:none;' + BOX) };
    el.box.id = 'drum-designer';
    el.box.addEventListener('click', (e) => { const b = e.target && e.target.closest ? e.target.closest('button') : null; if (b) b.blur(); });   // Space stays play / pause
    // head: what is on the bench, then the tools
    el.head = mk('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:8px');
    el.title = mk('div', 'font:700 14px system-ui,sans-serif;letter-spacing:.04em;color:#e6defa', 'DRUM DESIGNER');
    el.sub = mk('div', 'flex:1 1 80px;min-width:0;color:#b9b2cc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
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
    // body: the drum machine's settings, the grid beside them
    el.body = mk('div', 'display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start;overflow:auto;min-height:0;flex:1 1 auto');
    el.tree = mk('div', 'flex:0 0 292px;display:flex;flex-direction:column;gap:2px;border:1px solid #2c2540;border-radius:8px;background:#1b1727;padding:8px');
    el.tree.appendChild(mk('div', 'font:700 11px system-ui,sans-serif;letter-spacing:.08em;color:#e6defa', 'DRUM MACHINE'));
    el.now = mk('div', 'font-size:12px;color:#b9b2cc;min-height:32px;margin-bottom:4px');
    el.tree.appendChild(el.now);
    el.leaf = [];                                            // { g, b, a, btn }
    el.groups = TREE.map((grp, g) => {
      const head = mk('button', 'display:block;width:100%;text-align:left;padding:4px 2px;border:0;border-top:1px solid #2c2540;background:none;color:#e6defa;cursor:pointer;font:700 12px system-ui,sans-serif');
      head.type = 'button'; head.title = 'Show or hide the ' + grp.feel + ' beats.';
      const list = mk('div', 'display:flex;flex-direction:column;gap:3px;padding:0 0 5px 12px');
      const state = { head, list, feel: grp.feel, shut: false };
      head.addEventListener('click', () => { state.shut = !state.shut; list.style.display = state.shut ? 'none' : 'flex'; paint(true); });
      grp.beats.forEach((t, b) => {
        const row = mk('div', 'display:flex;align-items:center;gap:4px');
        const name = mk('span', 'flex:1 1 0;min-width:0;font-size:12px;color:#e6e6e6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis', t.name);
        name.title = t.name + ': ' + t.says + '.';
        row.appendChild(name);
        AMOUNTS.forEach(([word], a) => {
          const btn = mk('button', CHIP, word); btn.type = 'button'; btn.dataset.dim = '1';
          btn.title = grp.feel + ' › ' + t.name + ' › ' + word + ': ' + t.says + '. Sets kick, snare, the time-keeping cymbal and the swing; toms, crashes and the fill stay.';
          btn.addEventListener('click', () => chooseBeat(g, b, a));
          row.appendChild(btn); el.leaf.push({ g, b, a, btn });
        });
        list.appendChild(row);
      });
      el.tree.append(head, list);
      return state;
    });
    el.tree.appendChild(mk('div', 'margin-top:4px;padding-top:6px;border-top:1px solid #2c2540;font:700 11px system-ui,sans-serif;letter-spacing:.08em;color:#e6defa', 'FILL'));
    el.fillRow = mk('div', 'display:flex;flex-wrap:wrap;gap:4px');
    el.fillBtn = [-1, 0, 1, 2, 3, 4].map((kind) => {
      const btn = mk('button', CHIP, kind < 0 ? 'none' : FILL_KINDS[kind].toLowerCase()); btn.type = 'button'; btn.dataset.dim = '1';
      btn.title = kind < 0 ? 'No fill: the end of the row plays the beat.' : 'End the row with this fill. The rest of the grid stays.';
      btn.addEventListener('click', () => chooseFill(kind, fill.len));
      el.fillRow.appendChild(btn); return { kind, btn };
    });
    el.lenRow = mk('div', 'display:flex;gap:4px;align-items:center;margin-top:3px');
    el.lenRow.appendChild(mk('span', 'font-size:11px;color:#8f86a8', 'how long'));
    el.lenBtn = FILL_LENS.map(([word], len) => {
      const btn = mk('button', CHIP, word); btn.type = 'button'; btn.dataset.dim = '1';
      btn.title = 'The fill takes the last ' + word + ' of the row.';
      btn.addEventListener('click', () => { if (fill.kind < 0) { fill.len = len; paint(true); } else chooseFill(fill.kind, len); });
      el.lenRow.appendChild(btn); return { len, btn };
    });
    el.tree.append(el.fillRow, el.lenRow);
    el.grid = mk('div', 'display:flex;flex:1 1 520px;min-width:0;border:1px solid #2c2540;border-radius:8px;background:#1b1727');
    el.names = mk('div', 'flex:0 0 auto;border-right:1px solid #2c2540');
    el.scroll = mk('div', 'flex:1 1 0;min-width:0;overflow-x:auto;overflow-y:hidden');
    el.cv = mk('canvas', 'display:block;cursor:pointer;touch-action:none');
    el.scroll.appendChild(el.cv);
    el.grid.append(el.names, el.scroll);
    el.bad = mk('div', 'flex:1 1 520px;padding:18px;border:1px dashed #4b3b6b;border-radius:8px;color:#e6defa');
    el.body.append(el.tree, el.grid, el.bad);
    // foot: the MPL this grid is, and what just happened
    el.mpl = mk('div', 'flex:0 0 auto;font:12px ui-monospace,Menlo,monospace;color:#cfc6e6;white-space:nowrap;overflow-x:auto;padding:5px 8px;border:1px solid #2c2540;border-radius:6px;background:#100e17;margin-right:36px');
    el.mpl.title = 'The row\'s MPL as the grid writes it. Edit the text itself in the MPL Player.';
    el.msg = mk('div', 'flex:0 0 auto;font-size:12px;color:#e6defa;min-height:16px');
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
    const cv = el.cv, W = M.N * CW + 1, H = HEAD + M.lanes.length * RH + 1, k = (cv.ownerDocument.defaultView || window).devicePixelRatio || 1;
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
    const heard = !!(d && d.heard());
    const sig = [ok ? M.id + '|' + M.src : '-', heard, pen, stay, msg, el.bad.textContent, pick ? pick.g + '.' + pick.b + '.' + pick.a : '', fill.kind, fill.len, !!win].join('\u0001');
    if (!force && sig === headSig) return;
    headSig = sig;
    el.sub.textContent = ok ? M.name + ' · ' + (M.N % 16 ? M.N + ' sixteenths' : (M.N / 16) + (M.N === 16 ? ' bar' : ' bars')) + ' · ' + Math.round(M.bpm) + ' bpm · every change sounds at once' : '';
    el.hear.textContent = heard ? 'Drums: MPL' : 'Drums play the stem — hear the MPL';
    el.hear.title = heard ? 'The Drums strip is playing its MPL, so you hear this grid.' : 'The Drums strip is playing the recording. Click to switch it to the MPL so you hear this grid.';
    el.hear.style.background = heard ? '#12301f' : '#4a2a12'; el.hear.style.borderColor = heard ? '#2ecc71' : '#ff9f43'; el.hear.style.color = heard ? '#9ff0bf' : '#ffd9ae';
    el.pen.forEach((b, k) => lit(b, PENS[k][0] === pen));
    lit(el.stay, stay);
    el.close.style.display = win ? 'none' : '';
    el.groups.forEach((g, k) => { g.head.textContent = (g.shut ? '▸ ' : '▾ ') + g.feel + (pick && pick.g === k && g.shut ? '  ·  ' + TREE[k].beats[pick.b].name + ', ' + AMOUNTS[pick.a][0] : ''); });
    el.leaf.forEach(x => lit(x.btn, !!pick && pick.g === x.g && pick.b === x.b && pick.a === x.a));
    el.fillBtn.forEach(x => lit(x.btn, fill.kind === x.kind));
    el.lenBtn.forEach(x => lit(x.btn, fill.len === x.len));
    el.now.textContent = (pick ? TREE[pick.g].feel + ' › ' + TREE[pick.g].beats[pick.b].name + ' › ' + AMOUNTS[pick.a][0] : 'Pick a feel, a beat and how much.')
      + (fill.kind < 0 ? ' · no fill' : ' · fill: ' + FILL_KINDS[fill.kind].toLowerCase() + ', ' + FILL_LENS[fill.len][0]);
    el.mpl.textContent = ok ? M.src : '';
    el.mpl.style.display = ok ? 'block' : 'none';
    el.msg.textContent = msg || (ok ? 'Pick a beat on the left, or click a square to put a hit in or take it out. Drag along a lane for several.' : '');
    names();
    draw();
  }
  function tick() {
    if (!open) return;
    if (win && win.closed) { shut(); return; }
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
  function show(on) {
    open = on;
    el.box.style.display = open ? 'flex' : 'none';
    clearInterval(timer); timer = null;
    if (open) { msg = ''; headSig = ''; laneSig = '\u0000'; load(true); paint(true); timer = setInterval(tick, 60); }
  }
  /* the window: MPL Player on the left, the designer on the right */
  function launch() {
    const d = D();
    if (!d || !d.dock) return false;
    let w = null;
    const sw = Math.max(1100, Math.min(2600, (screen.availWidth || 1700) - 80)), sh = Math.max(700, Math.min(1300, (screen.availHeight || 1000) - 80));   // as large as the display lets it be, to a point
    try { w = window.open('', 'mark5-mpl-drums', 'popup=yes,width=' + sw + ',height=' + sh + ',left=40,top=40'); } catch (e) {}
    if (!w) return false;
    const doc = w.document;
    doc.open(); doc.write('<!doctype html><html style="height:100%;color-scheme:dark"><head><meta charset="utf-8"><title>Mark5 · MPL Player and Drum Designer</title></head>' +
      '<body style="margin:0;height:100%;box-sizing:border-box;padding:10px;display:flex;gap:10px;background:#0c0a11;color:#e6e6e6;font:13px/1.35 system-ui,sans-serif;overflow:hidden"></body></html>'); doc.close();
    const left = doc.createElement('div'), right = doc.createElement('div');
    left.style.cssText = 'flex:0 1 44%;min-width:380px;max-width:900px;min-height:0;display:flex';
    right.style.cssText = 'flex:1 1 0;min-width:0;min-height:0;display:flex';
    doc.body.append(left, right);
    win = w;
    left.appendChild(d.dock(true));
    el.box.style.cssText = DOCK + 'display:flex;' + BOX;
    right.appendChild(el.box);
    // keys pressed in the window are the Performer's keys (Space = play / pause), except while typing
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
  function shut() {                                          // the window is gone, or going: the MPL Player goes back to the page
    const w = win, d = D();
    win = null;
    if (el) { el.box.style.cssText = FLOAT + 'display:none;' + BOX; document.body.appendChild(el.box); show(false); }
    if (d && d.dock) d.dock(false);
    try { if (w && !w.closed) w.close(); } catch (e) {}
  }
  function toggle(on) {
    if (win && !win.closed) { if (on === false) shut(); else { try { win.focus(); } catch (e) {} } return; }
    const want = on == null ? !open : !!on;
    if (!el) build();
    if (want && launch()) return;
    show(want);                                              // no window (the browser refused it): over the page
    if (want) { msg = 'The browser did not open a window, so the designer is over the page. Allow pop-ups for this page to get the window.'; paint(true); }
  }
  window.addEventListener('pagehide', () => { try { if (win && !win.closed) win.close(); } catch (e) {} });
  window.drumDesigner = { toggle, isOpen: () => open, inWindow: () => !!(win && !win.closed) };
})();
