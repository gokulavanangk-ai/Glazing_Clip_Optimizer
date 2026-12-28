/**
 * Headless Chrome end-to-end smoke verification (no external network, no real MongoDB/Google).
 *
 * Prerequisites:
 *   - Node.js 22+ (uses global fetch and global WebSocket).
 *   - `frontend/build` built with default API origin (http://localhost:5000), e.g.:
 *       cd frontend && npm run build
 *     If the bundle was built with a custom REACT_APP_API_URL, set SMOKE_API_PORT to its port.
 *   - Chrome or Chromium installed (override path with CHROME_PATH env var).
 *   - Local ports 5000 (or SMOKE_API_PORT) free.
 *
 * Run from repository root:
 *   node scripts/smoke-e2e.js
 *
 * Uses createApp with the strict InMemoryDb test double and dummy test secrets. Never reads
 * backend/.env values for connections and never calls real Google endpoints.
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const crypto = require("crypto");
const { spawn, execSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const BACKEND_DIR = path.join(ROOT, "backend");
const express = require(path.join(BACKEND_DIR, "node_modules", "express"));
const { createApp } = require(path.join(BACKEND_DIR, "server"));
const { InMemoryDb } = require(path.join(BACKEND_DIR, "test", "helpers", "inMemoryDb"));

function resolveChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates = process.platform === "win32"
    ? [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      ]
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Chrome not found. Set CHROME_PATH to a Chrome/Chromium executable.");
}

const CHROME_EXE = resolveChromeExecutable();
const BUILD_DIR = path.join(ROOT, "frontend", "build");
const TMP_ROOT = os.tmpdir();
const apiPort = Number(process.env.SMOKE_API_PORT || 5000);

function sha256b64url(str) {
  return crypto.createHash("sha256").update(str).digest("base64url");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

async function startStaticSpaServer() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const pathname = decodeURIComponent(url.pathname);
      const candidate = path.resolve(BUILD_DIR, "." + pathname);
      if (!candidate.startsWith(path.resolve(BUILD_DIR))) {
        res.writeHead(403);
        return res.end("Forbidden");
      }
      let filePath = candidate;
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        filePath = path.join(BUILD_DIR, "index.html");
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(filePath).pipe(res);
    } catch {
      res.writeHead(500);
      res.end("Error");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, () => resolve());
  });
  return { server, port: server.address().port, origin: `http://localhost:${server.address().port}` };
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`CDP error: ${msg.error.message}`));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners.get(msg.method) || []) {
        Promise.resolve().then(() => fn(msg.params)).catch(() => {});
      }
    }
  });
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    },
    close() {
      try { ws.close(); } catch { /* ignore */ }
    },
  };
}

async function main() {
  if (!Number.isInteger(apiPort) || apiPort <= 0 || apiPort > 65535) {
    throw new Error(`Invalid SMOKE_API_PORT: ${process.env.SMOKE_API_PORT}`);
  }
  if (!fs.existsSync(path.join(BUILD_DIR, "index.html"))) {
    throw new Error("frontend/build/index.html not found. Run `cd frontend && npm run build` first.");
  }

  const results = [];
  const record = (name, detail) => {
    results.push({ name, ok: true, detail });
    console.log(`PASS ${name}: ${detail}`);
  };

  const staticSrv = await startStaticSpaServer();
  const webOrigin = staticSrv.origin;
  const apiOrigin = `http://localhost:${apiPort}`;

  const db = new InMemoryDb();
  const app = createApp({
    db,
    jwtSecret: "smoke-only-dummy-jwt-secret-key-32chars",
    googleClientId: "smoke-dummy-client.apps.googleusercontent.com",
    googleClientSecret: "smoke-dummy-secret-not-real",
    googleCallbackUrl: `${apiOrigin}/auth/google/callback`,
    clientUrl: webOrigin,
    nodeEnv: "test",
    disableRateLimit: true,
  });

  const fakeGrants = new Map();
  const fakeTokens = new Map();
  const googleTokenRequests = [];
  const stats = { fakeAuthorizeHits: 0, tokenVerifierChecks: 0 };

  const outer = express();
  outer.get("/__fake-google-authorize", (req, res) => {
    stats.fakeAuthorizeHits += 1;
    const { redirect_uri, state, code_challenge, code_challenge_method } = req.query || {};
    if (
      typeof redirect_uri !== "string" ||
      !redirect_uri.startsWith(`${apiOrigin}/auth/google/callback`) ||
      code_challenge_method !== "S256" ||
      typeof code_challenge !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(code_challenge) ||
      typeof state !== "string"
    ) {
      return res.status(400).send("Fake Google rejected invalid authorization request");
    }
    const googleCode = crypto.randomBytes(18).toString("base64url");
    fakeGrants.set(googleCode, { codeChallenge: code_challenge, redirectUri: redirect_uri });
    return res.redirect(`${redirect_uri}?code=${encodeURIComponent(googleCode)}&state=${encodeURIComponent(state)}`);
  });
  outer.use(app);

  const strategy = app.locals.googleStrategy;
  strategy._oauth2._authorizeUrl = `${apiOrigin}/__fake-google-authorize`;
  strategy._oauth2.getOAuthAccessToken = function (code, params, cb) {
    const grant = fakeGrants.get(code);
    const verifier = params && params.code_verifier;
    const verifierOk = typeof verifier === "string" && verifier.length >= 43 && sha256b64url(verifier) === (grant && grant.codeChallenge);
    googleTokenRequests.push({ hasCode: Boolean(grant), verifierLength: verifier ? verifier.length : 0, verifierOk });
    if (!grant || !verifierOk || params.redirect_uri !== grant.redirectUri) {
      return cb({ message: "invalid_grant", code: 400 }, null, null, null);
    }
    fakeGrants.delete(code);
    stats.tokenVerifierChecks += 1;
    const accessToken = crypto.randomBytes(18).toString("base64url");
    fakeTokens.set(accessToken, {
      id: "google-smoke-sub-001",
      displayName: "Smoke Google User",
      emails: [{ value: "smoke.google@example.test", verified: true }],
      photos: [],
    });
    return cb(null, accessToken, null, { expires_in: 3600 });
  };
  strategy.userProfile = function (accessToken, cb) {
    const profile = fakeTokens.get(accessToken);
    if (!profile) return cb(new Error("Unknown fake token"));
    return cb(null, profile);
  };

  const apiServer = await new Promise((resolve, reject) => {
    const s = outer.listen(apiPort, () => resolve(s));
    s.once("error", reject);
  });

  assert(apiServer.address().port === apiPort, `API listening on expected port ${apiPort}`);

  const userDataDir = fs.mkdtempSync(path.join(TMP_ROOT, "gco-chrome-smoke-"));
  const chromeArgs = [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--no-proxy-server",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--metrics-recording-only",
    "--mute-audio",
    `--user-data-dir=${userDataDir}`,
    "--remote-debugging-port=0",
    "about:blank",
  ];
  const chrome = spawn(CHROME_EXE, chromeArgs, { stdio: "ignore", windowsHide: true });
  const chromePid = chrome.pid;

  let cdp = null;
  const cleanup = async () => {
    if (cdp) cdp.close();
    try {
      if (process.platform === "win32") execSync(`taskkill /PID ${chromePid} /T /F`, { stdio: "ignore" });
      else chrome.kill("SIGKILL");
    } catch { /* ignore */ }
    try { apiServer.close(); } catch { /* ignore */ }
    try { staticSrv.server.close(); } catch { /* ignore */ }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };

  try {
    let pageWsUrl = null;
    for (let i = 0; i < 100 && !pageWsUrl; i++) {
      const portFile = path.join(userDataDir, "DevToolsActivePort");
      if (fs.existsSync(portFile)) {
        const txt = fs.readFileSync(portFile, "utf8").split(/\r?\n/);
        const port = Number(txt[0]);
        if (Number.isInteger(port) && port > 0) {
          try {
            const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
            const page = list.find((t) => t.type === "page");
            if (page) pageWsUrl = page.webSocketDebuggerUrl;
          } catch { /* retry */ }
        }
      }
      if (!pageWsUrl) await sleep(100);
    }
    assert(pageWsUrl, "Connected to Chrome DevTools page target");

    cdp = await connectCdp(pageWsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });

    const pageErrors = [];
    const consoleErrors = [];
    const externalBlocked = [];
    const allRequestUrls = [];
    const navigatedUrls = [];

    cdp.on("Fetch.requestPaused", (p) => {
      const u = (p.request && p.request.url) || "";
      allRequestUrls.push(u);
      let isLocal = false;
      try {
        const parsed = new URL(u);
        isLocal = ["http:", "https:"].includes(parsed.protocol)
          ? (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
          : ["data:", "blob:", "about:"].includes(parsed.protocol);
      } catch { isLocal = false; }
      if (isLocal) {
        cdp.send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {});
      } else {
        externalBlocked.push(u);
        cdp.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }).catch(() => {});
      }
    });

    cdp.on("Runtime.exceptionThrown", (p) => {
      pageErrors.push(p.exceptionDetails && p.exceptionDetails.exception
        ? String(p.exceptionDetails.exception.description || p.exceptionDetails.exception.value || "exception")
        : String(p.exceptionDetails && p.exceptionDetails.text));
    });
    cdp.on("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") {
        const text = (p.args || []).map((a) => String(a.value || a.description || "")).join(" ");
        consoleErrors.push(text);
      }
    });
    cdp.on("Page.frameNavigated", (p) => {
      if (p.frame && !p.frame.parentId) navigatedUrls.push(p.frame.url);
    });

    await cdp.send("Runtime.addBinding", { name: "__smokeCapturePkce" });
    const capturedVerifiers = [];
    cdp.on("Runtime.bindingCalled", (p) => {
      if (p.name === "__smokeCapturePkce") capturedVerifiers.push(p.payload);
    });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        (function() {
          try {
            const origSetItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function(k, v) {
              if (k === 'gco_pkce_verifier' && typeof window.__smokeCapturePkce === 'function') {
                window.__smokeCapturePkce(String(v));
              }
              return origSetItem.apply(this, arguments);
            };
          } catch (e) {}
        })();
      `,
    });

    const evaluate = async (expr) => {
      const r = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) {
        throw new Error("Page evaluate exception: " + JSON.stringify(r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value) || r.exceptionDetails.text));
      }
      return r.result.value;
    };

    const waitFor = async (expr, timeoutMs = 20000, label = expr) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        try {
          const v = await evaluate(expr);
          if (v) return v;
        } catch { /* retry */ }
        await sleep(100);
      }
      throw new Error("Timeout waiting for: " + label);
    };

    const navigate = async (url) => {
      await cdp.send("Page.navigate", { url });
      await waitFor("document.readyState === 'complete'", 15000, "readyState complete for " + url);
    };

    const checkLayouts = async (page) => {
      for (const width of [320, 375, 390, 768, 1280]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 850, deviceScaleFactor: 1, mobile: false });
        await sleep(100);
        const layout = await evaluate(`(function() {
          window.scrollTo(0, 0);
          const nav = document.querySelector('.gco-nav');
          const main = document.querySelector('main.gco-page');
          const heading = main && main.querySelector('h1');
          return { width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
            navBottom: nav.getBoundingClientRect().bottom, headingTop: heading && heading.getBoundingClientRect().top,
            inputWidths: Array.from(document.querySelectorAll('.measure-table .gco-input')).map(e => Math.round(e.getBoundingClientRect().width)) };
        })()`);
        assert(layout.scroll <= layout.width + 1, `${page} at ${width}px has horizontal overflow: ${JSON.stringify(layout)}`);
        assert(layout.headingTop !== null && layout.headingTop >= layout.navBottom, `${page} heading overlaps navigation at ${width}px`);
        if (page === "optimizer") assert(layout.inputWidths.every(w => w >= 44), `measurement inputs too narrow at ${width}px: ${layout.inputWidths}`);
        if (width <= 768) {
          await evaluate("document.querySelector('.mobile-toggle').click(); true");
          await sleep(100);
          const expanded = await evaluate(`(function() {
            const toggle = document.querySelector('.mobile-toggle');
            const nav = document.querySelector('.gco-nav');
            const main = document.querySelector('main.gco-page');
            const r = { navBottom: nav.getBoundingClientRect().bottom, headingTop: main.querySelector('h1').getBoundingClientRect().top, scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth, expanded: toggle.getAttribute('aria-expanded') };
            return r;
          })()`);
          assert(expanded.expanded === 'true' && expanded.headingTop >= expanded.navBottom && expanded.scroll <= expanded.width + 1, `${page} expanded navigation at ${width}px: ${JSON.stringify(expanded)}`);
          await evaluate("document.querySelector('.mobile-toggle').click(); true");
          await sleep(100);
        }
      }
      await cdp.send("Emulation.clearDeviceMetricsOverride");
      record(`${page} responsive layout`, "320, 375, 390, 768 and 1280px: no page overflow or navigation overlap");
    };

    const setValueJs = (selectorExpr, value) => `
      (function() {
        const el = ${selectorExpr};
        if (!el) return false;
        const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(String(value))});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()
    `;

    const clickTextJs = (text, tag = "button") => `
      (function() {
        const els = Array.from(document.querySelectorAll(${JSON.stringify(tag)}));
        const el = els.find(e => e.textContent.replace(/\\s+/g, ' ').trim().includes(${JSON.stringify(text)}));
        if (!el) return false;
        el.click();
        return true;
      })()
    `;

    await navigate(`${webOrigin}/`);
    await waitFor("location.pathname === '/login' && document.body.innerText.includes('Welcome back')", 15000, "redirect to /login");

    const reg = await fetch(`${apiOrigin}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Smoke Admin", email: "smoke.admin@example.test", password: "smoke-pass-123" }),
    });
    assert(reg.status === 200, `seed register status ${reg.status}`);
    const regJson = await reg.json();
    const seedToken = regJson.token;

    await evaluate(setValueJs("document.getElementById('login-email')", "smoke.admin@example.test"));
    await evaluate(setValueJs("document.getElementById('login-password')", "smoke-pass-123"));
    assert(await evaluate(clickTextJs("Sign In →")), "clicked Sign In button");
    await waitFor("document.querySelector('h1') && document.querySelector('h1').innerText.includes('Optimizer')", 15000, "optimizer loaded after login");
    record("Password login UI flow", "form login stores JWT and renders Optimizer");
    await checkLayouts("optimizer");

    await evaluate(setValueJs("document.getElementById('site-name')", "Smoke Lobby"));
    await evaluate(setValueJs("document.getElementById('stock-length')", "144"));
    await evaluate(setValueJs("document.getElementById('kerf-select')", "1/8"));
    await evaluate(setValueJs("document.getElementById('end-trim')", "1/2"));
    await evaluate(setValueJs("document.getElementById('reusable-offcut')", "40"));
    await evaluate("document.getElementById('allow-narrow-tail').click(); true");
    await evaluate(setValueJs("document.querySelector('[aria-label=\"Whole inches row 1\"]')", "143"));
    await evaluate(setValueJs("document.querySelector('[aria-label=\"Fraction inches row 1\"]')", "7"));
    await evaluate(setValueJs("document.querySelector('[aria-label=\"Quantity row 1\"]')", "1"));
    assert(await evaluate(clickTextJs("+ Add Row")), "add row 2");
    await sleep(50);
    assert(await evaluate(clickTextJs("+ Add Row")), "add row 3");
    await waitFor("document.querySelectorAll('[aria-label^=\"Whole inches row\"]').length === 3", 5000, "3 measurement rows");
    await evaluate(setValueJs("document.querySelector('[aria-label=\"Whole inches row 2\"]')", "100"));
    await evaluate(setValueJs("document.querySelector('[aria-label=\"Quantity row 2\"]')", "2"));
    await evaluate(setValueJs("document.querySelector('[aria-label=\"Whole inches row 3\"]')", "30"));
    await evaluate(setValueJs("document.querySelector('[aria-label=\"Quantity row 3\"]')", "4"));

    assert(await evaluate(clickTextJs("Preview Plan")), "clicked Preview Plan");
    await waitFor("document.body.innerText.includes('Preview Results (Not Saved)')", 15000, "preview results shown");
    await checkLayouts("optimizer");
    const previewCheck = await evaluate(`(function() {
      const t = document.body.textContent;
      return {
        hasConservation: t.includes('Stock conservation:'),
        hasEquation: t.includes('463 7/16\\" + kerf 13/16\\" + trim 2\\" + offcut 109 3/4\\" = 4 × 144\\"'),
        hasProven: t.includes('Proven optimal'),
        hasNoNaN: !t.includes('NaN')
      };
    })()`);
    assert(previewCheck.hasConservation && previewCheck.hasEquation && previewCheck.hasProven && previewCheck.hasNoNaN,
      "preview conservation/provenance/no-NaN: " + JSON.stringify(previewCheck));

    const afterPreviewList = await (await fetch(`${apiOrigin}/projects`, { headers: { Authorization: `Bearer ${seedToken}` } })).json();
    assert(Array.isArray(afterPreviewList) && afterPreviewList.length === 0, "preview did not save project to DB");
    record("Optimizer Preview (no DB write)", "exact conservation, partial-kerf/trim/offcut labels and Proven optimal badge rendered; DB still 0 projects");

    assert(await evaluate(clickTextJs("Calculate & Save")), "clicked Calculate & Save");
    await waitFor("Array.from(document.querySelectorAll('a')).some(a => a.getAttribute('href') && a.getAttribute('href').startsWith('/blueprint/'))", 15000, "blueprint link after save");
    const savedList = await (await fetch(`${apiOrigin}/projects`, { headers: { Authorization: `Bearer ${seedToken}` } })).json();
    assert(savedList.length === 1, `project saved once (got ${savedList.length})`);

    await evaluate(`(function() {
      const a = Array.from(document.querySelectorAll('a')).find(a => a.getAttribute('href') && a.getAttribute('href').startsWith('/blueprint/'));
      a.click(); return true;
    })()`);
    await waitFor("document.querySelectorAll('.blueprint-row').length === 4", 15000, "4 blueprint bars rendered");
    await checkLayouts("blueprint");

    const bpCheck = await evaluate(`(function() {
      const rows = Array.from(document.querySelectorAll('.blueprint-row'));
      const sums = rows.map(r => Array.from(r.querySelectorAll('.blueprint-bar-wrap .blueprint-segment')).reduce((a, el) => a + parseFloat(el.style.width), 0));
      const pxDevs = rows.map(r => {
        const wrap = r.querySelector('.blueprint-bar-wrap');
        const wrapW = wrap.clientWidth;
        const segPx = Array.from(r.querySelectorAll('.blueprint-bar-wrap .blueprint-segment')).reduce((a, el) => a + el.getBoundingClientRect().width, 0);
        return Math.abs(segPx - wrapW);
      });
      const q = (s) => document.querySelectorAll(s).length;
      return {
        sums,
        pxMaxDev: Math.max(...pxDevs),
        maxDev: Math.max(...sums.map(s => Math.abs(s - 100))),
        trims: q('.blueprint-segment[data-kind="trim"]'),
        kerfs: q('.blueprint-segment[data-kind="kerf"]'),
        pieces: q('.blueprint-segment[data-kind="piece"]'),
        reusable: q('.blueprint-segment[data-kind="offcut"].reusable-seg'),
        scrap: q('.blueprint-segment[data-kind="offcut"].waste-seg'),
        hasSummary: document.body.textContent.includes('Bar stock conservation:') && document.body.textContent.includes('Offcut split:'),
        hasLegend: document.body.innerText.includes('Saw kerf') && document.body.innerText.includes('Non-reusable offcut / scrap')
      };
    })()`);
    assert(bpCheck.maxDev < 0.01, "segment CSSOM width sums ≈ 100% on all bars: " + JSON.stringify(bpCheck.sums));
    assert(bpCheck.pxMaxDev < 0.5, "rendered pixel widths conserve bar content width within 0.5px: maxDev=" + bpCheck.pxMaxDev);
    assert(bpCheck.trims === 4 && bpCheck.kerfs >= 7 && bpCheck.pieces >= 7 && bpCheck.reusable === 2 && bpCheck.scrap === 1, "expected segment kinds present");
    assert(bpCheck.hasSummary && bpCheck.hasLegend, "summary and legend present");
    record("Blueprint segment conservation", `4 bars, width sums=${bpCheck.sums.map(s => s.toFixed(6)).join(", ")}%, kinds trim=${bpCheck.trims} kerf=${bpCheck.kerfs} piece=${bpCheck.pieces} reusable=${bpCheck.reusable} scrap=${bpCheck.scrap}`);

    await cdp.send("Emulation.setEmulatedMedia", { media: "print" });
    await sleep(150);
    const printCheck = await evaluate(`(function() {
      const navDisplay = getComputedStyle(document.querySelector('.gco-nav')).display;
      const printOnlyDisplay = getComputedStyle(document.querySelector('.print-only')).display;
      const summary = document.querySelector('.blueprint-summary');
      const summaryVisible = summary && getComputedStyle(summary).display !== 'none' && summary.getBoundingClientRect().height > 0;
      const trimBg = getComputedStyle(document.querySelector('.blueprint-segment.trim-seg')).backgroundImage;
      const kerfBg = getComputedStyle(document.querySelector('.blueprint-segment.kerf-seg')).backgroundImage;
      return { navDisplay, printOnlyDisplay, summaryVisible, trimBg, kerfBg };
    })()`);
    assert(printCheck.navDisplay === "none" && printCheck.printOnlyDisplay === "block" && printCheck.summaryVisible, "print media hides nav, shows print-only header & summary: " + JSON.stringify(printCheck));
    assert(/gradient/.test(printCheck.trimBg) && /gradient/.test(printCheck.kerfBg), "trim and kerf segments keep striped patterns in print");
    await cdp.send("Emulation.setEmulatedMedia", { media: "screen" });
    record("Print stylesheet & print view", "nav hidden, summary & legend preserved, hatch patterns for kerf/trim retained under Emulation.setEmulatedMedia(print)");

    await evaluate("window.__printCalled = false; window.print = () => { window.__printCalled = true; }; true");
    assert(await evaluate(clickTextJs("Print")), "clicked Print button");
    await waitFor("window.__printCalled === true", 5000, "window.print invoked");
    record("Print button handler", "invokes window.print()");

    await evaluate("document.querySelector('a[href=\"/history\"]').click(); true");
    await waitFor("document.querySelector('main.gco-page h1') && location.pathname === '/history'", 10000, "history page").catch(async (error) => {
      throw new Error(`${error.message}; page=${JSON.stringify(await evaluate("({url:location.href,text:document.body.innerText.slice(0,500)})"))}; errors=${pageErrors.join(' | ')}`);
    });
    await checkLayouts("history");

    const browserToken = await evaluate("localStorage.getItem('gco_token')");
    assert(typeof browserToken === "string" && browserToken.length > 20, "JWT present before logout");
    const meBefore = await fetch(`${apiOrigin}/auth/me`, { headers: { Authorization: `Bearer ${browserToken}` } });
    assert(meBefore.status === 200, `JWT valid before logout (${meBefore.status})`);

    await evaluate("document.querySelector('.nav-avatar-btn').click(); true");
    await waitFor("!!Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Sign Out'))", 5000, "logout menu item visible");
    await evaluate(clickTextJs("Sign Out"));
    await waitFor("location.pathname === '/login' && !localStorage.getItem('gco_token')", 10000, "logged out locally to /login");

    let revokedStatus = 0;
    for (let i = 0; i < 30; i++) {
      const meAfter = await fetch(`${apiOrigin}/auth/me`, { headers: { Authorization: `Bearer ${browserToken}` } });
      revokedStatus = meAfter.status;
      if (revokedStatus === 401) break;
      await sleep(100);
    }
    assert(revokedStatus === 401, `old JWT rejected with 401 after logout (got ${revokedStatus})`);
    record("Server-side logout revocation", "old Bearer JWT returns 401 after logout; localStorage cleared and redirected to /login");

    const preOAuthGoogleStats = stats.fakeAuthorizeHits;
    await navigate(`${webOrigin}/login`);
    await waitFor("!!document.querySelector('button') && Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('Continue with Google'))", 15000, "Google button rendered");
    const hasSubtle = await evaluate("!!(window.crypto && window.crypto.subtle && window.crypto.subtle.digest)");
    assert(hasSubtle, "Web Crypto subtle.digest available on localhost origin");

    assert(await evaluate(clickTextJs("Continue with Google")), "clicked Continue with Google");
    await waitFor("location.pathname === '/' && document.querySelector('h1') && document.querySelector('h1').innerText.includes('Optimizer')", 25000, "OAuth login lands on Optimizer /");

    const oauthResult = await evaluate(`(function() {
      const u = JSON.parse(localStorage.getItem('gco_user') || 'null');
      return {
        hasToken: !!localStorage.getItem('gco_token'),
        email: u && u.email,
        verifierLeft: sessionStorage.getItem('gco_pkce_verifier'),
        search: window.location.search,
        pathname: location.pathname,
        cookiePresent: document.cookie.includes('gco_oauth_state')
      };
    })()`);
    assert(oauthResult.hasToken && oauthResult.email === "smoke.google@example.test", "OAuth JWT stored for Google user: " + JSON.stringify(oauthResult));
    assert(oauthResult.verifierLeft === null, "PKCE verifier removed from sessionStorage after exchange");
    assert(oauthResult.search === "", "code stripped from browser URL via replaceState");
    assert(stats.fakeAuthorizeHits === preOAuthGoogleStats + 1, "local fake authorize endpoint hit exactly once");
    assert(googleTokenRequests.length === 1 && googleTokenRequests[0].verifierOk && googleTokenRequests[0].verifierLength >= 43, "server PKCE verifier matched S256 challenge at token endpoint");
    record("Google OAuth full browser round-trip", "PKCE verifier generated via Web Crypto, stored in sessionStorage, exchanged via POST body, state cookie validated, token endpoint S256 verified, redirected to / with clean URL");

    assert(capturedVerifiers.length === 1, "captured client verifier once");
    const clientVerifier = capturedVerifiers[0];
    assert(!allRequestUrls.some((u) => u.includes(clientVerifier)), "client PKCE verifier never appeared in ANY network request URL");
    assert(!navigatedUrls.some((u) => u.includes(clientVerifier)), "client PKCE verifier never appeared in any navigation URL");
    record("Client PKCE verifier URL hygiene", `checked ${allRequestUrls.length} network URLs and ${navigatedUrls.length} navigations — verifier absent from all URLs`);

    const cbUrl = navigatedUrls.filter((u) => u.includes(`${webOrigin}/oauth-success`)).slice(-1)[0];
    assert(cbUrl, "recorded oauth-success callback URL");
    const consumedCode = new URL(cbUrl).searchParams.get("code");
    assert(consumedCode, "captured one-time code from callback URL");
    const replayRes = await fetch(`${apiOrigin}/auth/oauth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: consumedCode, codeVerifier: clientVerifier }),
    });
    assert(replayRes.status === 401, `replay of consumed exchange code returns 401 (got ${replayRes.status})`);
    record("One-time code replay protection", "replaying the same exchange code after successful login returns HTTP 401");

    const noChallenge = await fetch(`${apiOrigin}/auth/google`, { redirect: "manual" });
    assert(noChallenge.status === 400, `GET /auth/google without challenge returns 400 (got ${noChallenge.status})`);
    record("Direct /auth/google without challenge", "returns HTTP 400 JSON instead of starting OAuth");

    assert(externalBlocked.length === 0, `zero external network requests attempted (blocked=${externalBlocked.length})`);
    assert(pageErrors.length === 0, `zero uncaught page JS exceptions (${pageErrors.length}): ${pageErrors.join(" | ")}`);
    const unexpectedConsole = consoleErrors.filter((c) => !/Failed to load resource/i.test(c));
    assert(unexpectedConsole.length === 0, `no unexpected console.error output: ${unexpectedConsole.join(" | ")}`);
    record("Network isolation & runtime health", `0 external requests attempted, 0 uncaught exceptions, ${allRequestUrls.length} requests all local`);

    console.log(`\nALL ${results.length} SMOKE GROUPS PASSED`);
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  console.error("SMOKE FAILED:", err && err.stack ? err.stack : String(err));
  process.exit(1);
});
