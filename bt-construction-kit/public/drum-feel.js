/* drum-feel.js — the FEEL WHEELS of the Performer's MPL Player panel (Bill 2026-11-30):
   "I dont need many genres, I need different feels. Make it easier to play around with blues and MPL drum
   beats with dotted notes and swing, simple and complex, and these drum circles are a stack of them,
   adjusted by different things. All of these adjust the MPL right away."

   Four wheels, each one thing about the beat. Round a wheel = which kind; out from its centre = how much.
     BEAT    the kick and snare          out = busier (more kicks, then ghost notes)
     CYMBAL  what keeps time             out = quarters, then eighths, then sixteenths
     SWING   how the time leans          centre = straight, out = more
     FILL    what ends the row           centre = none, out = longer
   Nothing is random: the same four settings always give the same beat, so moving one wheel changes only
   what that wheel is about. No page, no DOM except feelDraw's canvas; it also loads in Node. */
const FEEL_WHEELS = [
  { key: 'beat',  title: 'BEAT',   hint: 'out = busier',                    spokes: ['Backbeat', 'Four on the floor', 'Half-time', 'Blues', 'Dotted', 'Train'] },
  { key: 'cym',   title: 'CYMBAL', hint: 'out = quarters, 8ths, 16ths',     spokes: ['Closed hat', 'Open + closed', 'Ride', 'Ride + bell', 'Pedal hat', 'Tambourine'] },
  { key: 'swing', title: 'SWING',  hint: 'centre = straight, out = more',   spokes: ['Swing 8ths', 'Swing 16ths', 'Triplets', 'Laid back', 'Pushed'] },
  { key: 'fill',  title: 'FILL',   hint: 'centre = none, out = longer',     spokes: ['Snare', 'Toms down', 'Toms up', 'Snare → toms', 'Stops'] },
];
const feelDefault = () => ({ beat: { i: 0, r: 0.35 }, cym: { i: 0, r: 0.5 }, swing: { i: 0, r: 0 }, fill: { i: 0, r: 0 } });
/* per sixteenth of a bar, how much each hit belongs there (0-9): K kick, S snare, G ghost snare.
   A hit sounds when its weight clears a bar that drops as the BEAT wheel is pushed out. */
const FEEL_BEATS = [
  { K: '9000003070500020', S: '0000900000009000', G: '0020000301200300' },   // Backbeat
  { K: '9000900090009000', S: '0000900000009000', G: '0000000300000032' },   // Four on the floor
  { K: '9000003000605020', S: '0000000090000000', G: '0030003000000320' },   // Half-time
  { K: '9000006090000060', S: '0000900000009000', G: '0000002000300002' },   // Blues: the pick-ups sit where a shuffle puts them
  { K: '9006006090060060', S: '0000900000009000', G: '0002000000020000' },   // Dotted: the kick walks in dotted eighths (3 + 3 + 2)
  { K: '9000900090009000', S: '0090009000900090', G: '0304030403040304' },   // Train: snare on every "and"
  /* DrumJam's further beats (Bill 2026-12-01: the starter beats should make 75% of the library's drum patterns). They are the
     commonest kick and snare bars of the library that the six above do not make; the BEAT wheel keeps its six spokes. */
  { K: '9020402060204020', S: '0000000000000000', G: '0000000000000000' },   // 6 Kick only: 1, then 1 and 3, then every beat
  { K: '9060806090608060', S: '0000900000009000', G: '0000000000000000' },   // 7 Driving 8ths: the kick on every eighth
  { K: '9060003090700040', S: '0000900000009000', G: '0000000000000000' },   // 8 Double kick: 1-and, 3-and
  { K: '9050006030700040', S: '0000900000009000', G: '0000000000000000' },   // 9 Off-beat kick: 1, the "and" of 2, the "and" of 3
  { K: '9000900090409000', S: '9000900090009000', G: '0000000000000000' },   // 10 Snare on four: snare and kick on every beat
  { K: '9000705000300060', S: '0000000090000000', G: '0000000000000000' },   // 11 Half-time, two kicks: 1 and 2, snare on 3
  { K: '4000000090000000', S: '0000000090000000', G: '0000000000000000' },   // 12 One drop: kick and snare together on 3
];
const FEEL_KICK = 36, FEEL_SNARE = 38, FEEL_CRASH = 49;
const FEEL_TOMS = [50, 47, 45, 43];                        // high, mid, low, floor
/* the beat as N sixteenth steps: [{ notes: Map(MIDI note → loudness mark: 1 = ^, -1 = v, -2 = vv), ticks }]
   (ticks: how many 1/24 beats late the step sounds; negative = early) */
/* how many sixteenths the FILL wheel takes off the end of a row of N */
function feelFillLen(F, N) {
  let L = F.fill.r < 0.15 ? 0 : F.fill.r < 0.45 ? 4 : F.fill.r < 0.8 ? 8 : 16;
  while (L > 4 && L > N / 2) L /= 2;
  return L > N ? 0 : L;
}
/* how many 1/24 beats late (negative: early) the SWING wheel puts step i, given what sounds on it */
function feelTicks(F, i, notes) {
  const sw = F.swing.r < 0.12 ? -1 : F.swing.i, amt = F.swing.r, s4 = i % 4;
  if (sw === 0 && s4 === 2) return Math.round(4 * amt);
  if (sw === 1 && s4 % 2 === 1) return Math.round(3 * amt);
  if (sw === 2) return s4 === 2 ? 4 : s4 === 1 ? 2 : s4 === 3 ? -2 : 0;      // thirds of the beat
  if (sw === 3 && notes.has(FEEL_SNARE)) return Math.round(3 * amt);
  if (sw === 4 && notes.has(FEEL_KICK) && !notes.has(FEEL_SNARE)) return -Math.round(3 * amt);
  return 0;
}
function feelSteps(F, N) {
  const B = FEEL_BEATS[F.beat.i] || FEEL_BEATS[0], br = F.beat.r, thr = 0.95 - 0.75 * br;
  const sw = F.swing.r < 0.12 ? -1 : F.swing.i, amt = F.swing.r, trip = sw === 2;
  const lvl = F.cym.r < 0.3 ? 0 : F.cym.r < 0.7 ? 1 : 2;
  const L = feelFillLen(F, N), from = N - L, out = [];
  for (let i = 0; i < N; i++) {
    const s = i % 16, s4 = i % 4, bar = Math.floor(i / 16), notes = new Map();
    const w = (str) => +str[s] / 9, hit = (x, ease) => x > 0 && x >= thr - (ease || 0) - 1e-9;
    const kick = hit(w(B.K), br > 0.5 && bar % 2 ? 0.12 : 0);        // past half way out, every second bar has a little more kick
    const snare = hit(w(B.S));
    const ghost = !snare && br > 0.45 && hit(w(B.G));
    let cym = lvl === 2 ? (trip ? s4 !== 3 : true) : lvl === 1 ? s4 % 2 === 0 : s4 === 0;
    if (trip && lvl === 2 && amt < 0.5 && s4 === 1) cym = false;     // the middle triplet comes in half way out on the SWING wheel
    if (i >= from) {                                                 // the fill
      const k = i - from, kind = F.fill.i;
      if (kind === 4) { if (k === 0 || k === L - 4 || k === L - 2) { notes.set(FEEL_KICK, 0); notes.set(FEEL_CRASH, 0); } }
      else {
        if (kick && s4 === 0) notes.set(FEEL_KICK, 0);
        if (!(trip && s4 === 3)) {
          const tom = (j, n) => FEEL_TOMS[Math.max(0, Math.min(3, Math.floor(j * 4 / n)))];
          const dyn = k < L / 2 ? -1 : k >= L - 2 ? 1 : 0;
          if (kind === 0) notes.set(FEEL_SNARE, dyn);
          else if (kind === 1) notes.set(tom(k, L), 0);
          else if (kind === 2) notes.set(tom(L - 1 - k, L), 0);
          else if (k < L / 2) notes.set(FEEL_SNARE, dyn);
          else notes.set(tom(k - L / 2, L / 2), 0);
        }
      }
    } else {
      if (kick) notes.set(FEEL_KICK, 0);
      if (snare) notes.set(FEEL_SNARE, 0);
      if (ghost) notes.set(FEEL_SNARE, -2);
      if (cym) {
        const c = F.cym.i, soft = lvl === 2 && s4 % 2 === 1 ? -1 : 0;
        if (c === 1) notes.set(lvl > 0 && s4 === 2 ? 46 : 42, soft);
        else if (c === 3) notes.set(s4 === 0 ? 53 : 51, soft);
        else notes.set([42, 42, 51, 51, 44, 54][c] || 42, soft);
      }
      if (i === 0 && L > 0) notes.set(FEEL_CRASH, 0);                // the crash that answers the fill
    }
    out.push({ notes, ticks: feelTicks(F, i, notes) });
  }
  return out;
}
/* the beat as one MPL row of N sixteenths: each hit lasts until the next one, so the text shows the
   dotted notes (e. q. h.); hits that land together are a stack; swing is written as feel marks.
   A beat that repeats is written once with its count in front. `name` turns a MIDI note into MPL. */
const FEEL_DURS = [[16, 'w'], [12, 'h.'], [8, 'h'], [6, 'q.'], [4, 'q'], [3, 'e.'], [2, 'e'], [1, 's']];
function feelSrc(F, N, prefix, name) { return feelStepsSrc(feelSteps(F, N), N, prefix, name); }
/* the same from the steps themselves */
function feelStepsSrc(steps, N, prefix, name) {
  const key = (x) => [...x.notes].sort((a, b) => a[0] - b[0]).join(';') + '/' + x.ticks;
  let P = N;
  for (const p of [16, 32, 64]) if (p < N && N % p === 0 && steps.every((x, i) => key(x) === key(steps[i % p]))) { P = p; break; }
  const toks = [], rests = (n) => { for (const [v, d] of FEEL_DURS) while (n >= v) { toks.push('R' + d); n -= v; } };
  let pos = 0;
  for (let i = 0; i < P; i++) {
    const x = steps[i]; if (!x.notes.size) continue;
    rests(i - pos);
    let nx = i + 1; while (nx < P && !steps[nx].notes.size) nx++;
    const [v, d] = FEEL_DURS.find(([v]) => v <= nx - i);
    const ns = [...x.notes].sort((a, b) => a[0] - b[0]).map(([n, dy]) => [name(n), dy > 0 ? '^'.repeat(dy) : 'v'.repeat(-dy)]);
    const feel = (x.ticks > 0 ? '\\' : '/').repeat(Math.min(4, Math.abs(x.ticks)));
    toks.push(ns.length === 1 ? ns[0][0] + d + ns[0][1] + feel : '|' + ns.map(y => y[0] + y[1]).join(',') + '|' + d + feel);
    pos = i + v;
  }
  rests(P - pos);
  return (prefix || 'm10,') + (N / P > 1 ? N / P : '') + '(' + toks.join(',') + ')';
}
/* what the four wheels say, in words */
function feelLabel(F) {
  const amount = (r) => r < 0.34 ? 'simple' : r < 0.67 ? 'medium' : 'busy';
  const sp = (k) => FEEL_WHEELS.find(w => w.key === k).spokes[F[k].i];
  return sp('beat') + ' (' + amount(F.beat.r) + ') · ' + sp('cym') + ' ' + (F.cym.r < 0.3 ? 'quarters' : F.cym.r < 0.7 ? '8ths' : (F.swing.r >= 0.12 && F.swing.i === 2 ? 'triplets' : '16ths'))
    + ' · ' + (F.swing.r < 0.12 ? 'straight' : sp('swing') + ' ' + Math.round(F.swing.r * 100) + '%')
    + ' · ' + (F.fill.r < 0.15 ? 'no fill' : 'fill: ' + sp('fill') + (F.fill.r < 0.45 ? ', 1 beat' : F.fill.r < 0.8 ? ', 2 beats' : ', 1 bar'));
}
/* a click on a wheel's canvas → { i: the spoke, r: how far out (0-1) }, or null outside the wheel */
function feelPick(cv, wheel, e, margin) {
  const b = cv.getBoundingClientRect(), k = cv.width / b.width, x = (e.clientX - b.left) * k - cv.width / 2, y = (e.clientY - b.top) * k - cv.height / 2;
  const r = Math.hypot(x, y) / (cv.width / 2 - margin), n = wheel.spokes.length;
  if (r > 1.08) return null;
  const turn = ((Math.atan2(y, x) + Math.PI / 2) / (2 * Math.PI) + 1) % 1;
  return { i: Math.round(turn * n) % n, r: Math.min(1, r) };
}
/* draw one wheel: a coloured sector for each kind with its name on it, the marker where the wheel is set */
function feelDraw(cv, wheel, st, margin) {
  const ctx = cv.getContext('2d'), W = cv.width, R = W / 2 - margin, cx = W / 2, cy = W / 2, n = wheel.spokes.length;
  ctx.clearRect(0, 0, W, W);
  for (let k = 0; k < n; k++) {
    const a0 = -Math.PI / 2 + (k - 0.5) / n * 2 * Math.PI, a1 = a0 + 2 * Math.PI / n, on = st && st.i === k;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath();
    ctx.fillStyle = 'hsl(' + Math.round(k / n * 360) + ',75%,' + (on ? 55 : 38) + '%)'; ctx.fill();
  }
  const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
  rg.addColorStop(0, 'rgba(240,244,250,0.9)'); rg.addColorStop(0.3, 'rgba(240,244,250,0.3)'); rg.addColorStop(1, 'rgba(240,244,250,0)');
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.fillStyle = rg; ctx.fill();
  ctx.strokeStyle = 'rgba(16,19,26,.4)'; ctx.lineWidth = 1;
  for (const f of [0.33, 0.67]) { ctx.beginPath(); ctx.arc(cx, cy, R * f, 0, 2 * Math.PI); ctx.stroke(); }
  ctx.font = '700 10px -apple-system, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(10,12,18,.7)';
  wheel.spokes.forEach((s, k) => {                      // the names sit inside their sectors: the wheels are small
    const ang = -Math.PI / 2 + k / n * 2 * Math.PI, on = st && st.i === k;
    const words = s.split(' '), half = Math.ceil(words.length / 2), lines = words.length > 1 ? [words.slice(0, half).join(' '), words.slice(half).join(' ')] : [s];
    ctx.fillStyle = on ? '#fff' : 'rgba(255,255,255,.82)';
    lines.forEach((ln, j) => { const x = cx + Math.cos(ang) * R * 0.66, y = cy + Math.sin(ang) * R * 0.66 + (j - (lines.length - 1) / 2) * 11; ctx.strokeText(ln, x, y); ctx.fillText(ln, x, y); });
  });
  if (st) {
    const ang = -Math.PI / 2 + st.i / n * 2 * Math.PI, x = cx + Math.cos(ang) * st.r * R, y = cy + Math.sin(ang) * st.r * R;
    ctx.beginPath(); ctx.arc(x, y, 7, 0, 2 * Math.PI); ctx.lineWidth = 3; ctx.strokeStyle = '#10131a'; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 7, 0, 2 * Math.PI); ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
}
if (typeof module !== 'undefined' && module.exports) module.exports = { FEEL_WHEELS, feelDefault, feelSteps, feelSrc, feelLabel, feelFillLen, feelTicks, feelStepsSrc };
