import Icon from "../comp/Icon";
import { useState, useEffect } from "react";
import { useParams, Link } from "react-router-dom";
import axios from "axios";
import { useAuth } from "../context/AuthContext";
import { API } from "../config";
import { isLegacyInvalidProject, getRodSegments, formatWastePct } from "../utils/units";

const PIECE_COLORS = [
  "#4f46e5", "#06b6d4", "#10b981", "#f59e0b", "#8b5cf6",
  "#ec4899", "#0ea5e9", "#14b8a6", "#f97316", "#6366f1",
];

function planStatus(solver, bars) {
  if (!solver) return "Plan status was not recorded for this project.";
  if (solver.isOptimal || solver.barCountProven || solver.provenScope === "bar_count_only" || solver.provenScope === "full_lexicographic") {
    return `Minimum bars confirmed: ${bars}`;
  }
  const lower = solver.barCountLowerBound;
  if (Number.isFinite(lower) && lower > 0 && lower <= bars) {
    return `Best plan found: ${bars} bars. The minimum may be between ${lower} and ${bars} bars.`;
  }
  return `Best plan found: ${bars} bars. The minimum has not been confirmed.`;
}

export default function Blueprint() {
  const { id } = useParams();
  const { authHeader } = useAuth();
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    axios
      .get(`${API}/projects/${id}`, { headers: authHeader })
      .then((res) => setProject(res.data))
      .catch(() => setError("Project not found or access denied."))
      .finally(() => setLoading(false));
  }, [id, authHeader]);

  if (loading) {
    return (
      <main className="gco-page">
        <div className="skeleton" style={{ height: 300, borderRadius: "var(--radius-lg)" }} />
      </main>
    );
  }

  if (error) {
    return (
      <main className="gco-page">
        <div className="alert alert-danger">
          <span><Icon name="alert" /></span> {error}
        </div>
        <Link to="/" className="btn btn-outline">
          ← Back to Optimizer
        </Link>
      </main>
    );
  }

  if (isLegacyInvalidProject(project)) {
    return (
      <main className="gco-page">
        <header className="page-hero">
          <h1>
            Cutting <span className="gradient-text">Blueprint</span>
          </h1>
          <p>{project?.siteName || "Untitled project"}</p>
        </header>
        <div className="alert alert-warning" role="alert">
          <span><Icon name="alert" /></span> This legacy project has no valid cutting plan (empty bars, missing stock length or invalid
          waste rate). Original saved data has been preserved without modification.
        </div>
        <Link to="/history" className="btn btn-outline">
          ← Back to History
        </Link>
      </main>
    );
  }

  const isInches = project.unit === "in";
  const stockLength = isInches
    ? Number(project.stockLengthInches ?? project.stockLength)
    : Number(project.stockLength);
  const stockLabel = isInches
    ? project.stockLengthLabel || `${stockLength}"`
    : `${project.stockLength} ft`;

  const uniqueKeys = [
    ...new Set(
      project.rods.flatMap((r) => {
        if (isInches) {
          return Array.isArray(r.piecesLabel) ? r.piecesLabel : r.pieces.map((p) => `${p}"`);
        }
        return r.pieces.map((p) => `${Number(p)} ft`);
      })
    ),
  ];

  const colorMap = {};
  uniqueKeys.forEach((key, i) => {
    colorMap[key] = PIECE_COLORS[i % PIECE_COLORS.length];
  });

  const patterns = new Map();
  for (const rod of project.rods) {
    const cuts = isInches ? (rod.piecesLabel || rod.pieces.map(p => `${p}"`)) : rod.pieces.map(p => `${p} ft`);
    const key = JSON.stringify([...cuts].sort());
    const group = patterns.get(key) || { cuts, count: 0 };
    group.count++;
    patterns.set(key, group);
  }
  const barsNeeded = project.totalRods ?? project.rods.length;
  const thresholdRecorded = project.minReusableOffcutInches !== undefined && project.minReusableOffcutInches !== null;
  const thresholdConfigured = thresholdRecorded && Number(project.minReusableOffcutInches) > 0;
  const handlePrint = () => window.print();

  return (
    <main className="gco-page" id="blueprint-root">
      <div className="print-hide">
        <div className="flex-between mb-6">
          <header className="page-hero" style={{ marginBottom: 0 }}>
            <h1>
              Cutting <span className="gradient-text">Blueprint</span>
            </h1>
            <p>
              <strong>{project.siteName || "Untitled project"}</strong> — {project.totalRods ?? project.rods.length} bars ({stockLabel}) ·{" "}
              {isInches
                ? `${project.totalLossLabel || `${project.totalLossInches ?? "—"}"`} loss`
                : `${project.totalWaste} ft waste`}{" "}
              · {formatWastePct(project.wastePercentage)}% {isInches ? "loss rate" : "waste rate"}
              {!isInches ? " (legacy decimal feet)" : ""}
            </p>
          </header>
          <div className="flex gap-3" style={{ flexShrink: 0 }}>
            <Link to="/history" className="btn btn-ghost btn-sm">
              ← History
            </Link>
            <Link to="/" className="btn btn-ghost btn-sm">
              ← Optimizer
            </Link>
            <button className="btn btn-primary btn-sm" onClick={handlePrint}>
              <Icon name="print" size={16} /> Print
            </button>
          </div>
        </div>
      </div>

      <div className="print-only" style={{ marginBottom: 16 }}>
        <h2 style={{ fontWeight: 800, fontSize: 22 }}>
          Cutting Blueprint — {project.siteName}
        </h2>
        <p style={{ color: "#334155", fontSize: 14 }}>
          {project.totalRods ?? project.rods.length} bars ({stockLabel})
          {isInches
            ? ` · Stock bar ${stockLabel} · Kerf ${project.kerfLabel || '0"'} · End trim ${project.endTrimLabel || '0"'}`
            : ` · Total waste ${project.totalWaste} ft`}{" "}
          · {formatWastePct(project.wastePercentage)}% {isInches ? "loss" : "waste"}
        </p>
      </div>

      {!isInches && (
        <div className="alert alert-warning" role="status">
          <span>ℹ</span> Legacy decimal-feet project: kerf and end trim were not recorded by the previous model.
          Values are shown in feet exactly as saved.
        </div>
      )}

      {isInches && <p>Narrow-tail cuts: {project.allowNarrowTailCut === true ? "allowed with confirmed saw positioning" : project.allowNarrowTailCut === false ? "not allowed (conservative)" : "not recorded"}</p>}
      <section className="card blueprint-summary" aria-label="Cutting plan summary">
        <div className="blueprint-summary-heading">
          <div><h2>Cutting plan at a glance</h2><p>Keep this summary with your cut list.</p></div>
          {isInches && <span className="blueprint-summary-rate">{formatWastePct(project.wastePercentage)}% total loss</span>}
        </div>
        {isInches ? (
          <>
            <div className="blueprint-summary-grid">
              <div><span>Bars needed</span><strong>{barsNeeded}</strong></div>
              <div><span>Full bar length</span><strong>{stockLabel}</strong></div>
              <div><span>Blade cutting loss</span><strong>{project.totalKerfLabel || "Not recorded"}</strong><small>Material removed by the saw blade.</small></div>
              <div><span>Reusable balance</span><strong>{project.totalReusableLabel || "Not recorded"}</strong><small>{thresholdConfigured ? `Remaining pieces at least ${project.minReusableOffcutLabel}.` : thresholdRecorded ? "No reusable size set; remaining pieces are counted as waste." : "Reusable size was not recorded."}</small></div>
              <div><span>Waste pieces</span><strong>{project.totalScrapLabel || "Not recorded"}</strong><small>{thresholdConfigured ? "Remaining pieces below the reusable size." : thresholdRecorded ? "Set a reusable size when making a plan to identify pieces to keep." : "The reusable size was not recorded for this plan."}</small></div>
              <div><span>Total loss</span><strong>{project.totalLossLabel || "Not recorded"}</strong><small>Blade loss + end trim + non-reusable waste.</small></div>
            </div>
            <p className="blueprint-plan-status">{planStatus(project.solver, barsNeeded)}</p>
            {project.solver && !project.solver.isOptimal && (project.solver.barCountProven || project.solver.provenScope === "bar_count_only") && <p className="blueprint-status-note">The number of bars is confirmed; the balance and other details may still be improved.</p>}
            <details className="blueprint-calculation-details">
              <summary>View calculation details</summary>
              <div>
                <p><strong>Bar stock conservation:</strong> pieces {project.totalPiecesLabel} + applied kerf {project.totalKerfLabel} + end trim {project.totalTrimLabel} + offcut {project.totalOffcutLabel} = {barsNeeded} × {stockLabel}</p>
                <p><strong>Offcut split:</strong> {project.totalOffcutLabel} = reusable {project.totalReusableLabel} + scrap {project.totalScrapLabel}</p>
                {project.solver?.label && <p>{project.solver.label}</p>}
                {project.solver?.method && <p>Method: {project.solver.method}</p>}
                {Number.isFinite(project.solver?.barCountLowerBound) && <p>Lower bound: {project.solver.barCountLowerBound} bars. Gap: {project.solver.optimalityGapBars ?? barsNeeded - project.solver.barCountLowerBound} bars.</p>}
              </div>
            </details>
          </>
        ) : (
          <div className="blueprint-summary-grid">
            <div><span>Bars needed</span><strong>{barsNeeded}</strong></div>
            <div><span>Full bar length</span><strong>{stockLabel}</strong></div>
            <div><span>Remaining pieces</span><strong>{project.totalWaste} ft</strong><small>Shown in the original saved units; blade loss and reusable size were not recorded.</small></div>
          </div>
        )}
      </section>

      {[...patterns.values()].some(pattern => pattern.count > 1) && (
        <section className="card blueprint-patterns" aria-label="Grouped cutting patterns">
          <h2>Cutting patterns</h2>
          <p>Use the individual bar list below for cut counts and remaining pieces.</p>
          {[...patterns.entries()].map(([key, pattern]) => <div className="blueprint-pattern" key={key}><strong>{pattern.count} {pattern.count === 1 ? "bar" : "bars"}:</strong> {pattern.cuts.join(" + ")}</div>)}
        </section>
      )}
      <h2 className="blueprint-bars-heading">Individual bars</h2>
      {/* Blueprint Bars */}
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        {project.rods.map((rod) => {
          const { segments, usedPct, offcutPct } = getRodSegments(rod, project);

          return (
            <div className="blueprint-row" key={rod.rodNumber}>
              <div className="blueprint-label">Bar {rod.rodNumber}</div>

              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="blueprint-bar-wrap" aria-label={`Bar ${rod.rodNumber} segments`}>
                  {segments.map((seg, i) => {
                    if (seg.kind === "piece") {
                      const color = colorMap[seg.colorKey] || PIECE_COLORS[i % PIECE_COLORS.length];
                      return (
                        <div
                          key={`${seg.kind}-${i}`}
                          data-kind={seg.kind}
                          className="blueprint-segment piece-seg"
                          style={{ width: `${seg.pct}%`, background: color }}
                          title={seg.fullLabel}
                          aria-label={seg.fullLabel}
                        >
                          <span className="blueprint-seg-label">{seg.shortLabel}</span>
                        </div>
                      );
                    }
                    if (seg.kind === "trim") {
                      return (
                        <div
                          key={`${seg.kind}-${i}`}
                          data-kind={seg.kind}
                          className="blueprint-segment trim-seg"
                          style={{ width: `${seg.pct}%` }}
                          title={seg.fullLabel}
                          aria-label={seg.fullLabel}
                        >
                          <span className="blueprint-seg-label">{seg.shortLabel}</span>
                        </div>
                      );
                    }
                    if (seg.kind === "kerf") {
                      return (
                        <div
                          key={`${seg.kind}-${i}`}
                          data-kind={seg.kind}
                          className="blueprint-segment kerf-seg"
                          style={{ width: `${seg.pct}%` }}
                          title={seg.fullLabel}
                          aria-label={seg.fullLabel}
                        />
                      );
                    }
                    return (
                      <div
                        key={`${seg.kind}-${i}`}
                        data-kind={seg.kind}
                        className={`blueprint-segment offcut-seg ${seg.reusable ? "reusable-seg" : "waste-seg"}`}
                        style={{
                          width: `${seg.pct}%`,
                          ...(seg.reusable ? { background: "#10b981" } : {}),
                        }}
                        title={seg.fullLabel}
                        aria-label={seg.fullLabel}
                      >
                        <span className="blueprint-seg-label">
                          {seg.reusable ? "Reusable " : ""}
                          {seg.shortLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="blueprint-cut-instructions">
                  <strong>Piece lengths:</strong> {(isInches ? (rod.piecesLabel || rod.pieces.map(p => `${p}"`)) : rod.pieces.map(p => `${p} ft`)).map((piece, i) => <span key={i}>Piece {i + 1}: {piece}</span>)}
                  {isInches && <span><strong>{rod.cutCount ?? rod.kerfCuts ?? "Cut count not recorded"}{(rod.cutCount ?? rod.kerfCuts) != null ? " cuts" : ""}</strong> · Blade loss: {rod.appliedKerfLabel || "not recorded"} · Remaining: {rod.offcutLabel || "not recorded"} ({rod.reusable ? "reusable" : thresholdConfigured ? "waste" : thresholdRecorded ? "no reusable size set" : "reusable size not recorded"})</span>}
                </div>
                <div className="blueprint-conservation" style={{ marginTop: 6, fontSize: 11, color: "var(--text-muted)", lineHeight: 1.5 }}>
                  {isInches ? (
                    <>
                      Pieces + kerf {rod.appliedKerfLabel} ({rod.kerfCuts} cut{rod.kerfCuts === 1 ? "" : "s"}) + trim{" "}
                      {rod.endTrimLabel} + offcut {rod.offcutLabel} = {stockLabel}
                    </>
                  ) : (
                    <>Legacy offcut/waste: {rod.waste} ft (kerf &amp; trim not recorded)</>
                  )}
                </div>
              </div>

              <div className="blueprint-meta">
                <span>{usedPct.toFixed(1)}% {isInches ? "used+kerf/trim" : "used"}</span>
                <span>{offcutPct.toFixed(1)}% offcut</span>
                {isInches && rod.reusable && <span style={{ color: "var(--success)" }}>Reusable</span>}
              </div>
            </div>
          );
        })}
      </div>

      {/* Legend */}
      <div className="card mt-6 blueprint-legend">
        <div className="card-header-bar">
          <div className="card-icon card-icon-accent"><Icon name="palette" /></div>
          <div>
            <h2>Legend</h2>
            <p>Piece lengths and kerf/trim/offcut segments</p>
          </div>
        </div>
        <div
          className="card-body"
          style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-3)" }}
        >
          {uniqueKeys.map((lbl) => (
            <div key={lbl} className="flex-center gap-2" style={{ fontSize: 13, fontWeight: 600 }}>
              <span
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 4,
                  background: colorMap[lbl],
                  display: "inline-block",
                  flexShrink: 0,
                }}
              />
              {lbl}
            </div>
          ))}
          <div className="flex-center gap-2" style={{ fontSize: 13, fontWeight: 600 }}>
            <span className="trim-seg" style={{ width: 16, height: 16, borderRadius: 4, display: "inline-block", border: "1px solid #94a3b8" }} />
            End trim
          </div>
          <div className="flex-center gap-2" style={{ fontSize: 13, fontWeight: 600 }}>
            <span className="kerf-seg" style={{ width: 16, height: 16, borderRadius: 4, display: "inline-block" }} />
            Saw kerf
          </div>
          <div className="flex-center gap-2" style={{ fontSize: 13, fontWeight: 600 }}>
            <span style={{ width: 16, height: 16, borderRadius: 4, background: "#10b981", display: "inline-block" }} />
            Reusable offcut
          </div>
          <div className="flex-center gap-2" style={{ fontSize: 13, fontWeight: 600 }}>
            <span
              className="waste-seg"
              style={{
                width: 16,
                height: 16,
                borderRadius: 4,
                display: "inline-block",
                border: "1px solid #ef4444",
              }}
            />
            Non-reusable offcut / scrap
          </div>
        </div>
      </div>

      <style>{`
        @media print {
          .gco-nav, .print-hide { display:none !important; }
          .print-only { display:block !important; }
          .gco-page { padding: 12px; max-width: none !important; }
          .blueprint-row { break-inside: avoid; box-shadow: none !important; margin-bottom: 8px; border-color: #94a3b8; }
          .blueprint-legend, .blueprint-patterns { break-inside: avoid; }
          .blueprint-calculation-details { display: none; }
          .blueprint-card, .blueprint-summary { box-shadow: none !important; border-color: #94a3b8; }
          * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        }
        .print-only { display: none; }
      `}</style>
    </main>
  );
}
