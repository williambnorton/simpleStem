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
     THE TRANSPORT (Bill 2026-12-02): "a single button is either GREEN BUTTON Loop or Red Button STOP", with Play backwards
   on its left and Play forward on its right, and "The # of cycles is by default 4 - make this adjustable": − N× + sets how many
   times a section plays before a walk moves on (1 to 32). A press on the lit Play button ends the walk; the section loops on.
     BASS, LEVELS, SECTIONS, HOVER, ORDER (Bill 2026-12-02): "add a "bass" button to add in the bass stem for the section. Also
   for each instrument here I'd like to be able to adjust the level between the drums and the bass. Also add a button for the #
   of sections the drum wheel consists of for each song. Right now is 3 - I think 5 is the max. Add hover over identification"
   and "some ordering choices that might be fun". Bass loops the same bars of the song's bass stem, started at the same instant
   as the drums, and plays where the Bass strip is routed. Drums and Bass each have a level. − N sections + shows a song's N
   biggest kinds of section (1 to 5; library.js writes up to five). A label follows the pointer over an arc: song, artist,
   section, tempo, key. Order: slow to fast, by key (round the circle of fifths, a minor key beside its relative major),
   sparse to busy (kick and snare hits a bar), or shuffled. The colour stays the tempo.
     TONE, AND A FAVORITE BY CONTROL-CLICK (Bill 2026-12-02): "I want a tone knob to add highs or trim them" and "a way to
   highlight a favorite drum edge for later. like a control-click puts yellow border and save these favorites". The tone dial
   is the strips' dial (the same shelf: up to 15 dB more or less above 2 kHz) on what the spiral plays, drums and bass. A
   control-click (or a right-click) on an arc puts it among the favorites or takes it out, without starting or stopping
   anything; a favorite arc has a yellow border, also while its song is the chosen one.
     FILTERS, MORE ORDERS, THE WALK'S DIRECTION, OVER TO THE SONG (Bill 2026-12-02): "filter buttons to reduce the # of song
   sections. Blues, Rock, Hard Rock, Jazzy, 60's,70's,80s, 90's 00's 10's 20's Unknown genre", "an 'ordering' by default (the way
   it is now), and add sortByPlayCount, sortByNewest, sortByOldest", "playForward to play each section in turn from inside to
   outside the spiral" (and Play backwards from the outside to the inside), and "an easy way to click over to the song in loop
   mode over the currently playing section". The genre and the release year of a song come with the spiral (library.js takes
   them from drumjam_coverage/song_tags.json, which Claude filled in from what it knows of the songs). Genre buttons add up
   (Blues or Rock), decade buttons add up, and a song has to pass both rows; All clears them. Play count is the player's count
   of the song (songLibrary). Newest and Oldest go by the release year. "→ Song, LOOPER on" stops the spiral and hands the
   section to the player as a LoopList button would: the song loads, plays from those bars and the LOOPER takes the section of
   the song they are in.
     A WALK STAYS IN THE SONG FIRST (Bill 2026-12-02): "loop and play forward means you should play the section $n times then
   play the next one in the same song if there is another section, and if not, then move on to the next section, back to
   back". Play forward goes through the song's sections in their order (the one chosen, then the next, to its last) and then
   on to the first section of the next song outwards. So that this is still one path from the inside of the spiral to the
   outside, a song's first section is drawn at the inner end of its arcs. Play backwards is the same path the other way.
     TURNED ROUND AGAIN (Bill 2026-12-04): "play backwards and play foreword are backwards. forward should go towards the middle of the spiral". Play forward
   now walks from the outside to the middle: a song's sections in their order, then the first section of the next song inwards; a song's first
   section is drawn at the OUTER end of its arcs again; Play backwards walks from the middle outwards. */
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
  const S = { all: null, songs: [], favs: [], mpb: false, text: '', sel: null, on: null, busy: false, note: '', gen: 0, drawn: '', auto: 0, rev: false, passes: 4, timer: 0, turn: 0, tail: [],
    inPlayer: true, bass: false, vol: { drums: 1, bass: 1 }, tone: 0, secs: 3, order: 'tempo', rank: new Map(), genres: new Set(), decades: new Set() };    // sel: { f, k }; on: { f, k, buf, bbuf, src, bsrc, T0 }; auto: 1 forward, -1 backwards
  const AHEAD = 0.25;                                        // s before the loop's edge that the next section is set up
  const ROW = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px';
  const head = mk('div', ROW), head2 = mk('div', ROW), head3 = mk('div', ROW), body = mk('div', 'display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start');
  const mpbBtn = btn('MPB songs only', 'Only the songs on the band\'s songlist: fewer and bigger arcs.', () => { S.mpb = !S.mpb; paint(); });
  const find = mk('input', 'flex:0 1 220px;padding:5px 8px;border-radius:6px;border:1px solid #4b3b6b;background:#0f0d15;color:#e6defa;font:13px system-ui,sans-serif'); find.type = 'search'; find.placeholder = 'Find a song or artist';
  find.addEventListener('input', () => { S.text = find.value.trim().toLowerCase(); paint(); });
  const note = mk('div', 'font-size:12px;color:#b9b2cc;flex:1 1 300px');
  const SEG = ';border-radius:0;margin-left:-1px';
  const backBtn = btn('◀◀ Play backwards', 'Play forward\'s path the other way: the section plays its number of times, then the song\'s section before it, and after its first one the last section of the song before it, outwards, to the outside of the spiral. Starts at the chosen section, or in the middle. Press it again to stay on the section.', () => auto(-1), ';border-radius:6px 0 0 6px');
  const goBtn = btn('▶ Loop', 'Green: loop the chosen section (with nothing chosen, the outermost one). Red: stop.', () => { if (S.on || S.busy) { S.auto = 0; stop(); paint(); } else hold(); }, SEG + ';font-weight:700;min-width:84px');
  const fwdBtn = btn('▶▶ Play forward', 'The section plays its number of times, then the song\'s next section, and after its last one the first section of the next song inwards, back to back, to the middle of the spiral. Starts at the chosen section, or at the outside. Press it again to stay on the section.', () => auto(1), SEG + ';border-radius:0 6px 6px 0');
  const transport = mk('div', 'display:inline-flex'); transport.append(backBtn, goBtn, fwdBtn);
  const stepper = (tip, down, up) => { const w = mk('div', 'display:inline-flex;align-items:center;gap:4px'), l = mk('span', 'min-width:30px;text-align:center;font:700 13px system-ui,sans-serif;color:#e6defa'); w.title = tip; w.append(btn('−', tip, down, ';padding:5px 9px'), l, btn('+', tip, up, ';padding:5px 9px')); w.lbl = l; return w; };
  const passSet = (n) => { S.passes = Math.max(1, Math.min(32, n)); arm(); paint(); };
  const passBox = stepper('How many times a section plays before Play forward or Play backwards moves on. 4 until you change it.', () => passSet(S.passes - 1), () => passSet(S.passes + 1));
  const secSet = (n) => { S.secs = Math.max(1, Math.min(5, n)); paint(); };
  const secBox = stepper('How many sections every song has on the spiral: its biggest kinds of section first. 1 to 5; a song with fewer kinds shows what it has.', () => secSet(S.secs - 1), () => secSet(S.secs + 1));
  const revBtn = btn('⟲ Reverse', 'Play the loop backwards, like a record turning the other way. A switch: it stays on for every section until you press it again.', () => flip());
  const playerBtn = btn('In player', 'On: a section plays in the player, on the song\'s own timeline, drums alone with the other strips muted: its meters and visualizer work and a strip you unmute joins in time. Off: the spiral plays the drums on its own, with Reverse, Bass, levels and tone.', () => { const o = S.on; if (o) { S.auto = 0; stop(); } S.inPlayer = !S.inPlayer; paint(); });
  const bassBtn = btn('Bass', 'Add the song\'s bass stem for the same bars, in step with the drums. It plays where the Bass strip is routed. A switch: it stays on for every section.', () => bassSet());
  const level = (stem, name) => {
    const w = mk('label', 'display:inline-flex;align-items:center;gap:5px;font:12px system-ui,sans-serif;color:#b9b2cc'), r = mk('input', 'width:92px;accent-color:#c084fc'), v = mk('span', 'min-width:34px;color:#e6defa');
    r.type = 'range'; r.min = 0; r.max = 100; r.value = 100; r.title = 'The level of the ' + name.toLowerCase() + ' in the spiral.';
    r.addEventListener('input', () => { S.vol[stem] = r.value / 100; v.textContent = r.value + '%'; if (outs[stem]) outs[stem].g.gain.setTargetAtTime(S.vol[stem], audioCtx.currentTime, 0.01); });
    v.textContent = '100%'; w.append(name, r, v); return w;
  };
  const ORDERS = [['tempo', 'Default', 'The order the spiral starts in: by tempo, the slowest song at the outside.'], ['key', 'Key', 'By key, round the circle of fifths from C; a minor key sits beside its relative major (A minor by C major), so neighbours share their notes.'],
    ['busy', 'Sparse → busy', 'By how many kick and snare hits a bar the shown sections have: the barest beats at the outside.'], ['shuffle', 'Shuffle', 'A chance order. Press again for another.'],
    ['plays', 'Play count', 'By how often the song has been played in the player: the most played at the outside, the never played in the middle.'], ['newest', 'Newest', 'By the song\'s release year: the newest at the outside. Songs without a year go to the middle.'], ['oldest', 'Oldest', 'By the song\'s release year: the oldest at the outside. Songs without a year go to the middle.']];
  const orderBox = mk('div', 'display:inline-flex'), orderBtns = {};
  ORDERS.forEach(([id, txt, tip], i) => { orderBtns[id] = btn(txt, tip, () => { S.order = id; if (id === 'shuffle') { S.rank = new Map((S.all || []).map(x => [x.f, Math.random()])); S.drawn = ''; } paint(); }, i ? SEG + (i === ORDERS.length - 1 ? ';border-radius:0 6px 6px 0' : '') : ';border-radius:6px 0 0 6px'); orderBox.appendChild(orderBtns[id]); });
  const toneDial = makeToneDial('Drum spiral', () => S.tone, (t) => { S.tone = t; for (const o of Object.values(outs)) o.tone.gain.setTargetAtTime(toneDb(t), audioCtx.currentTime, 0.02); });
  toneDial.style.cssText = 'width:auto;margin:0;color:#b9b2cc';
  head.append(mk('div', 'font:700 15px system-ui,sans-serif;letter-spacing:.06em;color:#e6defa;margin-right:8px', 'DRUM SPIRAL'), transport, passBox, playerBtn, revBtn, bassBtn, level('drums', 'Drums'), level('bass', 'Bass'), toneDial);
  head2.append(secBox, mk('span', 'font:12px system-ui,sans-serif;color:#b9b2cc', 'Order'), orderBox, mpbBtn, find);
  // filters: genre buttons add up, decade buttons add up, a song has to pass both
  const GENRES = ['Blues', 'Rock', 'Hard Rock', 'Jazzy', 'Unknown genre'], DECADES = [1960, 1970, 1980, 1990, 2000, 2010, 2020];
  const genreOf = (s) => s.genre || 'Unknown genre', decadeOf = (s) => s.year ? Math.floor(s.year / 10) * 10 : null;
  const shows = (s) => (!S.genres.size || S.genres.has(genreOf(s))) && (!S.decades.size || S.decades.has(decadeOf(s)));
  const joined = (i, n) => i ? SEG + (i === n - 1 ? ';border-radius:0 6px 6px 0' : '') : ';border-radius:6px 0 0 6px';
  const flick = (set, v) => { if (set.has(v)) set.delete(v); else set.add(v); paint(); };
  const allBtn = btn('All', 'Every genre and every decade.', () => { S.genres.clear(); S.decades.clear(); paint(); });
  const genreBox = mk('div', 'display:inline-flex'), decadeBox = mk('div', 'display:inline-flex'), genreBtns = {}, decadeBtns = {};
  GENRES.forEach((g, i) => { genreBtns[g] = btn(g, '', () => flick(S.genres, g), joined(i, GENRES.length)); genreBox.appendChild(genreBtns[g]); });
  DECADES.forEach((d, i) => { decadeBtns[d] = btn(String(d).slice(2) + "'s", '', () => flick(S.decades, d), joined(i, DECADES.length)); decadeBox.appendChild(decadeBtns[d]); });
  head3.append(mk('span', 'font:12px system-ui,sans-serif;color:#b9b2cc', 'Show'), allBtn, genreBox, decadeBox, note);
  const tipBox = mk('div', 'position:fixed;z-index:50;display:none;pointer-events:none;max-width:320px;padding:6px 9px;border-radius:6px;border:1px solid #4b3b6b;background:#0f0d15;color:#e6defa;font:12px/1.35 system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.5)');
  const svg = document.createElementNS(NS, 'svg'); svg.style.cssText = 'flex:1 1 560px;max-width:920px;min-width:320px;height:auto;aspect-ratio:1;touch-action:manipulation';
  const side = mk('div', 'flex:1 1 320px;min-width:280px;display:flex;flex-direction:column;gap:12px'), det = mk('div', 'display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid #2c2540;border-radius:8px;background:#1a1626;min-height:150px'), favBox = mk('div', 'display:flex;flex-direction:column;gap:6px');
  side.append(det, favBox); body.append(svg, side); box.append(head, head2, head3, body, tipBox);
  const key = (f, k) => f + '\n' + k, songOf = (f) => (S.all || []).find(s => s.f === f), isFav = (f, kind) => S.favs.some(x => x.f === f && x.kind === kind);
  const hue = (bpm) => Math.round(225 - 225 * Math.max(0, Math.min(1, (bpm - 60) / 130)));
  const clock = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  const match = (s) => !S.text || (s.title + ' ' + s.artist).toLowerCase().includes(S.text);        // the search box

  /* ── sound: the four bars, cut out of the song's drum stem (and its bass stem), looping ─────────────────────── */
  const cuts = new Map();                                    // stem/song folder → Promise of the sections' loops (AudioBuffers)
  function loops(s, stem) {
    const id = stem + '/' + s.f;
    if (!cuts.has(id)) {
      if (cuts.size >= 24) cuts.delete(cuts.keys().next().value);
      cuts.set(id, fetch('/api/audio/stems/' + encodeURIComponent(s.f) + '/' + stem + '.m4a').then(r => { if (!r.ok) throw new Error('the ' + (stem === 'bass' ? 'bass' : 'drum') + ' stem did not load (' + r.status + ')'); return r.arrayBuffer(); })
        .then(ab => audioCtx.decodeAudioData(ab)).then(full => s.sec.map(x => {
          const a = Math.max(0, Math.round(x.t * full.sampleRate)), n = Math.max(1, Math.min(full.length - a, Math.round((x.t1 - x.t) * full.sampleRate)));
          const b = audioCtx.createBuffer(full.numberOfChannels, n, full.sampleRate);
          for (let c = 0; c < full.numberOfChannels; c++) b.copyToChannel(full.getChannelData(c).subarray(a, a + n), c);
          return b;
        })).catch(e => { cuts.delete(id); throw e; }));
    }
    return cuts.get(id);
  }
  // The bass loops of a song when Bass is on; null when it is off or the stem does not load (the drums play on their own).
  const bassOf = (s) => S.bass ? loops(s, 'bass').catch(e => { S.note = 'No bass for ' + s.title + ': ' + ((e && e.message) || e); return null; }) : Promise.resolve(null);
  const flipped = new WeakMap();                             // a loop → the same loop with its samples in the opposite order
  function backwards(b) {
    if (!flipped.has(b)) {
      const r = audioCtx.createBuffer(b.numberOfChannels, b.length, b.sampleRate);
      for (let c = 0; c < b.numberOfChannels; c++) r.copyToChannel(b.getChannelData(c).slice().reverse(), c);
      flipped.set(b, r);
    }
    return flipped.get(b);
  }
  const outs = {};                                           // stem → { tone: the tone dial's shelf, g: its level, bus: where it is plugged in }
  function out(stem) {                                       // drums: where the Drums strip is routed; bass: where the Bass strip is
    const bus = stem === 'bass' && typeof macKitBus === 'function' ? macKitBus('bass') : window.drumJam.bus();
    let o = outs[stem];
    if (!o) { o = outs[stem] = { g: audioCtx.createGain(), gate: audioCtx.createGain(), tone: audioCtx.createBiquadFilter(), bus: null }; o.tone.type = 'highshelf'; o.tone.frequency.value = TONE_HZ; o.tone.connect(o.g); o.g.connect(o.gate); }      // the loop → tone → level → gate (spiral-mpl.js, Take turns) → bus
    if (o.bus !== bus) { try { o.gate.disconnect(); } catch (e) {} o.gate.connect(bus); o.bus = bus; }
    o.g.gain.value = S.vol[stem]; o.tone.gain.value = toneDb(S.tone);
    return o.tone;
  }
  function source(buf, when, offset, stem) {                 // a loop, forwards or backwards as Reverse stands, from `when` on the audio clock
    const src = audioCtx.createBufferSource(); src.buffer = S.rev ? backwards(buf) : buf; src.loop = true; src.connect(out(stem));
    src.onended = () => { try { src.disconnect(); } catch (e) {} };
    src.start(when, offset || 0);
    return src;
  }
  // The drums and, with Bass on, the bass start at one instant and from the same spot in the loop, so they stay in step.
  function begin(o, when, off) { o.src = source(o.buf, when, off, 'drums'); o.bsrc = S.bass && o.bbuf ? source(o.bbuf, when, off, 'bass') : null; }
  function end(o, when) {                                    // its sources stop at `when`
    for (const src of [o.src, o.bsrc]) if (src) { try { src.stop(when); } catch (e) {} S.tail.push(src); }
    o.src = o.bsrc = null; if (S.tail.length > 8) S.tail.splice(0, S.tail.length - 8);
  }
  function stop(keepPlayer) {
    const o = S.on; S.on = null; S.gen++; S.turn++; S.busy = false; clearTimeout(S.timer); clearInterval(S.timer);
    if (o && o.player && !keepPlayer && typeof spiralPlayerStop === 'function') spiralPlayerStop();      // the LOOPER off and the song paused
    for (const src of [o && o.src, o && o.bsrc, ...S.tail]) if (src) { try { src.stop(); src.disconnect(); } catch (e) {} }
    S.tail = [];
  }
  /* IN THE PLAYER (Bill 2026-12-04): the loop plays in the player, which loads the song and loops these bars on the song's own
     timeline with every strip but Drums muted (app.js spiralPlayerLoop): its meters and visualizer work and a strip unmuted joins
     in time. The spiral's own drum sound, Reverse, Bass, the levels and the tone dial belong to the other way, "In player" off. */
  async function playInPlayer(f, k) {
    const s = songOf(f), x = s && s.sec[k];
    if (!x || typeof spiralPlayerLoop !== 'function' || !findMergedForBase(f)) return false;
    const again = S.on && S.on.f === f && S.on.k === k;
    stop(!again); S.sel = { f, k }; S.note = '';
    if (again) { S.auto = 0; paint(); return true; }
    const gen = S.gen; S.busy = true; paint();
    try { window.drumJam.stop(); } catch (e) {}
    let ok = false;
    try { ok = await spiralPlayerLoop(f, x.t, x.t1); } catch (e) { S.note = 'The player did not loop it: ' + ((e && e.message) || e); }
    if (gen !== S.gen) return true;
    S.busy = false;
    if (!ok) { S.auto = 0; if (!S.note) S.note = 'The player could not loop this section.'; paint(); return true; }
    const o = S.on = { f, k, player: true, buf: { duration: x.t1 - x.t }, T0: 0, cyc0: looperDash ? looperDash.cycle : 1 };
    armPlayer(o); paint();
    return true;
  }
  // A walk in the player: after S.passes trips round the LOOPER, the next arc takes over (the LOOPER counts the trips).
  function armPlayer(o) {
    clearInterval(S.timer); clearTimeout(S.timer);
    if (!S.auto) return;
    const turn = ++S.turn;
    S.timer = setInterval(() => {
      if (turn !== S.turn || S.on !== o) { clearInterval(S.timer); return; }
      if (!looperDash || looperDash.cycle < o.cyc0 + S.passes) return;
      clearInterval(S.timer);
      const nx = step(o.f, o.k, S.auto);
      if (!nx) { S.auto = 0; stop(); paint(); return; }                // the end of the spiral
      const keep = S.auto; S.on = null;
      playInPlayer(nx.f, nx.k).then(() => { S.auto = keep; if (S.on && S.on.player) armPlayer(S.on); paint(); });
    }, 120);
  }
  async function play(f, k) {
    if (S.inPlayer && await playInPlayer(f, k)) return;
    const s = songOf(f); if (!s || !s.sec[k]) return;
    const again = S.on && S.on.f === f && S.on.k === k;
    stop(); S.sel = { f, k }; S.note = '';
    if (again) { S.auto = 0; paint(); return; }
    const gen = S.gen; S.busy = true; paint();
    try {
      window.drumJam.bus(); if (audioCtx.state === 'suspended') audioCtx.resume();
      try { window.drumJam.stop(); } catch (e) {}
      const [bufs, bb] = await Promise.all([loops(s, 'drums'), bassOf(s)]); if (gen !== S.gen) return;
      const o = S.on = { f, k, buf: bufs[k], bbuf: bb && bb[k], T0: audioCtx.currentTime + 0.03 };
      begin(o, o.T0, 0);
      arm();
    } catch (e) { if (gen !== S.gen) return; S.auto = 0; S.note = 'No loop: ' + ((e && e.message) || e); }
    S.busy = false; paint();
  }
  // Bass on or off. On while a section loops: its bass comes in at the spot the drums are at.
  async function bassSet() {
    S.bass = !S.bass; S.note = '';
    const o = S.on;
    if (o && !S.bass && o.bsrc) { try { o.bsrc.stop(); } catch (e) {} o.bsrc = null; }
    paint();
    if (!o || !S.bass) { arm(); return; }
    const bb = await bassOf(songOf(o.f));
    if (S.on !== o || !S.bass || o.bsrc || !bb) { paint(); return; }
    o.bbuf = bb[o.k];
    const D = o.buf.duration, t = audioCtx.currentTime + 0.03;
    if (t > o.T0) o.bsrc = source(o.bbuf, t, (t - o.T0) % D, 'bass'); else o.bsrc = source(o.bbuf, o.T0, 0, 'bass');
    arm(); paint();
  }

  /* ── Play forward / Play backwards: after S.passes times round, the next arc takes over on the loop's edge ── */
  function step(f, k, dir) {                                 // the next arc that way, among the songs the search box shows
    let i = arcs.findIndex(a => a.f === f && a.k === k);
    if (i < 0) return null;
    for (i += dir; i >= 0 && i < arcs.length; i += dir) {      // forward is from the outside to the middle: along the order (Bill 2026-12-04)
 const s = songOf(arcs[i].f); if (s && match(s)) return arcs[i]; }
    return null;
  }
  function arm() {
    clearTimeout(S.timer);
    if (S.on && S.on.player) { armPlayer(S.on); return; }
    const turn = ++S.turn, o = S.on; if (!o || !S.auto) return;
    const nx = step(o.f, o.k, S.auto);
    if (nx) { loops(songOf(nx.f), 'drums').catch(() => {}); bassOf(songOf(nx.f)); }      // its loops are cut while this one plays
    S.timer = setTimeout(() => hand(o, nx, turn), Math.max(0, (o.T0 + S.passes * o.buf.duration - AHEAD - audioCtx.currentTime) * 1000));
  }
  async function hand(o, nx, turn) {
    let bufs = null, bb = null;
    while (nx && !bufs) {
      try { bufs = await loops(songOf(nx.f), 'drums'); bb = await bassOf(songOf(nx.f)); }
      catch (e) { const bad = nx.f; do { nx = step(nx.f, nx.k, S.auto); } while (nx && nx.f === bad); }      // a song whose drum stem does not load is passed over
      if (turn !== S.turn) return;                           // stopped, turned round or sent the other way meanwhile
    }
    const D = o.buf.duration, t = audioCtx.currentTime + 0.03;
    const when = Math.max(o.T0 + S.passes * D, o.T0 + Math.ceil((t - o.T0) / D) * D);       // the end of the last pass; of the pass that is playing when the next loop came late
    if (!nx) {                                               // the end of the spiral
      for (const src of [o.src, o.bsrc]) if (src) { try { src.stop(when); } catch (e) {} }
      S.timer = setTimeout(() => { if (S.on !== o) return; stop(); S.auto = 0; paint(); }, (when - audioCtx.currentTime) * 1000 + 30);
      return;
    }
    end(o, when);
    const n = S.on = { f: nx.f, k: nx.k, buf: bufs[nx.k], bbuf: bb && bb[nx.k], T0: when };
    begin(n, when, 0);
    S.sel = { f: nx.f, k: nx.k };
    arm(); paint();
  }
  function auto(dir) {
    if (S.auto === dir && (S.on || S.busy)) { S.auto = 0; arm(); paint(); return; }      // the lit one again: the walk ends, the section loops on
    S.auto = dir; S.note = '';
    const o = S.on;
    if (o && o.player) { o.cyc0 = looperDash ? looperDash.cycle : 1; armPlayer(o); paint(); return; }
    if (o) {                                                 // a section is looping: the pass it is in counts as its first
      const D = o.buf.duration, t = audioCtx.currentTime;
      if (t > o.T0) o.T0 += Math.floor((t - o.T0) / D) * D;
      arm(); paint(); return;
    }
    const shown = arcs.filter(a => match(songOf(a.f)));
    const a = (S.sel && arcs.find(x => x.f === S.sel.f && x.k === S.sel.k)) || (dir > 0 ? shown[0] : shown[shown.length - 1]);
    if (a) play(a.f, a.k); else { S.auto = 0; paint(); }
  }
  function hold() {                                          // ▶ Loop: the chosen section, or the outermost one
    S.auto = 0; S.note = '';
    const a = S.sel || arcs.find(x => x.k === 0 && match(songOf(x.f)));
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
      end(o, when);
      begin(o, when, off);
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
  const shownSecs = (s) => s.sec.slice(0, S.secs);
  const PCS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const keyRank = (s) => { const m = /^([A-G]#?)\s*(major|minor)/i.exec(s.key || ''); if (!m) return 99; const minor = /minor/i.test(m[2]); return ((PCS.indexOf(m[1].toUpperCase()) + (minor ? 3 : 0)) * 7 % 12) * 2 + (minor ? 1 : 0); };
  const busy = (s) => { const x = shownSecs(s); return x.reduce((n, y) => n + y.K.length + y.S.length, 0) / x.length; };
  function ordered(list) {
    const played = new Map();
    if (S.order === 'plays') { try { for (const x of songLibrary) if (x.folderName) played.set(x.folderName, Math.max(played.get(x.folderName) || 0, +x.play_count || 0)); } catch (e) {} }
    const by = { key: keyRank, busy, shuffle: (s) => S.rank.get(s.f) || 0, plays: (s) => -(played.get(s.f) || 0), newest: (s) => s.year ? -s.year : 1, oldest: (s) => s.year || 9999 }[S.order] || null;
    return by ? list.slice().sort((a, b) => by(a) - by(b) || a.bpm - b.bpm || a.title.localeCompare(b.title)) : list;      // the library comes slow to fast
  }
  function tipAt(e, s, x) {
    tipBox.textContent = '';
    tipBox.append(mk('div', 'font-weight:700', (isFav(s.f, x.kind) ? '★ ' : '') + s.title + (s.artist ? ' — ' + s.artist : '')), mk('div', 'color:#b9b2cc', x.kind + ' · ' + s.bpm + ' bpm' + (s.key ? ' · ' + s.key : '') + (s.year ? ' · ' + s.year : '') + (s.genre ? ' · ' + s.genre : '')));
    tipBox.style.display = 'block';
    tipBox.style.left = Math.min(window.innerWidth - tipBox.offsetWidth - 8, e.clientX + 14) + 'px'; tipBox.style.top = Math.min(window.innerHeight - tipBox.offsetHeight - 8, e.clientY + 16) + 'px';
  }
  function draw() {
    const sig = S.secs + '|' + S.songs.map(s => s.f).join('|'); if (sig === S.drawn) return; S.drawn = sig;
    svg.textContent = ''; arcs = []; tipBox.style.display = 'none';
    const total = S.songs.reduce((n, s) => n + shownSecs(s).length * LEN + GAP, 0), R = Math.sqrt(total * PITCH / Math.PI + HOLE * HOLE), V = R + BAND;
    svg.setAttribute('viewBox', [-V, -V, 2 * V, 2 * V].join(' '));
    const pt = (s, dr) => { const r = Math.sqrt(Math.max(HOLE * HOLE, R * R - PITCH * s / Math.PI)), th = 2 * Math.PI * (R - r) / PITCH - Math.PI / 2; return ((r + dr) * Math.cos(th)).toFixed(1) + ' ' + ((r + dr) * Math.sin(th)).toFixed(1); };
    let at = 0;
    for (const s of S.songs) {
      shownSecs(s).forEach((x, k) => {      // a song's first section at its outer end: a walk inwards plays the song in order
        const a = at + k * LEN + 1, b = at + (k + 1) * LEN - 1, out = [], inn = [];
        for (let i = 0; i <= 4; i++) { const q = a + (b - a) * i / 4; out.push(pt(q, BAND / 2)); inn.unshift(pt(q, -BAND / 2)); }
        const p = document.createElementNS(NS, 'path'); p.setAttribute('d', 'M' + out.join('L') + 'L' + inn.join('L') + 'Z'); p.style.cursor = 'pointer';
        p.addEventListener('mousemove', (e) => tipAt(e, s, x)); p.addEventListener('mouseleave', () => { tipBox.style.display = 'none'; });
        const star = (e) => { e.preventDefault(); fav(s.f, x.kind, !isFav(s.f, x.kind)); };                  // control-click, which the Mac reports as a right-click
        p.addEventListener('contextmenu', star);
        p.addEventListener('click', (e) => { if (e.ctrlKey || e.metaKey) star(e); else play(s.f, k); });
        svg.appendChild(p); arcs.push({ f: s.f, k, el: p, h: hue(s.bpm) });
      });
      at += shownSecs(s).length * LEN + GAP;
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
    lit(mpbBtn, S.mpb); lit(fwdBtn, sounding && S.auto === 1, '#2ecc71'); lit(backBtn, sounding && S.auto === -1, '#2ecc71'); lit(revBtn, S.rev); lit(bassBtn, S.bass); lit(playerBtn, S.inPlayer, '#2ecc71');
    lit(goBtn, true, sounding ? '#ff5252' : '#2ecc71'); goBtn.textContent = S.busy ? 'Loading…' : sounding ? '■ Stop' : '▶ Loop';
    passBox.lbl.textContent = S.passes + '×'; secBox.lbl.textContent = S.secs + (S.secs === 1 ? ' section' : ' sections'); secBox.lbl.style.minWidth = '70px';
    for (const [id] of ORDERS) lit(orderBtns[id], S.order === id);
    lit(allBtn, !S.genres.size && !S.decades.size);
    const pool = (S.all || []).filter(s => !S.mpb || s.mpb);
    for (const g of GENRES) { lit(genreBtns[g], S.genres.has(g)); genreBtns[g].title = pool.filter(s => genreOf(s) === g).length + ' songs' + (g === 'Unknown genre' ? ': none of the four, or not known.' : '.') + ' Lit buttons add up.'; }
    for (const d of DECADES) { lit(decadeBtns[d], S.decades.has(d)); decadeBtns[d].title = pool.filter(s => decadeOf(s) === d).length + ' songs released in the ' + d + 's. Lit buttons add up.'; }
    if (!S.all) { note.textContent = S.note || 'Open the DrumJam tab to load the spiral.'; return; }
    S.songs = ordered(S.all.filter(s => (!S.mpb || s.mpb) && shows(s)));
    draw();
    const hit = new Set(S.songs.filter(match).map(s => s.f));
    for (const a of arcs) {
      const on = S.on && S.on.f === a.f && S.on.k === a.k, song = S.sel && S.sel.f === a.f, here = song && S.sel.k === a.k, star = isFav(a.f, songOf(a.f).sec[a.k].kind);
      a.el.setAttribute('fill', on ? 'hsl(' + a.h + ',95%,66%)' : 'hsl(' + a.h + ',' + (star ? 80 : 55) + '%,' + (here ? 48 : star ? 46 : 30 + a.k * 5) + '%)');
      a.el.setAttribute('stroke', star ? '#ffd76a' : song ? '#ffffff' : 'none'); a.el.setAttribute('stroke-width', here ? 3 : star ? 2.6 : 1.8); a.star = star;
      a.el.setAttribute('opacity', hit.has(a.f) ? 1 : 0.15);
    }
    arcs.filter(a => a.star || (S.sel && a.f === S.sel.f)).sort((a, b) => a.star - b.star).forEach(a => svg.appendChild(a.el));      // the chosen song's border on top, the favorites' yellow above it
    note.textContent = S.note || (S.auto ? 'Playing ' + (S.auto > 0 ? 'forward' : 'backwards') + ': each section ' + (S.passes === 1 ? 'once' : S.passes + ' times') + ', then ' + (S.auto > 0 ? 'the song\'s next section, then the next song inwards.' : 'the song\'s section before it, then the song before it outwards.') + (S.rev ? ' Reverse is on.' : '') : '') || (S.songs.length + ' songs, ' + arcs.length + ' drum sections, ' + ({ tempo: 'slowest at the outside', key: 'in key order from C at the outside', busy: 'barest beats at the outside', shuffle: 'shuffled', plays: 'most played at the outside', newest: 'newest songs at the outside', oldest: 'oldest songs at the outside' })[S.order] + '. Click an arc: its four bars of the song\'s drum stem loop. Click it again to stop. Control-click: a favorite, yellow border.');
    // details
    det.textContent = '';
    const s = S.sel && songOf(S.sel.f), x = s && s.sec[S.sel.k];
    if (!x) det.appendChild(mk('div', 'color:#b9b2cc', 'Nothing chosen yet. Each arc is one section of one song\'s drums.'));
    else {
      const star = isFav(s.f, x.kind);
      det.append(mk('div', 'font:700 16px system-ui,sans-serif;color:#fff', s.title), mk('div', 'color:#b9b2cc;margin-top:-6px', s.artist || ''));
      const secs = mk('div', 'display:flex;flex-wrap:wrap;gap:6px');
      shownSecs(s).forEach((y, k) => { const b = btn(y.kind, 'Loop the ' + y.kind + ' drums of this song.', () => play(s.f, k)); lit(b, k === S.sel.k, 'hsl(' + hue(s.bpm) + ',95%,66%)'); secs.appendChild(b); });
      det.append(secs, mk('div', '', x.kind + ' · ' + s.bpm + ' bpm · ' + (s.key ? s.key + ' · ' : '') + (s.year ? s.year + ' · ' : '') + (s.genre ? s.genre + ' · ' : '') + x.n + ' bars from ' + clock(x.t) + ' (' + (x.t1 - x.t).toFixed(1) + ' s) · ' + x.even + ' of the ' + x.n + ' bars are the typical bar · ' + x.kind + ' is ' + x.bars + ' of the song\'s ' + s.of + ' bars'), grid(x));
      const acts = mk('div', 'display:flex;flex-wrap:wrap;gap:6px;align-items:center');
      const arrow = btn(star ? '★ In favorites' : '→ ★ Favorite', star ? 'Take this section out of the favorites.' : 'Move this drum section into the favorites.', () => fav(s.f, x.kind, !star)); lit(arrow, star, '#ffd76a');
      const jam = btn('→ DrumJam', 'Put this kick and snare into DrumJam\'s chosen sequence at ' + s.bpm + ' bpm and play it on DrumJam\'s sound. Its MPL shows in DrumJam.', () => { stop(); window.drumJam.usePattern({ name: s.title + ' ' + x.kind, K: x.K, S: x.S }, s.bpm); paint(); });
      // the transport's Loop/Stop switch once more, beside the section it plays (Bill 2026-12-02: "green loop button is then red STOP when running")
      const go = btn(goBtn.textContent, goBtn.title, () => goBtn.click(), ';font-weight:700;min-width:84px'); lit(go, true, sounding ? '#ff5252' : '#2ecc71');
      const over = btn('→ Song, LOOPER on', 'Stop the spiral and open this song in the player, playing from these bars with the LOOPER on over the section they are in: all the stems, not the drums alone.', () => {
        if (typeof loopListPlay !== 'function' || !findMergedForBase(s.f)) { S.note = 'The player does not have this song.'; paint(); return; }
        S.auto = 0; stop(); paint();
        loopListPlay({ base: s.f, startT: x.t, endT: x.t1, markT: x.t });
        try { els.playerHeroSection.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
      });
      acts.append(go, arrow, jam, over); det.appendChild(acts);
    }
    // favorites
    favBox.textContent = '';
    favBox.appendChild(mk('div', 'font:700 11px system-ui,sans-serif;letter-spacing:.08em;color:#b9b2cc', 'FAVORITES' + (S.favs.length ? ' · ' + S.favs.length : '')));
    if (!S.favs.length) favBox.appendChild(mk('div', 'color:#b9b2cc;font-size:12px', 'None yet. Control-click an arc, or choose a section and press → ★.'));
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
  window.drumSpiral = { state: () => ({ songs: S.songs.length, arcs: arcs.length, sel: S.sel, on: S.on && { f: S.on.f, k: S.on.k, T0: S.on.T0, D: S.on.buf.duration, bass: !!S.on.bsrc, bassD: S.on.bbuf ? S.on.bbuf.duration : null }, favs: S.favs, busy: S.busy, note: S.note, auto: S.auto, rev: S.rev, passes: S.passes, bass: S.bass, vol: S.vol, tone: S.tone, secs: S.secs, order: S.order, genres: [...S.genres], decades: [...S.decades], first: S.songs.slice(0, 6).map(s => s.title + ' ' + s.bpm + ' ' + s.key + ' ' + s.year + ' ' + s.genre) }), play, stop, auto, flip, bassSet,
    /* for spiral-mpl.js: the section that loops now and where its passes fall on the audio clock; the next arc of a walk; the gate that silences the drums and bass */
    clock: () => { const o = S.on, s = o && songOf(o.f); return o ? { on: o, f: o.f, k: o.k, x: s && s.sec[o.k], s, T0: o.T0, D: o.buf.duration, rev: S.rev, passes: S.passes, bass: S.bass, auto: S.auto } : null; },
    nextArc: () => { const o = S.on, n = o && S.auto ? step(o.f, o.k, S.auto) : null; return n ? { f: n.f, k: n.k } : null; },
    gate: (v, when) => { for (const o of Object.values(outs)) { try { o.gate.gain.setTargetAtTime(v, when == null ? audioCtx.currentTime : when, 0.004); } catch (e) {} } },
    gateValue: () => (outs.drums ? outs.drums.gate.gain.value : null),
    gateReset: () => { for (const o of Object.values(outs)) { try { o.gate.gain.cancelScheduledValues(0); o.gate.gain.setValueAtTime(1, audioCtx.currentTime); } catch (e) {} } } };
})();
