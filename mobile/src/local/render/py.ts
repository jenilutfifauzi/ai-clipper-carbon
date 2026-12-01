// Python's number semantics, for the render port (src/local/render) to build the same plans and the
// same ffmpeg arguments as backend/app does, byte for byte: round() and float formatting (repr, `:.Nf`,
// `:g`), floor division and modulo, and json.dumps. Pure, so node's tests run it.
//
// Python keeps ints and floats apart and prints them differently (`f"{1080}"` is "1080", `f"{1080.0}"`
// is "1080.0"); a number here is either, so a port prints an int with `String(n)` and a float with
// `pyStr(n)`, as the Python value it stands for is one or the other.

// The digits and decimal exponent of `value`'s shortest round-trip form: 0.0125 is ("125", -2).
function shortest(value: number): { digits: string; exponent: number } {
  const [mantissa, exponent] = Math.abs(value).toExponential().split("e");
  return { digits: mantissa.replace(".", ""), exponent: Number(exponent) };
}

// repr() (and str()) of a float: 1.0, 0.1, 1e-05, 1e+16, inf, nan.
export function pyStr(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  if (value === 0) return Object.is(value, -0) ? "-0.0" : "0.0";
  const sign = value < 0 ? "-" : "";
  const { digits, exponent } = shortest(value);
  if (exponent < -4 || exponent >= 16) {
    const mantissa = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${mantissa}e${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  if (exponent < 0) return `${sign}0.${"0".repeat(-exponent - 1)}${digits}`;
  const whole = digits.slice(0, exponent + 1).padEnd(exponent + 1, "0");
  const fraction = digits.slice(exponent + 1);
  return `${sign}${whole}.${fraction || "0"}`;
}

// A value as f"{value}" prints it: an int as an int, a float by repr. For a number known to be an int
// (`int`), or a float.
export const pyInt = (value: number): string => String(Math.trunc(value));

// Whether `value` is exactly halfway between two multiples of 10^-digits (a tie that Python rounds to
// even and JavaScript's toFixed rounds away from zero).
function tie(value: number, digits: number): boolean {
  const exact = Math.abs(value).toFixed(100);
  const point = exact.indexOf(".");
  const rest = exact.slice(point + 1 + digits);
  return rest[0] === "5" && /^5?0*$/.test(rest);
}

// f"{value:.{digits}f}": correctly rounded, ties to even, as Python formats it.
export function fixed(value: number, digits: number): string {
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  if (Math.abs(value) >= 1e21) return BigInt(Math.round(value)).toString() + (digits ? `.${"0".repeat(digits)}` : "");
  const rounded = value.toFixed(digits);
  if (!tie(value, digits)) return Object.is(value, -0) ? `-${rounded}` : rounded;
  // toFixed rounded the tie away from zero; Python keeps it when the digit before it is even.
  const exact = Math.abs(value).toFixed(100);
  const point = exact.indexOf(".");
  const truncated = digits ? exact.slice(0, point + 1 + digits) : exact.slice(0, point);
  const last = Number(truncated[truncated.length - 1]);
  const sign = value < 0 ? "-" : "";
  return last % 2 === 0 ? `${sign}${truncated}` : rounded;
}

// round(value) (an int) or round(value, digits) (a float): ties to even, correctly rounded.
export function pyRound(value: number, digits?: number): number {
  if (!Number.isFinite(value)) return value;
  if (digits === undefined || digits === 0) {
    const floor = Math.floor(value);
    const diff = value - floor;
    const whole = diff === 0.5 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(value);
    return whole === 0 ? 0 : whole;
  }
  if (digits < 0) {
    const factor = 10 ** -digits;
    return pyRound(value / factor) * factor;
  }
  return Number(fixed(value, digits));
}

// f"{value:g}" (and `:.{precision}g`): `precision` significant digits, trailing zeros dropped,
// scientific below 1e-4 or from 10^precision.
export function fmtG(value: number, precision = 6): string {
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  const p = precision === 0 ? 1 : precision;
  if (value === 0) return Object.is(value, -0) ? "-0" : "0";
  const [mantissa, exp] = value.toExponential(p - 1).split("e");
  const exponent = Number(exp);
  const strip = (text: string) => (text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text);
  if (exponent < -4 || exponent >= p) {
    return `${strip(mantissa)}e${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  return strip(fixed(value, p - 1 - exponent));
}

// Python's `//` and `%`: floored, the remainder taking the divisor's sign.
export const floorDiv = (a: number, b: number): number => Math.floor(a / b);
export function pyMod(a: number, b: number): number {
  const remainder = a % b;
  return remainder !== 0 && remainder < 0 !== b < 0 ? remainder + b : remainder;
}

// A number json.dumps (and pyJsonDumps) writes as a float: 1.0, not 1.
export class PyFloat {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
}

// json.dumps(value) with its defaults (", " and ": " separators, ensure_ascii), sorted keys with
// `sortKeys`. A number is written as an int when it is integral, unless it is a PyFloat (or `floats`
// says that key's value is a float); a float NaN or infinity as Python writes it.
export function pyJsonDumps(value: unknown, options: { sortKeys?: boolean; floats?: (key: string) => boolean } = {}): string {
  const write = (each: unknown, key: string | null): string => {
    if (each === null || each === undefined) return "null";
    if (each instanceof PyFloat) return jsonFloat(each.value);
    if (typeof each === "number") {
      if (Number.isInteger(each) && !(key !== null && options.floats?.(key))) return String(each);
      return jsonFloat(each);
    }
    if (typeof each === "boolean") return each ? "true" : "false";
    if (typeof each === "string") return pyJsonString(each);
    if (Array.isArray(each)) return `[${each.map((item) => write(item, key)).join(", ")}]`;
    const entries = Object.entries(each as Record<string, unknown>).filter(([, item]) => item !== undefined);
    if (options.sortKeys) entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([name, item]) => `${pyJsonString(name)}: ${write(item, name)}`).join(", ")}}`;
  };
  return write(value, null);
}

function jsonFloat(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return value > 0 ? "Infinity" : "-Infinity";
  return pyStr(value);
}

// A string as json.dumps writes it with ensure_ascii: non-ASCII as \uXXXX (UTF-16 code units).
export function pyJsonString(text: string): string {
  return JSON.stringify(text).replace(/[\u007f-￿]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// ---- SHA-256 (hashlib.sha256(text.encode()).hexdigest()), synchronous, for names made from hashes ----

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

// UTF-8 bytes of `text`, as str.encode() gives them.
export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? utf8(input) : input;
  const length = bytes.length;
  const padded = new Uint8Array(Math.ceil((length + 9) / 64) * 64);
  padded.set(bytes);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 2 ** 29));
  view.setUint32(padded.length - 4, (length << 3) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choice = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + choice + K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + majority) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}
