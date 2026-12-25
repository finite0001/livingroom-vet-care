"""Source inventory controls do not establish database acceptance."""
import copy
import json
import re
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import prefix_view as prefix


class BetaSourceTests(unittest.TestCase):
    def fixture(self, root):
        body = b"SELECT 1;\n"
        migration = root / "supabase/migrations" / prefix.BETA_MIGRATION
        migration.parent.mkdir(parents=True)
        migration.write_bytes(body)
        manifest = root / prefix.BETA_MANIFEST
        manifest.parent.mkdir(parents=True)
        value = dict(kind="beta-atomic-time-clock-cli210-source-v1", cli_version="2.118.0",
            prefix_migration_count=209, migration_count=210, migration=prefix.BETA_MIGRATION,
            database_operations=0, framing=dict(bytes=len(body), sha256=prefix.digest(body),
                statement_count=1, compact_array_sha256="a" * 64,
                postgres_array_sha256="b" * 64, postgres_array_bytes=13,
                statement_sha256s=["c" * 64]))
        manifest.write_text(json.dumps(value))
        return migration, manifest, value

    def test_separately_admitted_manifest_does_not_claim_runtime_acceptance(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            _, _, expected = self.fixture(root)
            self.assertEqual(prefix.beta210(root), expected)
            self.assertEqual(expected["database_operations"], 0)

    def test_source_edit_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            migration, _, _ = self.fixture(root)
            migration.write_text("SELECT 2;\n")
            with self.assertRaises(ValueError):
                prefix.beta210(root)

    def test_misnamed_or_incomplete_or_relabelled_manifest_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            _, manifest, original = self.fixture(root)
            changes = [dict(migration="20261106170001_other.sql"), dict(migration_count=211),
                       dict(prefix_migration_count=208), dict(database_operations=1)]
            for change in changes:
                with self.subTest(change=change):
                    value = {**original, **change}
                    manifest.write_text(json.dumps(value))
                    with self.assertRaises(ValueError):
                        prefix.beta210(root)
            value = copy.deepcopy(original)
            value["framing"]["statement_sha256s"] = []
            manifest.write_text(json.dumps(value))
            with self.assertRaises(ValueError):
                prefix.beta210(root)

    def test_unknown_extra_migration_is_rejected_before_beta_admission(self):
        migrations = list((prefix.ROOT / "supabase/migrations").glob("*.sql"))
        extra = prefix.ROOT / "supabase/migrations/20261106170001_unreviewed.sql"
        with patch.object(Path, "glob", return_value=iter([*migrations, extra])):
            with self.assertRaises(ValueError):
                prefix.canonical206(prefix.ROOT)

    def test_catalog_successor_is_exact_and_does_not_admit_source_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            migration = root / 'supabase/migrations' / prefix.CATALOG_MIGRATION
            migration.parent.mkdir(parents=True)
            migration.write_bytes(b'SELECT 1;\n')
            manifest = root / prefix.CATALOG_MANIFEST
            manifest.parent.mkdir(parents=True)
            value = dict(kind='catalog-drafts-cli212-source-v1',cli_version='2.118.0',
                prefix_migration_count=211,migration_count=212,migration=prefix.CATALOG_MIGRATION,
                database_operations=0,framing=dict(bytes=10,sha256=prefix.digest(migration.read_bytes()),
                    statement_count=1,compact_array_sha256='a'*64,postgres_array_sha256='b'*64,
                    postgres_array_bytes=13,statement_sha256s=['c'*64]))
            manifest.write_text(json.dumps(value))
            self.assertEqual(prefix.catalog212(root),value)
            migration.write_bytes(b'SELECT 2;\n')
            with self.assertRaises(ValueError):
                prefix.catalog212(root)
            migration.write_bytes(b'SELECT 1;\n')
            manifest.write_text(json.dumps({**value,'migration_count':213}))
            with self.assertRaises(ValueError):
                prefix.catalog212(root)

    def test_browser_driver_uses_the_current_acceptance_manifest(self):
        import beta_rehearsal as beta
        source = (prefix.ROOT / 'tests/controlled-drugs/run-beta-authenticated-count-finalize.mjs').read_text()
        self.assertIn(str(beta.MANIFEST.relative_to(prefix.ROOT)), source)
        self.assertNotIn("'scripts/narcotics-log/beta-candidate-source.json'", source)

    def test_workforce_successors_are_contiguous_and_exact(self):
        self.assertEqual(list(prefix.SUCCESSOR_STEPS), list(range(219, prefix.CURRENT_COUNT + 1)))
        self.assertEqual(list(prefix.SUCCESSOR_STEPS.values()), sorted(prefix.SUCCESSOR_STEPS.values()))
        for count, migration in prefix.WORKFORCE_STEPS.items():
            value = prefix.successor_manifest(prefix.ROOT, count)
            slug = migration[15:-4].replace('_', '-')
            with self.subTest(migration=migration), tempfile.TemporaryDirectory() as directory:
                root = Path(directory).resolve()
                source = root / 'supabase/migrations' / migration
                source.parent.mkdir(parents=True)
                source.write_bytes((prefix.ROOT / 'supabase/migrations' / migration).read_bytes())
                manifest = root / f'scripts/narcotics-log/{slug}-migration{count}.json'
                manifest.parent.mkdir(parents=True)
                manifest.write_text(json.dumps(value))
                self.assertEqual(prefix.successor_manifest(root, count), value)
                for change in (dict(prefix_migration_count=count - 2), dict(migration_count=count + 1),
                               dict(migration=prefix.CATALOG_MIGRATION), dict(database_operations=1)):
                    manifest.write_text(json.dumps({**value, **change}))
                    with self.assertRaises(ValueError):
                        prefix.successor_manifest(root, count)
                manifest.write_text(json.dumps(value))
                source.write_bytes(source.read_bytes() + b'SELECT 1;\n')
                with self.assertRaises(ValueError):
                    prefix.successor_manifest(root, count)

    def test_every_workforce_step_declares_exactly_the_tables_it_creates(self):
        import beta_rehearsal as beta
        self.assertEqual(set(beta.WORKFORCE_EFFECTS), set(prefix.WORKFORCE_STEPS))
        for count, migration in prefix.WORKFORCE_STEPS.items():
            with self.subTest(migration=migration):
                source = (prefix.ROOT / 'supabase/migrations' / migration).read_text()
                created = re.findall(r'^\s*create table (?:if not exists )?([a-z_]+\.[a-z_]+)', source, re.I | re.M)
                self.assertEqual(sorted(beta.WORKFORCE_EFFECTS[count]['additions']), sorted(created))

    def test_only_the_declared_number_of_existing_rows_may_be_replaced(self):
        import beta_rehearsal as beta
        a, b, c, d = (letter * 64 for letter in "abcd")
        preserve = beta.installation.preserve
        before = {"storage.buckets": [a, b], "public.kept": [c]}
        after = {"storage.buckets": [a, d], "public.kept": [c]}
        preserve(before, after, {}, {}, {"storage.buckets": 1})
        for replaced in (None, {"storage.buckets": 2}, {"public.kept": 1}, {"storage.buckets": 1, "public.kept": 1},
                         {"storage.buckets": 0}, {"public.unknown": 1}):
            with self.subTest(replaced=replaced), self.assertRaises(ValueError):
                preserve(before, after, {}, {}, replaced)
        with self.assertRaises(ValueError):
            preserve(before, {**after, "storage.buckets": [a]}, {}, {}, {"storage.buckets": 1})
        declared = {count: effect["replaced"] for count, effect in beta.WORKFORCE_EFFECTS.items() if "replaced" in effect}
        self.assertEqual(declared, {235: {"storage.buckets": 3}})
        source = (prefix.ROOT / "supabase/migrations" / prefix.WORKFORCE_STEPS[235]).read_text()
        self.assertEqual(len(re.findall(r"^update storage\.buckets ", source, re.M)), 3)

    def test_combined_effects_are_the_exact_total_of_every_step(self):
        import beta_rehearsal as beta
        step = lambda additions, appended=None, sequences=None: dict(
            additions=additions, appended=appended or {}, sequences=sequences)
        before = {"cron.jobid_seq": dict(last_value=1, is_called=False), "public.kept": dict(last_value=4, is_called=True)}
        ledger = "supabase_migrations.schema_migrations"
        self.assertEqual(beta.combined_effects([step({"public.new": 3})], before), ({"public.new": 3}, {ledger: 1}, before))
        additions, appended, sequences = beta.combined_effects([
            step({"public.new": 101}), step({}, {"public.new": 7, "cron.job": 1}, beta.workforce_sequences),
            step({"public.later": 0}, {"cron.job": 1})], before)
        self.assertEqual(additions, {"public.new": 108, "public.later": 0})
        self.assertEqual(appended, {ledger: 3, "cron.job": 2})
        self.assertEqual(sequences, {**before, "cron.jobid_seq": dict(last_value=1, is_called=True),
                                     "workforce.audit_id_seq": dict(last_value=1, is_called=False)})
        self.assertEqual(before["cron.jobid_seq"], dict(last_value=1, is_called=False))
        with self.assertRaises(ValueError):
            beta.combined_effects([step({"public.new": 0}), step({"public.new": 0})], before)
        self.assertIn(beta.STEPWISE_PROFILE, beta.PROFILES)

    def test_nonretryable_successor_is_exact_without_rewriting_prior_admission(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            migration = root / 'supabase/migrations' / prefix.NONRETRYABLE_CONFLICTS_MIGRATION
            migration.parent.mkdir(parents=True)
            migration.write_bytes(b'SELECT 1;\n')
            manifest = root / prefix.NONRETRYABLE_CONFLICTS_MANIFEST
            manifest.parent.mkdir(parents=True)
            original = dict(kind='nonretryable-conflicts-cli214-source-v1', cli_version='2.118.0',
                prefix_migration_count=213, migration_count=214, migration=prefix.NONRETRYABLE_CONFLICTS_MIGRATION,
                database_operations=0, framing=dict(bytes=10, sha256=prefix.digest(migration.read_bytes()),
                    statement_count=1, compact_array_sha256='a'*64, postgres_array_sha256='b'*64,
                    postgres_array_bytes=13, statement_sha256s=['c'*64]))
            manifest.write_text(json.dumps(original))
            self.assertEqual(prefix.nonretryable_conflicts214(root), original)
            migration.write_bytes(b'SELECT 2;\n')
            with self.assertRaises(ValueError):
                prefix.nonretryable_conflicts214(root)
            migration.write_bytes(b'SELECT 1;\n')
            for change in (dict(prefix_migration_count=212), dict(migration_count=215),
                           dict(migration=prefix.APPOINTMENT_RESTOCK_MIGRATION), dict(database_operations=1)):
                with self.subTest(change=change):
                    manifest.write_text(json.dumps({**original, **change}))
                    with self.assertRaises(ValueError):
                        prefix.nonretryable_conflicts214(root)

    def test_procedures_successor_is_exact_without_rewriting_prior_admission(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            migration = root / 'supabase/migrations' / prefix.PROCEDURES_MIGRATION
            migration.parent.mkdir(parents=True)
            migration.write_bytes(b'SELECT 1;\n')
            manifest = root / prefix.PROCEDURES_MANIFEST
            manifest.parent.mkdir(parents=True)
            original = dict(kind='procedures-catalog-cli215-source-v1', cli_version='2.118.0',
                prefix_migration_count=214, migration_count=215, migration=prefix.PROCEDURES_MIGRATION,
                database_operations=0, framing=dict(bytes=10, sha256=prefix.digest(migration.read_bytes()),
                    statement_count=1, compact_array_sha256='a'*64, postgres_array_sha256='b'*64,
                    postgres_array_bytes=13, statement_sha256s=['c'*64]))
            manifest.write_text(json.dumps(original))
            self.assertEqual(prefix.procedures215(root), original)
            migration.write_bytes(b'SELECT 2;\n')
            with self.assertRaises(ValueError):
                prefix.procedures215(root)
            migration.write_bytes(b'SELECT 1;\n')
            for change in (dict(prefix_migration_count=213), dict(migration_count=216),
                           dict(migration=prefix.NONRETRYABLE_CONFLICTS_MIGRATION), dict(database_operations=1)):
                with self.subTest(change=change):
                    manifest.write_text(json.dumps({**original, **change}))
                    with self.assertRaises(ValueError):
                        prefix.procedures215(root)


if __name__ == "__main__":
    unittest.main()
