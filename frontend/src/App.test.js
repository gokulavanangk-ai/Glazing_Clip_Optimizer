import React, { StrictMode } from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import axios from "axios";
import App from "./App";
import { API } from "./config";
import { PKCE_VERIFIER_STORAGE_KEY } from "./utils/pkce";
import { startGoogleOAuth } from "./utils/pkce";

jest.mock("axios");
jest.mock("./utils/pkce", () => {
  const actual = jest.requireActual("./utils/pkce");
  return { ...actual, startGoogleOAuth: jest.fn() };
});

const MODEL_A_PLAN = {
  unit: "in",
  schemaVersion: 2,
  totalRods: 4,
  stockLengthInches: 144,
  stockLengthLabel: '144"',
  kerfInches: 0.125,
  kerfLabel: '1/8"',
  endTrimInches: 0.5,
  endTrimLabel: '1/2"',
  minReusableOffcutInches: 40,
  minReusableOffcutLabel: '40"',
  totalPiecesInches: 463.4375,
  totalPiecesLabel: '463 7/16"',
  totalKerfInches: 0.8125,
  totalKerfLabel: '13/16"',
  totalTrimInches: 2,
  totalTrimLabel: '2"',
  totalOffcutInches: 109.75,
  totalOffcutLabel: '109 3/4"',
  totalScrapInches: 13.25,
  totalScrapLabel: '13 1/4"',
  totalReusableInches: 96.5,
  totalReusableLabel: '96 1/2"',
  totalLossInches: 16.0625,
  totalLossLabel: '16 1/16"',
  totalCutCount: 7,
  totalWaste: "109 3/4",
  wastePercentage: "2.79",
  offcutPercentage: "19.05",
  wasteDenominatorNote: "Total loss % = (applied kerf + end trim + non-reusable offcut) / (bar count × stock length).",
  kerfRule: "End trim (including trim-cut kerf) is subtracted once per bar to get usable length.",
  trimConvention: "End trim is the total allowance removed from each bar before cutting, including any squaring/trim-cut kerf.",
  solver: {
    method: "exact_branch_and_bound",
    isOptimal: true,
    provenScope: "full_lexicographic",
    barCountProven: true,
    barCountLowerBound: 4,
    label: "Proven optimal (exact branch-and-bound: minimum bars, minimum scrap, maximum reusable offcut)",
    objective: ["min barCount", "min totalScrap (non-reusable offcut)"],
  },
  rods: [
    {
      rodNumber: 1, pieces: ["143 7/16"], piecesInches: [143.4375], piecesLabel: ['143 7/16"'],
      kerfCuts: 1, cutCount: 1, appliedKerfInches: 0.0625, appliedKerfLabel: '1/16"',
      endTrimInches: 0.5, endTrimLabel: '1/2"', usableLengthInches: 143.5, usableLengthLabel: '143 1/2"',
      waste: "0", offcutInches: 0, offcutLabel: '0"', reusable: false, usedPct: 100, offcutPct: 0, lossPct: 0.39,
    },
    {
      rodNumber: 2, pieces: ["100", "30"], piecesInches: [100, 30], piecesLabel: ['100"', '30"'],
      kerfCuts: 2, cutCount: 2, appliedKerfInches: 0.25, appliedKerfLabel: '1/4"',
      endTrimInches: 0.5, endTrimLabel: '1/2"', usableLengthInches: 143.5, usableLengthLabel: '143 1/2"',
      waste: "13 1/4", offcutInches: 13.25, offcutLabel: '13 1/4"', reusable: false, usedPct: 90.8, offcutPct: 9.2, lossPct: 9.72,
    },
    {
      rodNumber: 3, pieces: ["100"], piecesInches: [100], piecesLabel: ['100"'],
      kerfCuts: 1, cutCount: 1, appliedKerfInches: 0.125, appliedKerfLabel: '1/8"',
      endTrimInches: 0.5, endTrimLabel: '1/2"', usableLengthInches: 143.5, usableLengthLabel: '143 1/2"',
      waste: "43 3/8", offcutInches: 43.375, offcutLabel: '43 3/8"', reusable: true, usedPct: 69.88, offcutPct: 30.12, lossPct: 0.43,
    },
    {
      rodNumber: 4, pieces: ["30", "30", "30"], piecesInches: [30, 30, 30], piecesLabel: ['30"', '30"', '30"'],
      kerfCuts: 3, cutCount: 3, appliedKerfInches: 0.375, appliedKerfLabel: '3/8"',
      endTrimInches: 0.5, endTrimLabel: '1/2"', usableLengthInches: 143.5, usableLengthLabel: '143 1/2"',
      waste: "53 1/8", offcutInches: 53.125, offcutLabel: '53 1/8"', reusable: true, usedPct: 63.11, offcutPct: 36.89, lossPct: 0.61,
    },
  ],
};

const SAVED_PROJECT = {
  ...MODEL_A_PLAN,
  _id: "p1",
  siteName: "Lobby Tower",
  createdAt: "2026-12-20T10:00:00.000Z",
};

const LEGACY_VALID = {
  _id: "legacy-ok",
  unit: "ft",
  siteName: "Legacy Depot",
  stockLength: 12,
  totalRods: 1,
  totalWaste: "2.5",
  wastePercentage: "20.83",
  rods: [{ rodNumber: 1, pieces: ["5", "4.5"], waste: "2.5" }],
};

const LEGACY_INVALID = {
  _id: "legacy-bad",
  unit: "in",
  siteName: "Broken Legacy",
  stockLengthInches: 144,
  wastePercentage: "NaN",
  rods: [],
  createdAt: "not-a-date",
};

const TEST_USER = { id: "u1", name: "Alice Smith", email: "alice@example.test", role: "user" };
const ADMIN_USER = { id: "adm1", name: "Admin One", email: "admin@example.test", role: "admin" };

function seedAuth(user = TEST_USER, token = "jwt-token") {
  localStorage.setItem("gco_token", token);
  localStorage.setItem("gco_user", JSON.stringify(user));
}

function mockGetRoutes(routes) {
  axios.get.mockImplementation((url) => {
    for (const [key, value] of Object.entries(routes)) {
      if (url === key || url.startsWith(`${key}?`)) {
        return Promise.resolve({ data: typeof value === "function" ? value(url) : value });
      }
    }
    return Promise.resolve({ data: [] });
  });
}

function renderAt(initialEntry, { strictMode = false } = {}) {
  window.history.replaceState({}, "", initialEntry);
  const tree = (
    <MemoryRouter initialEntries={[initialEntry]}>
      <App />
    </MemoryRouter>
  );
  return render(strictMode ? <StrictMode>{tree}</StrictMode> : tree);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  jest.clearAllMocks();
  axios.get.mockResolvedValue({ data: [] });
  axios.post.mockResolvedValue({ data: {} });
  axios.patch.mockResolvedValue({ data: {} });
  axios.delete.mockResolvedValue({ data: {} });
  startGoogleOAuth.mockResolvedValue(undefined);
  window.print = jest.fn();
  window.confirm = jest.fn(() => true);
});

afterEach(() => {
  delete global.fetch;
});

describe("Routing, guards and auth token lifecycle", () => {
  test("unauthenticated user visiting protected routes is redirected to login", async () => {
    renderAt("/history");
    expect(await screen.findByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /continue with google/i })).toBeInTheDocument();
  });

  test("corrupted gco_user JSON in localStorage is cleaned without crashing", async () => {
    localStorage.setItem("gco_token", "stale-token");
    localStorage.setItem("gco_user", "{not-json");
    renderAt("/");
    expect(await screen.findByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
    expect(localStorage.getItem("gco_token")).toBeNull();
    expect(localStorage.getItem("gco_user")).toBeNull();
  });

  test("password login stores token, loads optimizer and logout revokes token best-effort", async () => {
    axios.post.mockImplementation((url) => {
      if (url === `${API}/auth/login`) {
        return Promise.resolve({ data: { token: "fresh-jwt", user: TEST_USER } });
      }
      return Promise.resolve({ data: {} });
    });
    global.fetch = jest.fn(() => Promise.resolve({ ok: true }));

    renderAt("/login");
    fireEvent.change(document.getElementById("login-email"), { target: { value: "alice@example.test" } });
    fireEvent.change(document.getElementById("login-password"), { target: { value: "secret-password" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByRole("heading", { name: /glazing clip optimizer/i })).toBeInTheDocument();
    expect(localStorage.getItem("gco_token")).toBe("fresh-jwt");
    expect(axios.post).toHaveBeenCalledWith(`${API}/auth/login`, {
      email: "alice@example.test",
      password: "secret-password",
    });

    fireEvent.click(screen.getByRole("button", { expanded: false, name: /alice/i }));
    fireEvent.click(await screen.findByRole("button", { name: /sign out/i }));

    await screen.findByRole("heading", { name: /welcome back/i });
    expect(localStorage.getItem("gco_token")).toBeNull();
    expect(localStorage.getItem("gco_user")).toBeNull();
    expect(global.fetch).toHaveBeenCalledWith(`${API}/auth/logout`, {
      method: "POST",
      headers: { Authorization: "Bearer fresh-jwt" },
    });
  });

  test("logout clears local session immediately even when revocation request fails", async () => {
    seedAuth(TEST_USER, "revoke-fail-jwt");
    global.fetch = jest.fn(() => Promise.reject(new Error("network down")));
    renderAt("/");

    expect(await screen.findByRole("heading", { name: /glazing clip optimizer/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /alice/i }));
    fireEvent.click(await screen.findByRole("button", { name: /sign out/i }));

    expect(await screen.findByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
    expect(localStorage.getItem("gco_token")).toBeNull();
    expect(global.fetch).toHaveBeenCalledWith(
      `${API}/auth/logout`,
      expect.objectContaining({ headers: { Authorization: "Bearer revoke-fail-jwt" } })
    );
  });

  test("Login and Signup Google buttons start PKCE OAuth and show error if preparation fails", async () => {
    const { unmount } = renderAt("/login");
    const loginGoogleBtn = await screen.findByRole("button", { name: /continue with google/i });
    expect(loginGoogleBtn.tagName).toBe("BUTTON");
    fireEvent.click(loginGoogleBtn);
    await waitFor(() => expect(startGoogleOAuth).toHaveBeenCalledWith(API));
    unmount();

    startGoogleOAuth.mockRejectedValueOnce(new Error("Web Crypto SHA-256 is unavailable."));
    renderAt("/signup");
    const signupGoogleBtn = await screen.findByRole("button", { name: /continue with google/i });
    expect(signupGoogleBtn.tagName).toBe("BUTTON");
    fireEvent.click(signupGoogleBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/web crypto sha-256 is unavailable/i);
  });
});

describe("OAuthSuccess callback exchange (code + client PKCE verifier)", () => {
  const VALID_CODE = "c".repeat(43);
  const VERIFIER = "v".repeat(43);

  test("exchanges code and sessionStorage verifier once, strips URL, stores JWT and navigates home", async () => {
    sessionStorage.setItem(PKCE_VERIFIER_STORAGE_KEY, VERIFIER);
    axios.post.mockImplementation((url) => {
      if (url === `${API}/auth/oauth/exchange`) {
        return Promise.resolve({ data: { token: "oauth-jwt", user: TEST_USER } });
      }
      return Promise.resolve({ data: {} });
    });

    renderAt(`/oauth-success?code=${VALID_CODE}`);
    expect(await screen.findByRole("heading", { name: /glazing clip optimizer/i })).toBeInTheDocument();

    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post).toHaveBeenCalledWith(`${API}/auth/oauth/exchange`, {
      code: VALID_CODE,
      codeVerifier: VERIFIER,
    });
    expect(sessionStorage.getItem(PKCE_VERIFIER_STORAGE_KEY)).toBeNull();
    expect(window.location.search).toBe("");
    expect(localStorage.getItem("gco_token")).toBe("oauth-jwt");
  });

  test("StrictMode double-effect invokes exchange only once", async () => {
    sessionStorage.setItem(PKCE_VERIFIER_STORAGE_KEY, VERIFIER);
    axios.post.mockImplementation((url) => {
      if (url === `${API}/auth/oauth/exchange`) {
        return Promise.resolve({ data: { token: "strict-jwt", user: TEST_USER } });
      }
      return Promise.resolve({ data: {} });
    });

    renderAt(`/oauth-success?code=${VALID_CODE}`, { strictMode: true });
    expect(await screen.findByRole("heading", { name: /glazing clip optimizer/i })).toBeInTheDocument();
    await waitFor(() => {
      const exchangeCalls = axios.post.mock.calls.filter(([u]) => u === `${API}/auth/oauth/exchange`);
      expect(exchangeCalls).toHaveLength(1);
    });
  });

  test("waits for exchange before navigating home when an old token already exists", async () => {
    seedAuth({ ...TEST_USER, email: "old@example.test" }, "old-stale-jwt");
    sessionStorage.setItem(PKCE_VERIFIER_STORAGE_KEY, VERIFIER);

    let resolveExchange;
    axios.post.mockImplementation((url) => {
      if (url === `${API}/auth/oauth/exchange`) {
        return new Promise((resolve) => {
          resolveExchange = resolve;
        });
      }
      return Promise.resolve({ data: [] });
    });

    renderAt(`/oauth-success?code=${VALID_CODE}`);
    await waitFor(() => expect(resolveExchange).toBeDefined());
    expect(screen.queryByRole("heading", { name: /glazing clip optimizer/i })).not.toBeInTheDocument();

    resolveExchange({ data: { token: "brand-new-jwt", user: { ...TEST_USER, email: "new@example.test" } } });
    expect(await screen.findByRole("heading", { name: /glazing clip optimizer/i })).toBeInTheDocument();
    expect(localStorage.getItem("gco_token")).toBe("brand-new-jwt");
    expect(JSON.parse(localStorage.getItem("gco_user")).email).toBe("new@example.test");
  });

  test("missing sessionStorage verifier fails closed without calling exchange endpoint", async () => {
    renderAt(`/oauth-success?code=${VALID_CODE}`);
    expect(await screen.findByText(/google sign-in failed/i)).toBeInTheDocument();
    expect(axios.post).not.toHaveBeenCalledWith(`${API}/auth/oauth/exchange`, expect.anything());
    expect(window.location.search).toBe("");
  });

  test("missing or malformed code fails closed without calling exchange endpoint", async () => {
    sessionStorage.setItem(PKCE_VERIFIER_STORAGE_KEY, VERIFIER);
    renderAt("/oauth-success?code=short");
    expect(await screen.findByText(/google sign-in failed/i)).toBeInTheDocument();
    expect(axios.post).not.toHaveBeenCalledWith(`${API}/auth/oauth/exchange`, expect.anything());
  });

  test("exchange rejection redirects to login with OAuth error and stores no token", async () => {
    sessionStorage.setItem(PKCE_VERIFIER_STORAGE_KEY, VERIFIER);
    axios.post.mockImplementation((url) => {
      if (url === `${API}/auth/oauth/exchange`) {
        return Promise.reject({ response: { status: 401, data: { error: "invalid code" } } });
      }
      return Promise.resolve({ data: {} });
    });

    renderAt(`/oauth-success?code=${VALID_CODE}`);
    expect(await screen.findByText(/google sign-in failed/i)).toBeInTheDocument();
    expect(localStorage.getItem("gco_token")).toBeNull();
    expect(sessionStorage.getItem(PKCE_VERIFIER_STORAGE_KEY)).toBeNull();
  });
});

describe("Optimizer page: exact inputs, provenance and conservation", () => {
  test("Preview Plan posts string inch measurements and renders conservation + provenance details", async () => {
    seedAuth();
    axios.post.mockImplementation((url) => {
      if (url === `${API}/optimize`) {
        return Promise.resolve({ data: { ...MODEL_A_PLAN, previewOnly: true } });
      }
      return Promise.resolve({ data: {} });
    });
    const { container } = renderAt("/");
    await screen.findByRole("heading", { name: /glazing clip optimizer/i });

    fireEvent.change(screen.getByLabelText(/site name/i), { target: { value: "Block A" } });
    fireEvent.change(screen.getByLabelText(/full bar length \(in\)/i), { target: { value: "144" } });
    fireEvent.change(screen.getByLabelText(/end trim \(in\)/i), { target: { value: "1/2" } });
    fireEvent.change(screen.getByLabelText(/keep offcuts at least/i), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Whole inches row 1"), { target: { value: "143" } });
    fireEvent.change(screen.getByLabelText("Fraction inches row 1"), { target: { value: "7" } });

    fireEvent.click(screen.getByRole("button", { name: /preview plan/i }));
    expect(await screen.findByText(/preview results \(not saved\)/i)).toBeInTheDocument();

    const [, body] = axios.post.mock.calls.find(([u]) => u === `${API}/optimize`);
    expect(body).toMatchObject({
      siteName: "Block A",
      unit: "in",
      stockLengthInches: "144",
      kerfInches: "1/8",
      endTrimInches: "1/2",
      minReusableOffcutInches: "40",
      previewOnly: true,
      allowNarrowTailCut: false,
      inputData: [{ wholeInches: "143", fractionSixteenths: "7", quantity: "1" }],
    });

    expect(container.textContent).toContain("Proven optimal");
    expect(container.textContent).toContain(MODEL_A_PLAN.solver.label);
    expect(container.textContent).toContain("Stock conservation:");
    expect(container.textContent).toContain('pieces 463 7/16" + kerf 13/16" + trim 2" + offcut 109 3/4" = 4 × 144"');
    expect(container.textContent).toContain('kerf 1/16" (1 cut) + trim 1/2" + offcut 0" = 144"');
    expect(container.textContent).not.toContain("NaN");
  });

  test("narrow-tail opt-in starts off and is sent only when selected", async () => {
    seedAuth();
    axios.post.mockResolvedValue({data:{...MODEL_A_PLAN, allowNarrowTailCut:true, previewOnly:true}});
    renderAt("/");
    const checkbox = await screen.findByRole("checkbox", {name:/allow narrow-tail cuts/i});
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    expect(screen.getByText(/saw can cut beyond the end of the bar/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name:/preview plan/i}));
    await screen.findByText(/allowed with confirmed saw positioning/i);
    const [, body] = axios.post.mock.calls.find(([url]) => url === `${API}/optimize`);
    expect(body.allowNarrowTailCut).toBe(true);
  });

  test("renders honest non-proven solver labels for heuristic/bar-count-only plans", async () => {
    seedAuth();
    const heuristicPlan = {
      ...MODEL_A_PLAN,
      previewOnly: true,
      solver: {
        method: "ffd",
        isOptimal: false,
        provenScope: "bar_count_only",
        barCountProven: true,
        barCountLowerBound: 4,
        label: "Minimum bar count proven (4); tie-break objective heuristic",
      },
    };
    axios.post.mockResolvedValueOnce({ data: heuristicPlan });
    renderAt("/");
    await screen.findByRole("heading", { name: /glazing clip optimizer/i });
    fireEvent.click(screen.getByRole("button", { name: /preview plan/i }));
    expect(await screen.findByText("Fewest bars confirmed")).toBeInTheDocument();
    expect(screen.getByText(/tie-break objective heuristic/i)).toBeInTheDocument();
  });

  test("shows the bar-count bound and remaining gap", async () => {
    seedAuth();
    axios.post.mockResolvedValueOnce({data:{...MODEL_A_PLAN, totalRods:135, previewOnly:true, solver:{isOptimal:false, barCountProven:false, barCountLowerBound:133, optimalityGapBars:2, label:"Heuristic plan"}}});
    renderAt("/");
    await screen.findByRole("heading", {name:/glazing clip optimizer/i});
    fireEvent.click(screen.getByRole("button", {name:/preview plan/i}));
    expect(await screen.findByText(/at most 2 fewer bars may be possible/i)).toBeInTheDocument();
  });

  test("changing inputs clears the old plan and prompts for a fresh calculation", async () => {
    seedAuth();
    axios.post.mockResolvedValueOnce({data:{...MODEL_A_PLAN, previewOnly:true}});
    renderAt("/");
    fireEvent.click(await screen.findByRole("button", {name:/preview plan/i}));
    await screen.findByText(/preview results \(not saved\)/i);
    fireEvent.change(screen.getByLabelText("Whole inches row 1"), {target:{value:"12"}});
    expect(screen.getByRole("status")).toHaveTextContent(/measurements changed/i);
    expect(screen.queryByText(/preview results \(not saved\)/i)).not.toBeInTheDocument();
  });

  test("groups repeated cutting patterns while retaining individual bars", async () => {
    seedAuth();
    const rod = MODEL_A_PLAN.rods[1];
    axios.post.mockResolvedValueOnce({data:{...MODEL_A_PLAN, previewOnly:true, rods:[rod,{...rod,rodNumber:3}]}});
    renderAt("/");
    fireEvent.click(await screen.findByRole("button", {name:/preview plan/i}));
    const group = await screen.findByLabelText(/repeated cutting patterns/i);
    expect(group).toHaveTextContent("2 bars");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  test("does not display an obsolete plan when inputs change during calculation", async () => {
    seedAuth();
    let resolvePlan;
    axios.post.mockImplementationOnce(() => new Promise(resolve => { resolvePlan = resolve; }));
    renderAt("/");
    fireEvent.click(await screen.findByRole("button", {name:/preview plan/i}));
    fireEvent.change(screen.getByLabelText("Whole inches row 1"), {target:{value:"12"}});
    resolvePlan({data:{...MODEL_A_PLAN, previewOnly:true}});
    expect(await screen.findByText(/changed while the plan was being calculated/i)).toBeInTheDocument();
    expect(screen.queryByText(/preview results \(not saved\)/i)).not.toBeInTheDocument();
  });

  test("shows server 400 validation error message in alert without crashing", async () => {
    seedAuth();
    axios.post.mockRejectedValueOnce({ response: { status: 400, data: { error: "Row 1: quantity must be a positive integer" } } });
    renderAt("/");
    await screen.findByRole("heading", { name: /glazing clip optimizer/i });
    fireEvent.change(screen.getByLabelText(/site name/i), { target: { value: "Err" } });
    fireEvent.click(screen.getByRole("button", { name: /calculate & save/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Row 1: quantity must be a positive integer");
  });

  test("recent projects list badges legacy-invalid records safely", async () => {
    seedAuth();
    mockGetRoutes({ [`${API}/projects`]: [SAVED_PROJECT, LEGACY_INVALID] });
    const { container } = renderAt("/");
    expect(await screen.findByText("Legacy invalid")).toBeInTheDocument();
    expect(container.textContent).not.toContain("NaN");
  });
});

describe("Blueprint page: segment conservation, legend and print", () => {
  test("renders trim/piece/kerf/offcut segments summing to 100% per bar with legend and summary", async () => {
    seedAuth();
    mockGetRoutes({ [`${API}/projects/p1`]: SAVED_PROJECT });
    const { container } = renderAt("/blueprint/p1");

    await screen.findByText("Bar 1");
    expect(screen.getByText("Bar 4")).toBeInTheDocument();

    const rows = container.querySelectorAll(".blueprint-row");
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      const segs = row.querySelectorAll(".blueprint-bar-wrap .blueprint-segment");
      const widthSum = Array.from(segs).reduce((sum, el) => sum + parseFloat(el.style.width), 0);
      expect(widthSum).toBeCloseTo(100, 8);
      for (const el of segs) {
        expect(el.getAttribute("aria-label")).toBeTruthy();
        expect(el.getAttribute("title")).toBeTruthy();
      }
    }

    expect(container.querySelectorAll('.blueprint-segment[data-kind="trim"]').length).toBe(4);
    expect(container.querySelectorAll('.blueprint-segment[data-kind="piece"]').length).toBeGreaterThanOrEqual(7);
    expect(container.querySelectorAll('.blueprint-segment[data-kind="kerf"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.blueprint-segment[data-kind="offcut"].reusable-seg').length).toBe(2);
    expect(container.querySelectorAll('.blueprint-segment[data-kind="offcut"].waste-seg').length).toBe(1);

    expect(container.textContent).toContain("Bar stock conservation:");
    expect(container.textContent).toContain('pieces 463 7/16" + applied kerf 13/16" + end trim 2" + offcut 109 3/4" = 4 × 144"');
    expect(container.textContent).toContain("Offcut split:");
    expect(screen.getByText("Bars needed")).toBeInTheDocument();
    expect(screen.getByText("Blade cutting loss")).toBeInTheDocument();
    expect(screen.getByText("Reusable balance")).toBeInTheDocument();
    expect(screen.getByText("Minimum bars confirmed: 4")).toBeInTheDocument();
    expect(screen.getByText("View calculation details").closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("End trim")).toBeInTheDocument();
    expect(screen.getByText("Saw kerf")).toBeInTheDocument();
    expect(screen.getByText("Reusable offcut")).toBeInTheDocument();
    expect(screen.getByText("Non-reusable offcut / scrap")).toBeInTheDocument();

    expect(container.textContent).toContain("@media print");
    fireEvent.click(screen.getByRole("button", { name: /print/i }));
    expect(window.print).toHaveBeenCalledTimes(1);
  });

  test("blueprint and printable content identify the saved narrow-tail policy", async () => {
    seedAuth();
    mockGetRoutes({[`${API}/projects/p1`]: {...SAVED_PROJECT, allowNarrowTailCut:true}});
    const {container} = renderAt("/blueprint/p1");
    expect(await screen.findByText(/Narrow-tail cuts: allowed with confirmed saw positioning/i)).toBeInTheDocument();
    expect(container.textContent).toContain("@media print");
  });

  test("unproven status, unconfigured reusable size and grouped cuts are clear", async () => {
    seedAuth();
    const rod = SAVED_PROJECT.rods[1];
    const project = {...SAVED_PROJECT, totalRods:2, minReusableOffcutInches:0, rods:[rod, {...rod, rodNumber:3}], solver:{isOptimal:false, barCountProven:false, barCountLowerBound:1, method:"heuristic_ffd", label:"Heuristic plan"}};
    mockGetRoutes({[`${API}/projects/p1`]:project});
    const {container} = renderAt("/blueprint/p1");
    expect(await screen.findByText("Best plan found: 2 bars. The minimum may be between 1 and 2 bars.")).toBeInTheDocument();
    expect(screen.getByText(/no reusable size set; remaining pieces are counted as waste/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Grouped cutting patterns")).toHaveTextContent('2 bars: 100" + 30"');
    expect(container.querySelectorAll('.blueprint-row')).toHaveLength(2);
    expect(container.querySelectorAll('.blueprint-cut-instructions')[0]).toHaveTextContent('Piece 1: 100"');
    expect(screen.getByText("View calculation details").closest("details")).toHaveTextContent("heuristic_ffd");
  });

  test("bar-count proof does not claim the balance is optimal", async () => {
    seedAuth();
    const project = {...SAVED_PROJECT, solver:{isOptimal:false, barCountProven:true, provenScope:"bar_count_only", barCountLowerBound:4, label:"Minimum bar count proven"}};
    mockGetRoutes({[`${API}/projects/p1`]:project});
    renderAt("/blueprint/p1");
    expect(await screen.findByText("Minimum bars confirmed: 4")).toBeInTheDocument();
    expect(screen.getByText(/balance and other details may still be improved/i)).toBeInTheDocument();
  });

  test("legacy decimal-feet project shows warning banner and ft segments summing to 100%", async () => {
    seedAuth();
    mockGetRoutes({ [`${API}/projects/legacy-ok`]: LEGACY_VALID });
    const { container } = renderAt("/blueprint/legacy-ok");

    expect(await screen.findByText(/legacy decimal-feet project/i)).toBeInTheDocument();
    expect(container.textContent).toContain("2.5 ft waste");
    const bar = container.querySelector(".blueprint-bar-wrap");
    const widthSum = Array.from(bar.querySelectorAll(".blueprint-segment")).reduce(
      (a, el) => a + parseFloat(el.style.width),
      0
    );
    expect(widthSum).toBeCloseTo(100, 8);
    expect(container.textContent).not.toContain("NaN");
  });

  test("legacy invalid project renders preserved-data alert without blueprint bars", async () => {
    seedAuth();
    mockGetRoutes({ [`${API}/projects/legacy-bad`]: LEGACY_INVALID });
    const { container } = renderAt("/blueprint/legacy-bad");

    expect(await screen.findByRole("alert")).toHaveTextContent(/no valid cutting plan/i);
    expect(container.querySelectorAll(".blueprint-row")).toHaveLength(0);
    expect(container.textContent).not.toContain("NaN");
  });
});

describe("History, Admin and Profile pages", () => {
  test("History expands Model A conservation details and marks legacy invalid projects safely", async () => {
    seedAuth();
    mockGetRoutes({ [`${API}/projects`]: [SAVED_PROJECT, LEGACY_INVALID, LEGACY_VALID] });
    const { container } = renderAt("/history");

    await screen.findByText("Lobby Tower");
    expect(screen.getByText("Legacy invalid / empty")).toBeInTheDocument();

    const buttons = screen.getAllByRole("button", { name: /view cutting details/i });
    fireEvent.click(buttons[0]);
    expect(container.textContent).toContain("Conservation:");
    expect(container.textContent).toContain(MODEL_A_PLAN.solver.label);

    fireEvent.click(buttons[1]);
    expect(container.textContent).toContain("Original record preserved without modification");
    expect(container.textContent).not.toContain("NaN%");
  });

  test("non-admin cannot access /admin (redirected to optimizer)", async () => {
    seedAuth(TEST_USER);
    renderAt("/admin");
    expect(await screen.findByRole("heading", { name: /glazing clip optimizer/i })).toBeInTheDocument();
    expect(axios.get.mock.calls.some(([u]) => u === `${API}/admin/stats`)).toBe(false);
  });

  test("Admin shows loss units correctly (inch loss in inches, legacy in ft) and guards NaN badges", async () => {
    seedAuth(ADMIN_USER);
    mockGetRoutes({
      [`${API}/admin/stats`]: { userCount: 2, projectCount: 3, totalWaste: "1.34", totalWasteUnit: "ft" },
      [`${API}/admin/users`]: [
        { _id: "u1", name: "Alice Smith", email: "alice@example.test", role: "user", createdAt: "bad-date" },
      ],
      [`${API}/admin/projects`]: [SAVED_PROJECT, LEGACY_VALID, LEGACY_INVALID],
    });
    const { container } = renderAt("/admin");
    await screen.findByRole("button", { name: /projects \(3\)/i });
    expect(container.textContent).toContain("1.34 ft");
    expect(container.textContent).not.toContain("Invalid Date");

    fireEvent.click(screen.getByRole("button", { name: /projects \(3\)/i }));
    const inchRow = (await screen.findByText("Lobby Tower")).closest("tr");
    expect(inchRow.textContent).toContain('16 1/16"');
    expect(inchRow.textContent).not.toContain("109 3/4 ft");
    expect(inchRow.textContent).toContain("2.79%");

    const legacyRow = screen.getByText("Legacy Depot").closest("tr");
    expect(legacyRow.textContent).toContain("2.5 ft (legacy)");

    const invalidRow = screen.getByText("Broken Legacy").closest("tr");
    expect(invalidRow.textContent).toContain("—%");
    expect(container.textContent).not.toContain("NaN");
  });

  test("Profile renders passwordless user fields and total loss in ft", async () => {
    seedAuth(TEST_USER);
    mockGetRoutes({ [`${API}/projects/stats`]: { count: 5, totalWaste: "12.34", totalWasteUnit: "ft" } });
    const { container } = renderAt("/profile");
    expect(await screen.findByText("12.34 ft")).toBeInTheDocument();
    expect(container.textContent).toContain("alice@example.test");
    expect(container.textContent).not.toContain("password");
  });
});
