import {
  formatSixteenths,
  isLegacyInvalidProject,
  formatWastePct,
  getRodSegments,
  projectStockLength,
} from "./units";

describe("formatSixteenths", () => {
  test("formats whole, fraction, reduced and carried measurements", () => {
    expect(formatSixteenths(12, 0)).toBe('12"');
    expect(formatSixteenths(0, 0)).toBe('0"');
    expect(formatSixteenths(0, 8)).toBe('1/2"');
    expect(formatSixteenths(0, 3)).toBe('3/16"');
    expect(formatSixteenths(12, 4)).toBe('12 1/4"');
    expect(formatSixteenths(48, 16)).toBe('49"');
    expect(formatSixteenths("48", "3")).toBe('48 3/16"');
    expect(formatSixteenths("", "")).toBe('0"');
  });

  test("rejects fractional, negative, boolean, non-numeric and unsafe inputs", () => {
    const badPairs = [
      [-1, 0],
      [1, -1],
      [1.5, 0],
      [1, 1.5],
      [true, 0],
      [0, false],
      ["1.5", 0],
      ["1e5", 0],
      ["12abc", 0],
      [NaN, 0],
      [Infinity, 0],
      [-Infinity, 0],
      [Number.MAX_SAFE_INTEGER, 16],
      ["999999999999999999", 1],
    ];
    for (const [w, f] of badPairs) {
      expect(formatSixteenths(w, f)).toBe("—");
    }
  });
});

describe("isLegacyInvalidProject & formatWastePct", () => {
  const validInchProject = {
    unit: "in",
    stockLengthInches: 144,
    wastePercentage: "2.79",
    rods: [{ rodNumber: 1, pieces: ["100"], piecesInches: [100] }],
  };

  test("accepts valid inch and legacy feet projects including 0.00 waste", () => {
    expect(isLegacyInvalidProject(validInchProject)).toBe(false);
    expect(
      isLegacyInvalidProject({
        unit: "ft",
        stockLength: 12,
        wastePercentage: "0.00",
        rods: [{ rodNumber: 1, pieces: ["4", "4"], waste: "4" }],
      })
    ).toBe(false);
    expect(formatWastePct("0.00")).toBe("0.00");
    expect(formatWastePct(0)).toBe("0");
  });

  test("flags null, NaN, blank, boolean, non-numeric waste and empty/missing rods", () => {
    const badWastes = [null, undefined, "", "   ", "NaN", "abc", true, false, -1, NaN, Infinity];
    for (const w of badWastes) {
      expect(isLegacyInvalidProject({ ...validInchProject, wastePercentage: w })).toBe(true);
      expect(formatWastePct(w)).toBe("—");
    }
    expect(isLegacyInvalidProject(null)).toBe(true);
    expect(isLegacyInvalidProject({ ...validInchProject, rods: [] })).toBe(true);
    expect(isLegacyInvalidProject({ ...validInchProject, rods: undefined })).toBe(true);
    expect(isLegacyInvalidProject({ ...validInchProject, rods: [{ pieces: [] }] })).toBe(true);
    expect(isLegacyInvalidProject({ ...validInchProject, stockLengthInches: 0 })).toBe(true);
  });

  test("projectStockLength prefers inches field for unit in and stockLength for legacy", () => {
    expect(projectStockLength(validInchProject)).toBe(144);
    expect(projectStockLength({ unit: "in", stockLength: "12 3/16", stockLengthInches: 12.1875 })).toBe(12.1875);
    expect(projectStockLength({ unit: "ft", stockLength: "12", stockLengthInches: 144 })).toBe(12);
  });
});

describe("getRodSegments conservation", () => {
  const project = {
    unit: "in",
    stockLengthInches: 144,
    stockLengthLabel: '144"',
    kerfInches: 0.125,
    kerfLabel: '1/8"',
  };

  test("partial-kerf narrow tail rod conserves stock and sums widths to 100%", () => {
    const rod = {
      rodNumber: 1,
      pieces: ["143 7/16"],
      piecesInches: [143.4375],
      piecesLabel: ['143 7/16"'],
      kerfCuts: 1,
      appliedKerfInches: 0.0625,
      appliedKerfLabel: '1/16"',
      endTrimInches: 0.5,
      endTrimLabel: '1/2"',
      offcutInches: 0,
      offcutLabel: '0"',
      reusable: false,
    };
    const res = getRodSegments(rod, project);
    expect(res.segments.map((s) => s.kind)).toEqual(["trim", "piece", "kerf"]);
    const sumVal = res.segments.reduce((a, s) => a + s.value, 0);
    const sumPct = res.segments.reduce((a, s) => a + s.pct, 0);
    expect(sumVal).toBeCloseTo(144, 10);
    expect(sumPct).toBeCloseTo(100, 10);
    expect(res.piecesVal + res.kerfVal + res.trimVal + res.offcutVal).toBeCloseTo(144, 10);
  });

  test("multi-piece rod with scrap offcut and exact-fit rod both conserve stock", () => {
    const rods = [
      {
        piecesInches: [100, 30],
        piecesLabel: ['100"', '30"'],
        kerfCuts: 2,
        appliedKerfInches: 0.25,
        appliedKerfLabel: '1/4"',
        endTrimInches: 0.5,
        endTrimLabel: '1/2"',
        offcutInches: 13.25,
        offcutLabel: '13 1/4"',
        reusable: false,
      },
      {
        piecesInches: [143.5],
        piecesLabel: ['143 1/2"'],
        kerfCuts: 0,
        appliedKerfInches: 0,
        appliedKerfLabel: '0"',
        endTrimInches: 0.5,
        endTrimLabel: '1/2"',
        offcutInches: 0,
        offcutLabel: '0"',
        reusable: false,
      },
    ];
    for (const rod of rods) {
      const { segments } = getRodSegments(rod, project);
      expect(segments.reduce((a, s) => a + s.value, 0)).toBeCloseTo(144, 10);
      expect(segments.reduce((a, s) => a + s.pct, 0)).toBeCloseTo(100, 10);
      const kerfSum = segments.filter((s) => s.kind === "kerf").reduce((a, s) => a + s.value, 0);
      expect(kerfSum).toBeCloseTo(rod.appliedKerfInches, 12);
    }
  });

  test("falls back to parsing string pieces when piecesInches is absent", () => {
    const { segments } = getRodSegments(
      {
        pieces: ["12 3/16", "1/4"],
        kerfCuts: 1,
        appliedKerfInches: 0.125,
        endTrimInches: 0,
        offcutInches: 11.25,
        reusable: false,
      },
      project
    );
    const pieceSum = segments.filter((s) => s.kind === "piece").reduce((a, s) => a + s.value, 0);
    expect(pieceSum).toBeCloseTo(12.4375, 10);
    expect(segments.reduce((a, s) => a + s.pct, 0)).toBeCloseTo(100, 10);
  });

  test("legacy feet projects render piece and offcut segments in feet summing to 100%", () => {
    const legacyProject = { unit: "ft", stockLength: 12 };
    const { segments } = getRodSegments(
      { pieces: ["5", "4.5"], waste: "2.5", reusable: false },
      legacyProject
    );
    expect(segments.every((s) => s.label.endsWith(" ft"))).toBe(true);
    expect(segments.some((s) => s.kind === "kerf" || s.kind === "trim")).toBe(false);
    expect(segments.reduce((a, s) => a + s.pct, 0)).toBeCloseTo(100, 10);
    expect(segments.reduce((a, s) => a + s.value, 0)).toBeCloseTo(12, 10);
  });
});
