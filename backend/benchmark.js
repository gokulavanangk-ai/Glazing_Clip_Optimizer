const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { MongoClient } = require("mongodb");
const { performance } = require("perf_hooks");
require("dotenv").config();

async function runBenchmarks() {
  const MONGO_URL = process.env.MONGO_URL || "mongodb://localhost:27017";
  const client = new MongoClient(MONGO_URL);
  await client.connect();
  const db = client.db("glassing_optimizer");
  const users = db.collection("users");
  
  console.log("--- Benchmarking ---");
  
  // 1. Database Query Time (findOne)
  let start = performance.now();
  await users.findOne({ email: "test@example.com" }, { projection: { password: 1, name: 1, email: 1, role: 1 } });
  const dbQueryTime = performance.now() - start;
  console.log(`DB Query Time: ${dbQueryTime.toFixed(3)} ms`);
  
  // 2. Database countDocuments vs findOne limit 1
  start = performance.now();
  await users.countDocuments();
  const countTime = performance.now() - start;
  console.log(`DB countDocuments Time: ${countTime.toFixed(3)} ms`);
  
  start = performance.now();
  await users.findOne({}, { projection: { _id: 1 } });
  const findOneTime = performance.now() - start;
  console.log(`DB check if empty (findOne) Time: ${findOneTime.toFixed(3)} ms`);

  // 3. bcrypt Hash Time
  start = performance.now();
  const hash = await bcrypt.hash("password123", 10);
  const bcryptHashTime = performance.now() - start;
  console.log(`bcrypt Hash Time: ${bcryptHashTime.toFixed(3)} ms`);

  // 4. bcrypt Compare Time
  start = performance.now();
  await bcrypt.compare("password123", hash);
  const bcryptCompareTime = performance.now() - start;
  console.log(`bcrypt Compare Time: ${bcryptCompareTime.toFixed(3)} ms`);

  // 5. JWT Generation Time (Sync)
  start = performance.now();
  jwt.sign({ userId: "123", name: "test", email: "t@e.com", role: "user" }, "secret", { expiresIn: "7d" });
  const jwtSyncTime = performance.now() - start;
  console.log(`JWT Sync Generation Time: ${jwtSyncTime.toFixed(3)} ms`);
  
  // 6. JWT Generation Time (Async)
  start = performance.now();
  await new Promise((resolve, reject) => {
    jwt.sign({ userId: "123", name: "test", email: "t@e.com", role: "user" }, "secret", { expiresIn: "7d" }, (err, token) => {
      if (err) reject(err);
      else resolve(token);
    });
  });
  const jwtAsyncTime = performance.now() - start;
  console.log(`JWT Async Generation Time: ${jwtAsyncTime.toFixed(3)} ms`);

  await client.close();
}

runBenchmarks().catch(console.error);
