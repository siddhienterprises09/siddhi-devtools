
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const MAX_BODY = 100 * 1024;
const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS = 30;

const requests = new Map();

const rules = [
  {
    id: "npm-dependency-conflict",
    title: "npm Dependency Conflict",
    patterns: [/ERESOLVE/i, /unable to resolve dependency tree/i, /peer dep/i],
    cause: "Two or more packages have incompatible dependency requirements.",
    fix: "Check the conflicting package versions in the error log. Select compatible versions and update package.json.",
    command: "npm install"
  },
  {
    id: "missing-script",
    title: "Missing npm Script",
    patterns: [/missing script/i, /Missing script: ["']?start/i],
    cause: "The requested script is not defined in package.json.",
    fix: "Open package.json and check the scripts section. Add the required script with the correct command.",
    command: "npm run"
  },
  {
    id: "module-not-found",
    title: "Module Not Found",
    patterns: [/MODULE_NOT_FOUND/i, /Cannot find module/i, /ERR_MODULE_NOT_FOUND/i],
    cause: "A required module may be missing or its import path may be incorrect.",
    fix: "Check the import spelling and file path. If it is an external package, confirm it is listed in package.json.",
    command: "npm install"
  },
  {
    id: "enoent",
    title: "File or Directory Not Found",
    patterns: [/ENOENT/i, /no such file or directory/i],
    cause: "The application cannot find a file or directory at the specified path.",
    fix: "Check the path, filename, working directory and whether the required file exists.",
    command: "npm run"
  },
  {
    id: "permission-error",
    title: "Permission Error",
    patterns: [/EACCES/i, /EPERM/i, /permission denied/i],
    cause: "The process does not have sufficient permission for the requested operation.",
    fix: "Check file and folder permissions. Avoid changing permissions broadly or running unknown commands with administrator privileges.",
    command: "npm doctor"
  },
  {
    id: "expo-version",
    title: "Expo Compatibility Issue",
    patterns: [/expo.*version/i, /SDK version/i, /incompatible.*expo/i],
    cause: "Expo SDK and one or more installed packages may be incompatible.",
    fix: "Check your Expo SDK version and compare installed packages with the supported versions for that SDK.",
    command: "npx expo-doctor"
  },
  {
    id: "gradle-failure",
    title: "Android Gradle Build Failure",
    patterns: [/Gradle build failed/i, /Could not resolve all files/i, /Execution failed for task/i],
    cause: "An Android build task or dependency resolution step has failed.",
    fix: "Read the first meaningful error above the final BUILD FAILED message. Check Gradle, Android Gradle Plugin, Java and dependency compatibility.",
    command: "npx expo-doctor"
  },
  {
    id: "git-error",
    title: "Git Repository Error",
    patterns: [/not a git repository/i, /fatal:.*git/i, /failed to push/i],
    cause: "Git cannot complete the requested repository operation.",
    fix: "Check that you are inside the correct repository and inspect the current branch and remote configuration.",
    command: "git status"
  },
  {
    id: "network-error",
    title: "Network or Registry Error",
    patterns: [/ECONNREFUSED/i, /ETIMEDOUT/i, /ENOTFOUND/i, /EAI_AGAIN/i],
    cause: "A network connection or package registry request failed.",
    fix: "Check your internet connection, registry configuration, proxy and package registry availability.",
    command: "npm config get registry"
  },
  {
    id: "typescript-error",
    title: "TypeScript Compilation Error",
    patterns: [/TS\d{4}/i, /Type .* is not assignable/i, /Property .* does not exist on type/i],
    cause: "The TypeScript compiler found a type or declaration mismatch.",
    fix: "Read the reported file and line number. Correct the type, property or function declaration causing the mismatch.",
    command: "npx tsc --noEmit"
  }
];

function send(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function getClientKey(req) {
  // Do not trust forwarded IP headers unless a trusted proxy is configured.
  return req.socket.remoteAddress || "unknown";
}

function rateAllowed(req) {
  const key = getClientKey(req);
  const now = Date.now();
  let entry = requests.get(key);

  if (!entry || now - entry.start > WINDOW_MS) {
    entry = { start: now, count: 0 };
  }

  entry.count++;
  requests.set(key, entry);

  return entry.count <= MAX_REQUESTS;
}

function diagnose(log, environment) {
  const matches = rules.filter(rule =>
    rule.patterns.some(pattern => pattern.test(log))
  );

  if (matches.length === 0) {
    return {
      status: "partial",
      environment,
      title: "Unrecognized or General Error",
      cause: "The diagnostic engine could not confidently match this error to a known pattern.",
      fix: "Review the first error message, surrounding lines, and the command that produced the failure. Include more of the log for better diagnosis.",
      suggestedCommand: null,
      matches: [],
      confidence: "Low"
    };
  }

  const primary = matches[0];

  return {
    status: "matched",
    environment,
    title: primary.title,
    cause: primary.cause,
    fix: primary.fix,
    suggestedCommand: primary.command,
    matches: matches.map(item => ({
      id: item.id,
      title: item.title
    })),
    confidence: matches.length > 1 ? "Medium" : "Rule-based match"
  };
}

function serveStatic(req, res, pathname) {
  const routes = {
    "/": "index.html",
    "/index.html": "index.html"
  };

  const filename = routes[pathname];

  if (!filename) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Not found");
  }

  const filePath = path.join(ROOT, filename);

  fs.readFile(filePath, (error, content) => {
    if (error) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("DevMate webpage not found. Check index.html.");
    }

    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    });

    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  let pathname;

  try {
    pathname = new URL(req.url, "http://localhost").pathname;
  } catch {
    return send(res, 400, { error: "Invalid request URL." });
  }

  if (req.method === "GET" && pathname === "/api/health") {
    return send(res, 200, {
      status: "ok",
      service: "DevMate",
      version: "1.0.0"
    });
  }

  if (req.method === "POST" && pathname === "/api/diagnose") {
    if (!rateAllowed(req)) {
      return send(res, 429, {
        error: "Too many requests. Please wait and try again."
      });
    }

    const contentType = req.headers["content-type"] || "";

    if (!contentType.toLowerCase().includes("application/json")) {
      return send(res, 415, {
        error: "Send the request as application/json."
      });
    }

    let body = "";
    let finished = false;

    req.on("data", chunk => {
      if (finished) return;

      body += chunk.toString("utf8");

      if (Buffer.byteLength(body, "utf8") > MAX_BODY) {
        finished = true;
        send(res, 413, {
          error: "Log is too large. Maximum size is 100 KB."
        });
        req.destroy();
      }
    });

    req.on("end", () => {
      if (finished) return;

      let data;

      try {
        data = JSON.parse(body);
      } catch {
        return send(res, 400, { error: "Invalid JSON request." });
      }

      const log = typeof data.log === "string" ? data.log.trim() : "";
      const environment = typeof data.environment === "string"
        ? data.environment.slice(0, 50)
        : "Auto";

      if (!log) {
        return send(res, 400, { error: "Please provide an error log." });
      }

      if (log.length > MAX_BODY) {
        return send(res, 413, { error: "Error log is too large." });
      }

      return send(res, 200, diagnose(log, environment));
    });

    return;
  }

  if (req.method === "GET" && !pathname.startsWith("/api/")) {
    return serveStatic(req, res, pathname);
  }

  return send(res, 404, { error: "Endpoint not found." });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`DevMate server running on port ${PORT}`);
});
