#!/usr/bin/env python3
"""Age-based cleanup for DBackup v5.1 full PostgreSQL backups, using rclone.

Only reads metadata during preview. Deletion requires --apply; Drive uses Trash.
"""
import argparse
import json
import re
import subprocess
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone


def eligible(meta, job_id, cutoff):
    if not isinstance(meta, dict):
        return False
    if (meta.get('jobId') != job_id or meta.get('sourceType') != 'postgres'
            or meta.get('backupType') != 'full' or meta.get('chain') is not None
            or meta.get('locked') is not False):
        return False
    try:
        timestamp = datetime.fromisoformat(meta['timestamp'].replace('Z', '+00:00'))
        return timestamp.tzinfo is not None and timestamp < cutoff
    except (KeyError, ValueError, TypeError, AttributeError):
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target', required=True, help='rclone remote:path, scoped to the job folder')
    parser.add_argument('--config', required=True, help='Absolute rclone.conf path')
    parser.add_argument('--job-id', required=True)
    parser.add_argument('--prefix', required=True)
    parser.add_argument('--days', type=int, default=7)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not 1 <= args.days <= 3650 or not re.fullmatch(r'[A-Za-z0-9_-]+', args.prefix):
        parser.error('Use positive days (1..3650) and a simple filename prefix.')
    if not re.match(r'^[A-Za-z0-9_-]+:', args.target) or not args.config.startswith('/'):
        parser.error('Use remote:path and an absolute --config path.')

    def run(*arguments):
        result = subprocess.run(['rclone', '--config', args.config, *arguments],
                                capture_output=True, text=True, timeout=300)
        if result.returncode:
            raise RuntimeError('rclone failed during ' + arguments[0] + '; check access and connectivity.')
        return result.stdout

    def remote(name):
        return args.target.rstrip('/') + ('' if args.target.endswith(':') else '/') + name

    listing = json.loads(run('lsjson', args.target, '--files-only', '--max-depth', '1'))
    counts = Counter(item['Path'] for item in listing)
    if any(count > 1 for count in counts.values()):
        raise RuntimeError('Duplicate filenames found; resolve them before cleanup.')
    files = {item['Path']: item for item in listing}
    cutoff = datetime.now(timezone.utc) - timedelta(days=args.days)
    plans = []
    for name, info in files.items():
        if '/' in name or not name.startswith(args.prefix) or not name.endswith('.meta.json'):
            continue
        base = name[:-len('.meta.json')]
        if not re.search(r'\.tar(?:\.gz)?(?:\.enc)?$', base) or base not in files:
            continue
        if not 0 <= info.get('Size', -1) <= 1048576:
            raise RuntimeError('Unexpected metadata size: ' + name)
        meta = json.loads(run('cat', remote(name)))
        if eligible(meta, args.job_id, cutoff):
            group = [base] + ([base + '.index'] if base + '.index' in files else []) + [name]
            plans.append((base, name, meta, group))
    if len(plans) > 30:
        raise RuntimeError('More than 30 candidate backups; review and adjust the limit after preview.')
    print(json.dumps({'dryRun': not args.apply, 'cutoff': cutoff.isoformat(), 'backups': len(plans)}))
    if args.apply:
        for _, name, previous, _ in plans:
            if json.loads(run('cat', remote(name))) != previous:
                raise RuntimeError('Metadata changed; retry after the backup job finishes.')
    for base, _, _, group in plans:
        print(('TRASH ' if args.apply else 'WOULD_TRASH ') + base)
        if args.apply:
            for name in group:
                run('deletefile', remote(name), '--drive-use-trash=true')


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as error:
        print('Cleanup failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
