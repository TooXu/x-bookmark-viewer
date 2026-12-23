#!/usr/bin/env python3
"""
Verify that local bookmark storage matches the X account, independently of the
fieldtheory-cli sync summary.

Walks the remote Bookmarks GraphQL timeline and diffs the tweet-id set against
~/.fieldtheory/bookmarks/bookmarks.db.

Usage:
  python3 verify_sync_coverage.py                 # walk up to 100 pages
  python3 verify_sync_coverage.py --max-pages 20
  python3 verify_sync_coverage.py --proxy http://127.0.0.1:7898

Output:
  remote-only ids (on the account, missing locally)
  local-only ids  (stored locally, not on the account)
  a JSON report at /tmp/x_bookmarks_coverage.json
"""

import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from urllib.parse import urlencode

CLI_SRC = os.path.expanduser('~/fieldtheory-cli/src/graphql-bookmarks.ts')
CLI_DIST = os.path.expanduser('~/fieldtheory-cli/dist/graphql-bookmarks.js')
DB_PATH = os.path.expanduser('~/.fieldtheory/bookmarks/bookmarks.db')
BEARER_PATH = '/tmp/_bearer.txt'


def load_cli_source():
    # Prefer the compiled dist: it is plain JS, so the features literal can be
    # eval'd verbatim. The .ts source may carry TS-only syntax.
    for path in (CLI_DIST, CLI_SRC):
        if os.path.exists(path):
            with open(path, encoding='utf-8', errors='replace') as fh:
                return fh.read(), path
    raise RuntimeError('fieldtheory-cli source not found at %s or %s' % (CLI_SRC, CLI_DIST))


def extract_bearer(source):
    match = re.search(r"X_PUBLIC_BEARER\s*=\s*'([^']+)'", source)
    if not match:
        raise RuntimeError('X_PUBLIC_BEARER not found in CLI source')
    bearer = match.group(1)
    with open(BEARER_PATH, 'w') as fh:
        fh.write(bearer)
    return bearer


def extract_features(source):
    """Pull the GRAPHQL_FEATURES literal out and serialize it via node.

    The literal is a JS object literal (unquoted keys, trailing commas), so
    JSON.parse fails on it — eval it in node and re-emit as JSON.
    """
    match = re.search(r'GRAPHQL_FEATURES\s*=\s*(\{[\s\S]*?\n\})', source)
    if not match:
        raise RuntimeError('GRAPHQL_FEATURES literal not found in CLI source')
    literal = match.group(1)
    tmp = '/tmp/_graphql_features.js'
    with open(tmp, 'w') as fh:
        fh.write(literal)
    node = (
        "const fs=require('fs');"
        "const t=fs.readFileSync(process.argv[1],'utf8');"
        "const o=eval('('+t+')');"
        "process.stdout.write(JSON.stringify(o));"
    )
    result = subprocess.run(['node', '-e', node, tmp], capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError('node could not serialize GRAPHQL_FEATURES: %s' % result.stderr[:200])
    return json.loads(result.stdout)


def extract_const(source, name):
    match = re.search(name + r"\s*=\s*'([^']+)'", source)
    if not match:
        raise RuntimeError('%s not found in CLI source' % name)
    return match.group(1)


def fetch_page(query_id, operation, variables, features, bearer, ct0, auth, proxy, attempt=0):
    params = urlencode({
        'variables': json.dumps(variables),
        'features': json.dumps(features),
    })
    url = 'https://x.com/i/api/graphql/%s/%s?%s' % (query_id, operation, params)
    cmd = ['curl', '-s', '--max-time', '25']
    if proxy:
        cmd += ['--proxy', proxy]
    cmd += [
        '-H', 'authorization: Bearer ' + bearer,
        '-H', 'x-csrf-token: ' + ct0,
        '-H', 'x-twitter-auth-type: OAuth2Session',
        '-H', 'x-twitter-active-user: yes',
        '-H', 'content-type: application/json',
        '-H', 'user-agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) '
              'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
        '-H', 'cookie: ct0=%s; auth_token=%s' % (ct0, auth),
    ]
    cmd.append(url)
    raw = subprocess.run(cmd, capture_output=True, text=True).stdout
    payload = None
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        pass
    # An empty body or an error envelope means rate limiting / a transient
    # proxy hiccup, NOT "the account has no bookmarks". Retry with backoff and
    # abort the whole walk if it never recovers: a truncated walk looks like a
    # real coverage gap and yields false remote-only ids.
    broken = payload is None or (
        payload.get('errors') and not (payload.get('data') or {}).get('bookmark_timeline_v2')
    )
    if broken:
        detail = ('non-JSON body (%d bytes)' % len(raw)) if payload is None \
            else json.dumps(payload['errors'])[:200]
        if attempt >= 4:
            raise RuntimeError(
                'GraphQL walk aborted after %d retries: %s — do NOT trust a partial '
                'diff; wait and re-run the whole check.' % (attempt, detail))
        time.sleep(5 * (attempt + 1))
        return fetch_page(query_id, operation, variables, features, bearer,
                          ct0, auth, proxy, attempt + 1)
    return payload


def parse_page(payload):
    """Return (tweet_ids, next_cursor). Instructions live under .timeline."""
    if payload.get('errors'):
        raise RuntimeError('GraphQL error: %s' % json.dumps(payload['errors'])[:300])
    container = (payload.get('data') or {}).get('bookmark_timeline_v2') or {}
    timeline = container.get('timeline') or {}
    instructions = timeline.get('instructions') or []
    ids = []
    next_cursor = None
    for instruction in instructions:
        if instruction.get('type') == 'TimelineTerminateTimeline':
            return ids, None
        if instruction.get('type') != 'TimelineAddEntries':
            continue
        for entry in instruction.get('entries') or []:
            result = ((entry.get('content') or {}).get('itemContent') or {}) \
                       .get('tweet_results', {}).get('result') or {}
            tweet_id = result.get('rest_id') or (result.get('legacy') or {}).get('id_str')
            if tweet_id:
                ids.append(tweet_id)
            entry_id = entry.get('entryId') or ''
            if entry_id.startswith('cursor-bottom'):
                next_cursor = (entry.get('content') or {}).get('value')
    return ids, next_cursor


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--max-pages', type=int, default=100)
    parser.add_argument('--proxy', default='http://127.0.0.1:7898')
    args = parser.parse_args()

    if not os.path.exists('/tmp/x_cookies.txt'):
        sys.exit('Missing /tmp/x_cookies.txt — extract cookies first.')
    with open('/tmp/x_cookies.txt') as fh:
        ct0, auth = fh.read().split('\n')[:2]

    source, source_path = load_cli_source()
    bearer = extract_bearer(source)
    features = extract_features(source)
    query_id = extract_const(source, 'BOOKMARKS_QUERY_ID')
    operation = extract_const(source, 'BOOKMARKS_OPERATION')
    print('CLI source: %s' % source_path)
    print('operation: %s' % operation)

    remote_ids = []
    cursor = None
    seen_cursors = set()
    for page in range(args.max_pages):
        variables = {'count': 20}
        if cursor:
            variables['cursor'] = cursor
        payload = fetch_page(query_id, operation, variables, features, bearer, ct0, auth, args.proxy)
        ids, next_cursor = parse_page(payload)
        remote_ids.extend(ids)
        if page % 10 == 0:
            print('page %d: %d ids collected' % (page, len(remote_ids)))
        if not next_cursor:
            break
        # The timeline can hand back a cursor that yields no new ids; stop
        # instead of burning the remaining page budget on the same window.
        if next_cursor in seen_cursors:
            print('cursor repeated at page %d — stopping' % page)
            break
        seen_cursors.add(next_cursor)
        cursor = next_cursor

    remote_set = set(remote_ids)

    conn = sqlite3.connect(DB_PATH)
    local_set = {row[0] for row in conn.execute('SELECT tweet_id FROM bookmarks')}
    conn.close()

    remote_only = sorted(remote_set - local_set)
    local_only = sorted(local_set - remote_set)

    print('\n=== coverage ===')
    print('remote unique ids : %d' % len(remote_set))
    print('local unique ids  : %d' % len(local_set))
    print('remote-only (missing locally): %d' % len(remote_only))
    for tweet_id in remote_only[:20]:
        print('   MISSING: %s' % tweet_id)
    print('local-only (not on account)   : %d' % len(local_only))
    for tweet_id in local_only[:10]:
        print('   LOCAL-ONLY: %s' % tweet_id)

    with open('/tmp/x_bookmarks_coverage.json', 'w') as fh:
        json.dump({
            'remote_unique': len(remote_set),
            'local_unique': len(local_set),
            'remote_only': remote_only,
            'local_only': local_only,
        }, fh, indent=2)
    print('\nreport: /tmp/x_bookmarks_coverage.json')


if __name__ == '__main__':
    main()
