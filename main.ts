// Nonogram solver: exact line propagation, probing, and depth-first search.
//
// Reads every instance under the input directory (i001, i002, ...), each holding a puzzle.txt of the form
// "<width> <height>" followed by one clue line per row and one per column ("0" for an empty line), and writes
// <output>/<id>/solution.txt: one line per row of '#' (filled) and '.' (empty) cells.
//
// The puzzles are planted at random and kept only when line solving alone cannot finish them, so the
// solver layers three methods, weakest first:
//   1. Line solving: each row and column is solved exactly against its clue with a forward/backward
//      dynamic program over block placements; the cells every valid placement agrees on are fixed.
//      Changed lines requeue the lines they cross until a fixed point.
//   2. Probing: at a stalled grid, unknown cells are tried both ways on scratch copies, most
//      constrained lines first; a value whose propagation contradicts is ruled out, and the cells
//      both trials agree on are kept. On these random puzzles probing is what cracks a stalled grid
//      open: one contradiction usually cascades through the whole grid.
//   3. Search: depth-first branching on the first unknown cell of the line with the fewest unknowns,
//      probing at every node.
// Everything is deterministic: no clock, no randomness. Work is counted in line solves against a
// fixed per-instance budget and a fixed budget for the whole set, so the two grading executions
// write identical bytes and the run stays inside its wall on any drawn set.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Line solving
// ---------------------------------------------------------------------------

// Solves one line exactly. `line` is an Int8Array of UNKNOWN/FILLED/EMPTY, `clue` the block lengths.
// Writes deductions into `ded` (same encoding; UNKNOWN where both values remain possible) and returns
// true, or returns false when no placement of the blocks fits the known cells (a contradiction).
// `scratch` holds reusable DP buffers (see Puzzle), so the hot loop allocates nothing.
function solveLine(line, clue, ded, scratch) {
  const L = line.length;
  const k = clue.length;
  ded.fill(UNKNOWN);
  if (k === 0) {
    for (let i = 0; i < L; i++) {
      if (line[i] === FILLED) return false;
      ded[i] = EMPTY;
    }
    return true;
  }
  // Prefix counts of FILLED and EMPTY cells, so every range test below is O(1) arithmetic with
  // no helper calls in the hot loops: "no filled cell in [a, b)" is filledPref[b] === filledPref[a],
  // and a block fits at [s, s+len) when it holds no EMPTY cell, emptyPref[s+len] === emptyPref[s].
  const filledPref = scratch.filledPref;
  const emptyPref = scratch.emptyPref;
  filledPref[0] = 0;
  emptyPref[0] = 0;
  for (let i = 0; i < L; i++) {
    filledPref[i + 1] = filledPref[i] + (line[i] === FILLED ? 1 : 0);
    emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
  }

  // fwd[j * (L+1) + i]: blocks 0..j-1 can be arranged inside [0, i).
  const W1 = L + 1;
  const fwd = scratch.fwd;
  for (let i = 0; i <= L; i++) fwd[i] = filledPref[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const rowJ = j * W1;
    const rowPrev = (j - 1) * W1;
    for (let i = 0; i <= L; i++) {
      let ok = i > 0 && fwd[rowJ + i - 1] === 1 && line[i - 1] !== FILLED;
      if (!ok && i >= len) {
        const s = i - len;
        if (emptyPref[i] === emptyPref[s]) {
          ok = j === 1 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[rowPrev + s - 1] === 1;
        }
      }
      fwd[rowJ + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j * (L+2) + i]: blocks j..k-1 can be arranged inside [i, L).
  const W2 = L + 2;
  const bwd = scratch.bwd;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledPref[L] - filledPref[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const rowJ = j * W2;
    const rowNext = (j + 1) * W2;
    for (let i = L; i >= 0; i--) {
      let ok = i < L && bwd[rowJ + i + 1] === 1 && line[i] !== FILLED;
      if (!ok && i + len <= L && emptyPref[i + len] === emptyPref[i]) {
        const e = i + len;
        ok = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[rowNext + e + 1] === 1;
      }
      bwd[rowJ + i] = ok ? 1 : 0;
    }
  }

  // canFill: mark every cell some valid placement covers, via a difference array over placements.
  const cover = scratch.cover;
  cover.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const rowJ = j * W1;
    const rowNext = (j + 1) * W2;
    for (let s = 0; s + len <= L; s++) {
      if (emptyPref[s + len] !== emptyPref[s]) continue;
      const pre = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[rowJ + s - 1] === 1;
      if (!pre) continue;
      const e = s + len;
      const suf = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[rowNext + e + 1] === 1;
      if (!suf) continue;
      cover[s] += 1;
      cover[e] -= 1;
    }
  }
  let covered = 0;
  for (let i = 0; i < L; i++) {
    covered += cover[i];
    const canFill = covered > 0;
    // canEmpty: cell i empty, first j blocks inside [0, i), the rest inside [i+1, L), for some j.
    let canEmpty = false;
    if (line[i] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + i] === 1 && bwd[j * W2 + i + 1] === 1) {
          canEmpty = true;
          break;
        }
      }
    }
    if (canFill && canEmpty) ded[i] = UNKNOWN;
    else if (canFill) ded[i] = FILLED;
    else if (canEmpty) ded[i] = EMPTY;
    else return false; // neither value fits: contradiction (defensive; the DP above already excludes it)
  }
  return true;
}

// ---------------------------------------------------------------------------
// Propagation over the whole grid
// ---------------------------------------------------------------------------

// A solver state for one puzzle: the clues plus scratch buffers, reused across propagation rounds.
class Puzzle {
  constructor(width, height, rows, cols) {
    this.width = width;
    this.height = height;
    this.rowClues = rows;
    this.colClues = cols;
    this.lineBuf = new Int8Array(Math.max(width, height));
    this.dedBuf = new Int8Array(Math.max(width, height));
    // Reusable DP scratch for solveLine, sized far past any line this competition draws
    // (at most 70 cells and 35 blocks a line), so propagation never allocates.
    this.scratch = {
      filledPref: new Int32Array(512),
      emptyPref: new Int32Array(512),
      fwd: new Uint8Array(40000),
      bwd: new Uint8Array(40000),
      cover: new Int32Array(512),
    };
    this.work = 0; // line solves spent, the deterministic budget unit
    this.budget = Infinity; // line solves this puzzle may still spend
  }

  // Propagates `grid` (modified in place) from the lines in `seedLines` (or all lines when null).
  // Line ids: 0..height-1 are rows, height..height+width-1 are columns.
  // Returns 'solved', 'stuck' or 'contradiction'. Stops early with 'stuck' when the budget is spent.
  propagate(grid, seedLines) {
    const { width: W, height: H } = this;
    const queue = [];
    const inQueue = new Uint8Array(H + W);
    const push = (id) => {
      if (!inQueue[id]) {
        inQueue[id] = 1;
        queue.push(id);
      }
    };
    if (seedLines === null) {
      for (let id = 0; id < H + W; id++) push(id);
    } else {
      for (const id of seedLines) push(id);
    }
    let head = 0;
    while (head < queue.length) {
      if (this.work >= this.budget) return 'stuck';
      const id = queue[head++];
      inQueue[id] = 0;
      this.work++;
      const isRow = id < H;
      const n = isRow ? W : H;
      const line = this.lineBuf;
      const ded = this.dedBuf;
      if (isRow) {
        const base = id * W;
        for (let x = 0; x < W; x++) line[x] = grid[base + x];
      } else {
        const x = id - H;
        for (let y = 0; y < H; y++) line[y] = grid[y * W + x];
      }
      if (!solveLine(line.subarray(0, n), isRow ? this.rowClues[id] : this.colClues[id - H], ded, this.scratch)) {
        return 'contradiction';
      }
      for (let t = 0; t < n; t++) {
        const d = ded[t];
        if (d === UNKNOWN) continue;
        const idx = isRow ? id * W + t : t * W + (id - H);
        const cur = grid[idx];
        if (cur === UNKNOWN) {
          grid[idx] = d;
          push(isRow ? H + t : t); // the crossing line: a row change queues its column and vice versa
        } else if (cur !== d) {
          return 'contradiction';
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return 'solved';
  }
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

// Unknown cells of `grid`, ordered for probing: fewest unknowns in the crossing lines first
// (a pure function of the grid, so the order is the same on every run).
function probeOrder(pz, grid) {
  const { width: W, height: H } = pz;
  const rowUnk = new Int32Array(H);
  const colUnk = new Int32Array(W);
  const cells = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        rowUnk[y]++;
        colUnk[x]++;
        cells.push(y * W + x);
      }
    }
  }
  cells.sort((a, b) => {
    const sa = rowUnk[(a / W) | 0] + colUnk[a % W];
    const sb = rowUnk[(b / W) | 0] + colUnk[b % W];
    return sa - sb || a - b;
  });
  return cells;
}

// Probes `grid` (changed in place) until a full pass moves nothing: propagates first, then tries
// unknown cells both ways; a contradicting value is ruled out (the other trial's grid is kept),
// and the cells both surviving trials agree on are set. Returns 'solved', 'stuck' (no progress
// left, or the budget is spent) or 'contradiction'.
function probe(pz, grid) {
  let r = pz.propagate(grid, null);
  if (r !== 'stuck') return r;
  const { width: W, height: H } = pz;
  for (;;) {
    let moved = false;
    for (const idx of probeOrder(pz, grid)) {
      if (pz.work >= pz.budget) return 'stuck';
      if (grid[idx] !== UNKNOWN) continue; // settled earlier in this pass
      const x = idx % W;
      const y = (idx / W) | 0;
      const trials = [];
      for (const value of [FILLED, EMPTY]) {
        const trial = Int8Array.from(grid);
        trial[idx] = value;
        const tr = pz.propagate(trial, [y, H + x]);
        trials.push(tr === 'contradiction' ? null : { grid: trial, status: tr });
        if (pz.work >= pz.budget) return 'stuck';
      }
      const [asFilled, asEmpty] = trials;
      if (asFilled === null && asEmpty === null) return 'contradiction';
      if (asFilled !== null && asFilled.status === 'solved') {
        grid.set(asFilled.grid);
        return 'solved';
      }
      if (asEmpty !== null && asEmpty.status === 'solved') {
        grid.set(asEmpty.grid);
        return 'solved';
      }
      if (asFilled === null || asEmpty === null) {
        const winner = asFilled === null ? asEmpty : asFilled;
        grid.set(winner.grid);
        moved = true;
        continue;
      }
      // Both values survive: any cell both trials settled the same way is certain.
      let agreed = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && asFilled.grid[i] !== UNKNOWN && asFilled.grid[i] === asEmpty.grid[i]) {
          grid[i] = asFilled.grid[i];
          agreed = true;
        }
      }
      if (agreed) {
        moved = true;
        r = pz.propagate(grid, null);
        if (r !== 'stuck') return r;
      }
    }
    if (!moved) return 'stuck';
  }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// The branching cell: the first unknown cell of the line (row or column) with the fewest unknowns.
function branchCell(pz, grid) {
  const { width: W, height: H } = pz;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

// Depth-first search: probe the node, branch on one cell, recurse. Returns a solved grid, or
// null on contradiction or when the budget is spent (the caller tells the two apart by pz.work).
function search(pz, grid) {
  const r = probe(pz, grid);
  if (r === 'solved') return grid;
  if (r === 'contradiction' || pz.work >= pz.budget) return null;
  const idx = branchCell(pz, grid);
  if (idx < 0) return null; // no unknown cell but not solved: cannot happen after a clean probe
  for (const value of [FILLED, EMPTY]) {
    const trial = Int8Array.from(grid);
    trial[idx] = value;
    const solved = search(pz, trial);
    if (solved !== null) return solved;
    if (pz.work >= pz.budget) return null;
  }
  return null;
}

// Solves one puzzle within `budget` line solves; always returns a complete grid (any cell the
// budget left undecided is written EMPTY, so the answer is at least in the stated format).
function solvePuzzle(pz, budget) {
  pz.budget = budget;
  const grid = new Int8Array(pz.width * pz.height);
  const solved = search(pz, grid);
  if (solved !== null) return solved;
  // The budget ran out: `grid` still holds the root probe's deductions, every one of them forced,
  // so emptying its unknown cells answers in format with the most the budget could prove.
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) grid[i] = EMPTY;
  return grid;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// Work budgets in line solves: one per instance by its cell count, and one for the whole set.
// The same fixed numbers on every run keep the two executions byte-identical, and their sum is
// sized to keep the whole set's worst case well inside the shared 60-second wall.
function budgetFor(cells) {
  if (cells <= 1000) return 40000;
  if (cells <= 2600) return 150000;
  return 110000;
}
const SET_BUDGET = 650000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  let spent = 0;
  for (const id of readdirSync(I).sort()) {
    const p = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    const pz = new Puzzle(p.width, p.height, p.rows, p.cols);
    const budget = Math.max(0, Math.min(budgetFor(p.width * p.height), SET_BUDGET - spent));
    const grid = solvePuzzle(pz, budget);
    spent += pz.work;
    const out = [];
    for (let y = 0; y < p.height; y++) {
      let row = '';
      for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
      out.push(row);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), out.join('\n') + '\n');
  }
}

main();
