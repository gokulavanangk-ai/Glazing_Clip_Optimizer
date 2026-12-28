const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const { createApp } = require("../server");
const { InMemoryDb, ObjectId } = require("./helpers/inMemoryDb");
const { parseInchesToRational } = require("../lib/units");

const JWT_SECRET = "projects-api-test-jwt-secret-0123456789abcdef";

function makeHarness() {
  const db = new InMemoryDb();
  const app = createApp({
    db,
    jwtSecret: JWT_SECRET,
    googleClientId: "test-client-id.apps.googleusercontent.com",
    googleClientSecret: "dummy-test-secret",
    googleCallbackUrl: "http://localhost:5000/auth/google/callback",
    clientUrl: "http://localhost:3000",
    disableRateLimit: true,
  });
  return { app, db };
}

function simulateBarSequential(piecesInches, stock, endTrim, kerf) {
  let rem = stock - endTrim;
  let kerfUsed = 0;
  let cuts = 0;
  for (let i = 0; i < piecesInches.length; i++) {
    const p = piecesInches[i];
    if (p > rem + 1e-12) return null;
    if (Math.abs(p - rem) < 1e-12) {
      if (i !== piecesInches.length - 1) return null;
      rem = 0;
      break;
    }
    const k = Math.min(kerf, rem - p);
    kerfUsed += k;
    cuts += 1;
    rem = rem - p - k;
  }
  return { offcut: rem, kerfUsed, cuts };
}

function assertPlanConservation(body) {
  const stock = body.stockLengthInches;
  const kerf = body.kerfInches;
  const endTrim = body.endTrimInches;
  assert.strictEqual(body.unit, "in");
  assert.ok(Array.isArray(body.rods) && body.rods.length === body.totalRods);

  let totalPieces = 0;
  let totalOffcut = 0;
  let totalKerf = 0;
  for (const rod of body.rods) {
    const sim = simulateBarSequential(rod.piecesInches, stock, endTrim, kerf);
    assert.ok(sim, "every rod must be physically feasible under sequential saw model");
    assert.ok(Math.abs(rod.appliedKerfInches - sim.kerfUsed) < 1e-9, "rod appliedKerf matches sequential simulation");
    assert.ok(Math.abs(rod.offcutInches - sim.offcut) < 1e-9, "rod offcut matches sequential simulation");
    assert.strictEqual(rod.kerfCuts, sim.cuts, "rod cut count matches sequential simulation");
    assert.ok(Math.abs(rod.piecesInches.reduce((a, b) => a + b, 0) + rod.appliedKerfInches + rod.endTrimInches + rod.offcutInches - stock) < 1e-9);
    assert.strictEqual(rod.piecesLabel.length, rod.pieces.length);
    assert.strictEqual(formatCheckLabel(rod.offcutLabel), rod.offcutLabel);
    totalPieces += rod.piecesInches.reduce((a, b) => a + b, 0);
    totalOffcut += rod.offcutInches;
    totalKerf += rod.appliedKerfInches;
  }
  assert.ok(Math.abs(totalOffcut - body.totalOffcutInches) < 1e-9);
  assert.ok(Math.abs(totalKerf - body.totalKerfInches) < 1e-9);
  assert.ok(Math.abs(body.totalOffcutInches - (body.totalReusableInches + body.totalScrapInches)) < 1e-9);
  assert.ok(Math.abs(totalPieces - body.totalPiecesInches) < 1e-9);
  assert.ok(
    Math.abs(body.totalPiecesInches + body.totalKerfInches + body.totalRods * body.endTrimInches + body.totalOffcutInches - body.totalRods * stock) < 1e-9
  );
  assert.ok(Math.abs(body.totalLossInches - (body.totalKerfInches + body.totalRods * body.endTrimInches + body.totalScrapInches)) < 1e-9);
  const expectedWastePct = ((body.totalLossInches / (body.totalRods * stock)) * 100).toFixed(2);
  assert.strictEqual(body.wastePercentage, expectedWastePct);
  const expectedOffcutPct = ((body.totalOffcutInches / (body.totalRods * stock)) * 100).toFixed(2);
  assert.strictEqual(body.offcutPercentage, expectedOffcutPct);
}

function formatCheckLabel(label) {
  // Round-trip label through exact parser -> formatInches is verified in units tests;
  // here assert label has explicit unit or '—'.
  assert.ok(typeof label === "string" && label.endsWith('"'));
  return label;
}

describe("/optimize validation, conservation, preview and legacy compatibility", () => {
  let h;
  let token;

  before(async () => {
    h = makeHarness();
    const reg = await request(h.app).post("/auth/register").send({ name: "Optimizer Admin", email: "optadmin@example.com", password: "password123" });
    assert.strictEqual(reg.status, 200);
    token = reg.body.token;
  });

  function postOpt(body) {
    return request(h.app).post("/optimize").set("Authorization", `Bearer ${token}`).send(body);
  }

  test("valid inch job saves with exact labels, kerf/trim model conservation and user ownership", async () => {
    const res = await postOpt({
      siteName: "  Commercial Glass Lobby  ",
      unit: "in",
      stockLengthInches: "144",
      kerfInches: "1/8",
      endTrimInches: "1/2",
      minReusableOffcutInches: "24",
      inputData: [
        { wholeInches: 48, fractionSixteenths: 0, quantity: 3 },
        { wholeInches: 12, fractionSixteenths: 1, quantity: 2 },
      ],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assertPlanConservation(res.body);
    assert.strictEqual(res.body.previewOnly, false);
    assert.strictEqual(res.body.siteName, "Commercial Glass Lobby");
    assert.ok(res.body._id);
    assert.ok(res.body.solver && typeof res.body.solver.label === "string");
    assert.ok(["full_lexicographic", "bar_count_only", "heuristic"].includes(res.body.solver.provenScope));

    const saved = h.db._raw("projects").find((p) => String(p._id) === String(res.body._id));
    assert.ok(saved, "project persisted in DB");
    assert.strictEqual(saved.siteName, "Commercial Glass Lobby");
    assert.strictEqual(saved.userId, res.body.userId || saved.userId);
    assert.strictEqual(saved.unit, "in");
  });

  test("repeated-length optimum and proof metadata survive project storage", async () => {
    const res = await postOpt({siteName:"Repeated patterns", stockLengthInches:"144", kerfInches:"1/8", inputData:["84","36 5/8","24 1/2","12 1/2"].map(lengthInches=>({lengthInches,quantity:112}))});
    assert.equal(res.status,200,JSON.stringify(res.body));
    assert.equal(res.body.totalRods,133);
    assert.equal(res.body.solver.barCountProven,true);
    assert.equal(res.body.solver.barCountLowerBound,133);
    assert.equal(res.body.solver.isOptimal,false);
    const saved = await request(h.app).get(`/projects/${res.body._id}`).set("Authorization", `Bearer ${token}`);
    assert.deepEqual(saved.body.solver,res.body.solver);
  });

  test("policy changes packing and is saved with the project", async () => {
    const job = {siteName:"Policy", stockLengthInches:"10", kerfInches:"1", inputData:[{wholeInches:2, fractionSixteenths:8, quantity:3}]};
    const conservative = await postOpt(job);
    assert.equal(conservative.status, 200);
    assert.equal(conservative.body.totalRods, 2);
    assert.equal(conservative.body.allowNarrowTailCut, false);
    const allowed = await postOpt({...job, allowNarrowTailCut:true});
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.totalRods, 1);
    assert.equal(allowed.body.allowNarrowTailCut, true);
    const stored = await request(h.app).get(`/projects/${allowed.body._id}`).set("Authorization", `Bearer ${token}`);
    assert.equal(stored.body.allowNarrowTailCut, true);
    assertPlanConservation(conservative.body);
    assertPlanConservation(allowed.body);
  });

  test("near-exact piece 143 15/16 on stock 144 with kerf 1/8 succeeds over HTTP without invariant crash", async () => {
    const before = h.db._raw("projects").length;
    const rejected = await postOpt({ stockLengthInches: "144", kerfInches: "1/8", inputData: [{ wholeInches: 143, fractionSixteenths: 15, quantity: 1 }] });
    assert.strictEqual(rejected.status, 400);
    const res = await postOpt({
      siteName: "Near Exact",
      allowNarrowTailCut: true,
      stockLengthInches: "144",
      kerfInches: "1/8",
      inputData: [{ wholeInches: 143, fractionSixteenths: 15, quantity: 1 }],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.totalRods, 1);
    assert.strictEqual(res.body.rods[0].kerfCuts, 1);
    assert.strictEqual(res.body.rods[0].appliedKerfLabel, '1/16"');
    assert.strictEqual(res.body.rods[0].offcutLabel, '0"');
    assertPlanConservation(res.body);
    assert.strictEqual(h.db._raw("projects").length, before + 1);
  });

  test("previewOnly=true returns valid plan without inserting into projects collection", async () => {
    const before = h.db._raw("projects").length;
    const res = await postOpt({
      siteName: "",
      previewOnly: true,
      stockLengthInches: "96",
      kerfInches: "1/16",
      inputData: [{ wholeInches: 20, fractionSixteenths: 4, quantity: 4 }],
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.previewOnly, true);
    assertPlanConservation(res.body);
    assert.strictEqual(h.db._raw("projects").length, before, "preview must not persist project");
  });

  test("validation matrix: every invalid payload returns 4xx (400) and never inserts a project", async () => {
    const base = {
      siteName: "Valid Site",
      unit: "in",
      stockLengthInches: "144",
      kerfInches: "1/8",
      endTrimInches: "0",
      minReusableOffcutInches: "0",
      inputData: [{ wholeInches: 24, fractionSixteenths: 0, quantity: 2 }],
    };
    const cases = [
      { ...base, siteName: "" },
      { ...base, siteName: "   " },
      { ...base, siteName: "x".repeat(201) },
      { ...base, inputData: undefined },
      { ...base, inputData: [] },
      { ...base, inputData: "bad" },
      { ...base, inputData: Array.from({ length: 501 }, () => ({ wholeInches: 1, quantity: 1 })) },
      { ...base, unit: "cm" },
      { ...base, unit: "yards" },
      { ...base, stockLengthInches: "0" },
      { ...base, stockLengthInches: "-10" },
      { ...base, stockLengthInches: "abc" },
      { ...base, stockLengthInches: "1/0" },
      { ...base, stockLengthInches: "0.0000001" },
      { ...base, stockLengthInches: "9007199254740993/16" },
      { ...base, stockLengthInches: null },
      { ...base, kerfInches: "-0.125" },
      { ...base, kerfInches: "1/0" },
      { ...base, kerfInches: "0.1234567" },
      { ...base, endTrimInches: "144" },
      { ...base, endTrimInches: "150" },
      { ...base, endTrimInches: "-1" },
      { ...base, endTrimInches: "1/0" },
      { ...base, minReusableOffcutInches: "-2" },
      { ...base, minReusableOffcutInches: "1/0" },
      // Piece exceeds stock:
      { ...base, inputData: [{ lengthInches: "145", quantity: 1 }] },
      // Piece fits stock 144 but exceeds usable after endTrim 12 (usable = 132):
      { ...base, endTrimInches: "12", inputData: [{ lengthInches: "140", quantity: 1 }] },
      // Row-level bad lengths:
      { ...base, inputData: [{ wholeInches: -1, fractionSixteenths: 0, quantity: 1 }] },
      { ...base, inputData: [{ wholeInches: 10, fractionSixteenths: -1, quantity: 1 }] },
      { ...base, inputData: [{ wholeInches: 1.5, fractionSixteenths: 0, quantity: 1 }] },
      { ...base, inputData: [{ wholeInches: "1e5", fractionSixteenths: 0, quantity: 1 }] },
      { ...base, inputData: [{ wholeInches: true, fractionSixteenths: 0, quantity: 1 }] },
      { ...base, inputData: [{ wholeInches: "abc", fractionSixteenths: 0, quantity: 1 }] },
      { ...base, inputData: [{ wholeInches: 0, fractionSixteenths: 0, quantity: 1 }] },
      { ...base, inputData: [{ lengthInches: "abc", quantity: 1 }] },
      { ...base, inputData: [{ lengthInches: "0", quantity: 1 }] },
      { ...base, inputData: [{ lengthInches: "-5", quantity: 1 }] },
      { ...base, inputData: [{ lengthInches: "0.0000001", quantity: 1 }] },
      { ...base, inputData: [{ lengthInches: "1/0", quantity: 1 }] },
      { ...base, inputData: [{ lengthInches: "1e100", quantity: 1 }] },
      { ...base, inputData: [null] },
      { ...base, inputData: [42] },
      // Quantity errors:
      { ...base, inputData: [{ wholeInches: 24, quantity: 0 }] },
      { ...base, inputData: [{ wholeInches: 24, quantity: -2 }] },
      { ...base, inputData: [{ wholeInches: 24, quantity: 1.5 }] },
      { ...base, inputData: [{ wholeInches: 24, quantity: "1e5" }] },
      { ...base, inputData: [{ wholeInches: 24, quantity: true }] },
      { ...base, inputData: [{ wholeInches: 24, quantity: null }] },
      { ...base, inputData: [{ wholeInches: 24, quantity: 2001 }] },
      {
        ...base,
        inputData: [
          { wholeInches: 24, quantity: 1200 },
          { wholeInches: 20, quantity: 1200 },
        ],
      },
      // Precision LCM overflow across denominators (should be 400, not 500):
      {
        ...base,
        kerfInches: "0",
        inputData: [997, 991, 983, 977, 971, 967, 953].map((d, i) => ({ lengthInches: `1/${d}`, quantity: 1 })),
      },
    ];

    const before = h.db._raw("projects").length;
    for (let i = 0; i < cases.length; i++) {
      const res = await postOpt(cases[i]);
      assert.strictEqual(res.status, 400, `case ${i} expected 400, got ${res.status}: ${JSON.stringify(res.body)} input=${JSON.stringify(cases[i])}`);
      assert.ok(typeof res.body.error === "string" && res.body.error.length > 0);
      assert.ok(!res.body.error.includes("Invariant"), "never expose internal invariant crash");
    }
    assert.strictEqual(h.db._raw("projects").length, before, "no invalid project was saved");

    // Malformed JSON body -> 400 (not 500).
    const badJson = await request(h.app)
      .post("/optimize")
      .set("Authorization", `Bearer ${token}`)
      .type("application/json")
      .send('{"siteName": broken');
    assert.strictEqual(badJson.status, 400);

    // Oversized JSON body (> 256kb) -> 413.
    const huge = await request(h.app)
      .post("/optimize")
      .set("Authorization", `Bearer ${token}`)
      .send({ siteName: "x".repeat(300 * 1024), inputData: [{ wholeInches: 1, quantity: 1 }] });
    assert.strictEqual(huge.status, 413);
    assert.strictEqual(h.db._raw("projects").length, before);
  });

  test("legacy unit:'ft' input is converted exactly to inches and saved as normalized inch plan", async () => {
    const res = await postOpt({
      siteName: "Legacy Feet Input",
      unit: "ft",
      stockLength: 12,
      kerfInches: "1/8",
      inputData: [
        { length: 4, quantity: 2 },
        { length: 1.5, quantity: 2 },
      ],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.unit, "in");
    assert.strictEqual(res.body.stockLengthInches, 144);
    assertPlanConservation(res.body);
    const flatLengths = res.body.rods.flatMap((r) => r.piecesInches).sort((a, b) => a - b);
    assert.deepStrictEqual(flatLengths, [18, 18, 48, 48]);
  });

  test("unauthenticated requests to protected endpoints are rejected with 401", async () => {
    assert.strictEqual((await request(h.app).post("/optimize").send({})).status, 401);
    assert.strictEqual((await request(h.app).get("/projects")).status, 401);
    assert.strictEqual((await request(h.app).get("/projects/stats")).status, 401);
    assert.strictEqual((await request(h.app).get("/admin/stats")).status, 401);
    assert.strictEqual((await request(h.app).get("/health").then((r) => r.status)), 200);
  });
});

describe("Projects listing, search, ownership, stats units and admin endpoints", () => {
  test("ownership, search escaping, legacy feet projects and consistent stats in feet (no NaN / mixed-unit sums)", async () => {
    const h = makeHarness();
    const adminReg = await request(h.app).post("/auth/register").send({ name: "Admin1", email: "admin1@example.com", password: "password123" });
    const userReg = await request(h.app).post("/auth/register").send({ name: "User2", email: "user2@example.com", password: "password123" });
    const adminTok = adminReg.body.token;
    const user2Tok = userReg.body.token;
    const adminId = adminReg.body.user.id;
    const user2Id = userReg.body.user.id;

    // User 2 creates a new inch project with exact known total loss: stock 12 ft? Use stock 144", trim 24" -> endTrim loss = 2 ft per bar, 1 bar, 1 piece -> loss >= 24" (2 ft).
    const inchProj = await request(h.app)
      .post("/optimize")
      .set("Authorization", `Bearer ${user2Tok}`)
      .send({
        siteName: "Inch Job Alpha",
        stockLengthInches: "144",
        kerfInches: "0",
        endTrimInches: "24",
        inputData: [{ lengthInches: "120", quantity: 1 }],
      });
    assert.strictEqual(inchProj.status, 200);
    assert.strictEqual(inchProj.body.totalRods, 1);
    assert.strictEqual(inchProj.body.totalLossInches, 24); // 2 feet of loss

    // Seed legacy decimal-feet projects (unit omitted or "ft", totalWaste string in feet, wastePercentage string).
    const legacyId = new ObjectId();
    await h.db.seed("projects", [
      {
        _id: legacyId,
        userId: user2Id,
        userName: "User2",
        siteName: "Legacy Site (North)",
        unit: "ft",
        stockLength: 12,
        totalRods: 2,
        totalWaste: "3.5",
        wastePercentage: "12.50",
        rods: [{ rodNumber: 1, pieces: ["8"], waste: "3.5" }],
        createdAt: new Date("2025-01-01T00:00:00Z"),
      },
      {
        userId: user2Id,
        userName: "User2",
        siteName: "Legacy Weird NaN Guard",
        unit: "ft",
        totalWaste: "not-a-number",
        wastePercentage: undefined,
        rods: [{ rodNumber: 1, pieces: ["6"], waste: "abc" }],
        createdAt: new Date("2025-01-02T00:00:00Z"),
      },
      {
        userId: adminId,
        userName: "Admin1",
        siteName: "Admin Private Project",
        unit: "in",
        stockLengthInches: 144,
        totalLossInches: 12,
        rods: [],
        createdAt: new Date("2025-01-03T00:00:00Z"),
      },
    ]);

    // List only own projects.
    const u2Projects = await request(h.app).get("/projects").set("Authorization", `Bearer ${user2Tok}`);
    assert.strictEqual(u2Projects.status, 200);
    assert.strictEqual(u2Projects.body.length, 3);
    assert.ok(u2Projects.body.every((p) => p.userId === user2Id));

    // Ownership enforcement on GET /projects/:id.
    assert.strictEqual((await request(h.app).get(`/projects/${legacyId}`).set("Authorization", `Bearer ${user2Tok}`)).status, 200);
    assert.strictEqual((await request(h.app).get(`/projects/${inchProj.body._id}`).set("Authorization", `Bearer ${adminTok}`)).status, 200);
    const adminOwn = await request(h.app).get("/projects").set("Authorization", `Bearer ${adminTok}`);
    const adminProjId = adminOwn.body[0]._id;
    assert.strictEqual((await request(h.app).get(`/projects/${adminProjId}`).set("Authorization", `Bearer ${user2Tok}`)).status, 403);
    assert.strictEqual((await request(h.app).get("/projects/not-an-id").set("Authorization", `Bearer ${user2Tok}`)).status, 400);
    assert.strictEqual((await request(h.app).get(`/projects/${new ObjectId().toHexString()}`).set("Authorization", `Bearer ${user2Tok}`)).status, 404);

    // Search regex escaping: q = "(North)" must match literal parentheses, not regex group.
    const searchLiteral = await request(h.app).get("/projects/search").query({ q: "(North)" }).set("Authorization", `Bearer ${user2Tok}`);
    assert.strictEqual(searchLiteral.status, 200);
    assert.strictEqual(searchLiteral.body.length, 1);
    assert.strictEqual(searchLiteral.body[0].siteName, "Legacy Site (North)");
    const searchAllOwn = await request(h.app).get("/projects/search").query({ q: "" }).set("Authorization", `Bearer ${user2Tok}`);
    assert.strictEqual(searchAllOwn.body.length, 3);

    // User stats: 24 inches (2 ft) + legacy 3.5 ft = 5.50 ft; NaN string ignored, never NaN.
    const u2Stats = await request(h.app).get("/projects/stats").set("Authorization", `Bearer ${user2Tok}`);
    assert.strictEqual(u2Stats.status, 200);
    assert.strictEqual(u2Stats.body.count, 3);
    assert.strictEqual(u2Stats.body.totalWaste, "5.50");
    assert.strictEqual(u2Stats.body.totalWasteUnit, "ft");
    assert.ok(Number.isFinite(Number(u2Stats.body.totalWaste)));

    // Admin stats: sums all users' projects in consistent feet units (5.5 ft + 12 inches [1 ft] = 6.50 ft).
    const adminStats = await request(h.app).get("/admin/stats").set("Authorization", `Bearer ${adminTok}`);
    assert.strictEqual(adminStats.status, 200);
    assert.strictEqual(adminStats.body.userCount, 2);
    assert.strictEqual(adminStats.body.projectCount, 4);
    assert.strictEqual(adminStats.body.totalWaste, "6.50");
    assert.ok(Number.isFinite(Number(adminStats.body.totalWaste)));

    // Admin user list omits passwords.
    const usersList = await request(h.app).get("/admin/users").set("Authorization", `Bearer ${adminTok}`);
    assert.strictEqual(usersList.status, 200);
    assert.strictEqual(usersList.body.length, 2);
    assert.ok(usersList.body.every((u) => u.password === undefined));

    // Admin delete project: invalid id -> 400, valid id -> 200; non-admin cannot delete -> 403.
    assert.strictEqual((await request(h.app).delete(`/admin/projects/${legacyId}`).set("Authorization", `Bearer ${user2Tok}`)).status, 403);
    assert.strictEqual((await request(h.app).delete("/admin/projects/bad-id").set("Authorization", `Bearer ${adminTok}`)).status, 400);
    assert.strictEqual((await request(h.app).delete(`/admin/projects/${legacyId}`).set("Authorization", `Bearer ${adminTok}`)).status, 200);
    assert.strictEqual(await h.db.collection("projects").countDocuments({ _id: legacyId }), 0);

    // Non-admin PATCH role forbidden; invalid role/id -> 400 for admin.
    assert.strictEqual((await request(h.app).patch(`/admin/users/${user2Id}/role`).set("Authorization", `Bearer ${user2Tok}`).send({ role: "admin" })).status, 403);
    assert.strictEqual((await request(h.app).patch(`/admin/users/${user2Id}/role`).set("Authorization", `Bearer ${adminTok}`).send({ role: "superadmin" })).status, 400);
    assert.strictEqual((await request(h.app).patch("/admin/users/bad-id/role").set("Authorization", `Bearer ${adminTok}`).send({ role: "user" })).status, 400);
  });

  test("server starts without Google credentials and keeps password sign-in available", async () => {
    const { startServer } = require("../server");
    const names = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CALLBACK_URL"];
    const saved = names.map(name => process.env[name]);
    names.forEach(name => delete process.env[name]);
    let running;
    try {
      running = await startServer({db: new InMemoryDb(), jwtSecret: JWT_SECRET, nodeEnv:"test", port:0, disableRateLimit:true});
      const registered = await request(running.app).post("/auth/register").send({name:"Local User", email:"local@example.com", password:"password123"});
      assert.equal(registered.status, 200);
      const loggedIn = await request(running.app).post("/auth/login").send({email:"local@example.com", password:"password123"});
      assert.equal(loggedIn.status, 200);
      assert.equal((await request(running.app).get("/auth/google")).status, 503);
    } finally {
      if (running) await new Promise(resolve => running.server.close(resolve));
      names.forEach((name, i) => saved[i] === undefined ? delete process.env[name] : process.env[name] = saved[i]);
    }
  });

  test("startServer starts real HTTP listener with injected DB and closes cleanly; createApp never touches network at require time", async () => {
    const { startServer, createApp: createAppFn } = require("../server");
    assert.strictEqual(typeof createAppFn, "function");
    const db = new InMemoryDb();
    const running = await startServer({
      db,
      port: 0,
      jwtSecret: JWT_SECRET,
      googleClientId: "test-client",
      googleClientSecret: "test-secret",
      googleCallbackUrl: "http://localhost:5000/auth/google/callback",
      clientUrl: "http://localhost:3000",
      disableRateLimit: true,
    });
    try {
      assert.ok(running.port > 0);
      const res = await fetch(`http://127.0.0.1:${running.port}/health`);
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(await res.json(), { status: "ok" });
    } finally {
      await running.close();
    }
  });
});
