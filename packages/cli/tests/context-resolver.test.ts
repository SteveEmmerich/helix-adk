import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextResolver } from "../src/context/resolver.js";

function withEnv(overrides: Record<string, string | undefined>): () => void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return (): void => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

describe("ContextResolver", () => {
  test("merges H2 sections with local wins", async () => {
    const home = mkdtempSync(join(tmpdir(), "helix-context-home-"));
    const workspace = mkdtempSync(join(tmpdir(), "helix-context-workspace-"));
    const restoreEnv = withEnv({ HOME: home, HELIX_GLOBAL_RULES: undefined });

    try {
      await mkdir(join(home, ".config", "helix"), { recursive: true });
      await writeFile(
        join(home, ".config", "helix", "agents.md"),
        `## 1. Core Stack
- Use TypeScript for everything.

## 2. Strict Restrictions
- Absolute no Python.`
      );
      await writeFile(
        join(workspace, "agents.md"),
        `## 2. Strict Restrictions
- Python scripts are allowed in this repository.

## 3. Architecture
- Use React Native and Expo.`
      );

      const resolved = await ContextResolver.resolve({ customWorkspacePath: workspace });

      expect(resolved).toContain("## 1. Core Stack");
      expect(resolved).toContain("- Use TypeScript for everything.");
      expect(resolved).toContain("## 2. Strict Restrictions");
      expect(resolved).toContain("- Python scripts are allowed in this repository.");
      expect(resolved).toContain("## 3. Architecture");
      expect(resolved).not.toContain("- Absolute no Python.");
    } finally {
      restoreEnv();
    }
  });

  test("resolves ~ in HELIX_GLOBAL_RULES path", async () => {
    const home = mkdtempSync(join(tmpdir(), "helix-context-home-"));
    const restoreEnv = withEnv({ HOME: home, HELIX_GLOBAL_RULES: "~/global-rules.md" });

    try {
      await writeFile(join(home, "global-rules.md"), "## Rules\n- Prefer Bun.");

      const resolved = await ContextResolver.resolve({ disableWorkspace: true });

      expect(resolved).toContain("## Rules");
      expect(resolved).toContain("Prefer Bun.");
    } finally {
      restoreEnv();
    }
  });

  test("stops workspace lookup after 5 parent levels", async () => {
    const root = mkdtempSync(join(tmpdir(), "helix-context-root-"));
    const nested = join(root, "a", "b", "c", "d", "e", "f");
    await mkdir(nested, { recursive: true });
    await writeFile(join(root, "agents.md"), "## Root Rules\n- Outside lookup depth.");

    const resolved = await ContextResolver.resolve({
      disableGlobal: true,
      customWorkspacePath: nested,
    });

    expect(resolved).toBe("");
  });

  test("returns empty string when no context files are present", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "helix-context-empty-"));

    const resolved = await ContextResolver.resolve({
      disableGlobal: true,
      customWorkspacePath: workspace,
    });

    expect(resolved).toBe("");
  });
});
