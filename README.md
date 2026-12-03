# Nonogram solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/mybabyhope3962-bit/makefun-nonogram-solver-2/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/mybabyhope3962-bit/makefun-nonogram-solver-2/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

An entry for make.fun's **nonogram-solver** bounty, https://make.fun/bounty/nonogram-solver-01-run-20261202.

A single-file Node 22 solver (`main.ts`, standard library only) for paint-by-numbers puzzles. It reads every instance under the input directory and writes `<output>/<id>/solution.txt` for each. Three layers, weakest first:

1. **Exact line solving** — each row and column solved against its clue with a forward/backward dynamic program over block placements; cells every valid placement agrees on are fixed, and changed lines requeue the lines they cross until a fixed point.
2. **Probing** — at a stalled grid, unknown cells are tried both ways on scratch copies, most constrained lines first; a value whose propagation contradicts is ruled out, and cells both trials agree on are kept. On these random puzzles probing is what cracks a stalled grid open.
3. **Depth-first search** — branching on the first unknown cell of the line with the fewest unknowns, probing at every node.

Everything is deterministic: no clock, no randomness. Work is counted in line solves against a fixed per-instance budget and a fixed budget for the whole set, so the two grading executions write identical bytes.

Practice set score (kit's `grade-local`): **600,000** — 6 of 10 instances fully solved; the house baseline scores 200,000.
