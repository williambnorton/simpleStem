#!/usr/bin/env python3
"""Work through the song library with LALAL.AI, never past the minutes Bill allows.

    python3 stemmers/lalal_library.py plan [--allowance 250] [--reserve 30]       spends nothing: the library, the cost, the months
    python3 stemmers/lalal_library.py run --limit N [--reserve 30] [--yes]        without --yes: shows what it would do; spends nothing
                                                                                  with --yes: splits songs, SPENDS LALAL MINUTES

Order: songs queued by right-click (STEMMERS/queue/), then STEMMERS/lalal/priority.txt (one song folder per line), then the rest A to Z.
Done = STEMMERS/lalal/<song>/stemmer.json exists. A song costs its length times 5 stems; each run checks /limits/minutes_left/ before
and after every song, never goes under --reserve, never spends more than --limit, and stops at the first failure (no retries: a
retry could pay twice). Every song is logged to STEMMERS/lalal/api_runs.log and finished into STEMMERS/compare/<song>/.
"""
import argparse, glob, json, os, re, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lalal

HOME = os.path.expanduser('~')
STEMS = 5
MARGIN = 1.02          # LALAL may round up a little; plan with 2% on top


def paths(a):
    cache = a.cache
    return dict(cache=cache, sources=os.path.join(os.path.dirname(cache), 'SONG_SOURCES'),
                lalal=os.path.join(a.root, 'STEMMERS', 'lalal'), queue=os.path.join(a.root, 'STEMMERS', 'queue'))


def inventory(a):
    p = paths(a)
    try:
        lev = json.load(open(os.path.join(p['lalal'], 'stem_levels.json')))
    except (OSError, ValueError):
        lev = {}
        print('note: no stem_levels.json, so no stem is skipped as empty; run the levels command first')
    songs = []
    for s in sorted(os.listdir(p['cache'])):
        d = os.path.join(p['cache'], s)
        src = os.path.join(p['sources'], s + '_SOURCE.m4a')
        if not os.path.exists(src):
            src = os.path.join(d, s + '_SOURCE.m4a')
        if not os.path.isdir(d) or not os.path.exists(src) or not os.path.exists(os.path.join(d, 'drums.m4a')):
            continue
        songs.append({'song': s, 'seconds': lalal.seconds(src), 'done': os.path.exists(os.path.join(p['lalal'], s, 'stemmer.json'))})
    for x in songs:
        skip = [st for st in ASKED if lev.get(x['song'], {}).get(st, {}).get('mean_db', 0) < a.empty_db]
        x['skip'] = skip if len(skip) < len(ASKED) else []
        x['cost5'] = round(x['seconds'] * STEMS / 60 * MARGIN, 1)
        x['cost'] = round(x['seconds'] * (STEMS - len(x['skip'])) / 60 * MARGIN, 1)
        pm, em = lalal.extras_cost(x['seconds'], a.extras)
        x['cost'] = round(x['cost'] + (pm + em) * MARGIN, 1)       # the most it can cost: the probe and every extra in the song
    return songs


def order(a, songs):
    p = paths(a)
    names = {x['song'] for x in songs}
    first = [os.path.splitext(os.path.basename(f))[0] for f in sorted(glob.glob(os.path.join(p['queue'], '*.txt')), key=os.path.getmtime)]
    try:
        pri = [l.strip() for l in open(os.path.join(p['lalal'], 'priority.txt')) if l.strip() and not l.startswith('#')]
    except OSError:
        pri = []
    seen, out = set(), []
    for s in first + pri + [x['song'] for x in songs]:
        if s in names and s not in seen:
            seen.add(s)
            out.append(s)
    by = {x['song']: x for x in songs}
    return [by[s] for s in out]


def left(key):
    v = lalal.call('/limits/minutes_left/', key).get('minutes_left')
    if v is None:
        lalal.die('the minutes-left call gave no number')
    return float(v)


ASKED = ['vocals', 'drums', 'bass', 'guitar', 'piano']


def measure(path):
    """(mean dB, peak dB) of a stem, by ffmpeg volumedetect; None if it cannot be read."""
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'volumedetect', '-f', 'null', '-'], capture_output=True, text=True)
    m, x = re.search(r'mean_volume: (-?[\d.]+|-inf) dB', r.stderr), re.search(r'max_volume: (-?[\d.]+|-inf) dB', r.stderr)
    if not m or not x:
        return None
    f = lambda v: -120.0 if v == '-inf' else float(v)
    return f(m.group(1)), f(x.group(1))


def levels(a):
    """Level of the five Logic stems of every song, kept in STEMMERS/lalal/stem_levels.json. Resumable: run again to go on."""
    p = paths(a)
    os.makedirs(p['lalal'], exist_ok=True)
    f = os.path.join(p['lalal'], 'stem_levels.json')
    try:
        got = json.load(open(f))
    except (OSError, ValueError):
        got = {}
    jobs = [(s, st) for s in sorted(os.listdir(p['cache'])) if os.path.exists(os.path.join(p['cache'], s, 'drums.m4a'))
            for st in ASKED if st not in got.get(s, {})]
    t0, done = time.time(), 0
    with ThreadPoolExecutor(4) as ex:
        for i in range(0, len(jobs), 16):
            if time.time() - t0 > a.budget:
                break
            batch = jobs[i:i + 16]
            for (s, st), v in zip(batch, ex.map(lambda j: measure(os.path.join(p['cache'], j[0], j[1] + '.m4a')), batch)):
                if v:
                    got.setdefault(s, {})[st] = {'mean_db': v[0], 'peak_db': v[1]}
                    done += 1
    json.dump(got, open(f, 'w'), indent=0)
    print('measured %d stems this time; %d still to do' % (done, len(jobs) - done))


def plan(a):
    songs = inventory(a)
    todo = [x for x in order(a, songs) if not x['done']]
    total = sum(x['cost'] for x in todo)
    per = a.allowance - a.reserve
    print('library: %d songs with a source and stems; %d have a LALAL set; %d to do' % (len(songs), len(songs) - len(todo), len(todo)))
    full = sum(x['cost5'] for x in todo)
    print('cost of the rest: %.0f LALAL minutes (length x stems asked for, +2%%); mean %.1f per song' % (total, total / max(1, len(todo))))
    print('  asking for all 5 stems every time would be %.0f; skipping stems with nothing in them (Logic stem under %.0f dB) saves %.0f' % (full, a.empty_db, full - total))
    for st in ASKED:
        print('    %-7s skipped in %3d songs' % (st, sum(st in x['skip'] for x in todo)))
    print('one month spends at most %d (allowance %d, reserve %d kept): %.1f months for the whole library' % (per, a.allowance, a.reserve, total / per))
    month, used, n, rows = 1, 0.0, 0, []
    for x in todo:
        if used + x['cost'] > per:
            rows.append((month, n, used))
            month, used, n = month + 1, 0.0, 0
        used += x['cost']
        n += 1
    rows.append((month, n, used))
    for m, k, u in rows[:12]:
        print('  month %2d: %3d songs, %5.1f minutes' % (m, k, u))
    in12 = sum(k for m, k, u in rows[:12])
    print('in 12 months: %d of %d songs (%d left)' % (in12, len(todo), len(todo) - in12))
    if os.path.isdir(paths(a)['lalal']):
        with open(os.path.join(paths(a)['lalal'], 'library_plan.json'), 'w') as f:
            json.dump({'made': time.strftime('%F %T'), 'todo': todo, 'months': rows}, f, indent=1)


def run(a):
    p = paths(a)
    key = lalal.license_key()
    if not key:
        lalal.die('no license key: put it in ~/.config/mark5/lalal.key (chmod 600)')
    songs = inventory(a)
    todo = [x for x in order(a, songs) if not x['done']]
    bal = left(key)
    budget = min(a.limit, bal - a.reserve)
    print('balance %.1f; reserve %.0f; limit %.0f; this run may spend up to %.1f' % (bal, a.reserve, a.limit, max(0, budget)))
    if budget <= 0:
        lalal.die('nothing may be spent: the balance is at or under the reserve')
    spent, did = 0.0, []
    while True:
        nxt = next((x for x in todo if x['song'] not in did and spent + x['cost'] <= budget), None)
        if not nxt:
            break
        print('next: %s  (about %.1f minutes%s)' % (nxt['song'], nxt['cost'], '; not asking for ' + ', '.join(nxt['skip']) if nxt['skip'] else ''))
        if not a.yes:
            did.append(nxt['song'])
            spent += nxt['cost']
            continue
        before = left(key)
        if before - nxt['cost'] < a.reserve:
            lalal.die('the balance (%.1f) would go under the reserve; stopped' % before)
        r = subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'lalal.py'), nxt['song'], '--go', '--root', a.root, '--cache', a.cache, '--extras', a.extras] + (['--skip', ','.join(nxt['skip'])] if nxt['skip'] else []))
        after = left(key)
        used = round(before - after, 1)
        os.makedirs(p['lalal'], exist_ok=True)
        with open(os.path.join(p['lalal'], 'api_runs.log'), 'a') as f:
            f.write('%s | %s | before %.1f | after %.1f | used %.1f | expected %.1f | exit %d\n' % (time.strftime('%F %T %Z'), nxt['song'], before, after, used, nxt['cost'], r.returncode))
        if r.returncode:
            lalal.die('lalal.py failed for %s (minutes used: %.1f); stopped, nothing retried' % (nxt['song'], used))
        subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'make_compare.py'), nxt['song'], '--root', a.root, '--cache', a.cache])
        did.append(nxt['song'])
        spent += max(used, 0)
        if used > nxt['cost'] * 1.1:
            lalal.die('%s cost %.1f, more than the %.1f expected; stopped to look at it' % (nxt['song'], used, nxt['cost']))
    print(('%d songs done, %.1f minutes spent, balance now %.1f' % (len(did), spent, left(key))) if a.yes
          else 'would do %d songs, about %.1f minutes. Nothing spent; add --yes to do it.' % (len(did), spent))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('cmd', choices=['plan', 'run', 'levels'])
    ap.add_argument('--root', default=os.path.join(HOME, 'ClaudeDrive', 'simpleStem'))
    ap.add_argument('--cache', default=os.path.join(HOME, '.bt-cache', 'STEMS'))
    ap.add_argument('--allowance', type=float, default=250, help='Fast minutes per month on the plan')
    ap.add_argument('--reserve', type=float, default=30, help='minutes never to go under')
    ap.add_argument('--limit', type=float, help='most minutes this run may spend (required for run)')
    ap.add_argument('--empty-db', type=float, default=-50, help='a Logic stem whose mean level is under this has nothing in it; LALAL is not asked for it')
    ap.add_argument('--budget', type=float, default=150, help='levels: seconds to work per call')
    ap.add_argument('--extras', default='none', help='none | auto | a list of LALAL extra instruments (see lalal.py --help); the costs below count the most they can come to')
    ap.add_argument('--yes', action='store_true', help='really spend')
    a = ap.parse_args()
    if a.cmd == 'run' and a.limit is None:
        ap.error('run needs --limit N')
    {'plan': plan, 'run': run, 'levels': levels}[a.cmd](a)


main()
