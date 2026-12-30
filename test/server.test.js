
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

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

    // 2. npm dependency conflict
    {
      const response = await postDiagnose(
        "npm ERR! code ERESOLVE unable to resolve dependency tree"
      );
      const data = await response.json();

      assert.equal(response.status, 200);
      assert.equal(data.id, "npm-dependency-conflict");
      console.log("PASS: npm dependency conflict");
    }

    // 3. Installed package detection
    {
      const response = await postDiagnose(
        'npm ERR! Found: react@18.2.0\nnpm ERR! peer react@"^17.0.0" from some-lib@2.0.0'
      );
      const data = await response.json();

      assert.equal(data.details.package, "react");
      assert.equal(data.details.version, "18.2.0");
      assert.ok(data.details.packages.length >= 2);
      assert.ok(data.details.packages.some(
        item => item.name === "some-lib" && item.version === "2.0.0"
      ));
      console.log("PASS: Installed package detection");
    }

    // 4. Scoped package detection
    {
      const response = await postDiagnose(
        "Error: Cannot find module @testing/library@1.2.3"
      );
      const data = await response.json();

      assert.ok(data.details.packages.some(
        item => item.name === "@testing/library" && item.version === "1.2.3"
      ));
      console.log("PASS: Scoped package detection");
    }

    // 5. No fabricated package details
    {
      const response = await postDiagnose(
        "Something went wrong with the application"
      );
      const data = await response.json();

      assert.equal(data.details.package, null);
      assert.equal(data.details.version, null);
      console.log("PASS: No fabricated package details");
    }

    // 6. Missing npm script
    {
      const response = await postDiagnose(
        "npm ERR! Missing script: start"
      );
      const data = await response.json();

      assert.equal(data.id, "missing-script");
      console.log("PASS: Missing npm script");
    }

    // 7. Module not found
    {
      const response = await postDiagnose(
        "Error: Cannot find module 'express'"
      );
      const data = await response.json();

      assert.equal(data.id, "module-not-found");
      console.log("PASS: Module not found");
    }

    // 8. Gradle error
    {
      const response = await postDiagnose(
        "FAILURE: Build failed with an exception.\nExecution failed for task ':app:compileDebugJavaWithJavac'."
      );
      const data = await response.json();

      assert.equal(data.id, "gradle-build");
      console.log("PASS: Gradle error");
    }

    // 9. Git error
    {
      const response = await postDiagnose(
        "fatal: not a git repository (or any of the parent directories)"
      );
      const data = await response.json();

      assert.equal(data.id, "git-error");
      console.log("PASS: Git error");
    }

    // 10. Multiple error detection
    {
      const response = await postDiagnose(
        "npm ERR! code ERESOLVE unable to resolve dependency tree\nError: Cannot find module 'express'"
      );
      const data = await response.json();

      assert.equal(data.id, "npm-dependency-conflict");
      assert.ok(data.matches.some(
        item => item.id === "module-not-found"
      ));
      console.log("PASS: Multiple error detection");
    }

    // 11. File and line extraction
    {
      const response = await postDiagnose(
        "Error in File src/App.js:25:8\nTypeError: something went wrong"
      );
      const data = await response.json();

      assert.equal(data.details.file, "src/App.js");
      assert.equal(data.details.line, 25);
      assert.equal(data.details.column, 8);
      console.log("PASS: File and line extraction");
    }

    // 12. Unknown error fallback
    {
      const response = await postDiagnose(
        "A completely unusual application issue"
      );
      const data = await response.json();

      assert.equal(data.id, "unknown-error");
      console.log("PASS: Unknown error fallback");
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

    // 16. Environment preservation
    {
      const response = await postDiagnose(
        "npm ERR! Missing script: start",
        "Node/npm"
      );
      const data = await response.json();

      assert.equal(data.environment, "Node/npm");
      console.log("PASS: Environment preservation");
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
