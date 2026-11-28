# Changelog

## 1.0.0

First release.

- `npx reusefirst` checks the functions a branch adds or changes against every function already in the repository and suggests reusing the existing one ("Reuse `formatCurrency()` from src/utils/money.ts instead of adding `formatPrice()`").
- Parses `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts` with the TypeScript compiler API. The only dependency is `typescript` 4.7 to 6.x (TypeScript 7 has no JavaScript parser API; npm keeps a separate 6.x copy in TypeScript 7 projects). Finds function declarations, function expressions and arrow functions assigned to variables, properties, `export default` and `module.exports`, plus class and object methods.
- Normalises each function: comments, whitespace, semicolons and type annotations are dropped, local variables and parameters become positional placeholders, so a renamed copy or a JavaScript copy of a TypeScript helper still matches.
- Three kinds of match: `exact`, `renamed` (identical apart from local names) and `similar` (token similarity at or above `--threshold`, default 0.85). Winnowing fingerprints in an inverted index keep big repositories fast.
- A function edited in place is never reported against its old version, duplicates that already existed before the change are not reported, and two new functions copying each other are only reported with `--include-new-pairs`.
- Base detection like diffbrief (main, master, origin/main, origin/master, merge-base), `--head`, `--working` (uncommitted and untracked files) and `--all` (duplicate groups in the whole repository).
- Skips `node_modules`, `dist`, `build`, `coverage`, `.next`, minified files and `.d.ts`; `--include` / `--exclude` globs; `--min-tokens` (default 30) ignores getters and one-liners.
- Output as terminal, Markdown, JSON or GitHub annotations (plus the job summary in `$GITHUB_STEP_SUMMARY`), `--output`, `--fail-on similar|renamed|exact`, and `reusefirst.config.json`.
- API: `findDuplicates()`, `compareSources()` (in memory, no git) and `formatReport()`.
