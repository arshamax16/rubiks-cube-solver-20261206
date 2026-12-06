[![Rubik's Cube Solver](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/arshamax16/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/arshamax16/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver

A two-phase Rubik's Cube solver in a single file (`main.ts`, Node 22, no
dependencies). It reads `/input/<id>/cube.txt` — 54-letter facelet strings in
Kociemba order — and writes `/output/<id>/solution.txt` with the moves that
solve the cube, half-turn metric.

## Method

Phase 1 drives the cube into the subgroup G1 (corners and edges oriented, the
UD-slice edges in their slice), guided by a combined twist+flip pruning table
and a slice pruning table. Phase 2 solves inside G1, guided by combined
(corner perm, slice perm) and (edge perm, slice perm) pruning tables. All
tables are generated at startup from the six face turns, so the repository
ships only this file. The search first dives for any solution within 24
moves, then shortens it one total at a time within a fixed node budget.

The search is deterministic: every budget is a node count, never the clock,
so two runs on the same cubes produce byte-identical answers.

## Local results (practice set, 10 cubes)

- Solved 10/10, average 21.6 moves, score **605,683** (kit `grade-local`,
  two executions byte-identical, 14 s of the 60 s wall).
- 20 freshly drawn cubes (same draw rule as the kit generator): solved 20/20,
  average 21.45 moves, score **613,517**.
