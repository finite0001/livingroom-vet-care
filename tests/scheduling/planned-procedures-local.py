"""Exercise the canonical booking RPC and procedure migration in disposable PostgreSQL."""
from contextlib import contextmanager
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import uuid

MIGRATIONS = Path(__file__).resolve().parents[2] / "supabase/migrations"
NAME = "lrv-planned-procedures-" + uuid.uuid4().hex[:12]


def run(*arguments, body=None):
    return subprocess.run(arguments, input=body, text=True, check=True, capture_output=True).stdout


@contextmanager
def temporary_database(native):
    if native:
        with TemporaryDirectory(prefix="lrv-planned-procedures-") as directory:
            data = str(Path(directory) / "db")
            run("initdb", "-D", data, "--no-locale", "--encoding=UTF8", "-A", "trust")
            run("pg_ctl", "-D", data, "-l", str(Path(directory) / "postgres.log"),
                "-o", f"-h '' -k '{directory}'", "-w", "start")
            try:
                yield ("psql", "-h", directory, "-d", "postgres")
            finally:
                run("pg_ctl", "-D", data, "-m", "immediate", "-w", "stop")
        return
    run("docker", "run", "--rm", "-d", "--name", NAME, "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:17-alpine")
    try:
        yield ("docker", "exec", "-i", NAME, "psql", "-U", "postgres")
    finally:
        run("docker", "rm", "-f", NAME)


def definitions(source, names):
    return "\n".join(re.search(r"create function public\." + name + r"\(.*?\$\$;", source, re.S).group()
                     for name in names.split())


def migration_fixture(name, *migration_names):
    fixture_source = Path(__file__).with_name(name).read_text()
    for migration_name in migration_names:
        reference = r"\ir ../../supabase/migrations/" + migration_name
        if fixture_source.count(reference) != 1:
            raise RuntimeError(f"Expected one reference to {migration_name} in {name}")
        fixture_source = fixture_source.replace(reference, (MIGRATIONS / migration_name).read_text())
    return fixture_source


catalog = (MIGRATIONS / "20261013181721_appointment_catalog_and_bindings.sql").read_text()
native = (MIGRATIONS / "20260916055043_native_prescriptions_lifecycle.sql").read_text()
fixture = """
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users(id uuid primary key);
create function public.clinical_require_staff() returns uuid language sql as $$select '00000000-0000-4000-8000-000000000001'::uuid$$;
create function public.care_eligibility_lock() returns void language sql as $$select pg_advisory_xact_lock(2)$$;
create table pets(id uuid primary key, client_id uuid not null, species text);
create table user_roles(user_id uuid, role text);
create type appointment_status as enum ('SCHEDULED','CONFIRMED','COMPLETED','CANCELLED','NO_SHOW');
create table appointments(id uuid primary key, version integer, pet_id uuid, visit_type text);
create function public.audit_trigger_fn() returns trigger language plpgsql as $$begin return new; end$$;
create function public.is_active_staff(uuid) returns boolean language sql as $$select true$$;
create function auth.uid() returns uuid language sql as $$select public.clinical_require_staff()$$;
create function public.save_appointment_before_catalog(uuid,uuid,integer,uuid,uuid,timestamptz,integer,text,appointment_status,uuid,text,text,integer,integer,text,text,integer[])
returns appointments language sql as $$
  insert into appointments(id,version,pet_id,visit_type) values($2, coalesce($3,0)+1, $5, $11)
  on conflict(id) do update set version=excluded.version, pet_id=excluded.pet_id, visit_type=excluded.visit_type returning *
$$;
"""

try:
    with temporary_database("--native" in sys.argv[1:]) as client:
        def sql(body):
            return run(*client, "-XqAt", "-v", "ON_ERROR_STOP=1", body=body)

        for _ in range(100):
            # The container restarts PostgreSQL once during its first start.
            if client[0] != "docker" or "PostgreSQL init process complete" in run("docker", "logs", NAME):
                try:
                    sql("select 1;")
                    break
                except subprocess.CalledProcessError:
                    pass
            time.sleep(.3)
        else:
            raise RuntimeError("Disposable PostgreSQL did not start")
        print(sql(migration_fixture("encounter-appointment-plan-local.sql",
                                    "20261211010000_encounter_appointment_plan.sql")).strip())
        print(sql(migration_fixture("lab-order-provenance-local.sql",
                                    "20261211020000_lab_order_procedure_provenance.sql")).strip())
        sql(fixture + catalog[:catalog.index("create function public.appointment_catalog_audit")]
            + definitions(native, "native_rx_keys native_rx_text native_rx_uuid")
            + definitions(catalog, "appointment_catalog_integer appointment_catalog_strings appointment_catalog_instant "
                          "validate_appointment_catalog_definition save_catalog_appointment recover_catalog_appointment "
                          "read_appointment_catalog_binding")
            + (MIGRATIONS / "20261013214300_catalog_patient_eligibility_lock.sql").read_text()
            + (MIGRATIONS / "20261209000000_procedures_catalog.sql").read_text()
            + (MIGRATIONS / "20261211000000_appointment_planned_procedures.sql").read_text())
        print(sql(Path(__file__).with_name("planned-procedures-local.sql").read_text()).strip())
except subprocess.CalledProcessError as error:
    raise SystemExit(error.stderr) from error
