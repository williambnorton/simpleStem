/* drum-wheel.js — the drum wheel's styles and its beat generator (Bill 2026-11-11), shared by the MIDI
   console (midi-console.html) and the Performer's MPL Player panel (mpl-player.js) so the two wheels
   make the same beats. Moved out of midi-console.html on 2026-11-30; the code is unchanged, only cut
   where the console goes on to write its own bank rows. No page, no DOM except dwDrawOn's canvas.

   Each style is a recipe of per-16th weights (0-9) for kick, snare, ghost snare, hats and percussion.
   The click angle blends the two nearest styles; the radius (complexity 0-1) lowers the bar a weight
   must clear, adds randomness, extra bars, a crash and a fill. */
const DW_STYLES = [
  { name: 'Rock',     kit: 0,  sn: 'D2',  K: '9000003090600020', S: '0000900100009002', G: '0030004300300340', H: '8484848484848484', Ht: 'h', P: '', Pt: '' },
  { name: 'Punk',     kit: 0,  sn: 'D2',  K: '9000900090009000', S: '0000900000009000', G: '', H: '8080808080808080', Ht: 'o', P: '', Pt: '' },
  { name: 'Metal',    kit: 16, sn: 'D2',  K: '9353935393539353', S: '0000900000009000', G: '', H: '8080808080808080', Ht: 'r', P: '', Pt: '' },
  { name: 'Half-time',kit: 0,  sn: 'D2',  K: '9000002000003020', S: '0000000090000000', G: '0040004000000040', H: '8484848484848484', Ht: 'h', P: '', Pt: '' },
  { name: 'Hip-hop',  kit: 25, sn: 'D2',  K: '9000000690000300', S: '0000900000009000', G: '0004000300040003', H: '8484848484848484', Ht: 'h', P: '0000000000000050', Pt: 'c', sw16: 2 },
  { name: 'Funk',     kit: 0,  sn: 'D2',  K: '9006003060200040', S: '0000900000009001', G: '0340030403400304', H: '8686868686868686', Ht: 'h', P: '', Pt: '', sw16: 1 },
  { name: 'Disco',    kit: 0,  sn: 'D2',  K: '9000900090009000', S: '0000900000009000', G: '', H: '3393339333933393', Ht: 'hhohhhohhhohhhoh', P: '0000700000007000', Pt: 'c' },
  { name: 'Motown',   kit: 0,  sn: 'D2',  K: '9000600090006000', S: '0000900000009000', G: '0000004000000040', H: '8080808080808080', Ht: 'h', P: '0000900000009000', Pt: 't' },
  { name: 'Reggae',   kit: 0,  sn: 'C#2', K: '0000000090000000', S: '0000000090000000', G: '0000000000000040', H: '3383338333833383', Ht: 'h', P: '', Pt: '', sw8: 1 },
  { name: 'Latin',    kit: 0,  sn: 'C#2', K: '9006900690069006', S: '9009009000900900', G: '', H: '8484848484848484', Ht: 'h', P: '0060006000600060', Pt: 'w' },
  { name: 'Shuffle',  kit: 0,  sn: 'D2',  K: '9000000090000030', S: '0000900000009000', G: '0000004000000040', H: '8080808080808080', Ht: 'h', P: '', Pt: '', sw8: 4 },
];
const DW_NOTE = { h: 'F#2', o: 'A#2', r: 'D#3', c: 'D#2', t: 'F#3', w: 'G#3' };
function dwRng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const dwW = (st, key, i) => { const str = st[key] || ''; return str.length ? +str[i % str.length] / 9 : 0; };
const dwT = (st, key, i) => { const str = st[key] || ''; return str.length ? str[i % str.length] : ''; };
const dwSeedOf = (take) => (Math.imul(take, 0x9E3779B1) >>> 1) || 1;
/* a place on the wheel → its state: degrees round from the top, complexity 0-1, the take (which roll of
   the dice), and the wheel's settings x */
function dwStateAt(deg, c, take, x) {
  const n = DW_STYLES.length, f = ((deg % 360) + 360) % 360 / 360 * n, a = Math.floor(f) % n;
  return { a, b: (a + 1) % n, mix: f - Math.floor(f), c: Math.max(0, Math.min(1, c)), seed: dwSeedOf(take), take, deg: ((deg % 360) + 360) % 360,
    angle: -Math.PI / 2 + deg / 360 * 2 * Math.PI, r: Math.max(0, Math.min(1, c)), x };
}
/* the beat as five rows of 16th steps (a note name, or '' for no hit), with its length, kit and swing */
function dwSteps(st) {
  const A = DW_STYLES[st.a], B = DW_STYLES[st.b], m = st.mix, c = st.c;
  const dom = m < 0.5 ? A : B;
  const rnd = dwRng(st.seed);
  const X = st.x || {};                                  // the wheel's sliders (experimental settings)
  const kit = X.kit >= 0 ? X.kit : dom.kit;
  const bars = X.bars || (c < 0.35 ? 1 : c < 0.7 ? 2 : 4);
  const N = bars * 16;
  const thresh = 0.86 - 0.62 * c - (X.density || 0);
  const w = (key, i) => (1 - m) * dwW(A, key, i) + m * dwW(B, key, i);
  const t = (key, i) => ((1 - m) * dwW(A, key, i) >= m * dwW(B, key, i) ? dwT(A, key + 't', i) : dwT(B, key + 't', i)) || dwT(A, key + 't', i) || dwT(B, key + 't', i);
  const hit = (wt) => wt > 0 && wt + (rnd() - 0.5) * 0.3 * c > thresh;
  const kick = [], snare = [], ghost = [], hats = [], perc = [];
  for (let i = 0; i < N; i++) {
    const s16 = i % 16;
    kick.push(hit(w('K', s16)) ? 'C2' : '');
    const sn = hit(w('S', s16));
    snare.push(sn ? dom.sn : '');
    ghost.push(!sn && c > 0.45 && hit(w('G', s16)) ? 'D2' : '');
    const ht = t('H', s16);
    hats.push(hit(w('H', s16)) && ht ? DW_NOTE[ht] : '');
    const pt = t('P', s16);
    perc.push(c > 0.25 && pt && hit(w('P', s16)) ? DW_NOTE[pt] : '');
  }
  if (c >= 0.6) hats[0] = 'C#3';                       // crash on the downbeat
  if (X.fill === 'on' || (X.fill !== 'off' && c >= 0.55)) {   // fill at the end of the last bar
    const long = c >= 0.8, from = N - (long ? 8 : 4), toms = ['D3', 'B2', 'G2', 'F2'];
    for (let i = from; i < N; i++) {
      const k = i - from;
      snare[i] = long ? (k < 4 ? 'D2' : toms[k - 4]) : toms[k];
      ghost[i] = ''; hats[i] = ''; perc[i] = '';
      if (i > from && i < N - 1) kick[i] = '';
    }
  }
  const swing = { s8: Math.round((1 - m) * (A.sw8 || 0) + m * (B.sw8 || 0)), s16: Math.round((1 - m) * (A.sw16 || 0) + m * (B.sw16 || 0)) };
  if (X.sw8 >= 0) swing.s8 = X.sw8;
  if (X.sw16 >= 0) swing.s16 = X.sw16;
  return { kick, snare, ghost, hats, perc, bars, N, kit, swing };
}
function dwBlendLabel(st) {
  const A = DW_STYLES[st.a].name, B = DW_STYLES[st.b].name, pa = Math.round((1 - st.mix) * 100);
  return pa >= 97 ? A : pa <= 3 ? B : pa + '% ' + A + ' + ' + (100 - pa) + '% ' + B;
}
/* draw the wheel on a square canvas: the styles round the rim, the marker at the state st (if any) */
function dwDrawOn(cv, st, margin) {
  const ctx = cv.getContext('2d'), W = cv.width, R = W / 2 - margin, cx = W / 2, cy = W / 2, n = DW_STYLES.length;
  ctx.clearRect(0, 0, W, W);
  const g = ctx.createConicGradient(-Math.PI / 2, cx, cy);
  for (let k = 0; k <= n; k++) g.addColorStop(k / n, 'hsl(' + Math.round(k / n * 360) + ',80%,52%)');
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.fillStyle = g; ctx.fill();
  const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
  rg.addColorStop(0, 'rgba(240,244,250,0.95)'); rg.addColorStop(0.35, 'rgba(240,244,250,0.35)'); rg.addColorStop(1, 'rgba(240,244,250,0)');
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.fillStyle = rg; ctx.fill();
  ctx.strokeStyle = 'rgba(16,19,26,.35)'; ctx.lineWidth = 1;
  for (const f of [0.35, 0.7]) { ctx.beginPath(); ctx.arc(cx, cy, R * f, 0, 2 * Math.PI); ctx.stroke(); }
  ctx.font = '700 11px -apple-system, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  DW_STYLES.forEach((s, k) => {
    const ang = -Math.PI / 2 + k / n * 2 * Math.PI;
    ctx.fillStyle = 'hsl(' + Math.round(k / n * 360) + ',80%,70%)';
    ctx.fillText(s.name, cx + Math.cos(ang) * (R + 30), cy + Math.sin(ang) * (R + 16));
  });
  if (st) {
    const x = cx + Math.cos(st.angle) * st.r * R, y = cy + Math.sin(st.angle) * st.r * R;
    ctx.beginPath(); ctx.arc(x, y, 8, 0, 2 * Math.PI); ctx.lineWidth = 3; ctx.strokeStyle = '#10131a'; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 8, 0, 2 * Math.PI); ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
}
