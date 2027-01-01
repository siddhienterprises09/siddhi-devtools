"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const result = spawnSync(npmCommand, ["pack", "--dry-run", "--json"], {
  cwd: process.cwd(),
  encoding: "utf8",
  windowsHide: true,
  timeout: 120000
});

assert.equal(
  result.error,
  undefined,
  \`Unable to run npm pack --dry-run: \${result.error ? result.error.message : ""}\`
);
assert.equal(
  result.status,
  0,
  \`npm pack --dry-run failed.\\nstdout:\\n\${result.stdout}\\nstderr:\\n\${result.stderr}\`
);

let pack;
try {
  pack = JSON.parse(result.stdout);
} catch (error) {
  throw new Error(\`npm pack did not return valid JSON: \${error.message}\\n\${result.stdout}\`);
}

assert.ok(Array.isArray(pack) && pack.length === 1, "Expected exactly one npm package result.");
const files = pack[0].files;
assert.ok(Array.isArray(files), "npm pack result did not contain a files list.");

const paths = new Set(files.map((file) => file.path.replace(/\\/g, "/")));
const required = [
  "package.json",
  "README.md",
  "LICENSE",
  "bin/siddhi.js",
  "bin/agent.js",
  "bin/ai-patch.js",
  "bin/project-diagnose.js",
  "bin/smart-fix.js",
  "server.js",
  "auth.js",
  "index.html",
  "marketing.html",
  "database/schema.sql",
  "render.yaml"
];

const missing = required.filter((file) => !paths.has(file));
assert.deepEqual(missing, [], \`Required package files are missing: \${missing.join(", ")}\`);

const forbidden = files
  .map((file) => file.path.replace(/\\/g, "/"))
  .filter((file) =>
    /(^|\/)(?:\.github|node_modules|test|tests|audit-archive[^/]*|DevMate-Integration-Update)(?:\/|$)/i.test(file) ||
    /(^|\/)\.env(?:\..*)?$/i.test(file) ||
    /(^|\/)\.devmate-access-key$/i.test(file) ||
    /\.(?:bak|backup|tmp|zip|txt|security-backup)$/i.test(file)
  );

assert.deepEqual(forbidden, [], \`Forbidden files found in package: \${forbidden.join(", ")}\`);

console.log(\`PASS: npm package contains \${files.length} files; required files are present and excluded files are absent.\`);
