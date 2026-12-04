#!/usr/bin/env python3
"""adopt.py — put a stemmer's stems in use for one song, stem by stem, and keep what was in use.

  python3 stemmers/adopt.py "<song folder>"                      what is in use and which sets are on file
  python3 stemmers/adopt.py "<song folder>" lalal                all six stems from STEMMERS/lalal/<song>/
  python3 stemmers/adopt.py "<song folder>" lalal vocals guitar  only those two
  python3 stemmers/adopt.py "<song folder>" logic13              back to Logic's

Bill 2026-12-03: "try swapping out the Logic Pro stems currently in place for these premium (paid for) stems. Would you do
that with subfolders for each stemmer solution?"

Every stemmer has its own folder: <root>/STEMMERS/<stemmer>/<song>/ . What Mark5 plays is in <root>/STEMS/<song>/ and in
the cache. Before a stem in use is replaced it is copied to its own stemmer's folder (the first time), so a swap never
loses anything and can be turned back. Which stemmer each stem is from is written to STEMS/<song>/stems_from.json .
The drum-kit pieces are Logic's whatever the drum stem is.
"""
import argparse, json, os, shutil, subprocess, sys, time

SIX = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other']
HOME = os.path.expanduser('~')


def die(msg):
    print('STOPPED: ' + msg, file=sys.stderr)
    sys.exit(1)


def seconds(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], capture_output=True, text=True)
    try:
        return float(r.stdout.strip())
    except ValueError:
        return None


def same(a, b):
    """True: the two files hold the same bytes. False: they differ. None: one of them cannot be read here
    (a Drive file that is in the cloud only cannot be read or written from a Cowork session; it can on the Mac)."""
    try:
        if os.path.getsize(a) != os.path.getsize(b):
            return False
        with open(a, 'rb') as x, open(b, 'rb') as y:
            while True:
                p, q = x.read(1 << 20), y.read(1 << 20)
                if p != q:
                    return False
                if not p:
                    return True
    except FileNotFoundError:
        return False
    except OSError:
        return None


def main():
    ap = argparse.ArgumentParser(description='Put a stemmer\'s stems in use for one song.')
    ap.add_argument('song')
    ap.add_argument('stemmer', nargs='?')
    ap.add_argument('stems', nargs='*')
    ap.add_argument('--root', default=os.path.join(HOME, 'ClaudeDrive', 'simpleStem'))
    ap.add_argument('--cache', default=os.path.join(HOME, '.bt-cache', 'STEMS'))
    a = ap.parse_args()

    drive, cache, sets = os.path.join(a.root, 'STEMS', a.song), os.path.join(a.cache, a.song), os.path.join(a.root, 'STEMMERS')
    if not os.path.isdir(drive):
        die('no such song: ' + drive)
    state_file = os.path.join(drive, 'stems_from.json')
    try:
        state = json.load(open(state_file))
    except (OSError, ValueError):
        state = {'stems': {}, 'log': []}
    for s in SIX:
        state['stems'].setdefault(s, 'logic13')
    on_file = sorted(d for d in (os.listdir(sets) if os.path.isdir(sets) else []) if os.path.isdir(os.path.join(sets, d, a.song)))

    if not a.stemmer:
        print(a.song)
        for s in SIX:
            have = [d for d in on_file if os.path.exists(os.path.join(sets, d, a.song, s + '.m4a'))]
            print('  %-7s in use: %-8s on file: %s' % (s, state['stems'][s], ', '.join(have) or 'none'))
        return

    stems = a.stems or SIX
    bad = [s for s in stems if s not in SIX]
    if bad:
        die('not a stem: ' + ', '.join(bad) + ' (the six are ' + ' '.join(SIX) + ')')
    src_dir = os.path.join(sets, a.stemmer, a.song)
    if not os.path.isdir(src_dir):
        die('no set of ' + a.stemmer + ' for this song: ' + src_dir)
    places = ([('cache', cache)] if os.path.isdir(cache) else []) + [('Drive', drive)]

    # Everything is checked before anything is copied. The files decide, not the note in stems_from.json, so a swap that
    # was stopped half-way (or could only be done in the cache) is finished by running the same command again.
    plan = []
    for s in stems:
        cur, cand = state['stems'][s], os.path.join(src_dir, s + '.m4a')
        if not os.path.exists(cand) or not os.path.getsize(cand):
            die(a.stemmer + ' has no ' + s + ' for this song: ' + cand)
        keep = os.path.join(sets, cur, a.song, s + '.m4a') if cur != a.stemmer else None
        todo, origin = [], None
        for name, where in places:
            f = os.path.join(where, s + '.m4a')
            c = same(f, cand)
            if c is True:
                continue                                    # this place has it already
            if c is None:
                todo.append((name, f))                      # cannot be read here: try, and say so if it cannot be written
                continue
            if not os.path.exists(f):
                die('the ' + s + ' stem is missing in the ' + name + ': ' + f)
            if keep is None:
                die('the ' + s + ' in the ' + name + ' is not ' + a.stemmer + '\'s, though the note says it is. Nothing was changed.')
            k = same(f, keep) if os.path.exists(keep) else True
            if k is False:
                die('the ' + s + ' in the ' + name + ' is not the one on file for ' + cur + ' (' + keep + '). Nothing was changed.')
            if k is None:
                todo.append((name, f))                      # same size as the kept one, but it cannot be read here
                continue
            d0, d1 = seconds(f), seconds(cand)
            if d1 is None:
                die('the ' + s + ' of ' + a.stemmer + ' cannot be read: ' + cand)
            if d0 is None:
                todo.append((name, f))                      # it cannot be read here
                continue
            if abs(d0 - d1) > 0.1:
                die('the ' + s + ' of ' + a.stemmer + ' is ' + str(d1) + ' s long, the one in use ' + str(d0) + ' s. Nothing was changed.')
            origin = origin or f
            todo.append((name, f))
        if keep and not os.path.exists(keep) and not origin:
            if todo:
                die('the ' + s + ' in use cannot be read here, so it cannot be kept first. Run this on the Mac. Nothing was changed.')
            die('the ' + s + ' of ' + cur + ' was never kept and is no longer in use anywhere. Nothing was changed.')
        plan.append((s, cur, cand, keep, origin, todo))

    stamp, waiting = time.strftime('%Y-%m-%dT%H:%M:%S%z'), []
    for s, cur, cand, keep, origin, todo in plan:
        if keep and not os.path.exists(keep):               # the stem in use goes to its own stemmer's folder first
            os.makedirs(os.path.dirname(keep), exist_ok=True)
            shutil.copyfile(origin, keep)
            if same(keep, origin) is not True:
                die('could not keep the ' + s + ' in use at ' + keep + '. Nothing was replaced for this stem.')
            note = os.path.join(os.path.dirname(keep), 'stemmer.json')
            if not os.path.exists(note):
                with open(note, 'w') as f:
                    json.dump({'stemmer': cur, 'kept_at': stamp, 'song': a.song, 'note': 'the stems that were in use in STEMS/' + a.song + '/ when another stemmer\'s were first put in'}, f, indent=1)
                    f.write('\n')
        for name, f in todo:
            try:
                shutil.copyfile(cand, f)
                ok = same(cand, f) is True
            except OSError:
                ok = False
            if not ok:
                waiting.append(s + ' in the ' + name)
        if cur != a.stemmer:
            state['stems'][s] = a.stemmer
            state['log'].append({'at': stamp, 'stem': s, 'from': cur, 'to': a.stemmer})
        with open(state_file, 'w') as f:                   # written after every stem, so it is true if a later one stops
            json.dump(state, f, indent=1)
            f.write('\n')
        print('  %-7s %s%s' % (s, a.stemmer if cur == a.stemmer else cur + ' -> ' + a.stemmer, '' if todo else '  (was in place)'))
    print('in use now: ' + ', '.join(s + ' ' + state['stems'][s] for s in SIX))
    if waiting:
        print('NOT WRITTEN, the old file is still there: ' + ', '.join(waiting))
        print('Run the same command on the Mac to finish.')
        sys.exit(2)


if __name__ == '__main__':
    main()
