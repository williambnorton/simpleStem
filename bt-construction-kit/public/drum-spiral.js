/* drum-spiral.js — THE DRUM SPIRAL, in the DrumJam tab (Bill 2026-12-01): "I want now a UI to play drum sections - to give me
   drum cycles to audition. Each song probably has only 3 sections repeated - find those drum stems for those 3 sections so each
   song has 3 or so sections of drums to play. When selected, play the drum track and show the details and highlight with border
   the song button. These buttons are arcs, part of a spiral, a Spiral of drum beats to click and loop. From the outside in the
   songs' sections can be clicked and played and an arrow moves the drum section into a favorites button."
     The sections come with /api/drum-patterns (`spiral`, written by drumjam_coverage/library.js): for every song its three
   biggest kinds of section that have drums, and of each the four bars to loop, cut from the song's own drum stem on its beat grid.
     The songs run along the spiral from the outside in, slowest first; a song's arcs sit side by side in one colour (the colour
   is the tempo: blue is slow, red is fast). A click on an arc loops those bars of the drum stem; a click on it again stops.
   The song's arcs get a white border, the looping one is lit, and the details are beside the spiral. "→ ★" puts the section
   among the favorites (kept in DRUM_PATTERN_VOTES.json); a favorite is a button that loops it. The sound goes where the
   Drums strip is routed.
     PLAY FORWARD, PLAY BACKWARDS, REVERSE (Bill 2026-12-02): "add a play forward to play sections 4 times each continuing
   through each drum beat and then through remaining songs. play backwards auto-advance in the opposite direction. A reverse
   button plays the section backwards for a psychodelic sound" — "play the audio backwards like a record playing backwards".
   Play forward loops a section four times and then the next arc takes over on the loop's edge: the song's other sections, then
   the next song inwards, to the middle of the spiral. Play backwards walks the other way, to the outside. Reverse is a switch
   for the sound: the loop's samples in the opposite order, at once from where the loop is, for every section until it is
   switched off.
     THE TRANSPORT (Bill 2026-12-02): "stop and loop are either side of the same switch. on either side are the play forward
   and play backwards to auto forward 4 cycles through the drum wheel. The # of cycles is by default 4 - make this adjustable".
   One row of four joined buttons, one of them lit: ◀◀ Play backwards | ■ Stop | ▶ Loop | ▶▶ Play forward. Loop stays on the
   section; the two outer ones walk the spiral. Beside it − N× + sets how many times a section plays before the walk moves on
   (1 to 32, 4 until changed; a change counts for the section that is playing too). */
(function () {
  const host = document.getElementById('drumjam-tab'), tab = document.querySelector('.tab-btn[data-tab="drumjam"]');
  if (!host || !tab) return;
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, css, txt) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; };
  const BTN = 'padding:5px 11px;border-radius:6px;border:1px solid #4b3b6b;background:#221a33;color:#e6defa;cursor:pointer;font:13px system-ui,sans-serif;white-space:nowrap';
  const lit = (b, on, col) => { b.style.background = on ? (col || '#c084fc') : '#221a33'; b.style.color = on ? '#15131c' : '#e6defa'; b.style.borderColor = on ? (col || '#c084fc') : '#4b3b6b'; };
  const btn = (txt, tip, fn, css) => { const b = mk('button', BTN + (css || ''), txt); b.type = 'button'; b.title = tip; b.addEventListener('click', () => { b.blur(); fn(); }); return b; };
  const box = mk('div', 'display:flex;flex-direction:column;gap:10px;padding:12px 14px;background:#15131c;color:#e6e6e6;border:1px solid #4b3b6b;border-radius:10px;font:13px/1.35 system-ui,sans-serif');
  box.id = 'drum-spiral'; host.insertBefore(box, document.getElementById('drum-library'));
  const S = { all: null, songs: [], favs: [], mpb: false, text: '', sel: null, on: null, busy: false, note: '', gen: 0, drawn: '', auto: 0, rev: false, passes: 4, timer: 0, turn: 0, tail: null };    // sel: { f, k }; on: { f, k, buf, src, T0 }; auto: 1 forward, -1 backwards
  const AHEAD = 0.25;                                        // s before the loop's edge that the next section is set up
  const head = mk('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:8px'), body = mk('div', 'display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start');
  const mpbBtn = btn('MPB songs only', 'Only the songs on the band\'s songlist: fewer and bigger arcs.', () => { S.mpb = !S.mpb; paint(); });
  const find = mk('input', 'flex:0 1 220px;padding:5px 8px;border-radius:6px;border:1px solid #4b3b6b;background:#0f0d15;color:#e6defa;font:13px system-ui,sans-serif'); find.type = 'search'; find.placeholder = 'Find a song or artist';
  find.addEventListener('input', () => { S.text = find.value.trim().toLowerCase(); paint(); });
  const note = mk('div', 'font-size:12px;color:#b9b2cc;flex:1 1 300px');
  const SEG = ';border-radius:0;margin-left:-1px';
  const backBtn = btn('◀◀ Play backwards', 'Walk the spiral outwards: the section plays its number of times, then the section before, then the songs before it. Starts at the chosen section, or in the middle.', () => auto(-1), ';border-radius:6px 0 0 6px');
  const stopBtn = btn('■ Stop', 'Stop the drums.', () => { S.auto = 0; stop(); paint(); }, SEG);
  const loopBtn = btn('▶ Loop', 'Loop the chosen section and stay on it. With nothing chosen: the outermost one.', () => hold(), SEG);
  const fwdBtn = btn('▶▶ Play forward', 'Walk the spiral inwards: the section plays its number of times, then the song\'s other sections, then the next songs. Starts at the chosen section, or at the outside.', () => auto(1), SEG + ';border-radius:0 6px 6px 0');
  const transport = mk('div', 'display:inline-flex'); transport.append(backBtn, stopBtn, loopBtn, fwdBtn);
  const passLbl = mk('span', 'min-width:30px;text-align:center;font:700 13px system-ui,sans-serif;color:#e6defa');
  const passSet = (n) => { S.passes = Math.max(1, Math.min(32, n)); arm(); paint(); };
  const passBox = mk('div', 'display:inline-flex;align-items:center;gap:4px'); passBox.title = 'How many times a section plays before Play forward or Play backwards moves on. 4 until you change it.';
  passBox.append(btn('−', 'One time fewer.', () => passSet(S.passes - 1), ';padding:5px 9px'), passLbl, btn('+', 'One time more.', () => passSet(S.passes + 1), ';padding:5px 9px'));
  const revBtn = btn('⟲ Reverse', 'Play the drum loop backwards, like a record turning the other way. A switch: it stays on for every section until you press it again.', () => flip());
  head.append(mk('div', 'font:700 15px system-ui,sans-serif;letter-spacing:.06em;color:#e6defa;margin-right:8px', 'DRUM SPIRAL'), transport, passBox, revBtn, mpbBtn, find, note);
  const svg = document.createElementNS(NS, 'svg'); svg.style.cssText = 'flex:1 1 560px;max-width:920px;min-width:320px;height:auto;aspect-ratio:1;touch-action:manipulation';
  const side = mk('div', 'flex:1 1 320px;min-width:280px;display:flex;flex-direction:column;gap:12px'), det = mk('div', 'display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid #2c2540;border-radius:8px;background:#1a1626;min-height:150px'), favBox = mk('div', 'display:flex;flex-direction:column;gap:6px');
  side.append(det, favBox); body.append(svg, side); box.append(head, body);
  const key = (f, k) => f + '\n' + k, songOf = (f) => (S.all || []).find(s => s.f === f), isFav = (f, kind) => S.favs.some(x => x.f === f && x.kind === kind);
  const hue = (bpm) => Math.round(225 - 225 * Math.max(0, Math.min(1, (bpm - 60) / 130)));
  const clock = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  const match = (s) => !S.text || (s.title + ' ' + s.artist).toLowerCase().includes(S.text);        // the search box

  /* ── sound: the four bars, cut out of the song's drum stem, looping ─────────────────────── */
  const cuts = new Map();                                    // song folder → Promise of its sections' loops (AudioBuffers)
  function loops(s) {
    if (!cuts.has(s.f)) {
      if (cuts.size >= 12) cuts.delete(cuts.keys().next().value);
      cuts.set(s.f, fetch('/api/audio/stems/' + encodeURIComponent(s.f) + '/drums.m4a').then(r => { if (!r.ok) throw new Error('the drum stem did not load (' + r.status + ')'); return r.arrayBuffer(); })
        .then(ab => audioCtx.decodeAudioData(ab)).then(full => s.sec.map(x => {
          const a = Math.max(0, Math.round(x.t * full.sampleRate)), n = Math.max(1, Math.min(full.length - a, Math.round((x.t1 - x.t) * full.sampleRate)));
          const b = audioCtx.createBuffer(full.numberOfChannels, n, full.sampleRate);
          for (let c = 0; c < full.numberOfChannels; c++) b.copyToChannel(full.getChannelData(c).subarray(a, a + n), c);
          return b;
        })).catch(e => { cuts.delete(s.f); throw e; }));
    }
    return cuts.get(s.f);
  }
  const flipped = new WeakMap();                             // a loop → the same loop with its samples in the opposite order
  function backwards(b) {
    if (!flipped.has(b)) {
      const r = audioCtx.createBuffer(b.numberOfChannels, b.length, b.sampleRate);
      for (let c = 0; c < b.numberOfChannels; c++) r.copyToChannel(b.getChannelData(c).slice().reverse(), c);
      flipped.set(b, r);
    }
    return flipped.get(b);
  }
  function source(buf, when, offset) {                       // the loop, forwards or backwards as Reverse stands, from `when` on the audio clock
    const src = audioCtx.createBufferSource(); src.buffer = S.rev ? backwards(buf) : buf; src.loop = true; src.connect(window.drumJam.bus());
    src.onended = () => { try { src.disconnect(); } catch (e) {} };
    src.start(when, offset || 0);
    return src;
  }
  function stop() {
    const o = S.on; S.on = null; S.gen++; S.turn++; S.busy = false; clearTimeout(S.timer);
    for (const src of [o && o.src, S.tail]) if (src) { try { src.stop(); src.disconnect(); } catch (e) {} }
    S.tail = null;
  }
  async function play(f, k) {
    const s = songOf(f); if (!s || !s.sec[k]) return;
    const again = S.on && S.on.f === f && S.on.k === k;
    stop(); S.sel = { f, k }; S.note = '';
    if (again) { S.auto = 0; paint(); return; }
    const gen = S.gen; S.busy = true; paint();
    try {
      window.drumJam.bus(); if (audioCtx.state === 'suspended') audioCtx.resume();
      try { window.drumJam.stop(); } catch (e) {}
      const bufs = await loops(s); if (gen !== S.gen) return;
      const when = audioCtx.currentTime + 0.02;
      S.on = { f, k, buf: bufs[k], src: source(bufs[k], when), T0: when };
      arm();
    } catch (e) { if (gen !== S.gen) return; S.auto = 0; S.note = 'No loop: ' + ((e && e.message) || e); }
    S.busy = false; paint();
  }

  /* ── Play forward / Play backwards: after S.passes times round, the next arc takes over on the loop's edge ── */
  function step(f, k, dir) {                                 // the next arc that way, among the songs the search box shows
    let i = arcs.findIndex(a => a.f === f && a.k === k);
    if (i < 0) return null;
    for (i += dir; i >= 0 && i < arcs.length; i += dir) { const s = songOf(arcs[i].f); if (s && match(s)) return arcs[i]; }
    return null;
  }
  function arm() {
    clearTimeout(S.timer);
    const turn = ++S.turn, o = S.on; if (!o || !S.auto) return;
    const nx = step(o.f, o.k, S.auto);
    if (nx) loops(songOf(nx.f)).catch(() => {});             // its loops are cut while this one plays
    S.timer = setTimeout(() => hand(o, nx, turn), Math.max(0, (o.T0 + S.passes * o.buf.duration - AHEAD - audioCtx.currentTime) * 1000));
  }
  async function hand(o, nx, turn) {
    let bufs = null;
    while (nx && !bufs) {
      try { bufs = await loops(songOf(nx.f)); }
      catch (e) { const bad = nx.f; do { nx = step(nx.f, nx.k, S.auto); } while (nx && nx.f === bad); }      // a song whose drum stem does not load is passed over
      if (turn !== S.turn) return;                           // stopped, turned round or sent the other way meanwhile
    }
    const D = o.buf.duration, t = audioCtx.currentTime + 0.03;
    const when = Math.max(o.T0 + S.passes * D, o.T0 + Math.ceil((t - o.T0) / D) * D);       // the end of the last pass; of the pass that is playing when the next loop came late
    try { o.src.stop(when); } catch (e) {}
    if (!nx) {                                               // the end of the spiral
      S.timer = setTimeout(() => { if (S.on !== o) return; stop(); S.auto = 0; paint(); }, (when - audioCtx.currentTime) * 1000 + 30);
      return;
    }
    S.tail = o.src;
    S.on = { f: nx.f, k: nx.k, buf: bufs[nx.k], src: source(bufs[nx.k], when), T0: when };
    S.sel = { f: nx.f, k: nx.k };
    arm(); paint();
  }
  function auto(dir) {
    if (S.auto === dir && (S.on || S.busy)) return;         // already walking that way
    S.auto = dir; S.note = '';
    const o = S.on;
    if (o) {                                                 // a section is looping: the pass it is in counts as its first
      const D = o.buf.duration, t = audioCtx.currentTime;
      if (t > o.T0) o.T0 += Math.floor((t - o.T0) / D) * D;
      arm(); paint(); return;
    }
    const shown = arcs.filter(a => match(songOf(a.f)));
    const a = (S.sel && arcs.find(x => x.f === S.sel.f && x.k === S.sel.k)) || (dir > 0 ? shown[0] : shown[shown.length - 1]);
    if (a) play(a.f, a.k); else { S.auto = 0; paint(); }
  }
  function hold() {                                          // ▶ Loop: stay on a section
    S.auto = 0; S.note = '';
    if (S.on) { arm(); paint(); return; }                   // it is looping: the walk ends here
    const shown = arcs.filter(x => match(songOf(x.f)));
    const a = (S.sel && arcs.find(x => x.f === S.sel.f && x.k === S.sel.k)) || shown[0];
    if (a) play(a.f, a.k); else paint();
  }
  // Reverse: the loop turns round where it is, as a record would. A pass that was p seconds in plays those p seconds back.
  function flip() {
    S.rev = !S.rev;
    const o = S.on;
    if (o) {
      const D = o.buf.duration, t = audioCtx.currentTime + 0.02;
      let when = o.T0, off = 0;
      if (t > o.T0) { const n = Math.floor((t - o.T0) / D); when = t; off = D - ((t - o.T0) - n * D); o.T0 = t - off - n * D; }
      try { o.src.stop(when); } catch (e) {}
      S.tail = o.src;
      o.src = source(o.buf, when, off);
      arm();
    }
    paint();
  }
  async function fav(f, kind, on) {
    try {
      const r = await fetch('/api/drum-patterns/favorite', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ f, kind, on }) }), j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      S.favs = j.favorites || []; S.note = '';
    } catch (e) { S.note = 'The favorite was not stored: ' + e.message; }
    paint();
  }

  /* ── the spiral: r(s) = √(R² − pitch·s/π) at s along it, turning clockwise from the top ── */
  const BAND = 20, PITCH = 23, LEN = 30, GAP = 7, HOLE = 55;
  let arcs = [];                                             // { f, k, el }
  function draw() {
    const sig = S.songs.map(s => s.f).join('|'); if (sig === S.drawn) return; S.drawn = sig;
    svg.textContent = ''; arcs = [];
    const total = S.songs.reduce((n, s) => n + s.sec.length * LEN + GAP, 0), R = Math.sqrt(total * PITCH / Math.PI + HOLE * HOLE), V = R + BAND;
    svg.setAttribute('viewBox', [-V, -V, 2 * V, 2 * V].join(' '));
    const pt = (s, dr) => { const r = Math.sqrt(Math.max(HOLE * HOLE, R * R - PITCH * s / Math.PI)), th = 2 * Math.PI * (R - r) / PITCH - Math.PI / 2; return ((r + dr) * Math.cos(th)).toFixed(1) + ' ' + ((r + dr) * Math.sin(th)).toFixed(1); };
    let at = 0;
    for (const s of S.songs) {
      s.sec.forEach((x, k) => {
        const a = at + k * LEN + 1, b = at + (k + 1) * LEN - 1, out = [], inn = [];
        for (let i = 0; i <= 4; i++) { const q = a + (b - a) * i / 4; out.push(pt(q, BAND / 2)); inn.unshift(pt(q, -BAND / 2)); }
        const p = document.createElementNS(NS, 'path'); p.setAttribute('d', 'M' + out.join('L') + 'L' + inn.join('L') + 'Z'); p.style.cursor = 'pointer';
        const tip = document.createElementNS(NS, 'title'); tip.textContent = s.title + (s.artist ? ' — ' + s.artist : '') + ' · ' + x.kind + ' · ' + s.bpm + ' bpm'; p.appendChild(tip);
        p.addEventListener('click', () => play(s.f, k));
        svg.appendChild(p); arcs.push({ f: s.f, k, el: p, h: hue(s.bpm) });
      });
      at += s.sec.length * LEN + GAP;
    }
  }
  function grid(x) {
    const g = mk('div', 'display:flex;flex-direction:column;gap:2px');
    for (const [name, ticks, col] of [['S', x.S, '#f6c453'], ['K', x.K, '#7dd3fc']]) {
      const row = mk('div', 'display:flex;align-items:center;gap:1px'); row.appendChild(mk('span', 'width:14px;font:700 10px system-ui,sans-serif;color:#b9b2cc', name));
      for (let i = 0; i < 16; i++) row.appendChild(mk('span', 'width:15px;height:14px;border-radius:3px;margin-left:' + (i && i % 4 === 0 ? 5 : 0) + 'px;background:' + (ticks.some(t => Math.round(t / 6) % 16 === i) ? col : i % 4 === 0 ? '#2c2540' : '#1d1830')));
      g.appendChild(row);
    }
    g.title = 'The typical bar of this kind of section in the song: snare over kick, sixteen steps.';
    return g;
  }
  function paint() {
    const sounding = !!(S.on || S.busy);
    lit(mpbBtn, S.mpb); lit(fwdBtn, sounding && S.auto === 1, '#2ecc71'); lit(backBtn, sounding && S.auto === -1, '#2ecc71'); lit(loopBtn, sounding && !S.auto, '#2ecc71'); lit(stopBtn, !sounding, '#ff8a80'); lit(revBtn, S.rev);
    loopBtn.textContent = S.busy && !S.auto ? 'Loading…' : '▶ Loop'; passLbl.textContent = S.passes + '×';
    if (!S.all) { note.textContent = S.note || 'Open the DrumJam tab to load the spiral.'; return; }
    S.songs = S.all.filter(s => !S.mpb || s.mpb);
    draw();
    const hit = new Set(S.songs.filter(match).map(s => s.f));
    for (const a of arcs) {
      const on = S.on && S.on.f === a.f && S.on.k === a.k, song = S.sel && S.sel.f === a.f, here = song && S.sel.k === a.k, star = isFav(a.f, songOf(a.f).sec[a.k].kind);
      a.el.setAttribute('fill', on ? 'hsl(' + a.h + ',95%,66%)' : 'hsl(' + a.h + ',' + (star ? 80 : 55) + '%,' + (here ? 48 : star ? 46 : 30 + a.k * 5) + '%)');
      a.el.setAttribute('stroke', song ? '#ffffff' : star ? '#ffd76a' : 'none'); a.el.setAttribute('stroke-width', song ? (here ? 3 : 1.8) : 1.2);
      a.el.setAttribute('opacity', hit.has(a.f) ? 1 : 0.15);
    }
    if (S.sel) arcs.filter(a => a.f === S.sel.f).forEach(a => svg.appendChild(a.el));            // the chosen song's border on top
    note.textContent = S.note || (S.auto ? 'Playing ' + (S.auto > 0 ? 'forward' : 'backwards') + ': each section ' + (S.passes === 1 ? 'once' : S.passes + ' times') + ', then the ' + (S.auto > 0 ? 'next' : 'one before') + ' along the spiral, song after song.' + (S.rev ? ' Reverse is on.' : '') : '') || (S.songs.length + ' songs, ' + arcs.length + ' drum sections, slowest at the outside. Click an arc: its four bars of the song\'s drum stem loop. Click it again to stop.');
    // details
    det.textContent = '';
    const s = S.sel && songOf(S.sel.f), x = s && s.sec[S.sel.k];
    if (!x) det.appendChild(mk('div', 'color:#b9b2cc', 'Nothing chosen yet. Each arc is one section of one song\'s drums.'));
    else {
      const star = isFav(s.f, x.kind);
      det.append(mk('div', 'font:700 16px system-ui,sans-serif;color:#fff', s.title), mk('div', 'color:#b9b2cc;margin-top:-6px', s.artist || ''));
      const secs = mk('div', 'display:flex;flex-wrap:wrap;gap:6px');
      s.sec.forEach((y, k) => { const b = btn(y.kind, 'Loop the ' + y.kind + ' drums of this song.', () => play(s.f, k)); lit(b, k === S.sel.k, 'hsl(' + hue(s.bpm) + ',95%,66%)'); secs.appendChild(b); });
      det.append(secs, mk('div', '', x.kind + ' · ' + s.bpm + ' bpm · ' + x.n + ' bars from ' + clock(x.t) + ' (' + (x.t1 - x.t).toFixed(1) + ' s) · ' + x.even + ' of the ' + x.n + ' bars are the typical bar · ' + x.kind + ' is ' + x.bars + ' of the song\'s ' + s.of + ' bars'), grid(x));
      const acts = mk('div', 'display:flex;flex-wrap:wrap;gap:6px;align-items:center');
      const arrow = btn(star ? '★ In favorites' : '→ ★ Favorite', star ? 'Take this section out of the favorites.' : 'Move this drum section into the favorites.', () => fav(s.f, x.kind, !star)); lit(arrow, star, '#ffd76a');
      const jam = btn('→ DrumJam', 'Put this kick and snare into DrumJam\'s chosen sequence at ' + s.bpm + ' bpm and play it on DrumJam\'s sound. Its MPL shows in DrumJam.', () => { stop(); window.drumJam.usePattern({ name: s.title + ' ' + x.kind, K: x.K, S: x.S }, s.bpm); paint(); });
      acts.append(arrow, jam); det.appendChild(acts);
    }
    // favorites
    favBox.textContent = '';
    favBox.appendChild(mk('div', 'font:700 11px system-ui,sans-serif;letter-spacing:.08em;color:#b9b2cc', 'FAVORITES' + (S.favs.length ? ' · ' + S.favs.length : '')));
    if (!S.favs.length) favBox.appendChild(mk('div', 'color:#b9b2cc;font-size:12px', 'None yet. Choose a section and press → ★.'));
    const row = mk('div', 'display:flex;flex-wrap:wrap;gap:6px');
    S.favs.forEach(v => {
      const fs = songOf(v.f), k = fs ? fs.sec.findIndex(y => y.kind === v.kind) : -1; if (k < 0) return;
      const on = S.on && S.on.f === v.f && S.on.k === k, w = mk('span', 'display:inline-flex');
      const b = btn('★ ' + fs.title + ' · ' + v.kind + ' · ' + fs.bpm, 'Loop this favorite. Click again to stop.', () => play(v.f, k), ';border-radius:6px 0 0 6px;max-width:300px;overflow:hidden;text-overflow:ellipsis;border-color:#ffd76a'); lit(b, on, '#2ecc71'); if (!on) b.style.borderColor = '#ffd76a';
      w.append(b, btn('×', 'Take it out of the favorites.', () => fav(v.f, v.kind, false), ';border-left-width:0;border-radius:0 6px 6px 0;padding:5px 8px'));
      row.appendChild(w);
    });
    favBox.appendChild(row);
  }
  async function load() {
    if (S.all) return;
    try {
      const r = await fetch('/api/drum-patterns'), j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      S.all = j.spiral || []; S.favs = j.favorites || []; S.note = S.all.length ? '' : 'No drum sections yet: run extract.js and library.js in drumjam_coverage/.';
    } catch (e) { S.note = 'The drum spiral is not here: ' + e.message; }
    paint();
  }
  tab.addEventListener('click', load);
  paint();
  window.drumSpiral = { state: () => ({ songs: S.songs.length, arcs: arcs.length, sel: S.sel, on: S.on && { f: S.on.f, k: S.on.k, T0: S.on.T0, D: S.on.buf.duration }, favs: S.favs, busy: S.busy, note: S.note, auto: S.auto, rev: S.rev, passes: S.passes }), play, stop, auto, flip };
})();
