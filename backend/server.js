require("dotenv").config();
const express = require("express");
const { MongoClient, ObjectId } = require("mongodb");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const passport = require("passport");
const { Strategy: GoogleStrategy } = require("passport-google-oauth20");

const app = express();
app.use(helmet({ hsts: false }));
app.use(cors({ 
  origin: [
    "http://localhost:3000",
    "https://glazing-clip-optimizer.vercel.app",
    process.env.CLIENT_URL
  ].filter(Boolean)
}));
app.use(express.json());
app.use(passport.initialize());

const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error("FATAL ERROR: JWT_SECRET is not defined in environment variables.");
  process.exit(1);
}

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL;
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_CALLBACK_URL) {
  console.error("FATAL ERROR: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_CALLBACK_URL must be defined in environment variables for Google OAuth to work.");
  process.exit(1);
}

const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:3000";
const MONGO_URL = process.env.MONGO_URL;
if (!MONGO_URL) {
  console.error("FATAL ERROR: MONGO_URL is not defined in environment variables.");
  process.exit(1);
}
if (process.env.NODE_ENV === "production" && !process.env.CLIENT_URL) {
  console.error("FATAL ERROR: CLIENT_URL must be set to the deployed frontend URL in production.");
  process.exit(1);
}

let db;

// Connect MongoDB
MongoClient.connect(MONGO_URL)
  .then(async (client) => {
    db = client.db("glassing_optimizer");
    
    // Create necessary indexes (Critical Fix)
    await db.collection("users").createIndex({ email: 1 }, { unique: true });
    await db.collection("users").createIndex({ googleId: 1 }, { unique: true, sparse: true });
    await db.collection("projects").createIndex({ userId: 1 });
    
    console.log("MongoDB Connected and Indexes Verified ✅");
  })
  .catch((err) => console.error("Mongo Error:", err));

// ==========================
// Auth Middleware
// ==========================
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const token = authHeader.split(" ")[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: "Invalid token" });
  }
}

function adminMiddleware(req, res, next) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({ error: "Forbidden: Admins only" });
  }
  next();
}

// ==========================
// Auth Routes
// ==========================

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // Limit each IP to 20 requests per windowMs
  message: { error: "Too many requests, please try again later." }
});

// Register
app.post("/auth/register", authLimiter, async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password)
      return res.status(400).json({ error: "All fields required" });

    // Execute bcrypt hash and check if users collection is empty in parallel
    const [hashedPassword, firstUserCheck] = await Promise.all([
      bcrypt.hash(password, 10),
      db.collection("users").findOne({}, { projection: { _id: 1 } })
    ]);

    const role = !firstUserCheck ? "admin" : "user";

    let result;
    try {
      result = await db.collection("users").insertOne({
        name,
        email,
        password: hashedPassword,
        role,
        createdAt: new Date(),
      });
    } catch (insertErr) {
      if (insertErr.code === 11000) {
        return res.status(409).json({ error: "Email already registered" });
      }
      throw insertErr;
    }

    const payload = { userId: result.insertedId.toString(), name, email, role };
    const token = await new Promise((resolve, reject) => {
      jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" }, (err, encoded) => {
        if (err) reject(err);
        else resolve(encoded);
      });
    });

    res.json({ token, user: { id: result.insertedId, name, email, role } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server Error" });
  }
});

// Login
app.post("/auth/login", authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password)
      return res.status(400).json({ error: "Email and password required" });

    const user = await db.collection("users").findOne(
      { email },
      { projection: { password: 1, name: 1, email: 1, role: 1 } }
    );
    if (!user) return res.status(401).json({ error: "Invalid credentials" });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(401).json({ error: "Invalid credentials" });

    const payload = { userId: user._id.toString(), name: user.name, email: user.email, role: user.role };
    const token = await new Promise((resolve, reject) => {
      jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" }, (err, encoded) => {
        if (err) reject(err);
        else resolve(encoded);
      });
    });

    res.json({
      token,
      user: { id: user._id, name: user.name, email: user.email, role: user.role },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server Error" });
  }
});

// Get current user
app.get("/auth/me", authMiddleware, async (req, res) => {
  try {
    const user = await db
      .collection("users")
      .findOne({ _id: new ObjectId(req.user.userId) }, { projection: { password: 0 } });
    if (!user) return res.status(404).json({ error: "User not found" });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: "Server Error" });
  }
});

// ==========================
// Google OAuth (Passport.js) — stateless, issues the same JWT as /auth/login
// ==========================

passport.use(
  new GoogleStrategy(
    {
      clientID: GOOGLE_CLIENT_ID,
      clientSecret: GOOGLE_CLIENT_SECRET,
      callbackURL: GOOGLE_CALLBACK_URL,
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        if (!db) return done(new Error("Database not ready"));

        const googleId = profile.id;
        const email = profile.emails?.[0]?.value || null;
        const name = profile.displayName || (email ? email.split("@")[0] : "Google User");
        const avatar = profile.photos?.[0]?.value || null;

        let user = await db.collection("users").findOne({ googleId });

        // Account linking: no user for this googleId, but a local user with the
        // same email exists -> link the account (set googleId only; keep their
        // password and role untouched, no duplicate created).
        if (!user && email) {
          user = await db.collection("users").findOne({ email });
          if (user) {
            await db.collection("users").updateOne(
              { _id: user._id },
              { $set: { googleId } }
            );
          }
        }

        // No match at all -> create a new Google-only user.
        if (!user) {
          const firstUserCheck = await db
            .collection("users")
            .findOne({}, { projection: { _id: 1 } });
          const role = !firstUserCheck ? "admin" : "user";

          let result;
          try {
            result = await db.collection("users").insertOne({
              name,
              email,
              password: null,
              role,
              googleId,
              avatar,
              authProvider: "google",
              createdAt: new Date(),
            });
          } catch (insertErr) {
            if (insertErr.code === 11000) {
              // Concurrent signup race (duplicate googleId or email) — treat as failure.
              return done(new Error("Account already exists"));
            }
            throw insertErr;
          }
          user = { _id: result.insertedId, name, email, role, avatar };
        } else if (avatar && !user.avatar) {
          // Reuse the stored profile picture on subsequent logins; only populate
          // it on the first Google login if the account didn't have one yet.
          await db.collection("users").updateOne(
            { _id: user._id },
            { $set: { avatar } }
          );
          user.avatar = avatar;
        }

        done(null, user);
      } catch (err) {
        done(err);
      }
    }
  )
);

// Kick off Google OAuth handshake (requires a real browser navigation)
app.get(
  "/auth/google",
  passport.authenticate("google", { scope: ["profile", "email"], session: false })
);

// Google redirects here after the user consents
app.get(
  "/auth/google/callback",
  passport.authenticate("google", {
    session: false,
    failureRedirect: `${CLIENT_URL}/login?error=google_auth_failed`,
  }),
  (req, res) => {
    const user = req.user;
    const payload = {
      userId: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      avatar: user.avatar || null,
    };

    jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" }, (err, token) => {
      if (err) {
        return res.redirect(`${CLIENT_URL}/login?error=google_auth_failed`);
      }
      const userParam = encodeURIComponent(
        JSON.stringify({
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          avatar: user.avatar || null,
        })
      );
      res.redirect(`${CLIENT_URL}/oauth-success?token=${token}&user=${userParam}`);
    });
  }
);

// ==========================
// Combination Based Optimizer
// ==========================
function bestCombination(stock, arr) {
  const n = arr.length;

  // dp[s] = true if sum s is achievable
  const dp = new Array(stock + 1).fill(false);
  dp[0] = true;

  // parent[s] = index of item added to reach sum s
  const parent = new Array(stock + 1).fill(-1);

  // chosen[s] = which dp-sum we came from
  const prev = new Array(stock + 1).fill(-1);

  for (let i = 0; i < n; i++) {
    const val = arr[i];
    // traverse backwards to avoid reusing same index
    for (let s = stock; s >= val; s--) {
      if (dp[s - val] && !dp[s]) {
        dp[s] = true;
        parent[s] = i;   // item index used
        prev[s] = s - val; // previous sum
      }
    }
  }

  // Find the largest achievable sum ≤ stock
  let bestSum = 0;
  for (let s = stock; s >= 0; s--) {
    if (dp[s]) { bestSum = s; break; }
  }

  // Backtrack to find which items form bestSum
  const bestCombo = [];
  const used = new Array(n).fill(false);
  let cur = bestSum;

  while (cur > 0 && parent[cur] !== -1) {
    const idx = parent[cur];
    bestCombo.push(arr[idx]);
    cur = prev[cur];
  }

  return bestCombo;
}

// ==========================
// OPTIMIZE ROUTE (Protected)
// ==========================
app.post("/optimize", authMiddleware, async (req, res) => {
  try {
    const { siteName, stockLength, inputData } = req.body;

    if (!siteName || !stockLength || !inputData?.length)
      return res.status(400).json({ error: "Invalid input" });

    // Prevent Event Loop Blocking DoS (High Fix)
    if (inputData.length > 500) {
      return res.status(400).json({ error: "Input exceeds maximum limit of 500 rows" });
    }

    const stockInches = stockLength * 12;
    let pieces = [];

    inputData.forEach((item) => {
      for (let i = 0; i < Number(item.quantity); i++) {
        pieces.push(Number(item.length) * 12);
      }
    });

    pieces.sort((a, b) => b - a);
    let rods = [];

    while (pieces.length > 0) {
      const combo = bestCombination(stockInches, pieces);
      if (combo.length === 0) break;
      rods.push(combo);
      combo.forEach((piece) => {
        const index = pieces.indexOf(piece);
        if (index > -1) pieces.splice(index, 1);
      });
    }

    let totalWaste = 0;
    const detailedRods = rods.map((rod, index) => {
      const used = rod.reduce((a, b) => a + b, 0);
      const waste = stockInches - used;
      totalWaste += waste;
      return {
        rodNumber: index + 1,
        pieces: rod.map((p) => (p / 12).toFixed(2)),
        waste: (waste / 12).toFixed(2),
      };
    });

    const wastePercentage = (
      (totalWaste / (rods.length * stockInches)) * 100
    ).toFixed(2);

    const insertResult = await db.collection("projects").insertOne({
      siteName,
      stockLength,
      totalRods: rods.length,
      totalWaste: (totalWaste / 12).toFixed(2),
      wastePercentage,
      rods: detailedRods,
      userId: req.user.userId,
      userName: req.user.name,
      createdAt: new Date(),
    });

    res.json({
      _id: insertResult.insertedId,
      totalRods: rods.length,
      totalWaste: (totalWaste / 12).toFixed(2),
      wastePercentage,
      rods: detailedRods,
      siteName,
      stockLength,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server Error" });
  }
});

// ==========================
// GET PROJECTS (User's own)
// ==========================
app.get("/projects", authMiddleware, async (req, res) => {
  try {
    const projects = await db
      .collection("projects")
      .find({ userId: req.user.userId })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(projects);
  } catch (err) {
    res.status(500).json({ error: "Fetch error" });
  }
});

// ==========================
// GET PROJECT STATS (User)
// ==========================
app.get("/projects/stats", authMiddleware, async (req, res) => {
  try {
    const stats = await db.collection("projects").aggregate([
      { $match: { userId: req.user.userId } },
      { $group: {
          _id: null,
          count: { $sum: 1 },
          totalWaste: { $sum: { $toDouble: "$totalWaste" } }
        }
      }
    ]).toArray();

    if (stats.length === 0) {
      return res.json({ count: 0, totalWaste: "0.00" });
    }

    res.json({
      count: stats[0].count,
      totalWaste: stats[0].totalWaste.toFixed(2)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Stats error" });
  }
});

// ==========================
// SEARCH PROJECTS by siteName
// ==========================
app.get("/projects/search", authMiddleware, async (req, res) => {
  try {
    const { q } = req.query;
    // Escape regex to prevent injection (High Fix)
    const escapeRegex = (text) => text.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
    const safeQuery = escapeRegex(q || "");
    
    const query = {
      userId: req.user.userId,
      siteName: { $regex: safeQuery, $options: "i" },
    };
    const projects = await db
      .collection("projects")
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();
    res.json(projects);
  } catch (err) {
    res.status(500).json({ error: "Search error" });
  }
});

// ==========================
// GET SINGLE PROJECT (for Blueprint)
// ==========================
app.get("/projects/:id", authMiddleware, async (req, res) => {
  try {
    const project = await db
      .collection("projects")
      .findOne({ _id: new ObjectId(req.params.id) });
    if (!project) return res.status(404).json({ error: "Not found" });
    res.json(project);
  } catch (err) {
    res.status(500).json({ error: "Server Error" });
  }
});

// ==========================
// ADMIN ROUTES
// ==========================

// Get all users
app.get("/admin/users", authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const users = await db
      .collection("users")
      .find({}, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: "Fetch error" });
  }
});

// Get all projects
app.get("/admin/projects", authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const projects = await db
      .collection("projects")
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json(projects);
  } catch (err) {
    res.status(500).json({ error: "Fetch error" });
  }
});

// Delete any project
app.delete("/admin/projects/:id", authMiddleware, adminMiddleware, async (req, res) => {
  try {
    await db.collection("projects").deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Delete error" });
  }
});

// Update user role
app.patch("/admin/users/:id/role", authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { role } = req.body;
    if (!["admin", "user"].includes(role))
      return res.status(400).json({ error: "Invalid role" });
    await db
      .collection("users")
      .updateOne({ _id: new ObjectId(req.params.id) }, { $set: { role } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Update error" });
  }
});

// Admin stats
app.get("/admin/stats", authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const [userCount, projectStats] = await Promise.all([
      db.collection("users").countDocuments(),
      db.collection("projects").aggregate([
        { $group: {
            _id: null,
            count: { $sum: 1 },
            totalWaste: { $sum: { $toDouble: "$totalWaste" } }
          }
        }
      ]).toArray(),
    ]);
    
    const projectCount = projectStats.length > 0 ? projectStats[0].count : 0;
    const totalWaste = projectStats.length > 0 ? projectStats[0].totalWaste.toFixed(2) : "0.00";
    
    res.json({ userCount, projectCount, totalWaste });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Stats error" });
  }
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.listen(PORT, () => {
  console.log("Server running on port: " + PORT);
});

module.exports = app;