import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const invariants = readFileSync(new URL("../docs/invariants.md", import.meta.url), "utf8");

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const deployment = readFileSync(new URL("../docs/deployment.md", import.meta.url), "utf8");

describe("README wasm verification", () => {
  it("names the exact toolchain that the wasm hash depends on", () => {
    expect(deployment).toMatch(/exactly stellar CLI 30\.0\.1, Rust 1\.99\.1/);
  });
});

describe("README quick start", () => {
  it("opens with the three minute path before any long section", () => {
    const at = readme.indexOf("## Try it in three minutes");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(readme.indexOf("## How it works"));
    const block = readme.slice(at, readme.indexOf("## Run it locally"));
    expect(block).toContain("https://inflowtrace.pages.dev");
    expect(block).toContain("npm run demo");
    expect(block).toContain("https://inflowtrace.pages.dev/#sandbox");
    expect(block).not.toContain("settle a stray yourself");
  });

  it("runs the guard on the stranded plan inside the three minutes", () => {
    const block = readme.slice(readme.indexOf("## Try it in three minutes"), readme.indexOf("## Run it locally"));
    expect(block).toContain("npm run guard -- examples/plan-stranded.json");
  });

  it("limits the guard claim to an inbound burn plan and links the deployment doc", () => {
    expect(readme).toContain("refuses an inbound burn plan that would strand");
    expect(readme).toContain("[docs/deployment.md](docs/deployment.md)");
  });

  it("keeps the README short and links the long reference", () => {
    expect(readme.length).toBeLessThan(30000);
    for (const doc of ["reference", "deployment", "market"]) expect(readme).toContain(`docs/${doc}.md`);
  });

  it("names each newer rival in the comparison", () => {
    for (const name of ["ClearRail", "Orbit Treasury Arena", "Scrub"]) expect(readme).toContain(`**${name}**`);
  });
});

describe("receiver invariants spec", () => {
  it("names who may call the arrival path and how hookData is proven", () => {
    expect(invariants).toMatch(/I7 Proven arrival[^\n]*receive_message/);
  });

  it("rules out an admin and an upgrade path", () => {
    expect(invariants).toMatch(/I8 No admin, no upgrade[^\n]*update_current_contract_wasm/);
    expect(invariants).not.toMatch(/admin included/);
  });
});
