// Imported Looks' `.cube` files (backend/app/looks.py): read as text (`parseCube`), a 3D table of 2 to
// LARGEST_TABLE a side, its domain resampled to 0..1, refused naming its line otherwise; written back as
// ffmpeg's lut3d reads it (`cubeText`); and the table per channel and 3×3 matrix the preview draws in
// its place, fitted by least squares (`fitTable`), near, not exact. Pure, so node's tests run it.

// Texels a side the largest table taken has, and the largest file.
export const LARGEST_TABLE = 65;
export const MAX_UPLOAD_BYTES = 16 * 2 ** 20;
export const NAME_LENGTH = 40;
// The entries of each fitted table, as the fold's (app/grading.py's TABLE_SIZE).
export const FIT_SIZE = 256;

export class BadCube extends Error {}

// A 3D table: `size` a side, its texels [b][g][r] each [R, G, B] on 0..1, flattened (red fastest).
export interface Table {
  size: number;
  values: Float64Array;
}

export interface Fit {
  tables: [number[], number[], number[]];
  matrix: [[number, number, number], [number, number, number], [number, number, number]];
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$|^[+-]?(inf|infinity|nan)$/i;

function isNumber(word: string): boolean {
  return NUMBER.test(word);
}

function numbers(text: string, count: number, line: number, problem: string): number[] {
  const words = text.split(/\s+/).filter(Boolean);
  const values = words.every(isNumber) ? words.map(Number) : [];
  if (values.length !== count || !values.every(Number.isFinite)) throw new BadCube(`Line ${line}: ${problem}`);
  return values;
}

// The TITLE (null for none) and the 3D table of the `.cube` file `text`. BadCube naming the line for a
// 1D table, a size out of 2..LARGEST_TABLE, a line that isn't a keyword or three numbers, or rows that
// aren't the size's.
export function parseCube(text: string): { title: string | null; table: Table } {
  let title: string | null = null;
  let size: number | null = null;
  let domainMin = [0, 0, 0];
  let domainMax = [1, 1, 1];
  let rows: Float64Array | null = null;
  let count = 0;
  let last = 0;
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  for (let index = 0; index < lines.length; index++) {
    const number = index + 1;
    const line = lines[index].split("#", 1)[0].trim();
    if (!line) continue;
    last = number;
    const space = line.indexOf(" ");
    const head = space < 0 ? line : line.slice(0, space);
    const rest = space < 0 ? "" : line.slice(space + 1).trim();
    if (head === "TITLE") {
      title = rest.replace(/^"+|"+$/g, "").trim().slice(0, 200) || null;
    } else if (head === "LUT_1D_SIZE") {
      throw new BadCube(`Line ${number}: a 1D table; only 3D tables can be imported`);
    } else if (head === "LUT_3D_SIZE") {
      if (size !== null) throw new BadCube(`Line ${number}: a second LUT_3D_SIZE`);
      if (!/^\s*[+-]?\d+\s*$/.test(rest)) throw new BadCube(`Line ${number}: LUT_3D_SIZE needs a whole number`);
      size = parseInt(rest, 10);
      if (!(size >= 2 && size <= LARGEST_TABLE)) throw new BadCube(`Line ${number}: a table ${size} a side; it can be 2 to ${LARGEST_TABLE}`);
      rows = new Float64Array(size ** 3 * 3);
    } else if (head === "DOMAIN_MIN" || head === "DOMAIN_MAX") {
      const triple = numbers(rest, 3, number, `${head} needs three numbers`);
      if (head === "DOMAIN_MIN") domainMin = triple;
      else domainMax = triple;
    } else if (head === "LUT_3D_INPUT_RANGE") {
      const [low, high] = numbers(rest, 2, number, `${head} needs two numbers`);
      domainMin = [low, low, low];
      domainMax = [high, high, high];
    } else if (/^\p{L}/u.test(head) && !isNumber(head)) {
      // Another tool's keyword, such as Resolve's LUT_IN_VIDEO_RANGE: nothing the rows depend on.
      continue;
    } else {
      if (size === null || rows === null) throw new BadCube(`Line ${number}: a row before LUT_3D_SIZE`);
      if (count === size ** 3) throw new BadCube(`Line ${number}: more rows than a table ${size} a side has (${size ** 3})`);
      rows.set(numbers(line, 3, number, "expected three numbers"), count * 3);
      count++;
    }
  }
  if (size === null || rows === null) throw new BadCube(`Line ${Math.max(last, 1)}: no LUT_3D_SIZE: only 3D tables can be imported`);
  if (count !== size ** 3) throw new BadCube(`Line ${last}: the file ends after ${count} rows; a table ${size} a side has ${size ** 3}`);
  for (let channel = 0; channel < 3; channel++) {
    if (!(domainMax[channel] > domainMin[channel])) {
      throw new BadCube(`The domain of ${"RGB"[channel]} is empty: DOMAIN_MAX must be above DOMAIN_MIN`);
    }
  }
  let table: Table = { size, values: rows };
  if (domainMin.some((v) => v !== 0) || domainMax.some((v) => v !== 1)) table = resampled(table, domainMin, domainMax);
  for (let i = 0; i < table.values.length; i++) table.values[i] = Math.min(1, Math.max(0, table.values[i]));
  return { title, table };
}

function linspace(size: number): number[] {
  return Array.from({ length: size }, (_, i) => (size === 1 ? 0 : i / (size - 1)));
}

// `table`, whose inputs span `low`..`high` per channel, sampled again (trilinearly, as lut3d reads it)
// at inputs on 0..1, those outside its domain held at its edge.
function resampled(table: Table, low: number[], high: number[]): Table {
  const { size } = table;
  const grid = linspace(size);
  let values = table.values;
  // Axes 2, 1 and 0 ([b][g][r]) are red, green and blue.
  for (const [axis, channel] of [[2, 0], [1, 1], [0, 2]] as const) {
    const at = grid.map((g) => Math.min(1, Math.max(0, (g - low[channel]) / (high[channel] - low[channel]))) * (size - 1));
    const below = at.map((a) => Math.min(Math.floor(a), size - 2));
    const out = new Float64Array(values.length);
    const stride = axis === 2 ? 1 : axis === 1 ? size : size * size;
    for (let b = 0; b < size; b++) {
      for (let g = 0; g < size; g++) {
        for (let r = 0; r < size; r++) {
          const i = [b, g, r][axis];
          const base = ((b * size + g) * size + r) - i * stride;
          const weight = at[i] - below[i];
          const from = (base + below[i] * stride) * 3;
          const to = (base + (below[i] + 1) * stride) * 3;
          const target = ((b * size + g) * size + r) * 3;
          for (let c = 0; c < 3; c++) out[target + c] = values[from + c] * (1 - weight) + values[to + c] * weight;
        }
      }
    }
    values = out;
  }
  return { size, values };
}

// The identity table's inputs, texel by texel ([b][g][r], red fastest): [R, G, B] each.
function identity(size: number): Float64Array {
  const grid = linspace(size);
  const values = new Float64Array(size ** 3 * 3);
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const i = ((b * size + g) * size + r) * 3;
        values[i] = grid[r];
        values[i + 1] = grid[g];
        values[i + 2] = grid[b];
      }
    }
  }
  return values;
}

// A JSON string as Python's json.dumps writes it: non-ASCII characters escaped.
function pyJson(text: string): string {
  return JSON.stringify(text).replace(/[\u007f-￿]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// The `.cube` file of `table`, as ffmpeg's lut3d reads it.
export function cubeText(table: Table, title?: string | null): string {
  const head = [...(title ? [`TITLE ${pyJson(title)}`] : []), `LUT_3D_SIZE ${table.size}`];
  const rows: string[] = [];
  const v = table.values;
  for (let i = 0; i < v.length; i += 3) {
    rows.push([v[i], v[i + 1], v[i + 2]].map((x) => Math.min(1, Math.max(0, x)).toFixed(6)).join(" "));
  }
  return [...head, ...rows].join("\n") + "\n";
}

// The SVD of a matrix given by its columns (three), by one-sided Jacobi rotations: its columns made
// orthogonal (A V = U S), what least squares and a pseudo-inverse need, as LAPACK's are.
function svd3(columns: Float64Array[]): { orthogonal: Float64Array[]; singular: number[]; v: number[][] } {
  const a = columns.map((column) => Float64Array.from(column));
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const n = a[0].length;
  for (let sweep = 0; sweep < 60; sweep++) {
    let rotated = false;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      let alpha = 0;
      let beta = 0;
      let gamma = 0;
      const ap = a[p];
      const aq = a[q];
      for (let i = 0; i < n; i++) {
        alpha += ap[i] * ap[i];
        beta += aq[i] * aq[i];
        gamma += ap[i] * aq[i];
      }
      if (gamma === 0 || Math.abs(gamma) <= 1e-15 * Math.sqrt(alpha * beta)) continue;
      rotated = true;
      const zeta = (beta - alpha) / (2 * gamma);
      const t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = c * t;
      for (let i = 0; i < n; i++) {
        const x = ap[i];
        const y = aq[i];
        ap[i] = c * x - s * y;
        aq[i] = s * x + c * y;
      }
      for (let k = 0; k < 3; k++) {
        const x = v[k][p];
        const y = v[k][q];
        v[k][p] = c * x - s * y;
        v[k][q] = s * x + c * y;
      }
    }
    if (!rotated) break;
  }
  const singular = a.map((column) => Math.sqrt(column.reduce((sum, x) => sum + x * x, 0)));
  return { orthogonal: a, singular, v };
}

const EPS = 2.220446049250313e-16;

// The 3×3 X that makes `a` X nearest `b` (numpy's lstsq, rcond=None), both of three columns.
function lstsq(a: Float64Array[], b: Float64Array[]): number[][] {
  const { orthogonal, singular, v } = svd3(a);
  const cutoff = EPS * Math.max(a[0].length, 3) * Math.max(...singular);
  const x = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    if (!(singular[i] > cutoff)) continue;
    const inverse = 1 / (singular[i] * singular[i]);
    for (let j = 0; j < 3; j++) {
      let dot = 0;
      const column = orthogonal[i];
      const target = b[j];
      for (let r = 0; r < column.length; r++) dot += column[r] * target[r];
      for (let k = 0; k < 3; k++) x[k][j] += v[k][i] * inverse * dot;
    }
  }
  return x;
}

// A 3×3 matrix's pseudo-inverse (numpy's pinv).
function pinv(m: number[][]): number[][] {
  const columns = [0, 1, 2].map((j) => Float64Array.from([m[0][j], m[1][j], m[2][j]]));
  const identityColumns = [0, 1, 2].map((j) => Float64Array.from([0, 1, 2].map((i) => (i === j ? 1 : 0))));
  return lstsq(columns, identityColumns);
}

const transpose = (m: number[][]) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => m[j][i]));

function columnsOf(values: Float64Array): Float64Array[] {
  const n = values.length / 3;
  const columns = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) columns[c][i] = values[i * 3 + c];
  return columns;
}

// The mean squared difference of (x columns) @ matrix.T from the outputs.
function meanError(x: Float64Array[], matrix: number[][], outputs: Float64Array[]): number {
  const n = x[0].length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const d = matrix[c][0] * x[0][i] + matrix[c][1] * x[1][i] + matrix[c][2] * x[2][i] - outputs[c][i];
      sum += d * d;
    }
  }
  return sum / (n * 3);
}

function interp(at: number, grid: number[], values: number[]): number {
  if (at <= grid[0]) return values[0];
  if (at >= grid[grid.length - 1]) return values[values.length - 1];
  let i = 1;
  while (grid[i] < at) i++;
  const t = (at - grid[i - 1]) / (grid[i] - grid[i - 1]);
  return values[i - 1] + (values[i] - values[i - 1]) * t;
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6 + 0;

// A table per channel then a 3×3 matrix that draw nearly what the 3D `table` does, by least squares
// over its texels: the matrix fitted to the tables' outputs, then each channel's table to what the
// matrix needs of it, by turns, the best kept. An identity table fits as the identity.
export function fitTable(table: Table, rounds = 12): Fit {
  const { size } = table;
  const inputs = columnsOf(identity(size));
  const outputs = columnsOf(table.values);
  const n = inputs[0].length;
  const levels = inputs.map((column) => Int32Array.from(column, (x) => Math.round(x * (size - 1))));
  let curves = [0, 1, 2].map(() => linspace(size));
  let matrix = transpose(lstsq(inputs, outputs));
  let best = { error: meanError(inputs, matrix, outputs), curves, matrix };
  for (let round = 0; round < rounds; round++) {
    const inverse = transpose(pinv(matrix));
    // wanted = outputs @ pinv(matrix).T
    const wanted = [0, 1, 2].map((c) => {
      const column = new Float64Array(n);
      for (let i = 0; i < n; i++) column[i] = outputs[0][i] * inverse[0][c] + outputs[1][i] * inverse[1][c] + outputs[2][i] * inverse[2][c];
      return column;
    });
    curves = [0, 1, 2].map((c) => {
      const sums = new Float64Array(size);
      const counts = new Float64Array(size);
      for (let i = 0; i < n; i++) {
        sums[levels[c][i]] += wanted[c][i];
        counts[levels[c][i]] += 1;
      }
      return Array.from(sums, (sum, level) => Math.min(1, Math.max(0, sum / counts[level])));
    });
    const toned = [0, 1, 2].map((c) => Float64Array.from(levels[c], (level) => curves[c][level]));
    matrix = transpose(lstsq(toned, outputs));
    const error = meanError(toned, matrix, outputs);
    if (error < best.error - 1e-12) best = { error, curves, matrix };
  }
  const grid = linspace(size);
  const entries = linspace(FIT_SIZE);
  const tables = best.curves.map((curve) => entries.map((at) => round6(interp(at, grid, curve)))) as Fit["tables"];
  const rows = best.matrix.map((row) => row.map(round6)) as Fit["matrix"];
  return { tables, matrix: rows };
}

// `name` (cut to NAME_LENGTH), or with " (2)", " (3)"… when it is taken.
export function uniqueName(name: string, taken: Set<string>): string {
  const first = name.slice(0, NAME_LENGTH).trim();
  if (!taken.has(first)) return first;
  for (let number = 2; number < 10_000; number++) {
    const suffix = ` (${number})`;
    const candidate = `${name.slice(0, NAME_LENGTH - suffix.length).trim()}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return first;
}

// The bytes of an upload as the text of a `.cube` file: BadCube when it is too large or not text.
export function cubeTextOf(bytes: Uint8Array): string {
  if (bytes.length > MAX_UPLOAD_BYTES) throw new BadCube(`A .cube file can be ${MAX_UPLOAD_BYTES / 2 ** 20} MB at most`);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new BadCube("That isn't a .cube file: it isn't text");
  }
}
