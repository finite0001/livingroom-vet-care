// Integer money helpers. Everything is whole cents; nothing here uses floats
// for a result. Rounding is always "half up" (0.5 goes up), which is the rule
// the IRS and Colorado FAMLI both describe.

/** a * b / d, rounded half up. All three must be whole numbers, a*b >= 0, d > 0. */
export function mulDivRound(a: number, b: number, d: number): number {
  assertWhole(a, "a");
  assertWhole(b, "b");
  assertWhole(d, "d");
  if (d <= 0) throw new Error("Payroll math error: divisor must be above zero.");
  const n = BigInt(a) * BigInt(b);
  if (n < 0n) throw new Error("Payroll math error: negative amount in rounding.");
  const D = BigInt(d);
  return toNumber((n * 2n + D) / (2n * D));
}

/** n / d rounded half up, for big whole numbers. n >= 0, d > 0. */
export function bigDivRound(n: bigint, d: bigint): number {
  if (n < 0n || d <= 0n) throw new Error("Payroll math error: bad division.");
  return toNumber((n * 2n + d) / (2n * d));
}

function toNumber(v: bigint): number {
  const out = Number(v);
  if (!Number.isSafeInteger(out)) throw new Error("Payroll math error: amount too large.");
  return out;
}

export function assertWhole(v: number, name: string): void {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) {
    throw new Error(`${name} must be a whole number of cents. Got: ${String(v)}`);
  }
}

/** "$1,234.56" for messages people read. */
export function dollars(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (abs % 100).toString().padStart(2, "0");
  return `${sign}$${whole}.${frac}`;
}

/** Adds whole-cent amounts and refuses a total too large to hold exactly. */
export function safeSum(values: number[], name: string): number {
  let total = 0;
  for (const v of values) {
    total += v;
    if (!Number.isSafeInteger(total)) throw new Error(`${name} is too large to add up exactly.`);
  }
  return total;
}

/** a * b for whole numbers, refusing a result too large to hold exactly. */
export function safeMul(a: number, b: number, name: string): number {
  const out = a * b;
  if (!Number.isSafeInteger(out)) throw new Error(`${name} is too large to figure exactly.`);
  return out;
}

/** True for a real calendar date written YYYY-MM-DD (2027-02-31 is not one). */
export function isRealDate(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return d <= days;
}
