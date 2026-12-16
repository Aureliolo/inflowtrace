import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "hh-invalid-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

it("reports an invalid Hardhat config as a config error, not a crash", () => {
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "junction");
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(
    join(dir, "hardhat.config.js"),
    'export default { solidity: { version: 123 }, networks: { sepolia: { type: "http", url: 42 } } };',
  );
  const cli = resolve("node_modules/hardhat/dist/src/cli.js");
  const run = spawnSync(process.execPath, [cli, "build"], { cwd: dir, encoding: "utf8" });
  const out = run.stdout + run.stderr;
  expect(out).toContain("HHE15");
  expect(out).toContain("config.networks.sepolia.url");
  expect(out).not.toContain("unexpected error");
});
