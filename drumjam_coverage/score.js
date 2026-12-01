/* score.js [public dir] [out.json] [fails] — can DrumJam make the drum patterns of the library?   (Bill 2026-12-01: the goal is 75% of the songs)
   THE SONGS: bars.json (extract.js): each song's kick and snare, bar by bar, from the kit stems.
   A STRETCH is 8 bars of a song; its pattern is its typical bar: the kick and snare hits that are in at least half of its bars.
   DRUMJAM MAKES A STRETCH when one of its patterns has the same kick and snare hits (within 2/24 of a beat) but for at most one
   hit per bar, and agrees at least 80% (F1). EXACT: no hit different. DrumJam's ghost snares count for nothing either way. Cymbals are not compared.
   A SONG, two ways: BASIC BEAT = DrumJam makes the typical bar of the whole song (the hits in at least half of all its bars);
   TWO THIRDS OF THE SONG = DrumJam makes at least two thirds of its stretches.
   The readings A, B, C of where the bar line is: see lib.js. */
const fs = require('fs'), path = require('path');
const { pass, load, best, drumjam, sixteen } = require('./lib.js');
const { names, C } = drumjam(path.resolve(process.argv[2] || path.join(__dirname, '../bt-construction-kit/public')));
const memo = new Map(), out = [], NEED = 2 / 3;
for (const o of load()) {
  if (!o.why) {
    o.n = o.st.length;
    for (const tier of 'ABC') { let ok = 0, exact = 0; const beats = {};
      for (const w of o.st) { const k = tier + w.key; if (!memo.has(k)) memo.set(k, best(w, C, tier)); const m = memo.get(k); w[tier] = m;
        if (m && pass(m)) { ok++; beats[m.c.name] = (beats[m.c.name] || 0) + 1; if (m.err < 1e-9) exact++; } }
      o[tier] = { ok: ok / o.n >= NEED - 1e-9, exact: exact / o.n >= NEED - 1e-9, made: ok, exactN: exact, beat: (Object.entries(beats).sort((x, y) => y[1] - x[1])[0] || [''])[0], beats: Object.keys(beats).length };
    }
    for (const tier of 'ABC') { const m = best(o.whole, C, tier); o[tier].basic = !!(m && pass(m)); o[tier].basicExact = !!(m && m.err < 1e-9); if (tier === 'C' && m) o.basicBeat = m.c.name; }
    o.basicK = sixteen(o.whole.T.K); o.basicS = sixteen(o.whole.T.S); delete o.whole;
    o.miss = o.st.filter(w => !(w.C && pass(w.C))).map(w => 'K ' + sixteen(w.T.K) + '  S ' + sixteen(w.T.S));
  }
  const st = o.st; delete o.st; out.push(o); o._st = st;
}
const pct = (n, d) => (100 * n / d).toFixed(1).padStart(5) + '%';
console.log('DrumJam: ' + names.length + ' beats in the hierarchy, ' + C.length + ' distinct two-bar patterns from the Busy and Swing sliders');
for (const [label, set] of [['WHOLE LIBRARY', out], ['MPB SONGLIST (songs the band\'s sheet has a singer or a drum pattern for)', out.filter(o => o.mpb)], ['SONGS WITH A SINGER MARK (GRADES.json)', out.filter(o => o.band)]]) {
  const ws = set.reduce((n, o) => n + (o.n || 0), 0);
  console.log(label + ' — ' + set.length + ' songs, ' + ws + ' stretches');
  for (const tier of 'ABC') console.log('   ' + tier + '  basic beat ' + pct(set.filter(o => o[tier] && o[tier].basic).length, set.length) + ' (exact ' + pct(set.filter(o => o[tier] && o[tier].basicExact).length, set.length) + ')   two thirds of the song ' + pct(set.filter(o => o[tier] && o[tier].ok).length, set.length) + ' (exact ' + pct(set.filter(o => o[tier] && o[tier].exact).length, set.length) + ')'
    + '   stretches made ' + pct(set.reduce((n, o) => n + (o[tier] ? o[tier].made : 0), 0), ws) + '   stretches exact ' + pct(set.reduce((n, o) => n + (o[tier] ? o[tier].exactN : 0), 0), ws));
}
const why = {}; out.filter(o => o.why).forEach(o => { why[o.why] = (why[o.why] || 0) + 1; }); console.log('cannot be compared (counted as not creatable): ' + JSON.stringify(why));
const use = {}; out.forEach(o => (o._st || []).forEach(w => { if (w.C && pass(w.C)) use[w.C.c.name] = (use[w.C.c.name] || 0) + 1; }));
console.log('stretches each beat makes (reading C): ' + names.map(n => n + ' ' + (use[n] || 0)).join(' · '));
const bb = {}; out.filter(o => o.C && o.C.basic).forEach(o => { bb[o.basicBeat] = (bb[o.basicBeat] || 0) + 1; }); console.log('songs whose basic beat each beat makes (C): ' + names.map(n => n + ' ' + (bb[n] || 0)).join(' · '));
const sh = [0, 0, 0, 0]; out.filter(o => o.C).forEach(o => { const f = o.C.made / o.n; sh[f >= NEED - 1e-9 ? 3 : f >= 0.5 ? 2 : f > 0 ? 1 : 0]++; }); console.log('songs by how much DrumJam makes (C): two thirds or more ' + sh[3] + ' · half to two thirds ' + sh[2] + ' · less than half ' + sh[1] + ' · nothing ' + sh[0]);
if (process.argv[4] === 'fails') { const f = new Map(); out.forEach(o => (o.miss || []).forEach(k => { const x = f.get(k) || { n: 0, songs: new Set() }; x.n++; x.songs.add(o.song.slice(0, 16)); f.set(k, x); }));
  [...f].sort((x, y) => y[1].songs.size - x[1].songs.size || y[1].n - x[1].n).slice(0, 45).forEach(([k, x]) => console.log(String(x.n).padStart(4) + ' stretches ' + String(x.songs.size).padStart(3) + ' songs  ' + k + '   ' + [...x.songs].slice(0, 3).join('; '))); }
out.forEach(o => { delete o._st; });
fs.writeFileSync(path.join(__dirname, process.argv[3] || 'coverage.json'), JSON.stringify(out, null, 1));
