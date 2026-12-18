/**
 * Multinomial (3-class) logistic regression with L2 penalty, fitted by damped
 * Newton steps. Class 1 ("flat") is the reference (logit 0); classes 0 and 2 each
 * have an intercept + one weight per feature. Inputs are standardised with the
 * training mean/std and clipped to ±CLIP so a single outlier cannot dominate.
 */

export const CLIP = 5;

export interface Scaler {
  mean: number[];
  std: number[];
}

export interface LogisticModel {
  scaler: Scaler;
  /** [down, up] weight vectors, each [intercept, w_1..w_d]. */
  w: [number[], number[]];
  lambda: number;
  iterations: number;
}

export function fitScaler(xs: readonly Float64Array[]): Scaler {
  const d = xs[0]?.length ?? 0;
  const mean = new Array<number>(d).fill(0);
  const std = new Array<number>(d).fill(0);
  for (const x of xs) for (let j = 0; j < d; j++) mean[j] = (mean[j] as number) + (x[j] as number);
  for (let j = 0; j < d; j++) mean[j] = (mean[j] as number) / Math.max(xs.length, 1);
  for (const x of xs) for (let j = 0; j < d; j++) std[j] = (std[j] as number) + ((x[j] as number) - (mean[j] as number)) ** 2;
  for (let j = 0; j < d; j++) std[j] = Math.sqrt((std[j] as number) / Math.max(xs.length - 1, 1)) || 1;
  return { mean, std };
}

export function standardize(x: ArrayLike<number>, s: Scaler): Float64Array {
  const out = new Float64Array(x.length);
  for (let j = 0; j < x.length; j++) {
    const z = ((x[j] as number) - (s.mean[j] as number)) / (s.std[j] as number);
    out[j] = Math.max(-CLIP, Math.min(CLIP, z));
  }
  return out;
}

/** Logits [down, flat, up] for a standardised row. */
function logits(w: readonly [ArrayLike<number>, ArrayLike<number>], z: ArrayLike<number>): [number, number, number] {
  let a = w[0][0] as number;
  let b = w[1][0] as number;
  for (let j = 0; j < z.length; j++) {
    a += (w[0][j + 1] as number) * (z[j] as number);
    b += (w[1][j + 1] as number) * (z[j] as number);
  }
  return [a, 0, b];
}

function softmax(l: [number, number, number]): [number, number, number] {
  const m = Math.max(l[0], l[1], l[2]);
  const e0 = Math.exp(l[0] - m);
  const e1 = Math.exp(l[1] - m);
  const e2 = Math.exp(l[2] - m);
  const s = e0 + e1 + e2;
  return [e0 / s, e1 / s, e2 / s];
}

export function predictStd(model: Pick<LogisticModel, "w">, z: ArrayLike<number>): [number, number, number] {
  return softmax(logits(model.w, z));
}

export function predict(model: LogisticModel, x: ArrayLike<number>): [number, number, number] {
  return predictStd(model, standardize(x, model.scaler));
}

/** Cholesky solve of the symmetric positive-definite system A·x = b (A row-major, n×n). */
export function choleskySolve(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j] as number;
      for (let k = 0; k < j; k++) s -= (L[i * n + k] as number) * (L[j * n + k] as number);
      if (i === j) {
        if (s <= 0) throw new Error("matrix not positive definite");
        L[i * n + i] = Math.sqrt(s);
      } else {
        L[i * n + j] = s / (L[j * n + j] as number);
      }
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i] as number;
    for (let k = 0; k < i; k++) s -= (L[i * n + k] as number) * (y[k] as number);
    y[i] = s / (L[i * n + i] as number);
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i] as number;
    for (let k = i + 1; k < n; k++) s -= (L[k * n + i] as number) * (x[k] as number);
    x[i] = s / (L[i * n + i] as number);
  }
  return x;
}

interface FitData {
  z: Float64Array[]; // standardised rows
  y: ArrayLike<number>; // 0 | 1 | 2
}

function objective(theta: Float64Array, data: FitData, d: number, lambda: number): number {
  const p = d + 1;
  const w: [Float64Array, Float64Array] = [theta.subarray(0, p), theta.subarray(p, 2 * p)];
  let loss = 0;
  for (let i = 0; i < data.z.length; i++) {
    const pr = softmax(logits(w, data.z[i] as Float64Array));
    loss -= Math.log(Math.max(pr[data.y[i] as number] as number, 1e-15));
  }
  let pen = 0;
  for (let j = 1; j < p; j++) pen += (theta[j] as number) ** 2 + (theta[p + j] as number) ** 2;
  return loss / data.z.length + 0.5 * lambda * pen;
}

/** Fits on raw rows (the scaler is learned from them). */
export function fitLogistic(xs: readonly Float64Array[], ys: ArrayLike<number>, lambda: number, maxIter = 30): LogisticModel {
  if (xs.length === 0) throw new Error("no training rows");
  const scaler = fitScaler(xs);
  const z = xs.map((x) => standardize(x, scaler));
  const d = z[0]?.length ?? 0;
  const p = d + 1;
  const P = 2 * p;
  const n = z.length;
  const theta = new Float64Array(P);
  // Start from the class priors (intercepts only).
  const counts = [1, 1, 1];
  for (let i = 0; i < n; i++) counts[ys[i] as number] = (counts[ys[i] as number] as number) + 1;
  theta[0] = Math.log((counts[0] as number) / (counts[1] as number));
  theta[p] = Math.log((counts[2] as number) / (counts[1] as number));
  const data: FitData = { z, y: ys };
  let obj = objective(theta, data, d, lambda);
  let it = 0;
  const xi = new Float64Array(p);
  for (; it < maxIter; it++) {
    const g = new Float64Array(P);
    const H = new Float64Array(P * P);
    for (let i = 0; i < n; i++) {
      const zi = z[i] as Float64Array;
      xi[0] = 1;
      xi.set(zi, 1);
      const pr = softmax(logits([theta.subarray(0, p), theta.subarray(p)], zi));
      const p0 = pr[0];
      const p2 = pr[2];
      const yi = ys[i] as number;
      const r0 = p0 - (yi === 0 ? 1 : 0);
      const r2 = p2 - (yi === 2 ? 1 : 0);
      const h00 = p0 * (1 - p0);
      const h22 = p2 * (1 - p2);
      const h02 = -p0 * p2;
      for (let a = 0; a < p; a++) {
        const xa = xi[a] as number;
        g[a] = (g[a] as number) + r0 * xa;
        g[p + a] = (g[p + a] as number) + r2 * xa;
        // Upper triangle of each block only (mirrored below).
        for (let b = a; b < p; b++) {
          const xb = xa * (xi[b] as number);
          H[a * P + b] = (H[a * P + b] as number) + h00 * xb;
          H[(p + a) * P + (p + b)] = (H[(p + a) * P + (p + b)] as number) + h22 * xb;
        }
        for (let b = 0; b < p; b++) H[a * P + (p + b)] = (H[a * P + (p + b)] as number) + h02 * xa * (xi[b] as number);
      }
    }
    for (let a = 0; a < P; a++) {
      g[a] = (g[a] as number) / n;
      for (let b = a; b < P; b++) H[a * P + b] = (H[a * P + b] as number) / n;
    }
    for (let a = 0; a < P; a++) for (let b = 0; b < a; b++) H[a * P + b] = H[b * P + a] as number;
    for (let j = 1; j < p; j++) {
      g[j] = (g[j] as number) + lambda * (theta[j] as number);
      g[p + j] = (g[p + j] as number) + lambda * (theta[p + j] as number);
      H[j * P + j] = (H[j * P + j] as number) + lambda;
      H[(p + j) * P + (p + j)] = (H[(p + j) * P + (p + j)] as number) + lambda;
    }
    for (let a = 0; a < P; a++) H[a * P + a] = (H[a * P + a] as number) + 1e-9;
    const step = choleskySolve(H, g, P);
    let t = 1;
    let next = theta;
    let nextObj = obj;
    for (let ls = 0; ls < 20; ls++) {
      const cand = new Float64Array(P);
      for (let a = 0; a < P; a++) cand[a] = (theta[a] as number) - t * (step[a] as number);
      const o = objective(cand, data, d, lambda);
      if (o <= obj) {
        next = cand;
        nextObj = o;
        break;
      }
      t /= 2;
    }
    const improvement = obj - nextObj;
    theta.set(next);
    obj = nextObj;
    let maxStep = 0;
    for (let a = 0; a < P; a++) maxStep = Math.max(maxStep, Math.abs(t * (step[a] as number)));
    if (maxStep < 1e-7 || improvement < 1e-10) {
      it++;
      break;
    }
  }
  return { scaler, w: [Array.from(theta.subarray(0, p)), Array.from(theta.subarray(p))], lambda, iterations: it };
}
