"""Run unchanged historical proofs in an explicitly verified 206-file source view.

This preserves the historical admission boundary. It grants no acceptance to
the subsequent narcotics migrations or to the current application.
"""
from contextlib import contextmanager
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import stat
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CANDIDATE = "tests/controlled-drugs/engine/candidate"
PIN_SHA = "4755a1f1c53008003a11e94ada3963ae416f6c81f163ec43ed2ffea21d6d2f78"
TAIL = {
    "20261020151157_controlled_stock_private_engine.sql":
        "9977696d3d6271cbbfe1dee3767dd71b8512d55bcec0c0d65d108745726252b3",
    "20261022010000_controlled_secondary_review_private.sql":
        "de8e0f4c0d2100b47a490dbd9b8e65c957fa49d003d447cb1af6f37aa8a75bfc",
}
FORWARD = (
    "20261027223535_controlled_record_review_workflows.sql",
    "20261027223544_narcotics_count_and_stock_workflows.sql",
)
BETA_MIGRATION = "20261106170000_atomic_time_clock_corrections.sql"
BETA_MANIFEST = "scripts/narcotics-log/beta-migration210.json"
BETA_FOLLOWUP_MIGRATION = "20261106173000_terminal_appointment_clinician.sql"
BETA_FOLLOWUP_MANIFEST = "scripts/narcotics-log/beta-migration211.json"
CATALOG_MIGRATION = "20261110181205_susan_inventory_catalog_setup.sql"
CATALOG_MANIFEST = "scripts/narcotics-log/catalog-migration212.json"
APPOINTMENT_RESTOCK_MIGRATION = "20261110203352_appointment_links_restock_alerts.sql"
APPOINTMENT_RESTOCK_MANIFEST = "scripts/narcotics-log/appointment-restock-migration213.json"
NONRETRYABLE_CONFLICTS_MIGRATION = "20261112210000_nonretryable_visit_restock_conflicts.sql"
NONRETRYABLE_CONFLICTS_MANIFEST = "scripts/narcotics-log/nonretryable-conflicts-migration214.json"
PROCEDURES_MIGRATION = "20261209000000_procedures_catalog.sql"
PROCEDURES_MANIFEST = "scripts/narcotics-log/procedures-catalog-migration215.json"
APPOINTMENT_PROCEDURES_MIGRATION = "20261211000000_appointment_planned_procedures.sql"
APPOINTMENT_PROCEDURES_MANIFEST = "scripts/narcotics-log/appointment-procedures-migration216.json"
ENCOUNTER_APPOINTMENT_PLAN_MIGRATION = "20261211010000_encounter_appointment_plan.sql"
ENCOUNTER_APPOINTMENT_PLAN_MANIFEST = "scripts/narcotics-log/encounter-appointment-plan-migration217.json"
LAB_ORDER_PROCEDURE_PROVENANCE_MIGRATION = "20261211020000_lab_order_procedure_provenance.sql"
LAB_ORDER_PROCEDURE_PROVENANCE_MANIFEST = "scripts/narcotics-log/lab-order-procedure-provenance-migration218.json"
PROCEDURE_STEPS = {
    219: "20261212200503_procedure_services_and_reminders.sql",
    220: "20261212200506_procedure_billing.sql",
    221: "20261212200510_procedure_authorizations.sql",
    222: "20261212200514_procedure_communications.sql",
    223: "20261212201937_procedure_visit_review.sql",
    224: "20261212223200_payment_collection_preview.sql",
    225: "20261213034735_procedure_form_library.sql",
    226: "20261213150000_external_pharmacy_routing.sql",
    227: "20261213160000_prescription_report.sql",
    228: "20261213170000_prescription_seals.sql",
}
WORKFORCE_STEPS = {
    229: "20261223100000_workforce_time_and_leave.sql",
    230: "20261223100100_workforce_people.sql",
    231: "20261224100000_scheduling_safety.sql",
    232: "20261224150000_recorded_payments.sql",
    233: "20261224160000_clinic_settings.sql",
    234: "20261224165000_clinic_day_fixes.sql",
    235: "20261224166000_security_fixes.sql",
    236: "20261224167000_message_recovery.sql",
    237: "20261224168000_records_release_signoff.sql",
    238: "20261224169000_role_limits.sql",
    239: "20261226230000_record_care_and_alerts.sql",
    240: "20261227180000_payroll_time_rules.sql",
    241: "20261227180100_payroll_sick_leave.sql",
    242: "20261227180200_pto_accrual.sql",
    243: "20261227180300_payroll_handoff.sql",
    244: "20261227180400_payroll_codes.sql",
    245: "20261227180500_employer_tax_settings.sql",
    246: "20261227180600_employee_tax_profiles.sql",
    247: "20261227180700_sensitive_store.sql",
    248: "20261227180800_approval_lock.sql",
    249: "20261227180900_paystubs_liabilities.sql",
    250: "20261227181000_deposits_filings.sql",
    251: "20261227181100_audit_chain.sql",
    252: "20261227181200_auditor_access.sql",
    253: "20261227181300_special_runs.sql",
    254: "20261227181400_payment_records.sql",
    255: "20261227181500_people_setup.sql",
    256: "20261227181600_payment_setup.sql",
    257: "20261227181700_filing_accounting.sql",
    258: "20261227181800_tax_year_readiness.sql",
    259: "20261227181900_older_reads_two_step.sql",
}
SUCCESSOR_STEPS = {**PROCEDURE_STEPS, **WORKFORCE_STEPS}
CURRENT_COUNT = max(SUCCESSOR_STEPS)
PROGRAMS = {
    "artifacts": (
        ("release_assembly.py", "--check"),
        ("cli_migration_body.py", "--check"),
        ("secondary_review_release.py", "--check"),
        ("secondary_review_cli_body.py", "--check"),
    ),
    "secondary-cli": (("run-secondary-review-cli-atomicity.py", "--run-synthetic-local", "--acceptance"),),
    "ordinary": (("run-local.py", "--run-synthetic-local", "--use-canonical-migration", "--include-sql-regression", "--include-correction-capacity", "--include-correction-restore"),),
    "native": (("run-native-history.py", "--run-synthetic-local", "--use-canonical-migration"),),
    "cli": (("run-cli-atomicity.py", "--run-synthetic-local"),),
    "secondary-admission": (("probe-secondary-review.py", "--run-synthetic-local", "--gate-a"),),
    "secondary-protocol": (("probe-secondary-review-protocol.py", "--run-synthetic-local", "--acceptance"),),
}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def regular(path, cap=64 * 1024 * 1024):
    path = Path(path)
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError("Absolute bounded source path required")
    for item in (path, *path.parents):
        if stat.S_ISLNK(item.lstat().st_mode):
            raise ValueError("Symlinked source refused")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > cap:
            raise ValueError("Bounded regular source required")
        raw = stream.read(cap + 1)
    if len(raw) > cap:
        raise ValueError("Source byte cap exceeded")
    return raw


def beta210(root):
    """Admit a separately framed successor, without granting it runtime acceptance."""
    return _beta_manifest(root, BETA_MANIFEST, BETA_MIGRATION, 210, "beta-atomic-time-clock-cli210-source-v1")


def beta211(root):
    return _beta_manifest(root, BETA_FOLLOWUP_MANIFEST, BETA_FOLLOWUP_MIGRATION, 211,
                          "beta-terminal-appointment-cli211-source-v1")


def catalog212(root):
    return _beta_manifest(root, CATALOG_MANIFEST, CATALOG_MIGRATION, 212,
                          "catalog-drafts-cli212-source-v1")


def appointment_restock213(root):
    return _beta_manifest(root, APPOINTMENT_RESTOCK_MANIFEST, APPOINTMENT_RESTOCK_MIGRATION, 213,
                          "appointment-restock-cli213-source-v1")


def nonretryable_conflicts214(root):
    return _beta_manifest(root, NONRETRYABLE_CONFLICTS_MANIFEST, NONRETRYABLE_CONFLICTS_MIGRATION, 214,
                          "nonretryable-conflicts-cli214-source-v1")


def procedures215(root):
    return _beta_manifest(root, PROCEDURES_MANIFEST, PROCEDURES_MIGRATION, 215,
                          "procedures-catalog-cli215-source-v1")


def appointment_procedures216(root):
    return _beta_manifest(root, APPOINTMENT_PROCEDURES_MANIFEST, APPOINTMENT_PROCEDURES_MIGRATION, 216,
                          "appointment-procedures-cli216-source-v1")


def encounter_appointment_plan217(root):
    return _beta_manifest(root, ENCOUNTER_APPOINTMENT_PLAN_MANIFEST, ENCOUNTER_APPOINTMENT_PLAN_MIGRATION, 217,
                          "encounter-appointment-plan-cli217-source-v1")


def lab_order_procedure_provenance218(root):
    return _beta_manifest(root, LAB_ORDER_PROCEDURE_PROVENANCE_MANIFEST, LAB_ORDER_PROCEDURE_PROVENANCE_MIGRATION, 218,
                          "lab-order-procedure-provenance-cli218-source-v1")


def successor_manifest(root, count):
    migration = SUCCESSOR_STEPS[count]
    slug = migration[15:-4].replace("_", "-")
    return _beta_manifest(root, f"scripts/narcotics-log/{slug}-migration{count}.json",
                          migration, count, f"{slug}-cli{count}-source-v1")


def _beta_manifest(root, manifest_path, migration, count, kind):
    root = Path(root)
    manifest = json.loads(regular(root / manifest_path))
    if (set(manifest) != {"kind", "cli_version", "prefix_migration_count", "migration_count",
                          "migration", "framing", "database_operations"}
            or manifest.get("kind") != kind
            or manifest.get("cli_version") != "2.118.0"
            or manifest.get("prefix_migration_count") != count - 1
            or manifest.get("migration_count") != count
            or manifest.get("migration") != migration
            or manifest.get("database_operations") != 0):
        raise ValueError("Exact separately framed beta successor manifest required")
    body = regular(root / "supabase/migrations" / migration)
    framing = manifest["framing"]
    required = {"bytes", "sha256", "statement_count", "compact_array_sha256",
                "postgres_array_sha256", "postgres_array_bytes", "statement_sha256s"}
    if (set(framing) != required or framing["bytes"] != len(body)
            or framing["sha256"] != digest(body)
            or type(framing["statement_count"]) is not int
            or not 0 < framing["statement_count"] <= 5000
            or len(framing["statement_sha256s"]) != framing["statement_count"]
            or type(framing["postgres_array_bytes"]) is not int
            or framing["postgres_array_bytes"] < 2
            or any(type(value) is not str or re.fullmatch("[0-9a-f]{64}", value) is None
                   for value in [framing["compact_array_sha256"], framing["postgres_array_sha256"],
                                 *framing["statement_sha256s"]])):
        raise ValueError("Beta successor source differs from its declared official framing")
    return manifest


def canonical206(root):
    root = Path(root)
    raw = regular(root / CANDIDATE / "release-expected-204.json")
    if digest(raw) != PIN_SHA:
        raise ValueError("Frozen original migration pin changed")
    expected = json.loads(raw)["canonical_migration_hashes"]
    if len(expected) != 204 or set(expected) & set(TAIL):
        raise ValueError("Exact independent 204-file pin required")
    expected = {**expected, **TAIL}
    directory = root / "supabase/migrations"
    actual = sorted(path.name for path in directory.glob("*.sql"))
    if actual not in (sorted(expected), sorted([*expected, *FORWARD])):
        manifest=json.loads(regular(root / "scripts/narcotics-log/operational-release.json"))
        name=manifest.get("migration")
        if manifest.get("kind")!="narcotics-operational-cli209-source-v1"or manifest.get("cli_version")!="2.118.0"or manifest.get("prefix_migration_count")!=208 or manifest.get("migration_count")!=209 or manifest.get("database_operations")!=0:
            raise ValueError("Exact separately framed209 manifest required")
        if name!="20261028170038_narcotics_register_exports_and_recovery.sql":
            raise ValueError("Exact operational209 migration required")
        if actual != sorted([*expected, *FORWARD, name]):
            beta_inventory = [*expected, *FORWARD, name, BETA_MIGRATION]
            successors = (BETA_FOLLOWUP_MIGRATION, CATALOG_MIGRATION, APPOINTMENT_RESTOCK_MIGRATION,
                          NONRETRYABLE_CONFLICTS_MIGRATION, PROCEDURES_MIGRATION, APPOINTMENT_PROCEDURES_MIGRATION,
                          ENCOUNTER_APPOINTMENT_PLAN_MIGRATION, LAB_ORDER_PROCEDURE_PROVENANCE_MIGRATION,
                          *SUCCESSOR_STEPS.values())
            # A later file never licenses a gap or any unlisted successor.
            if actual not in [sorted([*beta_inventory, *successors[:n]]) for n in range(len(successors) + 1)]:
                raise ValueError("Only complete206, named208, pinned209 and exact pinned successors through "
                                 + str(CURRENT_COUNT) + " are admitted")
            beta210(root)
            if BETA_FOLLOWUP_MIGRATION in actual:
                beta211(root)
            if CATALOG_MIGRATION in actual:
                catalog212(root)
            if APPOINTMENT_RESTOCK_MIGRATION in actual:
                appointment_restock213(root)
            if NONRETRYABLE_CONFLICTS_MIGRATION in actual:
                nonretryable_conflicts214(root)
            if PROCEDURES_MIGRATION in actual:
                procedures215(root)
            if APPOINTMENT_PROCEDURES_MIGRATION in actual:
                appointment_procedures216(root)
            if ENCOUNTER_APPOINTMENT_PLAN_MIGRATION in actual:
                encounter_appointment_plan217(root)
            if LAB_ORDER_PROCEDURE_PROVENANCE_MIGRATION in actual:
                lab_order_procedure_provenance218(root)
            for number, migration in SUCCESSOR_STEPS.items():
                if migration in actual:
                    successor_manifest(root, number)
        body=regular(directory/name);framing=manifest["framing"]
        if framing["bytes"]!=len(body)or framing["sha256"]!=digest(body):
            raise ValueError("Operational209 source differs from its declared framing")
    if len(actual) >= 208:
        candidate = json.loads(regular(root / "scripts/narcotics-log/release-candidate.json"))
        if candidate["prefix_migration_count"] != 206 or candidate["migration_count"] != 208 or set(candidate["migrations"]) != set(FORWARD):
            raise ValueError("Exact named forward source binding required")
        for name, pin in candidate["migrations"].items():
            body = regular(directory / name)
            if pin != {"bytes": len(body), "sha256": digest(body)}:
                raise ValueError("Forward source differs from its declared candidate")
    for name, wanted in expected.items():
        if digest(regular(directory / name)) != wanted:
            raise ValueError("Historical migration bytes changed: " + name)
    return {"supabase/migrations/" + name: wanted for name, wanted in expected.items()}


def source_inputs(root):
    pins = canonical206(root)
    # Only version-controlled historical proof dependencies are copied. No
    # local environment, linked-project metadata, secrets, Git internals or
    # node_modules enter this view.
    result = subprocess.run(
        ["git", "ls-files", "-z"], cwd=root, check=True, capture_output=True,
        timeout=10,
    )
    explicit = {".github/workflows/ci.yml", "scripts/owned_canonical_bootstrap.py",
                "tests/controlled-drugs/owned_scheduler.py"}
    directories = ("tests/controlled-drugs/engine/", "supabase/tests/", "scripts/restore-rehearsal/")
    for raw in result.stdout.split(b"\0"):
        if not raw:
            continue
        name = raw.decode("utf-8", errors="strict")
        path = Path(name)
        if path.is_absolute() or ".." in path.parts:
            raise ValueError("Unsafe tracked source name")
        if name in explicit or name.startswith(directories):
            if any(part in (".git", "node_modules", "__pycache__", ".temp") for part in path.parts) or path.name.startswith(".env"):
                raise ValueError("Environment or generated dependency in historical source closure")
            pins[name] = digest(regular(root / name))
    if not explicit <= set(pins) or CANDIDATE + "/canonical_review_prefix.py" not in pins:
        raise ValueError("Historical dependency closure missing")
    return pins


def verify_sources(root, pins):
    for name, wanted in pins.items():
        if digest(regular(root / name)) != wanted:
            raise ValueError("Proof source changed: " + name)


@contextmanager
def materialize(root=ROOT):
    root = Path(root)
    pins = source_inputs(root)
    with tempfile.TemporaryDirectory(prefix="lrv-206-proof-view-") as directory:
        view = Path(directory).resolve()
        os.chmod(view, 0o700)
        for name, wanted in pins.items():
            raw = regular(root / name)
            if digest(raw) != wanted:
                raise ValueError("Source changed while copying")
            target = view / name
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as stream:
                stream.write(raw)
        verify_sources(root, pins)
        verify_sources(view, pins)
        # Run the unchanged complete-directory admission in a fresh interpreter.
        code = (
            "import sys;from pathlib import Path;v=Path(sys.argv[1]);"
            "s=v/'" + CANDIDATE + "';sys.path.insert(0,str(s));"
            "from canonical_review_prefix import admit_canonical206;"
            "r=admit_canonical206(s,sorted((v/'supabase/migrations').glob('*.sql')));"
            "assert r['binding206']['canonical_migration_count']==206"
        )
        subprocess.run([sys.executable, "-I", "-B", "-c", code, str(view)],
                       cwd=view, check=True, timeout=60)
        try:
            yield view, pins
        finally:
            verify_sources(root, pins)
            verify_sources(view, pins)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--proof", choices=sorted(PROGRAMS))
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    if args.check_only == bool(args.proof):
        parser.error("Choose exactly one of --check-only or --proof")
    with materialize() as (view, pins):
        environment = dict(os.environ)
        for name in ("PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "PYTHONINSPECT", "PYTHONWARNINGS", "PYTHONOPTIMIZE"):
            environment.pop(name, None)
        environment["PYTHONNOUSERSITE"] = "1"
        for program in PROGRAMS.get(args.proof, ()):
            subprocess.run([sys.executable, "-B", str(view / CANDIDATE / program[0]), *program[1:]],
                           cwd=view, env=environment, check=True)
        print(json.dumps({"historical_prefix_only": 206, "copied_source_files": len(pins),
                          "current208_acceptance": False, "proof": args.proof}))


if __name__ == "__main__":
    main()
