import Icon from "./comp/Icon";
import { useEffect, useState, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import axios from "axios";
import { useAuth } from "./context/AuthContext";
import { API } from "./config";
import { isLegacyInvalidProject, formatWastePct } from "./utils/units";

function History() {
  const { authHeader } = useAuth();
  const [projects, setProjects] = useState([]);
  const [expanded, setExpanded] = useState({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);

  const isMounted = useRef(false);

  const fetchProjects = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/projects`, { headers: authHeader });
      setProjects(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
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

  const toggle = (id) =>
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));

  const wasteBadge = (pct) => {
    if (pct === null || pct === undefined || pct === "") return "badge-neutral";
    const n = Number(pct);
    if (!Number.isFinite(n) || n < 0) return "badge-neutral";
    if (n < 5) return "badge-success";
    if (n < 15) return "badge-warning";
    return "badge-danger";
  };

  return (
    <main className="gco-page">
      <header className="page-hero">
        <h1>
          Project <span className="gradient-text">History</span>
        </h1>
        <p>All saved optimisation runs, newest first.</p>
      </header>

      <div className="card mb-6" style={{ padding: "var(--space-3) var(--space-5)" }}>
        <div className="search-wrap">
          <span className="search-icon"><Icon name="search" /></span>
          <input
            type="text"
            className="gco-input search-input"
            placeholder="Search projects by site name…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {searching && <span className="search-spinner" />}
          {search && (
            <button className="btn-remove" onClick={() => setSearch("")} title="Clear">
              ×
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
          {[1, 2, 3].map((i) => (
            <div key={i} className="skeleton" style={{ height: 90, borderRadius: "var(--radius-lg)" }} />
          ))}
        </div>
      ) : projects.length === 0 ? (
        <div className="empty-state" style={{ marginTop: "var(--space-10)" }}>
          <div className="empty-icon"><Icon name={search ? "search" : "folder"} size={28} /></div>
          <p className="empty-title">{search ? "No matching projects" : "No projects yet"}</p>
          <p className="empty-sub">
            {search
              ? `No results for "${search}"`
              : "Go to the Optimizer to create your first project."}
          </p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
          {projects.map((project) => {
            const invalid = isLegacyInvalidProject(project);
            const isInches = project.unit === "in";

            return (
              <article className="project-card" key={project._id}>
                <div className="project-card-header">
                  <div>
                    <div className="project-name">{project.siteName || "Untitled project"}</div>
                    <div className="project-date">
                      {project.createdAt
                        ? new Date(project.createdAt).toLocaleDateString("en-US", {
                            weekday: "short",
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })
                        : "—"}{" "}
                      · {isInches ? `inches (${project.stockLengthLabel || `${project.stockLengthInches}"`} stock)` : "legacy decimal feet"}
                    </div>
                  </div>
                  <div className="project-badges">
                    {invalid ? (
                      <span className="badge badge-warning">Legacy invalid / empty</span>
                    ) : (
                      <>
                        <span className="badge badge-primary"><Icon name="bolt" size={14} /> {project.totalRods ?? project.rods?.length ?? "—"} Bars</span>
                        <span className="badge badge-danger">
                          {isInches
                            ? `↩ ${project.totalLossLabel || `${project.totalLossInches ?? project.totalWaste ?? "—"}"`} loss`
                            : `↩ ${project.totalWaste ?? "—"} ft waste`}
                        </span>
                        <span className={`badge ${wasteBadge(project.wastePercentage)}`}>
                          {formatWastePct(project.wastePercentage)}% {isInches ? "loss" : "waste"}
                        </span>
                      </>
                    )}
                    <Link
                      to={`/blueprint/${project._id}`}
                      className="btn btn-outline btn-sm"
                      style={{ borderRadius: "var(--radius-full)" }}
                    >
                      <Icon name="ruler" size={16} /> Blueprint
                    </Link>
                  </div>
                </div>

                {expanded[project._id] && (
                  <div className="project-cuts">
                    {invalid ? (
                      <p className="text-sm text-muted">
                        This legacy project contains no valid cutting bars (for example, from an oversized cut
                        or fractional input under the previous optimizer). Original record preserved without modification.
                      </p>
                    ) : (
                      <>
                        {isInches && (
                          <div className="text-xs text-muted" style={{ marginBottom: "var(--space-3)", lineHeight: 1.6 }}>
                            <div>
                              Stock: {project.stockLengthLabel} · Kerf: {project.kerfLabel || '0"'} · Trim:{" "}
                              {project.endTrimLabel || '0"'}
                            </div>
                            <div>
                              Conservation: pieces {project.totalPiecesLabel} + kerf {project.totalKerfLabel} + trim{" "}
                              {project.totalTrimLabel} + offcut {project.totalOffcutLabel} = {project.totalRods} ×{" "}
                              {project.stockLengthLabel} · Offcut = reusable {project.totalReusableLabel} + scrap{" "}
                              {project.totalScrapLabel}
                            </div>
                            {project.solver?.label && <div>Solver: {project.solver.label}</div>}
                          </div>
                        )}
                        {!isInches && (
                          <div className="text-xs text-muted" style={{ marginBottom: "var(--space-3)" }}>
                            Legacy decimal-feet plan — values shown in feet as originally saved (kerf &amp; trim not recorded).
                          </div>
                        )}
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            textTransform: "uppercase",
                            letterSpacing: "0.6px",
                            color: "var(--text-muted)",
                            marginBottom: "var(--space-3)",
                          }}
                        >
                          Cutting Details
                        </div>
                        {project.rods?.map((rod) => (
                          <div className="project-cut-row" key={rod.rodNumber} style={{ flexWrap: "wrap" }}>
                            <span className="project-cut-num">Bar {rod.rodNumber}</span>
                            <span className="project-cut-pieces">
                              {isInches
                                ? (rod.piecesLabel || rod.pieces).join(" + ")
                                : `${rod.pieces.join(" + ")} ft`}
                            </span>
                            <span
                              className={`project-cut-waste-val ${
                                rod.reusable
                                  ? "stat-success"
                                  : Number(rod.offcutInches ?? rod.waste) > 0
                                  ? "stat-danger"
                                  : "stat-success"
                              }`}
                            >
                              {isInches
                                ? `${rod.reusable ? "Reusable: " : "Remaining: "}${rod.offcutLabel || `${rod.waste}"`}`
                                : `↩ ${rod.waste} ft`}
                            </span>
                            {isInches && (
                              <span className="text-xs text-muted" style={{ width: "100%", fontSize: 11 }}>
                                kerf {rod.appliedKerfLabel} ({rod.kerfCuts} cuts) + trim {rod.endTrimLabel} + offcut{" "}
                                {rod.offcutLabel} + pieces = {project.stockLengthLabel}
                              </span>
                            )}
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )}

                <button
                  className="expand-btn"
                  onClick={() => toggle(project._id)}
                  aria-expanded={!!expanded[project._id]}
                >
                  {expanded[project._id] ? "▲ Hide Details" : "▼ View Cutting Details"}
                </button>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}

export default History;
