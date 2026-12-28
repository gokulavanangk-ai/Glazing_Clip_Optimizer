/**
 * Exact rational arithmetic for tape measurements (inches and 1/16" fractions)
 * and finer custom kerf / trim values, with no floating-point rounding or silent
 * truncation.
 *
 * Every exported rational is normalized to { n, d } where n and d are JavaScript
 * safe integers, d > 0, gcd(|n|, d) = 1 (and n === 0 implies d === 1).
 * Intermediate multiplication / addition / cross-multiplication is performed in
 * BigInt and converted back to Number only after an explicit MAX_SAFE_INTEGER
 * check, so intermediate overflow can never silently corrupt a required cut.
 */

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_DECIMAL_PLACES = 6;
const FRACTION_LABEL_MAX_POWER_OF_TWO = 1024;
const EXACT_FRACTION_LABEL_MAX_DEN = 1000000;

function gcdBig(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x;
}

function toBigStrict(value, label) {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`${label || "Value"} must be a safe integer (no decimals or values above ${Number.MAX_SAFE_INTEGER}).`);
    }
    return BigInt(value);
  }
  throw new Error(`${label || "Value"} must be a safe integer.`);
}

function toSafeNumber(big, message) {
  if (big > MAX_SAFE_BIG || big < -MAX_SAFE_BIG) {
    throw new Error(
      message ||
        `Measurement magnitude exceeds JavaScript safe integer limit (${Number.MAX_SAFE_INTEGER}). Use smaller lengths or simpler fractions.`
    );
  }
  return Number(big);
}

function isPowerOfTwoBig(x) {
  return x > 0n && (x & (x - 1n)) === 0n;
}

function gcd(a, b) {
  const ba = toBigStrict(a, "gcd argument");
  const bb = toBigStrict(b, "gcd argument");
  return Number(gcdBig(ba, bb));
}

function lcm(a, b) {
  const ba = toBigStrict(a, "lcm argument");
  const bb = toBigStrict(b, "lcm argument");
  if (ba === 0n || bb === 0n) return 0;
  const g = gcdBig(ba, bb);
  const res = (ba < 0n ? -ba : ba) / g * (bb < 0n ? -bb : bb);
  return toSafeNumber(
    res,
    "Measurement precision exceeds safe integer limits (common denominator overflow). Use fewer decimal places or simpler fractions."
  );
}

function makeRational(n, d = 1) {
  let bn = toBigStrict(n, "Numerator");
  let bd = toBigStrict(d, "Denominator");
  if (bd === 0n) {
    throw new Error("Fraction denominator must not be zero.");
  }
  if (bd < 0n) {
    bn = -bn;
    bd = -bd;
  }
  if (bn === 0n) return { n: 0, d: 1 };
  const g = gcdBig(bn, bd) || 1n;
  bn /= g;
  bd /= g;
  return {
    n: toSafeNumber(bn, "Numerator exceeds safe integer limits."),
    d: toSafeNumber(bd, "Denominator exceeds safe integer limits."),
  };
}

function parseBigDigits(digits, label) {
  const clean = digits.replace(/^0+/, "") || "0";
  if (clean.length > 18) {
    throw new Error(`${label || "Number"} "${digits}" exceeds safe integer precision limits.`);
  }
  return BigInt(clean);
}

/**
 * Convert a decimal string (including exponential notation from Number#toString)
 * to an exact rational. Supports up to 6 non-trailing decimal places. Values that
 * need more precision are rejected with an explicit error — never truncated.
 */
function decimalToRational(decStr) {
  const s = String(decStr).trim();
  const m = s.match(/^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);
  if (!m) return null;

  const neg = m[1] === "-";
  const intPart = m[2];
  let fracPart = m[3] || "";
  const exp = m[4] ? Number(m[4]) : 0;
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 1000) {
    throw new Error(`Value "${decStr}" exceeds supported numeric range.`);
  }

  fracPart = fracPart.replace(/0+$/, "");
  // Effective decimal places after applying any power-of-ten exponent.
  const scalePow = fracPart.length - exp;
  if (scalePow > MAX_DECIMAL_PLACES) {
    throw new Error(
      `Unsupported decimal precision "${decStr}" (maximum ${MAX_DECIMAL_PLACES} decimal places). Use an exact fraction such as 1/128 instead.`
    );
  }
  if (scalePow < -18) {
    throw new Error(`Value "${decStr}" exceeds safe integer magnitude.`);
  }

  const digitsBig = parseBigDigits(intPart + fracPart, "Value");
  let numBig;
  let denBig;
  if (scalePow >= 0) {
    numBig = digitsBig;
    denBig = 10n ** BigInt(scalePow);
  } else {
    numBig = digitsBig * 10n ** BigInt(-scalePow);
    denBig = 1n;
  }
  if (neg) numBig = -numBig;
  return makeRational(numBig, denBig);
}

/**
 * Parse a decimal or fraction string into an exact rational in inches.
 * Returns null for syntactically invalid / empty input; throws an explicit Error
 * for zero denominators, unsupported precision, or unsafe magnitude overflow.
 *
 * Accepted forms: "12 1/16", "48+3/8", "16/16", "3/32", "1/128", "0.095", "12".
 */
function parseInchesToRational(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "object" && !Array.isArray(value)) {
    if (value.n !== undefined && value.d !== undefined) {
      return makeRational(value.n, value.d);
    }
    return null;
  }
  if (typeof value === "bigint") {
    return makeRational(value, 1n);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    if (Number.isInteger(value)) return makeRational(value, 1);
    return decimalToRational(String(value));
  }

  const s = String(value).replace(/["″]/g, "").trim().replace(/\s+/g, " ");
  if (!s) return null;

  const mixed = s.match(/^(-?)(\d+)\s*(?:\+|\s)\s*(\d+)\s*\/\s*(\d+)$/);
  if (mixed) {
    const whole = parseBigDigits(mixed[2], "Whole inches");
    const num = parseBigDigits(mixed[3], "Fraction numerator");
    const den = parseBigDigits(mixed[4], "Fraction denominator");
    if (den === 0n) throw new Error(`Invalid measurement "${value}": fraction denominator cannot be zero.`);
    let total = whole * den + num;
    if (mixed[1] === "-") total = -total;
    return makeRational(total, den);
  }

  const fracMatch = s.match(/^(-?)(\d+)\s*\/\s*(\d+)$/);
  if (fracMatch) {
    const num = parseBigDigits(fracMatch[2], "Numerator");
    const den = parseBigDigits(fracMatch[3], "Denominator");
    if (den === 0n) throw new Error(`Invalid measurement "${value}": fraction denominator cannot be zero.`);
    return makeRational(fracMatch[1] === "-" ? -num : num, den);
  }

  if (/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s)) {
    return decimalToRational(s);
  }

  return null;
}

/**
 * Convert whole inches + numerator over 16 (allowing 16/16 carry-over) to exact rational.
 * Returns null for non-integer or negative inputs; throws on safe-integer overflow.
 */
function strictNonNegIntInput(value) {
  if (value === "" || value === undefined || value === null) return 0;
  if (typeof value === "bigint") return value <= MAX_SAFE_BIG && value >= 0n ? Number(value) : NaN;
  if (typeof value === "string") {
    const t = value.trim();
    if (!/^\d+$/.test(t)) return NaN;
    const n = Number(t);
    return Number.isSafeInteger(n) ? n : NaN;
  }
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : NaN;
  return NaN;
}

function fromWholeAndSixteenths(whole, sixteenths = 0) {
  const w = strictNonNegIntInput(whole);
  const sx = strictNonNegIntInput(sixteenths);
  if (!Number.isSafeInteger(w) || w < 0) return null;
  if (!Number.isSafeInteger(sx) || sx < 0) return null;
  const totalSixteenths = BigInt(w) * 16n + BigInt(sx);
  return makeRational(totalSixteenths, 16n);
}

function formatScaledDigits(intScaled, places) {
  let digits = intScaled.toString();
  if (places <= 0) return digits;
  if (digits.length <= places) {
    digits = "0".repeat(places - digits.length + 1) + digits;
  }
  const split = digits.length - places;
  let out = `${digits.slice(0, split)}.${digits.slice(split)}`;
  out = out.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return out;
}

/**
 * Format an exact rational { n, d } as a fabrication-friendly inch string.
 * - Whole & binary fractions (1/16 .. 1/1024 denominators) show simplified exact fractions:
 *     { n: 774, d: 16 } -> '48 3/8"', { n: 1, d: 128 } -> '1/128"'
 * - Other values with an exact decimal of <= 6 places show that exact decimal:
 *     { n: 1, d: 100000 } -> '0.00001"', { n: 19, d: 200 } -> '0.095"'
 * - Other simple denominators show an exact fraction: { n: 1, d: 7 } -> '1/7"'
 * - Only unwieldy denominators fall back to a decimal rounded to 6 places, always
 *   prefixed with "~" to mark approximation, and NEVER render a non-zero value as "0".
 */
function formatInches(r, options = {}) {
  const { includeUnit = true, maxDecimalPlaces = MAX_DECIMAL_PLACES } = options;
  const suffix = includeUnit ? '"' : "";
  if (!r || !Number.isSafeInteger(r.n) || !Number.isSafeInteger(r.d) || r.d === 0) {
    return "—";
  }
  const reduced = makeRational(r.n, r.d);
  const bn = BigInt(reduced.n);
  const d = BigInt(reduced.d);
  const sign = bn < 0n ? "-" : "";
  const absN = bn < 0n ? -bn : bn;
  const whole = absN / d;
  const rem = absN % d;

  if (rem === 0n) {
    return `${sign}${whole}${suffix}`;
  }

  if (d <= BigInt(FRACTION_LABEL_MAX_POWER_OF_TWO) && isPowerOfTwoBig(d)) {
    const frac = `${rem}/${d}`;
    return whole === 0n ? `${sign}${frac}${suffix}` : `${sign}${whole} ${frac}${suffix}`;
  }

  const places = Math.max(0, Math.min(12, Math.floor(maxDecimalPlaces)));
  const pow10 = 10n ** BigInt(places);
  const scaled = absN * pow10;
  if (places >= 0 && scaled % d === 0n) {
    const exactScaled = scaled / d;
    if (exactScaled > 0n) {
      return `${sign}${formatScaledDigits(exactScaled, places)}${suffix}`;
    }
  }

  if (d <= BigInt(EXACT_FRACTION_LABEL_MAX_DEN)) {
    const frac = `${rem}/${d}`;
    return whole === 0n ? `${sign}${frac}${suffix}` : `${sign}${whole} ${frac}${suffix}`;
  }

  // Last resort: intentionally rounded decimal, explicitly marked with "~".
  const q = (scaled * 2n + d) / (2n * d);
  if (q === 0n) {
    return `${sign}${absN}/${d}${suffix}`;
  }
  return `~${sign}${formatScaledDigits(q, places)}${suffix}`;
}

function rationalToNumber(r) {
  return r.n / r.d;
}

function formatScaled(val, scale, options = {}) {
  return formatInches(makeRational(BigInt(val), BigInt(scale)), options);
}

function compareRationals(a, b) {
  const left = BigInt(a.n) * BigInt(b.d);
  const right = BigInt(b.n) * BigInt(a.d);
  return left < right ? -1 : left > right ? 1 : 0;
}

function addRationals(a, b) {
  return makeRational(BigInt(a.n) * BigInt(b.d) + BigInt(b.n) * BigInt(a.d), BigInt(a.d) * BigInt(b.d));
}

function subRationals(a, b) {
  return makeRational(BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d), BigInt(a.d) * BigInt(b.d));
}

function mulRationalByInt(a, k) {
  return makeRational(BigInt(a.n) * toBigStrict(k, "Multiplier"), BigInt(a.d));
}

module.exports = {
  MAX_DECIMAL_PLACES,
  gcd,
  lcm,
  makeRational,
  parseInchesToRational,
  fromWholeAndSixteenths,
  formatInches,
  formatScaled,
  rationalToNumber,
  compareRationals,
  addRationals,
  subRationals,
  mulRationalByInt,
};
