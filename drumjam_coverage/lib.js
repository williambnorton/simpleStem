/* lib.js — shared by score.js and explore.js: the songs cut into 8-bar stretches, each with its typical bar, and how patterns are compared.
   Patterns live on 192 ticks = two bars of four beats, 24 ticks to the beat. */
const fs = require('fs'), path = require('path');
const near = (x, y) => { const d = Math.abs(x - y) % 192; return Math.min(d, 192 - d) <= 2; };
function cmp(P, c, rot) {       // song pattern P against DrumJam pattern c ({K, S, G: ghost snares, optional}), P moved on by rot ticks
  const G = c.G || [], uk = new Uint8Array(c.K.length), us = new Uint8Array(c.S.length), ug = new Uint8Array(G.length);
  const take = (t, arr, used) => { const x = (t + rot) % 192; for (let i = 0; i < arr.length; i++) if (!used[i] && near(x, arr[i])) { used[i] = 1; return true; } return false; };
  let tp = 0, fn = 0, fp = 0;
  for (const t of P.K) { if (take(t, c.K, uk)) tp++; else fn++; }
  for (const t of P.S) { if (take(t, c.S, us) || take(t, G, ug)) tp++; else fn++; }
  for (let i = 0; i < uk.length; i++) if (!uk[i]) fp++;
  for (let i = 0; i < us.length; i++) if (!us[i]) fp++;
  return { err: (fn + fp) / 2, f1: tp ? 2 * tp / (2 * tp + fn + fp) : 0 };
}
const pass = process.env.F1ONLY ? (m) => m.f1 >= 0.8 - 1e-9 : (m) => m.err <= 1 + 1e-9 && m.f1 >= 0.8 - 1e-9;
/* the hits that are there in at least half of the bars */
function typical(bars) {
  const k = new Map(), s = new Map();
  for (const [K, S] of bars) { K.forEach(t => k.set(t, (k.get(t) || 0) + 1)); S.forEach(t => s.set(t, (s.get(t) || 0) + 1)); }
  const pick = (m) => [...m].filter(x => x[1] >= bars.length / 2).map(x => x[0]).sort((x, y) => x - y);
  return { K: pick(k), S: pick(s) };
}
const twice = (ts) => ts.flatMap(t => [t, t + 96]);
const STRETCH = 8;
/* some bars of a song as one pattern: their typical bar, in the three readings */
function shape(bars, at) {
  const drum = bars.filter(b => b[0].length + b[1].length), T = typical(drum), pairs = [];
  for (let k = 0; k + 1 < bars.length; k += 2) if (bars[k][0].length + bars[k][1].length + bars[k + 1][0].length + bars[k + 1][1].length) pairs.push([0, 1].map(j => bars[k][j].map(t => t / 2).concat(bars[k + 1][j].map(t => t / 2 + 48))));
  const H = typical(pairs);
  return { at, T, hits: T.K.length + T.S.length, key: T.K.join() + '|' + T.S.join() + '|' + H.K.join() + '|' + H.S.join(),
    read: { normal: { K: twice(T.K), S: twice(T.S) }, 'tempo x2': { K: T.K.map(t => 2 * t), S: T.S.map(t => 2 * t) }, 'tempo /2': { K: twice(H.K), S: twice(H.S) } } };
}
/* a song's stretches: every 8 bars in which at least 4 have kick or snare */
function stretches(seq) {
  const out = [];
  for (let i = 0; i < seq.length; i += STRETCH) { const bars = seq.slice(i, i + STRETCH); if (bars.filter(b => b[0].length + b[1].length).length >= STRETCH / 2) out.push(shape(bars, i)); }
  return out;
}
function load() {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'bars.json'), 'utf8')).map(r => {
    const o = { song: r.song, band: r.band, mpb: r.mpb, drumPattern: r.drumPattern, bpm: r.bpm, grade: r.grade, source: r.source };
    if (r.skip) { o.why = r.skip; return o; }
    o.st = stretches(r.seq);
    o.whole = shape(r.seq, 0);                       // the whole song as one pattern: its basic beat
    if (!o.st.length) o.why = 'no stretch of drums';
    return o;
  });
}
/* A: the grid as measured.  B: the bar may start on beat 3, or on the other bar of a two-bar beat.
   C: the bar may start on any beat, and the grid may run at half or at double the song's tempo. */
const TIERS = { A: [['normal'], [0]], B: [['normal'], [0, 48, 96, 144]], C: [['normal', 'tempo x2', 'tempo /2'], [0, 24, 48, 72, 96, 120, 144, 168]],
  L: [['normal', 'tempo x2', 'tempo /2'], Array.from({ length: 32 }, (x, i) => i * 6)] };      // L, for a recorded loop: it has no known bar line, so it may start on any sixteenth
function one(P, rd, rot, c) { const m = cmp(P, c, rot); if (rd === 'tempo x2') m.err *= 2; return m; }      // one song bar is two of DrumJam's there: the differences are counted per song bar
const usable = (w, rd) => w.read[rd].K.length + w.read[rd].S.length >= 2;
function best(w, C, tier) {
  let b = null;
  for (const rd of TIERS[tier][0]) { if (!usable(w, rd)) continue; const P = w.read[rd];
    for (const rot of TIERS[tier][1]) for (const c of C) { const m = one(P, rd, rot, c); if (!b || m.err < b.err - 1e-9 || (Math.abs(m.err - b.err) < 1e-9 && m.f1 > b.f1 + 1e-9)) b = { err: m.err, f1: m.f1, c, rd, rot }; } }
  return b;
}
const made = (w, c) => TIERS.C[0].some(rd => usable(w, rd) && TIERS.C[1].some(rot => pass(one(w.read[rd], rd, rot, c))));
const sixteen = (ts) => { let s = ''; for (let i = 0; i < 16; i++) s += ts.includes(i * 6) ? 'x' : ts.some(t => Math.floor(t / 6) === i) ? 't' : '.'; return s; };
/* DrumJam's patterns from the real code: every beat of the hierarchy, Busy 0..1 in steps of 0.05, Swing at 0, 25, 50, 75, 100% */
function drumjam(PUB) {
  const feel = require(PUB + '/drum-feel.js');
  const jam = fs.readFileSync(PUB + '/drum-jam.js', 'utf8'), a = jam.indexOf('const TREE = ['), b = jam.indexOf('\n  ];', a);
  const TREE = eval(jam.slice(a + 'const TREE = '.length, b + 4)), cands = new Map();
  TREE.forEach(g => g.beats.forEach(t => {
    for (let bi = 0; bi <= 20; bi++) for (const sw of [0, 0.25, 0.5, 0.75, 1]) {
      const busy = bi / 20, st = feel.feelSteps({ beat: { i: t.beat, r: busy }, cym: { i: t.cym[0], r: t.cym[1] }, swing: { i: t.swing[0], r: sw }, fill: { i: 0, r: 0 } }, 32);
      const K = [], S = [], G = [];
      st.forEach((x, i) => { const tk = ((i * 6 + x.ticks) % 192 + 192) % 192; for (const [n, dy] of x.notes) { if (n === 36) K.push(tk); else if (n === 38) (dy <= -2 ? G : S).push(tk); } });
      const key = K.join() + '|' + S.join() + '|' + G.join();
      if (!cands.has(key)) cands.set(key, { K, S, G, feel: g.feel, name: t.name, busy, swing: sw });
    }
  }));
  return { names: TREE.flatMap(g => g.beats.map(t => t.name)), C: [...cands.values()] };
}
module.exports = { cmp, pass, load, best, made, drumjam, sixteen, shape, TIERS };
