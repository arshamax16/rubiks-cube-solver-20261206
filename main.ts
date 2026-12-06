// Two-phase Rubik's Cube solver, written from first principles.
// Reads /input/<id>/cube.txt (54-letter facelet strings, Kociemba order U,R,F,D,L,B),
// writes /output/<id>/solution.txt (moves separated by spaces, half-turn metric).
// Node 22, no dependencies. Deterministic: every search is bounded by node
// counts, never by the clock; no randomness, no environment reads.
//
// Method: phase 1 drives the cube into the subgroup G1 (all edges and corners
// oriented, UD-slice edges in their slice) guided by twist/flip/slice pruning
// tables; phase 2 solves inside G1 guided by corner/edge/slice-permutation
// pruning tables. Iterative deepening on the total length finds a shortest
// solution (up to the node budget). All tables are generated at startup from
// the six face turns, so the repository ships only this file (plus README).

const fs = require('node:fs');
const path = require('node:path');

const FACES = 'URFDLB';
const MOVE_NAME = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Corners URF=0 UFL=1 ULB=2 UBR=3 DFR=4 DLF=5 DBL=6 DRB=7.
// Edges UR=0 UF=1 UL=2 UB=3 DR=4 DF=5 DL=6 DB=7 FR=8 FL=9 BL=10 BR=11.
// The six clockwise face turns as cubie permutations (new[to] = old[table[to]]).
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet positions (0-based) of each corner and edge, U/D facelet first.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// The move A followed by the move B, as one move's tables.
function composeMove(A, B) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const j = B.cp[i];
    cp[i] = A.cp[j];
    co[i] = (A.co[j] + B.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = B.ep[i];
    ep[i] = A.ep[j];
    eo[i] = (A.eo[j] + B.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves: M18[face*3 + power], power 0 = quarter, 1 = half, 2 = counter-quarter.
const M18 = [];
for (let f = 0; f < 6; f++) {
  const base = { cp: CP[f], co: CO[f], ep: EP[f], eo: EO[f] };
  let cur = base;
  for (let p = 0; p < 3; p++) {
    M18.push(cur);
    cur = composeMove(cur, base);
  }
}

// ---------- facelet string <-> cubie ----------

function fromFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const cc = CORNER_COLOR.findIndex(
      (c) => c[0] === s[CORNER_FACELET[i][ori]] && c[1] === col1 && c[2] === col2,
    );
    if (cc < 0 || seenC.has(cc)) return null;
    seenC.add(cc);
    cp[i] = cc;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((e) => e[0] === a && e[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((e) => e[0] === b && e[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  const c = { cp, co, ep, eo };
  if (toFacelets(c) !== s) return null;
  return c;
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Apply move m to a cubie, returning a fresh cubie.
function applyMove(c, m) {
  const M = M18[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const j = M.cp[i];
    cp[i] = c.cp[j];
    co[i] = (c.co[j] + M.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = M.ep[i];
    ep[i] = c.ep[j];
    eo[i] = (c.eo[j] + M.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// ---------- coordinates ----------

// Twist: corner orientations as a base-3 number over 7 corners (0..2186).
function twistIdx(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}
function decodeTwist(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// Flip: edge orientations as bits over 11 edges (0..2047).
function flipIdx(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f |= eo[i] << i;
  return f;
}
function decodeFlip(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (f >> i) & 1;
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
}

// Slice: rank of the 4 UD-slice edges' slots among the 12 edge slots (0..494).
// Colex rank: with the slice slots in increasing order c1 < c2 < c3 < c4,
// rank = C(c1,1) + C(c2,2) + C(c3,3) + C(c4,4). (Solved cube: slots 8..11,
// rank 494.)
function sliceIdx(ep) {
  let a = 0, k = 0;
  for (let j = 0; j < 12; j++) {
    if (ep[j] >= 8) {
      k++;
      a += cnk(j, k);
    }
  }
  return a;
}
function decodeSlice(idx) {
  const slots = [];
  let rem = idx, prev = 12;
  for (let k = 4; k >= 1; k--) {
    let j = prev - 1;
    while (j >= 0 && cnk(j, k) > rem) j--;
    slots.push(j);
    rem -= cnk(j, k);
    prev = j;
  }
  slots.sort((a, b) => a - b);
  const ep = new Array(12);
  let s = 8, o = 0;
  for (let i = 0; i < 12; i++) {
    if (slots.includes(i)) ep[i] = s++;
    else ep[i] = o++;
  }
  return ep;
}

// Corner permutation as a Lehmer code (0..40319).
function permIdx(a) {
  const n = a.length;
  let code = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    code += c * FACT[n - 1 - i];
  }
  return code;
}
function decodePerm(code, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  let c = code;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (c / f) | 0;
    c %= f;
    out[i] = avail[d];
    avail.splice(d, 1);
  }
  return out;
}
const cornPermIdx = (cp) => permIdx(cp);
const edgePermIdx = (ep) => permIdx(ep.slice(0, 8));
const slicePermIdx = (ep) => permIdx([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);

// ---------- move tables (generated at startup) ----------

// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2 (indices into the 18 moves).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2F = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];

const TW_N = 2187, FL_N = 2048, SL_N = 495;
const CN_N = 40320, ED_N = 40320, S2_N = 24;
const twM = new Int32Array(TW_N * 18);
const flM = new Int32Array(FL_N * 18);
const slM = new Int32Array(SL_N * 18);
const cnM = new Int32Array(CN_N * 10);
const edM = new Int32Array(ED_N * 10);
const s2M = new Int32Array(S2_N * 10);

function buildMoveTables() {
  for (let t = 0; t < TW_N; t++) {
    const co = decodeTwist(t);
    for (let m = 0; m < 18; m++) {
      const M = M18[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[M.cp[i]] + M.co[i]) % 3;
      twM[t * 18 + m] = twistIdx(nc);
    }
  }
  for (let f = 0; f < FL_N; f++) {
    const eo = decodeFlip(f);
    for (let m = 0; m < 18; m++) {
      const M = M18[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = (eo[M.ep[i]] + M.eo[i]) % 2;
      flM[f * 18 + m] = flipIdx(ne);
    }
  }
  for (let s = 0; s < SL_N; s++) {
    const ep = decodeSlice(s);
    for (let m = 0; m < 18; m++) {
      const M = M18[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[M.ep[i]];
      slM[s * 18 + m] = sliceIdx(ne);
    }
  }
  for (let c = 0; c < CN_N; c++) {
    const cp = decodePerm(c, 8);
    for (let k = 0; k < 10; k++) {
      const M = M18[P2[k]];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = cp[M.cp[i]];
      cnM[c * 10 + k] = permIdx(nc);
    }
  }
  for (let e = 0; e < ED_N; e++) {
    const ep = decodePerm(e, 8);
    for (let k = 0; k < 10; k++) {
      const M = M18[P2[k]];
      const ne = new Array(8);
      for (let i = 0; i < 8; i++) ne[i] = ep[M.ep[i]];
      edM[e * 10 + k] = permIdx(ne);
    }
  }
  for (let s = 0; s < S2_N; s++) {
    const arr = decodePerm(s, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8 + arr[0], 8 + arr[1], 8 + arr[2], 8 + arr[3]];
    for (let k = 0; k < 10; k++) {
      const M = M18[P2[k]];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[M.ep[i]];
      s2M[s * 10 + k] = permIdx([ne[8] - 8, ne[9] - 8, ne[10] - 8, ne[11] - 8]);
    }
  }
}

// ---------- pruning tables (breadth-first from the solved state) ----------

function bfsPrune(moveTable, n, nMoves, start) {
  const pr = new Int8Array(n).fill(-1);
  pr[start] = 0;
  const q = [start];
  let head = 0;
  while (head < q.length) {
    const s = q[head++];
    const d = pr[s];
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTable[base + m];
      if (pr[ns] === -1) {
        pr[ns] = d + 1;
        q.push(ns);
      }
    }
  }
  return pr;
}

let twP, flP, slP, cnP, edP, s2P, csP, esP, tfP;
function buildPruningTables() {
  // BFS starts at the SOLVED value of each coordinate. Twist, flip, corner
  // perm, edge perm and slice perm are all 0 when solved; the slice rank of
  // the solved cube is 494 (slice edges in slots 8..11), not 0.
  twP = bfsPrune(twM, TW_N, 18, 0);
  flP = bfsPrune(flM, FL_N, 18, 0);
  slP = bfsPrune(slM, SL_N, 18, 494);
  cnP = bfsPrune(cnM, CN_N, 10, 0);
  edP = bfsPrune(edM, ED_N, 10, 0);
  s2P = bfsPrune(s2M, S2_N, 10, 0);
  // Combined phase-2 tables: (corner perm, slice perm) and (edge perm,
  // slice perm). Far tighter than the separate tables, so phase 2 searches
  // orders of magnitude less. BFS over the product, reusing the separate
  // move tables (no decode needed per transition).
  csP = bfsCombined(cnM, CN_N);
  esP = bfsCombined(edM, ED_N);
  // Combined twist+flip table: the joint orientation coordinate. Its depth
  // (10-11) is far tighter than max(twist, flip) (6-7), which is what makes
  // phase 1 searchable at all. BFS over the product, reusing twM/flM.
  tfP = bfsTwistFlip();
}

// BFS over states (twist * 2048 + flip) with the 18 moves.
function bfsTwistFlip() {
  const N = TW_N * FL_N;
  const pr = new Int8Array(N).fill(-1);
  pr[0] = 0;
  const q = new Uint32Array(N);
  let head = 0, tail = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const d = pr[s];
    const tw = (s / FL_N) | 0;
    const fl = s % FL_N;
    const tb = tw * 18, fb = fl * 18;
    for (let m = 0; m < 18; m++) {
      const ns = twM[tb + m] * FL_N + flM[fb + m];
      if (pr[ns] === -1) {
        pr[ns] = d + 1;
        q[tail++] = ns;
      }
    }
  }
  return pr;
}

// BFS over states (perm * 24 + slice2) with the 10 phase-2 moves.
function bfsCombined(permMove, nPerm) {
  const N = nPerm * 24;
  const pr = new Int8Array(N).fill(-1);
  pr[0] = 0;
  const q = [0];
  let head = 0;
  while (head < q.length) {
    const s = q[head++];
    const d = pr[s];
    const perm = (s / 24) | 0;
    const sl = s % 24;
    const base = perm * 10;
    for (let k = 0; k < 10; k++) {
      const ns = permMove[base + k] * 24 + s2M[sl * 10 + k];
      if (pr[ns] === -1) {
        pr[ns] = d + 1;
        q.push(ns);
      }
    }
  }
  return pr;
}

// ---------- search ----------

// Node counters: `nodes` counts every search node of the current cube;
// `nodesAtTotalStart` marks the start of the current total-length attempt.
// Budgets are node counts, never wall time, so runs are byte-identical.
let nodes = 0;
let nodesAtTotalStart = 0;
let nodeBudget = 0;
let nodeCap = 0;
const CAP = { code: 'cap' };
const BUDGET = { code: 'budget' };

function tick() {
  nodes++;
  if (nodes > nodeBudget) throw BUDGET;
  if (nodes - nodesAtTotalStart > nodeCap) throw CAP;
}

// Apply the first `depth` moves of `path` to cube `c`.
function applyPath(c, path, depth) {
  let cur = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
  for (let i = 0; i < depth; i++) cur = applyMove(cur, path[i]);
  return cur;
}

// Phase 2: solve inside G1 with the 10 phase-2 moves. Returns the move list
// from here on, or null. `path2` is scratch space.
function dfs2(cn, ed, s2, depth, maxD, prevFace, path2) {
  tick();
  const h = Math.max(csP[cn * 24 + s2], esP[ed * 24 + s2]);
  if (h === 0) return [];
  if (depth + h > maxD) return null;
  if (depth >= maxD) return null;
  for (let k = 0; k < 10; k++) {
    const f = P2F[k];
    if (f === prevFace) continue;
    const ncn = cnM[cn * 10 + k];
    const ned = edM[ed * 10 + k];
    const ns2 = s2M[s2 * 10 + k];
    if (depth + 1 + Math.max(csP[ncn * 24 + ns2], esP[ned * 24 + ns2]) > maxD) continue;
    path2[depth] = P2[k];
    const r = dfs2(ncn, ned, ns2, depth + 1, maxD, f, path2);
    if (r) return [P2[k]].concat(r);
  }
  return null;
}

// Phase 1: drive (twist, flip, slice) to (0, 0, 0). At every G1 state reached,
// try phase 2 with the remaining length; if it fails, keep going deeper in
// phase 1. Returns the full move list, or null.
function dfs1(tw, fl, sl, depth, maxD, totalMax, prevFace, path, c) {
  tick();
  const h = Math.max(tfP[tw * FL_N + fl], slP[sl]);
  if (h === 0) {
    const cube = applyPath(c, path, depth);
    const cn = cornPermIdx(cube.cp);
    const ed = edgePermIdx(cube.ep);
    const s2 = slicePermIdx(cube.ep);
    const maxD2 = Math.min(18, totalMax - depth);
    const r2 = dfs2(cn, ed, s2, 0, maxD2, -1, new Array(18));
    if (r2) return path.slice(0, depth).concat(r2);
    if (depth >= maxD) return null;
  }
  if (depth + h > maxD) return null;
  if (depth >= maxD) return null;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    const ntw = twM[tw * 18 + m];
    const nfl = flM[fl * 18 + m];
    const nsl = slM[sl * 18 + m];
    if (depth + 1 + Math.max(tfP[ntw * FL_N + nfl], slP[nsl]) > maxD) continue;
    path[depth] = m;
    const r = dfs1(ntw, nfl, nsl, depth + 1, maxD, totalMax, f, path, c);
    if (r) return r;
  }
  return null;
}

function searchTotal(c, t0, f0, s0, total) {
  nodesAtTotalStart = nodes;
  const maxD1 = Math.min(12, total);
  return dfs1(t0, f0, s0, 0, maxD1, total, -1, new Array(30), c);
}

// Solve one cube. Returns an array of move numbers, or null when no solution
// was found inside the budgets (the caller then writes an empty answer).
//
// Strategy: proving that no short solution exists is exponentially expensive,
// while finding one at a generous bound is cheap (the depth-first search dives
// straight to a G1 state and a phase-2 solution). So first dive for any
// solution within 24 moves, then try to shorten it one total at a time with a
// capped budget per total, stopping at the first total that resists.
function solveOne(facelets) {
  const c = fromFacelets(facelets);
  if (!c) return null;
  if (isSolved(c)) return [];
  const t0 = twistIdx(c.co);
  const f0 = flipIdx(c.eo);
  const s0 = sliceIdx(c.ep);
  const lb = Math.max(tfP[t0 * FL_N + f0], slP[s0]);
  let best = null;
  // Phase A: dive for any solution within 24 moves.
  nodes = 0;
  nodeBudget = 2000000;
  nodeCap = 2000000;
  try {
    const r = searchTotal(c, t0, f0, s0, 24);
    if (r && verify(c, r)) best = r;
  } catch (e) {
    // Budget exhausted without a solution; fall through to the last resort.
  }
  // Phase B: shorten one total at a time, capped, stopping at first failure.
  if (best) {
    for (let total = best.length - 1; total >= Math.max(lb, 17); total--) {
      nodes = 0;
      nodeBudget = 1000000;
      nodeCap = 1000000;
      let r = null;
      try {
        r = searchTotal(c, t0, f0, s0, total);
      } catch (e) {
        break;
      }
      if (r && verify(c, r)) best = r;
      else break;
    }
    return best;
  }
  // Phase C: last resort, depth-capped and strongly pruned, no node cap.
  nodes = 0;
  nodeBudget = Infinity;
  nodeCap = Infinity;
  const r = searchTotal(c, t0, f0, s0, 30);
  if (r && verify(c, r)) return r;
  return null;
}

// Replay a move list on the cube; true when it ends solved.
function verify(c, moves) {
  let cur = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
  for (const m of moves) cur = applyMove(cur, m);
  return isSolved(cur);
}

// ---------- entry point ----------

function main() {
  // The harness stands the mounts in for /input and /output through these
  // variables (in the container they are /input and /output themselves; on
  // the local process driver they are the driver's host directories). They
  // name only where to read and write, never anything the solution depends on.
  const inputDir = process.env.MAKEFUN_INPUT_DIR || process.argv[2] || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || process.argv[3] || '/output';
  buildMoveTables();
  buildPruningTables();
  const ids = fs
    .readdirSync(inputDir)
    .filter((n) => {
      try {
        return fs.statSync(path.join(inputDir, n)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort();
  for (const id of ids) {
    let text = '';
    try {
      text = fs.readFileSync(path.join(inputDir, id, 'cube.txt'), 'utf8').trim();
    } catch {
      text = '';
    }
    let moves = [];
    if (text) {
      const sol = solveOne(text);
      if (sol) moves = sol;
    }
    const outDir = path.join(outputDir, id);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'solution.txt'), moves.map(MOVE_NAME).join(' '));
  }
}

if (require.main === module) main();

// Exported for local unit tests (require('./main.ts')); harmless when run.
module.exports = {
  fromFacelets, toFacelets, isSolved, applyMove, verify,
  twistIdx, decodeTwist, flipIdx, decodeFlip, sliceIdx, decodeSlice,
  permIdx, decodePerm, cornPermIdx, edgePermIdx, slicePermIdx,
  buildMoveTables, buildPruningTables, solveOne, MOVE_NAME, M18,
  tables: () => ({ twM, flM, slM, cnM, edM, s2M, twP, flP, slP, cnP, edP, s2P, csP, esP, tfP }),
  getNodes: () => nodes,
  setBudgets: (b, c) => { nodeBudget = b; nodeCap = c; },
  searchTotal,
};