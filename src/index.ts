export { compareSources, DEFAULT_K, DEFAULT_MIN_TOKENS, DEFAULT_THRESHOLD, DEFAULT_WINDOW } from "./compare.js";
export { globToRegExp, isSourcePath, SOURCE_EXTENSIONS } from "./files.js";
export { formatReport } from "./format.js";
export { findDuplicates, parseDiff, type DiffFile } from "./git.js";
export { exitCodeFor, runCli, type CliIO } from "./run.js";
export { VERSION } from "./version.js";
export {
  ReusefirstError,
  type CandidateFile,
  type Cluster,
  type CompareOptions,
  type FindOptions,
  type Finding,
  type FunctionKind,
  type FunctionRef,
  type Match,
  type MatchKind,
  type MatchOptions,
  type OutputFormat,
  type Report,
  type SourceFile,
} from "./types.js";
