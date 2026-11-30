// CLIP PAD (Bill 2026-11-30): "play along with loops and have sound effects and sound clips
// available at a button click." The clips of the Clip Library sit as small buttons round the
// edge of the transport panel. A click plays the clip on top of whatever is playing, without
// pausing it (the timeline's + CLIP action pauses the song; this does not). A click on a clip
// that is sounding stops it. The sixteen newest clips are shown.
(function () {
  const MAX = 16;
  const playing = {};          // file → the Audio that is sounding
  let files = [], lastFetch = 0, card = null;
  const label = f => f.replace(/\.m4a$/i, '').replace(/[_-]+/g, ' ');

  function play(file, btn) {
    if (playing[file]) { stop(file); return; }
    try { initAudioCtx(); } catch (e) {}
    const a = new Audio('/api/audio/custom-loop/' + encodeURIComponent(file));
    a.preload = 'auto';
    try { if (audioCtx && masterGainNode) audioCtx.createMediaElementSource(a).connect(masterGainNode); } catch (e) { console.warn('[clip-pad]', e); }
    const done = () => { if (playing[file] === a) { delete playing[file]; paint(); } };
    a.addEventListener('ended', done);
    a.addEventListener('error', done);
    playing[file] = a;
    a.play().catch(done);
    paint();
  }
  function stop(file) {
    const a = playing[file];
    if (!a) return;
    delete playing[file];
    try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {}
    paint();
  }
  function paint() {
    if (!card) return;
    card.querySelectorAll('.clip-pad-btn').forEach(b => b.classList.toggle('sounding', !!playing[b.dataset.file]));
  }
  // Round the edge, clockwise from the top left: top row, right side, bottom row, left side.
  function render() {
    card = document.querySelector('.playback-controls');
    if (!card) return;
    card.querySelectorAll('.clip-pad-edge').forEach(e => e.remove());
    const list = files.slice(0, MAX);
    card.classList.toggle('has-clip-pad', list.length > 0);
    if (!list.length) return;
    const side = list.length > 12 && card.clientWidth >= 640 ? 2 : 0;       // the sides only when there is room beside the buttons
    card.dataset.clipSides = String(side);
    const top = Math.ceil((list.length - 2 * side) / 2), bottom = list.length - 2 * side - top;
    const groups = { top: list.slice(0, top), right: list.slice(top, top + side), bottom: list.slice(top + side, top + side + bottom), left: list.slice(top + side + bottom) };
    for (const [edge, items] of Object.entries(groups)) {
      if (!items.length) continue;
      const box = document.createElement('div');
      box.className = 'clip-pad-edge clip-pad-' + edge;
      for (const f of items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'clip-pad-btn';
        b.dataset.file = f;
        b.textContent = label(f);
        b.title = 'Play the clip "' + label(f) + '" on top of the music. Click again to stop it.';
        b.addEventListener('click', (e) => { e.stopPropagation(); play(f, b); });
        box.appendChild(b);
      }
      card.appendChild(box);
    }
    paint();
  }
  async function refresh() {
    lastFetch = Date.now();
    try {
      const j = await (await fetch('/api/custom-loops/list', { cache: 'no-store' })).json();
      const next = (j.loops || []).map(l => l.file);
      if (next.join('|') !== files.join('|') || !document.querySelector('.clip-pad-edge')) { files = next; render(); }
    } catch (e) {}
  }
  function start() {
    refresh();
    const c = document.querySelector('.playback-controls');
    // a clip made a moment ago in the Clip Library is there by the time the pointer reaches the pad
    if (c) c.addEventListener('mouseenter', () => { if (Date.now() - lastFetch > 10000) refresh(); });
    // the panel's width is not final when the page first draws, and changes with the window
    const fit = () => { if (card && files.length > 12 && (card.clientWidth >= 640 ? '2' : '0') !== card.dataset.clipSides) render(); };
    window.addEventListener('resize', fit);
    setTimeout(fit, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
