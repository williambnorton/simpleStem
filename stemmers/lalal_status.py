#!/usr/bin/env python3
"""lalal_status.py: live status page for the library's pass through LALAL.AI.

    python3 stemmers/lalal_status.py [--root ~/ClaudeDrive/simpleStem] [--watch 120] [--out FILE]

Writes STEMMERS/lalal/status.html (self-contained, refreshes itself every 60 s) and status.json beside it.
Every song in STEMS/ gets one state:
  done          STEMMERS/lalal/<song>/stemmer.json and STEMS/<song>/lalal_bank.json both exist.
                Took = span from first to last downloaded file, only for a song whose 20 files all came from one run
                in the app's download folder within 12 hours (sets pieced together from several runs are not timed).
                Time = the song's line in STEMMERS/lalal/library_run.log, else the bank file's mtime.
  ready to file all 20 files downloaded by the app (or staged in _incoming) but not filed yet.
  in process    1 to 19 files in ~/Downloads/Lalal.ai/<song>_SOURCE (or _incoming); time = newest file.
  queued        everything else, in the order lalal_order.py prints.
The page also gives a typical time per song (median of the Took values) and an estimated finish.
Reads only. Spends nothing. --watch N repeats every N seconds (Ctrl-C to stop).
"""
import argparse, datetime, html, json, os, time

RANK = {'InTheCan': 0, 'Rehearse': 1, 'Rehearsal': 2, 'TBD': 3, 'tbd': 3}
NEED = 20
_ready = {}


def readiness(d, s):
    if s not in _ready:
        try:
            _ready[s] = json.load(open(os.path.join(d, 'metadata.json'))).get('readiness') or '-'
        except (OSError, ValueError):
            _ready[s] = '-'
    return _ready[s]


def log_times(root):
    out = {}
    try:
        for line in open(os.path.join(root, 'STEMMERS', 'lalal', 'library_run.log')):
            t = line.split()
            if len(t) < 7:
                continue
            try:
                when = datetime.datetime.strptime(' '.join([t[1], t[2], t[3], t[5]]), '%b %d %H:%M:%S %Y')
            except ValueError:
                continue
            out[t[6]] = when
    except OSError:
        pass
    return out


def folder_state(path):
    try:
        names = [n for n in os.listdir(path) if n.endswith('.m4a')]
    except OSError:
        return 0, None, None
    if not names:
        return 0, None, None
    times = [os.path.getmtime(os.path.join(path, n)) for n in names]
    return len(names), datetime.datetime.fromtimestamp(max(times)), datetime.datetime.fromtimestamp(min(times))


def collect(root):
    stems = os.path.join(root, 'STEMS')
    dl = os.path.join(os.path.expanduser('~'), 'Downloads', 'Lalal.ai')
    inc = os.path.join(root, 'STEMMERS', 'lalal', '_incoming')
    logt = log_times(root)
    rows = []
    for s in sorted(os.listdir(stems)):
        d = os.path.join(stems, s)
        if not os.path.isdir(d):
            continue
        bank = os.path.join(d, 'lalal_bank.json')
        filed = os.path.exists(os.path.join(root, 'STEMMERS', 'lalal', s, 'stemmer.json')) and os.path.exists(bank)
        r = readiness(d, s)
        row = {'song': s, 'readiness': r, 'files': 0, 'when': None, 'state': 'queued', 'where': '', 'took': None, 'first': None}
        best = (0, None, '', None)
        for base, label in ((dl, 'app download folder'), (inc, 'staged in Drive')):
            n, w, o = folder_state(os.path.join(base, s + '_SOURCE'))
            if n > best[0]:
                best = (n, w, label, o)
        row['first'] = best[3]
        if best[0] >= NEED and best[2] == 'app download folder' and (best[1] - best[3]).total_seconds() <= 43200:
            row['took'] = (best[1] - best[3]).total_seconds()
        if filed:
            row['state'] = 'done'
            row['files'] = NEED
            row['when'] = logt.get(s) or datetime.datetime.fromtimestamp(os.path.getmtime(bank))
        else:
            if best[0] >= NEED:
                row.update(state='ready to file', files=best[0], when=best[1], where=best[2])
            elif best[0] > 0:
                row.update(state='in process', files=best[0], when=best[1], where=best[2])
        rows.append(row)
    queued = sorted((RANK.get(x['readiness'], 9), x['song']) for x in rows if x['state'] == 'queued')
    pos = {s: i + 1 for i, (_, s) in enumerate(queued)}
    for x in rows:
        x['position'] = pos.get(x['song'])
    return rows


def dur(sec):
    if sec is None:
        return ''
    m = int(sec // 60)
    return '%dh %02dm' % (m // 60, m % 60) if m >= 60 else '%dm' % m


def estimate(rows, now):
    took = sorted(x['took'] for x in rows if x['took'])
    if not took:
        return None
    med = took[len(took) // 2]
    left = 0.0
    for x in rows:
        if x['state'] == 'in process':
            left += max(0.0, med - (now - x['first']).total_seconds()) if x['first'] else med
        elif x['state'] == 'queued':
            left += med
    return med, left, now + datetime.timedelta(seconds=left), len(took)


def fmt(w):
    return w.strftime('%a %b %d %H:%M') if w else ''


def page(rows, now):
    cnt = {}
    for x in rows:
        cnt[x['state']] = cnt.get(x['state'], 0) + 1
    total = len(rows)
    done = cnt.get('done', 0)

    def tr(x, extra):
        return '<tr class="%s"><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td></tr>' % (
            x['state'].replace(' ', '-'), extra, html.escape(x['song']), html.escape(x['readiness']),
            html.escape(x['state']), ('%d/%d' % (x['files'], NEED)) if x['files'] else '', dur(x['took']),
            html.escape((fmt(x['when']) + ' ' + x['where']).strip()))
    live = [x for x in rows if x['state'] in ('in process', 'ready to file')]
    done_rows = sorted((x for x in rows if x['state'] == 'done'), key=lambda x: x['when'], reverse=True)
    q = sorted((x for x in rows if x['state'] == 'queued'), key=lambda x: x['position'])
    head = '<tr><th>#</th><th>Song</th><th>Grade</th><th>State</th><th>Files</th><th>Took</th><th>Time</th></tr>'
    body = ['<h2>In process (%d)</h2>' % len(live),
            ('<table>' + head + ''.join(tr(x, '') for x in live) + '</table>') if live else '<p>Nothing in process.</p>',
            '<h2>Queued (%d), next first</h2>' % len(q), '<table>' + head + ''.join(tr(x, x['position']) for x in q) + '</table>',
            '<h2>Complete (%d), newest first</h2>' % len(done_rows), '<table>' + head + ''.join(tr(x, '') for x in done_rows) + '</table>']
    pct = 100.0 * done / total if total else 0
    est = estimate(rows, now)
    etatxt = ('Typical song took %s (from %d songs with timing). At that pace, about %s left, finishing around %s.' % (
        dur(est[0]), est[3], dur(est[1]), est[2].strftime('%a %b %d %H:%M'))) if est else 'No timing data yet: a song needs all 20 files in a download folder to time it.'
    css = ('body{font:14px -apple-system,sans-serif;background:#15171a;color:#ddd;margin:20px}h1{font-size:20px}h2{font-size:16px;margin-top:26px}'
           'table{border-collapse:collapse;width:100%}td,th{padding:3px 8px;text-align:left;border-bottom:1px solid #2a2d31}th{color:#999}'
           '.done td:nth-child(4){color:#6c6}.in-process td{color:#fc6}.ready-to-file td{color:#6cf}.bar{background:#2a2d31;height:10px;width:100%}'
           '.bar div{background:#6c6;height:10px;width:' + ('%.1f' % pct) + '%}')
    return ('<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>LALAL library run</title><style>'
            + css + '</style></head><body><h1>LALAL library run</h1><p>Updated ' + now.strftime('%a %b %d %H:%M:%S')
            + '. %d songs: %d done, %d ready to file, %d in process, %d queued.</p><p>%s</p><div class="bar"><div></div></div>' % (
                total, done, cnt.get('ready to file', 0), cnt.get('in process', 0), cnt.get('queued', 0), html.escape(etatxt))
            + ''.join(body) + '</body></html>')


def once(root, out):
    rows = collect(root)
    now = datetime.datetime.now()
    open(out, 'w').write(page(rows, now))
    js = [dict(x, when=x['when'].isoformat() if x['when'] else None, first=x['first'].isoformat() if x['first'] else None) for x in rows]
    open(os.path.splitext(out)[0] + '.json', 'w').write(json.dumps({'updated': now.isoformat(), 'songs': js}, indent=1))
    c = {}
    for x in rows:
        c[x['state']] = c.get(x['state'], 0) + 1
    print('%s lalal_status.py %s' % (now.strftime('%a %b %d %H:%M:%S'), ', '.join('%s %d' % kv for kv in sorted(c.items()))), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.path.join(os.path.expanduser('~'), 'ClaudeDrive', 'simpleStem'))
    ap.add_argument('--out')
    ap.add_argument('--watch', type=int, default=0)
    a = ap.parse_args()
    out = a.out or os.path.join(a.root, 'STEMMERS', 'lalal', 'status.html')
    while True:
        once(a.root, out)
        if not a.watch:
            break
        time.sleep(a.watch)


if __name__ == '__main__':
    main()
