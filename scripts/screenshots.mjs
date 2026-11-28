// Renders reusefirst/assets/demo.png and assets/cli.png from a REAL run of the built CLI
// on a small demo repository where a branch adds formatPrice(), a copy of formatCurrency().
// Usage: node scripts/screenshots.mjs   (after `npm run build`)
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const PKG = "c:/Users/mypc/OneDrive/Documents/npm/packages/reusefirst";
const require = createRequire(`${PKG}/package.json`);
const puppeteer = require("c:/Users/mypc/OneDrive/Documents/npm/packages/mage2devs/squishfly/node_modules/puppeteer-core");
const sharp = require("c:/Users/mypc/OneDrive/Documents/npm/packages/mage2devs/favikon/node_modules/sharp");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const CLI = `${PKG}/dist/cli.js`;

// ---------- Demo repository ----------
const repo = mkdtempSync(join(tmpdir(), "reusefirst-demo-"));
const git = (...args) =>
  execFileSync("git", ["-c", "user.name=Demo", "-c", "user.email=demo@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], {
    cwd: repo,
    encoding: "utf8",
  });
const write = (path, content) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};

git("init", "-q", "-b", "main");
write(
  "src/utils/money.ts",
  `export function formatCurrency(value: number, currency = "USD"): string {
  const cents = Math.round(value * 100) / 100;
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency });
  return formatter.format(cents);
}
`,
);
write(
  "src/cart/cart.ts",
  `export function cartTotal(items: { price: number; quantity: number }[]): number {
  let total = 0;
  for (const item of items) total += item.price * item.quantity;
  return Math.round(total * 100) / 100;
}
`,
);
git("add", "-A");
git("commit", "-q", "-m", "base");
git("checkout", "-q", "-b", "feature/checkout");
write(
  "src/checkout/price.ts",
  `// Added by an AI assistant for the checkout page
export function formatPrice(amount: number, code = "USD"): string {
  const rounded = Math.round(amount * 100) / 100;
  const fmt = new Intl.NumberFormat("en-US", { style: "currency", currency: code });
  return fmt.format(rounded);
}

export function applyDiscount(total: number, percent: number): number {
  if (percent <= 0 || percent >= 100) return total;
  const discounted = total - (total * percent) / 100;
  return Math.max(0, Math.round(discounted * 100) / 100);
}
`,
);
git("add", "-A");
git("commit", "-q", "-m", "checkout prices");

const cli = (...args) => {
  try {
    return execFileSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  } catch (error) {
    return error.stdout;
  }
};
const report = JSON.parse(cli("--base", "main", "--format", "json"));
const terminal = cli("--base", "main");
const finding = report.findings[0];
if (report.findings.length !== 1 || finding.function.name !== "formatPrice" || finding.existing.name !== "formatCurrency") {
  throw new Error(`unexpected report: ${JSON.stringify(report, null, 2)}`);
}
console.log(terminal);

const snippet = (ref) =>
  readFileSync(join(repo, ref.file), "utf8")
    .split("\n")
    .slice(ref.line - 1, ref.endLine)
    .join("\n");
const newCode = snippet(finding.function);
const oldCode = snippet(finding.existing);
rmSync(repo, { recursive: true, force: true });

// ---------- HTML ----------
const FONT = `"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif`;
const MONO = `"Cascadia Mono",Consolas,monospace`;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Tiny TS highlighter: keywords, strings, numbers. */
const highlight = (code) =>
  esc(code)
    .replace(/(&quot;|")(.*?)\1/g, '<span class="s">"$2"</span>')
    .replace(/\b(export|function|const|return|new|let|for|of)\b/g, '<span class="k">$1</span>')
    .replace(/\b(number|string)\b/g, '<span class="t">$1</span>')
    .replace(/\b(\d+)\b/g, '<span class="n">$1</span>');

const pct = (s) => `${Math.floor(s * 100)}%`;
const tick = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

const demoHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:transparent}
#card{width:916px;box-sizing:border-box;padding:32px 28px 28px;background:#fff;border-radius:24px;font-family:${FONT};color:#0f172a}
.top{display:flex;justify-content:space-between;align-items:flex-start}
h1{margin:0;font-size:25px;font-weight:800;letter-spacing:-.3px}
.sub{margin:8px 0 0;color:#475569;font-size:16px}
.pill{background:#fef3c7;color:#92400e;font-weight:700;border-radius:999px;padding:9px 16px;font-size:15px;white-space:nowrap}
.panel{margin-top:20px;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden}
.panel + .link + .panel{margin-top:0}
.head{display:flex;justify-content:space-between;align-items:center;padding:11px 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-size:14px}
.tag{font-weight:800;font-size:12px;letter-spacing:.6px;border-radius:6px;padding:3px 8px;margin-right:10px}
.tag.new{background:#fee2e2;color:#b91c1c}
.tag.old{background:#dcfce7;color:#15803d}
.name{font-family:${MONO};font-weight:700;font-size:14px}
.loc{font-family:${MONO};color:#64748b;font-size:13px}
pre{margin:0;padding:14px 18px;font-family:${MONO};font-size:13.5px;line-height:1.65;color:#334155;white-space:pre}
.k{color:#7c3aed}.s{color:#047857}.t{color:#0369a1}.n{color:#b45309}
.link{display:flex;align-items:center;gap:12px;padding:12px 4px 12px 22px;color:#475569;font-size:15px}
.arrow{font-size:20px;color:#f59e0b;line-height:1}
.score{background:#fef3c7;color:#92400e;font-weight:800;border-radius:8px;padding:4px 10px;font-family:${MONO};font-size:13.5px}
.tip{margin-top:16px;display:flex;gap:12px;align-items:flex-start;background:#ecfdf5;border-radius:12px;padding:14px 18px;color:#065f46;font-size:16px;font-weight:600}
.tip code{font-family:${MONO};font-size:14.5px;background:#d1fae5;border-radius:5px;padding:1px 5px}
.code{margin-top:16px;background:#f1f5f9;border-radius:12px;padding:15px 18px;font-family:${MONO};font-size:14px;color:#334155}
.code .p{color:#94a3b8}.code .f{color:#7c3aed}
.note{margin-top:10px;color:#94a3b8;font-size:12.5px}
</style></head><body><div id="card">
  <div class="top">
    <div><h1>reusefirst</h1><p class="sub">Catch new code that duplicates a helper you already have.</p></div>
    <div class="pill">${report.findings.length} possible duplicate</div>
  </div>
  <div class="panel">
    <div class="head"><div><span class="tag new">ADDED ON THIS BRANCH</span><span class="name">${esc(finding.function.name)}()</span></div><span class="loc">${esc(finding.function.file)}:${finding.function.line}</span></div>
    <pre>${highlight(newCode)}</pre>
  </div>
  <div class="link"><span class="arrow">▼</span><span class="score">${pct(finding.score)} ${esc(finding.kind)}</span><span>same logic, only the names changed</span></div>
  <div class="panel">
    <div class="head"><div><span class="tag old">ALREADY IN THE REPO</span><span class="name">${esc(finding.existing.name)}()</span></div><span class="loc">${esc(finding.existing.file)}:${finding.existing.line}</span></div>
    <pre>${highlight(oldCode)}</pre>
  </div>
  <div class="tip"><span>♻️</span><span>${tick(finding.suggestion)}</span></div>
  <div class="code"><span class="p">$</span> npx reusefirst <span class="f">--base</span> main</div>
  <div class="note">Real run on a demo repository: ${report.stats.candidates} new functions checked against ${report.stats.functions} functions; applyDiscount() is new logic and is not reported.</div>
</div></body></html>`;

const colorLine = (line) => {
  let l = esc(line);
  if (/^reusefirst/.test(line)) l = l.replace(/^reusefirst/, '<span class="b">reusefirst</span>').replace(/ · /g, ' <span class="c">·</span> ');
  l = l.replace(/^▲/, '<span class="y">▲</span>');
  l = l.replace(/(\d+% (renamed|similar|exact))/, '<span class="y">$1</span>');
  l = l.replace(/(→)/, '<span class="cy">$1</span>');
  l = l.replace(/((src\/[\w/.-]+):\d+)( · (new|changed))?/g, '<span class="c">$1$3</span>');
  l = l.replace(/^(\s*)(✔.*)$/, '$1<span class="g">$2</span>');
  return l;
};
const termLines = [`<span class="g">$</span> npx reusefirst --base main`, ...terminal.trimEnd().split("\n").map(colorLine)];
const cliHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:transparent}
#card{width:916px;background:#0f172a;border-radius:20px;overflow:hidden;font-family:${MONO}}
.bar{background:#1e293b;height:44px;display:flex;align-items:center;padding:0 18px;gap:8px}
.dot{width:12px;height:12px;border-radius:50%}
.t{margin-left:14px;color:#94a3b8;font-family:${FONT};font-size:13px}
pre{margin:0;padding:22px 24px 26px;color:#e2e8f0;font-family:${MONO};font-size:13.5px;line-height:1.75;white-space:pre}
.g{color:#34d399}.y{color:#fbbf24}.c{color:#64748b}.cy{color:#22d3ee}.b{font-weight:700;color:#fff}
</style></head><body><div id="card">
<div class="bar"><span class="dot" style="background:#f87171"></span><span class="dot" style="background:#fbbf24"></span><span class="dot" style="background:#34d399"></span><span class="t">reusefirst</span></div>
<pre>${termLines.join("\n")}</pre>
</div></body></html>`;

const browser = await puppeteer.launch({ executablePath: EDGE, headless: true });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 1200, deviceScaleFactor: 2 });
  for (const [html, out] of [
    [demoHtml, `${PKG}/assets/demo.png`],
    [cliHtml, `${PKG}/assets/cli.png`],
  ]) {
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    const card = await page.$("#card");
    const png = await card.screenshot({ omitBackground: true });
    await sharp(png).png({ compressionLevel: 9 }).toFile(out);
    const meta = await sharp(out).metadata();
    console.log(`wrote ${out} (${meta.width}x${meta.height})`);
  }
} finally {
  await browser.close();
}
