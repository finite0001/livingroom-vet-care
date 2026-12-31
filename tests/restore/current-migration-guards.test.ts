import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import test from "node:test";
import ts from "typescript";

function migrationExpectations(source: string) {
  const file = ts.createSourceFile("guard.ts", source, ts.ScriptTarget.Latest, true);
  const expectations: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const [actual, expected] = node.arguments;
      if (actual && ts.isCallExpression(actual) && actual.expression.getText(file) === "sql") {
        const query = actual.arguments[0];
        if (query && ts.isStringLiteralLike(query)
          && /count\s*\(\s*\*\s*\)/i.test(query.text)
          && /\bsupabase_migrations\.schema_migrations\b/i.test(query.text)
          && expected && (ts.isStringLiteralLike(expected) || ts.isNumericLiteral(expected))) {
          expectations.push(expected.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return expectations;
}

test("migration inventory recognizes multiline runtime guards without matching other counts", () => {
  assert.deepEqual(migrationExpectations(`
    check(
      sql("select count(*)from supabase_migrations.schema_migrations;"),
      "202",
    );
    sqlCheck(sql("select count(*) from public.pets;"), "202");
    assert.equal(sql("SELECT COUNT (*) FROM supabase_migrations.schema_migrations"), 203);
  `), ["202", "203"]);
});

test("retained invoice and clinical runtimes keep their explicit historical 206 boundary", () => {
  // CI runs these unchanged runtimes in the admitted historical worktree.
  // The separate narcotics workflow verifies the complete current application.
  for (const directory of ["invoice-reminders", "clinical-audio", "clinical-notes", "clinical-dictation"]) {
    const source = readFileSync(new URL(`../${directory}/local-roundtrip.ts`, import.meta.url), "utf8");
    assert.deepEqual(migrationExpectations(source), ["206"],
      `${directory}/local-roundtrip.ts must match its historical owned migration inventory`);
  }
});

function migrationLatestExpectations(source: string) {
  const file = ts.createSourceFile("guard.ts", source, ts.ScriptTarget.Latest, true);
  const expectations: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const [actual, expected] = node.arguments;
      if (actual && ts.isCallExpression(actual) && actual.expression.getText(file) === "sql") {
        const query = actual.arguments[0];
        if (query && ts.isStringLiteralLike(query)
          && /max\s*\(\s*version\s*\)/i.test(query.text)
          && /\bsupabase_migrations\.schema_migrations\b/i.test(query.text)
          && expected && ts.isStringLiteralLike(expected)) expectations.push(expected.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return expectations;
}

test("latest migration guards recognize actual ledger queries and exclude other latest values", () => {
  assert.deepEqual(migrationLatestExpectations(`
    check(sql("select max(version)from supabase_migrations.schema_migrations;"), "20261022010000");
    check(sql("select max(version)from public.pets;"), "old");
  `), ["20261022010000"]);
});

test("current inventory preserves the exact historical releases and names each approved successor", () => {
  const inventory = readdirSync(new URL("../../supabase/migrations/", import.meta.url))
    .filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
  const candidate = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/release-candidate.json", import.meta.url), "utf8"));
  const operational = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/operational-release.json", import.meta.url), "utf8"));
  assert.equal(inventory.length, 259);
  assert.equal(candidate.migration_count, 208);
  assert.equal(candidate.prefix_migration_count, 206);
  assert.equal(inventory[205], "20261022010000_controlled_secondary_review_private.sql");
  assert.deepEqual(inventory.slice(206), [
    "20261027223535_controlled_record_review_workflows.sql",
    "20261027223544_narcotics_count_and_stock_workflows.sql",
    "20261028170038_narcotics_register_exports_and_recovery.sql",
    "20261106170000_atomic_time_clock_corrections.sql",
    "20261106173000_terminal_appointment_clinician.sql",
    "20261110181205_susan_inventory_catalog_setup.sql",
    "20261110203352_appointment_links_restock_alerts.sql",
    "20261112210000_nonretryable_visit_restock_conflicts.sql",
    "20261209000000_procedures_catalog.sql",
    "20261211000000_appointment_planned_procedures.sql",
    "20261211010000_encounter_appointment_plan.sql",
    "20261211020000_lab_order_procedure_provenance.sql",
    "20261212200503_procedure_services_and_reminders.sql",
    "20261212200506_procedure_billing.sql",
    "20261212200510_procedure_authorizations.sql",
    "20261212200514_procedure_communications.sql",
    "20261212201937_procedure_visit_review.sql",
    "20261212223200_payment_collection_preview.sql",
    "20261213034735_procedure_form_library.sql",
    "20261213150000_external_pharmacy_routing.sql",
    "20261213160000_prescription_report.sql",
    "20261213170000_prescription_seals.sql",
    "20261223100000_workforce_time_and_leave.sql",
    "20261223100100_workforce_people.sql",
    "20261224100000_scheduling_safety.sql",
    "20261224150000_recorded_payments.sql",
    "20261224160000_clinic_settings.sql",
    "20261224165000_clinic_day_fixes.sql",
    "20261224166000_security_fixes.sql",
    "20261224167000_message_recovery.sql",
    "20261224168000_records_release_signoff.sql",
    "20261224169000_role_limits.sql",
    "20261226230000_record_care_and_alerts.sql",
    "20261227180000_payroll_time_rules.sql",
    "20261227180100_payroll_sick_leave.sql",
    "20261227180200_pto_accrual.sql",
    "20261227180300_payroll_handoff.sql",
    "20261227180400_payroll_codes.sql",
    "20261227180500_employer_tax_settings.sql",
    "20261227180600_employee_tax_profiles.sql",
    "20261227180700_sensitive_store.sql",
    "20261227180800_approval_lock.sql",
    "20261227180900_paystubs_liabilities.sql",
    "20261227181000_deposits_filings.sql",
    "20261227181100_audit_chain.sql",
    "20261227181200_auditor_access.sql",
    "20261227181300_special_runs.sql",
    "20261227181400_payment_records.sql",
    "20261227181500_people_setup.sql",
    "20261227181600_payment_setup.sql",
    "20261227181700_filing_accounting.sql",
    "20261227181800_tax_year_readiness.sql",
    "20261227181900_older_reads_two_step.sql",
  ]);
  assert.deepEqual(Object.keys(candidate.migrations).sort(), inventory.slice(206, 208));
  assert.equal(operational.kind, "narcotics-operational-cli209-source-v1");
  assert.equal(operational.prefix_migration_count, 208);
  assert.equal(operational.migration_count, 209);
  assert.equal(operational.migration, inventory[208]);
  for (const name of inventory.slice(206, 208)) {
    const raw = readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url));
    assert.deepEqual(candidate.migrations[name], { bytes: raw.length, sha256: createHash("sha256").update(raw).digest("hex") });
  }
  const raw = readFileSync(new URL(`../../supabase/migrations/${operational.migration}`, import.meta.url));
  assert.equal(operational.framing.bytes, raw.length);
  assert.equal(operational.framing.sha256, createHash("sha256").update(raw).digest("hex"));
  for (const [count, kind] of [
    [210, "beta-atomic-time-clock-cli210-source-v1"],
    [211, "beta-terminal-appointment-cli211-source-v1"],
  ] as const) {
    const manifest = JSON.parse(readFileSync(new URL(`../../scripts/narcotics-log/beta-migration${count}.json`, import.meta.url), "utf8"));
    assert.equal(manifest.kind, kind);
    assert.equal(manifest.prefix_migration_count, count - 1);
    assert.equal(manifest.migration_count, count);
    assert.equal(manifest.migration, inventory[count - 1]);
    assert.equal(manifest.database_operations, 0);
    const betaRaw = readFileSync(new URL(`../../supabase/migrations/${manifest.migration}`, import.meta.url));
    assert.equal(manifest.framing.bytes, betaRaw.length);
    assert.equal(manifest.framing.sha256, createHash("sha256").update(betaRaw).digest("hex"));
  }
  const successor = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/appointment-restock-migration213.json", import.meta.url), "utf8"));
  assert.equal(successor.kind, "appointment-restock-cli213-source-v1");
  assert.equal(successor.prefix_migration_count, 212);
  assert.equal(successor.migration_count, 213);
  assert.equal(successor.migration, inventory[212]);
  assert.equal(successor.database_operations, 0);
  const successorRaw = readFileSync(new URL(`../../supabase/migrations/${successor.migration}`, import.meta.url));
  assert.equal(successor.framing.bytes, successorRaw.length);
  assert.equal(successor.framing.sha256, createHash("sha256").update(successorRaw).digest("hex"));
  const conflict = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/nonretryable-conflicts-migration214.json", import.meta.url), "utf8"));
  assert.equal(conflict.kind, "nonretryable-conflicts-cli214-source-v1");
  assert.equal(conflict.prefix_migration_count, 213);
  assert.equal(conflict.migration_count, 214);
  assert.equal(conflict.migration, inventory[213]);
  assert.equal(conflict.database_operations, 0);
  const conflictRaw = readFileSync(new URL(`../../supabase/migrations/${conflict.migration}`, import.meta.url));
  assert.equal(conflict.framing.bytes, conflictRaw.length);
  assert.equal(conflict.framing.sha256, createHash("sha256").update(conflictRaw).digest("hex"));
  const procedures = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/procedures-catalog-migration215.json", import.meta.url), "utf8"));
  assert.equal(procedures.kind, "procedures-catalog-cli215-source-v1");
  assert.equal(procedures.prefix_migration_count, 214);
  assert.equal(procedures.migration_count, 215);
  assert.equal(procedures.migration, inventory[214]);
  assert.equal(procedures.database_operations, 0);
  const proceduresRaw = readFileSync(new URL(`../../supabase/migrations/${procedures.migration}`, import.meta.url));
  assert.equal(procedures.framing.bytes, proceduresRaw.length);
  assert.equal(procedures.framing.sha256, createHash("sha256").update(proceduresRaw).digest("hex"));
  const appointmentProcedures = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/appointment-procedures-migration216.json", import.meta.url), "utf8"));
  assert.equal(appointmentProcedures.kind, "appointment-procedures-cli216-source-v1");
  assert.equal(appointmentProcedures.prefix_migration_count, 215);
  assert.equal(appointmentProcedures.migration_count, 216);
  assert.equal(appointmentProcedures.migration, inventory[215]);
  assert.equal(appointmentProcedures.database_operations, 0);
  const appointmentProceduresRaw = readFileSync(new URL(`../../supabase/migrations/${appointmentProcedures.migration}`, import.meta.url));
  assert.equal(appointmentProcedures.framing.bytes, appointmentProceduresRaw.length);
  assert.equal(appointmentProcedures.framing.sha256, createHash("sha256").update(appointmentProceduresRaw).digest("hex"));
  const encounterPlan = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/encounter-appointment-plan-migration217.json", import.meta.url), "utf8"));
  assert.equal(encounterPlan.kind, "encounter-appointment-plan-cli217-source-v1");
  assert.equal(encounterPlan.prefix_migration_count, 216);
  assert.equal(encounterPlan.migration_count, 217);
  assert.equal(encounterPlan.migration, inventory[216]);
  assert.equal(encounterPlan.database_operations, 0);
  const encounterPlanRaw = readFileSync(new URL(`../../supabase/migrations/${encounterPlan.migration}`, import.meta.url));
  assert.equal(encounterPlan.framing.bytes, encounterPlanRaw.length);
  assert.equal(encounterPlan.framing.sha256, createHash("sha256").update(encounterPlanRaw).digest("hex"));
  const labProvenance = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/lab-order-procedure-provenance-migration218.json", import.meta.url), "utf8"));
  assert.equal(labProvenance.kind, "lab-order-procedure-provenance-cli218-source-v1");
  assert.equal(labProvenance.prefix_migration_count, 217);
  assert.equal(labProvenance.migration_count, 218);
  assert.equal(labProvenance.migration, inventory[217]);
  assert.equal(labProvenance.database_operations, 0);
  const labProvenanceRaw = readFileSync(new URL(`../../supabase/migrations/${labProvenance.migration}`, import.meta.url));
  assert.equal(labProvenance.framing.bytes, labProvenanceRaw.length);
  assert.equal(labProvenance.framing.sha256, createHash("sha256").update(labProvenanceRaw).digest("hex"));
  for (const [i, migration] of inventory.slice(218).entries()) {
    const count = i + 219;
    const label = migration.slice(15, -4).replace(/_/g, "-");
    const proof = JSON.parse(readFileSync(new URL(`../../scripts/narcotics-log/${label}-migration${count}.json`, import.meta.url), "utf8"));
    const raw = readFileSync(new URL(`../../supabase/migrations/${migration}`, import.meta.url));
    assert.equal(proof.kind, `${label}-cli${count}-source-v1`);
    assert.equal(proof.migration, migration);
    assert.equal(proof.prefix_migration_count, count - 1);
    assert.equal(proof.migration_count, count);
    assert.equal(proof.cli_version, "2.118.0");
    assert.equal(proof.database_operations, 0);
    assert.equal(proof.framing.bytes, raw.length);
    assert.equal(proof.framing.sha256, createHash("sha256").update(raw).digest("hex"));
  }
  const catalog = JSON.parse(readFileSync(new URL("../../scripts/narcotics-log/catalog-migration212.json", import.meta.url), "utf8"));
  assert.equal(catalog.kind, "catalog-drafts-cli212-source-v1");
  assert.equal(catalog.prefix_migration_count, 211);
  assert.equal(catalog.migration_count, 212);
  assert.equal(catalog.migration, inventory[211]);
  assert.equal(catalog.database_operations, 0);
  const catalogRaw = readFileSync(new URL(`../../supabase/migrations/${catalog.migration}`, import.meta.url));
  assert.equal(catalog.framing.bytes, catalogRaw.length);
  assert.equal(catalog.framing.sha256, createHash("sha256").update(catalogRaw).digest("hex"));
});

test("retained scalar ledger guards require historical 206 and its exact version", () => {
  for (const path of ["invoice-reminders/local-roundtrip.ts", "clinical-audio/local-roundtrip.ts",
    "clinical-notes/local-roundtrip.ts", "clinical-dictation/local-roundtrip.ts",
    "clinical-calls/local-roundtrip.ts", "clinical-recap/local-roundtrip.ts",
    "inventory/stock-writer-local.ts", "imaging/local-roundtrip.ts",
    "scheduling/operational-reconciliation-local.ts", "controlled-drugs/native-local.ts"]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.deepEqual(migrationExpectations(source), ["206"], `${path} current count`);
    assert.deepEqual(migrationLatestExpectations(source), ["20261022010000"], `${path} current version`);
  }
});

function objectInventoryExpectations(source: string) {
  const file = ts.createSourceFile("guard.ts", source, ts.ScriptTarget.Latest, true);
  const values: Array<Record<string, string>> = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const [actual, expected] = node.arguments;
      if (actual?.getText(file).includes("supabase_migrations.schema_migrations")
        && expected && ts.isObjectLiteralExpression(expected)) {
        const value: Record<string, string> = {};
        for (const property of expected.properties) {
          if (ts.isPropertyAssignment(property)
            && (ts.isStringLiteralLike(property.initializer) || ts.isNumericLiteral(property.initializer))) {
            value[property.name.getText(file)] = property.initializer.text;
          }
        }
        values.push(value);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return values;
}

test("operational task object guard retains exact canonical count and latest version", () => {
  const source = readFileSync(new URL("../scheduling/operational-tasks-local.ts", import.meta.url), "utf8");
  assert.deepEqual(objectInventoryExpectations(source), [{ count: "206", latest: "20261022010000" }]);
  assert.deepEqual(objectInventoryExpectations(`check(JSON.parse(sql("select count(*)from public.pets")), {count: 204,latest: "old"});`), []);
});

function undeclaredMigrationGuardCallees(source: string) {
  const file = ts.createSourceFile("guard.ts", source, ts.ScriptTarget.Latest, true);
  const declared = new Set<string>();
  const guardCallees: string[] = [];
  function visit(node: ts.Node) {
    if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node))
      && node.name && ts.isIdentifier(node.name)) declared.add(node.name.text);
    if (ts.isImportSpecifier(node) || ts.isImportClause(node)) {
      if (node.name) declared.add(node.name.text);
    }
    if (ts.isCallExpression(node)) {
      const actual = node.arguments[0];
      if (actual && ts.isCallExpression(actual) && actual.expression.getText(file) === "sql") {
        const query = actual.arguments[0];
        if (query && ts.isStringLiteralLike(query)
          && /\bsupabase_migrations\.schema_migrations\b/i.test(query.text)) {
          guardCallees.push(node.expression.getText(file));
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return guardCallees.filter((name) => !declared.has(name));
}

test("ledger guard assertions reject undeclared helpers even when their expected count is correct", () => {
  const source = `
    const sqlCheck = (actual: unknown, expected: unknown) => {};
    sqlCheck(sql("select count(*)from supabase_migrations.schema_migrations;"), "206");
    Check(sql("select max(version)from supabase_migrations.schema_migrations;"), "20261022010000");
  `;
  assert.deepEqual(migrationExpectations(source), ["206"]);
  assert.deepEqual(migrationLatestExpectations(source), ["20261022010000"]);
  assert.deepEqual(undeclaredMigrationGuardCallees(source), ["Check"]);
  assert.deepEqual(undeclaredMigrationGuardCallees(source.replace("    Check(", "    sqlCheck(")), []);
});

test("every current ledger scalar assertion uses an actually declared helper", () => {
  for (const path of ["invoice-reminders/local-roundtrip.ts", "clinical-audio/local-roundtrip.ts",
    "clinical-notes/local-roundtrip.ts", "clinical-dictation/local-roundtrip.ts",
    "clinical-calls/local-roundtrip.ts", "clinical-recap/local-roundtrip.ts",
    "inventory/stock-writer-local.ts", "imaging/local-roundtrip.ts",
    "scheduling/operational-reconciliation-local.ts", "controlled-drugs/native-local.ts"]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.deepEqual(undeclaredMigrationGuardCallees(source), [], `${path} must execute a declared assertion helper`);
  }
});

interface ReceiptCounterContract {
  countedGuards: number;
  helper: string;
  counter: string;
}

function ledgerCounterContract(source: string): ReceiptCounterContract {
  const file = ts.createSourceFile("producer.ts", source, ts.ScriptTarget.Latest, true);
  const helpers: string[] = [];
  const counters = new Map<string, string>();
  function visit(node: ts.Node) {
    const body = ts.isFunctionDeclaration(node) ? node.body
      : ts.isVariableDeclaration(node) && node.initializer
        && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
        ? node.initializer.body : undefined;
    if (body && (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node))
      && node.name && ts.isIdentifier(node.name)) {
      const increments: string[] = [];
      function increment(child: ts.Node) {
        if ((ts.isPostfixUnaryExpression(child) || ts.isPrefixUnaryExpression(child))
          && child.operator === ts.SyntaxKind.PlusPlusToken && ts.isIdentifier(child.operand)) {
          increments.push(child.operand.text);
        }
        ts.forEachChild(child, increment);
      }
      increment(body);
      if (increments.length === 1) counters.set(node.name.text, increments[0]!);
    }
    if (ts.isCallExpression(node) && node.arguments.length >= 2) {
      let actual = node.arguments[0];
      if (actual && ts.isCallExpression(actual) && actual.expression.getText(file) === "JSON.parse") actual = actual.arguments[0];
      if (actual && ts.isCallExpression(actual) && actual.expression.getText(file) === "sql") {
        const query = actual.arguments[0];
        if (query && ts.isStringLiteralLike(query)
          && /\bsupabase_migrations\.schema_migrations\b/i.test(query.text)) {
          assert.ok(ts.isIdentifier(node.expression), "Ledger receipt helper must be a declared identifier");
          helpers.push(node.expression.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(helpers.length > 0);
  assert.equal(new Set(helpers).size, 1, "Ledger assertions must increment the same receipt counter");
  const helper = helpers[0]!;
  const counter = counters.get(helper);
  assert.ok(counter, "Each ledger assertion helper must increment exactly one receipt counter once");
  return { countedGuards: helpers.length, helper, counter };
}

function receiverApiCount(source: string, variable: string) {
  const matches = [...source.matchAll(new RegExp(`\\b${variable}\\[['"]api_checks['"]\\]\\s*==\\s*(\\d+)`, "g"))];
  assert.equal(matches.length, 1, "Exactly one strict receiver receipt-count comparison required");
  return Number(matches[0]![1]);
}

test("exact receipt counters follow counted ledger guards in all affected strict receivers", () => {
  // Released #288 observed totals included one migration-count assertion. The
  // non-ledger workloads are unchanged; canonical promotion adds one counted
  // latest-version assertion. These are receipt checks, not HTTP request counts.
  const contracts = [
    { producer: "scheduling/operational-reconciliation-local.ts", receiver: "scheduling/disposable.py", variable: "receipt", nonLedger: 41, helper: "check", counter: "checks" },
    { producer: "controlled-drugs/native-local.ts", receiver: "scheduling/disposable.py", variable: "controlled_receipt", nonLedger: 27, helper: "receipt", counter: "checks" },
    { producer: "inventory/stock-writer-local.ts", receiver: "prescriptions/native-disposable.py", variable: "stock_api", nonLedger: 39, helper: "check", counter: "checks" },
  ];
  for (const contract of contracts) {
    const producer = readFileSync(new URL(`../${contract.producer}`, import.meta.url), "utf8");
    const receiver = readFileSync(new URL(`../${contract.receiver}`, import.meta.url), "utf8");
    const actual = ledgerCounterContract(producer);
    assert.deepEqual(actual, { countedGuards: 2, helper: contract.helper, counter: contract.counter });
    const expected = contract.nonLedger + actual.countedGuards;
    assert.equal(receiverApiCount(receiver, contract.variable), expected, `${contract.producer} receiver must include both counted ledger assertions`);
    assert.notEqual(receiverApiCount(receiver, contract.variable), expected - 1, "The prior count must be rejected");
  }
});

test("receipt contract detects a newly counted assertion and refuses stale or weak receiver checks", () => {
  const producer = `const check = (a: unknown,b: unknown) => { checks++; };
    check(sql("select count(*)from supabase_migrations.schema_migrations;"), "206");
    check(sql("select max(version)from supabase_migrations.schema_migrations;"), "20261022010000");`;
  const contract = ledgerCounterContract(producer);
  assert.equal(contract.countedGuards, 2);
  assert.equal(receiverApiCount("assert receipt['api_checks']==43 and receipt['passed']", "receipt"), 41 + contract.countedGuards);
  assert.notEqual(receiverApiCount("assert receipt['api_checks']==42", "receipt"), 41 + contract.countedGuards);
  assert.throws(() => receiverApiCount("assert receipt['api_checks']>=42", "receipt"));
  const added = producer + '\ncheck(sql("select min(version)from supabase_migrations.schema_migrations;"), "old");';
  assert.equal(ledgerCounterContract(added).countedGuards, 3);
  assert.notEqual(43, 41 + ledgerCounterContract(added).countedGuards);
  assert.throws(() => ledgerCounterContract(producer.replace('checks++;', 'checks++; other++;')));
});

test("all eleven changed ledger guards retain their exact receipt-counter destination", () => {
  const expected = [
    ["invoice-reminders/local-roundtrip.ts", "check", "checks", 2],
    ["clinical-audio/local-roundtrip.ts", "sqlCheck", "sqlChecks", 2],
    ["clinical-notes/local-roundtrip.ts", "apiCheck", "apiChecks", 2],
    ["clinical-dictation/local-roundtrip.ts", "sqlCheck", "sqlChecks", 2],
    ["clinical-calls/local-roundtrip.ts", "check", "apiChecks", 2],
    ["clinical-recap/local-roundtrip.ts", "check", "apiChecks", 2],
    ["inventory/stock-writer-local.ts", "check", "checks", 2],
    ["imaging/local-roundtrip.ts", "check", "apiChecks", 2],
    ["scheduling/operational-reconciliation-local.ts", "check", "checks", 2],
    ["controlled-drugs/native-local.ts", "receipt", "checks", 2],
    // This existing assertion gained a new expected object, not another call.
    ["scheduling/operational-tasks-local.ts", "check", "checks", 1],
  ] as const;
  for (const [path, helper, counter, countedGuards] of expected) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.deepEqual(ledgerCounterContract(source), { countedGuards, helper, counter }, path);
  }
});
