#!/usr/bin/env python3
"""lalal_order.py — the order in which the library is taken through LALAL.AI (Bill 2026-12-11: the song list first).

    python3 stemmers/lalal_order.py [--root ~/ClaudeDrive/simpleStem] [--all]

Prints one song folder per line, the next song to do first:
  1. songs with a readiness grade, in the order InTheCan, Rehearse, Rehearsal, TBD/tbd (the band's song list),
  2. then every other song, A to Z.
A song is DONE, and left out, when STEMMERS/lalal/<song>/stemmer.json exists and STEMS/<song>/lalal_bank.json exists
(its set is filed and its extras sit beside its stems). --all keeps the done songs in the list too.
Spends nothing; reads metadata.json (readiness) in each STEMS/<song>/.
"""
import argparse, json, os

RANK = {'InTheCan': 0, 'Rehearse': 1, 'Rehearsal': 2, 'TBD': 3, 'tbd': 3}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.path.join(os.path.expanduser('~'), 'ClaudeDrive', 'simpleStem'))
    ap.add_argument('--all', action='store_true')
    a = ap.parse_args()
    stems = os.path.join(a.root, 'STEMS')
    rows = []
    for s in sorted(os.listdir(stems)):
        d = os.path.join(stems, s)
        if not os.path.isdir(d):
            continue
        try:
            r = json.load(open(os.path.join(d, 'metadata.json'))).get('readiness')
        except (OSError, ValueError):
            r = None
        done = os.path.exists(os.path.join(a.root, 'STEMMERS', 'lalal', s, 'stemmer.json')) and os.path.exists(os.path.join(d, 'lalal_bank.json'))
        if done and not a.all:
            continue
        rows.append((RANK.get(r, 9), s, r or '-', 'done' if done else ''))
    for _, s, r, d in sorted(rows):
        print(s + ('   [' + r + (', done' if d else '') + ']' if r != '-' or d else ''))


if __name__ == '__main__':
    main()
