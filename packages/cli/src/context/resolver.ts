import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export interface ContextOptions {
  disableGlobal?: boolean;
  disableWorkspace?: boolean;
  customGlobalPath?: string;
  customWorkspacePath?: string;
}

interface ParsedContext {
  readonly preamble: string;
  readonly order: string[];
  readonly sections: Map<string, string>;
}

export class ContextResolver {
  readonly #options: ContextOptions;

  public constructor(options: ContextOptions = {}) {
    this.#options = options;
  }

  public static async resolve(options: ContextOptions = {}): Promise<string> {
    const resolver = new ContextResolver(options);
    return resolver.resolve();
  }

  public async resolve(): Promise<string> {
    const globalContent = this.#options.disableGlobal
      ? ""
      : await resolveGlobalContent(this.#options);
    const workspaceContent = this.#options.disableWorkspace
      ? ""
      : await resolveWorkspaceContent(this.#options);

    if (!globalContent && !workspaceContent) {
      debug("No global or workspace context file found. Continuing with base system prompt.");
      return "";
    }

    return mergeContext(globalContent, workspaceContent);
  }
}

function mergeContext(globalContent: string, workspaceContent: string): string {
  const globalParsed = parseSections(globalContent);
  const workspaceParsed = parseSections(workspaceContent);

  const mergedPreamble = [globalParsed.preamble, workspaceParsed.preamble]
    .filter((part) => part.length > 0)
    .join("\n\n");

  const mergedOrder: string[] = [...globalParsed.order];
  const mergedSections = new Map(globalParsed.sections);

  for (const header of workspaceParsed.order) {
    mergedSections.set(header, workspaceParsed.sections.get(header) ?? "");
    if (!globalParsed.sections.has(header)) {
      mergedOrder.push(header);
    }
  }

  const sectionContent = mergedOrder
    .map((header) => mergedSections.get(header) ?? "")
    .filter((part) => part.length > 0)
    .join("\n\n");

  const merged = [mergedPreamble, sectionContent].filter((part) => part.length > 0).join("\n\n");
  return merged.trim();
}

function parseSections(content: string): ParsedContext {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const preamble: string[] = [];
  const order: string[] = [];
  const sections = new Map<string, string>();

  let currentHeader: string | undefined;
  let currentLines: string[] = [];

  const flushCurrent = (): void => {
    if (!currentHeader) return;
    sections.set(currentHeader, currentLines.join("\n").trim());
    order.push(currentHeader);
    currentHeader = undefined;
    currentLines = [];
  };

  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      flushCurrent();
      currentHeader = match[1];
      currentLines = [line];
      continue;
    }
    if (currentHeader) {
      currentLines.push(line);
    } else {
      preamble.push(line);
    }
  }

  flushCurrent();
  return { preamble: preamble.join("\n").trim(), order, sections };
}

async function resolveGlobalContent(options: ContextOptions): Promise<string> {
  const envGlobalRules = process.env.HELIX_GLOBAL_RULES?.trim();
  if (envGlobalRules) {
    if (looksLikeMarkdownContent(envGlobalRules)) {
      return envGlobalRules;
    }
    const fromEnvPath = await readFileIfPresent(envGlobalRules);
    if (fromEnvPath) {
      return fromEnvPath;
    }
    debug(`HELIX_GLOBAL_RULES path was not readable: ${envGlobalRules}`);
  }

  const configuredPath = options.customGlobalPath ?? "~/.config/helix/agents.md";
  return (await readFileIfPresent(configuredPath)) ?? "";
}

async function resolveWorkspaceContent(options: ContextOptions): Promise<string> {
  if (options.customWorkspacePath) {
    const expanded = expandPath(options.customWorkspacePath);
    const fileCandidate = await readFileIfPresent(expanded);
    if (fileCandidate) {
      return fileCandidate;
    }
    const pathInfo = await pathType(expanded);
    if (pathInfo === "dir") {
      return (await findWorkspaceRules(expanded)) ?? "";
    }
    return "";
  }

  return (await findWorkspaceRules(process.cwd())) ?? "";
}

async function findWorkspaceRules(startDir: string): Promise<string | undefined> {
  let currentDir = expandPath(startDir);
  for (let depth = 0; depth <= 5; depth++) {
    const agentsPath = join(currentDir, "agents.md");
    const agentsContent = await readFileIfPresent(agentsPath);
    if (agentsContent) return agentsContent;

    const cursorRulesPath = join(currentDir, ".cursorrules");
    const cursorRulesContent = await readFileIfPresent(cursorRulesPath);
    if (cursorRulesContent) return cursorRulesContent;

    const parent = dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }
  return undefined;
}

async function readFileIfPresent(filePath: string): Promise<string | undefined> {
  const expandedPath = expandPath(filePath);
  try {
    await access(expandedPath);
    const content = await readFile(expandedPath, "utf-8");
    return content.trim().length > 0 ? content.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function pathType(pathValue: string): Promise<"file" | "dir" | "missing"> {
  try {
    const info = await stat(pathValue);
    if (info.isFile()) return "file";
    if (info.isDirectory()) return "dir";
    return "missing";
  } catch {
    return "missing";
  }
}

function expandPath(pathValue: string): string {
  const homePath = process.env.HOME ?? process.env.USERPROFILE ?? homedir();
  if (pathValue === "~") {
    return homePath;
  }
  if (pathValue.startsWith("~/") || pathValue.startsWith("~\\")) {
    return join(homePath, pathValue.slice(2));
  }
  if (isAbsolute(pathValue)) {
    return pathValue;
  }
  return resolve(pathValue);
}

function looksLikeMarkdownContent(value: string): boolean {
  return value.includes("\n") || value.startsWith("## ");
}

function debug(message: string): void {
  if (!process.env.HELIX_DEBUG) return;
  process.stderr.write(`[hlx:context] ${message}\n`);
}
