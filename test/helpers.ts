import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CliIO } from "../src/index.js";

export interface TestRepo {
  dir: string;
  git: (...args: string[]) => string;
  write: (path: string, content: string) => void;
  commit: (message: string) => void;
  remove: () => void;
}

/** A real git repository in a temp folder, on branch `main`. */
export function createRepo(prefix = "reusefirst-"): TestRepo {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args],
      { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  git("init", "-q", "-b", "main");
  return {
    dir,
    git,
    write,
    commit: (message) => {
      git("add", "-A", "-f");
      git("commit", "-q", "--allow-empty", "-m", message);
    },
    remove: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  };
}

/** Captures CLI output. */
export function captureIO(env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIO = { stdout: (t) => out.push(t), stderr: (t) => err.push(t), color: false, env };
  return { io, out: () => out.join("\n"), err: () => err.join("\n") };
}

export const MONEY_TS = `export function formatCurrency(value: number, currency: string = "USD"): string {
  const rounded: number = Math.round(value * 100) / 100;
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency });
  return formatter.format(rounded);
}

export function parseCurrency(input: string): number {
  const cleaned = input.replace(/[^0-9.-]/g, "");
  const parsed = Number.parseFloat(cleaned);
  if (Number.isNaN(parsed)) throw new Error(\`Not a price: \${input}\`);
  return Math.round(parsed * 100) / 100;
}
`;

/** formatCurrency() with every local renamed. */
export const PRICE_TS = `import { addTax } from "./tax";

export function formatPrice(amount: number, code: string = "USD"): string {
  const r = Math.round(amount * 100) / 100;
  const f = new Intl.NumberFormat("en-US", { style: "currency", currency: code });
  return f.format(r);
}
`;
