/* drum-library.js — SONG GROOVES, in the DrumJam tab (Bill 2026-12-01): "I wonder if there is a library of drum patterns
   from all of the songs - I would like to audition the sections, give you thumbs up, thumbs down, and have you make a
   drum circle selection across the patterns I like." And: "easy to play and create a drum pattern, maybe auditioning a
   stemmed drum section for each song, at the same time created as MPL ... fun to jam with my friends, so quick and easy."
     The patterns come from /api/drum-patterns (DRUM_PATTERNS.json, written by drumjam_coverage/library.js from every
   song's kick and snare stems): each song's groove, songs with the same kick and snare sharing one pattern.
     On every pattern: ▶ Song plays the drum stem of a song at the spot where it plays that groove (8 bars);
   ▶ DrumJam puts the pattern into DrumJam's chosen sequence at the song's tempo and plays it (its MPL shows in DrumJam);
   👍 and 👎 are stored at once in DRUM_PATTERN_VOTES.json. The sound goes where the Drums strip is routed. */
(function () {
  const host = document.getElementById('drumjam-tab'), tab = document.querySelector('.tab-btn[data-tab="drumjam"]');
  if (!host || !tab) return;
  const mk = (tag, css, txt) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; };
  const BTN = 'padding:5px 11px;border-radius:6px;border:1px solid #4b3b6b;background:#221a33;color:#e6defa;cursor:pointer;font:13px system-ui,sans-serif;white-space:nowrap';
  const lit = (b, on, col) => { b.style.background = on ? (col || '#c084fc') : '#221a33'; b.style.color = on ? '#15131c' : '#e6defa'; b.style.borderColor = on ? (col || '#c084fc') : '#4b3b6b'; };
  const box = mk('div', 'display:flex;flex-direction:column;gap:10px;padding:12px 14px;background:#15131c;color:#e6e6e6;border:1px solid #4b3b6b;border-radius:10px;font:13px/1.35 system-ui,sans-serif');
  box.id = 'drum-library'; host.appendChild(box);
  const L = { lib: null, votes: {}, show: 'all', mpb: false, text: '', note: '', now: null, loading: false };     // now: { id, kind: 'song' | 'jam', f, audio, timer }
  const head = mk('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:8px'), list = mk('div', 'display:flex;flex-direction:column;gap:4px'), note = mk('div', 'font-size:12px;color:#b9b2cc');
  const title = mk('div', 'font:700 15px system-ui,sans-serif;letter-spacing:.06em;color:#e6defa;margin-right:8px', 'SONG GROOVES');
  const shows = [['all', 'All'], ['up', '👍 Liked'], ['none', 'Not rated'], ['down', '👎']].map(([v, name]) => { const b = mk('button', BTN, name); b.type = 'button'; b.addEventListener('click', () => { L.show = v; paint(); }); return { v, b }; });
  const mpb = mk('button', BTN, 'MPB songs only'); mpb.type = 'button'; mpb.title = 'Only the patterns of songs on the band\'s songlist.'; mpb.addEventListener('click', () => { L.mpb = !L.mpb; paint(); });
  const find = mk('input', 'flex:0 1 220px;padding:5px 8px;border-radius:6px;border:1px solid #4b3b6b;background:#0f0d15;color:#e6defa;font:13px system-ui,sans-serif'); find.type = 'search'; find.placeholder = 'Find a song or artist';
  find.addEventListener('input', () => { L.text = find.value.trim().toLowerCase(); paint(); });
  head.append(title, ...shows.map(x => x.b), mpb, find);
  box.append(head, note, list);

  /* ── sound ─────────────────────────────────────────────────────────────────────────────── */
  function quiet() {
    const n = L.now; L.now = null;
    if (!n) return;
    clearTimeout(n.timer);
    if (n.audio) { try { n.audio.pause(); n.audio.src = ''; } catch (e) {} }
    if (n.kind === 'jam') { try { window.drumJam.stop(); } catch (e) {} }
  }
  function playSong(p, s) {
    const again = L.now && L.now.kind === 'song' && L.now.id === p.id && L.now.f === s.f;
    quiet(); try { window.drumJam.stop(); } catch (e) {}
    if (again) { paint(); return; }
    const a = new Audio('/api/audio/stems/' + encodeURIComponent(s.f) + '/drums.m4a');
    try { const to = window.drumJam.bus(); audioCtx.createMediaElementSource(a).connect(to); if (audioCtx.state === 'suspended') audioCtx.resume(); }     // where the Drums strip goes
    catch (e) { L.note = 'The audio engine is not ready: ' + e.message; paint(); return; }
    const len = 32 * 60 / (s.bpm || 120);
    const me = { id: p.id, kind: 'song', f: s.f, audio: a, timer: null }; L.now = me;
    a.addEventListener('loadedmetadata', () => { try { a.currentTime = Math.max(0, s.t || 0); } catch (e) {} }, { once: true });
    a.addEventListener('error', () => { if (L.now === me) { L.note = 'The drum stem of ' + s.title + ' did not load.'; quiet(); paint(); } });
    a.play().then(() => { if (L.now === me) me.timer = setTimeout(() => { if (L.now === me) { quiet(); paint(); } }, (len + 0.4) * 1000); })
      .catch(e => { if (L.now === me) { L.note = 'The drum stem of ' + s.title + ' did not play: ' + e.message; quiet(); paint(); } });
    L.note = 'The drums of ' + s.title + (s.artist ? ' (' + s.artist + ')' : '') + ', 8 bars from ' + Math.floor(s.t / 60) + ':' + String(Math.floor(s.t % 60)).padStart(2, '0') + ', ' + s.bpm + ' bpm.';
    paint();
  }
  function playJam(p) {
    const again = L.now && L.now.kind === 'jam' && L.now.id === p.id;
    quiet();
    if (again) { paint(); return; }
    const s = p.songs[0];
    window.drumJam.usePattern({ name: s.title, K: p.K, S: p.S }, s.bpm);
    L.now = { id: p.id, kind: 'jam' };
    L.note = 'DrumJam plays the groove of ' + s.title + ' at ' + s.bpm + ' bpm, in its chosen sequence. Its MPL is in the DrumJam panel above; the cymbal, tempo and fill there apply.';
    paint();
  }
  setInterval(() => { if (L.now && L.now.kind === 'jam' && !window.drumJam.playing()) { L.now = null; paint(); } }, 500);   // stopped from DrumJam's own Stop
  async function vote(p, v) {
    const want = L.votes[p.id] === v ? 0 : v;
    try {
      const r = await fetch('/api/drum-patterns/vote', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: p.id, vote: want }) }), j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      L.votes = j.votes || {}; L.note = '';
    } catch (e) { L.note = 'The thumb was not stored: ' + e.message; }
    paint();
  }

  /* ── the list ──────────────────────────────────────────────────────────────────────────── */
  function grid(p) {
    const g = mk('div', 'display:flex;flex-direction:column;gap:2px;flex:0 0 auto');
    for (const [name, ticks, col] of [['S', p.S, '#f6c453'], ['K', p.K, '#7dd3fc']]) {
      const row = mk('div', 'display:flex;align-items:center;gap:1px');
      row.appendChild(mk('span', 'width:14px;font:700 10px system-ui,sans-serif;color:#b9b2cc', name));
      for (let i = 0; i < 16; i++) {
        const on = ticks.some(t => Math.round(t / 6) % 16 === i), off = on && !ticks.includes(i * 6);
        row.appendChild(mk('span', 'width:17px;height:15px;border-radius:3px;margin-left:' + (i && i % 4 === 0 ? 5 : 0) + 'px;background:' + (on ? col : i % 4 === 0 ? '#2c2540' : '#1d1830') + (off ? ';opacity:.6' : '')));
      }
      g.appendChild(row);
    }
    g.title = 'Snare (top) and kick, sixteen steps of one bar. A paler square is a swung or early hit.';
    return g;
  }
  function row(p) {
    const r = mk('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:6px 8px;border-radius:8px;background:#1a1626;border:1px solid ' + (L.now && L.now.id === p.id ? '#2ecc71' : '#2c2540'));
    const v = L.votes[p.id] || 0, songs = L.mpb ? p.songs.filter(s => s.mpb) : p.songs;
    const b = (txt, tip, fn, on, col) => { const x = mk('button', BTN, txt); x.type = 'button'; x.title = tip; x.addEventListener('click', (e) => { x.blur(); fn(e); }); lit(x, on, col); return x; };
    const s0 = songs[0];
    r.append(grid(p),
      b(L.now && L.now.kind === 'song' && L.now.id === p.id ? '■ Song' : '▶ Song', 'Play the drum stem of ' + s0.title + ' where it plays this groove (8 bars). Click again to stop.', () => playSong(p, s0), L.now && L.now.kind === 'song' && L.now.id === p.id, '#2ecc71'),
      b(L.now && L.now.kind === 'jam' && L.now.id === p.id ? '■ DrumJam' : '▶ DrumJam', 'Put this groove into DrumJam\'s chosen sequence at ' + s0.bpm + ' bpm and play it on DrumJam\'s sound. Click again to stop.', () => playJam(p), L.now && L.now.kind === 'jam' && L.now.id === p.id, '#2ecc71'),
      b('👍', 'I like this groove.', () => vote(p, 1), v === 1, '#2ecc71'), b('👎', 'Not this one.', () => vote(p, -1), v === -1, '#ff6b81'));
    const chips = mk('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:5px;flex:1 1 300px;min-width:0');
    chips.appendChild(mk('span', 'font:700 12px system-ui,sans-serif;color:#b9b2cc', songs.length + (songs.length === 1 ? ' song' : ' songs')));
    songs.slice(0, 6).forEach(s => {
      const c = mk('button', BTN + ';font-size:12px;padding:3px 8px;max-width:230px;overflow:hidden;text-overflow:ellipsis', s.title + ' · ' + s.bpm); c.type = 'button';
      c.title = s.title + (s.artist ? ' — ' + s.artist : '') + ': this groove in ' + s.n + ' of its ' + s.of + ' eight-bar stretches. Click to hear its drum stem there.';
      c.addEventListener('click', () => { c.blur(); playSong(p, s); });
      lit(c, L.now && L.now.kind === 'song' && L.now.id === p.id && L.now.f === s.f, '#2ecc71');
      chips.appendChild(c);
    });
    if (songs.length > 6) chips.appendChild(mk('span', 'font-size:12px;color:#b9b2cc', '+ ' + (songs.length - 6) + ' more'));
    r.appendChild(chips);
    return r;
  }
  function paint() {
    shows.forEach(x => lit(x.b, L.show === x.v)); lit(mpb, L.mpb);
    list.textContent = '';
    if (!L.lib) { note.textContent = L.note || (L.loading ? 'Loading the song grooves…' : ''); return; }
    const pats = L.lib.filter(p => {
      const v = L.votes[p.id] || 0;
      if (L.show === 'up' ? v !== 1 : L.show === 'down' ? v !== -1 : L.show === 'none' ? v !== 0 : false) return false;
      if (L.mpb && !p.songs.some(s => s.mpb)) return false;
      return !L.text || p.songs.some(s => (s.title + ' ' + s.artist).toLowerCase().includes(L.text));
    });
    const up = Object.values(L.votes).filter(v => v === 1).length, down = Object.values(L.votes).filter(v => v === -1).length;
    note.textContent = L.note || (pats.length + ' of ' + L.lib.length + ' drum patterns, the commonest first. ▶ Song is the real drum stem; ▶ DrumJam is the same kick and snare on DrumJam\'s sound. '
      + up + ' liked, ' + down + ' turned down: the thumbs are stored as you click, for the drum circle.');
    pats.forEach(p => list.appendChild(row(p)));
  }
  async function load() {
    if (L.lib || L.loading) return;
    L.loading = true; paint();
    try {
      const r = await fetch('/api/drum-patterns'), j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      L.lib = j.patterns; L.votes = j.votes || {}; L.note = '';
    } catch (e) { L.note = 'The song grooves are not here: ' + e.message; }
    L.loading = false; paint();
  }
  tab.addEventListener('click', load);
  window.drumLibrary = { state: () => ({ n: L.lib ? L.lib.length : 0, votes: L.votes, now: L.now && { id: L.now.id, kind: L.now.kind }, note: L.note }) };
})();
