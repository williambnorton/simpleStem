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

LALAL.AI's extra stems (STEMMERS/lalal/<song>/extra_<name>.m4a: synthesizer, electric_guitar, ...) are not among the six.
Once any stem of a song is LALAL's they are copied beside the six, in the cache and on Drive, and STEMS/<song>/lalal_bank.json
says which there are and whether the Logic drum-kit pieces still go with the drum stem (Bill 2026-12-04: the lower bank of
faders names LALAL's own stems, and LALAL has no hi-hat). Mark5 reads that file.   python3 stemmers/adopt.py "<song>" --bank
does only that step.

The other stemmer's stems (Bill 2026-12-07: "merge LALAL and Logic Pro stems: add faders and stems from Logic Pro along with
any stems from LALAL"): for every stem of the six that another stemmer has on file for this song (STEMMERS/<other>/<song>/
<stem>.m4a), that file is copied beside the six as extra_<logic|lalal>_<stem>.m4a and listed in lalal_bank.json with the
extras, so the lower row has a fader for it (at 0%) next to the LALAL extras. Only songs with both sets on file get them.
"""
import argparse, json, os, re, shutil, subprocess, sys, time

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


def mean_db(path):
    """Mean level of a whole stem in dB (ffmpeg volumedetect, the figure logic13.json keeps), or None when it cannot be read."""
    try:
        r = subprocess.run([shutil.which('ffmpeg') or '/opt/homebrew/bin/ffmpeg', '-nostats', '-i', path, '-af', 'volumedetect', '-f', 'null', '-'], capture_output=True, text=True, timeout=600)
        m = re.search(r'mean_volume: (-?[0-9.]+) dB', r.stderr)
        return round(float(m.group(1)), 1) if m else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def write_bank(song, state, places, sets):
    """Copy LALAL's extra stems next to the six and write lalal_bank.json in each place. Returns what could not be written."""
    names = []
    src_dir = os.path.join(sets, 'lalal', song)
    lalal_in_use = any(v == 'lalal' for v in state['stems'].values())
    if os.path.isdir(src_dir):                              # LALAL's extras get a fader whenever its set is on file (Bill 2026-12-11), not only once a stem is adopted
        names = sorted(f[len('extra_'):-len('.m4a')] for f in os.listdir(src_dir) if f.startswith('extra_') and f.endswith('.m4a'))
    src = {n: os.path.join(src_dir, 'extra_' + n + '.m4a') for n in names}
    alts = []                                               # the stems of the other stemmer, beside the six (2026-12-07)
    for s in SIX:
        for d in sorted(os.listdir(sets) if os.path.isdir(sets) else []):
            cand = os.path.join(sets, d, song, s + '.m4a')
            if (d == 'lalal' or d.startswith('logic')) and d != state['stems'].get(s) and os.path.isfile(cand) and os.path.getsize(cand):
                n = ('logic' if d.startswith('logic') else d) + '_' + s
                if n not in src:
                    src[n] = cand
                    alts.append(n)
    bank = {'stemmer': 'lalal' if names and lalal_in_use else None, 'kit': state['stems'].get('drums') != 'lalal', 'extras': names + alts}
    bank['lalal'] = os.path.isdir(src_dir)                  # LALAL's set is on file: the UI greys the stems it was asked for and did not find
    bank['levels'] = {n: v for n, v in ((n, mean_db(src[n])) for n in names + alts) if v is not None}   # the UI shows the six strongest and greys what has no signal (Bill 2026-12-11)
    names = names + alts
    waiting = []
    for name, where in places:
        for n in names:
            cand, f = src[n], os.path.join(where, 'extra_' + n + '.m4a')
            if same(cand, f) is True:
                continue
            try:
                shutil.copyfile(cand, f)
                ok = same(cand, f) is True
            except OSError:
                ok = False
            if not ok:
                waiting.append('extra ' + n + ' in the ' + name)
        f = os.path.join(where, 'lalal_bank.json')
        if not names and not os.path.exists(f):
            continue                                        # nothing to say, and nothing said before
        try:
            with open(f, 'w') as fh:
                json.dump(bank, fh, indent=1)
                fh.write('\n')
        except OSError:
            waiting.append('lalal_bank.json in the ' + name)
    print('lower bank: ' + (', '.join(names) or 'no LALAL extras or other-stemmer stems') + ('' if bank['kit'] else '  (drum kit pieces hidden: the drum stem is LALAL\'s)'))
    return waiting


def main():
    ap = argparse.ArgumentParser(description='Put a stemmer\'s stems in use for one song.')
    ap.add_argument('song')
    ap.add_argument('stemmer', nargs='?')
    ap.add_argument('stems', nargs='*')
    ap.add_argument('--bank', action='store_true', help='only copy the LALAL extras and write lalal_bank.json')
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

    if a.bank:
        waiting = write_bank(a.song, state, ([('cache', cache)] if os.path.isdir(cache) else []) + [('Drive', drive)], sets)
        if waiting:
            print('NOT WRITTEN: ' + ', '.join(waiting))
            print('Run the same command on the Mac to finish.')
            sys.exit(2)
        return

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
                # The note says this stem is a.stemmer's, but this place still holds another file: a swap that was done in the
                # cache only (or stopped half-way). That is safe to finish when the file is one that is kept in some other
                # stemmer's folder, so nothing is lost; any other file is not ours to overwrite.
                olds = [os.path.join(sets, d, a.song, s + '.m4a') for d in on_file if d != a.stemmer]
                if not any(os.path.exists(o) and same(f, o) is True for o in olds):
                    die('the ' + s + ' in the ' + name + ' is not ' + a.stemmer + '\'s, though the note says it is, and it is not one kept in another stemmer\'s folder either. Nothing was changed.')
                todo.append((name, f))
                continue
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
    waiting += write_bank(a.song, state, places, sets)
    if waiting:
        print('NOT WRITTEN, the old file is still there: ' + ', '.join(waiting))
        print('Run the same command on the Mac to finish.')
        sys.exit(2)


if __name__ == '__main__':
    main()
