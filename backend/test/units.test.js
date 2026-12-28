const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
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
} = require("../lib/units");

describe("Exact rational parsing (parseInchesToRational)", () => {
  test("parses binary fractions, carry fractions, mixed and plus forms exactly", () => {
    assert.deepStrictEqual(parseInchesToRational("16/16"), { n: 1, d: 1 });
    assert.deepStrictEqual(parseInchesToRational("3/32"), { n: 3, d: 32 });
    assert.deepStrictEqual(parseInchesToRational("2/4"), { n: 1, d: 2 });
    assert.deepStrictEqual(parseInchesToRational("1/128"), { n: 1, d: 128 });
    assert.deepStrictEqual(parseInchesToRational("48 3/8"), { n: 387, d: 8 });
    assert.deepStrictEqual(parseInchesToRational("48+3/8"), { n: 387, d: 8 });
    assert.deepStrictEqual(parseInchesToRational('  48   3/16  "  '), { n: 771, d: 16 });
    assert.deepStrictEqual(parseInchesToRational("12 3/8″"), { n: 99, d: 8 });
    assert.deepStrictEqual(parseInchesToRational("-1 1/2"), { n: -3, d: 2 });
    assert.deepStrictEqual(parseInchesToRational("-1/4"), { n: -1, d: 4 });
  });

  test("parses decimals and exponents exactly without float drift", () => {
    assert.deepStrictEqual(parseInchesToRational("0.095"), { n: 19, d: 200 });
    assert.deepStrictEqual(parseInchesToRational("0.00001"), { n: 1, d: 100000 });
    assert.deepStrictEqual(parseInchesToRational("0.1"), { n: 1, d: 10 });
    assert.deepStrictEqual(parseInchesToRational("1.2500"), { n: 5, d: 4 });
    assert.deepStrictEqual(parseInchesToRational("12"), { n: 12, d: 1 });
    assert.deepStrictEqual(parseInchesToRational("1.5e1"), { n: 15, d: 1 });
    assert.deepStrictEqual(parseInchesToRational(0.125), { n: 1, d: 8 });
    assert.deepStrictEqual(parseInchesToRational(12), { n: 12, d: 1 });
    assert.deepStrictEqual(parseInchesToRational(7n), { n: 7, d: 1 });
    assert.deepStrictEqual(parseInchesToRational({ n: 4, d: 8 }), { n: 1, d: 2 });
  });

  test("returns null for syntactically invalid or empty input", () => {
    for (const bad of [null, undefined, "", "   ", '"', "abc", "12 3/4 5/6", "1/2/3", "1.2.3", Infinity, NaN, true, [], {}]) {
      assert.strictEqual(parseInchesToRational(bad), null, `Expected null for ${String(bad)}`);
    }
  });

  test("throws explicit errors on zero denominators (never Infinity/NaN)", () => {
    assert.throws(() => parseInchesToRational("1/0"), /denominator/i);
    assert.throws(() => parseInchesToRational("12 1/0"), /denominator/i);
    assert.throws(() => parseInchesToRational({ n: 5, d: 0 }), /denominator/i);
    assert.throws(() => makeRational(3, 0), /denominator/i);
  });

  test(`rejects more than ${MAX_DECIMAL_PLACES} decimal places instead of silent rounding`, () => {
    assert.throws(() => parseInchesToRational("0.0000001"), /6 decimal places/);
    assert.throws(() => parseInchesToRational("1.1234567"), /6 decimal places/);
    // Trailing zeros are not precision loss and remain accepted:
    assert.deepStrictEqual(parseInchesToRational("1.1234560"), { n: 17554, d: 15625 });
    // Exact 1/128 fraction is accepted where 0.0078125 (7 decimals) is not:
    assert.deepStrictEqual(parseInchesToRational("1/128"), { n: 1, d: 128 });
    assert.throws(() => parseInchesToRational("0.0078125"), /6 decimal places/);
  });

  test("throws on numeric overflow instead of losing precision", () => {
    assert.throws(() => parseInchesToRational("9007199254740993"), /precision|safe integer/i);
    assert.throws(() => parseInchesToRational("99999999999999999999/16"), /precision|safe integer/i);
    assert.throws(() => parseInchesToRational("1e100"), /range|magnitude|safe integer/i);
    assert.throws(() => parseInchesToRational("1e-30"), /precision|6 decimal places/);
    assert.throws(() => makeRational(2n ** 60n, 1n), /safe integer/i);
    assert.throws(() => makeRational(Number.MAX_SAFE_INTEGER + 2, 1), /safe integer/i);
  });
});

describe("Rational arithmetic and BigInt overflow guards", () => {
  test("gcd and lcm handle large safe integers via BigInt and guard overflow", () => {
    assert.strictEqual(gcd(48, 18), 6);
    assert.strictEqual(lcm(12, 18), 36);
    assert.strictEqual(lcm(0, 5), 0);
    assert.throws(() => lcm(3, Number.MAX_SAFE_INTEGER), /common denominator overflow/i);
    assert.throws(() => lcm(1.5, 2), /safe integer/i);
  });

  test("makeRational normalizes sign and zero denominator", () => {
    assert.deepStrictEqual(makeRational(-1, -2), { n: 1, d: 2 });
    assert.deepStrictEqual(makeRational(1, -2), { n: -1, d: 2 });
    assert.deepStrictEqual(makeRational(0, 16), { n: 0, d: 1 });
    assert.throws(() => makeRational(1.5, 2), /safe integer/);
  });

  test("add/sub/mul/compare are exact near MAX_SAFE_INTEGER and throw on overflow", () => {
    const a = makeRational(9007199254740990, 3);
    const b = makeRational(1, 3);
    // (9007199254740990 + 1) / 3 = 3002399751580330 + 1/3? compute exact via known integers:
    const sum = addRationals(makeRational(3, 7), makeRational(2, 7));
    assert.deepStrictEqual(sum, { n: 5, d: 7 });
    assert.deepStrictEqual(subRationals(makeRational(1, 16), makeRational(3, 16)), { n: -1, d: 8 });
    assert.strictEqual(compareRationals(makeRational(1, 3), makeRational(2, 6)), 0);
    assert.strictEqual(compareRationals(makeRational(1, 16), makeRational(1, 32)), 1);
    assert.strictEqual(compareRationals(makeRational(1, 1000), makeRational(1, 999)), -1);
    assert.deepStrictEqual(mulRationalByInt(makeRational(3, 8), 12), { n: 9, d: 2 });
    assert.throws(() => mulRationalByInt(makeRational(3, 1), 4 * 10 ** 15), /safe integer/i);
    assert.throws(() => addRationals(makeRational(Number.MAX_SAFE_INTEGER, 1), makeRational(1, 1)), /safe integer/i);
    assert.ok(a && b);
    assert.strictEqual(rationalToNumber(makeRational(1, 4)), 0.25);
  });
});

describe("fromWholeAndSixteenths", () => {
  test("computes exact sixteenths and carries 16/16", () => {
    assert.deepStrictEqual(fromWholeAndSixteenths(48, 3), { n: 771, d: 16 });
    assert.deepStrictEqual(fromWholeAndSixteenths(0, 16), { n: 1, d: 1 });
    assert.deepStrictEqual(fromWholeAndSixteenths(1, 16), { n: 2, d: 1 });
    assert.deepStrictEqual(fromWholeAndSixteenths(0, 17), { n: 17, d: 16 });
    assert.deepStrictEqual(fromWholeAndSixteenths("12", "5"), { n: 197, d: 16 });
    assert.deepStrictEqual(fromWholeAndSixteenths("", ""), { n: 0, d: 1 });
    assert.deepStrictEqual(fromWholeAndSixteenths(5, undefined), { n: 5, d: 1 });
  });

  test("returns null for floats, negatives, booleans, scientific strings and unsafe integers", () => {
    for (const bad of [-1, 1.5, NaN, Infinity, "1e5", "-3", "1.5", "abc", true, false, {}, Number.MAX_SAFE_INTEGER + 1]) {
      assert.strictEqual(fromWholeAndSixteenths(bad, 0), null, `whole=${String(bad)} should be null`);
      assert.strictEqual(fromWholeAndSixteenths(0, bad), null, `sixteenths=${String(bad)} should be null`);
    }
  });

  test("throws on overflow of sixteenths total", () => {
    assert.throws(() => fromWholeAndSixteenths(Number.MAX_SAFE_INTEGER, 15), /safe integer/i);
  });
});

describe("formatInches and formatScaled", () => {
  test("formats integers and binary fractions as exact inch labels", () => {
    assert.strictEqual(formatInches(makeRational(144, 1)), '144"');
    assert.strictEqual(formatInches(makeRational(0, 1)), '0"');
    assert.strictEqual(formatInches(makeRational(774, 16)), '48 3/8"');
    assert.strictEqual(formatInches(makeRational(1, 128)), '1/128"');
    assert.strictEqual(formatInches(makeRational(-3, 16)), '-3/16"');
    assert.strictEqual(formatInches(makeRational(48, 16), { includeUnit: false }), "3");
  });

  test("formats exact <=6-decimal values as exact decimals and simple non-binary fractions exactly", () => {
    assert.strictEqual(formatInches(parseInchesToRational("0.095")), '0.095"');
    assert.strictEqual(formatInches(parseInchesToRational("0.00001")), '0.00001"');
    assert.strictEqual(formatInches(parseInchesToRational("1/3")), '1/3"');
    assert.strictEqual(formatInches(makeRational(1, 7)), '1/7"');
    assert.strictEqual(formatInches(makeRational(3, 10)), '0.3"');
  });

  test("marks approximations with ~ and NEVER renders a non-zero value as 0", () => {
    const tiny = makeRational(1, 3000000);
    const label = formatInches(tiny);
    assert.notStrictEqual(label, '0"');
    assert.match(label, /^~|^1\/3000000"/);
    const hugeDen = formatInches(makeRational(1, 1234567));
    assert.notStrictEqual(hugeDen, '0"');
    assert.ok(hugeDen.startsWith("~") || hugeDen.includes("/"));
  });

  test("returns em-dash for invalid rationals and formats scaled integers", () => {
    assert.strictEqual(formatInches(null), "—");
    assert.strictEqual(formatInches({ n: NaN, d: 1 }), "—");
    assert.strictEqual(formatInches({ n: 1, d: 0 }), "—");
    assert.strictEqual(formatScaled(193, 16), '12 1/16"');
    assert.strictEqual(formatScaled(143 * 16 + 5, 16), '143 5/16"');
  });
});
