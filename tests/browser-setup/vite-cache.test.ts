import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { resolveConfig } from "vite";
import playwright from "../../playwright.config.ts";

test("each browser-test server builds its dependencies in its own folder", async () => {
  // A shared folder lets one server overwrite the other's files, so a page can load
  // two copies of the dialog layer code and stop accepting clicks.
  const servers = [playwright.webServer].flat();
  assert.equal(servers.length, 2);
  const before = process.env.E2E_VITE_CACHE_DIR;
  const folders: string[] = [];
  try {
    for (const server of servers) {
      const file = server!.command.match(/--config (\S+)/)?.[1];
      assert.ok(file, "the server command names its Vite config");
      delete process.env.E2E_VITE_CACHE_DIR;
      Object.assign(process.env, { E2E_VITE_CACHE_DIR: server!.env?.E2E_VITE_CACHE_DIR ?? "" });
      folders.push(path.resolve((await resolveConfig({ configFile: file }, "serve")).cacheDir));
    }
  } finally {
    if (before === undefined) delete process.env.E2E_VITE_CACHE_DIR;
    else process.env.E2E_VITE_CACHE_DIR = before;
  }
  assert.notEqual(folders[0], folders[1]);
});
