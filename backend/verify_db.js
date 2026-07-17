const { MongoClient } = require("mongodb");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { performance } = require("perf_hooks");
require("dotenv").config();

async function runVerification() {
  const MONGO_URL = process.env.MONGO_URL || "mongodb://localhost:27017";
  const client = new MongoClient(MONGO_URL);
  
  try {
    await client.connect();
    console.log("Connected to MongoDB successfully.");
    const db = client.db("glassing_optimizer");
    const users = db.collection("users");
    const projects = db.collection("projects");

    // 1. Inspect users collection and verify unique index on email
    let userIndexes = await users.indexes();
    console.log("--- Existing User Indexes BEFORE ---");
    console.log(JSON.stringify(userIndexes, null, 2));

    const emailIndexExists = userIndexes.some(idx => idx.key.email === 1 && idx.unique === true);
    if (!emailIndexExists) {
      console.log("Unique index on email NOT found. Creating...");
      await users.createIndex({ email: 1 }, { unique: true });
      console.log("Index created successfully.");
    } else {
      console.log("Unique index on email already exists.");
    }

    // 2. Verify other indexes
    // users: createdAt
    const createdAtIndexExists = userIndexes.some(idx => idx.key.createdAt === 1);
    if (!createdAtIndexExists) {
      console.log("Index on createdAt (users) NOT found. Creating...");
      await users.createIndex({ createdAt: 1 });
    }

    // projects: userId, createdAt
    let projectIndexes = await projects.indexes();
    const userIdIndexExists = projectIndexes.some(idx => idx.key.userId === 1);
    if (!userIdIndexExists) {
      console.log("Index on userId (projects) NOT found. Creating...");
      await projects.createIndex({ userId: 1 });
    }
    
    const projectCreatedAtIndexExists = projectIndexes.some(idx => idx.key.createdAt === 1);
    if (!projectCreatedAtIndexExists) {
      console.log("Index on createdAt (projects) NOT found. Creating...");
      await projects.createIndex({ createdAt: 1 });
    }

    // Show existing indexes AFTER creation
    userIndexes = await users.indexes();
    console.log("\n--- Final User Indexes AFTER ---");
    console.log(JSON.stringify(userIndexes, null, 2));
    
    projectIndexes = await projects.indexes();
    console.log("\n--- Final Project Indexes AFTER ---");
    console.log(JSON.stringify(projectIndexes, null, 2));

    // 3. Benchmarks using actual runtime measurements
    console.log("\n--- Actual Runtime Measurements ---");
    
    const testEmail = "benchmark_test@example.com";
    const testPassword = "supersecretpassword";
    
    // Measure bcrypt hash
    let start = performance.now();
    const hash = await bcrypt.hash(testPassword, 10);
    const hashTime = performance.now() - start;
    console.log(`bcrypt hash time (10 rounds): ${hashTime.toFixed(3)} ms`);

    // Measure bcrypt compare
    start = performance.now();
    await bcrypt.compare(testPassword, hash);
    const compareTime = performance.now() - start;
    console.log(`bcrypt compare time: ${compareTime.toFixed(3)} ms`);

    // Measure DB findOne (hit)
    start = performance.now();
    await users.findOne({ email: "admin@example.com" }); // try to find a real user if exists
    const findOneHitTime = performance.now() - start;
    console.log(`database query time (findOne): ${findOneHitTime.toFixed(3)} ms`);
    
    // Measure DB check if empty (first user check)
    start = performance.now();
    await users.findOne({}, { projection: { _id: 1 } });
    const emptyCheckTime = performance.now() - start;
    console.log(`database query time (empty check): ${emptyCheckTime.toFixed(3)} ms`);
    
    // Measure JWT sync
    start = performance.now();
    const payload = { userId: "123", name: "test", email: testEmail, role: "user" };
    jwt.sign(payload, process.env.JWT_SECRET || "secret", { expiresIn: "7d" });
    const jwtSyncTime = performance.now() - start;
    console.log(`JWT generation time (Sync): ${jwtSyncTime.toFixed(3)} ms`);
    
    // Measure JWT async
    start = performance.now();
    await new Promise((resolve, reject) => {
      jwt.sign(payload, process.env.JWT_SECRET || "secret", { expiresIn: "7d" }, (err, token) => {
        if (err) reject(err);
        else resolve(token);
      });
    });
    const jwtAsyncTime = performance.now() - start;
    console.log(`JWT generation time (Async): ${jwtAsyncTime.toFixed(3)} ms`);

  } catch (error) {
    console.error("Error during verification:", error);
  } finally {
    await client.close();
  }
}

runVerification();
