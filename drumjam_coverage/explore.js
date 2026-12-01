/* explore.js [public dir] [n] — which bars would make the most stretches DrumJam does not make yet?
   Greedy: each step takes the stretch pattern (as measured) that makes the most stretches not yet made, by itself, with no slider. */
const path = require('path');
const { pass, load, best, made, drumjam, sixteen } = require('./lib.js');
const { C } = drumjam(path.resolve(process.argv[2] || path.join(__dirname, '../bt-construction-kit/public')));
const uniq = new Map(); let all = 0;
for (const o of load()) for (const w of (o.st || [])) { all++; const u = uniq.get(w.key) || { w, n: 0, songs: new Set() }; u.n++; u.songs.add(o.song.slice(0, 14)); uniq.set(w.key, u); }
const U = [...uniq.values()].filter(u => { const m = best(u.w, C, 'C'); return !(m && pass(m)); });
let left = U.reduce((n, u) => n + u.n, 0);
console.log(all + ' stretches, not made yet: ' + left + ' (' + U.length + ' different patterns)');
const pool = U.filter(u => u.n >= 2 && u.w.hits >= 2 && [...u.w.T.K, ...u.w.T.S].every(t => t % 6 === 0)).map(u => ({ K: u.w.read.normal.K, S: u.w.read.normal.S, T: u.w.T }));
const seen = new Set(), PL = pool.filter(p => { const k = p.T.K.join() + '|' + p.T.S.join(); if (seen.has(k)) return false; seen.add(k); return true; });
const M = PL.map(c => U.map(u => made(u.w, c)));
const done = new Set();
for (let n = 1; n <= (+process.argv[3] || 30); n++) {
  let bi = -1, bg = 0; M.forEach((row, i) => { let g = 0; row.forEach((v, j) => { if (v && !done.has(j)) g += U[j].n; }); if (g > bg) { bg = g; bi = i; } });
  if (bi < 0) break; const songs = new Set(); M[bi].forEach((v, j) => { if (v && !done.has(j)) { done.add(j); U[j].songs.forEach(s => songs.add(s)); } });
  left -= bg;
  console.log(String(n).padStart(2) + ' +' + String(bg).padStart(4) + ' stretches in ' + String(songs.size).padStart(3) + ' songs → ' + (100 * (all - left) / all).toFixed(1) + '%   K ' + sixteen(PL[bi].T.K) + '  S ' + sixteen(PL[bi].T.S) + '   ' + [...songs].slice(0, 4).join('; '));
}
