import { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import axios from "axios";
import { useAuth } from "./context/AuthContext";
import { API } from "./config";
import Icon from "./comp/Icon";
import {
  SIXTEENTHS_OPTIONS,
  KERF_PRESETS,
  formatSixteenths,
  isLegacyInvalidProject,
  formatWastePct,
} from "./utils/units";

function Optimizer() {
  const { authHeader } = useAuth();
  const generateId = () => Date.now().toString(36) + Math.random().toString(36).substring(2);

  const [siteName, setSiteName] = useState("");
  const [stockLengthInches, setStockLengthInches] = useState("144");
  const [kerfPreset, setKerfPreset] = useState("1/8");
  const [customKerf, setCustomKerf] = useState("");
  const [endTrimInches, setEndTrimInches] = useState("0");
  const [minReusableOffcut, setMinReusableOffcut] = useState("0");
  const [allowNarrowTailCut, setAllowNarrowTailCut] = useState(false);
  const [rows, setRows] = useState([
    { id: generateId(), wholeInches: "", fractionSixteenths: "0", quantity: "1" },
  ]);
  const [projects, setProjects] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [staleNotice, setStaleNotice] = useState("");
  const inputRevision = useRef(0);
  const [loading, setLoading] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);

  const isMounted = useRef(false);

  const fetchProjects = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/projects`, { headers: authHeader });
      setProjects(res.data);
    } catch {
      /* ignore */
    }
  }, [authHeader]);

  useEffect(() => {
    fetchProjects();
    isMounted.current = true;
  }, [fetchProjects]);

  useEffect(() => {
    const timer = setTimeout(async () => {
      if (!search.trim()) {
        if (isMounted.current) fetchProjects();
        return;
      }
      setSearching(true);
      try {
        const res = await axios.get(
          `${API}/projects/search?q=${encodeURIComponent(search)}`,
          { headers: authHeader }
        );
        setProjects(res.data);
      } catch {
        /* ignore */
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [search, authHeader, fetchProjects]);

  const markChanged = () => {
    inputRevision.current += 1;
    if (result) setStaleNotice("Your measurements changed. Calculate again to see an updated plan.");
    setResult(null);
  };

  const addRow = () => {
    markChanged();
    setRows([
      ...rows,
      { id: generateId(), wholeInches: "", fractionSixteenths: "0", quantity: "1" },
    ]);
  };

  const removeRow = (i) => {
    if (rows.length > 1) { markChanged(); setRows(rows.filter((_, idx) => idx !== i)); }
  };

  const handleChange = (index, field, value) => {
    const updated = [...rows];
    updated[index] = { ...updated[index], [field]: value };
    setRows(updated);
  };

  const effectiveKerf = kerfPreset === "custom" ? customKerf.trim() : kerfPreset;

  const runOptimize = async (previewOnly) => {
    setError("");
    setStaleNotice("");
    const requestRevision = inputRevision.current;
    setLoading(true);
    setPreviewMode(previewOnly);

    try {
      const payload = {
        siteName: siteName.trim(),
        unit: "in",
        stockLengthInches: stockLengthInches.trim(),
        kerfInches: effectiveKerf,
        endTrimInches: endTrimInches.trim(),
        minReusableOffcutInches: minReusableOffcut.trim(),
        previewOnly,
        allowNarrowTailCut,
        inputData: rows.map((r) => ({
          wholeInches: String(r.wholeInches ?? "").trim() === "" ? "0" : String(r.wholeInches).trim(),
          fractionSixteenths: String(r.fractionSixteenths ?? "0"),
          quantity: String(r.quantity ?? "").trim(),
        })),
      };

      const res = await axios.post(`${API}/optimize`, payload, { headers: authHeader });
      if (requestRevision === inputRevision.current) {
        setResult(res.data);
      } else {
        setStaleNotice(previewOnly ? "Your measurements changed while the plan was being calculated. Calculate again for the latest measurements." : "The previous measurements were saved. Calculate again for your latest measurements.");
      }
      if (!previewOnly) {
        fetchProjects();
      }
    } catch (err) {
      const apiErr = err?.response?.data?.error;
      setError(apiErr || "Could not reach the server. Please check your connection and try again.");
    } finally {
      setLoading(false);
    }
  };

  const groupedPatterns = new Map();
  for (const rod of result?.rods || []) {
    const pieces = rod.piecesLabel || rod.pieces || [];
    const key = JSON.stringify([pieces, rod.offcutLabel, rod.reusable]);
    const group = groupedPatterns.get(key) || { pieces, offcut: rod.offcutLabel, reusable: rod.reusable, count: 0 };
    group.count += 1;
    groupedPatterns.set(key, group);
  }

  const pctNum = result ? Number(result.wastePercentage) : 0;
  const wPctClass = !Number.isFinite(pctNum)
    ? "stat-warning"
    : pctNum < 5
    ? "stat-success"
    : pctNum < 15
    ? "stat-warning"
    : "stat-danger";

  const solverBadgeClass = (solver) => {
    if (!solver) return "badge-neutral";
    if (solver.isOptimal) return "badge-success";
    if (solver.provenScope === "bar_count_only" || solver.barCountProven) return "badge-primary";
    return "badge-warning";
  };

  return (
    <main className="gco-page">
      <header className="page-hero optimizer-hero wave-hero">
        <div className="wave-hero-art" aria-hidden="true">
          <svg viewBox="0 0 560 200" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="wave-a" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#8b5cf6"/><stop offset="1" stopColor="#4f46e5"/></linearGradient><linearGradient id="wave-b" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#2dd4bf"/><stop offset="1" stopColor="#38bdf8"/></linearGradient></defs><path d="M120 210C195 140 208 44 322 38c81-4 131 63 238-29v201z" fill="url(#wave-a)" opacity=".18"/><path d="M40 210c139-15 153-119 250-98 85 19 123-11 270-71v169z" fill="url(#wave-b)" opacity=".32"/><path d="M87 202c131-38 174-126 268-104 85 19 118-14 205-48" fill="none" stroke="#6366f1" strokeWidth="2" opacity=".35"/></svg>
        </div>
        <div className="optimizer-hero-content">
        <span className="hero-eyebrow"><span /> THE WORKSHOP TOOLKIT</span>
        <h1>
          Glazing Clip <span className="gradient-text">Optimizer</span>
        </h1>
        <p>Enter tape measurements in inches &amp; 1/16" fractions to generate a cutting plan.</p>
        </div>
      </header>

      {error && (
        <div className="alert alert-danger" role="alert">
          <span><Icon name="alert" /></span> {error}
        </div>
      )}

      <div className="two-col">
        {/* ── LEFT — Input ── */}
        <section className="card" aria-label="Project Input" onChange={markChanged}>
          <div className="card-header-bar">
            <div className="card-icon card-icon-primary"><Icon name="clipboard" /></div>
            <div>
              <h2>Project Details</h2>
              <p>Stock settings &amp; measurements (inches)</p>
            </div>
          </div>
          <div className="card-body">
            <div style={{ marginBottom: "var(--space-4)" }}>
              <label className="field-label" htmlFor="site-name">
                Site Name
              </label>
              <input
                id="site-name"
                type="text"
                className="gco-input"
                placeholder="e.g. Block A – 3rd Floor"
                value={siteName}
                onChange={(e) => setSiteName(e.target.value)}
              />
            </div>

            {/* Stock & Blade Settings */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                gap: "var(--space-3)",
                marginBottom: "var(--space-5)",
              }}
            >
              <div>
                <label className="field-label" htmlFor="stock-length">
                  Full bar length (in)
                </label>
                <input
                  id="stock-length"
                  type="text"
                  inputMode="decimal"
                  className="gco-input"
                  placeholder="144"
                  value={stockLengthInches}
                  onChange={(e) => setStockLengthInches(e.target.value)}
                />
                <span className="text-xs text-muted">144" = 12 ft (in, fraction or decimal)</span>
              </div>

              <div>
                <label className="field-label" htmlFor="kerf-select">
                  Blade cutting width (in)
                </label>
                <select
                  id="kerf-select"
                  className="gco-input"
                  value={kerfPreset}
                  onChange={(e) => setKerfPreset(e.target.value)}
                >
                  {KERF_PRESETS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  <option value="custom">Custom…</option>
                </select>
                <span className="text-xs text-muted">Width of material removed by each saw cut.</span>
                {kerfPreset === "custom" && (
                  <input
                    type="text"
                    className="gco-input"
                    style={{ marginTop: 6 }}
                    placeholder='e.g. 3/32 or 0.095'
                    value={customKerf}
                    onChange={(e) => setCustomKerf(e.target.value)}
                    aria-label="Custom saw kerf in inches"
                  />
                )}
              </div>

              <div>
                <label className="field-label" htmlFor="end-trim">
                  End Trim (in)
                </label>
                <input
                  id="end-trim"
                  type="text"
                  className="gco-input"
                  placeholder='0 or 1/2'
                  value={endTrimInches}
                  onChange={(e) => setEndTrimInches(e.target.value)}
                />
                <span className="text-xs text-muted">Extra length removed once from each bar, including the trim cut.</span>
              </div>

              <div>
                <label className="field-label" htmlFor="reusable-offcut">
                  Keep offcuts at least (in)
                </label>
                <input
                  id="reusable-offcut"
                  type="text"
                  className="gco-input"
                  placeholder='0 (off)'
                  value={minReusableOffcut}
                  onChange={(e) => setMinReusableOffcut(e.target.value)}
                />
                <span className="text-xs text-muted">Smaller offcuts count as scrap. Use 0 if none are reusable.</span>
              </div>
            </div>

            <div className="narrow-tail-setting">
              <label htmlFor="allow-narrow-tail">
                <input id="allow-narrow-tail" type="checkbox" checked={allowNarrowTailCut} onChange={(e) => setAllowNarrowTailCut(e.target.checked)} />{" "}
                Allow narrow-tail cuts
              </label>
              {allowNarrowTailCut && <p className="text-xs text-muted">Only turn this on if your saw can cut beyond the end of the bar without shortening the piece.</p>}
            </div>

            <div>
              <div className="flex-between mb-4">
                <label className="field-label mb-0">Cut Measurements (inches)</label>
                <span className="text-xs text-muted">
                  {rows.length} row{rows.length !== 1 ? "s" : ""}
                </span>
              </div>
              <div className="table-responsive">
                <table className="measure-table" aria-label="Measurements table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Inches</th>
                      <th>Fraction</th>
                      <th>Number of pieces</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={row.id}>
                        <td>
                          <span
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: "var(--text-muted)",
                              display: "inline-block",
                              width: 20,
                              textAlign: "center",
                            }}
                          >
                            {index + 1}
                          </span>
                        </td>
                        <td>
                          <input
                            type="number"
                            className="gco-input"
                            placeholder="0"
                            min="0"
                            step="1"
                            inputMode="numeric"
                            value={row.wholeInches}
                            onChange={(e) => handleChange(index, "wholeInches", e.target.value)}
                            aria-label={`Whole inches row ${index + 1}`}
                          />
                        </td>
                        <td>
                          <select
                            className="gco-input"
                            value={row.fractionSixteenths}
                            onChange={(e) =>
                              handleChange(index, "fractionSixteenths", e.target.value)
                            }
                            aria-label={`Fraction inches row ${index + 1}`}
                          >
                            {SIXTEENTHS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            type="number"
                            className="gco-input"
                            placeholder="1"
                            min="1"
                            step="1"
                            inputMode="numeric"
                            value={row.quantity}
                            onChange={(e) => handleChange(index, "quantity", e.target.value)}
                            aria-label={`Quantity row ${index + 1}`}
                          />
                        </td>
                        <td>
                          <button
                            className="btn-remove"
                            onClick={() => removeRow(index)}
                            disabled={rows.length === 1}
                            title="Remove row"
                            aria-label={`Remove row ${index + 1}`}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="text-xs text-muted" style={{ marginTop: 8 }}>
                Preview:{" "}
                {rows
                  .filter((r) => Number(r.wholeInches || 0) > 0 || Number(r.fractionSixteenths || 0) > 0)
                  .map((r) => `${formatSixteenths(r.wholeInches, r.fractionSixteenths)} × ${r.quantity || 1}`)
                  .join(", ") || "—"}
              </div>
            </div>

            <div className="flex gap-3 mt-6" style={{ flexWrap: "wrap" }}>
              <button className="btn btn-outline" onClick={addRow}>
                + Add Row
              </button>
              <button
                className="btn btn-outline"
                onClick={() => runOptimize(true)}
                disabled={loading}
              >
                {loading && previewMode ? (
                  <>
                    <span className="btn-spinner" />
                    Previewing…
                  </>
                ) : (
                  "Preview Plan"
                )}
              </button>
              <button
                className="btn btn-primary"
                onClick={() => runOptimize(false)}
                disabled={loading || !siteName.trim()}
                style={{ marginLeft: "auto" }}
              >
                {loading && !previewMode ? (
                  <>
                    <span className="btn-spinner" />
                    Calculating…
                  </>
                ) : (
                  "Calculate & Save"
                )}
              </button>
            </div>
          </div>
        </section>

        {/* ── RIGHT — Results ── */}
        <section className="card" aria-label="Results">
          <div className="card-header-bar">
            <div className="card-icon card-icon-success"><Icon name="chart" /></div>
            <div>
              <h2>{result?.previewOnly ? "Preview Results (Not Saved)" : "Results"}</h2>
              <p>Optimised cutting plan output</p>
            </div>
          </div>
          <div className="card-body">
            {staleNotice && <div className="alert alert-warning" role="status">{staleNotice}</div>}
            {result ? (
              <>
                <div className="stat-grid">
                  <div className="stat-card">
                    <div className="stat-value stat-primary">{result.totalRods}</div>
                    <div className="stat-label">Bars required ({result.stockLengthLabel})</div>
                  </div>
                  <div className="stat-card">
                    <div className={`stat-value ${wPctClass}`}>{result.totalLossLabel}</div>
                    <div className="stat-label">Total Loss</div>
                  </div>
                  <div className="stat-card">
                    <div className={`stat-value ${wPctClass}`}>{formatWastePct(result.wastePercentage)}%</div>
                    <div className="stat-label">Loss Rate</div>
                  </div>
                </div>

                <div
                  style={{
                    fontSize: 12,
                    color: "var(--text-muted)",
                    marginBottom: "var(--space-4)",
                    lineHeight: 1.6,
                  }}
                >
                  <div><strong>Blade cutting loss:</strong> {result.totalKerfLabel} · <strong>Reusable balance:</strong> {result.totalReusableLabel} · <strong>Waste pieces:</strong> {result.totalScrapLabel}</div>
                  {!(result.minReusableOffcutInches > 0) && <div>No reusable size set; remaining pieces are counted as waste.</div>}
                  <details className="blueprint-calculation-details">
                    <summary>View calculation details</summary>
                  <div>
                    <strong>Total loss (blade + trim + scrap):</strong> {result.totalLossLabel} — kerf{" "}
                    {result.totalKerfLabel} · trim {result.totalTrimLabel} · scrap offcut {result.totalScrapLabel}
                  </div>
                  <div>
                    <strong>Offcut split:</strong> total offcut {result.totalOffcutLabel} = reusable{" "}
                    {result.totalReusableLabel} + scrap {result.totalScrapLabel}
                    {result.minReusableOffcutInches > 0
                      ? ` (reusable threshold ≥ ${result.minReusableOffcutLabel})`
                      : " (set a reusable threshold above to track reusable stock)"}
                  </div>
                  <div>
                    <strong>Stock conservation:</strong> pieces {result.totalPiecesLabel} + kerf {result.totalKerfLabel} +
                    trim {result.totalTrimLabel} + offcut {result.totalOffcutLabel} = {result.totalRods} ×{" "}
                    {result.stockLengthLabel}
                  </div>
                  {result.wasteDenominatorNote && <div>{result.wasteDenominatorNote}</div>}
                  {result.trimConvention && <div>{result.trimConvention}</div>}
                  <div>{result.kerfRule}</div>
                  <div>{result.solver?.label}</div>
                  </details>
                  <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <strong>Plan status:</strong>
                    <span className={`badge ${solverBadgeClass(result.solver)}`}>
                      {result.solver?.isOptimal
                        ? "Proven optimal"
                        : result.solver?.provenScope === "bar_count_only" || result.solver?.barCountProven
                        ? "Fewest bars confirmed"
                        : "Best plan found"}
                    </span>
                    {Number.isFinite(result.solver?.barCountLowerBound) && (
                      <span>Best plan: {result.totalRods} bars. Proven minimum at least {result.solver.barCountLowerBound} bars.
                        {result.solver.barCountProven ? " Minimum bar count proven; other objectives may not be." : ` At most ${result.solver.optimalityGapBars ?? result.totalRods - result.solver.barCountLowerBound} fewer bars may be possible.`}
                      </span>
                    )}
                  </div>
                  <div>Narrow-tail cuts: {result.allowNarrowTailCut ? "allowed with confirmed saw positioning" : "not allowed (conservative)"}</div>
                </div>

                {result._id && (
                  <div style={{ marginBottom: "var(--space-4)" }}>
                    <Link
                      to={`/blueprint/${result._id}`}
                      className="btn btn-outline w-full"
                      style={{ justifyContent: "center" }}
                    >
                      <Icon name="ruler" size={16} /> View 2D Cutting Blueprint
                    </Link>
                  </div>
                )}

                <hr className="section-divider" />
                <h3
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    textTransform: "uppercase",
                    letterSpacing: "0.5px",
                    color: "var(--text-muted)",
                    marginBottom: "var(--space-4)",
                  }}
                >
                  Cutting Details
                </h3>
                {[...groupedPatterns.values()].some((group) => group.count > 1) && (
                  <div className="pattern-summary" aria-label="Repeated cutting patterns">
                    <h4>Repeated cutting patterns</h4>
                    {[...groupedPatterns.entries()].map(([key, group]) => (
                      <div className="pattern-summary-row" key={key}>
                        <strong>{group.count} {group.count === 1 ? "bar" : "bars"}</strong>
                        <span>{group.pieces.join(" + ")}</span>
                        <span>{group.reusable ? "Reusable" : "Scrap"} offcut: {group.offcut}</span>
                      </div>
                    ))}
                    <p>Individual bars are listed below.</p>
                  </div>
                )}
                <div className="cut-list" role="list">
                  {result.rods?.map((rod) => (
                    <div className="cut-row" key={rod.rodNumber} role="listitem">
                      <span className="cut-label">Bar {rod.rodNumber}</span>
                      <div className="cut-bar-wrap" style={{ flexWrap: "wrap" }}>
                        {(rod.piecesLabel || rod.pieces).map((p, i) => (
                          <span className="cut-piece" key={i}>
                            {p}
                          </span>
                        ))}
                        <span className="text-xs text-muted" style={{ width: "100%", fontSize: 11 }}>
                          + kerf {rod.appliedKerfLabel} ({rod.kerfCuts} cut{rod.kerfCuts === 1 ? "" : "s"}) + trim{" "}
                          {rod.endTrimLabel} + offcut {rod.offcutLabel} = {result.stockLengthLabel}
                        </span>
                      </div>
                      <span
                        className={`cut-waste ${
                          rod.reusable
                            ? "no-waste"
                            : Number(rod.offcutInches) > 0
                            ? "has-waste"
                            : "no-waste"
                        }`}
                        title={rod.reusable ? "Reusable offcut" : "Scrap offcut"}
                      >
                        {rod.reusable ? "Reusable: " : "Scrap: "}
                        {rod.offcutLabel || `${rod.waste}"`}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="empty-state">
                <div className="empty-icon"><Icon name="ruler" /></div>
                <p className="empty-title">No results yet</p>
                <p className="empty-sub">
                  Enter measurements in inches and click Preview Plan or Calculate &amp; Save.
                </p>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* ── Saved Projects ── */}
      <section className="card mt-8" aria-label="Recent Projects">
        <div className="card-header-bar">
          <div className="card-icon card-icon-accent"><Icon name="folder" /></div>
          <div>
            <h2>Saved Projects</h2>
            <p>
              {projects.length} project{projects.length !== 1 ? "s" : ""}
            </p>
          </div>
        </div>

        <div style={{ padding: "var(--space-3) var(--space-6)", borderBottom: "1px solid var(--border)" }}>
          <div className="search-wrap">
            <span className="search-icon"><Icon name="search" /></span>
            <input
              type="text"
              className="gco-input search-input"
              placeholder="Search by site name…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {searching && <span className="search-spinner" />}
            {search && (
              <button className="btn-remove" onClick={() => setSearch("")} title="Clear search">
                ×
              </button>
            )}
          </div>
        </div>

        <div className="card-body">
          {projects.length === 0 ? (
            <div className="empty-state" style={{ padding: "var(--space-8) 0" }}>
              <div className="empty-icon"><Icon name={search ? "search" : "folder"} size={28} /></div>
              <p className="empty-title">{search ? "No matching projects" : "No saved projects"}</p>
              <p className="empty-sub">
                {search
                  ? `No results for "${search}"`
                  : "Projects appear here after you calculate & save."}
              </p>
            </div>
          ) : (
            projects.slice(0, 8).map((p) => {
              const invalid = isLegacyInvalidProject(p);
              const isInches = p.unit === "in";
              return (
                <div className="project-list-row" key={p._id}>
                  <div>
                    <div className="project-list-name">{p.siteName}</div>
                    <div className="project-list-sub">
                      {p.createdAt
                        ? new Date(p.createdAt).toLocaleDateString("en-US", {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })
                        : "—"}{" "}
                      · {isInches ? "inches" : "legacy (ft)"}
                    </div>
                  </div>
                  <div className="flex gap-2" style={{ flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {invalid ? (
                      <span className="badge badge-warning">Legacy invalid</span>
                    ) : (
                      <>
                        <span className="badge badge-primary"><Icon name="bolt" size={14} /> {p.totalRods}</span>
                        <span className="badge badge-danger">
                          {isInches
                            ? p.totalLossLabel || `${p.totalLossInches ?? p.totalWaste ?? "—"}"`
                            : `${p.totalWaste ?? "—"} ft`}
                        </span>
                        <span
                          className={`badge ${
                            formatWastePct(p.wastePercentage) === "—"
                              ? "badge-neutral"
                              : Number(p.wastePercentage) < 5
                              ? "badge-success"
                              : Number(p.wastePercentage) < 15
                              ? "badge-warning"
                              : "badge-danger"
                          }`}
                        >
                          {formatWastePct(p.wastePercentage)}%
                        </span>
                      </>
                    )}
                    <Link to={`/blueprint/${p._id}`} className="btn btn-ghost btn-sm" title="View Blueprint">
                      <Icon name="ruler" size={17} />
                    </Link>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </main>
  );
}

export default Optimizer;
