/** Hash of the k tokens starting at `start`. */
function gramHash(tokens: Int32Array, start: number, k: number): number {
  let h = 0x811c9dc5;
  for (let i = start; i < start + k; i++) {
    h = Math.imul(h ^ tokens[i]!, 0x01000193);
    h ^= h >>> 15;
  }
  return h | 0;
}

/**
 * Winnowing (Schleimer, Wilkerson, Aiken 2003): hash every k-gram, keep the smallest
 * hash of each window of `w` consecutive hashes. Returns the selected hashes, unique.
 */
export function winnow(tokens: Int32Array, k: number, w: number): number[] {
  if (tokens.length === 0) return [];
  if (tokens.length <= k) return [gramHash(tokens, 0, tokens.length)];
  const count = tokens.length - k + 1;
  const hashes = new Int32Array(count);
  for (let i = 0; i < count; i++) hashes[i] = gramHash(tokens, i, k);
  const selected = new Set<number>();
  if (count <= w) {
    let min = hashes[0]!;
    for (const h of hashes) if (h < min) min = h;
    selected.add(min);
    return [...selected];
  }
  let lastPos = -1;
  for (let start = 0; start + w <= count; start++) {
    let minPos = start;
    for (let i = start; i < start + w; i++) if (hashes[i]! <= hashes[minPos]!) minPos = i; // rightmost minimum
    if (minPos !== lastPos) {
      selected.add(hashes[minPos]!);
      lastPos = minPos;
    }
  }
  return [...selected];
}

const MAX_CELLS = 16_000_000;

/** Length of the longest common subsequence of two token arrays. */
function lcsLength(a: Int32Array, b: Int32Array): number {
  if (a.length < b.length) [a, b] = [b, a];
  let prev = new Int32Array(b.length + 1);
  let curr = new Int32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const ai = a[i - 1];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = ai === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, curr[j - 1]!);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length]!;
}

/**
 * Token similarity 0..1: 2 × common subsequence / total tokens (like difflib's ratio).
 * Very large pairs fall back to the fingerprint Jaccard index.
 */
export function tokenSimilarity(a: Int32Array, b: Int32Array, fpA?: number[], fpB?: number[]): number {
  if (a.length + b.length === 0) return 1;
  if (a.length * b.length > MAX_CELLS) {
    if (!fpA || !fpB) return 0;
    const set = new Set(fpA);
    const shared = fpB.filter((h) => set.has(h)).length;
    return shared / (fpA.length + fpB.length - shared);
  }
  return (2 * lcsLength(a, b)) / (a.length + b.length);
}

/** True when two token arrays are identical. */
export function sameTokens(a: Int32Array, b: Int32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A string key for exact lookups. */
export function tokenKey(tokens: Int32Array): string {
  return tokens.join(",");
}
