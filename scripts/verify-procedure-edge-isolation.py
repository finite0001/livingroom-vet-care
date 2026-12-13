"""Bundle each private visit handoff with only its own files and shared code."""
from pathlib import Path
import shutil
import subprocess
import tempfile

functions = Path(__file__).resolve().parents[1] / "supabase/functions"
for slug in ("procedure-authorization", "prescription-verification", "dispatch-outbox", "prepare-payment-delivery"):
    with tempfile.TemporaryDirectory(prefix="lrv-visit-edge-") as temporary:
        isolated = Path(temporary)
        for folder in ("_shared", slug):
            shutil.copytree(functions / folder, isolated / folder)
        entry = isolated / slug / "index.ts"
        config = isolated / slug / "deno.json"
        lock = isolated / slug / "deno.lock"
        if not config.is_file() or not lock.is_file():
            raise ValueError(f"Missing deployment config or dependency lock for {slug}")
        options = ["--frozen", "--config", str(config)]
        subprocess.run(["deno", "check", *options, str(entry)], cwd=isolated, check=True)
        subprocess.run(
            ["deno", "bundle", *options, "--platform", "deno",
             "--output", str(isolated / "handler.js"), str(entry)],
            cwd=isolated,
            check=True,
        )
        print(f"Isolated frozen check and bundle passed for {slug}", flush=True)
