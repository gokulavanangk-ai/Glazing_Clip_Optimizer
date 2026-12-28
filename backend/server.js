require("dotenv").config({ quiet: true });

const express = require("express");
const crypto = require("crypto");
const { MongoClient, ObjectId } = require("mongodb");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const { Passport } = require("passport");
const { Strategy: GoogleStrategy } = require("passport-google-oauth20");

const {
  parseInchesToRational,
  fromWholeAndSixteenths,
  mulRationalByInt,
} = require("./lib/units");
const { optimizeCuttingPlan } = require("./lib/optimizer");

const OAUTH_STATE_COOKIE = "gco_oauth_state";
const DEFAULT_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_OAUTH_CODE_TTL_MS = 60 * 1000;
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const JWT_EXPIRES_IN = "7d";
const MAX_PIECE_COUNT_PER_REQUEST = 2000;
const MAX_INPUT_ROWS = 500;
const NIL_OBJECT_ID = new ObjectId("000000000000000000000000");

const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "https://glazing-clip-optimizer.vercel.app",
];

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function sha256Base64Url(value) {
  return crypto.createHash("sha256").update(value).digest("base64url");
}

function timingSafeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(sha256Hex(a), "hex");
  const bufB = Buffer.from(sha256Hex(b), "hex");
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    let val = part.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function stateCookie(value, maxAgeSeconds, isProd) {
  const parts = [
    `${OAUTH_STATE_COOKIE}=${value}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isProd) parts.push("Secure");
  return parts.join("; ");
}

function clearStateCookie(res, isProd) {
  res.append("Set-Cookie", stateCookie("", 0, isProd));
}

function toObjectId(value) {
  if (value instanceof ObjectId) return value;
  if (typeof value === "string" && ObjectId.isValid(value)) return new ObjectId(value);
  return null;
}

function userIdQuery(userId) {
  return { _id: toObjectId(userId) || NIL_OBJECT_ID };
}

function parseStrictInt(value, { min, max }) {
  let n = null;
  if (typeof value === "number") {
    if (Number.isSafeInteger(value)) n = value;
  } else if (typeof value === "string") {
    const t = value.trim();
    if (/^-?\d+$/.test(t)) {
      const parsed = Number(t);
      if (Number.isSafeInteger(parsed)) n = parsed;
    }
  }
  if (n === null || n < min || n > max) return null;
  return n;
}

function publicUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    avatar: user.avatar || null,
  };
}

function escapeRegex(text) {
  return String(text).replace(/[-[\]{}()*+?.,\\^$|#\s]/g, "\\$&");
}

function sumProjectsLossFeet(projects) {
  let totalWasteFeet = 0;
  for (const p of projects) {
    if (p.unit === "in") {
      const inches = Number(p.totalLossInches);
      if (Number.isFinite(inches) && inches >= 0) totalWasteFeet += inches / 12;
    } else {
      const val = Number(p.totalWaste);
      if (Number.isFinite(val) && val >= 0) totalWasteFeet += val;
    }
  }
  return totalWasteFeet;
}

function createApp(options = {}) {
  const jwtSecret = options.jwtSecret || process.env.JWT_SECRET || "";
  const googleClientId = options.googleClientId || process.env.GOOGLE_CLIENT_ID || "";
  const googleClientSecret = options.googleClientSecret || process.env.GOOGLE_CLIENT_SECRET || "";
  const googleCallbackUrl = options.googleCallbackUrl || process.env.GOOGLE_CALLBACK_URL || "";
  const clientUrl = options.clientUrl || process.env.CLIENT_URL || "http://localhost:3000";
  const nodeEnv = options.nodeEnv !== undefined ? options.nodeEnv : process.env.NODE_ENV || "development";
  const isProd = nodeEnv === "production";
  const clock = options.clock || (() => Date.now());
  const oauthStateTtlMs = options.oauthStateTtlMs ?? DEFAULT_OAUTH_STATE_TTL_MS;
  const oauthCodeTtlMs = options.oauthCodeTtlMs ?? DEFAULT_OAUTH_CODE_TTL_MS;
  const disableRateLimit = options.disableRateLimit === true;
  const strategyConfigured = Boolean(googleClientId && googleClientSecret && googleCallbackUrl);

  const app = express();
  app.set("trust proxy", 1);

  let mongoClientPromise = null;
  let mongoClientRef = null;
  const indexPromises = new WeakMap();

  function ensureIndexes(database) {
    if (!indexPromises.has(database)) {
      const p = (async () => {
        await database.collection("users").createIndex({ email: 1 }, { unique: true });
        await database.collection("users").createIndex({ googleId: 1 }, { unique: true, sparse: true });
        await database.collection("projects").createIndex({ userId: 1 });
        await database.collection("oauth_states").createIndex({ stateHash: 1 }, { unique: true });
        await database.collection("oauth_states").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
        await database.collection("oauth_codes").createIndex({ codeHash: 1 }, { unique: true });
        await database.collection("oauth_codes").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      })().catch((err) => {
        indexPromises.delete(database);
        throw err;
      });
      indexPromises.set(database, p);
    }
    return indexPromises.get(database);
  }

  async function resolveDb() {
    if (options.db) {
      await ensureIndexes(options.db);
      return options.db;
    }
    const mongoUrl = options.mongoUrl || process.env.MONGO_URL;
    if (!mongoUrl) throw new Error("Database not configured");
    if (!mongoClientPromise) {
      mongoClientPromise = MongoClient.connect(mongoUrl)
        .then(async (client) => {
          mongoClientRef = client;
          const database = client.db(options.dbName || "glassing_optimizer");
          await ensureIndexes(database);
          return database;
        })
        .catch((err) => {
          mongoClientPromise = null;
          throw err;
        });
    }
    return mongoClientPromise;
  }

  async function closeAppDb() {
    mongoClientPromise = null;
    if (mongoClientRef) {
      const client = mongoClientRef;
      mongoClientRef = null;
      await client.close().catch(() => {});
    }
  }

  app.use(helmet({ hsts: false }));
  const allowedOrigins = Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, clientUrl].filter(Boolean)));
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin)) return cb(null, origin);
        return cb(null, false);
      },
      credentials: false,
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    })
  );
  app.use(express.json({ limit: "256kb" }));

  const localPassport = new Passport();
  app.use(localPassport.initialize());

  const limiterOptions = {
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, please try again later." },
  };
  const authLimiter = rateLimit(limiterOptions);
  const passThrough = (req, res, next) => next();
  const maybeLimit = (limiter) => (disableRateLimit ? passThrough : limiter);

  async function authMiddleware(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const token = authHeader.slice(7).trim();
    let decoded;
    try {
      decoded = jwt.verify(token, jwtSecret);
    } catch {
      return res.status(401).json({ error: "Invalid token" });
    }
    if (!decoded || typeof decoded.userId !== "string" || !jwtSecret) {
      return res.status(401).json({ error: "Invalid token" });
    }

    let user;
    try {
      const database = await resolveDb();
      user = await database.collection("users").findOne(userIdQuery(decoded.userId), { projection: { password: 0 } });
    } catch (err) {
      console.error("Auth lookup error:", err && err.message);
      return res.status(500).json({ error: "Server Error" });
    }
    if (!user) return res.status(401).json({ error: "Invalid token" });

    const expectedVersion = Number(user.tokenVersion || 0);
    const tokenVersion = decoded.tokenVersion === undefined ? 0 : Number(decoded.tokenVersion);
    if (!Number.isFinite(tokenVersion) || tokenVersion !== expectedVersion) {
      return res.status(401).json({ error: "Session expired or revoked" });
    }

    req.user = {
      userId: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      tokenVersion: expectedVersion,
    };
    return next();
  }

  function adminMiddleware(req, res, next) {
    if (!req.user || req.user.role !== "admin") {
      return res.status(403).json({ error: "Forbidden: Admins only" });
    }
    return next();
  }

  app.post("/auth/register", maybeLimit(authLimiter), async (req, res) => {
    try {
      const body = req.body || {};
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const email = typeof body.email === "string" ? body.email.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!name || !email || !password) {
        return res.status(400).json({ error: "All fields required" });
      }
      if (name.length > 120) {
        return res.status(400).json({ error: "Name must be at most 120 characters" });
      }
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: "Valid email is required" });
      }
      if (password.length < 6 || password.length > 72) {
        return res.status(400).json({ error: "Password must be between 6 and 72 characters" });
      }
      if (!jwtSecret) {
        return res.status(500).json({ error: "Server Error" });
      }

      const database = await resolveDb();
      const hashedPassword = await bcrypt.hash(password, 10);
      const firstUserCheck = await database.collection("users").findOne({}, { projection: { _id: 1 } });
      const role = !firstUserCheck ? "admin" : "user";
      const now = new Date(clock());

      let result;
      try {
        result = await database.collection("users").insertOne({
          name,
          email,
          password: hashedPassword,
          role,
          tokenVersion: 0,
          createdAt: now,
        });
      } catch (insertErr) {
        if (insertErr && insertErr.code === 11000) {
          return res.status(409).json({ error: "Email already registered" });
        }
        throw insertErr;
      }

      const userId = result.insertedId.toString();
      const token = jwt.sign({ userId, name, email, role, tokenVersion: 0 }, jwtSecret, { expiresIn: JWT_EXPIRES_IN });
      res.set("Cache-Control", "no-store");
      return res.json({ token, user: { id: userId, name, email, role, avatar: null } });
    } catch (err) {
      console.error("Register error:", err && err.message);
      return res.status(500).json({ error: "Server Error" });
    }
  });

  app.post("/auth/login", maybeLimit(authLimiter), async (req, res) => {
    try {
      const body = req.body || {};
      const email = typeof body.email === "string" ? body.email.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!email || !password) {
        return res.status(400).json({ error: "Email and password required" });
      }
      if (!jwtSecret) return res.status(500).json({ error: "Server Error" });

      const database = await resolveDb();
      const user = await database.collection("users").findOne({ email });
      if (!user || typeof user.password !== "string" || !user.password) {
        return res.status(401).json({ error: "Invalid credentials" });
      }
      const valid = await bcrypt.compare(password, user.password);
      if (!valid) return res.status(401).json({ error: "Invalid credentials" });

      const tokenVersion = Number(user.tokenVersion || 0);
      const payload = {
        userId: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        tokenVersion,
      };
      const token = jwt.sign(payload, jwtSecret, { expiresIn: JWT_EXPIRES_IN });
      res.set("Cache-Control", "no-store");
      return res.json({ token, user: publicUser(user) });
    } catch (err) {
      console.error("Login error:", err && err.message);
      return res.status(500).json({ error: "Server Error" });
    }
  });

  app.get("/auth/me", authMiddleware, async (req, res) => {
    try {
      const database = await resolveDb();
      const user = await database.collection("users").findOne(userIdQuery(req.user.userId), { projection: { password: 0 } });
      if (!user) return res.status(404).json({ error: "User not found" });
      return res.json(user);
    } catch (err) {
      return res.status(500).json({ error: "Server Error" });
    }
  });

  app.post("/auth/logout", authMiddleware, async (req, res) => {
    try {
      const database = await resolveDb();
      await database.collection("users").updateOne(userIdQuery(req.user.userId), { $inc: { tokenVersion: 1 } });
      return res.json({ success: true });
    } catch (err) {
      console.error("Logout error:", err && err.message);
      return res.status(500).json({ error: "Server Error" });
    }
  });

  // ==========================
  // Google OAuth — session-bound state cookie + DB state + PKCE + PKCE-bound one-time code
  // ==========================
  const oauthStateStore = {
    // Arity 5 selects (req, verifier, state, meta, cb) in passport-oauth2.
    store: async function storeState(req, verifier, _state, _meta, cb) {
      try {
        const codeChallenge = req.oauthClientChallenge;
        if (typeof codeChallenge !== "string" || !BASE64URL_43.test(codeChallenge)) {
          return cb(new Error("Missing or invalid client PKCE code challenge"));
        }
        const stateToken = crypto.randomBytes(32).toString("base64url");
        const database = await resolveDb();
        await database.collection("oauth_states").insertOne({
          stateHash: sha256Hex(stateToken),
          codeChallenge,
          googleVerifier: typeof verifier === "string" ? verifier : "",
          expiresAt: new Date(clock() + oauthStateTtlMs),
          createdAt: new Date(clock()),
        });
        if (req.res) {
          req.res.append(
            "Set-Cookie",
            stateCookie(stateToken, Math.floor(oauthStateTtlMs / 1000), isProd)
          );
        }
        return cb(null, stateToken);
      } catch (err) {
        return cb(err);
      }
    },

    // Arity 3 selects (req, providedState, cb) in passport-oauth2.
    // Returning a string as `ok` sets params.code_verifier for the token request.
    verify: async function verifyState(req, providedState, cb) {
      try {
        if (typeof providedState !== "string" || !BASE64URL_43.test(providedState)) {
          return cb(null, false, { message: "Invalid authorization request state." });
        }
        const cookies = parseCookies(req.headers.cookie || "");
        const cookieToken = cookies[OAUTH_STATE_COOKIE];
        if (!cookieToken || !timingSafeEqualStrings(cookieToken, providedState)) {
          return cb(null, false, { message: "Missing or mismatched state cookie." });
        }
        const database = await resolveDb();
        const record = await database.collection("oauth_states").findOneAndDelete({
          stateHash: sha256Hex(providedState),
          expiresAt: { $gt: new Date(clock()) },
        });
        if (!record || typeof record.googleVerifier !== "string") {
          return cb(null, false, { message: "Invalid or expired authorization request state." });
        }
        req.oauthTransaction = { codeChallenge: record.codeChallenge };
        return cb(null, record.googleVerifier, providedState);
      } catch (err) {
        return cb(err);
      }
    },
  };

  const googleStrategy = new GoogleStrategy(
    {
      clientID: googleClientId || "unconfigured-client-id",
      clientSecret: googleClientSecret || "unconfigured-client-secret",
      callbackURL: googleCallbackUrl || "http://localhost:5000/auth/google/callback",
      scope: ["profile", "email"],
      pkce: true,
      state: true,
      store: oauthStateStore,
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        const database = await resolveDb();
        const googleId = profile.id;
        const email = profile.emails && profile.emails[0] ? profile.emails[0].value : null;
        const name = profile.displayName || (email ? email.split("@")[0] : "Google User");
        const avatar = profile.photos && profile.photos[0] ? profile.photos[0].value : null;

        if (!googleId || !email || profile.emails[0].verified !== true) {
          return done(new Error("Google profile did not include a verified email"));
        }

        let user = await database.collection("users").findOne({ googleId });

        if (!user && email) {
          user = await database.collection("users").findOne({ email });
          if (user) {
            // Email matching alone does not establish ownership of an existing account.
            return done(new Error("Existing account requires explicit authenticated linking"));
          }
        }

        if (!user) {
          const firstUserCheck = await database.collection("users").findOne({}, { projection: { _id: 1 } });
          const role = !firstUserCheck ? "admin" : "user";
          let result;
          try {
            result = await database.collection("users").insertOne({
              name,
              email,
              password: null,
              role,
              tokenVersion: 0,
              googleId,
              avatar,
              authProvider: "google",
              createdAt: new Date(clock()),
            });
          } catch (insertErr) {
            if (insertErr && insertErr.code === 11000) {
              return done(new Error("Account already exists"));
            }
            throw insertErr;
          }
          user = await database.collection("users").findOne({ _id: result.insertedId });
        } else if (avatar && !user.avatar) {
          await database.collection("users").updateOne({ _id: user._id }, { $set: { avatar } });
          user.avatar = avatar;
        }

        return done(null, user);
      } catch (err) {
        return done(err);
      }
    }
  );

  localPassport.use("google", googleStrategy);
  app.locals.googleStrategy = googleStrategy;
  app.locals.passport = localPassport;

  app.get("/auth/google", maybeLimit(authLimiter), (req, res, next) => {
    if (!strategyConfigured) {
      return res.status(503).json({ error: "Google OAuth is not configured on this server" });
    }
    const challenge = typeof req.query.challenge === "string" ? req.query.challenge : "";
    if (!BASE64URL_43.test(challenge)) {
      return res.status(400).json({ error: "A valid PKCE challenge is required. Start Google sign-in from the login page." });
    }
    req.oauthClientChallenge = challenge;
    return localPassport.authenticate("google", { session: false, scope: ["profile", "email"] })(req, res, next);
  });

  app.get("/auth/google/callback", (req, res, next) => {
    return localPassport.authenticate("google", { session: false }, (err, user) => {
      void (async () => {
        clearStateCookie(res, isProd);
        res.set("Cache-Control", "no-store");
        const failRedirect = () => res.redirect(`${clientUrl}/login?error=google_auth_failed`);

        if (err || !user || !req.oauthTransaction || typeof req.oauthTransaction.codeChallenge !== "string") {
          if (err) {
            console.error("OAuth callback auth error:", err.name || "Error");
          }
          return failRedirect();
        }

        try {
          const database = await resolveDb();
          const code = crypto.randomBytes(32).toString("base64url");
          const now = clock();
          await database.collection("oauth_codes").insertOne({
            codeHash: sha256Hex(code),
            userId: user._id.toString(),
            codeChallenge: req.oauthTransaction.codeChallenge,
            expiresAt: new Date(now + oauthCodeTtlMs),
            createdAt: new Date(now),
          });
          return res.redirect(`${clientUrl}/oauth-success?code=${encodeURIComponent(code)}`);
        } catch (dbErr) {
          console.error("OAuth callback storage error:", dbErr && dbErr.message);
          return failRedirect();
        }
      })().catch(next);
    })(req, res, next);
  });

  app.post("/auth/oauth/exchange", maybeLimit(authLimiter), async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const body = req.body || {};
      const code = typeof body.code === "string" ? body.code : "";
      const codeVerifier = typeof body.codeVerifier === "string" ? body.codeVerifier : "";
      if (!BASE64URL_43.test(code) || !BASE64URL_43.test(codeVerifier)) {
        return res.status(400).json({ error: "A valid code and codeVerifier are required" });
      }
      if (!jwtSecret) return res.status(500).json({ error: "Server Error" });

      const database = await resolveDb();
      const record = await database.collection("oauth_codes").findOneAndDelete({
        codeHash: sha256Hex(code),
        codeChallenge: sha256Base64Url(codeVerifier),
        expiresAt: { $gt: new Date(clock()) },
      });
      if (!record) {
        return res.status(401).json({ error: "Invalid or expired authorization code" });
      }

      const user = await database.collection("users").findOne(userIdQuery(record.userId), { projection: { password: 0 } });
      if (!user) {
        return res.status(401).json({ error: "Invalid or expired authorization code" });
      }

      const tokenVersion = Number(user.tokenVersion || 0);
      const payload = {
        userId: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        tokenVersion,
      };
      const token = jwt.sign(payload, jwtSecret, { expiresIn: JWT_EXPIRES_IN });
      return res.json({ token, user: publicUser(user) });
    } catch (err) {
      console.error("OAuth exchange error:", err && err.message);
      return res.status(500).json({ error: "Server Error" });
    }
  });

  // ==========================
  // OPTIMIZE ROUTE (Protected) — Exact rational arithmetic in inches
  // ==========================
  app.post("/optimize", authMiddleware, async (req, res) => {
    try {
      const body = req.body || {};
      const unit = body.unit === undefined ? "in" : body.unit;
      if (unit !== "in" && unit !== "ft") {
        return res.status(400).json({ error: 'unit must be "in" or "ft".' });
      }

      const cleanSiteName = typeof body.siteName === "string" ? body.siteName.trim() : "";
      const previewOnly = body.previewOnly === true;
      if (cleanSiteName.length > 200) {
        return res.status(400).json({ error: "Site name must be at most 200 characters." });
      }
      if (!cleanSiteName && !previewOnly) {
        return res.status(400).json({ error: "Site name is required." });
      }
      const inputData = body.inputData;
      if (!Array.isArray(inputData) || inputData.length === 0) {
        return res.status(400).json({ error: "At least one measurement row is required." });
      }
      if (inputData.length > MAX_INPUT_ROWS) {
        return res.status(400).json({ error: "Input exceeds maximum limit of 500 rows." });
      }

      const kerfRaw = body.kerfInches !== undefined ? body.kerfInches : 0;
      const trimRaw = body.endTrimInches !== undefined ? body.endTrimInches : 0;
      const reusableRaw = body.minReusableOffcutInches !== undefined ? body.minReusableOffcutInches : 0;

      let stockRat;
      let kerfRat;
      let trimRat;
      let reusableRat;
      try {
        if (unit === "in") {
          const stockRaw =
            body.stockLengthInches !== undefined
              ? body.stockLengthInches
              : body.stockLength !== undefined
                ? body.stockLength
                : 144;
          stockRat = parseInchesToRational(stockRaw);
        } else {
          const stockRaw = body.stockLength !== undefined ? body.stockLength : 12;
          const feetRat = parseInchesToRational(stockRaw);
          stockRat = feetRat ? mulRationalByInt(feetRat, 12) : null;
        }

        if (!stockRat || stockRat.n <= 0) {
          return res.status(400).json({ error: "Stock length must be a positive number." });
        }

        kerfRat = parseInchesToRational(kerfRaw);
        if (!kerfRat || kerfRat.n < 0) {
          return res.status(400).json({ error: "Saw kerf must be 0 or greater." });
        }

        trimRat = parseInchesToRational(trimRaw);
        if (!trimRat || trimRat.n < 0) {
          return res.status(400).json({ error: "End trim must be 0 or greater." });
        }

        reusableRat = parseInchesToRational(reusableRaw);
        if (!reusableRat || reusableRat.n < 0) {
          return res.status(400).json({ error: "Minimum reusable offcut must be 0 or greater." });
        }
      } catch (unitErr) {
        return res.status(400).json({ error: unitErr.message });
      }

      const rows = [];
      let totalPieceCount = 0;
      for (let i = 0; i < inputData.length; i++) {
        const rawItem = inputData[i];
        const item = rawItem && typeof rawItem === "object" && !Array.isArray(rawItem) ? rawItem : {};
        const rowNum = i + 1;

        const qtyNum = parseStrictInt(item.quantity, { min: 1, max: 2000 });
        if (qtyNum === null) {
          return res.status(400).json({
            error: `Row ${rowNum}: quantity must be a positive whole number.`,
          });
        }
        totalPieceCount += qtyNum;
        if (totalPieceCount > MAX_PIECE_COUNT_PER_REQUEST) {
          return res.status(400).json({
            error: "Total piece quantity exceeds maximum limit of 2,000 pieces.",
          });
        }

        try {
          let lenRat = null;
          if (item.wholeInches !== undefined || item.fractionSixteenths !== undefined) {
            lenRat = fromWholeAndSixteenths(item.wholeInches, item.fractionSixteenths);
            if (!lenRat) {
              return res.status(400).json({
                error: `Row ${rowNum}: whole inches and 1/16 fraction must be non-negative whole numbers.`,
              });
            }
          } else if (unit === "in") {
            const lenRaw = item.lengthInches !== undefined ? item.lengthInches : item.length;
            lenRat = parseInchesToRational(lenRaw);
          } else {
            const feetRat = parseInchesToRational(item.length);
            lenRat = feetRat ? mulRationalByInt(feetRat, 12) : null;
          }

          if (!lenRat || lenRat.n <= 0) {
            return res.status(400).json({
              error: `Row ${rowNum}: piece length must be greater than 0.`,
            });
          }

          rows.push({ rowNumber: rowNum, length: lenRat, quantity: qtyNum });
        } catch (rowErr) {
          return res.status(400).json({ error: `Row ${rowNum}: ${rowErr.message}` });
        }
      }

      let plan;
      try {
        if (body.allowNarrowTailCut !== undefined && typeof body.allowNarrowTailCut !== "boolean") {
          return res.status(400).json({ error: "allowNarrowTailCut must be a boolean." });
        }
        plan = optimizeCuttingPlan({
          stockLength: stockRat,
          kerf: kerfRat,
          endTrim: trimRat,
          minReusableOffcut: reusableRat,
          allowNarrowTailCut: body.allowNarrowTailCut === true,
          rows,
        });

      } catch (optErr) {
        return res.status(400).json({ error: optErr.message });
      }

      if (!plan || plan.totalRods <= 0 || !Number.isFinite(Number(plan.wastePercentage))) {
        return res.status(400).json({ error: "Could not generate a valid cutting plan." });
      }

      const responsePayload = {
        ...plan,
        siteName: cleanSiteName || "Preview",
        stockLength: plan.stockLengthInches,
        previewOnly,
      };

      if (previewOnly) {
        return res.json(responsePayload);
      }

      const database = await resolveDb();
      const insertResult = await database.collection("projects").insertOne({
        ...responsePayload,
        previewOnly: false,
        userId: req.user.userId,
        userName: req.user.name,
        createdAt: new Date(clock()),
      });

      return res.json({
        _id: insertResult.insertedId,
        ...responsePayload,
        previewOnly: false,
      });
    } catch (err) {
      console.error("Optimize error:", err && err.message);
      return res.status(500).json({ error: "Server Error" });
    }
  });

  // ==========================
  // GET PROJECTS (User's own)
  // ==========================
  app.get("/projects", authMiddleware, async (req, res) => {
    try {
      const database = await resolveDb();
      const projects = await database
        .collection("projects")
        .find({ userId: req.user.userId })
        .sort({ createdAt: -1 })
        .toArray();
      return res.json(projects);
    } catch {
      return res.status(500).json({ error: "Fetch error" });
    }
  });

  // ==========================
  // GET PROJECT STATS (User) — normalized to feet on the server
  // ==========================
  app.get("/projects/stats", authMiddleware, async (req, res) => {
    try {
      const database = await resolveDb();
      const projects = await database
        .collection("projects")
        .find({ userId: req.user.userId }, { projection: { totalWaste: 1, totalLossInches: 1, unit: 1 } })
        .toArray();
      const totalWasteFeet = sumProjectsLossFeet(projects);
      return res.json({
        count: projects.length,
        totalWaste: totalWasteFeet.toFixed(2),
        totalWasteUnit: "ft",
      });
    } catch (err) {
      console.error("Stats error:", err && err.message);
      return res.status(500).json({ error: "Stats error" });
    }
  });

  // ==========================
  // SEARCH PROJECTS by siteName (registered before /projects/:id)
  // ==========================
  app.get("/projects/search", authMiddleware, async (req, res) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q : "";
      const safeQuery = escapeRegex(q);
      const database = await resolveDb();
      const projects = await database
        .collection("projects")
        .find({
          userId: req.user.userId,
          siteName: { $regex: safeQuery, $options: "i" },
        })
        .sort({ createdAt: -1 })
        .toArray();
      return res.json(projects);
    } catch {
      return res.status(500).json({ error: "Search error" });
    }
  });

  app.get("/projects/:id", authMiddleware, async (req, res) => {
    try {
      const id = toObjectId(req.params.id);
      if (!id) return res.status(400).json({ error: "Invalid project ID" });
      const database = await resolveDb();
      const project = await database.collection("projects").findOne({ _id: id });
      if (!project) return res.status(404).json({ error: "Not found" });
      if (project.userId !== req.user.userId && req.user.role !== "admin") {
        return res.status(403).json({ error: "Forbidden" });
      }
      return res.json(project);
    } catch {
      return res.status(500).json({ error: "Server Error" });
    }
  });

  // ==========================
  // ADMIN ROUTES
  // ==========================
  app.get("/admin/users", authMiddleware, adminMiddleware, async (req, res) => {
    try {
      const database = await resolveDb();
      const users = await database
        .collection("users")
        .find({}, { projection: { password: 0 } })
        .sort({ createdAt: -1 })
        .toArray();
      return res.json(users);
    } catch {
      return res.status(500).json({ error: "Fetch error" });
    }
  });

  app.get("/admin/projects", authMiddleware, adminMiddleware, async (req, res) => {
    try {
      const database = await resolveDb();
      const projects = await database.collection("projects").find().sort({ createdAt: -1 }).toArray();
      return res.json(projects);
    } catch {
      return res.status(500).json({ error: "Fetch error" });
    }
  });

  app.delete("/admin/projects/:id", authMiddleware, adminMiddleware, async (req, res) => {
    try {
      const id = toObjectId(req.params.id);
      if (!id) return res.status(400).json({ error: "Invalid project ID" });
      const database = await resolveDb();
      await database.collection("projects").deleteOne({ _id: id });
      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: "Delete error" });
    }
  });

  app.patch("/admin/users/:id/role", authMiddleware, adminMiddleware, async (req, res) => {
    try {
      const id = toObjectId(req.params.id);
      const role = req.body && req.body.role;
      if (!id) return res.status(400).json({ error: "Invalid user ID" });
      if (!["admin", "user"].includes(role)) return res.status(400).json({ error: "Invalid role" });
      const database = await resolveDb();
      await database.collection("users").updateOne({ _id: id }, { $set: { role } });
      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: "Update error" });
    }
  });

  app.get("/admin/stats", authMiddleware, adminMiddleware, async (req, res) => {
    try {
      const database = await resolveDb();
      const [userCount, projectCount, projects] = await Promise.all([
        database.collection("users").countDocuments(),
        database.collection("projects").countDocuments(),
        database
          .collection("projects")
          .find({}, { projection: { totalWaste: 1, totalLossInches: 1, unit: 1 } })
          .toArray(),
      ]);
      const totalWasteFeet = sumProjectsLossFeet(projects);
      return res.json({
        userCount,
        projectCount,
        totalWaste: totalWasteFeet.toFixed(2),
        totalWasteUnit: "ft",
      });
    } catch (err) {
      console.error("Admin stats error:", err && err.message);
      return res.status(500).json({ error: "Stats error" });
    }
  });

  app.get("/health", (req, res) => {
    res.json({ status: "ok" });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err && err.type === "entity.too.large") {
      return res.status(413).json({ error: "Payload too large" });
    }
    if (err && (err instanceof SyntaxError || err.status === 400) && "body" in err) {
      return res.status(400).json({ error: "Invalid JSON body" });
    }
    console.error("Unhandled request error:", err && err.name ? err.name : "Error");
    return res.status(500).json({ error: "Server Error" });
  });

  app.locals.closeDatabase = closeAppDb;
  return app;
}

async function startServer(startOptions = {}) {
  const nodeEnv = startOptions.nodeEnv !== undefined ? startOptions.nodeEnv : process.env.NODE_ENV || "development";
  const jwtSecret = startOptions.jwtSecret || process.env.JWT_SECRET;
  const googleClientId = startOptions.googleClientId || process.env.GOOGLE_CLIENT_ID;
  const googleClientSecret = startOptions.googleClientSecret || process.env.GOOGLE_CLIENT_SECRET;
  const googleCallbackUrl = startOptions.googleCallbackUrl || process.env.GOOGLE_CALLBACK_URL;
  const mongoUrl = startOptions.mongoUrl || process.env.MONGO_URL;

  const missing = [];
  if (!jwtSecret) missing.push("JWT_SECRET");
  if (!startOptions.db && !mongoUrl) missing.push("MONGO_URL");
  if (nodeEnv === "production" && !(startOptions.clientUrl || process.env.CLIENT_URL)) missing.push("CLIENT_URL");
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }

  let injectedDb = startOptions.db || null;
  let mongoClient = null;
  if (!injectedDb) {
    mongoClient = await MongoClient.connect(mongoUrl);
    injectedDb = mongoClient.db(startOptions.dbName || "glassing_optimizer");
  }

  const appInstance = createApp({ ...startOptions, db: injectedDb, jwtSecret, googleClientId, googleClientSecret, googleCallbackUrl, nodeEnv });
  const port = startOptions.port !== undefined ? startOptions.port : Number(process.env.PORT || 5000);

  const server = await new Promise((resolve, reject) => {
    const s = appInstance.listen(port, () => resolve(s));
    s.on("error", reject);
  });

  const close = async () => {
    await new Promise((resolve) => server.close(() => resolve()));
    if (mongoClient) await mongoClient.close().catch(() => {});
    await appInstance.locals.closeDatabase().catch(() => {});
  };

  return { app: appInstance, server, port: server.address().port, mongoClient, close };
}

if (require.main === module) {
  startServer()
    .then((info) => {
      console.log(`Server running on port: ${info.port}`);
    })
    .catch((err) => {
      console.error(`FATAL ERROR: ${err && err.message ? err.message : "Failed to start server"}`);
      process.exit(1);
    });
}

const defaultApp = createApp();

module.exports = defaultApp;
module.exports.createApp = createApp;
module.exports.startServer = startServer;
module.exports.default = defaultApp;
