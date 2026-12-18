
#!/usr/bin/env node

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const VERSION = "0.2.0";
const args = process.argv.slice(2);
const command = args[0];

function runNpm(npmArgs) {
  const result = spawnSync(
    process.platform === "win32" ? "npm.cmd" : "npm",
    npmArgs,
    { stdio: "inherit", shell: process.platform === "win32" }
  );
  process.exitCode = result.status || 0;
}

function help() {
  console.log(`
Siddhi DevTools v${VERSION}

Commands:
  siddhi help
  siddhi version
  siddhi init <project-name>
  siddhi install <package>
  siddhi uninstall <package>
  siddhi list
  siddhi search <keyword>
`);
}

switch (command) {
  case "help":
  case undefined:
    help();
    break;

  case "version":
    console.log("Siddhi DevTools v" + VERSION);
    break;

  case "init": {
    const name = args[1];
    if (!name) {
      console.log("Usage: siddhi init <project-name>");
      process.exitCode = 1;
      break;
    }

    const dir = path.resolve(name);
    if (fs.existsSync(dir)) {
      console.log("Folder already exists: " + dir);
      process.exitCode = 1;
      break;
    }

    fs.mkdirSync(dir, { recursive: true });

    const pkg = {
      name,
      version: "1.0.0",
      description: "A project created with Siddhi DevTools",
      main: "index.js",
      scripts: { start: "node index.js" }
    };

    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify(pkg, null, 2)
    );

    fs.writeFileSync(
      path.join(dir, "index.js"),
      'console.log("Welcome to your Siddhi project!");\n'
    );

    console.log("Created project: " + name);
    break;
  }

  case "install":
    if (!args[1]) {
      console.log("Usage: siddhi install <package>");
      process.exitCode = 1;
    } else {
      runNpm(["install", ...args.slice(1)]);
    }
    break;

  case "uninstall":
    if (!args[1]) {
      console.log("Usage: siddhi uninstall <package>");
      process.exitCode = 1;
    } else {
      runNpm(["uninstall", ...args.slice(1)]);
    }
    break;

  case "list":
    runNpm(["list", "--depth=0"]);
    break;

  case "search":
    if (!args[1]) {
      console.log("Usage: siddhi search <keyword>");
      process.exitCode = 1;
    } else {
      runNpm(["search", ...args.slice(1)]);
    }
    break;

  default:
    console.log("Unknown command: " + command);
    help();
    process.exitCode = 1;
}
