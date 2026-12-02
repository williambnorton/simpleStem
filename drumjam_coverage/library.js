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
    p.songs.push({ f: r.song, title: r.name || r.song, artist: r.artist || '', bpm: Math.round(r.bpm || 120), t: r.t8[g.best.i / 8], n: g.n, of: total, mpb: !!r.mpb, H: g.best.H });
    pats.set(g.key, p);
  });
}
const list = [...pats.values()].map(p => {
  const hc = new Map(); p.songs.forEach(s => { const k = s.H.join(); hc.set(k, (hc.get(k) || 0) + 1); });
  p.H = (([...hc].sort((a, b) => b[1] - a[1])[0] || [''])[0]).split(',').filter(Boolean).map(Number);      // the hat most of its songs play
  p.songs.sort((a, b) => b.n / b.of - a.n / a.of); p.songs.forEach(s => { delete s.H; });
  return p;
}).sort((a, b) => b.songs.length - a.songs.length || b.K.length + b.S.length - a.K.length - a.S.length);
fs.writeFileSync(OUT, JSON.stringify({ made_at: new Date().toISOString(), songs: new Set(list.flatMap(p => p.songs.map(s => s.f))).size, patterns: list }) + '\n');
console.log(list.length + ' patterns from ' + new Set(list.flatMap(p => p.songs.map(s => s.f))).size + ' songs; shared by 2 or more songs: ' + list.filter(p => p.songs.length > 1).length + '; top: ' + list.slice(0, 8).map(p => p.songs.length).join(', '));
