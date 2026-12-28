/** Bounded aggregated-pattern search. All lengths are exact scaled integers. */
function solvePatterns(pieces, usable, kerf, allowNarrow, options = {}) {
  const quantities = new Map();
  for (const p of pieces) quantities.set(p, (quantities.get(p) || 0) + 1);
  const lengths = [...quantities.keys()];
  const demand = lengths.map(p => quantities.get(p));
  const maxTypes = 8, maxPatterns = 12000, maxVisits = 80000;
  const timeLimit = options.patternTimeLimitMs ?? 250;
  const nodeLimit = options.patternNodeLimit ?? 50000;
  const deadline = Date.now() + Math.max(0, timeLimit);
  if (lengths.length > maxTypes || timeLimit <= 0 || nodeLimit <= 0) return { termination: "pattern_limit" };
  const cap = usable + kerf;
  const patterns = [], counts = Array(lengths.length).fill(0);
  let visits = 0, stopped = false;
  function enumerate(i, used, count) {
    if (++visits > maxVisits || patterns.length >= maxPatterns || ((visits & 255) === 0 && Date.now() >= deadline)) { stopped = true; return; }
    if (i === lengths.length) {
      if (!count) return;
      const tail = cap - used;
      if (tail < 0 || (!allowNarrow && tail > 0 && tail < kerf)) return;
      patterns.push({ counts: counts.slice(), used, count });
      return;
    }
    const w = lengths[i] + kerf;
    const limit = Math.min(demand[i], Math.floor((cap - used) / w));
    for (let n = 0; n <= limit && !stopped; n++) {
      counts[i] = n;
      enumerate(i + 1, used + n * w, count + n);
    }
    counts[i] = 0;
  }
  enumerate(0, 0, 0);
  if (stopped || !patterns.length) return { termination: "pattern_enumeration_limit" };

  // Any nonnegative integral weighting is a valid certificate when its maximum
  // over *all* feasible demand-bounded patterns has been enumerated exactly.
  let bestBound = 0, bestWeights = null, maxWeight = 0;
  for (let factor = 1; factor <= 64; factor++) {
    if (factor > 1 && Date.now() >= deadline) break;
    const weights = lengths.map(p => Math.max(1, Math.round((p + kerf) / cap * factor)));
    let max = 0;
    for (const p of patterns) {
      let weight = 0;
      for (let i = 0; i < weights.length; i++) weight += weights[i] * p.counts[i];
      if (weight > max) max = weight;
    }
    const total = weights.reduce((n,w,i) => n + w * demand[i], 0);
    const bound = Math.ceil(total / max);
    if (bound > bestBound) { bestBound = bound; bestWeights = weights; maxWeight = max; }
  }
  for (const p of patterns) p.weight = p.counts.reduce((n,c,i) => n + c * bestWeights[i], 0);
  patterns.sort((a,b) => b.weight - a.weight || b.used - a.used);
  const byType = lengths.map((_,i) => patterns.filter(p => p.counts[i]));
  const remaining = demand.slice(), selected = [], memo = new Set();
  let nodes = 0, best = null, timedOut = false;
  const target = options.targetBars ?? bestBound;
  if (!Number.isSafeInteger(target) || target < bestBound || target > 500 || Date.now() >= deadline) return { lowerBound:bestBound, termination:"bound_only" };
  function dfs(barsLeft, weightLeft, lastType = -1, startIndex = 0) {
    if (weightLeft === 0) { best = selected.slice(); return true; }
    if (++nodes > nodeLimit || ((nodes & 127) === 0 && Date.now() >= deadline)) { timedOut = true; return false; }
    if (Math.ceil(weightLeft / maxWeight) > barsLeft || barsLeft <= 0) return false;
    let first = 0; while (!remaining[first]) first++;
    if (first !== lastType) startIndex = 0;
    const key = `${barsLeft}:${first}:${startIndex}:${remaining.join(',')}`;
    if (memo.has(key)) return false;
    const choices = byType[first].filter(p => p.weight === maxWeight || maxWeight * barsLeft - weightLeft >= maxWeight - p.weight);
    choices.sort((a,b) => {
      const imbalance = p => p.counts.reduce((sum,c,i) => sum + Math.abs(remaining[i] - c * barsLeft) / demand[i], 0);
      return b.weight - a.weight || imbalance(a) - imbalance(b) || b.used - a.used;
    });
    for (const p of choices) {
      let fits = true;
      for (let i=0;i<remaining.length;i++) if (p.counts[i] > remaining[i]) { fits=false; break; }
      if (!fits || Math.ceil((weightLeft-p.weight)/maxWeight) > barsLeft-1) continue;
      for (let i=0;i<remaining.length;i++) remaining[i]-=p.counts[i];
      selected.push(p);
      if (dfs(barsLeft-1, weightLeft-p.weight)) return true;
      selected.pop();
      for (let i=0;i<remaining.length;i++) remaining[i]+=p.counts[i];
      if (timedOut) return false;
    }
    memo.add(key);
    return false;
  }
  const totalWeight = bestWeights.reduce((sum,w,i)=>sum+w*demand[i],0);
  let provenBound = bestBound;
  const maxTarget = Math.min(options.bestKnownBars ? options.bestKnownBars - 1 : target, 500);
  let attempted = false;
  for (let trial = target; trial <= maxTarget; trial++) {
    attempted = true;
    memo.clear();
    if (dfs(trial, totalWeight) || timedOut) break;
    provenBound = trial + 1;
  }
  const bars = best && best.map(p => p.counts.flatMap((n,i)=>Array(n).fill(lengths[i])));
  return { bars, lowerBound:provenBound, termination: best ? "target_found" : timedOut ? "search_limit" : attempted ? "target_infeasible" : "bound_only", nodes };
}
module.exports = { solvePatterns };
