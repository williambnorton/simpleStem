/* mac-kit.js — THE MAC MUSIC KIT (Bill 2026-12-02): "Make a radio button "Mac Music kit" and "Logic DLSMusicDevice@MIDI11-16"
   default "DLSMusicDevice@MIDI11-16" ... in the routing area of the screen." His choices: beatbox drums and plain synth tones;
   one switch for the strips' MPL, the MPL Player and DrumJam.
     MPL SOUND in the routing row says who plays the MPL notes:
       Logic DLSMusicDevice@MIDI11-16 — as before: MIDI through the IAC bus to Logic's tracks on channels 10 to 16.
       Mac Music kit — this file plays them in the page. No Logic is needed.
     Drums (channel 10) are spoken syllables from the Mac's speech voice (GET /api/say): boom (kick), kah (snare), tick (hat),
   tiss (open hat), doom (toms, higher or lower), pish (crash), ting (ride), ding (bell), chick (tambourine), clap, tock (rim).
   Each is cut to start on its consonant, so it lands on the beat, and kept short. A syllable the Mac did not give is played by
   DrumJam's built-in drum sound instead.
     The other parts are plain tones: vocals 11 a soft voice with vibrato, bass 13, guitar 14 a pluck, piano 15, other 16 an organ.
     Every part goes where its strip's speaker buttons send the strip (L, R and its amp). The note's velocity already carries
   the MPL fader, as it does on the way to Logic. Notes come with the time they are to sound (`at`) and are scheduled on the
   audio clock; a cancel stops what is sounding or waiting under that tag. */
const MAC_KIT_KEY = 'performer.mplSound.v1';
let mplSound = 'logic';
try { if (localStorage.getItem(MAC_KIT_KEY) === 'mac') mplSound = 'mac'; } catch (e) {}
const macKitOn = () => mplSound === 'mac';
const MAC_KIT_CH = { 10: 'drums', 11: 'vocals', 12: 'other', 13: 'bass', 14: 'guitar', 15: 'piano', 16: 'other' };
const MAC_KIT_SAY = {      // drum note → [word, playback rate, how long it sounds (s)]
  35: ['boom', 0.9, 0.3], 36: ['boom', 1, 0.3], 37: ['tock', 1, 0.14], 38: ['kah', 1, 0.2], 39: ['clap', 1, 0.2], 40: ['kah', 1.1, 0.2],
  41: ['doom', 0.75, 0.3], 43: ['doom', 0.85, 0.3], 45: ['doom', 1, 0.28], 47: ['doom', 1.12, 0.28], 48: ['doom', 1.25, 0.26], 50: ['doom', 1.4, 0.26],
  42: ['tick', 1, 0.09], 44: ['tick', 0.9, 0.07], 46: ['tiss', 1, 0.24], 49: ['pish', 1, 0.5], 57: ['pish', 1.1, 0.5], 51: ['ting', 1, 0.3], 59: ['ting', 1.1, 0.3],
  53: ['ding', 1, 0.35], 54: ['chick', 1, 0.14], 56: ['tock', 1.3, 0.14],
};
const macKit = { said: new Map(), asked: false, bus: {}, live: [], note: '' };
/* the Mac's speech, one word at a time, cut to start on its first sound and made as loud as it goes */
function macKitLearn() {
  if (macKit.asked) return;
  macKit.asked = true;
  for (const word of new Set(Object.values(MAC_KIT_SAY).map(x => x[0]))) {
    fetch('/api/say?text=' + word).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(ab => audioCtx.decodeAudioData(ab)).then(full => {
      const d = full.getChannelData(0); let peak = 0; for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
      if (!(peak > 0)) return;
      let a = 0; while (a < d.length && Math.abs(d[a]) < peak * 0.04) a++;
      a = Math.max(0, a - Math.round(full.sampleRate * 0.003));
      const n = Math.min(d.length - a, Math.round(full.sampleRate * 0.7)), b = audioCtx.createBuffer(1, n, full.sampleRate), o = b.getChannelData(0);
      for (let i = 0; i < n; i++) o[i] = d[a + i] * 0.9 / peak;
      macKit.said.set(word, b);
    }).catch(e => { macKit.note = 'The Mac did not say "' + word + '" (' + e.message + '): DrumJam\'s built-in drum sound stands in.'; });
  }
}
/* where a strip's part goes: the outputs its speaker buttons choose */
function macKitBus(strip) {
  const routes = (typeof routingMatrix !== 'undefined' && routingMatrix[strip] && routingMatrix[strip].length ? routingMatrix[strip] : [0, 1]).filter(o => o < outputChannelCount);
  const sig = routes.join(), b = macKit.bus[strip];
  if (b && b.merger === masterMerger && b.sig === sig) return b.gain;
  if (b) { try { b.gain.disconnect(); } catch (e) {} }
  const gain = audioCtx.createGain();
  (routes.length ? routes : [0, 1]).forEach(o => gain.connect(masterMerger, 0, o));
  macKit.bus[strip] = { gain, merger: masterMerger, sig };
  return gain;
}
const MAC_KIT_TONE = {     // strip → the tone: oscillators [type, octave up], low-pass (Hz), attack, decay, sustain, release (s), level, vibrato (cents)
  vocals: { osc: [['sine', 0], ['triangle', 0]], lp: 2600, a: 0.04, d: 0.25, s: 0.8, r: 0.18, g: 0.5, vib: 7 },
  bass:   { osc: [['sawtooth', 0], ['sine', 0]], lp: 520, a: 0.006, d: 0.3, s: 0.7, r: 0.08, g: 0.6, vib: 0 },
  guitar: { osc: [['sawtooth', 0], ['square', 0]], lp: 2400, a: 0.004, d: 0.35, s: 0.25, r: 0.12, g: 0.32, vib: 0 },
  piano:  { osc: [['triangle', 0], ['sine', 1]], lp: 4200, a: 0.004, d: 0.6, s: 0.15, r: 0.2, g: 0.5, vib: 0 },
  other:  { osc: [['sine', 0], ['sine', 1], ['square', 0]], lp: 3000, a: 0.02, d: 0.1, s: 0.9, r: 0.12, g: 0.3, vib: 0 },
};
function macKitTone(strip, note, vel, t) {
  const ac = audioCtx, T = MAC_KIT_TONE[strip] || MAC_KIT_TONE.other, f = 440 * Math.pow(2, (note - 69) / 12), peak = T.g * vel;
  const g = ac.createGain(), lp = ac.createBiquadFilter(), oscs = [];
  lp.type = 'lowpass'; lp.frequency.value = T.lp; lp.connect(g); g.connect(macKitBus(strip));
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + T.a); g.gain.setTargetAtTime(peak * T.s, t + T.a, T.d / 3);
  T.osc.forEach(([type, up], k) => {
    const o = ac.createOscillator(), og = ac.createGain();
    o.type = type; o.frequency.value = f * Math.pow(2, up); og.gain.value = k ? 0.4 : 1;
    if (T.vib) { const l = ac.createOscillator(), lg = ac.createGain(); l.frequency.value = 5.5; lg.gain.value = T.vib; l.connect(lg); lg.connect(o.detune); l.start(t); l.stop(t + 12); }
    o.connect(og); og.connect(lp); o.start(t); o.stop(t + 12); oscs.push(o);
  });
  return { end: t + 12, stop: (at) => { const x = Math.max(at, t + 0.02); try { g.gain.cancelScheduledValues(x); g.gain.setTargetAtTime(0, x, T.r / 3); oscs.forEach(o => o.stop(x + T.r * 2)); } catch (e) {} } };
}
function macKitDrum(note, vel, t) {
  const m = MAC_KIT_SAY[note], buf = m && macKit.said.get(m[0]);
  if (!buf) { if (window.drumJam && window.drumJam.hit) window.drumJam.hit(note, vel, t); return null; }
  const s = audioCtx.createBufferSource(), g = audioCtx.createGain(), len = m[2];
  s.buffer = buf; s.playbackRate.value = m[1];
  g.gain.setValueAtTime(vel, t); g.gain.setValueAtTime(vel, t + len * 0.7); g.gain.linearRampToValueAtTime(0, t + len);
  s.connect(g); g.connect(macKitBus('drums')); s.start(t); s.stop(t + len + 0.02);
  return { end: t + len, stop: (at) => { try { g.gain.cancelScheduledValues(at); g.gain.setTargetAtTime(0, at, 0.01); s.stop(at + 0.06); } catch (e) {} } };
}
/* one message that was on its way to Logic: { type, channel, note, velocity, at (epoch ms), tag } */
function macKitMidi(m) {
  try {
    initAudioCtx(); if (audioCtx.state === 'suspended') audioCtx.resume();
    macKitLearn();
    const strip = MAC_KIT_CH[m.channel];
    if (!strip || (m.type !== 'note_on' && m.type !== 'note_off')) return { ok: true, mac: true };      // program changes and controllers mean nothing here
    const now = audioCtx.currentTime, t = now + Math.max(0, ((m.at || Date.now()) - Date.now()) / 1000);
    macKit.live = macKit.live.filter(v => v.end > now);
    if (m.type === 'note_off' || !(m.velocity > 0)) { if (strip !== 'drums') macKit.live.filter(v => v.ch === m.channel && v.note === m.note && !v.off).forEach(v => { v.off = true; v.stop(t); }); return { ok: true, mac: true }; }
    const vel = Math.max(0.02, Math.min(1, m.velocity / 127));
    const v = strip === 'drums' ? macKitDrum(m.note, vel, t) : macKitTone(strip, m.note, vel, t);
    if (v) { if (macKit.live.length > 96) macKit.live.shift().stop(now); macKit.live.push(Object.assign(v, { ch: m.channel, note: m.note, tag: m.tag || '', off: false })); }
    return { ok: true, mac: true };
  } catch (e) { return { error: 'Mac Music kit: ' + e.message }; }
}
function macKitCancel(tag) {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  macKit.live.filter(v => !tag || v.tag === tag).forEach(v => v.stop(now));
  macKit.live = macKit.live.filter(v => tag && v.tag !== tag);
}
function mplSoundSet(v) {
  v = v === 'mac' ? 'mac' : 'logic';
  if (v === mplSound) { mplSoundPaint(); return; }
  if (mplSound === 'mac') macKitCancel('');                 // what the Mac kit was sounding stops; Logic's own notes end by themselves
  mplSound = v;
  try { localStorage.setItem(MAC_KIT_KEY, v); } catch (e) {}
  if (v === 'mac') { try { initAudioCtx(); macKitLearn(); } catch (e) {} }
  mplSoundPaint();
}
function mplSoundPaint() { document.querySelectorAll('input[name="mpl-sound"]').forEach(r => { r.checked = r.value === mplSound; }); }
document.querySelectorAll('input[name="mpl-sound"]').forEach(r => r.addEventListener('change', () => { if (r.checked) mplSoundSet(r.value); r.blur(); }));
mplSoundPaint();
