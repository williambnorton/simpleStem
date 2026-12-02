/* extract.js <cache STEMS> <Drive STEMS> <GRADES.json> -> bars.json : every song's bars of kick and snare, in order (ticks, 24 to the beat; hits within 2 ticks of a sixteenth are put on it)
   SOURCE: the kick and the snare stems of Logic's drum-kit split, as stemscribe wrote them out (kick_MPL.json, snare_MPL.json:
   every note of the whole song, on the song's beat grid). Very soft hits (vv: ghost notes, bleed) are left out.
   Where a song has no kit stems, its drum rows in <song>_MPL.json are used instead (source: 'drum rows'). */
const fs = require('fs'), path = require('path');
const PUB = path.resolve(__dirname, '../bt-construction-kit/public');
const core = require(PUB + '/mpl-core.js'), mp = require(PUB + '/mpl-player.js');
const [CACHE, DRIVE, GRADES] = process.argv.slice(2);
const KICK = new Set([35, 36]), SNARE = new Set([38, 40, 37, 39]), HAT = new Set([42, 44, 46]);
const grades = (() => { try { return JSON.parse(fs.readFileSync(GRADES, 'utf8')).songs || {}; } catch (e) { return {}; } })();
const read = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } };
/* a kit stem's MPL from Drive. Drive keeps some of these files in the cloud and then refuses the read ("Resource deadlock avoided"),
   differently from one run to the next, so every file that was read once is kept in kit/ beside this script and used when Drive refuses. */
const KIT = path.join(__dirname, 'kit');
function readKit(song, name) {
  const keep = path.join(KIT, song, name);
  try { const txt = fs.readFileSync(path.join(DRIVE, song, name), 'utf8'), j = JSON.parse(txt); fs.mkdirSync(path.dirname(keep), { recursive: true }); fs.writeFileSync(keep, txt); return j; } catch (e) { return read(keep); }
}
/* one kit stem → Map(bar number from 0 → [ticks]) */
function stemBars(j, into, which) {
  (j.slots || []).forEach((s, idx) => {
    if (s.role !== 'part' || !Array.isArray(s.bars)) return;
    let ev; try { ev = mp.rowEvents(core.mplParse, String(s.src), () => null, idx); } catch (e) { return; }
    for (const e of ev.events) {
      if (!e.notes.some((n, i) => (e.dyns[i] || 0) > -2)) continue;
      const t = Math.round(e.b * 24), bar = s.bars[0] - 1 + Math.floor((t + 2) / 96), tt = ((t - (bar - s.bars[0] + 1) * 96) + 96) % 96;
      const b = into.get(bar) || { K: [], S: [], H: [] }; b[which].push(tt); into.set(bar, b);
    }
  });
}
const out = [];
for (const song of fs.readdirSync(CACHE).sort()) {
  const j = read(path.join(CACHE, song, song + '_MPL.json'));
  if (!j) { out.push({ song, skip: 'no MPL' }); continue; }
  const A = j.analysis || {}, bpb = A.beats_per_bar || 4, g = j.grade || {};
  const md = read(path.join(DRIVE, song, 'metadata.json')) || {};                // the band's songlist fields (mpb_sync.py)
  const rec = { song, name: j.song || j.name, artist: j.artist, band: (grades[song] && grades[song].s) || '', mpb: !!(md.singer_raw || md.drum_pattern || (md.band_required || []).length), drumPattern: md.drum_pattern || '', bpm: A.bpm, bpb, grade: g.pct };
  if (bpb !== 4) { rec.skip = bpb + ' beats to the bar'; out.push(rec); continue; }
  const kj = readKit(song, 'kick_MPL.json'), sj = readKit(song, 'snare_MPL.json');
  let seq = [];                                   // the song's bars in order: { K, S }
  if (kj && sj) {
    rec.source = 'kit stems'; rec.kickAcc = kj.accuracy && kj.accuracy.accuracy; rec.snareAcc = sj.accuracy && sj.accuracy.accuracy;
    const m = new Map(); stemBars(kj, m, 'K'); stemBars(sj, m, 'S');
    const last = Math.max(-1, ...m.keys()); for (let b = 0; b <= last; b++) seq.push(m.get(b) || { K: [], S: [], H: [] });
  } else {
    rec.source = 'drum rows';
    const slots = j.slots || [], by = new Map(slots.map(s => [s.name, s]));
    slots.forEach((s, idx) => {
      if (s.role !== 'part' || !(s.stem === 'drums' || String(s.channel) === '10')) return;
      const ph = by.get(s.phrase) || {}, uses = Math.round(+ph.uses || 0); if (!(uses > 0)) return;
      let ev; try { ev = mp.rowEvents(core.mplParse, String(s.src), () => null, idx); } catch (e) { return; }
      const nb = Math.round(ev.beats / 4); if (!(nb > 0)) return;
      const row = []; for (let k = 0; k < nb; k++) row.push({ K: [], S: [], H: [] });
      for (const e of ev.events) { const t = Math.round(e.b * 24), k = Math.floor((t + 2) / 96) % nb, tt = ((t - k * 96) % 96 + 96) % 96; for (const n of e.notes) { if (KICK.has(n)) row[k].K.push(tt); else if (SNARE.has(n)) row[k].S.push(tt); else if (HAT.has(n)) row[k].H.push(tt); } }
      for (let u = 0; u < uses; u++) seq.push(...row);
    });
  }
  const snap = (t) => { const r = t % 24; for (const g of [0, 6, 12, 18, 24]) if (Math.abs(r - g) <= 2) return (t - r + g) % 96; return t; };
  const tidy = (a) => [...new Set(a.map(snap))].sort((x, y) => x - y);
  rec.seq = seq.map(b => [tidy(b.K), tidy(b.S), tidy(b.H)]);      // the song's bars in order: [kick ticks, snare ticks, hat ticks]
  const bt = A.beat_t || [], spb = 60 / (A.bpm || 120);
  rec.tb = []; for (let b = 0; b <= seq.length; b++) rec.tb.push(+(bt[b * 4] != null ? bt[b * 4] : (bt.length ? bt[bt.length - 1] + (b * 4 - bt.length + 1) * spb : (A.first_bar_t || 0) + b * 4 * spb)).toFixed(3));      // when every bar starts, in seconds (kit stems only: drum rows are not in song order)
  rec.sections = (j.sections || []).map(x => ({ kind: String(x.kind || ''), t0: +x.t0 || 0, bars: +x.bars || 0 }));      // the song's sections (Verse, Chorus ...), for library.js
  out.push(rec);
}
fs.writeFileSync(path.join(__dirname, 'bars.json'), JSON.stringify(out));
const src = {}; out.forEach(r => { const k = r.skip || r.source; src[k] = (src[k] || 0) + 1; }); console.log(out.length + ' songs: ' + JSON.stringify(src));
