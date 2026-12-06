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


EXTRA_STEMS = ['synthesizer', 'strings', 'wind', 'electric_guitar', 'acoustic_guitar']   # LALAL stems Mark5 has no strip for; each is kept as extra_<name>.m4a and is a labelled fader in the lower bank. The two guitars overlap the `guitar` stem (it holds every guitar); Bill 2026-12-06 wants the diversity, so `auto` looks for them too
EXTRA_OK = EXTRA_STEMS
PROBE_PARTS, PROBE_SEC, PRESENT_DB = (0.25, 0.5, 0.75), 15.0, -50.0   # the probe: 15 s from a quarter, half and three quarters of the song; an extra under -50 dB there is not in the song


def extras_cost(dur, extras):
    """(probe minutes, most the full-length extras can cost) for --extras `extras`."""
    if extras == 'auto':
        return PROBE_SEC * len(PROBE_PARTS) * len(EXTRA_STEMS) / 60, dur * len(EXTRA_STEMS) / 60
    names = [e for e in extras.split(',') if e] if extras and extras != 'none' else []
    return 0.0, dur * len(names) / 60


def upload(key, path):
    say('uploading', round(os.path.getsize(path) / 1e6, 1), 'MB')
    up = call('/upload/', key, raw=open(path, 'rb').read(), headers={'Content-Disposition': 'attachment; filename=' + os.path.basename(path), 'Content-Type': 'application/octet-stream'}, timeout=1800)
    sid = up.get('id')
    if not sid:
        die('the upload gave no id: ' + json.dumps(up)[:300])
    return sid


def split_wait(key, sid, stems, tmp, prefix=''):
    """One task per (name, LALAL stem); wait for all; fetch. Returns ({name: file}, {name: splitter used})."""
    tasks = {}
    for name, stem in stems:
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
                tr = [t for t in (x.get('result') or {}).get('tracks', []) if t.get('type') == 'stem']   # the instrument alone, never the 'back' track (everything but it)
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
        files[tasks[tid]] = os.path.join(tmp, prefix + tasks[tid] + '.lalal')
        fetch(url, key, files[tasks[tid]])
    say('fetched', len(files), 'stems')
    return files, used


def probe_extras(source, key, tmp):
    """Which of the extra instruments are in the song at all? A 45 s excerpt (15 s from three places) goes through the extras
    first: about 2.3 minutes for all three, against about 10 for the whole song. Returns (stems to ask for, their levels in dB)."""
    S = decode(source)
    n, k = len(S), int(PROBE_SEC * SR)
    x = np.concatenate([S[max(0, min(n - k, int(n * f) - k // 2)):][:k] for f in PROBE_PARTS])
    path = os.path.join(tmp, 'probe.flac')
    p = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', path],
                       input=np.clip(x, -1, 1).astype(np.float32).tobytes(), capture_output=True)
    if p.returncode:
        die('ffmpeg could not make the probe: ' + p.stderr.decode(errors='replace')[:300])
    say('probing for', ', '.join(EXTRA_STEMS), 'on', round(len(x) / SR), 's of the song')
    sid = upload(key, path)
    files, _ = split_wait(key, sid, [(e, e) for e in EXTRA_STEMS], tmp, 'probe_')
    call('/delete/', key, body={'source_id': sid})
    levels = {e: round(db(decode(files[e])), 1) for e in EXTRA_STEMS}
    present = [e for e in EXTRA_STEMS if levels[e] > PRESENT_DB]
    for e in EXTRA_STEMS:
        say('%-12s %6.1f dB in the probe  %s' % (e, levels[e], 'in the song: asking for the whole song' if e in present else 'not in the song: not asked for'))
    return present, levels


def from_lalal(source, key, tmp, keep_remote, active, extras='none'):
    """Upload the source, start one task per stem (and per extra instrument asked for), wait, fetch. Returns {mark5 name: file} and what was used."""
    flac = os.path.join(tmp, 'source.flac')                 # lossless and exactly the samples the subtraction will use
    r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', source, '-ac', '2', '-ar', str(SR), flac], capture_output=True)
    if r.returncode:
        die('ffmpeg could not make the upload file: ' + r.stderr.decode(errors='replace')[:300])
    ask, probed = [], {}
    if extras == 'auto':
        ask, probed = probe_extras(source, key, tmp)         # a stop here costs only the probe
    elif extras and extras != 'none':
        ask = [e for e in extras.split(',') if e]
    sid = upload(key, flac)
    files, used = split_wait(key, sid, list(active) + [('x_' + e, e) for e in ask], tmp)
    extra_files = {n[2:]: f for n, f in files.items() if n.startswith('x_')}
    files = {n: f for n, f in files.items() if not n.startswith('x_')}
    if not keep_remote:
        call('/delete/', key, body={'source_id': sid})
        say('the upload and its results are deleted at LALAL')
    return files, {'api': 'v1', 'splitters': used, 'source_id': None if not keep_remote else sid,
                   'extras': extra_files, 'extras_asked': ask, 'extras_probe_db': probed}


# LALAL's app (2.21, Bill's download of 2026-12-03) names a result  <uploaded name>_<stem>_split_by_lalalai.<ext>  and the
# song without that stem  <uploaded name>_no_<stem>_split_by_lalalai.<ext> . The uploaded name may be cut short.
APP_NAME = re.compile(r'(?:^|_)(no_)?(acoustic_guitar|electric_guitar|vocals|drum|bass|piano|guitar|synthesizer|strings|wind)_split_by_lalalai\.[^.]+$')


def from_dir(d, skip=()):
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
        if name in skip:
            continue
        if len(hit) != 1:
            die('in ' + d + ' I need exactly one "' + stem + '" file (found ' + str(len(hit)) + ')')
        files[name] = hit[0]
    for label, hit in found.items():                        # stems Mark5 has no strip for (synthesizer, acoustic_guitar ...)
        if len(hit) == 1:
            extras[label] = hit[0]
    return files, {'api': None, 'from_dir': d, 'extras': extras}


def extras_only(a, source, now, key, out):
    """Add LALAL's extra instruments to a set that is already filed. The shifts that set was made with (stemmer.json) are
    used again, so the extras land on the timeline of the stems in use exactly as the five stems did."""
    path = os.path.join(out, 'stemmer.json')
    if not os.path.exists(path):
        die('--extras-only: there is no set to add to yet: ' + path)
    meta = json.load(open(path))
    mv = meta.get('moved_ms') or {}
    if 'stems_to_source' not in mv or 'source_to_stems_in_use' not in mv:
        die('--extras-only: ' + path + ' does not say how far its stems were moved')
    d_cs = -int(round(mv['stems_to_source'] * SR / 1000))
    d_sa = -int(round(mv['source_to_stems_in_use'] * SR / 1000))
    with tempfile.TemporaryDirectory() as tmp:
        _, how = from_lalal(source, key, tmp, a.keep_remote, [], a.extras)
        S = decode(source)
        n = len(decode(os.path.join(now, 'drums.m4a')))
        kept = dict(meta.get('extras_db') or {})
        for label, f in how['extras'].items():
            y = shift(shift(decode(f), d_cs, len(S)), d_sa, n)
            level = db(y)
            if level > -60:
                encode(y, os.path.join(out, 'extra_' + label + '.m4a'))
                kept[label] = round(level, 1)
            say('%-16s %6.1f dB  %s' % (label, level, 'kept as extra_' + label if level > -60 else 'silent, left out'))
    meta['extras_db'] = kept
    meta['extras_asked'] = sorted(set(meta.get('extras_asked') or []) | set(how['extras_asked']))
    meta['extras_probe_db'] = {**(meta.get('extras_probe_db') or {}), **how['extras_probe_db']}
    meta['extras_added_at'] = time.strftime('%Y-%m-%dT%H:%M:%S%z')
    with open(path, 'w') as f:
        json.dump(meta, f, indent=1)
        f.write('\n')
    print('extras added to: ' + out + '  (' + (', '.join(sorted(kept)) or 'none in the song') + ')')


# ── the work ──────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser(description='LALAL.AI stems for one Mark5 song, as a candidate set.')
    ap.add_argument('song')
    ap.add_argument('--go', action='store_true', help='really call LALAL (spends minutes)')
    ap.add_argument('--from-dir', help='take the five stems from this folder; no API')
    ap.add_argument('--skip', default='', help='Mark5 stems not to ask LALAL for (e.g. piano), because there is nothing in them; they are filed as silence')
    ap.add_argument('--extras', default='none', help='LALAL\'s extra instruments as separate tracks: none | auto (a 45 s probe, then only those in the song: synthesizer, strings, wind, electric_guitar, acoustic_guitar) | a list, e.g. synthesizer,wind')
    ap.add_argument('--extras-only', action='store_true', help='the song already has a set in STEMMERS/lalal: ask LALAL only for the extra instruments (--extras) and add them to that set; the five stems are not asked for again and the set is not changed')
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
    skip = {x for x in a.skip.split(',') if x}
    if not skip <= {n for n, _ in STEMS} or len(skip) >= len(STEMS):
        die('--skip must name some of: ' + ', '.join(n for n, _ in STEMS) + ' (not all of them)')
    active = [(n, st) for n, st in STEMS if n not in skip]
    if a.extras_only:
        if a.extras == 'none' or a.from_dir:
            die('--extras-only needs --extras auto (or a list) and works through the API, not --from-dir')
        active = []
    dur = seconds(source)
    cost = dur * len(active) / 60
    bad = [e for e in a.extras.split(',') if e and e not in ('none', 'auto') and e not in EXTRA_OK]
    if bad:
        die('--extras: ' + ', '.join(bad) + ' is not one of none, auto or: ' + ', '.join(EXTRA_OK))
    probe_min, extras_max = extras_cost(dur, a.extras)
    key = license_key()
    print('%s\n  source %.0f s; %d stems from LALAL%s; cost about %.1f LALAL minutes' % (a.song, dur, len(active), (' (not asking for: ' + ', '.join(sorted(skip)) + ')') if skip else '', cost))
    if a.extras != 'none':
        print('  extras (%s): %s up to %.1f more minutes, so at most %.1f in all' % (a.extras, ('probe about %.1f minutes, then' % probe_min) if probe_min else 'the whole song,', extras_max, cost + probe_min + extras_max))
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
    if a.extras_only:
        return extras_only(a, source, now, key, out)
    os.makedirs(out, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        files, how = from_dir(a.from_dir, skip) if a.from_dir else from_lalal(source, key, tmp, a.keep_remote, active, a.extras)
        S = decode(source)
        C = {name: decode(f) for name, f in files.items()}
        came = {name: len(c) for name, c in C.items()}
        for name in skip:                                   # nothing in this stem: it is filed as silence, and its LALAL minutes are not spent
            C[name] = np.zeros((len(S), 2), dtype=np.float32)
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
                'lalal_minutes': None if a.from_dir else round(cost, 1), 'skipped': sorted(skip), 'other': 'source minus the five stems',
                'moved_ms': {'stems_to_source': round(-d_cs / SR * 1000, 2), 'source_to_stems_in_use': round(-d_sa / SR * 1000, 2)},
                'stems': report}
        # A LALAL stem Mark5 has no strip for is kept beside the set as it came, when there is something in it. Its sound
        # is already in `other` (the source minus the five).
        kept = {}
        for label, f in (how.pop('extras', None) or {}).items():
            if a.from_dir:                                  # the app's own download: kept as it came
                level = db(decode(f))
                if level > -60:
                    shutil.copyfile(f, os.path.join(out, 'extra_' + label + os.path.splitext(f)[1]))
                    kept[label] = round(level, 1)
            else:                                           # the API's: onto the timeline of the stems in use, as the six, and written as .m4a (what adopt.py and the lower bank look for)
                y = shift(shift(decode(f), d_cs, len(S)), d_sa, len(A))
                level = db(y)
                if level > -60:
                    encode(y, os.path.join(out, 'extra_' + label + '.m4a'))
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
