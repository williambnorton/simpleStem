// Auto Place Lyrics (Bill 2026-12-07): the player's "Auto Place" button asks the server to time the song's lyric lines
// from its vocal stem (and, when that is weak or missing, from its SOURCE) with ../lyricplace.py --one.
// The job runs in the background; the page polls. Nothing is written to the song: the page puts the lines on its
// timeline and the SAVE button commits them, like every other edit.
const path = require('path');
const { spawn } = require('child_process');

function register(app, { stemsDir, cacheDir, repoRoot }) {
  const jobs = new Map();                                   // song -> { state, progress, result, startedAt }
  const safe = (b) => { b = path.basename(String(b || '')); return b && !b.startsWith('.') && !b.includes('..') ? b : null; };

  app.post('/api/song/:base/lyrics-autoplace', (req, res) => {
    const song = safe(req.params.base);
    if (!song) return res.status(400).json({ ok: false, error: 'bad-song', message: 'bad song name' });
    const old = jobs.get(song);
    if (old && old.state === 'running') return res.json({ ok: true, state: 'running', progress: old.progress });
    const job = { state: 'running', progress: 'starting', result: null, startedAt: Date.now() };
    jobs.set(song, job);
    const args = [path.join(repoRoot, 'lyricplace.py'), stemsDir, '--cache', path.join(cacheDir, 'STEMS'),
      '--model', process.env.LYRIC_MODEL || 'small.en', '--work', path.join(cacheDir, 'lyricplace_work'), '--one', song];
    let buf = '';
    const fail = (error, message) => { job.state = 'error'; job.result = { ok: false, error, message }; };
    let child;
    try { child = spawn(process.env.LYRIC_PYTHON || 'python3', args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { fail('no-python', 'could not start python3: ' + e.message); return res.json({ ok: true, state: 'error', result: job.result }); }
    const eat = (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line.startsWith('PROGRESS ')) job.progress = line.slice(9);
        else if (line.startsWith('RESULT ')) { try { job.result = JSON.parse(line.slice(7)); } catch (e) { /* reported at close */ } }
      }
    };
    let err = '';
    child.stdout.on('data', (d) => eat(String(d)));
    child.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    child.on('error', (e) => fail('no-python', 'could not start python3: ' + e.message));
    child.on('close', () => {
      if (job.state === 'error') return;
      if (job.result) job.state = job.result.ok ? 'done' : 'error';
      else fail('crashed', 'the placer stopped without an answer' + (/ModuleNotFound|No module named/.test(err) ? ': pip3 install faster-whisper numpy' : err ? ': ' + err.trim().split('\n').pop() : ''));
    });
    res.json({ ok: true, state: 'running', progress: job.progress });
  });

  app.get('/api/song/:base/lyrics-autoplace', (req, res) => {
    const job = jobs.get(safe(req.params.base));
    if (!job) return res.json({ ok: true, state: 'none' });
    res.json({ ok: true, state: job.state, progress: job.progress, seconds: Math.round((Date.now() - job.startedAt) / 1000), result: job.state === 'running' ? null : job.result });
  });
}

module.exports = { register };
