
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const AdmZip = require("adm-zip");

const PORT = 3217;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let server;
const ACCESS_KEY = "b".repeat(64);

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

async function assertDatabaseStartupFailureStopsServer() {
  const missingDatabaseEnv = { ...process.env, PORT: String(PORT + 2), HOST: "127.0.0.1", NODE_ENV: "production", DEVMATE_ACCESS_KEY: "a".repeat(64) };
  delete missingDatabaseEnv.DATABASE_URL;
  delete missingDatabaseEnv.RENDER;
  const missingDatabaseServer = spawn(process.execPath, ["server.js"], {
    env: missingDatabaseEnv,
    stdio: "ignore"
  });
  const missingDatabaseExitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      missingDatabaseServer.kill();
      reject(new Error("Server did not exit when production DATABASE_URL was missing"));
    }, 5000);
    missingDatabaseServer.once("error", error => { clearTimeout(timer); reject(error); });
    missingDatabaseServer.once("close", code => { clearTimeout(timer); resolve(code); });
  });
  assert.equal(missingDatabaseExitCode, 1, "Production server must refuse to start without DATABASE_URL");
  console.log("PASS: Production startup requires DATABASE_URL");

  const failedServer = spawn(process.execPath, ["server.js"], {
    env: {
      ...process.env,
      PORT: String(PORT + 1),
      HOST: "127.0.0.1",
      DATABASE_URL: "postgres://devmate_test:invalid@127.0.0.1:1/devmate_test",
      DEVMATE_ACCESS_KEY: "a".repeat(64)
    },
    stdio: "ignore"
  });

  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      failedServer.kill();
      reject(new Error("Server did not exit after database initialization failure"));
    }, 5000);

    failedServer.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    failedServer.once("close", code => {
      clearTimeout(timer);
      resolve(code);
    });
  });

  assert.equal(exitCode, 1, "Server must exit when configured database initialization fails");
  console.log("PASS: Database initialization failure prevents server startup");
}

async function runTests() {
  await assertDatabaseStartupFailureStopsServer();

  server = spawn(process.execPath, ["server.js"], {
    env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", DEVMATE_ACCESS_KEY: ACCESS_KEY },
    stdio: "ignore"
  });

  try {
    await waitForServer();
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

    // 15. Oversized request body is rejected safely.
    {
      const response = await fetch(`${BASE_URL}/api/diagnose`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-DevMate-Key": ACCESS_KEY },
        body: JSON.stringify({ log: "x".repeat(8 * 1024 * 1024) })
      });
      assert.equal(response.status, 413);
      console.log("PASS: Oversized request body rejection");
    }

    // 16. Content type validation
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

    // POSIX SIGTERM handling is verified in Linux CI. Windows child-process
    // signal semantics differ, so keep this integration check off Windows.
    if (process.platform !== "win32") {
        const child = server;
        const closed = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            child.kill();
            reject(new Error("Server did not shut down after SIGTERM"));
          }, 5000);
          child.once("error", error => {
            clearTimeout(timer);
            reject(error);
          });
          child.once("close", code => {
            clearTimeout(timer);
            resolve(code);
          });
        });
        child.kill("SIGTERM");
        const exitCode = await closed;
        server = null;
        assert.equal(exitCode, 0, "Server should exit cleanly after SIGTERM");
        console.log("PASS: Graceful SIGTERM shutdown");
  
    } else {
      console.log("SKIP: POSIX SIGTERM shutdown test on Windows");
    }


  } finally {
    if (server) server.kill();
  }
}

runTests().catch(error => {
  console.error("\nTEST FAILED:", error.message);
  if (server) server.kill();
  process.exitCode = 1;
});
