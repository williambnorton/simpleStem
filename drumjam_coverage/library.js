/* library.js <out DRUM_PATTERNS.json> — the drum patterns of the song library, for the DrumJam tab (Bill 2026-12-01:
   "a library of drum patterns from all of the songs - I would like to audition the sections, give you thumbs up, thumbs down").
   Reads bars.json (extract.js). For every song: its groove = the typical bar (kick, snare, hat) of its commonest 8-bar stretch,
   and a second one when another groove holds a quarter of the song or more. Songs with the same kick and snare share one pattern.
   Each song gives the spot where it plays the groove most evenly, so its drum stem can be auditioned there. */
const fs = require('fs'), path = require('path');
const songs = JSON.parse(fs.readFileSync(path.join(__dirname, 'bars.json'), 'utf8')), OUT = process.argv[2];
const typ = (bars, i) => { const m = new Map(); bars.forEach(b => b[i].forEach(t => m.set(t, (m.get(t) || 0) + 1))); return [...m].filter(x => x[1] >= bars.length / 2).map(x => x[0]).sort((x, y) => x - y); };
const pats = new Map();
for (const r of songs) {
  if (r.skip || r.source !== 'kit stems') continue;
  const groups = new Map(); let total = 0;
  for (let i = 0; i < r.seq.length; i += 8) {
    const bars = r.seq.slice(i, i + 8), drum = bars.filter(b => b[0].length + b[1].length); if (drum.length < 4) continue;
    const K = typ(drum, 0), S = typ(drum, 1); if (K.length + S.length < 2) continue;
    const key = K.join() + '|' + S.join(), even = drum.filter(b => b[0].join() === K.join() && b[1].join() === S.join()).length;
    const g = groups.get(key) || { key, K, S, n: 0, best: null }; g.n++; total++;
    if (!g.best || even > g.best.even) g.best = { even, i, H: typ(drum, 2) };
    groups.set(key, g);
  }
  const top = [...groups.values()].sort((a, b) => b.n - a.n);
  top.slice(0, 2).forEach((g, rank) => {
    if (rank === 1 && g.n < Math.max(2, total / 4)) return;
    const p = pats.get(g.key) || { id: g.key, K: g.K, S: g.S, songs: [] };
    p.songs.push({ f: r.song, title: r.name || r.song, artist: r.artist || '', bpm: Math.round(r.bpm || 120), t: r.tb[g.best.i], n: g.n, of: total, mpb: !!r.mpb, H: g.best.H });
    pats.set(g.key, p);
  });
}
/* THE DRUM SPIRAL (Bill 2026-12-01: "Each song probably has only 3 sections repeated - find those drum stems for those 3 sections
   so each song has 3 or so sections of drums to play"): for every song, the three kinds of section (Verse, Chorus, Bridge ...) that
   hold most of its bars and have drums; of each, the four bars in a row that are closest to that kind's typical kick and snare bar.
   t and t1 are where those bars start and end in the drum stem, on the song's beat grid, so they loop.
   2026-12-02: up to five kinds a song (the spiral shows as many as its "sections" control says), and the song's key (from its
   kick MPL, kept in kit/ by extract.js) for the spiral's order by key. */
/* 2026-12-02: the song's release year and genre for the spiral's filter buttons and its Newest / Oldest orders, from
   song_tags.json beside this file (filled in by Claude from what it knows of the songs; correct it there). */
const TAGS = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'song_tags.json'), 'utf8')).songs || {}; } catch (e) { return {}; } })();
const keyOf = (song) => { try { return String(JSON.parse(fs.readFileSync(path.join(__dirname, 'kit', song, 'kick_MPL.json'), 'utf8')).key || ''); } catch (e) { return ''; } };
const spiral = [];
for (const r of songs) {
  if (r.skip || r.source !== 'kit stems') continue;
  const barAt = (t) => { let b = 0; for (let i = 1; i < r.tb.length; i++) if (Math.abs(r.tb[i] - t) < Math.abs(r.tb[b] - t)) b = i; return b; };
  const kinds = new Map();
  for (const x of r.sections) { const b0 = barAt(x.t0), b1 = Math.min(r.seq.length, b0 + Math.round(x.bars)); if (!x.kind || b1 - b0 < 2) continue; const k = kinds.get(x.kind) || { kind: x.kind, spans: [], bars: 0 }; k.spans.push([b0, b1]); k.bars += b1 - b0; kinds.set(x.kind, k); }
  if (!kinds.size) kinds.set('Song', { kind: 'Song', spans: [[0, r.seq.length]], bars: r.seq.length });
  const sec = [];
  for (const k of [...kinds.values()].sort((a, b) => b.bars - a.bars)) {
    const all = k.spans.flatMap(([a, b]) => r.seq.slice(a, b)).filter(b => b[0].length + b[1].length); if (all.length < 2) continue;
    const K = typ(all, 0), S = typ(all, 1); if (K.length + S.length < 2) continue;
    let best = null;
    for (const [a, b] of k.spans) { const n = Math.min(4, b - a); for (let i = a; i + n <= b; i++) { const w = r.seq.slice(i, i + n), even = w.filter(x => x[0].join() === K.join() && x[1].join() === S.join()).length, drum = w.filter(x => x[0].length + x[1].length).length;
      if (drum >= n - 1 && (!best || even * 4 / n > best.score)) best = { score: even * 4 / n, i, n }; } }
    if (!best) continue;
    sec.push({ kind: k.kind, id: K.join() + '|' + S.join(), K, S, t: r.tb[best.i], t1: r.tb[best.i + best.n], n: best.n, even: Math.round(best.score), bars: k.bars });
    if (sec.length === 5) break;
  }
  if (sec.length) spiral.push({ f: r.song, title: r.name || r.song, artist: r.artist || '', bpm: Math.round(r.bpm || 120), mpb: !!r.mpb, key: keyOf(r.song), year: (TAGS[r.song] || {}).year || null, genre: (TAGS[r.song] || {}).genre || '', of: r.seq.length, sec });
}
spiral.sort((a, b) => a.bpm - b.bpm || a.title.localeCompare(b.title));
const list = [...pats.values()].map(p => {
  const hc = new Map(); p.songs.forEach(s => { const k = s.H.join(); hc.set(k, (hc.get(k) || 0) + 1); });
  p.H = (([...hc].sort((a, b) => b[1] - a[1])[0] || [''])[0]).split(',').filter(Boolean).map(Number);      // the hat most of its songs play
  p.songs.sort((a, b) => b.n / b.of - a.n / a.of); p.songs.forEach(s => { delete s.H; });
  return p;
}).sort((a, b) => b.songs.length - a.songs.length || b.K.length + b.S.length - a.K.length - a.S.length);
fs.writeFileSync(OUT, JSON.stringify({ made_at: new Date().toISOString(), songs: new Set(list.flatMap(p => p.songs.map(s => s.f))).size, patterns: list, spiral }) + '\n');
console.log('spiral: ' + spiral.length + ' songs, ' + spiral.reduce((n, s) => n + s.sec.length, 0) + ' sections; ' + [1, 2, 3, 4, 5].map(k => spiral.filter(s => s.sec.length === k).length + ' with ' + k).join(', '));
console.log(list.length + ' patterns from ' + new Set(list.flatMap(p => p.songs.map(s => s.f))).size + ' songs; shared by 2 or more songs: ' + list.filter(p => p.songs.length > 1).length + '; top: ' + list.slice(0, 8).map(p => p.songs.length).join(', '));
