/**
 * Exact-arithmetic 1D Cutting Stock Optimizer for Glazing Clips.
 *
 * Physical kerf / cut-sequence / end-trim model (per stock bar):
 *   - stockLength: full bar length.
 *   - endTrim: total per-bar end allowance INCLUDING the kerf of any squaring/trim
 *     cuts. It is subtracted ONCE per bar and never added again to saw kerf:
 *       usable = stockLength - endTrim   (0 <= endTrim < stockLength)
 *   - A bar holding k >= 1 pieces with lengths summing to sumP uses k - 1 cuts to
 *     separate the pieces from one another, plus at most one final separation cut
 *     between the last piece and the remaining offcut.
 *     Let tail = usable - sumP - (k - 1) * kerf (space left after k-1 inter-piece kerfs).
 *     Capacity requires tail >= 0 (equivalently sum(p) + (k - 1)*kerf <= usable, or
 *     sum(p + kerf) <= usable + kerf — note a single piece fits iff piece <= usable):
 *       1) tail === 0 (exact fit):       cuts = k - 1, appliedKerf = (k - 1) * kerf, offcut = 0
 *       2) tail >= kerf:                 cuts = k,     appliedKerf = k * kerf,       offcut = tail - kerf
 *       3) 0 < tail < kerf (near-exact): cuts = k,     appliedKerf = (k - 1) * kerf + tail (= usable - sumP), offcut = 0
 *          Allowed only when explicitly selected. Assumes the saw can be positioned with its kerf extending beyond the
 *          stock end while preserving the full piece length. Confirm this with
 *          the workshop; this convention is not universally achievable.
 *          (the last separation cut runs through the narrow remainder; offcut is 0).
 *   - Per-bar conservation identity (holds in every case):
 *       piecesSum + appliedKerf + offcut === usable
 *       piecesSum + appliedKerf + endTrim + offcut === stockLength
 *   - Plan totals:
 *       sum(pieces) + totalKerf + barCount * endTrim + totalOffcut === barCount * stockLength
 *       totalOffcut = totalReusable + totalScrap
 *       isReusable  = minReusable > 0 && offcut >= minReusable
 *       totalLoss   = totalKerf + barCount * endTrim + totalScrap
 *
 * Lexicographic objective (strict priority order):
 *   1. Minimize barCount (number of stock bars)
 *   2. Minimize totalScrap (non-reusable offcut material)
 *   3. Minimize totalKerf (saw kerf material removed — equivalently maximizes
 *      totalReusable offcut for fixed barCount and totalScrap, because
 *      totalOffcut = barCount * usable - totalPieces - totalKerf)
 *   4. Maximize reusableCount (number of distinct reusable offcuts)
 *
 * Optimality:
 *   - When piece count <= EXACT_SOLVER_PIECE_LIMIT and the branch-and-bound search
 *     finishes within its node and wall-clock budgets, `solver.isOptimal` is true and
 *     `solver.provenScope` is "full_lexicographic": the full lexicographic tuple above
 *     is proven optimal over all partitions into bars.
 *   - Otherwise `solver.isOptimal` is false. If the proven volume lower bound on bar
 *     count matches the returned bar count, `solver.provenScope` is "bar_count_only"
 *     (bar count proven minimum, offcut/reusable distribution heuristic). Otherwise
 *     `solver.provenScope` is "heuristic" and the label explicitly states global
 *     optimality is not proven.
 */

const {
  lcm,
  makeRational,
  formatInches,
  formatScaled,
  rationalToNumber,
} = require("./units");

const { solvePatterns } = require("./patternSolver");
const MAX_DP_CAPACITY = 200000;
const EXACT_SOLVER_PIECE_LIMIT = 12;
const DEFAULT_NODE_LIMIT = 300000;
const DEFAULT_TIME_LIMIT_MS = 1200;
const MAX_SCALED_STOCK = Math.floor(Number.MAX_SAFE_INTEGER / 4096);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

function toScaledInt(r, scale) {
  const num = BigInt(r.n) * BigInt(scale);
  const den = BigInt(r.d);
  if (num % den !== 0n) {
    throw new Error("Measurement cannot be represented at the common scale.");
  }
  const res = num / den;
  if (res > MAX_SAFE_BIG || res < -MAX_SAFE_BIG) {
    throw new Error("Scaled measurement exceeds safe integer range.");
  }
  return Number(res);
}

/**
 * Physical cut-sequence kerf/offcut calculator. All arguments are exact scaled integers.
 */
function computeBarKerfAndOffcut(piecesSum, pieceCount, usable, kerf, allowNarrowTailCut = false) {
  if (pieceCount <= 0) {
    return { feasible: true, kerfCuts: 0, cutCount: 0, appliedKerf: 0, offcut: usable };
  }
  const betweenKerf = (pieceCount - 1) * kerf;
  const tail = usable - piecesSum - betweenKerf;
  if (tail < 0) {
    const appliedKerf = pieceCount * kerf;
    return {
      feasible: false,
      kerfCuts: pieceCount,
      cutCount: pieceCount,
      appliedKerf,
      offcut: usable - piecesSum - appliedKerf,
    };
  }
  if (tail === 0) {
    return { feasible: true, kerfCuts: pieceCount - 1, cutCount: pieceCount - 1, appliedKerf: betweenKerf, offcut: 0 };
  }
  if (tail >= kerf) {
    const appliedKerf = pieceCount * kerf;
    return { feasible: true, kerfCuts: pieceCount, cutCount: pieceCount, appliedKerf, offcut: tail - kerf };
  }
  // 0 < tail < kerf: final cut consumes the narrow remaining tail as kerf; no offcut left.
  return { feasible: allowNarrowTailCut, kerfCuts: pieceCount, cutCount: pieceCount, appliedKerf: betweenKerf + tail, offcut: 0 };
}

function canAddPieceToBar(currentSumPieces, currentCount, pieceLen, usable, kerf, allowNarrowTailCut = false) {
  // New count is currentCount + 1, so between-piece kerf becomes currentCount * kerf.
  return computeBarKerfAndOffcut(currentSumPieces + pieceLen, currentCount + 1, usable, kerf, allowNarrowTailCut).feasible;
}

function scoreSolution(bars, usable, kerf, minReusable, allowNarrowTailCut = false) {
  if (!bars || bars.length === 0) return null;
  const barCount = bars.length;
  let totalOffcut = 0;
  let totalReusable = 0;
  let totalScrap = 0;
  let totalKerf = 0;
  let reusableCount = 0;

  for (const bar of bars) {
    let sumP = 0;
    for (const p of bar) sumP += p;
    const { feasible, offcut, appliedKerf } = computeBarKerfAndOffcut(sumP, bar.length, usable, kerf, allowNarrowTailCut);
    if (!feasible) return null;
    totalOffcut += offcut;
    totalKerf += appliedKerf;
    if (minReusable > 0 && offcut >= minReusable) {
      totalReusable += offcut;
      reusableCount += 1;
    } else {
      totalScrap += offcut;
    }
  }

  return { barCount, totalOffcut, totalScrap, totalReusable, totalKerf, reusableCount };
}

function isBetter(a, b) {
  if (!a) return false;
  if (!b) return true;
  if (a.barCount !== b.barCount) return a.barCount < b.barCount;
  if (a.totalScrap !== b.totalScrap) return a.totalScrap < b.totalScrap;
  if (a.totalKerf !== b.totalKerf) return a.totalKerf < b.totalKerf;
  if (a.reusableCount !== b.reusableCount) return a.reusableCount > b.reusableCount;
  return false;
}

/**
 * First-Fit Decreasing (FFD)
 */
function solveFFD(piecesDesc, usable, kerf, allowNarrowTailCut = false) {
  const bars = [];
  const sums = [];

  for (const p of piecesDesc) {
    let placed = false;
    for (let i = 0; i < bars.length; i++) {
      if (canAddPieceToBar(sums[i], bars[i].length, p, usable, kerf, allowNarrowTailCut)) {
        bars[i].push(p);
        sums[i] += p;
        placed = true;
        break;
      }
    }
    if (!placed) {
      if (!canAddPieceToBar(0, 0, p, usable, kerf, allowNarrowTailCut)) return null;
      bars.push([p]);
      sums.push(p);
    }
  }
  return bars;
}

/**
 * Best-Fit Decreasing (BFD) — prefers tightest remaining usable space (offcut).
 */
function solveBFD(piecesDesc, usable, kerf, allowNarrowTailCut = false) {
  const bars = [];
  const sums = [];

  for (const p of piecesDesc) {
    let bestIdx = -1;
    let bestOffcut = Infinity;

    for (let i = 0; i < bars.length; i++) {
      if (!canAddPieceToBar(sums[i], bars[i].length, p, usable, kerf, allowNarrowTailCut)) continue;
      const sumP = sums[i] + p;
      const { offcut } = computeBarKerfAndOffcut(sumP, bars[i].length + 1, usable, kerf, allowNarrowTailCut);
      if (offcut < bestOffcut) {
        bestOffcut = offcut;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      bars[bestIdx].push(p);
      sums[bestIdx] += p;
    } else {
      if (!canAddPieceToBar(0, 0, p, usable, kerf, allowNarrowTailCut)) return null;
      bars.push([p]);
      sums.push(p);
    }
  }
  return bars;
}

/**
 * Subset-Sum DP bar-by-bar packing (kerf-adjusted weights p + kerf <= usable + kerf).
 */
function solveSubsetDP(piecesDesc, usable, kerf, allowNarrowTailCut = false) {
  const cap = usable + kerf;
  if (!Number.isSafeInteger(cap) || cap > MAX_DP_CAPACITY || cap <= 0) return null;

  const remaining = [...piecesDesc];
  const bars = [];

  while (remaining.length > 0) {
    const n = remaining.length;
    const dp = new Uint8Array(cap + 1);
    const parentIdx = new Int32Array(cap + 1).fill(-1);
    const prevSum = new Int32Array(cap + 1).fill(-1);
    dp[0] = 1;

    for (let i = 0; i < n; i++) {
      const w = remaining[i] + kerf;
      if (w > cap) continue;
      for (let s = cap; s >= w; s--) {
        if (dp[s - w] && !dp[s]) {
          dp[s] = 1;
          parentIdx[s] = i;
          prevSum[s] = s - w;
        }
      }
    }

    let bestSum = -1;
    for (let s = cap; s >= 1; s--) {
      if (dp[s] && (allowNarrowTailCut || s === cap || s <= usable)) {
        bestSum = s;
        break;
      }
    }

    if (bestSum <= 0) {
      return null;
    }

    const chosenIndices = [];
    let cur = bestSum;
    while (cur > 0 && parentIdx[cur] !== -1) {
      chosenIndices.push(parentIdx[cur]);
      cur = prevSum[cur];
    }
    if (chosenIndices.length === 0) return null;

    const combo = chosenIndices.map((idx) => remaining[idx]).sort((a, b) => b - a);
    bars.push(combo);

    chosenIndices.sort((a, b) => b - a);
    for (const idx of chosenIndices) {
      remaining.splice(idx, 1);
    }
  }

  return bars;
}

/**
 * Exact branch-and-bound over the full lexicographic tuple.
 * Returns { bars, score, completed } where completed === true iff the entire search
 * tree was explored without hitting the node or wall-clock budget (only then is the
 * solution proven globally optimal).
 */
function solveExactDetailed(piecesDesc, usable, kerf, minReusable = 0, seedBars = null, options = {}) {
  const nodeLimit = options.nodeLimit ?? DEFAULT_NODE_LIMIT;
  const timeLimitMs = options.timeLimitMs ?? DEFAULT_TIME_LIMIT_MS;

  const allowNarrowTailCut = options.allowNarrowTailCut === true;
  const n = piecesDesc.length;
  const effCap = usable + kerf;
  const effPieces = piecesDesc.map((p) => p + kerf);

  const suffixSum = new Array(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    suffixSum[i] = suffixSum[i + 1] + effPieces[i];
  }

  let bestBars;
  if (seedBars && seedBars.length > 0) {
    bestBars = seedBars.map((b) => [...b]);
  } else {
    bestBars = solveFFD(piecesDesc, usable, kerf, allowNarrowTailCut);
  }
  let bestScore = scoreSolution(bestBars, usable, kerf, minReusable, allowNarrowTailCut);

  const curBars = [];
  const curSums = [];
  let nodesVisited = 0;
  let aborted = false;
  const startTime = Date.now();

  function dfs(idx) {
    if (aborted) return;
    nodesVisited++;
    if (nodesVisited > nodeLimit) {
      aborted = true;
      return;
    }
    if ((nodesVisited & 2047) === 0 && Date.now() - startTime > timeLimitMs) {
      aborted = true;
      return;
    }

    if (idx === n) {
      const score = scoreSolution(curBars, usable, kerf, minReusable, allowNarrowTailCut);
      if (isBetter(score, bestScore)) {
        bestScore = score;
        bestBars = curBars.map((b) => [...b]);
      }
      return;
    }

    // Admissible lower bound on total bars from remaining effective free capacity.
    let remFree = 0;
    for (let i = 0; i < curBars.length; i++) {
      const free = effCap - (curSums[i] + curBars[i].length * kerf);
      if (free > 0) remFree += free;
    }
    const needed = suffixSum[idx] - remFree;
    const lb = needed <= 0 ? curBars.length : curBars.length + Math.ceil(needed / effCap);
    if (bestScore && lb > bestScore.barCount) return;

    const p = piecesDesc[idx];
    const triedStates = new Set();

    for (let i = 0; i < curBars.length; i++) {
      // Valid symmetry breaking: bars with identical (pieces sum, piece count) are interchangeable.
      const stateKey = `${curSums[i]}:${curBars[i].length}`;
      if (triedStates.has(stateKey)) continue;
      if (canAddPieceToBar(curSums[i], curBars[i].length, p, usable, kerf, allowNarrowTailCut)) {
        triedStates.add(stateKey);
        curBars[i].push(p);
        curSums[i] += p;
        dfs(idx + 1);
        curBars[i].pop();
        curSums[i] -= p;
        if (aborted) return;
      }
    }

    if ((!bestScore || curBars.length + 1 <= bestScore.barCount) && canAddPieceToBar(0, 0, p, usable, kerf, allowNarrowTailCut)) {
      curBars.push([p]);
      curSums.push(p);
      dfs(idx + 1);
      curBars.pop();
      curSums.pop();
      if (aborted) return;
    }
  }

  dfs(0);
  return {
    bars: bestBars,
    score: bestScore,
    completed: !aborted,
    termination: aborted ? (nodesVisited > nodeLimit ? "node_limit" : "time_limit") : "complete",
  };
}

function solveExact(piecesDesc, usable, kerf, minReusable = 0) {
  const res = solveExactDetailed(piecesDesc, usable, kerf, minReusable, null);
  if (!res.completed) return null;
  return { bars: res.bars, isOptimal: true, method: "exact_branch_and_bound" };
}

function ceilDivBig(a, b) {
  return (a + b - 1n) / b;
}

function toFixed2Exact(partScaled, totalScaled) {
  if (totalScaled <= 0) return "0.00";
  const p = BigInt(partScaled) * 10000n;
  const t = BigInt(totalScaled);
  const hundredths = (p + t / 2n) / t; // percent * 100 (i.e. value in 0.01 units)
  const intPart = hundredths / 100n;
  const fracPart = hundredths % 100n;
  return `${intPart}.${fracPart < 10n ? "0" : ""}${fracPart}`;
}

/**
 * Main entry point.
 * Expects validated rational inputs in inches:
 *  - stockLength: rational > 0
 *  - kerf: rational >= 0
 *  - endTrim: rational >= 0
 *  - minReusableOffcut: rational >= 0
 *  - rows: Array<{ rowNumber, length: rational, quantity: integer }>
 * Options: { nodeLimit, timeLimitMs, exactPieceLimit }
 */
function optimizeCuttingPlan(
  {
    stockLength,
    kerf = makeRational(0, 1),
    endTrim = makeRational(0, 1),
    minReusableOffcut = makeRational(0, 1),
    allowNarrowTailCut = false,
    rows,
  },
  solverOptions = {}
) {
  if (typeof allowNarrowTailCut !== "boolean") throw new Error("Narrow-tail policy must be a boolean.");
  if (!stockLength || !Number.isSafeInteger(stockLength.n) || stockLength.n <= 0) {
    throw new Error("Stock length must be greater than 0.");
  }
  if (!kerf || kerf.n < 0 || !endTrim || endTrim.n < 0 || !minReusableOffcut || minReusableOffcut.n < 0) {
    throw new Error("Kerf, end trim, and minimum reusable offcut must be 0 or greater.");
  }
  if (!rows || !Array.isArray(rows) || rows.length === 0) {
    throw new Error("At least one measurement row is required.");
  }

  // Compute common denominator across all inputs for exact integer math.
  let scale;
  try {
    scale = lcm(stockLength.d, kerf.d);
    scale = lcm(scale, endTrim.d);
    scale = lcm(scale, minReusableOffcut.d);
    for (const row of rows) {
      scale = lcm(scale, row.length.d);
    }
  } catch (err) {
    throw new Error(
      `Combined measurement precision is too fine to pack exactly (common denominator overflow). Use fractions such as 1/16, 1/32, 1/128 or simpler decimals. (${err.message})`
    );
  }

  const stockScaled = toScaledInt(stockLength, scale);
  if (stockScaled > MAX_SCALED_STOCK) {
    throw new Error(
      "Stock length precision is too fine to pack safely within exact integer limits. Use simpler fractions or fewer decimal places."
    );
  }
  const kerfScaled = toScaledInt(kerf, scale);
  const trimScaled = toScaledInt(endTrim, scale);
  const reusableScaled = toScaledInt(minReusableOffcut, scale);
  const usableScaled = stockScaled - trimScaled;

  if (usableScaled <= 0) {
    throw new Error(
      `End trim (${formatInches(endTrim)}) must be less than stock length (${formatInches(stockLength)}).`
    );
  }
  if (kerfScaled < 0 || trimScaled < 0 || reusableScaled < 0) {
    throw new Error("Kerf, end trim, and minimum reusable offcut must be 0 or greater.");
  }

  const pieces = [];
  let totalPieceCount = 0;
  for (const row of rows) {
    const pScaled = toScaledInt(row.length, scale);
    if (!Number.isSafeInteger(row.quantity) || row.quantity <= 0) {
      throw new Error(`Row ${row.rowNumber}: quantity must be a positive whole number.`);
    }
    if (pScaled <= 0) {
      throw new Error(`Row ${row.rowNumber}: piece length must be greater than 0.`);
    }
    if (pScaled > usableScaled) {
      throw new Error(
        `Row ${row.rowNumber}: piece length ${formatInches(row.length)} exceeds usable stock length ${formatScaled(usableScaled, scale)} (stock ${formatInches(stockLength)} − end trim ${formatInches(endTrim)}).`
      );
    }
    totalPieceCount += row.quantity;
    if (totalPieceCount > 100000) {
      throw new Error("Total piece count is too large.");
    }
    for (let q = 0; q < row.quantity; q++) {
      pieces.push(pScaled);
    }
  }

  pieces.sort((a, b) => b - a);
  if ((BigInt(stockScaled) + BigInt(kerfScaled)) * BigInt(pieces.length) > MAX_SAFE_BIG) {
    throw new Error("Job is too large to total safely at this measurement precision.");
  }
  const expectedCounts = new Map();
  for (const p of pieces) expectedCounts.set(p, (expectedCounts.get(p) || 0) + 1);
  function containsEveryPiece(bars) {
    if (!bars) return false;
    const counts = new Map(expectedCounts);
    for (const bar of bars) for (const p of bar) {
      const n = counts.get(p) || 0;
      if (!n) return false;
      counts.set(p, n - 1);
    }
    return [...counts.values()].every(n => n === 0);
  }

  const candidates = [];
  let bestSeedBars = null;
  let bestSeedScore = null;

  const addCandidate = (bars, method, isOptimal) => {
    if (!containsEveryPiece(bars)) return;
    const score = scoreSolution(bars, usableScaled, kerfScaled, reusableScaled, allowNarrowTailCut);
    if (!score) return;
    candidates.push({ bars, score, method, isOptimal });
    if (isBetter(score, bestSeedScore)) {
      bestSeedScore = score;
      bestSeedBars = bars;
    }
  };

  addCandidate(solveFFD(pieces, usableScaled, kerfScaled, allowNarrowTailCut), "heuristic_ffd", false);
  addCandidate(solveBFD(pieces, usableScaled, kerfScaled, allowNarrowTailCut), "heuristic_bfd", false);

  // Cap DP work independently of the physical length scale and job size.
  const dpBars = (usableScaled + kerfScaled) * pieces.length * Math.min(pieces.length, 50) <= 30000000
    ? solveSubsetDP(pieces, usableScaled, kerfScaled, allowNarrowTailCut) : null;
  if (dpBars) {
    addCandidate(dpBars, "heuristic_subset_dp", false);
  }

  const exactPieceLimit = solverOptions.exactPieceLimit ?? EXACT_SOLVER_PIECE_LIMIT;
  let patternResult = null;
  if (pieces.length > exactPieceLimit) {
    patternResult = solvePatterns(pieces, usableScaled, kerfScaled, allowNarrowTailCut, { ...solverOptions, bestKnownBars: bestSeedScore?.barCount });
    if (patternResult.bars) addCandidate(patternResult.bars, "aggregated_pattern_search", false);
  }
  let exactResult = null;
  if (pieces.length <= exactPieceLimit) {
    const exact = solveExactDetailed(
      pieces,
      usableScaled,
      kerfScaled,
      reusableScaled,
      bestSeedBars,
      { ...solverOptions, allowNarrowTailCut }
    );
    exactResult = exact;
    if (exact.completed && exact.score && containsEveryPiece(exact.bars)) {
      candidates.push({
        bars: exact.bars,
        score: exact.score,
        method: "exact_branch_and_bound",
        isOptimal: true,
      });
    } else if (exact.score && containsEveryPiece(exact.bars)) {
      candidates.push({
        bars: exact.bars,
        score: exact.score,
        method: "branch_and_bound_partial",
        isOptimal: false,
      });
    }
  }

  if (!candidates.length) throw new Error("No feasible plan found under the selected narrow-tail policy. A heuristic search may not find every feasible plan.");
  let winner = candidates[0];
  let exactProof = null;
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.isOptimal) {
      exactProof = c;
    }
    if (isBetter(c.score, winner.score)) {
      winner = c;
    }
  }
  if (exactProof) {
    winner = exactProof;
  }

  // Verify exact conservation and kerf model on every returned bar.
  let totalKerfScaled = 0;
  let totalTrimScaled = 0;
  let totalOffcutScaled = 0;
  let totalScrapScaled = 0;
  let totalReusableScaled = 0;
  let totalPiecesScaled = 0;
  let totalCutCount = 0;

  const detailedRods = winner.bars.map((bar, index) => {
    const piecesSum = bar.reduce((a, b) => a + b, 0);
    const { feasible, kerfCuts, appliedKerf, offcut } = computeBarKerfAndOffcut(
      piecesSum,
      bar.length,
      usableScaled,
      kerfScaled,
      allowNarrowTailCut
    );
    if (!feasible || offcut < 0 || piecesSum + appliedKerf + offcut !== usableScaled) {
      throw new Error(`Internal invariant error on bar ${index + 1}: infeasible kerf/offcut`);
    }
    const isReusable = reusableScaled > 0 && offcut >= reusableScaled;

    totalPiecesScaled += piecesSum;
    totalKerfScaled += appliedKerf;
    totalTrimScaled += trimScaled;
    totalOffcutScaled += offcut;
    totalCutCount += kerfCuts;
    if (isReusable) {
      totalReusableScaled += offcut;
    } else {
      totalScrapScaled += offcut;
    }

    const barLoss = appliedKerf + trimScaled + (isReusable ? 0 : offcut);
    const offcutPct = Number(toFixed2Exact(offcut, stockScaled));

    return {
      rodNumber: index + 1,
      pieces: bar.map((p) => formatScaled(p, scale, { includeUnit: false })),
      piecesInches: bar.map((p) => rationalToNumber(makeRational(p, scale))),
      piecesLabel: bar.map((p) => formatScaled(p, scale)),
      kerfCuts,
      cutCount: kerfCuts,
      appliedKerfInches: rationalToNumber(makeRational(appliedKerf, scale)),
      appliedKerfLabel: formatScaled(appliedKerf, scale),
      endTrimInches: rationalToNumber(makeRational(trimScaled, scale)),
      endTrimLabel: formatScaled(trimScaled, scale),
      usableLengthInches: rationalToNumber(makeRational(usableScaled, scale)),
      usableLengthLabel: formatScaled(usableScaled, scale),
      waste: formatScaled(offcut, scale, { includeUnit: false }),
      offcutInches: rationalToNumber(makeRational(offcut, scale)),
      offcutLabel: formatScaled(offcut, scale),
      reusable: isReusable,
      usedPct: Number((100 - offcutPct).toFixed(2)),
      offcutPct,
      lossPct: Number(toFixed2Exact(barLoss, stockScaled)),
    };
  });

  const barCount = detailedRods.length;
  const totalStockScaled = barCount * stockScaled;
  const totalLossScaled = totalKerfScaled + totalTrimScaled + totalScrapScaled;
  const wastePercentage = toFixed2Exact(totalLossScaled, totalStockScaled);
  const offcutPercentage = toFixed2Exact(totalOffcutScaled, totalStockScaled);

  // Provable volume lower bound on bar count using BigInt (never rounds down).
  const effCapBig = BigInt(usableScaled) + BigInt(kerfScaled);
  const sumEffBig = pieces.reduce((acc, p) => acc + BigInt(p) + BigInt(kerfScaled), 0n);
  const isOptimal = winner.isOptimal === true;
  const volumeLowerBound = effCapBig > 0n ? Number(ceilDivBig(sumEffBig, effCapBig)) : barCount;
  const barCountLowerBound = isOptimal ? barCount : Math.max(volumeLowerBound, patternResult?.lowerBound || 0);
  const barCountProven = isOptimal || winner.score.barCount === barCountLowerBound;

  let provenScope;
  let solverLabel;
  if (isOptimal) {
    provenScope = "full_lexicographic";
    solverLabel = "Proven optimal (exact branch-and-bound: minimum bars, minimum scrap, maximum reusable offcut)";
  } else if (barCountProven) {
    provenScope = "bar_count_only";
    solverLabel = "Minimum stock bar count proven; offcut/reusable distribution is heuristic (not globally proven optimal)";
  } else {
    provenScope = "heuristic";
    solverLabel = "Heuristic plan — global optimality not proven (best available bounded search and heuristics)";
  }

  return {
    unit: "in",
    schemaVersion: 2,
    allowNarrowTailCut,
    totalRods: barCount,
    stockLengthInches: rationalToNumber(stockLength),
    stockLengthLabel: formatInches(stockLength),
    kerfInches: rationalToNumber(kerf),
    kerfLabel: formatInches(kerf),
    endTrimInches: rationalToNumber(endTrim),
    endTrimLabel: formatInches(endTrim),
    minReusableOffcutInches: rationalToNumber(minReusableOffcut),
    minReusableOffcutLabel: formatInches(minReusableOffcut),
    totalPiecesInches: rationalToNumber(makeRational(totalPiecesScaled, scale)),
    totalPiecesLabel: formatScaled(totalPiecesScaled, scale),
    totalKerfInches: rationalToNumber(makeRational(totalKerfScaled, scale)),
    totalKerfLabel: formatScaled(totalKerfScaled, scale),
    totalTrimInches: rationalToNumber(makeRational(totalTrimScaled, scale)),
    totalTrimLabel: formatScaled(totalTrimScaled, scale),
    totalOffcutInches: rationalToNumber(makeRational(totalOffcutScaled, scale)),
    totalOffcutLabel: formatScaled(totalOffcutScaled, scale),
    totalScrapInches: rationalToNumber(makeRational(totalScrapScaled, scale)),
    totalScrapLabel: formatScaled(totalScrapScaled, scale),
    totalReusableInches: rationalToNumber(makeRational(totalReusableScaled, scale)),
    totalReusableLabel: formatScaled(totalReusableScaled, scale),
    totalLossInches: rationalToNumber(makeRational(totalLossScaled, scale)),
    totalLossLabel: formatScaled(totalLossScaled, scale),
    totalCutCount,
    totalWaste: formatScaled(totalOffcutScaled, scale, { includeUnit: false }),
    wastePercentage,
    offcutPercentage,
    wasteDenominatorNote:
      "Total loss % = (applied kerf + end trim + non-reusable offcut) / (bar count × stock length).",
    kerfRule:
      (allowNarrowTailCut ? "Narrow-tail cuts allowed only if the saw extends beyond the stock end while preserving piece length. " : "Narrow-tail cuts are not allowed. ") + "End trim (including trim-cut kerf) is subtracted once per bar to get usable length. k pieces need k−1 cuts between pieces; a final cut (k cuts total) removes another kerf when leftover allows, or consumes a narrow tail smaller than kerf leaving 0 offcut. Exact fit uses k−1 cuts and 0 offcut.",
    trimConvention:
      "End trim is the total allowance removed from each bar before cutting, including any squaring/trim-cut kerf; it is never added again to saw kerf.",
    solver: {
      method: winner.method,
      isOptimal,
      provenScope,
      barCountProven,
      barCountLowerBound,
      bestBarCount: barCount,
      optimalityGapBars: barCount - barCountLowerBound,
      optimalityGapPercent: Number((((barCount - barCountLowerBound) / barCount) * 100).toFixed(2)),
      terminationReason: exactResult ? exactResult.termination : (patternResult?.termination || "heuristic_only"),
      label: solverLabel,
      objective: [
        "min barCount",
        "min totalScrap (non-reusable offcut)",
        "min totalKerf (max reusable offcut)",
        "max reusableCount",
      ],
    },
    rods: detailedRods,
  };
}

module.exports = {
  optimizeCuttingPlan,
  solveFFD,
  solveBFD,
  solveSubsetDP,
  solveExact,
};
