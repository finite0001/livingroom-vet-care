"""Prepare the explicitly historical 206-migration regression worktree in CI.

Current application acceptance runs separately against all 208 migrations.
The historical application is pinned to the approved PR312 commit as well;
current controlled-write adapters require the new backend and cannot be
relabelled as compatible with an intentionally historical206 installation.
No historical proof is relabelled as current acceptance.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import prefix_view as prefix


def normalize_appointment_test_dates(root, target):
    test = Path("supabase/tests/appointment_catalog.test.sql")
    source = prefix.regular(target / test)
    if prefix.digest(source) != "4d3ddd5fe5261d6c57327d2fb8f2726fb2d203477cb276bc3e287285c52c92c5":
        raise ValueError("Expected exact historical appointment catalog test source")
    source = source.decode()
    text, json_count = re.subn(r"'\"2026-12-0([1-8])T16:00:00Z\"'", r"to_jsonb(pg_temp.catalog_test_time(\1))", source)
    text, direct_count = re.subn(r"'2026-12-0([1-8])T16:00:00Z'", r"pg_temp.catalog_test_time(\1)", text)
    helper = """select no_plan();
create function pg_temp.catalog_test_time(day_offset integer) returns timestamptz language sql stable as $$
  select (date_trunc('day', now() at time zone 'UTC') + interval '7 days 16 hours'
    + day_offset * interval '1 day') at time zone 'UTC'
$$;"""
    if json_count != 3 or direct_count != 14 or text.count("select no_plan();") != 1:
        raise ValueError("Unexpected historical appointment date fixture")
    text = text.replace("select no_plan();", helper, 1).encode()
    if text != prefix.regular(root / test):
        raise ValueError("The current appointment catalog test differs beyond its fixture dates")
    (target / test).write_bytes(text)


def main():
    root = prefix.ROOT
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise ValueError("This fixed historical worktree entry point is CI-only")
    if Path(os.environ["GITHUB_WORKSPACE"]).resolve() != root:
        raise ValueError("Exact checked-out CI workspace required")
    parent = root.parent
    if parent.is_symlink() or not parent.is_dir():
        raise ValueError("Real existing runner workspace parent required")
    target = parent / "lrv-canonical206-regression"
    if target.exists() or target.is_symlink():
        raise ValueError("Fresh historical worktree required")
    pins = prefix.canonical206(root)
    forward = json.loads(prefix.regular(root / "scripts/narcotics-log/release-candidate.json"))["migrations"]
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    historical_head = "217a8e97bb32bdaafc555b16a196450a57a5d1bd"
    available = subprocess.run(["git", "cat-file", "-e", historical_head + "^{commit}"], cwd=root, capture_output=True, timeout=10)
    if available.returncode:
        subprocess.run(["git", "fetch", "--no-tags", "--depth=1", "origin", historical_head], cwd=root, check=True, timeout=60)
    subprocess.run(["git", "worktree", "add", "--detach", str(target), historical_head], cwd=root, check=True, timeout=60)
    for name in prefix.FORWARD:
        path = root / "supabase/migrations" / name
        raw = prefix.regular(path)
        if forward[name] != {"bytes": len(raw), "sha256": prefix.digest(raw)}:
            raise ValueError("Only the exact two admitted forward files may be excluded")
        if (target / "supabase/migrations" / name).exists():
            raise ValueError("Pinned historical application unexpectedly contains a forward migration")
    prefix.verify_sources(root, pins)
    prefix.verify_sources(target, pins)
    code = ("import sys;from pathlib import Path;p=Path(sys.argv[1]);"
            "sys.path.insert(0,str(p/'" + prefix.CANDIDATE + "'));"
            "from canonical_review_prefix import admit_canonical206;"
            "r=admit_canonical206(p/'" + prefix.CANDIDATE + "',sorted((p/'supabase/migrations').glob('*.sql')));"
            "assert r['binding206']['canonical_migration_count']==206")
    subprocess.run([sys.executable, "-I", "-B", "-c", code, str(target)], cwd=target, check=True, timeout=60)
    normalize_appointment_test_dates(root, target)
    print(json.dumps({"current_candidate_commit": head, "historical_application_commit": historical_head, "historical_prefix_only": 206,
                      "current208_acceptance": False, "verified_original_migrations": len(pins),
                      "appointment_test_dates_relative_to_run": True}))


if __name__ == "__main__":
    main()
