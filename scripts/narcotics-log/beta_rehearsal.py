"""Separately bound current beta acceptance; historical bindings remain unchanged.

The candidate manifest is source evidence, never runtime acceptance. Every run
rechecks its complete source closure after the unchanged owned cleanup guard.
Count profiles install the complete current source before application login.
Browser and recovery retain their original count-fixture preparation, then
install the current tail before their UI/restore exercise. They reuse exact
original protocol bytecode with
separately admitted current runtime and migration factories.
"""
import argparse
from collections import Counter
from functools import partial
import json
import os
from pathlib import Path
import sys
import time
from types import FunctionType, SimpleNamespace

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import business_rehearsal as business
import hosted_rehearsal as hosted
import operational_release as release
import operational_browser
import receiver_rehearsal
import receiver_auth
import beta_time_clock_source as clock_source
import beta_browser_source
import beta_release_source
import beta_cold_release
import beta_recovery_diagnostic

installation = business.installation
ROOT = installation.ROOT
CURRENT_LEDGER = f"complete_source_derived{installation.prefix.CURRENT_COUNT}_ledger"
# This profile proves each successor on its own.
STEPWISE_PROFILE = "commission_all"
# Its time grows with each migration, so it gets longer than the others. Its checks are the same.
STEPWISE_EXTRA_SECONDS = 180
MANIFEST = HERE / "accessibility-20261201-candidate-source.json"
PROFILES = ("commission_all", "count_agreement", "browser_lost_finalize", "ordinary_none", "record_review_signing",
            "independent_witness", "variance_reconciliation", "scalars", "clinical",
            "native_pickup_annotation", "native_return_v1", "native_return_v2_discrepancy")


def source_files():
    paths = set()
    for directory in ("src", "scripts/narcotics-log", "scripts/time-clock", "scripts/scheduling",
                      "tests/controlled-drugs", "tests/procedure-operations", "supabase/migrations",
                      "supabase/functions/procedure-authorization", "supabase/functions/prescription-verification"):
        for path in (ROOT / directory).rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts and path != MANIFEST:
                paths.add(path)
    for name in ("supabase/config.toml", "supabase/functions/_shared/procedure-text-delivery.ts",
                 "public/brand/living-room-vet-mark.svg", "vercel.json",
                 "supabase/functions/_shared/estimate-decision-limiter.ts",
                 "supabase/functions/_shared/estimate-publication-runtime.ts",
                 "supabase/functions/_shared/estimate-publication-http.ts",
                 "supabase/functions/_shared/procedure-authorization-capability.ts",
                 "supabase/functions/_shared/outbox-dispatch.ts", "supabase/functions/dispatch-outbox/index.ts",
                 "supabase/functions/_shared/private-capability-redaction.ts",
                 "supabase/functions/_shared/payment-delivery-payload.ts",
                 "supabase/functions/_shared/inbound/document-capability-redaction.ts",
                 "supabase/functions/twilio-inbound-sms/index.ts",
                 "scripts/workforce/frame-migrations.mjs", "package.json", "package-lock.json", "scripts/owned_canonical_bootstrap.py",
                 "scripts/public-discovery.ts", "scripts/generate-sitemap.ts",
                 "tests/public-discovery/public-discovery.test.ts",
                 ".github/workflows/beta-candidate.yml", "docs/inventory/catalog-source.json",
                 "docs/inventory/living-room-vet-inventory-2026-11-10.xlsx",
                 "tests/inventory/catalog-setup-local.py", "tests/inventory/catalog-setup.test.ts",
                 "e2e/inventory.spec.ts", "tests/inventory/appointment-restock-local.py",
                 "tests/scheduling/planned-procedures-local.py", "tests/scheduling/planned-procedures-local.sql",
                 "tests/scheduling/encounter-appointment-plan-local.sql",
                 "tests/scheduling/lab-order-provenance-local.sql",
                 "supabase/tests/appointment_catalog.test.sql",
                 "tests/inventory/appointment-restock.test.ts", "tests/inventory/appointment_restock_http.py", "tests/restore/current-migration-guards.test.ts"):
        paths.add(ROOT / name)
    historical = installation.decode(installation.prefix.regular(ROOT / "tests/controlled-drugs/narcotics-finalize-browser-bindings.json"))
    paths.update(ROOT / name for name in historical["files"])
    return {str(path.relative_to(ROOT)): {"bytes": len(raw), "sha256": installation.sha(raw)}
            for path in sorted(paths) for raw in [installation.prefix.regular(path)]}


def capture_source():
    value = dict(kind="livingroom-beta-current-source-v1", database_operations=0,
                 runtime_acceptance=False, files=source_files())
    raw = (json.dumps(value, sort_keys=True, indent=2) + "\n").encode()
    if MANIFEST.exists():
        if installation.prefix.regular(MANIFEST) != raw:
            raise ValueError("Differing current candidate already exists; preserve its evidence before creating a successor")
    else:
        with MANIFEST.open("xb") as stream:
            stream.write(raw)
        MANIFEST.chmod(0o600)
    return value


def admit_source():
    raw = installation.prefix.regular(MANIFEST)
    value = installation.decode(raw)
    if (set(value) != {"kind", "database_operations", "runtime_acceptance", "files"}
            or value["kind"] != "livingroom-beta-current-source-v1"
            or value["database_operations"] != 0 or value["runtime_acceptance"] is not False
            or value["files"] != source_files()):
        raise ValueError("Complete exact current beta source closure required")
    _, layout, pins = installation.source_admission()
    # The reviewed209 source admission still independently checks all of its
    # original SQL, parser and source construction contracts.
    release.pin_sources(pins)
    beta_browser_source.materialize()
    beta_release_source.materialize()
    current_sql, current_proof = clock_source.build()
    if (current_sql != installation.prefix.regular(ROOT / "supabase/migrations" / installation.prefix.BETA_MIGRATION)
            or current_proof != installation.decode(installation.prefix.regular(HERE / "beta-time-clock-source-proof.json"))):
        raise ValueError("Exact finite time-clock successor source required")
    pins.update({name: pin["sha256"] for name, pin in value["files"].items()})
    pins[str(MANIFEST.relative_to(ROOT))] = installation.sha(raw)
    return layout, pins


class BetaRuntime(business.Runtime):
    def verify_module(self, label):
        if not getattr(self.install, "beta_clock_installed", False):
            return super().verify_module(label)
        captured = self.install.query(label, (HERE / "module-capture.sql").read_text())
        original = self.install.expected_module
        family = source_family(self, label)
        expected = clock_source.expected_properties(original["properties"], family["body_sha256"])
        # Retain the historical decoded comparison as a supplemental check.
        # Lexical numeric equality comes from module-capture's initial exact G
        # invocation (full canonical comparison), bound below to independent
        # raw-source N/G and the unchanged canonical descriptor, not Python JSON.
        if (captured["reference_absent"] is not True
                or installation.canonical(captured["properties"]) != installation.canonical(expected)
                or installation.canonical(captured["descriptor"]["definition"]) != installation.canonical(original)):
            raise ValueError("Finite current successor differs or historical descriptor changed: " + label)
        # This observer never chooses an expectation. Exact body/cache text and
        # the historical descriptor must match the independent source reference.
        observed = self.selected_query(label + "-source-family", """
SELECT jsonb_build_object(
 'body',(SELECT prosrc FROM pg_proc WHERE oid='controlled_count_entry_v1.require_bound_module()'::regprocedure),
 'admission_count',(SELECT count(*) FROM beta_time_clock_v1.admission),
 'admission',(SELECT to_jsonb(a) FROM beta_time_clock_v1.admission a WHERE revision=1),
 'original_canonical_text',(SELECT definition::text FROM controlled_count_v1.descriptor WHERE revision=1));
""")
        wanted = dict(body=family["body"], admission_count=1,
            admission=dict(revision=1, original_descriptor_hash=family["original_descriptor_hash"],
                canonical_expectation=family["canonical_text"], guard_template=family["template_body"],
                require_bound_body_hash=family["body_sha256"]),
            original_canonical_text=self.install.expected_module_canonical_text)
        if observed != wanted:
            raise ValueError("Exact independently source-derived guard family required: " + label)


def source_expectation_envelope(sql):
    """Preserve original PostgreSQL numeric spelling across the JSON transport."""
    raw = installation.prefix.regular(HERE / "module-source-expected.sql")
    pins = installation.decode(installation.prefix.regular(HERE / "proof-data-pins.json"))
    pin = pins["files"]["module-source-expected.sql"]
    if len(raw) != pin["bytes"] or installation.sha(raw) != pin["sha256"] or sql != raw.decode():
        raise ValueError("Exact original source-reference program required")
    original = "SELECT pg_catalog.current_setting('lrv_narcotics_source.expected');"
    replacement = ("SELECT jsonb_build_object('canonical_text',"
                   "pg_catalog.current_setting('lrv_narcotics_source.expected'));")
    if sql.count(original) != 1 or replacement in sql:
        raise ValueError("One exact original canonical-reference result required")
    wrapped = sql.replace(original, replacement, 1)
    if wrapped.replace(replacement, original, 1) != sql:
        raise ValueError("Whole canonical-reference source inverse required")
    return wrapped


def derive_source_family(runtime, label, original_canonical_text):
    if not isinstance(original_canonical_text, str) or not original_canonical_text:
        raise ValueError("Lossless independently source-created canonical expectation required")
    projected = runtime.selected_query(label + "-source-expectation",
        clock_source.canonical_expectation_query(original_canonical_text))
    if (set(projected) != {"canonical_text", "sha256", "original_descriptor_hash"}
            or not isinstance(projected["canonical_text"], str)
            or not isinstance(projected["original_descriptor_hash"], str)):
        raise ValueError("Complete canonical source expectation required")
    family = clock_source.render_family(projected["canonical_text"])
    if (family["expected_hash"] != projected["sha256"]
            or len(projected["original_descriptor_hash"]) != 64
            or any(c not in "0123456789abcdef" for c in projected["original_descriptor_hash"])):
        raise ValueError("Independent source expectation digest differs")
    return {**family, "canonical_text": projected["canonical_text"],
            "original_descriptor_hash": projected["original_descriptor_hash"]}


def source_family(runtime, label):
    target = runtime.install
    original = getattr(target, "expected_module_canonical_text", None)
    retained = getattr(target, "beta_source_family", None)
    if retained is None or retained[0] != original:
        target.beta_source_family = (original, derive_source_family(runtime, label, original))
    return target.beta_source_family[1]


def current_modules():
    modules = business.modules()
    import beta_browser_runner
    modules.browser = beta_browser_runner
    modules.rest = SimpleNamespace(**{**vars(modules.rest), "effective_defaults": current_rest_defaults})
    return modules


def current_rest_defaults(runtime):
    target = runtime.install
    actual = getattr(target, "operational_ledger", None)
    if actual is None:
        if target.result.get("complete_source_derived209_ledger"):
            raise ValueError("Verified operational ledger missing before REST validation")
        return business.modules().rest.effective_defaults(runtime)
    expected = release.expected_ledger(target.operational_prefix_ledger,
        installation.decode(installation.prefix.regular(HERE / "operational-release.json")))
    if len(actual) not in (209, 210, 211, 212, 213, 214, 215, 216, 217, 218, *installation.prefix.SUCCESSOR_STEPS):
        raise ValueError("Exact verified current source ledger required before REST validation")
    for count, read_manifest in ((210, installation.prefix.beta210), (211, installation.prefix.beta211),
                                 (212, installation.prefix.catalog212), (213, installation.prefix.appointment_restock213),
                                 (214, installation.prefix.nonretryable_conflicts214),
                                 (215, installation.prefix.procedures215),
                                 (216, installation.prefix.appointment_procedures216),
                                 (217, installation.prefix.encounter_appointment_plan217),
                                 (218, installation.prefix.lab_order_procedure_provenance218),
                                 *((n, partial(installation.prefix.successor_manifest, count=n))
                                   for n in installation.prefix.SUCCESSOR_STEPS)):
        if len(actual) >= count:
            manifest = read_manifest(ROOT)
            expected.append(dict(version=manifest["migration"][:14], name=manifest["migration"][15:-4],
                **{key: manifest["framing"][key] for key in ("statement_count", "postgres_array_sha256", "postgres_array_bytes")}))
    if actual != expected or any(not target.result.get("complete_source_derived" + str(count) + "_ledger")
                                 for count in range(209, len(actual) + 1)):
        raise ValueError("Exact verified current source ledger required before REST validation")
    # This retains the original strict validator and its single exact source
    # override. No arbitrary/extra hook or role configuration becomes allowed.
    return business.modules().rest.effective_defaults(runtime, recovery=True)


def current_policy_controls(runtime, profile):
    if profile in ("count_agreement", "browser_lost_finalize", "variance_reconciliation"):
        controls = runtime.selected_query("beta-genuine-policy-grammar-controls",
            installation.prefix.regular(HERE / "policy-reuse-controls.sql").decode())
        expected = dict(kind="historical-policy-grammar-controls-v1", cases=23,
            original_and_context_results_exact=True, captured_capability_decisions_recomputed=True,
            domain_writes=0, Auth_acceptance=False)
        if controls != expected:
            raise ValueError("All original23 policy grammar controls required after genuine policy publication")
    else:
        controls = runtime.selected_query("beta-no-policy-profile-control",
            "SELECT jsonb_build_object('policies',(SELECT count(*)FROM controlled_count_v1.policies),'snapshots',(SELECT count(*)FROM controlled_count_v1.snapshots));")
        if controls != dict(policies=0, snapshots=0):
            raise ValueError("Profile without policy publication must retain empty count policy/snapshot state")
    business.save(runtime.folder, "beta-genuine-policy-controls", controls)
    runtime.install.result["genuine_policy_grammar_controls"] = 23 if "cases" in controls else 0


def with_factories(function, factories):
    """Reuse exact protocol bytecode in an isolated, finite dependency namespace.

    No original module global is mutated. Defaults, lexical class/super closure,
    deadlines, cleanup and every protocol assertion remain the same objects.
    """
    allowed = {
        business.BusinessInstallation.execute: {"Runtime", "modules"},
        operational_browser.OperationalBrowser.execute: {"operational_release"},
        receiver_rehearsal.PopulatedRecovery.execute: {"operational_release", "business", "Receiver"},
    }
    if function not in allowed or set(factories) != allowed[function]:
        raise ValueError("Only explicitly reviewed current protocol factories may differ")
    namespace = {**function.__globals__, **factories}
    result = FunctionType(function.__code__, namespace, function.__name__, function.__defaults__, function.__closure__)
    result.__kwdefaults__ = function.__kwdefaults__
    return result


class CurrentBusiness(business.BusinessInstallation):
    execute = with_factories(business.BusinessInstallation.execute, {"Runtime": BetaRuntime, "modules": current_modules})

    def query(self, label, sql):
        if label != "complete-source-expected-properties":
            return super().query(label, sql)
        envelope = super().query(label + "-canonical", source_expectation_envelope(sql))
        if set(envelope) != {"canonical_text"} or not isinstance(envelope["canonical_text"], str):
            raise ValueError("One lossless canonical source-reference result required")
        self.expected_module_canonical_text = envelope["canonical_text"]
        value = installation.decode(self.expected_module_canonical_text)
        self.save(label, value)
        return value


def install210(runtime):
    target = runtime.install
    manifest = installation.prefix.beta210(ROOT)
    installation.process.run(["node", str(HERE / "frame-beta.mjs"), "--check"],
                             timeout=runtime.remaining(30), cwd=ROOT, check=True)
    expected = [*target.operational_ledger, dict(version=manifest["migration"][:14],
        name=manifest["migration"][15:-4], **{key: manifest["framing"][key]
        for key in ("statement_count", "postgres_array_sha256", "postgres_array_bytes")})]
    before = receiver_rehearsal.observe(runtime, "beta210-before-complete-data")
    destination = target.project / "supabase/migrations" / manifest["migration"]
    with destination.open("xb") as stream:
        stream.write(installation.prefix.regular(ROOT / "supabase/migrations" / manifest["migration"]))
    target.project_pins[manifest["migration"]] = manifest["framing"]["sha256"]
    target.project_sources()
    previous = target.owner_end
    target.owner_end = min(target.phase_end, time.monotonic() + installation.OWNER_SECONDS,
                           previous if previous is not None else target.phase_end)
    try:
        runtime.verify()
        target.boot.command(["supabase", "migration", "up", "--local", "--workdir", str(target.project),
                             "--experimental=false"], timeout=runtime.remaining(30))
    finally:
        target.owner_end = previous
    release.verify_ledger(runtime, expected, "beta210-complete-source-ledger")
    target.beta_clock_installed = True
    runtime.verify_module("beta210-exact-source-derived-controlled-successor")
    after = receiver_rehearsal.observe(runtime, "beta210-after-complete-data")
    installation.preserve(before["relations"], after["relations"], {"supabase_migrations.schema_migrations": 1},
                          {"beta_time_clock_v1.admission": 1})
    if before["sequences"] != after["sequences"]:
        raise ValueError("Beta210 changed an existing sequence")
    target.result.update(complete_source_derived210_ledger=True,
        beta210_only_three_reviewed_controlled_property_changes=True,
        beta210_original_controlled_descriptor_unchanged=True,
        beta210_original_rows_and_sequences_preserved=True)
    target.operational_ledger = expected
    target.project_sources()


def install211(runtime):
    target = runtime.install
    manifest = installation.prefix.beta211(ROOT)
    installation.process.run(["node", str(HERE / "frame-beta-appointment.mjs"), "--check"],
                             timeout=runtime.remaining(30), cwd=ROOT, check=True)
    if len(target.operational_ledger) != 210:
        raise ValueError("Complete independently verified210 source ledger required")
    expected = [*target.operational_ledger, dict(version=manifest["migration"][:14],
        name=manifest["migration"][15:-4], **{key: manifest["framing"][key]
        for key in ("statement_count", "postgres_array_sha256", "postgres_array_bytes")})]
    before = receiver_rehearsal.observe(runtime, "beta211-before-complete-data")
    destination = target.project / "supabase/migrations" / manifest["migration"]
    with destination.open("xb") as stream:
        stream.write(installation.prefix.regular(ROOT / "supabase/migrations" / manifest["migration"]))
    target.project_pins[manifest["migration"]] = manifest["framing"]["sha256"]
    target.project_sources()
    previous = target.owner_end
    target.owner_end = min(target.phase_end, time.monotonic() + installation.OWNER_SECONDS,
                           previous if previous is not None else target.phase_end)
    try:
        runtime.verify()
        target.boot.command(["supabase", "migration", "up", "--local", "--workdir", str(target.project),
                             "--experimental=false"], timeout=runtime.remaining(30))
    finally:
        target.owner_end = previous
    release.verify_ledger(runtime, expected, "beta211-complete-source-ledger")
    runtime.verify_module("beta211-retained-controlled-properties")
    after = receiver_rehearsal.observe(runtime, "beta211-after-complete-data")
    installation.preserve(before["relations"], after["relations"], {"supabase_migrations.schema_migrations": 1})
    if before["sequences"] != after["sequences"]:
        raise ValueError("Beta211 changed an existing sequence")
    target.operational_ledger = expected
    target.result.update(complete_source_derived211_ledger=True,
                         beta211_controlled_properties_rows_and_sequences_preserved=True)
    target.project_sources()


def combined_effects(steps, sequences):
    """Exact total of the declared effects, including rows added to a table an earlier step created."""
    additions, appended, sequences = {}, {"supabase_migrations.schema_migrations": 0}, dict(sequences)
    for step in steps:
        appended["supabase_migrations.schema_migrations"] += 1
        for table, rows in step["appended"].items():
            target = additions if table in additions else appended
            target[table] = target.get(table, 0) + rows
        if set(step["additions"]) & (set(additions) | set(appended)):
            raise ValueError("A new relation may be declared by only one step")
        additions.update(step["additions"])
        if step["sequences"]:
            sequences.update(step["sequences"](sequences))
    return additions, appended, sequences


def install_additive_tail(runtime, count, label, manifest, frame, additions, *, appended=None, sequences=None, replaced=None):
    """Apply a framed successor now, or queue it for one combined installation."""
    step = dict(count=count, label=label, manifest=manifest, frame=frame, additions=additions,
                appended=appended or {}, sequences=sequences, replaced=replaced or {})
    queued = getattr(runtime, "queued_tail", None)
    if queued is None:
        install_additive_steps(runtime, [step], label)
    else:
        queued.append(step)


def install_additive_steps(runtime, steps, label):
    """Apply framed successors while preserving every existing row and sequence they do not declare."""
    target = runtime.install
    for frame in dict.fromkeys(step["frame"] for step in steps):
        installation.process.run(["node", str(HERE / frame), "--check"],
                                 timeout=runtime.remaining(30), cwd=ROOT, check=True)
    first = steps[0]["count"]
    if len(target.operational_ledger) != first - 1:
        raise ValueError(f"Complete independently verified{first - 1} source ledger required")
    if [step["count"] for step in steps] != list(range(first, first + len(steps))):
        raise ValueError("Combined successors must be contiguous")
    expected = [*target.operational_ledger, *(dict(version=manifest["migration"][:14],
        name=manifest["migration"][15:-4], **{key: manifest["framing"][key]
        for key in ("statement_count", "postgres_array_sha256", "postgres_array_bytes")})
        for manifest in (step["manifest"] for step in steps))]
    before = receiver_rehearsal.observe(runtime, f"{label}-before-complete-data")
    for manifest in (step["manifest"] for step in steps):
        destination = target.project / "supabase/migrations" / manifest["migration"]
        with destination.open("xb") as stream:
            stream.write(installation.prefix.regular(ROOT / "supabase/migrations" / manifest["migration"]))
        target.project_pins[manifest["migration"]] = manifest["framing"]["sha256"]
    target.project_sources()
    previous = target.owner_end
    target.owner_end = min(target.phase_end, time.monotonic() + installation.OWNER_SECONDS,
                           previous if previous is not None else target.phase_end)
    try:
        runtime.verify()
        target.boot.command(["supabase", "migration", "up", "--local", "--workdir", str(target.project),
                             "--experimental=false"], timeout=runtime.remaining(30))
    finally:
        target.owner_end = previous
    release.verify_ledger(runtime, expected, f"{label}-complete-source-ledger")
    runtime.verify_module(f"{label}-retained-controlled-properties")
    after = receiver_rehearsal.observe(runtime, f"{label}-after-complete-data")
    additions, appended, sequences = combined_effects(steps, before["sequences"])
    replaced = Counter()
    for step in steps:
        replaced.update(step.get("replaced", {}))
    installation.preserve(before["relations"], after["relations"], appended, additions, dict(replaced))
    if after["sequences"] != sequences:
        raise ValueError(f"{label} changed an existing sequence")
    target.operational_ledger = expected
    target.result.update({f"complete_source_derived{step['count']}_ledger": True for step in steps})
    target.result[f"{label}_controlled_properties_rows_and_sequences_preserved"] = True
    target.project_sources()


def install_current_tail(runtime, *, stepwise):
    """Install every successor after 211.

    One profile proves each step separately. The others apply the same files in
    order at once, then check the same complete ledger, controlled properties,
    rows and sequences against the exact total of the declared effects.
    """
    runtime.queued_tail = None if stepwise else []
    try:
        for install in (install212, install213, install214, install215, install216, install217, install218,
                        install_procedure_operations, install_workforce):
            install(runtime)
        if runtime.queued_tail:
            steps = runtime.queued_tail
            install_additive_steps(runtime, steps, f"combined{steps[0]['count']}_{steps[-1]['count']}")
    finally:
        runtime.queued_tail = None
    runtime.install.result["successors_verified_one_at_a_time"] = stepwise
    verify_workforce_paused(runtime)


def install212(runtime):
    install_additive_tail(runtime, 212, "catalog212", installation.prefix.catalog212(ROOT),
        "frame-beta-catalog.mjs", {"public.catalog_source_items": 217, "public.catalog_source_products": 0})


def install213(runtime):
    install_additive_tail(runtime, 213, "appointment_restock213", installation.prefix.appointment_restock213(ROOT),
        "frame-appointment-restock.mjs", {"public.treatment_appointment_events": 0, "public.inventory_restock_settings": 0})


def install214(runtime):
    install_additive_tail(runtime, 214, "nonretryable_conflicts214", installation.prefix.nonretryable_conflicts214(ROOT),
        "frame-nonretryable-conflicts.mjs", {})


def install215(runtime):
    install_additive_tail(runtime, 215, "procedures215", installation.prefix.procedures215(ROOT),
        "frame-procedures.mjs", {"public.procedures": 101})


def install216(runtime):
    install_additive_tail(runtime, 216, "appointment_procedures216",
        installation.prefix.appointment_procedures216(ROOT), "frame-appointment-procedures.mjs", {})


def install217(runtime):
    install_additive_tail(runtime, 217, "encounter_appointment_plan217",
        installation.prefix.encounter_appointment_plan217(ROOT), "frame-encounter-appointment-plan.mjs", {})


def install218(runtime):
    install_additive_tail(runtime, 218, "lab_order_procedure_provenance218",
        installation.prefix.lab_order_procedure_provenance218(ROOT), "frame-lab-order-procedure-provenance.mjs",
        {"public.lab_order_procedure_links": 0})


def install_procedure_operations(runtime):
    new_tables = {
        219: ("teleconsult_joining_details", "lab_test_mapping_versions", "lab_order_test_mappings"),
        220: ("procedure_billing_reviews", "procedure_estimate_links", "procedure_estimate_retirements", "procedure_invoice_links",
              "procedure_invoice_closures"),
        221: ("procedure_authorization_terms", "procedure_authorization_requests", "procedure_authorization_decisions",
              "procedure_authorization_closures", "procedure_authorization_closeouts", "procedure_authorization_attempts"),
        222: ("procedure_text_deliveries",),
        223: ("procedure_visit_outcomes",),
        224: (),
        225: ("procedure_form_sections", "procedure_form_section_versions", "procedure_form_section_approvals",
              "procedure_form_bindings"),
        226: ("external_pharmacy_events", "external_pharmacy_portal_changes"),
        227: (),
        228: ("prescription_seal_events", "prescription_seal_checks"),
    }
    for number, migration in installation.prefix.PROCEDURE_STEPS.items():
        manifest = installation.prefix.successor_manifest(ROOT, number)
        install_additive_tail(runtime, number, migration[15:-4] + str(number), manifest,
                              "frame-procedure-operations.mjs",
                              {"public." + table: 0 for table in new_tables[number]},
                              appended={"public.procedures": 7} if number == 219 else {})


def workforce_sequences(before):
    """One paused cron job is allocated and one empty audit identity is created."""
    job = before["cron.jobid_seq"]
    return {"cron.jobid_seq": dict(last_value=job["last_value"] + int(job["is_called"]), is_called=True),
            "workforce.audit_id_seq": dict(last_value=1, is_called=False)}


def empty_identities(*names):
    """New identity sequences of empty workforce tables."""
    return lambda before: {"workforce." + name: dict(last_value=1, is_called=False) for name in names}


# Exact effects of each step: new tables with their seeded row counts, rows
# appended to existing tables, and sequence changes. Undeclared effects fail.
def sick_leave_sequences(before):
    """One more paused cron job is allocated."""
    return {"cron.jobid_seq": workforce_sequences(before)["cron.jobid_seq"]}


WORKFORCE_EFFECTS = {
    229: dict(
        additions={"workforce." + name: int(name == "settings") for name in (
            "mutation_receipts", "access", "settings", "audit", "leave_policies", "leave_policy_history",
            "leave_accounts", "leave_requests", "leave_ledger", "shifts", "holidays", "periods",
            "time_approvals", "clock_flags", "corrections", "job_receipts")},
        appended={"cron.job": 1}, sequences=workforce_sequences),
    230: dict(
        additions={"workforce." + name: 0 for name in (
            "pay_rates", "bonuses", "payroll_snapshots", "benefits", "review_cycles", "review_eligibility",
            "review_responses")},
        appended={"storage.buckets": 1}),
    231: dict(additions={"public.appointment_client_confirmations": 0, "public.automated_send_window": 1}),
    232: dict(additions={
        "public.payment_methods": 5, "public.invoice_in_person_entries": 0,
        "public.invoice_in_person_reversals": 0, "public.billing_invoice_item_removals": 0,
        "public.invoice_checkout_cancel_requests": 0,
    }),
    233: dict(additions={"public.clinic_details_versions": 1, "public.price_permission_versions": 0},
        appended={"public.audit_logs": 1}),
    234: dict(additions={}),
    # Size and type limits on three existing private file buckets.
    235: dict(additions={}, replaced={"storage.buckets": 3}),
    236: dict(additions={"public.message_problem_reviews": 0, "public.clinical_save_requests": 0}),
    237: dict(additions={"public.record_release_signer_versions": 0, "public.record_release_signoffs": 0}),
    238: dict(additions={}),
    239: dict(additions={}),
    240: dict(additions={"workforce.wage_standards": 2, "workforce.employment_types": 0, "workforce.breaks": 0}),
    241: dict(
        additions={"workforce." + name: int(name == "sick_state") for name in (
            "sick_rules", "sick_normal_hours", "sick_days", "sick_postings", "sick_separations", "sick_state")},
        appended={"cron.job": 1}, sequences=sick_leave_sequences),
    242: dict(
        additions={"workforce." + name: int(name == "pto_state") for name in (
            "pto_rules", "pto_groups", "pto_rates", "pto_assignments", "pto_days", "pto_postings",
            "pto_payouts", "pto_state")}),
    243: dict(
        additions={"workforce." + name: 0 for name in (
            "paydays", "payroll_employees", "pay_adjustments", "reimbursements", "payroll_runs",
            "payroll_exports", "payroll_submissions")}),
    244: dict(additions={"workforce.payroll_codes": 0}),
    245: dict(additions={"workforce." + name: 0 for name in (
            "inhouse_settings", "employer_tax_versions", "co_sui_rates", "safety_versions",
            "safety_decisions")},
        sequences=empty_identities(
            "co_sui_rates_seq_seq")),
    246: dict(additions={"workforce." + name: 0 for name in (
            "tax_forms",)},
        sequences=empty_identities(
            "tax_forms_seq_seq")),
    247: dict(additions={"workforce." + name: 0 for name in (
            "sensitive_values", "bank_accounts", "bank_account_decisions", "pay_splits",
            "pay_split_decisions", "staff_notices", "sensitive_access_log")},
        sequences=empty_identities(
            "sensitive_values_seq_seq", "bank_accounts_seq_seq", "pay_splits_seq_seq",
            "sensitive_access_log_id_seq")),
    248: dict(additions={"workforce." + name: 0 for name in (
            "payroll_approvals", "payroll_reversals", "rate_change_requests", "payroll_send_backs",
            "payroll_send_back_answers")},
        sequences=empty_identities(
            "payroll_send_backs_seq_seq")),
    249: dict(additions={"workforce." + name: 0 for name in (
            "paystubs", "paystub_batches", "liabilities")}),
    250: dict(additions={"workforce." + name: 0 for name in (
            "tax_deposits", "deposit_runs", "tax_filings")}),
    251: dict(additions={"workforce." + name: int(name == "audit_head") for name in (
            "audit_head", "audit_anchors")},
        sequences=empty_identities(
            "audit_anchors_id_seq")),
    252: dict(additions={"workforce." + name: 0 for name in (
            "auditor_grants", "auditor_access_log")},
        sequences=empty_identities(
            "auditor_access_log_id_seq")),
    253: dict(additions={}),
    254: dict(additions={"workforce." + name: 0 for name in (
            "export_requests", "export_decisions", "export_uses", "payroll_files", "payment_items",
            "payment_returns", "payment_item_voids", "payroll_file_sends", "payroll_file_voids",
            "payroll_file_handouts", "outside_payments")},
        sequences=empty_identities(
            "payroll_file_handouts_id_seq", "outside_payments_seq_seq", "export_requests_seq_seq")),
    255: dict(additions={"workforce." + name: 0 for name in (
            "contractors", "staff_payroll_info", "deduction_sets", "deduction_decisions", "denver_pay",
            "denver_other_employer", "setup_registrations")},
        sequences=empty_identities(
            "deduction_sets_seq_seq", "denver_pay_seq_seq", "denver_other_employer_seq_seq",
            "setup_registrations_seq_seq")),
    256: dict(additions={"workforce." + name: 0 for name in (
            "payment_setup_versions", "agency_setups", "payment_setup_decisions", "deposit_plans",
            "deposit_plan_runs", "deposit_plan_credits", "payment_approvals", "payment_reviews",
            "check_numbers", "payment_resends")},
        sequences=empty_identities(
            "payment_approvals_seq_seq", "check_numbers_seq_seq", "payment_resends_seq_seq")),
    257: dict(additions={"workforce." + name: 0 for name in (
            "employer_filing_versions", "accounting_mappings", "accounting_postings")}),
    258: dict(additions={"workforce." + name: 0 for name in (
            "law_reviews", "law_year_signoffs", "law_challenge_decisions", "law_findings",
            "law_confirmations")},
        sequences=empty_identities(
            "law_seq")),
    259: dict(additions={},
        appended={"cron.job": 1},
        sequences=sick_leave_sequences),
}


def install_workforce(runtime):
    for number, migration in installation.prefix.WORKFORCE_STEPS.items():
        install_additive_tail(runtime, number, migration[15:-4] + str(number),
                              installation.prefix.successor_manifest(ROOT, number),
                              "../workforce/frame-migrations.mjs", **WORKFORCE_EFFECTS[number])


def verify_workforce_paused(runtime):
    state = runtime.selected_query("workforce-paused-job",
        "SELECT jsonb_build_object('jobs',(SELECT jsonb_agg(jsonb_build_object('active',active,'command',command)ORDER BY jobname)"
        "FROM cron.job WHERE jobname LIKE 'workforce%' OR jobname LIKE 'payroll%'));")
    if state != dict(jobs=[dict(active=False, command="select public.scheduler_dispatch('payroll-audit-anchor')"),
                           dict(active=False, command="select workforce.run_jobs();"),
                           dict(active=False, command="select workforce.run_sick_leave();")]):
        raise ValueError("Workforce and payroll jobs must remain paused in the owned rehearsal")
    runtime.install.result["workforce_automatic_jobs_paused"] = True


def exercise_procedure_operations(runtime):
    """Only the owned synthetic project, after verifying every real CLI receipt."""
    tests = ROOT / "tests/procedure-operations"
    cases = ("scheduling", "billing", "authorizations", "communications", "visit", "payment", "prescriptions", "treatment",
             "forms", "form-delivery", "pharmacy")
    if not runtime.install.result.get(CURRENT_LEDGER):
        raise ValueError("Procedure tests require the verified complete project")
    samples = {}
    wire = installation.prefix.regular(tests / "wire.sql").decode()
    for name in cases:
        sql = installation.prefix.regular(tests / (name + ".sql")).decode()
        for fixture in ("fixture.sql", "estimate-fixture.sql"):
            sql = sql.replace(r"\ir " + fixture, installation.prefix.regular(tests / fixture).decode())
        if not sql.strip().endswith("rollback;") or "\\ir " in sql or "\nbegin;\n" not in sql:
            raise ValueError("Rollback-only procedure fixture required")
        observe = name in ("communications", "visit", "payment", "prescriptions", "treatment")
        if observe:
            sql = sql.strip().removesuffix("rollback;") + wire + "\nrollback;"
        result = runtime.raw_query("procedure-" + name, sql.replace("\nbegin;\n",
            "\nbegin;\nset local plpgsql.check_asserts=on;\nset local statement_timeout='20s';\n", 1))
        if observe or name in ("form-delivery", "pharmacy"):
            rows = [line.removeprefix("operations-wire ") for line in result.splitlines()
                    if line.startswith("operations-wire ")]
            if len(rows) != 1:
                raise ValueError("Missing or duplicate staff response sample for " + name)
            samples[name] = json.loads(rows[0])
    verified = installation.process.run(
        ["node", "--experimental-strip-types", str(tests / "verify-wire.ts")],
        input=json.dumps(samples), cwd=ROOT, timeout=runtime.remaining(30), check=True)
    if verified.stdout.strip() != "verified":
        raise ValueError("Staff procedure responses were not verified")
    runtime.install.result["procedure_staff_response_contracts"] = sorted(samples)
    runtime.verify_module("procedure-tested-retained-controlled-properties")
    runtime.install.result["procedure_rollback_scenarios"] = list(cases)


def check_stock_prescription_report(runtime, profile, context):
    """Observe completed native HTTP workflows without changing the stock writer or its call schedule."""
    if not runtime.install.result.get(CURRENT_LEDGER):
        raise ValueError("The stock report requires the verified complete project")
    reviewer = context["users"][0]
    actor = business.http_module_uuid(reviewer["id"])
    session = business.http_module_uuid(reviewer["session_id"])
    authorization = business.http_module_uuid(context["writer_domain"]["authorization"])
    # The same synthetic staff context as the rollback fixtures, read only.
    # Check the report just after dispensing as well as the final state.
    reports = runtime.selected_query("practice-stock-report", f"""
        begin read only;
        set local statement_timeout='8s';
        set local lock_timeout='5s';
        set local role authenticated;
        set local request.jwt.claims='{{"role":"authenticated","sub":"{actor}","session_id":"{session}"}}';
        with final as materialized (
          select public.search_prescription_report(auth.uid(),'','','','practice_stock',null,null,null,null) result
        )
        select jsonb_build_object('current',result,'dispensed',public.search_prescription_report(
          auth.uid(),'','','','practice_stock',null,null,(result#>>'{{items,0,last_dispensed_at}}')::timestamptz,null))
          from final;
        rollback;
        """)
    verified = installation.process.run(
        ["node", "--experimental-strip-types", str(ROOT / "tests/procedure-operations/verify-stock-report.ts")],
        input=json.dumps(dict(actor=actor, authorization=authorization, profile=profile, reports=reports)),
        cwd=ROOT, timeout=runtime.remaining(30), check=True)
    if verified.stdout.strip() != "verified":
        raise ValueError("The staff report did not match the native stock workflow")
    runtime.install.result["practice_stock_prescription_report_verified"] = profile


class BetaBusiness(release.SourceLedger, CurrentBusiness, hosted.HostedHistoryInstallation):
    def __init__(self, *args, profile, current_tail=True):
        self.current_tail = current_tail
        super().__init__(*args, profile=profile)

    def after_installation(self, runtime):
        self.bootstrap_module = sys.modules[type(self.boot).__module__]
        status = installation.decode(runtime.command(["supabase", "status", "--workdir", str(self.project), "-o", "json"]).stdout)
        if status["API_URL"] != "http://127.0.0.1:64661":
            raise ValueError("Exact owned loopback source required")
        self.source_context = {"public_anon_key": status["ANON_KEY"]}
        beta_cold_release.install(runtime)
        if self.current_tail:
            install210(runtime)
            install211(runtime)
            install_current_tail(runtime, stepwise=self.profile == STEPWISE_PROFILE)
            if self.profile == "clinical":
                exercise_procedure_operations(runtime)
        self.result["kind"] = "livingroom-beta" + (str(installation.prefix.CURRENT_COUNT) if self.current_tail else "209") + "-genuine-business-profile-v1"

    def after_business(self, context, methods, runtime, proof):
        current_policy_controls(runtime, self.profile)
        if self.profile in ("native_pickup_annotation", "native_return_v1", "native_return_v2_discrepancy"):
            check_stock_prescription_report(runtime, self.profile, context)

    cleanup = operational_browser.OperationalBrowser.cleanup


def current_tamper_controls(runtime):
    """Exercise live211 guard failures and prove transaction rollback, then run real Auth."""
    before = receiver_rehearsal.observe(runtime, "beta-tamper-before-data")
    auth_before = receiver_auth.capture(runtime, "beta-tamper-before-Auth")
    controls = (
        ("write-acl", "GRANT UPDATE ON public.time_entries TO authenticated;", "count_module_invalid"),
        ("private-schema", "GRANT USAGE ON SCHEMA beta_time_clock_v1 TO authenticated;", "beta_clock_admission_catalog_invalid"),
        ("private-table", "GRANT SELECT ON beta_time_clock_v1.admission TO authenticated;", "beta_clock_admission_catalog_invalid"),
        ("rls", "ALTER TABLE beta_time_clock_v1.admission DISABLE ROW LEVEL SECURITY;", "beta_clock_admission_catalog_invalid"),
        ("immutable-trigger", "ALTER TABLE beta_time_clock_v1.admission DISABLE TRIGGER immutable_admission;", "beta_clock_admission_immutability_invalid"),
        ("immutable-function", "CREATE OR REPLACE FUNCTION beta_time_clock_v1.immutable_admission()RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $replacement$BEGIN RETURN NULL;END$replacement$;", "beta_clock_admission_immutability_invalid"),
        ("admission-update", "UPDATE beta_time_clock_v1.admission SET original_descriptor_hash=repeat('b',64);", "beta_clock_admission_immutable"),
        ("admission-delete", "DELETE FROM beta_time_clock_v1.admission;", "beta_clock_admission_immutable"),
        ("admission-truncate", "TRUNCATE beta_time_clock_v1.admission;", "beta_clock_admission_immutable"),
        ("rehashed-admission", "ALTER TABLE beta_time_clock_v1.admission DISABLE TRIGGER immutable_admission;"
            "UPDATE beta_time_clock_v1.admission SET canonical_expectation="
            "(canonical_expectation::jsonb||jsonb_build_object('unreviewed_delta',true))::text;"
            "ALTER TABLE beta_time_clock_v1.admission ENABLE TRIGGER immutable_admission;", "beta_clock_admission_delta_invalid"),
    )
    for label, mutation, message in controls:
        # Every expected error aborts its inner subtransaction. A successful
        # mutation/guard call leaves observed=NULL and fails this outer block.
        program = ("DO $negative$ DECLARE observed text;BEGIN BEGIN " + mutation
            + "PERFORM controlled_count_entry_v1.require_bound_module();"
            + "EXCEPTION WHEN OTHERS THEN observed:=SQLERRM;END;"
            + "IF observed IS DISTINCT FROM " + clock_source.literal(message)
            + " THEN RAISE EXCEPTION 'beta_expected_guard_refusal_missing';END IF;"
            + "PERFORM controlled_count_entry_v1.require_bound_module();END $negative$;")
        runtime.raw_query("beta-current-tamper-" + label, program)
    runtime.verify_module("beta-tamper-restored-complete-module")
    if (receiver_rehearsal.observe(runtime, "beta-tamper-after-data") != before
            or receiver_auth.capture(runtime, "beta-tamper-after-Auth") != auth_before):
        raise ValueError("Current guard refusal changed complete rows, sequences or Auth")
    business.save(runtime.folder, "beta-current-tamper-rollback", dict(
        kind="current211-live-guard-rollback-v1", cases=len(controls),
        actual_controlled_guard=True, complete_rows_sequences_Auth_unchanged=True,
        original_descriptor_unchanged=True, engineering_control=True))
    runtime.install.result["current211_live_tamper_rollback_verified"] = True


class BetaTamperRollback(BetaBusiness):
    def __init__(self, *args):
        super().__init__(*args, profile="count_agreement")

    def after_installation(self, runtime):
        super().after_installation(runtime)
        current_tamper_controls(runtime)


def install_current_release(runtime):
    release.install(runtime)
    install210(runtime)
    install211(runtime)
    install_current_tail(runtime, stepwise=False)


class BetaReceiver(receiver_rehearsal.Receiver):
    def __init__(self, source, evidence):
        super().__init__(source, evidence)
        self.beta_clock_installed = source.beta_clock_installed
        self.expected_module_canonical_text = source.expected_module_canonical_text
        self.beta_source_family = getattr(source, "beta_source_family", None)


class BetaOperationalBrowser(operational_browser.OperationalBrowser, CurrentBusiness, hosted.HostedHistoryInstallation):
    execute = with_factories(operational_browser.OperationalBrowser.execute,
        {"operational_release": SimpleNamespace(install=install_current_release)})


class BetaRecovery(receiver_rehearsal.PopulatedRecovery, CurrentBusiness, hosted.HostedHistoryInstallation):
    execute = with_factories(receiver_rehearsal.PopulatedRecovery.execute,
        {"operational_release": SimpleNamespace(install=install_current_release, verify_ledger=release.verify_ledger),
         "business": SimpleNamespace(**{**vars(business), "Runtime": BetaRuntime}), "Receiver": BetaReceiver})


def install_diagnostic_release(runtime):
    # Preserve the explicitly historical211 engineering-only diagnostic.
    release.install(runtime)
    install210(runtime)
    install211(runtime)
    beta_recovery_diagnostic.bind(runtime)
    context = runtime.install.source_context
    context["http"] = beta_recovery_diagnostic.TimedHttp(context["http"], runtime)


class BetaRecoveryDiagnostic(BetaRecovery):
    protocol = with_factories(receiver_rehearsal.PopulatedRecovery.execute,
        {"operational_release": SimpleNamespace(install=install_diagnostic_release, verify_ledger=release.verify_ledger),
         "business": SimpleNamespace(**{**vars(business), "Runtime": BetaRuntime}), "Receiver": BetaReceiver})

    def execute(self):
        try:
            self.protocol()
        except BaseException as error:
            if beta_recovery_diagnostic.preserve_failure(self):
                raise beta_recovery_diagnostic.DiagnosticComplete() from error
            raise
        finally:
            self.result.update(engineering_only=True, current211_normal_acceptance=False,
                application_Auth_verified=False, business_profile_verified=False, count_business_verified=False,
                authenticated_browser_verified=False, populated_receiver_verified=False)
        raise RuntimeError("Engineering tracing cannot grant normal current211 acceptance")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--capture-source", action="store_true")
    modes.add_argument("--check-source", action="store_true")
    modes.add_argument("--run-synthetic-local", action="store_true")
    parser.add_argument("--profile", choices=(*PROFILES, "hosted-release209", "operational-browser", "populated-recovery", "current-tamper-rollback", "recovery-diagnostic"))
    args = parser.parse_args()
    os.umask(0o077)
    if args.capture_source:
        value = capture_source()
        print(json.dumps(dict(source_files=len(value["files"]), database_operations=0, runtime_acceptance=False)))
        return
    started = time.monotonic()
    layout, pins = admit_source()
    if args.check_source:
        print(json.dumps(dict(source_files=len(pins), database_operations=0, runtime_acceptance=False)))
        return
    if args.profile is None:
        parser.error("--run-synthetic-local requires --profile")
    factory = (BetaRecoveryDiagnostic if args.profile == "recovery-diagnostic" else
               BetaTamperRollback if args.profile == "current-tamper-rollback" else
               BetaOperationalBrowser if args.profile == "operational-browser" else
               BetaRecovery if args.profile == "populated-recovery" else
               partial(BetaBusiness, profile="count_agreement", current_tail=False) if args.profile == "hosted-release209" else
               partial(BetaBusiness, profile=args.profile))
    source_hash = pins[str(MANIFEST.relative_to(ROOT))]

    def bound_factory(*arguments):
        runtime = factory(*arguments)
        runtime.result.update(beta_candidate_source_sha256=source_hash, beta_candidate_profile=args.profile)
        return runtime

    if args.profile == STEPWISE_PROFILE:
        installation.TOTAL_SECONDS += STEPWISE_EXTRA_SECONDS
        installation.WORK_SECONDS += STEPWISE_EXTRA_SECONDS
    try:
        installation.execute_owned(layout, pins, started, bound_factory)
    except beta_recovery_diagnostic.DiagnosticComplete:
        if args.profile != "recovery-diagnostic":
            raise
        # A cleanup/deadline/source ExceptionGroup is deliberately not caught.
        # The persisted runner receipt remains passed=false, engineering_only.
        print(json.dumps(dict(engineering_native_error_captured=True, normal_acceptance=False)))


if __name__ == "__main__":
    main()
