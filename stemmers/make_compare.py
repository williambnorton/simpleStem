#!/usr/bin/env python3
"""Put a song's Logic stems and its LALAL stems side by side in STEMMERS/compare/<song>/.

    python3 stemmers/make_compare.py "<song folder>" [--root DIR] [--cache DIR]

Reads the Logic stems from the cache (the stems in use) and the LALAL candidate set from STEMMERS/lalal/<song>/.
Writes <stem>.logic13.m4a and <stem>.lalal.m4a for the six stems. Copies only; changes nothing in STEMS/ or the cache.
"""
import argparse, os, shutil, sys

SIX = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other']
HOME = os.path.expanduser('~')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('song')
    ap.add_argument('--root', default=os.path.join(HOME, 'ClaudeDrive', 'simpleStem'))
    ap.add_argument('--cache', default=os.path.join(HOME, '.bt-cache', 'STEMS'))
    a = ap.parse_args()
    song = os.path.basename(a.song.rstrip('/'))
    logic = os.path.join(a.cache, song)
    lalal = os.path.join(a.root, 'STEMMERS', 'lalal', song)
    out = os.path.join(a.root, 'STEMMERS', 'compare', song)
    if not os.path.isfile(os.path.join(lalal, 'stemmer.json')):
        sys.exit('STOPPED: no LALAL candidate set for ' + song + ' (' + lalal + '/stemmer.json is missing)')
    pairs = [(s, os.path.join(logic, s + '.m4a'), os.path.join(lalal, s + '.m4a')) for s in SIX]
    missing = [p for _, l, a2 in pairs for p in (l, a2) if not os.path.isfile(p)]
    if missing:
        sys.exit('STOPPED: missing ' + ', '.join(missing))
    os.makedirs(out, exist_ok=True)
    for s, l, a2 in pairs:
        for src, tag in ((l, 'logic13'), (a2, 'lalal')):
            dst = os.path.join(out, s + '.' + tag + '.m4a')
            if os.path.exists(dst) and os.path.getsize(dst) == os.path.getsize(src):
                print(s + '.' + tag + '.m4a already there')
                continue
            shutil.copy2(src, dst)
            print(s + '.' + tag + '.m4a written')
    print('compare folder: ' + out)


main()
