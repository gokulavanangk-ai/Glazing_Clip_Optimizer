const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { optimizeCuttingPlan } = require("../lib/optimizer");
const {
  makeRational,
  parseInchesToRational,
  formatInches,
} = require("../lib/units");

/**
 * INDEPENDENT physical simulator.
 * Does NOT import or call any optimizer helper. Simulates the saw sequence on a bar
 * piece-by-piece in the exact order given, using integer ticks (1/scale inch):
 *  - usable = stock - endTrim (endTrim subtracted once per bar, including trim-cut kerf)
 *  - for each piece p:
 *      if p > rem -> bar cannot fit (infeasible)
 *      if p === rem -> only valid if last piece in bar; consumes remainder with 0 kerf, offcut = 0
 *      otherwise -> separation cut removes min(kerf, rem - p), leaving rem - p - cutKerf
 *  - remaining rem is offcut; reusable iff minReusable > 0 && offcut >= minReusable.
 */
function simulateBar(pieceTicks, stock, endTrim, kerf, minReusable, allowNarrowTailCut = true) {
  const usable = stock - endTrim;
  if (usable <= 0 || pieceTicks.length === 0) return null;
  let rem = usable;
  let kerfUsed = 0;
  let cuts = 0;
  for (let i = 0; i < pieceTicks.length; i++) {
    const p = pieceTicks[i];
    if (p <= 0 || p > rem) return null;
    if (p === rem) {
      if (i !== pieceTicks.length - 1) return null;
      rem = 0;
      break;
    }
    if (!allowNarrowTailCut && rem - p < kerf) return null;
    const cutKerf = Math.min(kerf, rem - p);
    kerfUsed += cutKerf;
    cuts += 1;
    rem = rem - p - cutKerf;
  }
  const offcut = rem;
  const reusable = minReusable > 0 && offcut >= minReusable;
  return {
    offcut,
    kerfUsed,
    cuts,
    reusable,
    scrap: reusable ? 0 : offcut,
    reusableVal: reusable ? offcut : 0,
  };
}

function tupleFromBars(simBars) {
  return [
    simBars.length,
    simBars.reduce((a, b) => a + b.scrap, 0),
    simBars.reduce((a, b) => a + b.kerfUsed, 0),
    -simBars.reduce((a, b) => a + (b.reusable ? 1 : 0), 0),
  ];
}

function compareTuples(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Enumerate every set partition of [0..n-1] via restricted growth strings.
 * Independent of how optimizer's branch-and-bound traverses bars.
 */
function enumerateSetPartitions(n) {
  const results = [];
  const assignment = new Array(n).fill(0);
  function rec(idx, maxBlock) {
    if (idx === n) {
      const blocks = Array.from({ length: maxBlock + 1 }, () => []);
      for (let i = 0; i < n; i++) blocks[assignment[i]].push(i);
      results.push(blocks);
      return;
    }
    for (let b = 0; b <= maxBlock + 1; b++) {
      assignment[idx] = b;
      rec(idx + 1, Math.max(maxBlock, b));
    }
  }
  if (n > 0) rec(0, -1);
  return results;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function checkConservationExact(plan) {
  // Use exact string labels and exact rational cross-multiplication.
  let sumOffcut = 0;
  let sumKerf = 0;
  for (const rod of plan.rods) {
    assert.ok(Math.abs(rod.piecesInches.reduce((a, b) => a + b, 0) + rod.appliedKerfInches + rod.endTrimInches + rod.offcutInches - plan.stockLengthInches) < 1e-12);
    assert.strictEqual(rod.pieces.length, rod.piecesInches.length);
    assert.strictEqual(rod.pieces.length, rod.piecesLabel.length);
    for (let i = 0; i < rod.piecesLabel.length; i++) {
      assert.strictEqual(rod.piecesLabel[i], `${rod.pieces[i]}"`);
      assert.strictEqual(formatInches(parseInchesToRational(rod.piecesLabel[i])), rod.piecesLabel[i]);
    }
    assert.strictEqual(formatInches(parseInchesToRational(rod.offcutLabel)), rod.offcutLabel);
    assert.strictEqual(formatInches(parseInchesToRational(rod.appliedKerfLabel)), rod.appliedKerfLabel);
    sumOffcut += rod.offcutInches;
    sumKerf += rod.appliedKerfInches;
  }
  assert.ok(Math.abs(sumOffcut - plan.totalOffcutInches) < 1e-9);
  assert.ok(Math.abs(sumKerf - plan.totalKerfInches) < 1e-9);
  assert.ok(Math.abs(plan.totalOffcutInches - (plan.totalReusableInches + plan.totalScrapInches)) < 1e-9);
  assert.ok(
    Math.abs(
      plan.totalPiecesInches +
        plan.totalKerfInches +
        plan.totalRods * plan.endTrimInches +
        plan.totalOffcutInches -
        plan.totalRods * plan.stockLengthInches
    ) < 1e-9
  );
  assert.ok(Math.abs(plan.totalLossInches - (plan.totalKerfInches + plan.totalRods * plan.endTrimInches + plan.totalScrapInches)) < 1e-9);
  assert.match(plan.wastePercentage, /^\d+\.\d{2}$/);
}

describe("Exhaustive independent oracle verification (set partitions + sequential saw simulation)", () => {
  test("small n<=9 matches brute-force lexicographic optimum across 180 random & adversarial cases", () => {
    const rand = mulberry32(20261228);
    let provenCount = 0;
    for (let iter = 0; iter < 180; iter++) {
      const scale = [16, 32, 64, 128][iter % 4];
      const stock = iter % 5 === 0 ? 10 * (scale / 16) : 6 + Math.floor(rand() * 12); // in ticks of 1/scale? keep stock integer ticks
      const stockTicks = Math.max(scale, Math.round(stock * (scale / 16)));
      const kerfChoices = [0, 1, 2, Math.floor(scale / 16), scale / 8, scale / 4].filter((x) => Number.isInteger(x) && x >= 0);
      const kerf = kerfChoices[Math.floor(rand() * kerfChoices.length)];
      const trimChoices = [0, 0, Math.floor(scale / 8), Math.floor(scale / 2)];
      const endTrim = trimChoices[Math.floor(rand() * trimChoices.length)];
      const usable = stockTicks - endTrim;
      const mrChoices = [0, scale / 2, scale, Math.floor(usable * 0.25), Math.floor(usable * 0.6)];
      const minReusable = mrChoices[Math.floor(rand() * mrChoices.length)];

      const n = 2 + Math.floor(rand() * (iter < 150 ? 7 : 8)); // up to 8 mostly, up to 9 occasionally
      const pieceTicks = [];
      for (let i = 0; i < n; i++) {
        let p;
        if (i === 0 && iter % 17 === 0) p = usable; // exact fit piece
        else if (i === 0 && iter % 13 === 0) p = Math.max(1, usable - kerf + 1); // near-exact if fits
        else p = 1 + Math.floor(rand() * Math.max(1, Math.min(usable, Math.ceil(usable * 0.8))));
        if (p > usable) p = usable;
        pieceTicks.push(Math.max(1, p));
      }
      pieceTicks.sort((a, b) => b - a);

      // Brute-force optimum over all set partitions.
      const partitions = enumerateSetPartitions(n);
      let best = null;
      for (const part of partitions) {
        const simBars = [];
        let ok = true;
        for (const block of part) {
          const sb = simulateBar(block.map((idx) => pieceTicks[idx]), stockTicks, endTrim, kerf, minReusable);
          if (!sb) {
            ok = false;
            break;
          }
          simBars.push(sb);
        }
        if (!ok) continue;
        const tuple = tupleFromBars(simBars);
        if (!best || compareTuples(tuple, best) < 0) best = tuple;
      }

      const rows = pieceTicks.map((p, i) => ({
        rowNumber: i + 1,
        length: makeRational(p, scale),
        quantity: 1,
      }));
      const plan = optimizeCuttingPlan(
        {
          allowNarrowTailCut: true,
          stockLength: makeRational(stockTicks, scale),
          kerf: makeRational(kerf, scale),
          endTrim: makeRational(endTrim, scale),
          minReusableOffcut: makeRational(minReusable, scale),
          rows,
        },
        { exactPieceLimit: 12, nodeLimit: 1000000, timeLimitMs: 15000 }
      );

      // 1) Returned partition preserves exact piece multiset.
      const returnedPieces = plan.rods.flatMap((r) => r.piecesInches.map((v) => Math.round(v * scale)));
      assert.deepStrictEqual(returnedPieces.sort((a, b) => b - a), pieceTicks, `piece multiset mismatch iter ${iter}`);

      // 2) Simulate returned bars in the exact order returned and verify labels & totals.
      const returnedSim = plan.rods.map((rod) => {
        const sb = simulateBar(rod.piecesInches.map((v) => Math.round(v * scale)), stockTicks, endTrim, kerf, minReusable);
        assert.ok(sb, `infeasible bar in iter ${iter}`);
        assert.strictEqual(rod.offcutInches, sb.offcut / scale, `offcut mismatch iter ${iter}`);
        assert.strictEqual(rod.appliedKerfInches, sb.kerfUsed / scale, `kerf mismatch iter ${iter}`);
        assert.strictEqual(rod.kerfCuts, sb.cuts, `cut count mismatch iter ${iter}`);
        assert.strictEqual(rod.cutCount, sb.cuts);
        assert.strictEqual(rod.reusable, sb.reusable);
        assert.strictEqual(rod.offcutLabel, formatInches(makeRational(sb.offcut, scale)));
        assert.strictEqual(rod.appliedKerfLabel, formatInches(makeRational(sb.kerfUsed, scale)));
        return sb;
      });
      checkConservationExact(plan);

      // 3) Compare full lexicographic optimum and honesty of solver flags.
      const gotTuple = tupleFromBars(returnedSim);
      assert.strictEqual(plan.solver.isOptimal, true, `expected proven optimal iter ${iter} tuple got=${gotTuple} best=${best}`);
      assert.strictEqual(plan.solver.provenScope, "full_lexicographic");
      assert.deepStrictEqual(gotTuple, best, `suboptimal plan iter ${iter} n=${n} stock=${stockTicks} trim=${endTrim} kerf=${kerf} mr=${minReusable} pieces=${pieceTicks}`);
      provenCount++;
    }
    assert.strictEqual(provenCount, 180);
  });

  test("both policies match an independent exhaustive partition oracle", () => {
    const random = mulberry32(90731);
    for (const allowNarrowTailCut of [false, true]) {
      for (let iteration = 0; iteration < 120; iteration++) {
        const stock = 160, trim = iteration % 4 === 0 ? 2 : 0;
        const kerf = [0, 1, 2, 4][iteration % 4];
        const minReusable = iteration % 3 === 0 ? 32 : 0;
        const count = 1 + Math.floor(random() * 7);
        const pieces = Array.from({length: count}, () => 1 + Math.floor(random() * (stock - trim))).sort((a, b) => b - a);
        let best = null;
        for (const partition of enumerateSetPartitions(count)) {
          const bars = partition.map(block => simulateBar(block.map(i => pieces[i]), stock, trim, kerf, minReusable, allowNarrowTailCut));
          if (bars.some(bar => !bar)) continue;
          const tuple = tupleFromBars(bars);
          if (!best || compareTuples(tuple, best) < 0) best = tuple;
        }
        const input = {stockLength: makeRational(stock,16), endTrim: makeRational(trim,16), kerf: makeRational(kerf,16), minReusableOffcut: makeRational(minReusable,16), allowNarrowTailCut, rows: pieces.map((p,i) => ({rowNumber:i+1,length:makeRational(p,16),quantity:1}))};
        if (!best) { assert.throws(() => optimizeCuttingPlan(input), /No feasible plan/); continue; }
        const plan = optimizeCuttingPlan(input, { nodeLimit:1000000, timeLimitMs:15000 });
        const actualPieces = plan.rods.flatMap(bar => bar.piecesInches.map(p => Math.round(p * 16))).sort((a,b) => b-a);
        assert.deepStrictEqual(actualPieces, pieces);
        const simulated = plan.rods.map(bar => simulateBar(bar.piecesInches.map(p => Math.round(p*16)), stock, trim, kerf, minReusable, allowNarrowTailCut));
        assert.ok(simulated.every(Boolean));
        assert.deepStrictEqual(tupleFromBars(simulated), best, `policy=${allowNarrowTailCut}, pieces=${pieces}`);
        assert.equal(plan.solver.isOptimal, true);
        checkConservationExact(plan);
        // Exercise aggregated pattern search independently of the small exact solver.
        const patternPlan = optimizeCuttingPlan(input, { exactPieceLimit:0, patternTimeLimitMs:1000 });
        assert.ok(patternPlan.solver.barCountLowerBound <= best[0]);
        assert.ok(patternPlan.totalRods >= best[0]);
        if (patternPlan.solver.barCountProven) assert.equal(patternPlan.totalRods, best[0]);
        assert.deepStrictEqual(patternPlan.rods.flatMap(bar => bar.piecesInches.map(p => Math.round(p*16))).sort((a,b)=>b-a), pieces);
        assert.ok(patternPlan.rods.every(bar => simulateBar(bar.piecesInches.map(p=>Math.round(p*16)), stock, trim, kerf, minReusable, allowNarrowTailCut)));
        checkConservationExact(patternPlan);
      }
    }
  });

  test("conservative packing finds an alternative and rejects an impossible narrow tail", () => {
    const rows = [{length: makeRational(5,2), quantity:3}];
    const job = {stockLength:makeRational(10,1), kerf:makeRational(1,1), rows};
    const allowed = optimizeCuttingPlan({...job, allowNarrowTailCut:true});
    const conservative = optimizeCuttingPlan(job);
    assert.equal(allowed.totalRods, 1);
    assert.equal(conservative.totalRods, 2);
    assert.equal(conservative.allowNarrowTailCut, false);
    const narrow = {stockLength:makeRational(10,1),kerf:makeRational(1,1),rows:[{length:makeRational(19,2),quantity:1}]};
    assert.throws(() => optimizeCuttingPlan(narrow), /No feasible plan/);
    assert.equal(optimizeCuttingPlan({...narrow,allowNarrowTailCut:true}).totalRods, 1);
  });

  test("explicit adversarial boundary cases (tail=0, tail=kerf, 0<tail<kerf, kerf=0, minReusable threshold)", () => {
    const cases = [
      { stock: "144", kerf: "1/8", trim: "1/2", mr: "12", pieces: ["143 7/16"] }, // tail = kerf? 144-1/2-143 7/16 = 1/16 -> near exact
      { stock: "144", kerf: "1/8", trim: "0", mr: "24", pieces: ["95 7/8", "47 7/8"] }, // exact fit 2 pieces on 1 bar
      { stock: "144", kerf: "1/8", trim: "0", mr: "24", pieces: ["48", "48", "48"] }, // classic 3x48
      { stock: "144", kerf: "1/16", trim: "1/8", mr: "10", pieces: ["47 15/16", "47 15/16", "47 15/16"] },
      { stock: "10", kerf: "1/128", trim: "1/128", mr: "1/128", pieces: ["2", "2", "2", "2", "2"] },
      { stock: "144", kerf: "0", trim: "0", mr: "0", pieces: ["50", "50", "40", "4"] },
      { stock: "144", kerf: "1/8", trim: "0", mr: "200", pieces: ["12 1/16", "12 1/16", "12 1/16", "20"] }, // minReusable larger than any offcut -> all scrap
      { stock: "96", kerf: "3/32", trim: "1/4", mr: "7 1/2", pieces: ["24", "24", "23 15/16", "11 7/8", "11 7/8", "6 1/3"] },
    ];

    for (const c of cases) {
      const stockRat = parseInchesToRational(c.stock);
      const kerfRat = parseInchesToRational(c.kerf);
      const trimRat = parseInchesToRational(c.trim);
      const mrRat = parseInchesToRational(c.mr);
      // scale = 1536 covers 1/128, 3/32, 1/16, 1/8 and 1/3? Avoid non-dividing 1/3 with scale 16 check:
      const scale = c.pieces.some((p) => p.includes("1/3")) ? 3 * 1536 : 1536;
      const pieceTicks = c.pieces.map((p) => Math.round(parseInchesToRational(p).n * scale / parseInchesToRational(p).d));
      const stock = stockRat.n * (scale / stockRat.d);
      const kerf = kerfRat.n * (scale / kerfRat.d);
      const endTrim = trimRat.n * (scale / trimRat.d);
      const mr = mrRat.n * (scale / mrRat.d);

      const plan = optimizeCuttingPlan({
        allowNarrowTailCut: true,
        stockLength: stockRat,
        kerf: kerfRat,
        endTrim: trimRat,
        minReusableOffcut: mrRat,
        rows: pieceTicks.map((p, i) => ({ rowNumber: i + 1, length: makeRational(p, scale), quantity: 1 })),
      });
      assert.strictEqual(plan.solver.isOptimal, true);
      checkConservationExact(plan);

      // Compare to brute-force partitions using same scale integer ticks.
      const parts = enumerateSetPartitions(pieceTicks.length);
      let best = null;
      for (const part of parts) {
        const sims = [];
        let ok = true;
        for (const blk of part) {
          const sb = simulateBar(blk.map((idx) => pieceTicks[idx]), stock, endTrim, kerf, mr);
          if (!sb) { ok = false; break; }
          sims.push(sb);
        }
        if (!ok) continue;
        const t = tupleFromBars(sims);
        if (!best || compareTuples(t, best) < 0) best = t;
      }
      const gotSims = plan.rods.map((rod) =>
        simulateBar(rod.piecesInches.map((v) => Math.round(v * scale)), stock, endTrim, kerf, mr)
      );
      assert.deepStrictEqual(tupleFromBars(gotSims), best);
    }
  });
});

describe("Solver provenance honesty, budgets, determinism and large instances", () => {
  test("determinism: repeated runs produce deep-equal plans", () => {
    const input = {
      stockLength: makeRational(144, 1),
      kerf: parseInchesToRational("1/16"),
      endTrim: parseInchesToRational("1/4"),
      minReusableOffcut: makeRational(12, 1),
      rows: [48, 48, 48, 30, 30, 24, 12, 12, 9].map((x, i) => ({
        rowNumber: i + 1,
        length: makeRational(x, 1),
        quantity: 1,
      })),
    };
    const a = optimizeCuttingPlan(input);
    const b = optimizeCuttingPlan(input);
    assert.deepStrictEqual(a, b);
  });

  test("node budget exhaustion yields isOptimal=false and non-proven label, with valid plan", () => {
    const rows = [40, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30, 29].map((x, i) => ({
      rowNumber: i + 1,
      length: makeRational(x, 1),
      quantity: 1,
    }));
    const plan = optimizeCuttingPlan(
      { stockLength: makeRational(120, 1), kerf: parseInchesToRational("1/8"), endTrim: makeRational(0, 1), minReusableOffcut: makeRational(10, 1), rows },
      { nodeLimit: 2, timeLimitMs: 5000 }
    );
    assert.strictEqual(plan.solver.isOptimal, false);
    assert.notStrictEqual(plan.solver.provenScope, "full_lexicographic");
    assert.doesNotMatch(plan.solver.label, /^Proven optimal/);
    assert.ok(["bar_count_only", "heuristic"].includes(plan.solver.provenScope));
    assert.ok(plan.solver.barCountLowerBound <= plan.totalRods);
    const gotPieces = plan.rods.flatMap((r) => r.piecesInches).sort((a, b) => b - a);
    assert.deepStrictEqual(gotPieces, [...rows.map((r) => r.length.n)].sort((a, b) => b - a));
    checkConservationExact(plan);
  });

  test("wall-clock timeout retains a feasible incumbent and reports its reason", () => {
    const values = [40,39,38,37,36,35,34,33,32,31,30,29];
    const plan = optimizeCuttingPlan({stockLength:makeRational(120,1),kerf:parseInchesToRational("1/8"),rows:values.map(v=>({length:makeRational(v,1),quantity:1}))}, {timeLimitMs:0,nodeLimit:1000000});
    assert.equal(plan.solver.terminationReason,"time_limit");
    assert.equal(plan.solver.isOptimal,false);
    assert.deepStrictEqual(plan.rods.flatMap(bar=>bar.piecesInches).sort((a,b)=>b-a),values);
    checkConservationExact(plan);
  });

  test("heuristic-only path for >12 pieces labels bar_count_only or heuristic truthfully", () => {
    // Tight exact-fit bars -> volume bound equals bar count -> bar_count_only.
    const tight = optimizeCuttingPlan({
      stockLength: makeRational(100, 1),
      kerf: makeRational(0, 1),
      endTrim: makeRational(0, 1),
      minReusableOffcut: makeRational(10, 1),
      rows: Array.from({ length: 20 }, (_, i) => ({ rowNumber: i + 1, length: makeRational(10, 1), quantity: 1 })),
    });
    assert.strictEqual(tight.totalRods, 2);
    assert.strictEqual(tight.solver.isOptimal, false);
    assert.strictEqual(tight.solver.provenScope, "bar_count_only");
    assert.strictEqual(tight.solver.barCountProven, true);
    assert.match(tight.solver.label, /not globally proven optimal/);
    checkConservationExact(tight);

    // 25 pieces of awkward sizes on stock 60: volume bound strictly below achieved bar count -> heuristic.
    const rand = mulberry32(999);
    const rows = Array.from({ length: 25 }, (_, i) => ({
      rowNumber: i + 1,
      length: makeRational(17 + Math.floor(rand() * 22), 1),
      quantity: 1,
    }));
    const large = optimizeCuttingPlan({
      stockLength: makeRational(60, 1),
      kerf: parseInchesToRational("1/8"),
      endTrim: parseInchesToRational("1/4"),
      minReusableOffcut: makeRational(8, 1),
      rows,
    });
    assert.strictEqual(large.solver.isOptimal, false);
    assert.doesNotMatch(large.solver.label, /^Proven optimal/);
    if (!large.solver.barCountProven) {
      assert.strictEqual(large.solver.provenScope, "heuristic");
      assert.match(large.solver.label, /global optimality not proven/i);
    } else {
      assert.strictEqual(large.solver.provenScope, "bar_count_only");
    }
    assert.deepStrictEqual(
      large.rods.flatMap((r) => r.piecesInches).sort((a, b) => b - a),
      rows.map((r) => r.length.n).sort((a, b) => b - a)
    );
    checkConservationExact(large);
  });

  test("rejects invalid and overflowing inputs with clear errors (no silent corruption)", () => {
    assert.throws(
      () =>
        optimizeCuttingPlan({
          stockLength: makeRational(144, 1),
          kerf: makeRational(0, 1),
          endTrim: makeRational(144, 1),
          rows: [{ rowNumber: 1, length: makeRational(12, 1), quantity: 1 }],
        }),
      /End trim .* must be less than stock length/
    );
    assert.throws(
      () =>
        optimizeCuttingPlan({
          stockLength: makeRational(144, 1),
          kerf: makeRational(0, 1),
          endTrim: makeRational(0, 1),
          rows: [{ rowNumber: 2, length: makeRational(145, 1), quantity: 1 }],
        }),
      /Row 2: piece length 145" exceeds usable stock length 144"/
    );
    // Common denominator LCM overflow (many incompatible denominators):
    const primes = [997, 991, 983, 977, 971, 967, 953];
    assert.throws(
      () =>
        optimizeCuttingPlan({
          stockLength: makeRational(144, 1),
          kerf: makeRational(0, 1),
          endTrim: makeRational(0, 1),
          rows: primes.map((d, i) => ({ rowNumber: i + 1, length: makeRational(1, d), quantity: 1 })),
        }),
      /precision|denominator|safe integer|scale/i
    );
  });
});
