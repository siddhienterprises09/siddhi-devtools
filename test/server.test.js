
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const AdmZip = require("adm-zip");

const PORT = 3217;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let server;
let ACCESS_KEY;

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(`${BASE_URL}/api/health`);
      if (response.ok) return;
    } catch (_) {}

    await new Promise(resolve => setTimeout(resolve, 250));
  }

  throw new Error("Server did not start on port " + PORT);
}

async function postDiagnose(log, environment = "Auto Detect", contentType = "application/json") {
  return fetch(`${BASE_URL}/api/diagnose`, {
    method: "POST",
    headers: { "Content-Type": contentType, "X-DevMate-Key": ACCESS_KEY },
    body: contentType === "application/json"
      ? JSON.stringify({ log, environment })
      : log
  });
}

async function runTests() {
  server = spawn(process.execPath, ["server.js"], {
    env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1" },
    stdio: "ignore"
  });

  try {
    await waitForServer();
    ACCESS_KEY = fs.readFileSync('.devmate-access-key', 'utf8').trim();
    if (!/^[a-f0-9]{64}$/i.test(ACCESS_KEY)) {
      throw new Error('Invalid DevMate access key for tests');
    }

    // 1. Health endpoint
    {
      const response = await fetch(`${BASE_URL}/api/health`);
      const data = await response.json();

      assert.equal(response.status, 200);
      assert.equal(data.status, "healthy");
      assert.equal(data.service, "DevMate");
      assert.equal(data.version, "1.8.6");
      console.log("PASS: Health endpoint");
    }

    // 2. Diagnostic endpoint fails closed when PostgreSQL is unavailable.
    {
      const response = await postDiagnose(
        "npm ERR! code ERESOLVE unable to resolve dependency tree"
      );
      const data = await response.json();

      assert.equal(response.status, 503);
      assert.equal(data.code, "USAGE_SERVICE_UNAVAILABLE");
      console.log("PASS: Diagnostic endpoint fails closed without database");
    }

    // 13. Empty log validation
    {
      const response = await postDiagnose("");
      assert.equal(response.status, 400);
      console.log("PASS: Empty log validation");
    }

    // 14. Invalid JSON validation
    {
      const response = await fetch(`${BASE_URL}/api/diagnose`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-DevMate-Key": ACCESS_KEY },
        body: "{invalid json"
      });

      assert.equal(response.status, 400);
      console.log("PASS: Invalid JSON validation");
    }

    // 15. Content type validation
    {
      const response = await postDiagnose(
        "some error",
        "Auto Detect",
        "text/plain"
      );

      assert.equal(response.status, 415);
      console.log("PASS: Content type validation");
    }

    // 17. Project Creator ZIP templates
    for (const template of ["basic", "express", "professional"]) {
      const response = await fetch(BASE_URL + "/api/project/create-zip", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Origin": BASE_URL,
          "X-DevMate-Key": ACCESS_KEY
        },
        body: JSON.stringify({ projectName: "sample-project", template })
      });

      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") || "", /application\/zip/);
      assert.match(response.headers.get("content-disposition") || "", /sample-project\.zip/);

      const zip = new AdmZip(Buffer.from(await response.arrayBuffer()));
      const packageEntry = zip.getEntry("sample-project/package.json");
      const appEntry = zip.getEntry("sample-project/index.js");
      const readmeEntry = zip.getEntry("sample-project/README.md");
      assert.ok(packageEntry, template + " package.json missing");
      assert.ok(appEntry, template + " index.js missing");
      assert.ok(readmeEntry, template + " README missing");

      const pkg = JSON.parse(packageEntry.getData().toString("utf8"));
      const app = appEntry.getData().toString("utf8");
      assert.equal(pkg.name, "sample-project");
      if (template === "basic") assert.equal(pkg.dependencies, undefined);
      if (template === "express") assert.equal(pkg.dependencies.express, "^4.21.2");
      if (template === "professional") {
        assert.equal(pkg.dependencies.express, "^4.21.2");
        assert.equal(pkg.dependencies.helmet, "^8.0.0");
        assert.equal(pkg.dependencies.dotenv, "^16.4.7");
      }
      assert.ok(app.includes("Hello from") || app.includes("express"));
      console.log("PASS: Project Creator " + template + " ZIP");
    }

    // 18. Project Creator request validation
    {
      const invalidName = await fetch(BASE_URL + "/api/project/create-zip", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Origin": BASE_URL,
          "X-DevMate-Key": ACCESS_KEY },
        body: JSON.stringify({ projectName: "../unsafe", template: "basic" })
      });
      assert.equal(invalidName.status, 400);

      const invalidTemplate = await fetch(BASE_URL + "/api/project/create-zip", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Origin": BASE_URL,
          "X-DevMate-Key": ACCESS_KEY },
        body: JSON.stringify({ projectName: "safe-name", template: "unknown" })
      });
      assert.equal(invalidTemplate.status, 400);

      const invalidOrigin = await fetch(BASE_URL + "/api/project/create-zip", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Origin": "https://attacker.example",
          "X-DevMate-Key": ACCESS_KEY },
        body: JSON.stringify({ projectName: "safe-name", template: "basic" })
      });
      assert.equal(invalidOrigin.status, 403);
      console.log("PASS: Project Creator validation and origin protection");
    }

    console.log("\nAll DevMate v1.2 backend tests passed.");
  } finally {
    if (server) server.kill();
  }
}

runTests().catch(error => {
  console.error("\nTEST FAILED:", error.message);
  if (server) server.kill();
  process.exitCode = 1;
});
