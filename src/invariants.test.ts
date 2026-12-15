import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const invariants = readFileSync(new URL("../docs/invariants.md", import.meta.url), "utf8");

describe("receiver invariants spec", () => {
  it("names who may call the arrival path and how hookData is proven", () => {
    expect(invariants).toMatch(/I7 Proven arrival[^\n]*receive_message/);
  });

  it("rules out an admin and an upgrade path", () => {
    expect(invariants).toMatch(/I8 No admin, no upgrade[^\n]*update_current_contract_wasm/);
    expect(invariants).not.toMatch(/admin included/);
  });
});
