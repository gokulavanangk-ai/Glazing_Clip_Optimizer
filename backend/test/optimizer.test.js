const assert = require("assert");
const {
  makeRational,
  parseInchesToRational,
  fromWholeAndSixteenths,
  formatInches,
} = require("../lib/units");
const { optimizeCuttingPlan, solveFFD } = require("../lib/optimizer");

function checkInvariant(plan) {
  for (const rod of plan.rods) {
    const piecesSum = rod.piecesInches.reduce((a, b) => a + b, 0);
    const total =
      piecesSum +
      rod.appliedKerfInches +
      rod.endTrimInches +
      rod.offcutInches;
    assert(
      Math.abs(total - plan.stockLengthInches) < 1e-9,
      `Bar ${rod.rodNumber} invariant failed: ${total} !== ${plan.stockLengthInches}`
    );
  }
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test("1. 144\" stock, 48\" x 3, zero kerf => 1 bar, 0 offcut", () => {
  const plan = optimizeCuttingPlan({
    stockLength: makeRational(144, 1),
    kerf: makeRational(0, 1),
    rows: [{ rowNumber: 1, length: makeRational(48, 1), quantity: 3 }],
  });
  assert.strictEqual(plan.totalRods, 1);
  assert.strictEqual(plan.totalOffcutInches, 0);
  assert.strictEqual(plan.wastePercentage, "0.00");
  assert.strictEqual(plan.solver.isOptimal, true);
  checkInvariant(plan);
});

test("2. 144\" stock, 84\" x 2 and 60\" x 2, zero kerf => 2 bars, 0 offcut", () => {
  const plan = optimizeCuttingPlan({
    stockLength: makeRational(144, 1),
    kerf: makeRational(0, 1),
    rows: [
      { rowNumber: 1, length: makeRational(84, 1), quantity: 2 },
      { rowNumber: 2, length: makeRational(60, 1), quantity: 2 },
    ],
  });
  assert.strictEqual(plan.totalRods, 2);
  assert.strictEqual(plan.totalOffcutInches, 0);
  assert.strictEqual(plan.wastePercentage, "0.00");
  checkInvariant(plan);
});

test("3. 144\" stock, 156\" x 1 => throws clear error", () => {
  assert.throws(() => {
    optimizeCuttingPlan({
      stockLength: makeRational(144, 1),
      rows: [{ rowNumber: 1, length: makeRational(156, 1), quantity: 1 }],
    });
  }, /Row 1: piece length 156" exceeds usable stock length 144"/);
});

test("4. 144\" stock, 12 1/16\" x 1 => exact arithmetic with kerf & trim", () => {
  const piece = fromWholeAndSixteenths(12, 1);
  assert.strictEqual(formatInches(piece), '12 1/16"');

  const planNoKerf = optimizeCuttingPlan({
    stockLength: makeRational(144, 1),
    kerf: makeRational(0, 1),
    endTrim: makeRational(0, 1),
    rows: [{ rowNumber: 1, length: piece, quantity: 1 }],
  });
  assert.strictEqual(planNoKerf.totalRods, 1);
  assert.strictEqual(planNoKerf.rods[0].offcutLabel, '131 15/16"');
  checkInvariant(planNoKerf);

  const planWithTrim = optimizeCuttingPlan({
    stockLength: makeRational(144, 1),
    kerf: parseInchesToRational("1/8"),
    endTrim: parseInchesToRational("1/2"),
    rows: [{ rowNumber: 1, length: piece, quantity: 1 }],
  });
  assert.strictEqual(planWithTrim.totalRods, 1);
  // usable = 144 - 1/2 = 143 1/2". One piece leaves 131 7/16" tail >= 1/8" kerf:
  // 1 separation cut removes 1/8" kerf, leaving 131 5/16" offcut (plus 1/2" trim = 144").
  assert.strictEqual(planWithTrim.rods[0].kerfCuts, 1);
  assert.strictEqual(planWithTrim.rods[0].cutCount, 1);
  assert.strictEqual(planWithTrim.rods[0].appliedKerfLabel, '1/8"');
  assert.strictEqual(planWithTrim.rods[0].endTrimLabel, '1/2"');
  assert.strictEqual(planWithTrim.rods[0].offcutLabel, '131 5/16"');
  checkInvariant(planWithTrim);
});

test("5. All 1/16 fractions, carry-over 16/16, equivalent fractions", () => {
  const expected = [
    '0"', '1/16"', '1/8"', '3/16"', '1/4"', '5/16"', '3/8"', '7/16"',
    '1/2"', '9/16"', '5/8"', '11/16"', '3/4"', '13/16"', '7/8"', '15/16"', '1"',
  ];
  for (let i = 0; i <= 16; i++) {
    assert.strictEqual(formatInches(fromWholeAndSixteenths(0, i)), expected[i]);
  }
  assert.strictEqual(formatInches(fromWholeAndSixteenths(48, 16)), '49"');
  assert.strictEqual(formatInches(parseInchesToRational("12 2/16")), '12 1/8"');
  assert.strictEqual(formatInches(parseInchesToRational("48+6/16")), '48 3/8"');
});

test("6. Kerf causes previously exact fit (48\" x 3 on 144\") to need 2 bars", () => {
  const plan = optimizeCuttingPlan({
    stockLength: makeRational(144, 1),
    kerf: parseInchesToRational("1/8"),
    rows: [{ rowNumber: 1, length: makeRational(48, 1), quantity: 3 }],
  });
  assert.strictEqual(plan.totalRods, 2);
  // Bar 1 cuts two 48" pieces: 2 separation cuts => 2 x 1/8" = 1/4" kerf, offcut 47 3/4".
  // Bar 2 cuts one 48" piece: 1 separation cut => 1/8" kerf, offcut 95 7/8".
  assert.strictEqual(plan.totalKerfLabel, '3/8"');
  assert.strictEqual(plan.totalCutCount, 3);
  checkInvariant(plan);
});

test("7. Exact solver beats suboptimal greedy FFD example", () => {
  // Classic example: stock = 10, pieces = [5, 5, 3, 3, 2, 2]
  // FFD: [5, 5], [3, 3, 2, 2] => 2 bars (both optimal here)
  // Suboptimal FFD example: stock = 100, pieces = [60, 40, 40, 35, 35, 35, 30, 25]
  const pieces = [60, 40, 40, 35, 35, 35, 30, 25];
  const ffdBars = solveFFD(pieces, 100, 0);
  const plan = optimizeCuttingPlan({
    stockLength: makeRational(100, 1),
    kerf: makeRational(0, 1),
    rows: [
      { rowNumber: 1, length: makeRational(60, 1), quantity: 1 },
      { rowNumber: 2, length: makeRational(40, 1), quantity: 2 },
      { rowNumber: 3, length: makeRational(35, 1), quantity: 3 },
      { rowNumber: 4, length: makeRational(30, 1), quantity: 1 },
      { rowNumber: 5, length: makeRational(25, 1), quantity: 1 },
    ],
  });
  assert(
    plan.totalRods <= ffdBars.length,
    `Exact solver (${plan.totalRods}) should be <= FFD (${ffdBars.length})`
  );
  assert.strictEqual(plan.totalRods, 3);
  assert.strictEqual(plan.solver.isOptimal, true);
  checkInvariant(plan);
});

test("8. Determinism: identical inputs produce identical output", () => {
  const input = {
    stockLength: makeRational(144, 1),
    kerf: parseInchesToRational("1/8"),
    endTrim: parseInchesToRational("1/4"),
    minReusableOffcut: makeRational(12, 1),
    rows: [
      { rowNumber: 1, length: fromWholeAndSixteenths(48, 3), quantity: 2 },
      { rowNumber: 2, length: fromWholeAndSixteenths(36, 7), quantity: 3 },
      { rowNumber: 3, length: fromWholeAndSixteenths(24, 1), quantity: 2 },
    ],
  };
  const a = optimizeCuttingPlan(input);
  const b = optimizeCuttingPlan(input);
  assert.deepStrictEqual(a, b);
  checkInvariant(a);
});

test("9. Near-exact fit: 143 15/16\" on 144\" with 1/8\" kerf fits with partial end kerf & 0 offcut", () => {
  const plan = optimizeCuttingPlan({
    stockLength: makeRational(144, 1),
    allowNarrowTailCut: true,
    kerf: parseInchesToRational("1/8"),
    rows: [{ rowNumber: 1, length: parseInchesToRational("143 15/16"), quantity: 1 }],
  });
  assert.strictEqual(plan.totalRods, 1);
  assert.strictEqual(plan.rods[0].kerfCuts, 1);
  assert.strictEqual(plan.rods[0].appliedKerfLabel, '1/16"');
  assert.strictEqual(plan.rods[0].offcutLabel, '0"');
  assert.strictEqual(plan.rods[0].offcutInches, 0);
  checkInvariant(plan);
});

test("10. Regression [9,8,7,5,3,3,3,2] on stock 10 with minReusable 4", () => {
  const makeRows = () =>
    [9, 8, 7, 5, 3, 3, 3, 2].map((x, i) => ({
      rowNumber: i + 1,
      length: makeRational(x, 1),
      quantity: 1,
    }));
  const zeroKerf = optimizeCuttingPlan({
    stockLength: makeRational(10, 1),
    kerf: makeRational(0, 1),
    minReusableOffcut: makeRational(4, 1),
    rows: makeRows(),
  });
  assert.strictEqual(zeroKerf.totalRods, 5);
  assert.strictEqual(zeroKerf.totalScrapInches, 1);
  assert.strictEqual(zeroKerf.totalReusableInches, 9);
  assert.strictEqual(zeroKerf.solver.isOptimal, true);
  assert.strictEqual(zeroKerf.solver.barCountProven, true);
  checkInvariant(zeroKerf);

  const eighthKerf = optimizeCuttingPlan({
    stockLength: makeRational(10, 1),
    kerf: parseInchesToRational("1/8"),
    minReusableOffcut: makeRational(4, 1),
    rows: makeRows(),
  });
  assert(eighthKerf.totalRods >= 5);
  assert.strictEqual(eighthKerf.solver.isOptimal, true);
  assert.strictEqual(eighthKerf.solver.barCountProven, true);
  assert.strictEqual(eighthKerf.solver.provenScope, "full_lexicographic");
  checkInvariant(eighthKerf);
});

console.log(`\nALL ${passed} TESTS PASSED.`);
