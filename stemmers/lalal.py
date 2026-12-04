#!/usr/bin/env python3
"""lalal.py — the LALAL.AI stemmer for Mark5 (Bill 2026-12-03: "I want the architecture to be able to utilize
different stemmers ... create and compare stems and adopt the best stems for use").

  python3 stemmers/lalal.py "<song folder>"                 the plan: what it would cost. Spends nothing.
  python3 stemmers/lalal.py "<song folder>" --go            upload, split, fetch, file. SPENDS LALAL MINUTES.
  python3 stemmers/lalal.py "<song folder>" --from-dir DIR  no API: take the five stems from files in DIR, as LALAL's
                                                            own app names them (..._vocals_split_by_lalalai.m4a, _drum_,
                                                            _bass_, _guitar_, _piano_), or simply vocals*, drum*, ...

It leaves a candidate set in  <root>/STEMMERS/lalal/<song folder>/ : vocals, drums, bass, guitar, piano, other (.m4a)
and stemmer.json. The song's own folder in STEMS/ is not touched: adopting a stem is a separate step.

What it does with the five stems LALAL returns (see stemmers/README.md for the contract every stemmer keeps):
  - puts them on the source's timeline, then  other = source - (vocals + drums + bass + guitar + piano);
  - moves all six onto the timeline of the stems the song plays now (its beat grid, sections and lyrics hang on that);
  - makes them as long as those stems, encodes them the same way (AAC 256k, 44.1 kHz, faststart);
  - decodes what it wrote and measures each against the stem it would replace.

The license key is read from the environment (LALAL_LICENSE_KEY) or from ~/.config/mark5/lalal.key . It is sent only to
lalal.ai, in the X-License-Key header, and is never printed. API: https://www.lalal.ai/api/v1/docs/ (v1.1.0, read
2026-12-03). The calls to LALAL were written from that document and had not been run when this was committed.
"""
import argparse, json, os, re, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error, uuid
import numpy as np

API = 'https://www.lalal.ai/api/v1'
SR = 44100
STEMS = [('vocals', 'vocals'), ('drums', 'drum'), ('bass', 'bass'), ('guitar', 'guitar'), ('piano', 'piano')]   # Mark5 name, LALAL stem
HOME = os.path.expanduser('~')


def say(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)


def die(msg):
    print('STOPPED: ' + msg, file=sys.stderr)
    sys.exit(1)


# ── audio in and out, through ffmpeg ──────────────────────────────────────────
def decode(path):
    """Stereo float32 at 44.1 kHz, shape (n, 2)."""
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '2', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True)
    if r.returncode or not r.stdout:
        die('ffmpeg could not read ' + path + ': ' + r.stderr.decode(errors='replace')[:300])
    return np.frombuffer(r.stdout, dtype=np.float32).reshape(-1, 2).copy()


def encode(x, path):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                        '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', path],
                       input=np.clip(x, -1, 1).astype(np.float32).tobytes(), capture_output=True)
    if p.returncode:
        die('ffmpeg could not write ' + path + ': ' + p.stderr.decode(errors='replace')[:300])


def seconds(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], capture_output=True, text=True)
    try:
        return float(r.stdout.strip())
    except ValueError:
        die('ffprobe could not read ' + path)


def lag(a, b, span=45.0):
    """Samples by which b comes later than a (negative: earlier), and how sure (0..1). Mono mixes, the loudest stretch."""
    a, b = a.mean(axis=1), b.mean(axis=1)
    n = min(len(a), len(b))
    w = int(min(span * SR, n))
    if w < SR:
        return 0, 0.0
    e = np.add.reduceat(a[:n - n % SR] ** 2, np.arange(0, n - n % SR, SR))             # energy per second
    k = int(np.argmax(np.convolve(e, np.ones(max(1, w // SR)), 'valid'))) * SR if len(e) > w // SR else 0
    x, y = a[k:k + w], b[k:k + w]
    m = 1 << int(np.ceil(np.log2(2 * w)))
    c = np.fft.irfft(np.conj(np.fft.rfft(x, m)) * np.fft.rfft(y, m), m)
    reach = int(0.25 * SR)                                                              # look a quarter of a second each way
    c = np.concatenate([c[-reach:], c[:reach + 1]])
    i = int(np.argmax(c))
    return i - reach, float(c[i] / (np.sqrt((x * x).sum() * (y * y).sum()) + 1e-12))


def shift(x, d, n):
    """x moved d samples earlier (d < 0: later), cut or padded to n samples."""
    out = np.zeros((n, 2), dtype=np.float32)
    src = x[d:] if d >= 0 else np.concatenate([np.zeros((-d, 2), dtype=np.float32), x])
    m = min(n, len(src))
    out[:m] = src[:m]
    return out


def db(x):
    return 20 * np.log10(np.sqrt(float((x * x).mean())) + 1e-9)


# ── LALAL.AI API v1 ───────────────────────────────────────────────────────────
def license_key():
    k = os.environ.get('LALAL_LICENSE_KEY', '').strip()
    if not k:
        try:
            k = open(os.path.join(HOME, '.config', 'mark5', 'lalal.key')).read().strip()
        except OSError:
            k = ''
    return k


def call(path, key, body=None, raw=None, headers=None, timeout=120):
    h = {'X-License-Key': key}
    h.update(headers or {})
    data = raw
    if body is not None:
        data = json.dumps(body).encode()
        h['Content-Type'] = 'application/json'
    req = urllib.request.Request(API + path, data=data if data is not None else b'', headers=h, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode() or '{}')
    except urllib.error.HTTPError as e:
        die('LALAL answered ' + str(e.code) + ' to ' + path + ': ' + e.read().decode(errors='replace')[:400])
    except urllib.error.URLError as e:
        die('LALAL could not be reached (' + path + '): ' + str(e.reason))


def fetch(url, key, path):
    req = urllib.request.Request(url, headers={'X-License-Key': key})
    try:
        with urllib.request.urlopen(req, timeout=600) as r, open(path, 'wb') as f:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
    except (urllib.error.HTTPError, urllib.error.URLError) as e:
        die('a result file could not be fetched: ' + str(e))


def from_lalal(source, key, tmp, keep_remote):
    """Upload the source, start one task per stem, wait, fetch. Returns {mark5 name: file} and what was used."""
    flac = os.path.join(tmp, 'source.flac')                 # lossless and exactly the samples the subtraction will use
    r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', source, '-ac', '2', '-ar', str(SR), flac], capture_output=True)
    if r.returncode:
        die('ffmpeg could not make the upload file: ' + r.stderr.decode(errors='replace')[:300])
    say('uploading', round(os.path.getsize(flac) / 1e6, 1), 'MB')
    up = call('/upload/', key, raw=open(flac, 'rb').read(), headers={'Content-Disposition': 'attachment; filename=source.flac', 'Content-Type': 'application/octet-stream'}, timeout=1800)
    sid = up.get('id')
    if not sid:
        die('the upload gave no id: ' + json.dumps(up)[:300])
    tasks = {}
    for name, stem in STEMS:
        t = call('/split/stem_separator/', key, body={'source_id': sid, 'presets': {'stem': stem, 'splitter': 'auto'}, 'idempotency_key': str(uuid.uuid4())})
        if not t.get('task_id'):
            die('no task for ' + stem + ': ' + json.dumps(t)[:300])
        tasks[t['task_id']] = name
    say('started', len(tasks), 'tasks; waiting')
    done, used, t0, told = {}, {}, time.time(), 0
    while len(done) < len(tasks):
        time.sleep(10)                                      # /check/ allows 30 requests a minute
        res = call('/check/', key, body={'task_ids': list(tasks)}).get('result', {})
        for tid, name in tasks.items():
            x = res.get(tid) or {}
            st = x.get('status')
            if st == 'success' and tid not in done:
                tr = [t for t in (x.get('result') or {}).get('tracks', []) if t.get('type') == 'stem']
                if not tr:
                    die('no stem track for ' + name + ': ' + json.dumps(x)[:300])
                done[tid] = tr[0]['url']
                used[name] = (x.get('presets') or {}).get('splitter')
            elif st in ('error', 'cancelled', 'server_error'):
                die(name + ' failed at LALAL: ' + json.dumps(x)[:300])
        if time.time() - told > 60:
            told = time.time()
            say(len(done), 'of', len(tasks), 'stems done after', int(time.time() - t0), 's')
        if time.time() - t0 > 3600:
            die('LALAL has not finished after an hour; the tasks are still there for 24 hours: ' + ', '.join(tasks))
    files = {}
    for tid, url in done.items():
        files[tasks[tid]] = os.path.join(tmp, tasks[tid] + '.lalal')
        fetch(url, key, files[tasks[tid]])
    say('fetched', len(files), 'stems')
    if not keep_remote:
        call('/delete/', key, body={'source_id': sid})
        say('the upload and its results are deleted at LALAL')
    return files, {'api': 'v1', 'splitters': used, 'source_id': None if not keep_remote else sid}


# LALAL's app (2.21, Bill's download of 2026-12-03) names a result  <uploaded name>_<stem>_split_by_lalalai.<ext>  and the
# song without that stem  <uploaded name>_no_<stem>_split_by_lalalai.<ext> . The uploaded name may be cut short.
APP_NAME = re.compile(r'(?:^|_)(no_)?(acoustic_guitar|electric_guitar|vocals|drum|bass|piano|guitar|synthesizer|strings|wind)_split_by_lalalai\.[^.]+$')


def from_dir(d):
    found, extras = {}, {}
    for f in sorted(os.listdir(d)):
        if f.startswith('.'):
            continue
        m = APP_NAME.search(f)
        label = None if not m else None if m.group(1) else m.group(2)
        if not m:                                           # plain names: vocals.flac, drum_take2.wav ...
            label = next((stem for _, stem in STEMS if f.lower().startswith(stem)), None)
        if label:
            found.setdefault(label, []).append(os.path.join(d, f))
    files = {}
    for name, stem in STEMS:
        hit = found.pop(stem, [])
        if len(hit) != 1:
            die('in ' + d + ' I need exactly one "' + stem + '" file (found ' + str(len(hit)) + ')')
        files[name] = hit[0]
    for label, hit in found.items():                        # stems Mark5 has no strip for (synthesizer, acoustic_guitar ...)
        if len(hit) == 1:
            extras[label] = hit[0]
    return files, {'api': None, 'from_dir': d, 'extras': extras}


# ── the work ──────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser(description='LALAL.AI stems for one Mark5 song, as a candidate set.')
    ap.add_argument('song')
    ap.add_argument('--go', action='store_true', help='really call LALAL (spends minutes)')
    ap.add_argument('--from-dir', help='take the five stems from this folder; no API')
    ap.add_argument('--keep-remote', action='store_true', help='do not delete the upload at LALAL afterwards')
    ap.add_argument('--root', default=os.path.join(HOME, 'ClaudeDrive', 'simpleStem'))
    ap.add_argument('--cache', default=os.path.join(HOME, '.bt-cache', 'STEMS'))
    a = ap.parse_args()

    song_dir = os.path.join(a.root, 'STEMS', a.song)
    cached = os.path.join(os.path.dirname(a.cache), 'SONG_SOURCES', a.song + '_SOURCE.m4a')
    source = cached if os.path.exists(cached) else os.path.join(song_dir, a.song + '_SOURCE.m4a')   # the cache's copy is on the disk; Drive's may be in the cloud only
    now = next((d for d in (os.path.join(a.cache, a.song), song_dir) if os.path.exists(os.path.join(d, 'drums.m4a'))), None)
    if not os.path.exists(source):
        die('no source file: ' + source)
    if not now:
        die('the song has no stems yet, so there is no timeline to put the candidates on: ' + a.song)
    dur = seconds(source)
    cost = dur * len(STEMS) / 60
    key = license_key()
    print('%s\n  source %.0f s; %d stems from LALAL; cost about %.1f LALAL minutes' % (a.song, dur, len(STEMS), cost))
    if not a.from_dir and not a.go:
        if key:
            print('  minutes left on the license: %s' % call('/limits/minutes_left/', key).get('minutes_left'))
        else:
            print('  no license key found (LALAL_LICENSE_KEY, or ~/.config/mark5/lalal.key)')
        print('  nothing was sent. Add --go to do it.')
        return
    if not a.from_dir and not key:
        die('no license key: put it in ~/.config/mark5/lalal.key (chmod 600) or in LALAL_LICENSE_KEY')

    out = os.path.join(a.root, 'STEMMERS', 'lalal', a.song)
    os.makedirs(out, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        files, how = from_dir(a.from_dir) if a.from_dir else from_lalal(source, key, tmp, a.keep_remote)
        S = decode(source)
        C = {name: decode(f) for name, f in files.items()}
        came = {name: len(c) for name, c in C.items()}
        total = sum(shift(c, 0, len(S)) for c in C.values())
        d_cs, sure_cs = lag(S, total)                       # the candidates against their own source
        if sure_cs < 0.5:
            die('the five stems do not add up to anything like the source (%.2f): wrong files' % sure_cs)
        C = {name: shift(c, d_cs, len(S)) for name, c in C.items()}
        other = S - sum(C.values())
        A = decode(os.path.join(now, 'drums.m4a'))          # the timeline the song plays on now
        d_sa, sure_sa = lag(A, C['drums'])
        if sure_sa < 0.3:
            say('the drums of the two stemmers have little in common (%.2f); taking the source against all six stems' % sure_sa)
            allnow = sum(shift(decode(os.path.join(now, n + '.m4a')), 0, len(A)) for n in ('vocals', 'drums', 'bass', 'guitar', 'piano', 'other'))
            d_sa, sure_sa = lag(allnow, S)
            if sure_sa < 0.5:
                die('the source and the song\'s stems could not be lined up (%.2f)' % sure_sa)
        C['other'] = other
        report = {}
        for name in ('vocals', 'drums', 'bass', 'guitar', 'piano', 'other'):
            y = shift(C[name], d_sa, len(A))
            f = files.get(name)
            # A stem that came as AAC, is already on the timeline and is as long as the stems in use is filed as it came
            # (re-wrapped for faststart, not encoded a second time). Anything else is encoded here.
            if f and d_cs == 0 and d_sa == 0 and came[name] == len(A) and f.lower().endswith('.m4a'):
                r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f, '-vn', '-c:a', 'copy', '-movflags', '+faststart', os.path.join(out, name + '.m4a')], capture_output=True)
                as_came = r.returncode == 0
            else:
                as_came = False
            if not as_came:
                encode(y, os.path.join(out, name + '.m4a'))
            back, ref = decode(os.path.join(out, name + '.m4a')), decode(os.path.join(now, name + '.m4a'))
            d, sure = lag(ref, back)
            report[name] = {'level_db': round(db(y), 1), 'now_level_db': round(db(ref), 1), 'against_now_ms': round(d / SR * 1000, 2), 'alike': round(sure, 2), 'as_delivered': as_came}
            say('%-7s %6.1f dB (now %6.1f dB)  %+.2f ms against the stem in use, alike %.2f%s' % (name, report[name]['level_db'], report[name]['now_level_db'], report[name]['against_now_ms'], sure, '  (filed as delivered)' if as_came else ''))
        meta = {'stemmer': 'lalal', 'made_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'song': a.song, 'source_seconds': round(dur, 2),
                'lalal_minutes': None if a.from_dir else round(cost, 1), 'other': 'source minus the five stems',
                'moved_ms': {'stems_to_source': round(-d_cs / SR * 1000, 2), 'source_to_stems_in_use': round(-d_sa / SR * 1000, 2)},
                'stems': report}
        # A LALAL stem Mark5 has no strip for is kept beside the set as it came, when there is something in it. Its sound
        # is already in `other` (the source minus the five).
        kept = {}
        for label, f in (how.pop('extras', None) or {}).items():
            level = db(decode(f))
            if level > -60:
                shutil.copyfile(f, os.path.join(out, 'extra_' + label + os.path.splitext(f)[1]))
                kept[label] = round(level, 1)
            say('%-16s %6.1f dB  %s' % (label, level, 'kept as extra_' + label if level > -60 else 'silent, left out'))
        meta['extras_db'] = kept
        meta.update(how)
        with open(os.path.join(out, 'stemmer.json'), 'w') as f:
            json.dump(meta, f, indent=1)
            f.write('\n')
    late = [n for n, r in report.items() if r['alike'] >= 0.3 and abs(r['against_now_ms']) > 1.0]
    print('candidate set written: ' + out)
    if late:
        print('LOOK: not within 1 ms of the stem in use: ' + ', '.join(late))


if __name__ == '__main__':
    main()
