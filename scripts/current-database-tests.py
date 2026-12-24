#!/usr/bin/env python3
"""Run the pgTAP tests against a fresh local database with every migration applied.

ci.yml runs `supabase test db` on a retained older schema, so tests for newer
migrations never run there. This builds a disposable local copy under its own
project name, runs every test except the listed known failures, and removes it.
Synthetic local data only; nothing hosted is contacted.
"""
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'supabase'
KNOWN = SOURCE / 'tests/current-database-known-failures.txt'
PROJECT = 'lrv-current-database-tests'
PROVE_IMAGE = 'public.ecr.aws/supabase/pg_prove:3.36'
CONTAINER = PROJECT + '-prove'


def select_tests():
    known = {line.strip() for line in KNOWN.read_text().splitlines() if line.strip() and not line.startswith('#')}
    present = {path.name for path in (SOURCE / 'tests').glob('*.sql')}
    if known - present:
        raise SystemExit('Known-failure list names missing tests: ' + ', '.join(sorted(known - present)))
    return sorted(present - known), known


def local_project(folder):
    target = folder / 'supabase'
    target.mkdir()
    config, replaced = re.subn(r'(?m)^project_id\s*=.*$', f'project_id = "{PROJECT}"', (SOURCE / 'config.toml').read_text(), count=1)
    if replaced != 1 or re.search(r'(?m)^\[db\]', config):
        raise SystemExit('Review config.toml before running these tests')
    config += '\n[db]\nport = 57622\nshadow_port = 57620\nmajor_version = 17\n'
    (target / 'config.toml').write_text(config)
    shutil.copytree(SOURCE / 'migrations', target / 'migrations')


def main():
    selected, known = select_tests()
    environment = {key: value for key, value in os.environ.items() if not key.startswith('SUPABASE_')}
    with tempfile.TemporaryDirectory(prefix='lrv-current-db-') as name:
        folder = pathlib.Path(name)
        local_project(folder)
        try:
            subprocess.run(['supabase', 'db', 'start'], cwd=folder, env=environment, check=True, timeout=900)
            subprocess.run(['docker', 'create', '--name', CONTAINER, '--network', f'container:supabase_db_{PROJECT}',
                            '-e', 'PGPASSWORD=postgres', PROVE_IMAGE, 'pg_prove', '-h', '127.0.0.1', '-U', 'postgres',
                            '-d', 'postgres', *('/tests/' + test for test in selected)],
                           check=True, stdout=subprocess.DEVNULL, timeout=300)
            subprocess.run(['docker', 'cp', str(SOURCE / 'tests'), CONTAINER + ':/tests'], check=True, stdout=subprocess.DEVNULL, timeout=60)
            result = subprocess.run(['docker', 'start', '-a', CONTAINER], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=600)
        finally:
            subprocess.run(['docker', 'rm', '-f', CONTAINER], capture_output=True)
            subprocess.run(['supabase', 'stop', '--no-backup'], cwd=folder, env=environment, capture_output=True)
    print(result.stdout)
    # pg_prove can report "no tests" without a failure, so require the full count.
    ran = re.search(r'(?m)^Files=(\d+),', result.stdout)
    if result.returncode or not ran or int(ran[1]) != len(selected):
        raise SystemExit('Current database tests failed')
    print(f'{len(selected)} test files passed; {len(known)} known failures skipped.')


if __name__ == '__main__':
    sys.exit(main())
