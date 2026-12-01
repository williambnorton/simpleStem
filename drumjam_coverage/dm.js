/* dm.js <DRUM_MACHINE dir> <Drive STEMS> [public dir] — the band's drum-machine patterns (the Drums column of the MPB songlist,
   "<pattern>@<tempo>", recorded as DRUM_MACHINE/<pattern>@<tempo>.m4a): can DrumJam make each one?
   One recording of each pattern number is written out with drumscribe.py (kick, snare, hat on its own beat grid); its typical bar
   is compared with DrumJam's patterns as score.js compares a song, but a loop may start on any sixteenth (it has no known bar line). Songs are counted from STEMS/<song>/metadata.json. */
const fs = require('fs'), path = require('path'), cp = require('child_process'), os = require('os');
const ROOT = path.resolve(__dirname, '..'), PUB = path.resolve(process.argv[4] || path.join(ROOT, 'bt-construction-kit/public'));
const core = require(PUB + '/mpl-core.js'), mp = require(PUB + '/mpl-player.js');
const { pass, best, drumjam, sixteen, shape } = require('./lib.js');
const { C } = drumjam(PUB), [DM, STEMS] = process.argv.slice(2);
const songs = {};                                           // pattern number → how many songs of the songlist use it
for (const s of fs.readdirSync(STEMS)) { let j; try { j = JSON.parse(fs.readFileSync(path.join(STEMS, s, 'metadata.json'), 'utf8')); } catch (e) { continue; }
  const v = String(j.drum_pattern || '').trim(); if (!v) continue; const m = v.match(/^(\d+)@/) || v.match(/^(\d+)/); const k = m ? m[1] : v; songs[k] = (songs[k] || 0) + 1; }
const files = {}; for (const f of fs.readdirSync(DM)) { const m = f.match(/^(\d+)@(\d+)\.m4a$/); if (m) (files[m[1]] = files[m[1]] || []).push(+m[2]); }
const cacheF = path.join(__dirname, 'dm.json'), cache = fs.existsSync(cacheF) ? JSON.parse(fs.readFileSync(cacheF, 'utf8')) : {};
const snap = (t) => { const r = t % 24; for (const g of [0, 6, 12, 18, 24]) if (Math.abs(r - g) <= 2) return (t - r + g) % 96; return t; };
const twice = (ts) => ts.flatMap(t => [t, t + 96]);
let made = 0, exact = 0, total = 0, noRec = 0, metro = 0;
for (const num of Object.keys(songs).sort((a, b) => songs[b] - songs[a])) {
  total += songs[num];
  if (!files[num]) { noRec += songs[num]; console.log(num.padEnd(8) + String(songs[num]).padStart(3) + ' songs   no recording in DRUM_MACHINE'); continue; }
  const bpm = files[num].sort((a, b) => Math.abs(a - 120) - Math.abs(b - 120))[0], f = path.join(DM, num + '@' + bpm + '.m4a');
  if (!cache[num]) {
    const dur = +cp.execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString().trim();
    const meta = path.join(os.tmpdir(), 'dm_meta.json'); fs.writeFileSync(meta, JSON.stringify({ folder: 'dm' + num, title: num, artist: 'drum machine', bpm, duration_sec: dur, sections: [0] }));
    const j = JSON.parse(cp.execFileSync('python3', [path.join(ROOT, 'drumscribe.py'), f, meta], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString());
    cache[num] = { file: num + '@' + bpm + '.m4a', bpm: j.bpm, fit: j.grid_fit, src: j.whole.src, grade: j.whole.grade }; fs.writeFileSync(cacheF, JSON.stringify(cache, null, 1));
  }
  const ev = mp.rowEvents(core.mplParse, cache[num].src, () => null, 1), nb = Math.floor(ev.beats / 4), bars = [];
  for (let b = 0; b < nb; b++) bars.push([[], [], []]);
  for (const e of ev.events) { const t = Math.round(e.b * 24), b = Math.floor((t + 2) / 96); if (b >= nb) continue; const tt = snap(((t - b * 96) + 96) % 96); e.notes.forEach(n => { const i = n === 36 || n === 35 ? 0 : n === 38 || n === 40 ? 1 : n === 42 || n === 46 || n === 44 || n === 51 ? 2 : -1; if (i >= 0 && !bars[b][i].includes(tt)) bars[b][i].push(tt); }); }
  const typ = (i) => { const m = new Map(); bars.forEach(b => b[i].forEach(t => m.set(t, (m.get(t) || 0) + 1))); return [...m].filter(x => x[1] >= bars.length / 2).map(x => x[0]).sort((x, y) => x - y); };
  const K = typ(0), S = typ(1), H = typ(2);
  const w = shape(bars.map(b => [b[0], b[1]]), 0);
  const a = best(w, C, 'A'), c = best(w, C, 'L'), m = a && pass(a) ? a : c, ok = !!(m && pass(m));
  if (num === '110') { metro += songs[num]; console.log(num.padEnd(8) + String(songs[num]).padStart(3) + ' songs   the metronome series (a click, not a drum pattern): not counted'); continue; }
  if (ok) { made += songs[num]; if (m.err < 1e-9) exact += songs[num]; }
  console.log(num.padEnd(8) + String(songs[num]).padStart(3) + ' songs   K ' + sixteen(K) + '  S ' + sixteen(S) + '  hat ' + sixteen(H) + '   ' + (ok ? (m.err < 1e-9 ? 'EXACT  ' : 'one hit') + ' ' + m.c.name + ', Busy ' + Math.round(m.c.busy * 100) + '%' + (m.c.swing ? ', Swing ' + Math.round(m.c.swing * 100) + '%' : '') + (m === a ? '' : ' (' + m.rd + ', loop starts ' + m.rot / 6 + ' sixteenths on)') : 'NOT MADE (nearest ' + (m ? m.c.name + ', ' + m.err + ' hits a bar off' : '-') + ')') + '   [' + cache[num].file + ', kick ' + cache[num].grade.kick + ' snare ' + cache[num].grade.snare + ']');
}
const cmpN = total - noRec - metro, pct = (n) => (100 * n / cmpN).toFixed(1) + '%';
console.log('songs with a pattern in the songlist: ' + total + ' · metronome ' + metro + ' · no recording to compare ' + noRec + ' · compared ' + cmpN + ': DrumJam makes the pattern of ' + made + ' (' + pct(made) + '), exactly ' + exact + ' (' + pct(exact) + ')');
