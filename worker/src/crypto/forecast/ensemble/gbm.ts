import { rng } from "../metrics.js";

/**
 * Small multiclass (softmax) gradient boosting on histogram-binned features,
 * used only as a stacking meta-model. Second-order (Newton) leaf values,
 * shallow trees, row subsampling, early stopping on the time-ordered tail of the
 * training data, then a refit on all of it with the chosen number of rounds.
 */

export interface GbmParams {
  maxRounds: number;
  depth: number;
  learningRate: number;
  bins: number;
  minLeafHess: number;
  minLeafRows: number;
  l2: number;
  subsample: number;
  patience: number;
  validShare: number;
  seed: number;
}

export const GBM_DEFAULTS: GbmParams = {
  maxRounds: 150,
  depth: 2,
  learningRate: 0.1,
  bins: 32,
  minLeafHess: 20,
  minLeafRows: 100,
  l2: 1,
  subsample: 0.5,
  patience: 15,
  validShare: 0.2,
  seed: 5,
};

interface Node {
  feature: number;
  bin: number;
  left: number;
  right: number;
  value: number;
}

export interface GbmModel {
  edges: Float64Array[];
  init: [number, number, number];
  /** trees[round][class] = nodes (index 0 is the root; feature −1 = leaf). */
  trees: Node[][][];
  learningRate: number;
  rounds: number;
}

function quantileEdges(col: Float64Array, bins: number): Float64Array {
  const s = Float64Array.from(col).sort();
  const edges: number[] = [];
  for (let b = 1; b < bins; b++) {
    const v = s[Math.min(s.length - 1, Math.floor((b * s.length) / bins))] as number;
    if (edges.length === 0 || v > (edges[edges.length - 1] as number)) edges.push(v);
  }
  return Float64Array.from(edges);
}

function binOf(edges: Float64Array, v: number): number {
  let lo = 0;
  let hi = edges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (v > (edges[mid] as number)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function softmax3(f0: number, f1: number, f2: number, out: Float64Array): void {
  const m = Math.max(f0, f1, f2);
  const e0 = Math.exp(f0 - m);
  const e1 = Math.exp(f1 - m);
  const e2 = Math.exp(f2 - m);
  const s = e0 + e1 + e2;
  out[0] = e0 / s;
  out[1] = e1 / s;
  out[2] = e2 / s;
}

function buildTree(binned: Uint8Array[], nb: number[], rows: Int32Array, g: Float64Array, h: Float64Array, p: GbmParams): Node[] {
  const nodes: Node[] = [];
  const d = binned.length;
  const grow = (idx: Int32Array, depth: number): number => {
    let G = 0;
    let H = 0;
    for (const r of idx) {
      G += g[r] as number;
      H += h[r] as number;
    }
    const me = nodes.length;
    nodes.push({ feature: -1, bin: 0, left: -1, right: -1, value: -G / (H + p.l2) });
    if (depth >= p.depth || idx.length < 2 * p.minLeafRows) return me;
    const parentScore = (G * G) / (H + p.l2);
    let best = { gain: 1e-9, f: -1, b: -1 };
    for (let f = 0; f < d; f++) {
      const B = nb[f] as number;
      const hg = new Float64Array(B);
      const hh = new Float64Array(B);
      const hc = new Int32Array(B);
      const col = binned[f] as Uint8Array;
      for (const r of idx) {
        const b = col[r] as number;
        hg[b] = (hg[b] as number) + (g[r] as number);
        hh[b] = (hh[b] as number) + (h[r] as number);
        hc[b] = (hc[b] as number) + 1;
      }
      let gl = 0;
      let hl = 0;
      let cl = 0;
      for (let b = 0; b < B - 1; b++) {
        gl += hg[b] as number;
        hl += hh[b] as number;
        cl += hc[b] as number;
        const cr = idx.length - cl;
        if (cl < p.minLeafRows || cr < p.minLeafRows || hl < p.minLeafHess || H - hl < p.minLeafHess) continue;
        const gain = (gl * gl) / (hl + p.l2) + ((G - gl) * (G - gl)) / (H - hl + p.l2) - parentScore;
        if (gain > best.gain) best = { gain, f, b };
      }
    }
    if (best.f < 0) return me;
    const col = binned[best.f] as Uint8Array;
    const L: number[] = [];
    const R: number[] = [];
    for (const r of idx) ((col[r] as number) <= best.b ? L : R).push(r);
    const node = nodes[me] as Node;
    node.feature = best.f;
    node.bin = best.b;
    node.left = grow(Int32Array.from(L), depth + 1);
    node.right = grow(Int32Array.from(R), depth + 1);
    return me;
  };
  grow(rows, 0);
  return nodes;
}

const treeValue = (nodes: Node[], bins: (f: number) => number): number => {
  let k = 0;
  for (;;) {
    const n = nodes[k] as Node;
    if (n.feature < 0) return n.value;
    k = bins(n.feature) <= n.bin ? n.left : n.right;
  }
};

function train(X: readonly Float64Array[], y: ArrayLike<number>, p: GbmParams, rounds: number, valid: { X: readonly Float64Array[]; y: ArrayLike<number> } | null): { model: GbmModel; bestRounds: number } {
  const n = X.length;
  const d = X[0]?.length ?? 0;
  const edges = Array.from({ length: d }, (_, f) => quantileEdges(Float64Array.from(X, (x) => x[f] as number), p.bins));
  const nb = edges.map((e) => e.length + 1);
  const binned = edges.map((e, f) => Uint8Array.from(X, (x) => binOf(e, x[f] as number)));
  const counts = [1, 1, 1];
  for (let i = 0; i < n; i++) counts[y[i] as number] = (counts[y[i] as number] as number) + 1;
  const tot = counts[0]! + counts[1]! + counts[2]!;
  const init: [number, number, number] = [Math.log(counts[0]! / tot), Math.log(counts[1]! / tot), Math.log(counts[2]! / tot)];
  const F = [new Float64Array(n).fill(init[0]), new Float64Array(n).fill(init[1]), new Float64Array(n).fill(init[2])];
  const vb = valid ? edges.map((e, f) => Uint8Array.from(valid.X, (x) => binOf(e, x[f] as number))) : [];
  const vn = valid?.X.length ?? 0;
  const VF = [new Float64Array(vn).fill(init[0]), new Float64Array(vn).fill(init[1]), new Float64Array(vn).fill(init[2])];
  const rand = rng(p.seed);
  const prob = new Float64Array(3);
  const g = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  const h = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  const trees: Node[][][] = [];
  let bestLoss = Infinity;
  let bestRounds = 0;
  for (let it = 0; it < rounds; it++) {
    for (let i = 0; i < n; i++) {
      softmax3(F[0]![i] as number, F[1]![i] as number, F[2]![i] as number, prob);
      for (let c = 0; c < 3; c++) {
        const pc = prob[c] as number;
        g[c]![i] = pc - (y[i] === c ? 1 : 0);
        h[c]![i] = Math.max(pc * (1 - pc), 1e-6);
      }
    }
    const sub: number[] = [];
    for (let i = 0; i < n; i++) if (rand() < p.subsample) sub.push(i);
    const rows = Int32Array.from(sub);
    const round: Node[][] = [];
    for (let c = 0; c < 3; c++) {
      const t = buildTree(binned, nb, rows, g[c] as Float64Array, h[c] as Float64Array, p);
      for (const node of t) node.value *= p.learningRate;
      round.push(t);
      for (let i = 0; i < n; i++) F[c]![i] = (F[c]![i] as number) + treeValue(t, (f) => binned[f]![i] as number);
      for (let i = 0; i < vn; i++) VF[c]![i] = (VF[c]![i] as number) + treeValue(t, (f) => vb[f]![i] as number);
    }
    trees.push(round);
    if (valid) {
      let loss = 0;
      for (let i = 0; i < vn; i++) {
        softmax3(VF[0]![i] as number, VF[1]![i] as number, VF[2]![i] as number, prob);
        loss -= Math.log(Math.max(prob[valid.y[i] as number] as number, 1e-12));
      }
      loss /= Math.max(vn, 1);
      if (loss < bestLoss - 1e-7) {
        bestLoss = loss;
        bestRounds = it + 1;
      } else if (it + 1 - bestRounds >= p.patience) break;
    }
  }
  return { model: { edges, init, trees, learningRate: p.learningRate, rounds: trees.length }, bestRounds: valid ? bestRounds : trees.length };
}

/** Rows must be in time order: the last `validShare` is the early-stopping set. */
export function fitGbm(X: readonly Float64Array[], y: ArrayLike<number>, params: Partial<GbmParams> = {}): GbmModel {
  const p = { ...GBM_DEFAULTS, ...params };
  const cut = Math.floor(X.length * (1 - p.validShare));
  const yArr = Array.from(y as ArrayLike<number>);
  const { bestRounds } = train(X.slice(0, cut), yArr.slice(0, cut), p, p.maxRounds, { X: X.slice(cut), y: yArr.slice(cut) });
  return train(X, yArr, p, Math.max(1, bestRounds), null).model;
}

export function predictGbm(m: GbmModel, x: ArrayLike<number>): [number, number, number] {
  const bins = m.edges.map((e, f) => binOf(e, x[f] as number));
  const F = [m.init[0], m.init[1], m.init[2]];
  for (const round of m.trees) for (let c = 0; c < 3; c++) F[c] = (F[c] as number) + treeValue(round[c] as Node[], (f) => bins[f] as number);
  const out = new Float64Array(3);
  softmax3(F[0] as number, F[1] as number, F[2] as number, out);
  return [out[0] as number, out[1] as number, out[2] as number];
}
