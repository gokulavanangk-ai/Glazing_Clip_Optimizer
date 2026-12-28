export const SIXTEENTHS_OPTIONS = [
  { value: 0, label: '0"' },
  { value: 1, label: '1/16"' },
  { value: 2, label: '1/8"' },
  { value: 3, label: '3/16"' },
  { value: 4, label: '1/4"' },
  { value: 5, label: '5/16"' },
  { value: 6, label: '3/8"' },
  { value: 7, label: '7/16"' },
  { value: 8, label: '1/2"' },
  { value: 9, label: '9/16"' },
  { value: 10, label: '5/8"' },
  { value: 11, label: '11/16"' },
  { value: 12, label: '3/4"' },
  { value: 13, label: '13/16"' },
  { value: 14, label: '7/8"' },
  { value: 15, label: '15/16"' },
  { value: 16, label: '16/16 (next inch)' },
];

export const KERF_PRESETS = [
  { value: "0", label: '0" (no kerf)' },
  { value: "1/16", label: '1/16" (thin blade)' },
  { value: "3/32", label: '3/32" (standard thin)' },
  { value: "1/8", label: '1/8" (standard)' },
  { value: "3/16", label: '3/16" (heavy blade)' },
];

function gcd(a, b) {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function parseNonNegIntOrZero(value) {
  if (value === "" || value === null || value === undefined) return 0;
  if (typeof value === "boolean") return null;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const digits = value.trim().replace(/^0+/, "") || "0";
    if (digits.length > 15) return null;
    const n = Number(digits);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

export function formatSixteenths(whole, sixteenths = 0) {
  const w = parseNonNegIntOrZero(whole);
  const f = parseNonNegIntOrZero(sixteenths);
  if (w === null || f === null) return "—";
  if (w > Math.floor((Number.MAX_SAFE_INTEGER - f) / 16)) return "—";
  const total = w * 16 + f;
  const wholePart = Math.floor(total / 16);
  const rem = total % 16;
  if (rem === 0) return `${wholePart}"`;
  const g = gcd(rem, 16);
  const num = rem / g;
  const den = 16 / g;
  return wholePart === 0 ? `${num}/${den}"` : `${wholePart} ${num}/${den}"`;
}

function isNonNegativeNumberLike(value) {
  if (value === null || value === undefined || typeof value === "boolean") return false;
  if (typeof value === "string" && value.trim() === "") return false;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0;
}

function positiveFinite(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function projectStockLength(project) {
  if (!project || typeof project !== "object") return null;
  if (project.unit === "in") {
    return positiveFinite(project.stockLengthInches) ?? positiveFinite(project.stockLength);
  }
  return positiveFinite(project.stockLength);
}

export function isLegacyInvalidProject(project) {
  if (!project || typeof project !== "object") return true;
  if (!isNonNegativeNumberLike(project.wastePercentage)) return true;
  if (!Array.isArray(project.rods) || project.rods.length === 0) return true;
  if (projectStockLength(project) === null) return true;
  for (const rod of project.rods) {
    if (!rod || typeof rod !== "object") return true;
    if (!Array.isArray(rod.pieces) || rod.pieces.length === 0) return true;
  }
  return false;
}

export function formatProjectUnitLabel(project) {
  return project?.unit === "in" ? "in" : "ft";
}

export function formatWastePct(value) {
  if (!isNonNegativeNumberLike(value)) return "—";
  return String(value);
}

export function getRodSegments(rod, project) {
  const isInches = project?.unit === "in";
  const stockLength = projectStockLength(project) || 1;
  const segments = [];

  if (!isInches) {
    const rawPieces = Array.isArray(rod?.pieces) ? rod.pieces : [];
    const pieceVals = rawPieces.map((p) => {
      const n = Number(p);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
    pieceVals.forEach((val, i) => {
      const label = `${Number.isFinite(Number(rawPieces[i])) ? rawPieces[i] : val} ft`;
      segments.push({
        kind: "piece",
        index: i,
        value: val,
        label,
        shortLabel: label,
        fullLabel: `Piece: ${label}`,
        colorKey: label,
      });
    });
    const offcutVal = isNonNegativeNumberLike(rod?.waste) ? Number(rod.waste) : 0;
    if (offcutVal > 0) {
      segments.push({
        kind: "offcut",
        value: offcutVal,
        label: `${rod.waste} ft`,
        shortLabel: `${rod.waste} ft`,
        fullLabel: `Legacy offcut/waste: ${rod.waste} ft`,
        reusable: !!rod.reusable,
      });
    }
    const piecesVal = pieceVals.reduce((a, b) => a + b, 0);
    const segmentSum = piecesVal + offcutVal;
    const denom = segmentSum > 0 ? segmentSum : stockLength;
    for (const seg of segments) seg.pct = (seg.value / denom) * 100;
    return {
      segments,
      stockLength,
      denom,
      piecesVal,
      kerfVal: 0,
      trimVal: 0,
      offcutVal,
      usedPct: (piecesVal / denom) * 100,
      offcutPct: (offcutVal / denom) * 100,
    };
  }

  const rawInches =
    Array.isArray(rod?.piecesInches) && rod.piecesInches.length > 0
      ? rod.piecesInches
      : (Array.isArray(rod?.pieces) ? rod.pieces : []).map((p) => {
          if (typeof p === "number") return p;
          const m = String(p ?? "").replace(/"/g, "").trim().match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$|^(\d+(?:\.\d+)?)$/);
          if (!m) return 0;
          if (m[4] !== undefined) return Number(m[4]);
          const whole = m[1] ? Number(m[1]) : 0;
          const num = Number(m[2]);
          const den = Number(m[3]);
          return den > 0 ? whole + num / den : 0;
        });
  const pieceVals = rawInches.map((p) => {
    const n = Number(p);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  const labels =
    Array.isArray(rod?.piecesLabel) && rod.piecesLabel.length === pieceVals.length
      ? rod.piecesLabel
      : pieceVals.map((v) => `${v}"`);

  const kerfVal = isNonNegativeNumberLike(rod?.appliedKerfInches) ? Number(rod.appliedKerfInches) : 0;
  const trimVal = isNonNegativeNumberLike(rod?.endTrimInches) ? Number(rod.endTrimInches) : 0;
  const offcutVal = isNonNegativeNumberLike(rod?.offcutInches ?? rod?.waste)
    ? Number(rod.offcutInches ?? rod.waste)
    : 0;
  const kerfLabel = rod?.appliedKerfLabel || `${kerfVal}"`;
  const trimLabel = rod?.endTrimLabel || `${trimVal}"`;
  const offcutLabel = rod?.offcutLabel || `${offcutVal}"`;
  const nominalKerf = Number(project?.kerfInches);
  const unitKerf = Number.isFinite(nominalKerf) && nominalKerf > 0 ? nominalKerf : kerfVal;
  const cutsRaw = Number(rod?.kerfCuts ?? rod?.cutCount ?? 0);
  const kerfCuts = Number.isFinite(cutsRaw) && cutsRaw >= 0 ? Math.floor(cutsRaw) : 0;

  if (trimVal > 0) {
    segments.push({
      kind: "trim",
      value: trimVal,
      label: trimLabel,
      shortLabel: "Trim",
      fullLabel: `End trim (incl. trim-cut kerf): ${trimLabel}`,
    });
  }

  let kerfAllocated = 0;
  let kerfSegmentsPlaced = 0;
  const targetKerfSegments = kerfVal > 0 ? Math.max(kerfCuts, 1) : 0;
  const pushKerfSegment = (isLast) => {
    let value;
    if (isLast) {
      value = kerfVal - kerfAllocated;
    } else {
      value = unitKerf > 0 ? Math.min(unitKerf, kerfVal - kerfAllocated) : kerfVal - kerfAllocated;
    }
    if (value < 0 && value > -1e-12) value = 0;
    kerfAllocated += value;
    kerfSegmentsPlaced += 1;
    segments.push({
      kind: "kerf",
      value,
      label: `${value}"`,
      shortLabel: "",
      fullLabel: `Saw kerf: ${kerfVal > 0 ? `${Number(value.toFixed(6))}"` : kerfLabel} (total bar kerf ${kerfLabel})`,
    });
  };

  pieceVals.forEach((val, i) => {
    const label = labels[i];
    segments.push({
      kind: "piece",
      index: i,
      value: val,
      label,
      shortLabel: label,
      fullLabel: `Piece: ${label}`,
      colorKey: label,
    });
    if (kerfSegmentsPlaced < targetKerfSegments) {
      pushKerfSegment(kerfSegmentsPlaced === targetKerfSegments - 1);
    }
  });

  while (kerfSegmentsPlaced < targetKerfSegments) {
    pushKerfSegment(kerfSegmentsPlaced === targetKerfSegments - 1);
  }

  if (offcutVal > 0) {
    segments.push({
      kind: "offcut",
      value: offcutVal,
      label: offcutLabel,
      shortLabel: offcutLabel,
      fullLabel: `${rod.reusable ? "Reusable offcut" : "Offcut (scrap)"}: ${offcutLabel}`,
      reusable: !!rod.reusable,
    });
  }

  const piecesVal = pieceVals.reduce((a, b) => a + b, 0);
  const segmentSum = piecesVal + kerfVal + trimVal + offcutVal;
  const denom = segmentSum > 0 ? segmentSum : stockLength;
  for (const seg of segments) seg.pct = (seg.value / denom) * 100;

  return {
    segments,
    stockLength,
    denom,
    piecesVal,
    kerfVal,
    trimVal,
    offcutVal,
    usedPct: ((piecesVal + kerfVal + trimVal) / denom) * 100,
    offcutPct: (offcutVal / denom) * 100,
  };
}
