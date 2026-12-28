const { test } = require("node:test");
const assert = require("node:assert/strict");
const { optimizeCuttingPlan } = require("../lib/optimizer");
const { parseInchesToRational: r } = require("../lib/units");

function job() {
  return { stockLength:r("144"), kerf:r("1/8"), rows:["84","36 5/8","24 1/2","12 1/2"].map(length=>({length:r(length),quantity:112})) };
}

test("448-piece repeated-pattern job reaches the independently certified 133-bar minimum", () => {
  // Independent complete enumeration in eighth-inch ticks, including exact fits.
  const lengths = [672,293,196,100], weights = [7,3,2,1];
  let patterns = 0, maxWeight = 0, exact = 0;
  for (let a=0;a<=1;a++) for(let b=0;b<=3;b++) for(let c=0;c<=5;c++) for(let d=0;d<=11;d++) {
    const count=a+b+c+d;
    if (!count) continue;
    const tail=1152-(a*672+b*293+c*196+d*100)-(count-1);
    if (tail < 0 || (tail > 0 && tail < 1)) continue;
    patterns++; if (tail===0) exact++;
    maxWeight=Math.max(maxWeight, 7*a+3*b+2*c+d);
  }
  assert.ok(patterns>0);
  // Max loop ranges are floor((1152+1)/(length+1)), hence enumerate all patterns.
  assert.equal(maxWeight,11);
  assert.equal(Math.ceil(112*weights.reduce((a,b)=>a+b,0)/maxWeight),133);
  void exact;
  const plan=optimizeCuttingPlan(job());
  assert.equal(plan.totalRods,133);
  assert.equal(plan.solver.barCountLowerBound,133);
  assert.equal(plan.solver.barCountProven,true);
  assert.equal(plan.solver.isOptimal,false);
  assert.equal(plan.solver.provenScope,"bar_count_only");
  assert.equal(plan.totalPiecesInches,17654);
  assert.equal(plan.totalKerfInches,56);
  assert.equal(plan.totalOffcutInches,1442);
  assert.equal(plan.totalLossInches,1498);
  const actual = new Map();
  for (const bar of plan.rods) {
    for (const piece of bar.piecesInches) actual.set(piece,(actual.get(piece)||0)+1);
    const total=bar.piecesInches.reduce((a,b)=>a+b,0)+bar.appliedKerfInches+bar.endTrimInches+bar.offcutInches;
    assert.equal(total,144);
    const tail=144-bar.piecesInches.reduce((a,b)=>a+b,0)-(bar.piecesInches.length-1)/8;
    assert.ok(tail===0 || tail>=1/8);
  }
  for (const p of [84,36.625,24.5,12.5]) assert.equal(actual.get(p),112);
});

test("bounded search reports remaining gap without claiming secondary optimality", () => {
  const plan=optimizeCuttingPlan(job(), {patternTimeLimitMs:0});
  assert.ok(plan.totalRods>=133);
  assert.equal(plan.solver.isOptimal,false);
  assert.equal(plan.solver.optimalityGapBars,plan.totalRods-plan.solver.barCountLowerBound);
  assert.equal(plan.solver.terminationReason,"pattern_limit");
});
