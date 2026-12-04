/* spiral-mpl.js — THE MPL ON THE DRUM SPIRAL (Bill 2026-12-04): "I love the drum spiral. It makes me want to make a way for MPL
   to play a section from the drum spiral 1 or more times. Use case: MPL `American Idiot` (default is 1 cycle) if put in
   background the MPL can play along with it. in sequence it enables a call and response". His answer to "which MPL?": "Either,
   with a switch". He put the choice of rows off ("save this for later features discussion"); the cycle and the call-and-response
   rules below are assumptions, said so in the reply.
     MPL switches it on. The spiral keeps looping a section's four bars of drum stem (drum-spiral.js). Each section is played
   P times (its Passes: the walk's count; with Loop alone the same rhythm goes on) and the MPL has the LAST N of those P passes
   (the stepper, 1 until changed; at most P).
     TOGETHER: the drums keep going and the MPL's parts play over them in those passes: the MPL comes in on top.
     TAKE TURNS: in those passes the drums and the bass stem drop out and the MPL answers alone (at most P-1 passes, so the drums
   are heard first).
     WHICH MPL: THIS SONG's (the MPL of the spiral's own song, for the same four bars: its bass, guitar, piano, vocals and other
   rows; the drum stem already carries the drums, and the bass stem too when Bass is on) or the LOADED SONG's (the player's song,
   its four bars from the bar the playhead is in, stretched or squeezed to the spiral's loop; its key is not changed).
     The notes go where the MPL SOUND switch sends them (Mac Music kit, or Logic through the IAC bus), scheduled ahead on the
   audio clock from the spiral's own loop clock, so they stay on the beat of the loop; Reverse mirrors them in time.
   Drums here means the MPL's channel 10, which is left out. Plain script: nothing global but window.spiralMpl. */
(function () {
  const box = document.getElementById('drum-spiral'), SP = window.drumSpiral;
  if (!box || !SP || !SP.clock || typeof mplDrumsBuild !== 'function') return;
  const mk = (tag, css, txt) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; };
  const BTN = 'padding:5px 11px;border-radius:6px;border:1px solid #4b3b6b;background:#221a33;color:#e6defa;cursor:pointer;font:13px system-ui,sans-serif;white-space:nowrap';
  const lit = (b, on, col) => { b.style.background = on ? (col || '#c084fc') : '#221a33'; b.style.color = on ? '#15131c' : '#e6defa'; b.style.borderColor = on ? (col || '#c084fc') : '#4b3b6b'; };
  const btn = (txt, tip, fn, css) => { const b = mk('button', BTN + (css || ''), txt); b.type = 'button'; b.title = tip; b.addEventListener('click', () => { b.blur(); fn(); }); return b; };
  const LEFT = ';border-radius:6px 0 0 6px', RIGHT = ';border-radius:0 6px 6px 0;margin-left:-1px';
  const LOOKAHEAD = 0.35, LATE = 0.02;                        // s: how far ahead notes are posted; how late a note may still be played

  const M = { on: false, src: 'song', mode: 'together', n: 1, plan: null, planKey: '', why: '', uid: 0, t0: 0, rest: '', gen: 0,
              done: new Map(), uids: new WeakMap(), seen: new WeakSet(), nuid: 0, active: false, log: [], sent: 0, err: '' };
  const keyOf = (c) => M.src + '|' + c.f + '|' + c.k + '|' + (M.src === 'loaded' && typeof currentSong !== 'undefined' && currentSong ? currentSong.folderName : '');

  /* ── the row of controls, under the spiral's three header rows ───────────────────────────────────────────────── */
  const row = mk('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:8px');
  const label = (t) => mk('span', 'font:12px system-ui,sans-serif;color:#b9b2cc', t);
  const onBtn = btn('MPL', 'The MPL plays a section of the spiral along with its drums: its bass, guitar, piano, vocal and other rows, on the MPL SOUND you chose (Mac Music kit or Logic). Off until you switch it on.', () => { M.on = !M.on; M.planKey = ''; paint(); });
  const srcSong = btn('This song', 'The MPL of the song whose drums loop: the same four bars of its MPL, in step with the drum stem.', () => { M.src = 'song'; paint(); }, LEFT);
  const srcLoaded = btn('Loaded song', 'The MPL of the song loaded in the player: its four bars from the bar its playhead is in, stretched to the spiral\'s tempo. Its key stays as it is.', () => { M.src = 'loaded'; paint(); }, RIGHT);
  const modeTog = btn('Together', 'The drums keep looping and the MPL plays on top of them.', () => { M.mode = 'together'; paint(); }, LEFT);
  const modeTurn = btn('Take turns', 'Call and response: the drums (and the bass stem) play, then drop out while the MPL answers alone, then the drums again. Needs Passes of 2 or more.', () => { M.mode = 'turns'; paint(); }, RIGHT);
  const stepWrap = mk('div', 'display:inline-flex;align-items:center;gap:4px'), stepLbl = mk('span', 'min-width:30px;text-align:center;font:700 13px system-ui,sans-serif;color:#e6defa');
  stepWrap.title = 'How many of a section\'s passes (the Passes stepper) the MPL has, counted from the last one back. 1 until you change it: the MPL plays the last pass.';
  stepWrap.append(btn('−', 'One pass fewer for the MPL.', () => { M.n = Math.max(1, M.n - 1); paint(); }, ';padding:5px 9px'), stepLbl, btn('+', 'One pass more for the MPL.', () => { M.n = Math.min(32, M.n + 1); paint(); }, ';padding:5px 9px'));
  const status = mk('div', 'font-size:12px;color:#b9b2cc;flex:1 1 300px');
  const g1 = mk('div', 'display:inline-flex'), g2 = mk('div', 'display:inline-flex');
  g1.append(srcSong, srcLoaded); g2.append(modeTog, modeTurn);
  row.append(onBtn, label('of'), g1, label('plays'), stepWrap, g2, status);
  box.insertBefore(row, box.children[3] || null);            // after the spiral's head, head2 and head3 rows

  /* ── the MPL of a song, as parts without the drums ───────────────────────────────────────────────────────────── */
  const banks = new Map();                                   // song folder → Promise of its MPL bank (null when it has none)
  function bankOf(folder) {
    if (typeof mplDrums !== 'undefined' && mplDrums && mplDrums.folder === folder && mplDrums.bank) return Promise.resolve(mplDrums.bank);
    if (!banks.has(folder)) {
      if (banks.size > 12) banks.delete(banks.keys().next().value);
      banks.set(folder, fetch('/api/song/' + encodeURIComponent(folder) + '/mpl', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => (j && j.bank) || null)
        .then(b => { if (!b) banks.delete(folder); return b; }).catch(() => { banks.delete(folder); return null; }));
    }
    return banks.get(folder);
  }
  function buildOf(folder, bank) {                           // the song as written: the MPL Player's switches belong to the loaded song's rows
    const keep = mplLive; mplLive = mplLiveNew();
    try { return mplDrumsBuild(folder, bank); } finally { mplLive = keep; }
  }
  function loadedSpan(B, n) {                                // the n bars of the loaded song from the bar the playhead is in: [a, b, bar number] in its seconds
    const ae = typeof mplDrumsMaster === 'function' ? mplDrumsMaster() : null, pos = ae ? ae.currentTime || 0 : 0;
    const bt = B.beatT, bpb = B.bpb || 4, spb = 60 / (B.bpm || 120);
    const timeOf = (b) => { if (!bt) return B.t0 + b * spb; const m = bt.length - 1; if (b <= 0) return bt[0] + b * (bt[1] - bt[0]); if (b >= m) return bt[m] + (b - m) * (bt[m] - bt[m - 1]); const i = Math.floor(b); return bt[i] + (b - i) * (bt[i + 1] - bt[i]); };
    let i = 0, i0 = 0;
    if (bt) { let best = 1e9; bt.forEach((x, j) => { if (Math.abs(x - B.t0) < best) { best = Math.abs(x - B.t0); i0 = j; } if (x <= pos) i = j; }); }
    else { i = Math.max(0, Math.floor((pos - B.t0) / spb)); }
    const b0 = i0 + Math.floor((i - i0) / bpb) * bpb;
    return [timeOf(b0), timeOf(b0 + n * bpb), Math.round(b0 / bpb) + 1];
  }
  async function makePlan(c) {
    const key = keyOf(c);
    M.planKey = key; M.plan = null; M.why = '';
    try {
      let folder, a, b, bar = null;
      if (M.src === 'song') { folder = c.f; a = c.x.t; b = c.x.t1; }
      else {
        folder = typeof currentSong !== 'undefined' && currentSong && currentSong.type === 'stems' ? currentSong.folderName : null;
        if (!folder || typeof mplDrums === 'undefined' || !mplDrums || mplDrums.folder !== folder) throw new Error('no song with an MPL is loaded in the player');
      }
      const bank = await bankOf(folder);
      if (!bank) throw new Error('that song has no MPL file');
      const B = buildOf(folder, bank);
      if (M.src === 'loaded') [a, b, bar] = loadedSpan(B, c.x.n || 4);
      if (!(b > a)) throw new Error('the bars could not be found');
      const parts = [];
      for (const strip of Object.keys(B.parts)) {
        if (strip === 'drums') continue;
        const P = B.parts[strip], ev = P.events.filter(e => e.t >= a - 1e-6 && e.t < b - 1e-6).map(e => ({ u: e.t - a, len: e.len, ch: e.ch, notes: e.notes }));
        const st = B.stems && B.stems[strip];
        parts.push({ strip, ch: P.ch, pc: P.pc != null ? P.pc : (st && st.program >= 0 && st.program <= 127 ? st.program | 0 : (typeof MPL_SEND !== 'undefined' && MPL_SEND[strip] ? MPL_SEND[strip].prog : null)), events: ev });
      }
      if (M.planKey !== key) return;
      M.plan = { key, folder, a, b, bar, parts, pcSent: false };
      if (!parts.some(p => p.events.length)) M.why = 'the MPL has no notes (other than drums) in those bars';
    } catch (e) { if (M.planKey === key) M.why = e.message || String(e); }
  }

  /* ── the scheduler: every 25 ms, the notes of the next third of a second of the loop ───────────────────────── */
  const tagNow = () => 'spmpl' + M.gen;
  function cancelAll() {
    const tag = tagNow(); M.gen++;
    try { fetch('/api/midi/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag, flush: true }) }).catch(() => {}); } catch (e) {}
    if (typeof macKitCancel === 'function') macKitCancel(tag);
  }
  function idle() {
    if (!M.active) return;
    M.active = false; cancelAll(); try { SP.gateReset(); } catch (e) {} M.done.clear(); M.uid = 0;
  }
  const uidOf = (o) => { if (!M.uids.has(o)) M.uids.set(o, ++M.nuid); return M.uids.get(o); };
  const doneOf = (uid) => { if (!M.done.has(uid)) { M.done.set(uid, new Set()); for (const k of [...M.done.keys()]) if (k < uid - 2) M.done.delete(k); } return M.done.get(uid); };
  const passesOf = (c) => { const P = Math.max(1, c.passes | 0); return M.mode === 'turns' ? Math.min(M.n, P - 1) : Math.min(M.n, P); };   // how many of its last passes the MPL has
  function tick() {
    const c = M.on && typeof audioCtx !== 'undefined' && audioCtx ? SP.clock() : null;
    if (!c || !c.x) { idle(); return; }
    if (!M.seen.has(c.on)) {                                 // a section that has just taken over: its first pass is the drums', whatever state the last section left the gate in
      M.seen.add(c.on);
      if (M.mode === 'turns' && c.passes >= 2) { try { SP.gate(1, Math.max(audioCtx.currentTime, c.T0 - 0.02)); } catch (e) {} }
    }
    if (M.planKey !== keyOf(c)) makePlan(c);
    const nx = SP.nextArc(); if (nx && M.src === 'song') bankOf(nx.f);        // the next song's MPL is fetched while this section loops
    const plan = M.plan;
    if (!plan || plan.key !== M.planKey) return;
    M.active = true;
    const uid = uidOf(c.on), P = Math.max(1, c.passes | 0), N = passesOf(c), rest = [c.rev, M.mode, M.n, M.src, P, c.bass, plan.key].join('|');
    if (uid !== M.uid) { M.uid = uid; M.t0 = c.T0; M.rest = rest; }          // another section: what the last one still has to play is left alone
    else if (rest !== M.rest || Math.abs(c.T0 - M.t0) > 0.001) { cancelAll(); try { SP.gateReset(); } catch (e) {} doneOf(uid).clear(); M.rest = rest; M.t0 = c.T0; }
    const done = doneOf(uid), ac = audioCtx.currentTime, hz = ac + LOOKAHEAD, D = c.D, scale = D / (plan.b - plan.a), tag = tagNow();
    if (!plan.pcSent) { plan.pcSent = true; for (const p of plan.parts) if (p.pc != null && p.events.length) mplDrumsPost({ port: 'IAC', type: 'pc', channel: p.ch, program: p.pc }); }
    for (let p = Math.max(0, Math.floor((ac - LATE - c.T0) / D)); c.T0 + p * D <= hz; p++) {
      const start = c.T0 + p * D, mine = N > 0 && (p % P) >= P - N;
      if (M.mode === 'turns' && !done.has('g' + p)) {          // the drums and bass step aside 15 ms before the MPL's passes, and are back 20 ms before the next drum pass (the gate takes 4 ms to turn)
        done.add('g' + p);
        try { SP.gate(mine ? 0 : 1, Math.max(ac, start - (mine ? 0.015 : 0.02))); } catch (e) {}
      }
      if (!mine) continue;
      for (const part of plan.parts) {
        if (part.strip === 'bass' && c.bass && M.src === 'song') continue;     // the bass stem is playing that line already
        part.events.forEach((e, i) => {
          const u = e.u * scale, len = Math.max(0.02, Math.min(e.len * scale, D - u)), q = c.rev ? D - u - len : u, at = start + q;
          if (at < ac - LATE || at >= hz) return;
          const key = p + '|' + part.strip + '|' + i; if (done.has(key)) return; done.add(key);
          const atMs = Date.now() + Math.max(0, (at - ac) * 1000);
          for (const [note, vel] of e.notes) {
            const v = Math.max(1, Math.min(127, Math.round(vel)));
            mplDrumsPost({ port: 'IAC', type: 'note_on', channel: e.ch, note, velocity: v, at: atMs, tag })
              .then(r => { if (r && !r.error) { M.sent++; M.err = ''; } else M.err = (r && r.error) || 'no reply from the MIDI sidecar'; });
            mplDrumsPost({ port: 'IAC', type: 'note_off', channel: e.ch, note, velocity: 0, at: atMs + Math.max(60, len * 850), tag });
            if (M.log.length > 600) M.log.shift();
            M.log.push({ p, strip: part.strip, note, vel: v, at, q, len, uid });
          }
        });
      }
    }
  }
  setInterval(() => { try { tick(); } catch (e) { console.warn('[spiral-mpl] tick', e); } }, 25);

  /* ── the picture ─────────────────────────────────────────────────────────────────────────────────────────────── */
  function paint() {
    lit(onBtn, M.on, '#2ecc71'); lit(srcSong, M.src === 'song'); lit(srcLoaded, M.src === 'loaded'); lit(modeTog, M.mode === 'together'); lit(modeTurn, M.mode === 'turns');
    stepLbl.textContent = M.n + '×';
    const c = SP.clock(), P = c ? Math.max(1, c.passes | 0) : null;
    let t;
    if (!M.on) t = 'Off. Switch MPL on and the MPL plays the last ' + M.n + (M.n === 1 ? ' pass' : ' passes') + ' of each section, ' + (M.mode === 'together' ? 'over the drums.' : 'with the drums dropped out.');
    else if (!c) t = 'Press Loop on a section: the MPL joins it.';
    else if (M.mode === 'turns' && P < 2) t = 'Take turns needs Passes of 2 or more.';
    else if (M.why) t = 'No MPL here: ' + M.why + '.';
    else if (!M.plan) t = 'Loading the MPL…';
    else {
      const N = passesOf(c), strips = M.plan.parts.filter(p => p.events.length && !(p.strip === 'bass' && c.bass && M.src === 'song')).map(p => p.strip);
      t = (M.src === 'song' ? 'This song' : 'Loaded song' + (M.plan.bar ? ', bar ' + M.plan.bar : '')) + ': ' + (strips.join(', ') || 'no parts') + ' play the last ' + N + ' of ' + P + (P === 1 ? ' pass' : ' passes') + (M.mode === 'turns' ? ', the drums out.' : ', over the drums.')
        + (M.err ? ' MIDI: ' + M.err : '');
    }
    status.textContent = t;
  }
  setInterval(paint, 500);
  paint();
  window.spiralMpl = { state: () => ({ on: M.on, src: M.src, mode: M.mode, n: M.n, why: M.why, planKey: M.planKey, plan: M.plan && { folder: M.plan.folder, a: M.plan.a, b: M.plan.b, bar: M.plan.bar, parts: M.plan.parts.map(p => ({ strip: p.strip, ch: p.ch, pc: p.pc, events: p.events.length })) }, sent: M.sent, err: M.err, log: M.log.slice() }),
    set: (o) => { Object.assign(M, o); paint(); }, clearLog: () => { M.log.length = 0; } };
})();
