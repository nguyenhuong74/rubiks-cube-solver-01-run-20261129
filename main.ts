// Own two-phase (Kociemba) Rubik's Cube solver, written from scratch.
// Geometry: a 3D facelet model derives the six face turns; cubie move tables,
// coordinate move tables and all pruning tables are built at runtime from it.
// No code or tables are copied from any existing solver.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// 3D facelet model. Faces in Kociemba order U,R,F,D,L,B. A facelet is named by
// (face, row, col) as seen from outside the cube, U up for the side faces,
// F at the bottom of U's picture and at the top of D's. Coordinates:
// x: R=+1/L=-1, y: U=+1/D=-1, z: F=+1/B=-1 (right-handed).
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

function faceletPos(f, r, c) {
  switch (f) {
    case 0: return [c - 1, 1, r - 1];      // U: top row is B side, bottom row F side
    case 1: return [1, 1 - r, 1 - c];      // R: columns F -> B
    case 2: return [c - 1, 1 - r, 1];      // F: columns L -> R
    case 3: return [c - 1, -1, 1 - r];     // D: top row is F side
    case 4: return [-1, 1 - r, c - 1];     // L: columns B -> F
    default: return [1 - c, 1 - r, -1];    // B: columns R -> L
  }
}

// faceletPosArr[i] / faceletNorArr[i] for facelet i = face*9 + row*3 + col.
const faceletPosArr = new Array(54);
const faceletNorArr = new Array(54);
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  const i = f * 9 + r * 3 + c;
  faceletPosArr[i] = faceletPos(f, r, c);
  faceletNorArr[i] = FACE_NORMAL[f];
}
const posKey = (p) => (p[0] + 1) * 9 + (p[1] + 1) * 3 + (p[2] + 1);
const norKey = (n) => (n[0] + 1) * 9 + (n[1] + 1) * 3 + (n[2] + 1);
// facelet index by (cubie position, sticker normal).
const faceletAt = new Map();
for (let i = 0; i < 54; i++) faceletAt.set(posKey(faceletPosArr[i]) * 27 + norKey(faceletNorArr[i]), i);

// Quarter turns, clockwise as seen looking at the face from outside.
// Each is a 90-degree rotation of the face's layer about the face axis.
const TURNS = [
  { layer: (p) => p[1] === 1, rot: (x, y, z) => [-z, y, x] },   // U: -90 deg about +y
  { layer: (p) => p[0] === 1, rot: (x, y, z) => [x, z, -y] },  // R: -90 deg about +x
  { layer: (p) => p[2] === 1, rot: (x, y, z) => [y, -x, z] },  // F: -90 deg about +z
  { layer: (p) => p[1] === -1, rot: (x, y, z) => [z, y, -x] }, // D: +90 deg about +y
  { layer: (p) => p[0] === -1, rot: (x, y, z) => [x, -z, y] }, // L: +90 deg about +x
  { layer: (p) => p[2] === -1, rot: (x, y, z) => [-y, x, z] }, // B: +90 deg about +z
];

// faceletPerm[f][i] = index of the facelet the sticker at i moves to under a
// clockwise quarter turn of face f.
const faceletPerm = [];
for (let f = 0; f < 6; f++) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = faceletPosArr[i];
    const n = faceletNorArr[i];
    if (!TURNS[f].layer(p)) { perm[i] = i; continue; }
    const p2 = TURNS[f].rot(p[0], p[1], p[2]);
    const n2 = TURNS[f].rot(n[0], n[1], n[2]);
    perm[i] = faceletAt.get(posKey(p2) * 27 + norKey(n2));
  }
  faceletPerm.push(perm);
}

// ---------------------------------------------------------------------------
// Cubie model. Corner positions (x,y,z), all coordinates nonzero, in the
// order URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB. Edge positions in the order
// UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
// ---------------------------------------------------------------------------
const CORNERS = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
const EDGES = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1], [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];

// For a corner position: its three facelets in cyclic order as seen from
// outside the corner, starting with the U/D facelet. The cyclic order
// [y, x, z] is clockwise at corners where x*y*z = +1, [y, z, x] elsewhere.
function cornerFacelets(p) {
  const [sx, sy, sz] = p;
  const fy = faceletAt.get(posKey(p) * 27 + norKey([0, sy, 0]));
  const fx = faceletAt.get(posKey(p) * 27 + norKey([sx, 0, 0]));
  const fz = faceletAt.get(posKey(p) * 27 + norKey([0, 0, sz]));
  return sx * sy * sz === 1 ? [fy, fx, fz] : [fy, fz, fx];
}
// For an edge position: its two facelets, primary first. The primary facelet
// is the U/D one for U/D-layer edges, the F/B one for middle-layer edges.
function edgeFacelets(p) {
  const [sx, sy, sz] = p;
  if (sy !== 0) {
    return [faceletAt.get(posKey(p) * 27 + norKey([0, sy, 0])), faceletAt.get(posKey(p) * 27 + norKey(sx !== 0 ? [sx, 0, 0] : [0, 0, sz]))];
  }
  return [faceletAt.get(posKey(p) * 27 + norKey([0, 0, sz])), faceletAt.get(posKey(p) * 27 + norKey([sx, 0, 0]))];
}
const CORNER_FACELETS = CORNERS.map(cornerFacelets);
const EDGE_FACELETS = EDGES.map(edgeFacelets);

// Home colour codes, in the position's cyclic order, starting with the U/D
// (corner) or reference (edge) colour. Corner home code: [U/D, ...others].
function homeCornerCode(p) {
  const [sx, sy, sz] = p;
  const y = sy === 1 ? 'U' : 'D';
  const x = sx === 1 ? 'R' : 'L';
  const z = sz === 1 ? 'F' : 'B';
  return sx * sy * sz === 1 ? y + x + z : y + z + x;
}
// Edge home code: [reference colour, other colour]; reference is the U/D
// colour for U/D-layer edges, the F/B colour for middle-layer edges.
function homeEdgeCode(p) {
  const [sx, sy, sz] = p;
  if (sy !== 0) return (sy === 1 ? 'U' : 'D') + (sx === 1 ? 'R' : sx === -1 ? 'L' : sz === 1 ? 'F' : 'B');
  return (sz === 1 ? 'F' : 'B') + (sx === 1 ? 'R' : 'L');
}
const CORNER_CODE = CORNERS.map(homeCornerCode);
const EDGE_CODE = EDGES.map(homeEdgeCode);
const CORNER_BY_CODE = new Map(CORNER_CODE.map((c, i) => [c, i]));
const EDGE_BY_COLORS = new Map();
for (let i = 0; i < 12; i++) {
  const a = EDGE_CODE[i][0], b = EDGE_CODE[i][1];
  EDGE_BY_COLORS.set(a + b, i);
  EDGE_BY_COLORS.set(b + a, i);
}

// Parse a 54-letter facelet string into cubie form { cp, co, ep, eo }.
function parseFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  const cp = new Array(8);
  const co = new Array(8);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELETS[i];
    const L = [s[fl[0]], s[fl[1]], s[fl[2]]];
    let k = -1;
    for (let j = 0; j < 3; j++) if (L[j] === 'U' || L[j] === 'D') k = j;
    if (k < 0) return null;
    const code = L[k] + L[(k + 1) % 3] + L[(k + 2) % 3];
    const cubie = CORNER_BY_CODE.get(code);
    if (cubie === undefined) return null;
    cp[i] = cubie;
    co[i] = k;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELETS[i];
    const a = s[fl[0]], b = s[fl[1]];
    const piece = EDGE_BY_COLORS.get(a + b);
    if (piece === undefined) return null;
    ep[i] = piece;
    eo[i] = a === EDGE_CODE[piece][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// Cubie form back to a 54-letter facelet string.
function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i]; // centres never move
  for (let i = 0; i < 8; i++) {
    const code = CORNER_CODE[st.cp[i]];
    const fl = CORNER_FACELETS[i];
    for (let k = 0; k < 3; k++) out[fl[k]] = code[(k - st.co[i] + 3) % 3];
  }
  for (let i = 0; i < 12; i++) {
    const code = EDGE_CODE[st.ep[i]];
    const fl = EDGE_FACELETS[i];
    out[fl[0]] = st.eo[i] === 0 ? code[0] : code[1];
    out[fl[1]] = st.eo[i] === 0 ? code[1] : code[0];
  }
  return out.join('');
}

const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
function solvedState() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// Apply move table m (a cubie state) to state st, in place: st <- st * m.
// newCp[to] = st.cp[m.cp[to]] etc. (the move's own table is the state reached
// from solved, so this composes moves in application order.)
function applyMove(st, m) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = st.cp[from];
    co[to] = (st.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = st.ep[from];
    eo[to] = (st.eo[from] + m.eo[to]) % 2;
  }
  st.cp = cp; st.co = co; st.ep = ep; st.eo = eo;
  return st;
}
function cloneState(st) {
  return { cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() };
}

// The six basic quarter turns, derived by applying each face's facelet
// permutation to the solved cube and parsing the result.
const BASIC = [];
for (let f = 0; f < 6; f++) {
  const perm = faceletPerm[f];
  const s = new Array(54);
  for (let i = 0; i < 54; i++) s[perm[i]] = SOLVED_FACELETS[i];
  const st = parseFacelets(s.join(''));
  if (st === null) throw new Error('failed to derive basic move ' + FACES[f]);
  BASIC.push(st);
}
// The 18 moves: move number face*3 + power (0 quarter, 1 half, 2 counter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = BASIC[f];
  const h = cloneState(solvedState()); applyMove(h, q); applyMove(h, q);
  const c = cloneState(solvedState()); applyMove(c, q); applyMove(c, q); applyMove(c, q);
  MOVES.push(q, h, c);
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------------------
// Coordinates. flip: edge orientations (11 bits, parity fixes the 12th).
// twist: corner orientations (7 base-3 digits, sum mod 3 fixes the 8th).
// slice: which 4 of the 12 edge positions hold middle-layer edges (495).
// cpPerm: corner permutation (8!, Lehmer code). ep8: permutation of the 8
// U/D-layer edges over their positions (8!). slicePerm: permutation of the
// 4 middle edges over the middle positions (4! = 24).
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const C = []; // binomial coefficients C[n][k]
for (let n = 0; n <= 12; n++) { C[n] = []; for (let k = 0; k <= 4; k++) C[n][k] = (k === 0 || k === n) ? 1 : (k > n ? 0 : C[n - 1][k - 1] + C[n - 1][k]); }

function flipIndex(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = (f << 1) | eo[i];
  return f;
}
function flipDecode(f, eo) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = (f >> (10 - i)) & 1; s += eo[i]; }
  eo[11] = s & 1;
}
function twistIndex(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistDecode(t, co) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; s += co[i]; }
  co[7] = (3 - (s % 3)) % 3;
}
// mask (12 bits, 4 set) <-> slice index, combinadic: idx = sum C(p_k, k+1).
// The rank is reversed (494 - combinadic) so that the solved mask (middle
// edges on positions 8..11) has index 0, as the pruning BFS needs.
function sliceIndexFromMask(mask) {
  let idx = 0, k = 0;
  for (let p = 0; p < 12; p++) if ((mask >> p) & 1) { idx += C[p][k + 1]; k++; }
  return 494 - idx;
}
function sliceMask(s) {
  let r = 494 - s;
  let mask = 0;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (p + 1 < 12 && C[p + 1][k + 1] <= r) p++;
    r -= C[p][k + 1];
    mask |= 1 << p;
  }
  return mask;
}
function permIndex(a) {
  let idx = 0;
  for (let i = 0; i < a.length; i++) {
    let c = 0;
    for (let j = i + 1; j < a.length; j++) if (a[j] < a[i]) c++;
    idx += c * FACT[a.length - 1 - i];
  }
  return idx;
}
function permDecode(idx, n, a) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let c = (idx / f) | 0;
    idx -= c * f;
    let v = -1;
    for (let j = 0; j < n; j++) if (!used[j]) { if (c === 0) { v = j; break; } c--; }
    a[i] = v; used[v] = true;
  }
}
function stateCoords(st) {
  const flip = flipIndex(st.eo);
  const twist = twistIndex(st.co);
  let mask = 0;
  for (let i = 0; i < 12; i++) if (st.ep[i] >= 8) mask |= 1 << i;
  const slice = sliceIndexFromMask(mask);
  return { flip, twist, slice };
}
// Phase-2 coordinates of a G1 state (middle edges in middle positions).
function g1Coords(st) {
  const cp = permIndex(st.cp);
  const ep = permIndex(st.ep.slice(0, 8));
  const sp = permIndex(st.ep.slice(8).map((v) => v - 8));
  return { cp, ep, sp };
}

// ---------------------------------------------------------------------------
// Coordinate move tables, built at runtime from the cubie move tables.
// ---------------------------------------------------------------------------
function buildCoordMoveTables() {
  const flipMove = new Uint16Array(2048 * 18);
  const twistMove = new Uint16Array(2187 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  const eo = new Array(12), eo2 = new Array(12);
  for (let f = 0; f < 2048; f++) {
    flipDecode(f, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let to = 0; to < 12; to++) eo2[to] = (eo[mv.ep[to]] + mv.eo[to]) & 1;
      flipMove[f * 18 + m] = flipIndex(eo2);
    }
  }
  const co = new Array(8), co2 = new Array(8);
  for (let t = 0; t < 2187; t++) {
    twistDecode(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let to = 0; to < 8; to++) co2[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      twistMove[t * 18 + m] = twistIndex(co2);
    }
  }
  for (let s = 0; s < 495; s++) {
    const mask = sliceMask(s);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let m2 = 0;
      for (let to = 0; to < 12; to++) if ((mask >> mv.ep[to]) & 1) m2 |= 1 << to;
      sliceMove[s * 18 + m] = sliceIndexFromMask(m2);
    }
  }
  // Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
  const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  const cpMove2 = new Uint16Array(40320 * 10);
  const epMove2 = new Uint16Array(40320 * 10);
  const spMove2 = new Uint8Array(24 * 10);
  const a = new Array(8), a2 = new Array(8);
  for (let i = 0; i < 40320; i++) {
    permDecode(i, 8, a);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2[k]];
      for (let to = 0; to < 8; to++) a2[to] = a[mv.cp[to]];
      cpMove2[i * 10 + k] = permIndex(a2);
      for (let to = 0; to < 8; to++) a2[to] = a[mv.ep[to]];
      epMove2[i * 10 + k] = permIndex(a2);
    }
  }
  const b = new Array(4), b2 = new Array(4);
  for (let i = 0; i < 24; i++) {
    permDecode(i, 4, b);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2[k]];
      for (let to = 0; to < 4; to++) b2[to] = b[mv.ep[to + 8] - 8];
      spMove2[i * 10 + k] = permIndex(b2);
    }
  }
  return { flipMove, twistMove, sliceMove, cpMove2, epMove2, spMove2, P2 };
}

// BFS depth table over a coordinate pair: dist[a*N2+b], -1 unvisited -> 255.
function buildPrune(size1, size2, moves, next1, next2) {
  const dist = new Uint8Array(size1 * size2).fill(255);
  const queue = new Int32Array(size1 * size2);
  let qh = 0, qt = 0;
  dist[0] = 0;
  queue[qt++] = 0;
  while (qh < qt) {
    const cur = queue[qh++];
    const d = dist[cur] + 1;
    const a = (cur / size2) | 0, b = cur % size2;
    for (let m = 0; m < moves; m++) {
      const n = next1[a * moves + m] * size2 + next2[b * moves + m];
      if (dist[n] === 255) { dist[n] = d; queue[qt++] = n; }
    }
  }
  return dist;
}
function buildPruneTables(T) {
  const flipSlice = buildPrune(2048, 495, 18, T.flipMove, T.sliceMove);
  const twistSlice = buildPrune(2187, 495, 18, T.twistMove, T.sliceMove);
  const cornSlice = buildPrune(40320, 24, 10, T.cpMove2, T.spMove2);
  const edgeSlice = buildPrune(40320, 24, 10, T.epMove2, T.spMove2);
  return { flipSlice, twistSlice, cornSlice, edgeSlice };
}

// ---------------------------------------------------------------------------
// Two-phase search. All budgets are node counts, never wall-clock, so two
// runs on the same set produce byte-identical output.
// ---------------------------------------------------------------------------
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face: U<->D, R<->L, F<->B
const P2_FACES = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5]; // face of each phase-2 slot

class Solver {
  constructor(T, P) {
    this.T = T; this.P = P;
    this.path1 = new Int8Array(13);
    this.path2 = new Int8Array(13);
    this.nodes = 0;
    this.budget = 0;
    this.bestTotal = 23;
    this.bestMoves = null;
    this.aborted = false;
    this.init = null;
    this.p2Limit = 0; // per phase-2 call node cap
  }

  // Phase-2 IDA* from a G1 state; returns true when a solution is found.
  dfs2(cp, ep, sp, depth, maxDepth, prevFace) {
    if (this.aborted) return false;
    if (++this.nodes > this.budget) { this.aborted = true; return false; }
    const h = Math.max(this.P.cornSlice[cp * 24 + sp], this.P.edgeSlice[ep * 24 + sp]);
    if (depth + h > maxDepth) return false;
    if (h === 0) { this.foundDepth2 = depth; return true; }
    if (depth === maxDepth) return false;
    const T = this.T;
    for (let k = 0; k < 10; k++) {
      const f = P2_FACES[k];
      if (f === prevFace) continue;
      if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
      this.path2[depth] = k;
      if (this.dfs2(T.cpMove2[cp * 10 + k], T.epMove2[ep * 10 + k], T.spMove2[sp * 10 + k], depth + 1, maxDepth, f)) return true;
      if (this.aborted) return false;
    }
    return false;
  }

  tryPhase2(depth1) {
    const limit = this.bestTotal - 1 - depth1;
    if (limit < 0) return;
    // Replay the phase-1 path on the initial cube to reach the G1 state.
    const st = cloneState(this.init);
    for (let i = 0; i < depth1; i++) applyMove(st, MOVES[this.path1[i]]);
    const g = g1Coords(st);
    const h2 = Math.max(this.P.cornSlice[g.cp * 24 + g.sp], this.P.edgeSlice[g.ep * 24 + g.sp]);
    if (h2 > limit) return;
    const savedNodes = this.nodes;
    this.nodes = 0; // per-call accounting: reuse this.nodes as the call counter
    const savedBudget = this.budget;
    this.budget = this.p2Limit;
    this.aborted = false;
    // Iterative deepening on the phase-2 depth, so the first solution found
    // for this G1 state is its shortest one.
    let found = false;
    for (let d2 = h2; d2 <= limit && !found; d2++) {
      this.foundDepth2 = 0;
      found = this.dfs2(g.cp, g.ep, g.sp, 0, d2, -1);
      if (this.aborted) break;
    }
    const used = this.nodes;
    this.nodes = savedNodes + used;
    this.budget = savedBudget;
    this.aborted = this.nodes > savedBudget;
    if (found) {
      const total = depth1 + this.foundDepth2;
      const moves = [];
      for (let i = 0; i < depth1; i++) moves.push(this.path1[i]);
      for (let i = 0; i < this.foundDepth2; i++) moves.push(this.T.P2[this.path2[i]]);
      this.bestTotal = total;
      this.bestMoves = moves;
    }
  }

  // Phase-1 DFS enumerating G1 states up to maxDepth1.
  dfs1(flip, twist, slice, depth, maxDepth1, prevFace) {
    if (this.aborted) return;
    if (++this.nodes > this.budget) { this.aborted = true; return; }
    const h = Math.max(this.P.flipSlice[flip * 495 + slice], this.P.twistSlice[twist * 495 + slice]);
    if (depth + h > maxDepth1) return;
    if (h === 0) {
      // In G1: try phase 2, then stop extending phase 1 (trailing U/D turns
      // belong to phase 2).
      this.tryPhase2(depth);
      return;
    }
    if (depth === maxDepth1) return;
    // From here the total can only reach depth + 1 or more; if that cannot
    // improve on the best, stop this branch.
    if (depth + 1 >= this.bestTotal) return;
    const T = this.T;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
      this.path1[depth] = m;
      this.dfs1(T.flipMove[flip * 18 + m], T.twistMove[twist * 18 + m], T.sliceMove[slice * 18 + m], depth + 1, maxDepth1, f);
      if (this.aborted) return;
    }
  }

  solve(st, budget, p2Limit) {
    this.init = cloneState(st);
    this.nodes = 0;
    this.budget = budget;
    this.p2Limit = p2Limit;
    this.bestTotal = 23;
    this.bestMoves = null;
    this.aborted = false;
    this.foundDepth2 = 0;
    const c = stateCoords(st);
    // Wrap dfs2 to record the found depth: patch via a field set in dfs2's
    // success path. (dfs2 returns true at depth == found length; capture by
    // re-deriving: the recursion returns true up the chain, so record depth
    // when h === 0.)
    this.dfs1(c.flip, c.twist, c.slice, 0, MAXD1, -1);
    return this.bestMoves;
  }
}

// ---------------------------------------------------------------------------
// Driver: read every /input/<id>/cube.txt, solve, write /output/<id>/solution.txt.
// Budgets are node counts (deterministic). Env overrides are for local tuning
// only; the shipped entry uses fixed constants.
// ---------------------------------------------------------------------------
// Node budgets (deterministic: never the wall clock). Per cube the search
// is capped at 50M nodes; each phase-2 call at 200k nodes; phase 1 to depth 12.
const BUDGET = 50000000;
const P2LIMIT = 200000;
const MAXD1 = 12;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const T = buildCoordMoveTables();
  const P = buildPruneTables(T);
  const solver = new Solver(T, P);
  for (const id of readdirSync(I).sort()) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const st = parseFacelets(text);
    if (st === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solver.solve(st, BUDGET, P2LIMIT);
    if (moves === null) throw new Error(`${id}: no solution found`);
    // Self-check: replay the solution on the scrambled cube.
    const check = cloneState(st);
    for (const m of moves) applyMove(check, MOVES[m]);
    if (!isSolved(check)) throw new Error(`${id}: solution does not solve the cube`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
