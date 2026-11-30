# reusefirst

**Reuse the helper you already have.** reusefirst checks the functions a branch adds or changes against every function already in your repository, and when new code repeats an existing helper it tells you which one to reuse. Built for AI-written code. TypeScript and JavaScript.

[![npm version](https://img.shields.io/npm/v/reusefirst.svg)](https://www.npmjs.com/package/reusefirst)
[![node](https://img.shields.io/node/v/reusefirst.svg)](https://nodejs.org)
[![license](https://img.shields.io/npm/l/reusefirst.svg)](./LICENSE)

![reusefirst: a real run where a branch adds formatPrice(), a renamed copy of formatCurrency()](https://raw.githubusercontent.com/ckgiri/reusefirst/main/assets/demo.png)

## Quick start

```sh
npx reusefirst
```

Run it on your branch. It compares the branch with `main` (or `master`), finds the functions you added or changed, and reports the ones that duplicate a function the repository already has:

```
▲ formatPrice()  src/checkout/price.ts:2 · new
    duplicates formatCurrency()  src/utils/money.ts:1  100% renamed
    → Reuse formatCurrency() from src/utils/money.ts instead of adding formatPrice().
```

## Why

- 🤖 **AI assistants write a new helper instead of finding the existing one.** Ask for a price on the checkout page and you get a fresh `formatPrice()`, even though `formatCurrency()` already does the job.
- 🪞 **The copies drift apart.** A bug gets fixed in one copy and not the other, a rounding rule changes in one place only, and the codebase slowly fills with near-identical helpers.
- 👀 **Code review rarely catches it.** Reviewers see the diff, not the whole codebase. A new 6-line function looks fine on its own.
- 🔍 **reusefirst looks at the whole repository for you.** Renamed variables, a different literal, a JavaScript copy of a TypeScript helper: still found. Each finding names the existing function, where it lives and how close the match is.
- 🧩 **Pairs with [diffbrief](https://www.npmjs.com/package/diffbrief)**, which turns a large PR into a risk-ranked review brief.

## How it works

1. **Find changed functions.** reusefirst diffs your branch against the merge-base with `main` and picks the functions whose body has added lines.
2. **Normalise.** Every function in the repository is parsed with the TypeScript compiler. Comments, whitespace, semicolons and type annotations are dropped, and local variables and parameters become placeholders, so `formatPrice(amount)` and `formatCurrency(value)` look the same.
3. **Fingerprint.** Each function gets winnowing fingerprints (hashes of 5-token sequences), stored in an index, so a new function is only compared with functions that share fingerprints.
4. **Compare.** Matches are `exact` (identical), `renamed` (identical apart from local names) or `similar` (token similarity of at least 85%). The best match is reported with a suggestion.

A function you only edited is not reported against its own old version, and duplication that existed before your change is not blamed on it.

## Recipes

### Check before you commit

```sh
npx reusefirst --working
```

`--working` compares your working tree, including uncommitted and untracked files, with the base branch.

### GitHub Actions

```yaml
name: reusefirst
on: pull_request

jobs:
  reusefirst:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # reusefirst needs the base branch history
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx reusefirst --base origin/${{ github.base_ref }} --format github --fail-on renamed
```

`--format github` puts a warning annotation on each new function that duplicates an existing one and adds a Markdown report to the job summary. `--fail-on renamed` fails the check for exact and renamed copies but not for `similar` matches; leave it out to only warn.

### Comment on the pull request

```yaml
    permissions:
      contents: read
      pull-requests: write
    steps:
      # ...checkout with fetch-depth: 0 and setup-node as above
      - run: npx reusefirst --base origin/${{ github.base_ref }} --format markdown --output reusefirst.md
      - run: gh pr comment ${{ github.event.pull_request.number }} --body-file reusefirst.md
        env:
          GH_TOKEN: ${{ github.token }}
```

### Monorepos

Paths are relative to the repository root. Limit the scan with `--include` and `--exclude` (both repeatable), or put them in `reusefirst.config.json`:

```sh
npx reusefirst --include "packages/web/**" --include "packages/shared/**" --exclude "**/*.test.*"
```

```json
{
  "base": "develop",
  "exclude": ["**/*.test.*", "**/*.stories.*", "src/generated/**"],
  "failOn": "renamed"
}
```

### With diffbrief

[diffbrief](https://www.npmjs.com/package/diffbrief) tells reviewers which files of a large PR are risky; reusefirst tells them which new functions already exist. Both read the same branch, take the same `--base` and `--format github` options, and can run side by side:

```yaml
      - run: npx diffbrief --base origin/${{ github.base_ref }} --format github
      - run: npx reusefirst --base origin/${{ github.base_ref }} --format github
```

### Find duplicates in the whole repository

```sh
npx reusefirst --all
```

`--all` ignores the diff and groups every set of functions that duplicate each other, which is useful once before adopting reusefirst in CI.

## CLI

![reusefirst output in a terminal](https://raw.githubusercontent.com/ckgiri/reusefirst/main/assets/cli.png)

```sh
npx reusefirst [--base main] [--working] [--threshold 0.85] [--format github] [--fail-on renamed]
```

<details>
<summary><b>All CLI options</b></summary>

| Option | Default | Description |
| --- | --- | --- |
| `--base <ref>` | `main`, `master`, `origin/main` or `origin/master` | Branch or commit to compare against (the merge-base with it is used) |
| `--head <ref>` | `HEAD` | Commit to check |
| `--working` | off | Check the working tree, including uncommitted and untracked files |
| `--all` | off | Find duplicate groups in the whole repository instead of checking a diff |
| `--threshold <0..1>` | `0.85` | Minimum similarity for a `similar` match |
| `--min-tokens <n>` | `30` | Ignore functions with fewer normalised tokens (getters, one-liners) |
| `--include <glob>` | all files | Only scan matching files (repeatable) |
| `--exclude <glob>` | none | Skip matching files (repeatable) |
| `--include-new-pairs` | off | Also report a new function that duplicates another new function |
| `--format <type>` | `terminal` | `terminal`, `markdown`, `json` or `github` |
| `--output <file>` | stdout | Write the report to a file |
| `--fail-on <kind>` | `none` | Exit 1 when a finding is at least `similar` (any finding), `renamed` (renamed or exact) or `exact` |
| `--cwd <dir>` | current directory | Repository directory |
| `-h`, `--help` / `-v`, `--version` | | |

Globs support `**`, `*`, `?` and `{a,b}`. A glob without a slash, like `*.test.ts`, matches the file name in any folder.

`reusefirst.config.json` in the `--cwd` directory takes the same options in camelCase: `base`, `head`, `working`, `all`, `threshold`, `minTokens`, `include`, `exclude`, `includeNewPairs`, `format`, `output`, `failOn`, plus `k` and `window` for the fingerprints. Command-line flags win; `exclude` from both is combined. Unknown keys are an error.

Exit codes: `0` ok, `1` a finding at or above `--fail-on`, `2` error (not a git repository, unknown base, invalid option).

</details>

## API reference

```js
import { findDuplicates, formatReport } from "reusefirst";

const report = await findDuplicates({ base: "main", exclude: ["**/*.test.*"] });
for (const f of report.findings) console.log(f.suggestion);
console.log(formatReport(report, "markdown"));
```

<details>
<summary><b><code>findDuplicates(options?)</code></b></summary>

Resolves to a `Report`. Throws a `ReusefirstError` for problems you can fix (not a git repository, unknown base, no usable `typescript`).

| Option | Default | Description |
| --- | --- | --- |
| `cwd` | `process.cwd()` | Repository directory |
| `base` | `main`, `master`, `origin/main`, `origin/master` | Branch or commit to compare against |
| `head` | `"HEAD"` | Commit to check |
| `working` | `false` | Check the working tree instead of `head` |
| `all` | `false` | Find duplicate groups in the whole repository (`report.clusters`) |
| `threshold` | `0.85` | Minimum similarity for `similar` |
| `minTokens` | `30` | Minimum normalised tokens per function |
| `include`, `exclude` | none | Globs, relative to the repository root |
| `includeNewPairs` | `false` | Report new functions that duplicate other new functions |
| `k`, `window` | `5`, `4` | Fingerprint k-gram size and winnowing window |

</details>

<details>
<summary><b><code>Report</code></b></summary>

```ts
{
  mode: "diff" | "all";
  base?: string; head?: string; mergeBase?: string;
  threshold: number; minTokens: number;
  stats: { files: number; functions: number; candidates: number; durationMs: number };
  findings: Finding[];  // diff mode, best score first
  clusters: Cluster[];  // all mode
}

Finding = {
  function: FunctionRef;   // the new or changed function
  status: "new" | "changed";
  existing: FunctionRef;   // the best match
  kind: "exact" | "renamed" | "similar";
  score: number;           // 0..1, exact and renamed are 1
  suggestion: string;      // "Reuse `formatCurrency()` from src/utils/money.ts instead of adding `formatPrice()`."
  others: Match[];         // up to 5 other matches: { existing, kind, score }
}

FunctionRef = { name, file, line, endLine, kind: "function" | "arrow" | "method", tokens }
Cluster = { functions: FunctionRef[], kind, score, suggestion }
```

Names are qualified for methods: `Cart.total`, `api.fetchUser`. `line` is where the declaration starts (including `export const … =`).

</details>

<details>
<summary><b><code>compareSources(files, candidates?, options?)</code></b></summary>

The same comparison in memory, without git or the file system. Useful for editor integrations, bots and tests.

```js
import { compareSources } from "reusefirst";

const report = compareSources(
  [
    { path: "src/utils/money.ts", content: moneySource },
    { path: "src/checkout/price.ts", content: priceSource },
  ],
  [{ path: "src/checkout/price.ts" }], // check every function in this file
);
```

- `files`: `{ path, content }[]`, every file to compare with.
- `candidates`: `{ path, lines? }[]`, the functions to check: those overlapping `lines` (1-based added line numbers), or the whole file without `lines`. Leave `candidates` out to get duplicate `clusters` for all files.
- `options`: everything from `findDuplicates` except the git options, plus `baseFiles` (`{ path, content }[]`, the pre-change versions of changed files under their new path). A candidate whose name exists in its base file is `changed`, otherwise `new`.

Synchronous; returns a `Report`.

</details>

<details>
<summary><b><code>formatReport(report, format?, { color? })</code> and other exports</b></summary>

- `formatReport(report, "terminal" | "markdown" | "json" | "github")` renders a report as the CLI does.
- `runCli(argv, io?)` runs the CLI and resolves to the exit code; `exitCodeFor(report, failOn)` applies `--fail-on`.
- `parseDiff(text)` reads `git diff --unified=0` output into `{ path, oldPath?, status, added }[]`.
- `globToRegExp(glob)`, `isSourcePath(path)`, `SOURCE_EXTENSIONS`, `ReusefirstError`, `VERSION` and the `DEFAULT_*` constants.

</details>

## Good to know

- **Needs git, and uses the TypeScript compiler to parse.** reusefirst's only dependency is `typescript` 4.7 to 6.x. If your project already has TypeScript 5 or 6, npm shares that copy. TypeScript 7 (the native port) has no JavaScript parser API, so in a TypeScript 7 project npm installs a separate 6.x copy for reusefirst; your own compiler is untouched.
- **JavaScript and TypeScript only** in 1.0: `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts`, `.cts`.
- **What is a function.** Function declarations, function expressions and arrow functions assigned to a variable, property, `export default` or `module.exports.x`, and class and object methods (including getters, setters and class fields holding an arrow function). Anonymous callbacks like `items.map((x) => …)` count as part of the function around them. Constructors are skipped.
- **It is a heuristic.** Two functions with the same structure that differ in one operator or one property name are `similar` with a high score, even if they mean different things; and a copy that was heavily restructured can fall below the threshold. Raise `--threshold` (e.g. `0.9`) for fewer, surer findings, or use `--fail-on renamed` in CI so only exact and renamed copies fail the check.
- **Calls to different helpers count as different code.** Only local variables and parameters are normalised; imported functions, globals and property names are compared as written.
- **What it skips.** `node_modules`, `dist`, `build`, `coverage` and `.next` folders, `*.d.ts`, `*.min.js` and other minified or very large files (over 1 MB), files git ignores, functions below `--min-tokens`, and functions whose change only touched comments, whitespace or types.
- **In CI, fetch the base branch** (`actions/checkout` with `fetch-depth: 0`), or reusefirst exits 2 with `Unknown base`.
- Node 20+. ESM and CommonJS, with TypeScript types.

## Sponsors

**Free and open source, MIT-licensed.** If this project saves you or your team time, sponsoring is the best way to give back. It funds maintenance, security fixes and new features across all my open-source packages, so they stay reliable, independent and free for everyone.

<p>
  <a href="https://github.com/sponsors/ckgiri"><img src="https://img.shields.io/badge/Sponsor-ckgiri-ea4aaa?logo=githubsponsors&logoColor=white" alt="Sponsor ckgiri on GitHub"></a>
</p>

| Sponsor as | You get |
|---|---|
| **A company** | Your logo here, with a link to your site, and early answers on issues that affect you |
| **An individual** | Your name here, and my thanks |

Thank you to everyone who supports this work. Your logo or name could be the first one here: [become a sponsor](https://github.com/sponsors/ckgiri).

## License

MIT © CK Giri
