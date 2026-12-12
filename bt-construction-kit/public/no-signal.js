// NO SIGNAL (Bill 2026-12-11): "if there is no signal in the track the fader should either not exist or should be greyed".
// A strip whose stem is silent over the whole song is greyed: the six stems and the six kit pieces here (the extras row
// leaves such stems out or greys them itself, lalal-bank.js). It stays a working strip: the grey says "nothing here",
// and a click or a rename still works. Under -50 dB (mean level of the whole stem, the cut lalal.py uses for LALAL's
// extras) is silent: Chambers' piano is at -90 dB.
// The levels come from the decodes the page makes anyway: visualizer.js has each stem decoded for the waveform and hands
// it over (noSignalMeasure); kit-drums.js hands over the six piece files it has fetched (noSignalMeasureKit).
(function () {
  const DB = -50;
  const STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
  const level = { stems: {}, kit: {} };          // id → mean dB over the song; absent: not measured (not greyed)
  let kitTok = 0;
  const style = document.createElement('style');
  style.textContent = '.no-signal{opacity:.35;filter:grayscale(1);}';
  document.head.appendChild(style);

  function rmsDb(buf) {
    let sum = 0, n = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      n += d.length;
    }
    const rms = n ? Math.sqrt(sum / n) : 0;
    return rms > 1e-6 ? Math.round(20 * Math.log10(rms) * 10) / 10 : -120;
  }
  function reset(which) { level[which] = {}; if (which === 'kit') kitTok++; paint(); }
  function measure(key, buf) { if (STEMS.includes(key)) { level.stems[key] = rmsDb(buf); paint(); } }
  async function measureKit(items) {              // items: [[piece id, blob]]
    const tok = ++kitTok, ac = window.appAudioCtx;
    if (!ac) return;
    for (const [id, blob] of items) {
      try {
        const buf = await ac.decodeAudioData(await blob.arrayBuffer());
        if (tok !== kitTok) return;               // another song since
        level.kit[id] = rmsDb(buf);
      } catch (e) { /* not measured: the strip stays as it is */ }
    }
    paint();
  }
  function mark(el, db) {
    if (!el) return;
    const off = typeof db === 'number' && db < DB;
    el.classList.toggle('no-signal', off);
    if (off) el.title = 'No signal in this song (' + db + ' dB over the whole stem)'; else if (el.title.startsWith('No signal')) el.removeAttribute('title');
  }
  function paint() {
    for (const s of STEMS) mark(document.querySelector('.channel-strip.' + s + '-strip'), level.stems[s]);
    for (const el of document.querySelectorAll('.kit-strip[data-kit]')) mark(el, level.kit[el.dataset.kit]);
  }
  setInterval(paint, 1000);                       // the kit panel is built after the song: it takes the grey when it appears
  window.noSignal = { measure, measureKit, reset, paint, level, db: DB };
  window.noSignalMeasure = measure; window.noSignalMeasureKit = measureKit; window.noSignalReset = reset;
})();
