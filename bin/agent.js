
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createSmartFixEngine } = require('./smart-fix');
const { applyAiPatches } = require('./ai-patch');
const { normalizeProjectRelativePath } = require('./path-normalization');
const { createBoundedMap } = require('./local-agent-limits');

const HOST = '127.0.0.1';
const PORT = 4177;
const ALLOWED_ORIGINS = new Set(['https://devmate-siddhi.onrender.com', 'http://localhost:3000', 'http://127.0.0.1:3000']);
const TOKEN_FILE = path.join(__dirname, '..', '.devmate-access-key');
let TOKEN;

async function loadAccessKey() {
  // The Windows launcher starts the dashboard first; allow it time to create
  // the shared key before the Local Agent reads it.
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const candidate = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
      if (!/^[a-f0-9]{64}$/i.test(candidate)) {
        throw new Error('Invalid 64-character access key.');
      }
      TOKEN = candidate;
      return;
    } catch (error) {
      if (error.code !== 'ENOENT' || attempt === 29) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}

const previews = createBoundedMap({
  maxEntries: 20, maxBytes: 32 * 1024 * 1024,
  expiresAt: item => item.expires,
  measure: item => Buffer.byteLength(item.original, 'utf8') + Buffer.byteLength(item.proposed, 'utf8')
});
const rollbacks = createBoundedMap({ maxEntries: 20, maxBytes: 20 * 1024, measure: () => 1024 });
const smartFix = createSmartFixEngine();

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function send(res, status, data, origin) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...(ALLOWED_ORIGINS.has(origin) ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Private-Network': 'true',
      'Vary': 'Origin'
    } : {})
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 100000) {
        reject(new Error('Request too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getProject(projectPath) {
  if (typeof projectPath !== 'string' || !path.isAbsolute(projectPath)) {
    throw new Error('Enter a valid absolute project path.');
  }

  const root = fs.realpathSync(projectPath);

  if (!fs.statSync(root).isDirectory()) {
    throw new Error('Project path is not a directory.');
  }

  const file = path.join(root, 'package.json');

  if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) {
    throw new Error('A regular package.json file was not found.');
  }

  return { root, file };
}

function makeProposal(original) {
  const pkg = JSON.parse(original);

  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw new Error('Invalid package.json structure.');
  }

  pkg.scripts = pkg.scripts || {};

  if (pkg.scripts.test) {
    throw new Error('A test script already exists. No change required.');
  }

  pkg.scripts.test = 'node --test';

  return JSON.stringify(pkg, null, 2) + '\n';
}

// DEVMATE_READ_ONLY_DIAGNOSE_HELPER

function diagnoseProject(projectPath) {
  if (typeof projectPath !== 'string' || !path.isAbsolute(projectPath)) {
    throw new Error('Provide a valid absolute project folder path.');
  }

  const root = fs.realpathSync(projectPath);

  if (!fs.statSync(root).isDirectory()) {
    throw new Error('Project path is not a directory.');
  }

  const skipped = new Set([
    'node_modules', '.git', '.expo', '.next',
    'dist', 'build', 'coverage', '.gradle',
    '.idea', 'vendor'
  ]);

  const allowed = new Set([
    'package.json',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'app.json',
    'app.config.js',
    'app.config.ts',
    'tsconfig.json',
    'vite.config.js',
    'vite.config.ts',
    'next.config.js',
    'next.config.mjs',
    'next.config.ts',
    'webpack.config.js',
    'metro.config.js',
    'babel.config.js',
    'settings.gradle',
    'settings.gradle.kts',
    'build.gradle',
    'build.gradle.kts',
    'gradle.properties',
    'pom.xml',
    'Cargo.toml',
    'go.mod',
    'pyproject.toml',
    'requirements.txt'
  ]);

  const findings = [];
  const recommendations = [];
  const found = [];
  let scannedFiles = 0;

  const maxFiles = 1000;
  const maxDepth = 6;
  const maxBytes = 1024 * 1024;

  function add(severity, title, description, file, recommendation, evidence) {
    findings.push({
      severity,
      title,
      description,
      file,
      recommendation,
      ...(evidence ? { evidence } : {})
    });

    if (recommendation && !recommendations.includes(recommendation)) {
      recommendations.push(recommendation);
    }
  }

  function readJson(file) {
    const full = path.join(root, file);

    if (!fs.existsSync(full)) return null;

    try {
      const stat = fs.lstatSync(full);

      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
        throw new Error('File is not a regular file or exceeds the size limit.');
      }

      return JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch (error) {
      add(
        'HIGH',
        'Invalid configuration file',
        file + ' could not be parsed or safely inspected.',
        file,
        'Review and correct this configuration file.',
        error.message
      );
      return null;
    }
  }

  function walk(dir, depth) {
    if (depth > maxDepth || scannedFiles >= maxFiles) return;

    let entries;

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (scannedFiles >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;

      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!skipped.has(entry.name)) {
          walk(full, depth + 1);
        }
        continue;
      }

      if (!entry.isFile()) continue;

      scannedFiles++;

      if (allowed.has(entry.name)) {
        found.push(path.relative(root, full));
      }
    }
  }

  walk(root, 0);

  const pkg = readJson('package.json');
  const app = readJson('app.json');

  const names = new Set(found.map(x => path.basename(x)));

  const dependencies = {
    ...(pkg && pkg.dependencies || {}),
    ...(pkg && pkg.devDependencies || {})
  };

  const dependencyNames = Object.keys(dependencies);

  // Framework detection

  let framework = 'Not detected';

  if (dependencies.expo) {
    framework = 'Expo / React Native';
  } else if (dependencies.next) {
    framework = 'Next.js';
  } else if (dependencies.react) {
    framework = 'React';
  } else if (dependencies.vue) {
    framework = 'Vue';
  } else if (dependencies['@angular/core']) {
    framework = 'Angular';
  } else if (dependencies.vite) {
    framework = 'Vite';
  } else if (names.has('build.gradle') || names.has('build.gradle.kts')) {
    framework = 'Android / Gradle';
  } else if (names.has('pom.xml')) {
    framework = 'Java / Maven';
  } else if (names.has('Cargo.toml')) {
    framework = 'Rust';
  } else if (names.has('go.mod')) {
    framework = 'Go';
  } else if (names.has('pyproject.toml') || names.has('requirements.txt')) {
    framework = 'Python';
  }

  // Manifest validation

  if (pkg) {
    if (typeof pkg.name !== 'string' || !pkg.name.trim()) {
      add(
        'LOW',
        'Project name missing',
        'package.json does not declare a project name.',
        'package.json',
        'Add a valid project name if required by your workflow.'
      );
    }

    if (pkg.scripts && typeof pkg.scripts !== 'object') {
      add(
        'HIGH',
        'Invalid scripts configuration',
        'The scripts field must be an object.',
        'package.json',
        'Correct the scripts configuration.'
      );
    }

    const scripts = pkg.scripts || {};

    if (!scripts.build) {
      add(
        'INFO',
        'Build script not declared',
        'No build script was found in package.json.',
        'package.json',
        'Check whether this project requires a build script.'
      );
    }

    if (!scripts.test) {
      add(
        'INFO',
        'Test script not declared',
        'No test script was found in package.json.',
        'package.json',
        'Add a test script if automated tests are part of the project.'
      );
    }

    if (pkg.engines && pkg.engines.node) {
      const required = String(pkg.engines.node);
      const current = process.versions.node;

      add(
        'INFO',
        'Node.js engine requirement detected',
        'Project requires Node.js version range: ' + required +
          '. Local Agent is running Node.js ' + current + '.',
        'package.json',
        'Compare the project Node.js requirement with the version used for its build.',
        'Required: ' + required + '; Agent runtime: ' + current
      );
    }

    // Dependency declaration checks

    for (const [name, version] of Object.entries(dependencies)) {
      if (typeof version !== 'string' || !version.trim()) {
        add(
          'HIGH',
          'Invalid dependency declaration',
          'Dependency ' + name + ' has an empty or invalid version declaration.',
          'package.json',
          'Review the dependency version declaration.',
          name
        );
      }
    }

    if (dependencies.react && dependencies['react-dom']) {
      if (dependencies.react !== dependencies['react-dom']) {
        add(
          'MEDIUM',
          'React version declarations differ',
          'React and React DOM use different version declarations.',
          'package.json',
          'Check that React and React DOM versions are compatible.',
          'react: ' + dependencies.react +
            '; react-dom: ' + dependencies['react-dom']
        );
      }
    }

    if (dependencies.expo && !dependencies.react) {
      add(
        'HIGH',
        'React dependency missing',
        'Expo is declared but React is not directly declared.',
        'package.json',
        'Review the Expo and React dependency configuration.'
      );
    }

    if (dependencies.expo && !dependencies['react-native']) {
      add(
        'MEDIUM',
        'React Native dependency not declared',
        'Expo is present but react-native is not directly declared.',
        'package.json',
        'Check the React Native dependency expected by your Expo SDK.'
      );
    }

    if (dependencies.next && !dependencies.react) {
      add(
        'HIGH',
        'Next.js React dependency missing',
        'Next.js is declared but React is missing.',
        'package.json',
        'Review the Next.js and React dependencies.'
      );
    }

    // Lockfile checks

    const lockfiles = [
      'package-lock.json',
      'npm-shrinkwrap.json',
      'pnpm-lock.yaml',
      'yarn.lock'
    ].filter(file => names.has(file));

    if (lockfiles.length > 1) {
      add(
        'MEDIUM',
        'Multiple package-manager lockfiles',
        'More than one package-manager lockfile was detected.',
        'Project root',
        'Confirm the intended package manager and remove obsolete lockfiles after review.',
        lockfiles.join(', ')
      );
    }

    if (lockfiles.length === 0 && dependencyNames.length > 0) {
      add(
        'INFO',
        'Lockfile not detected',
        'Dependencies are declared but no supported lockfile was found.',
        'Project root',
        'Consider committing the lockfile for reproducible installations.'
      );
    }

    // package-lock comparison

    if (names.has('package-lock.json')) {
      const lock = readJson('package-lock.json');

      if (lock) {
        if (
          lock.lockfileVersion &&
          ![1, 2, 3].includes(Number(lock.lockfileVersion))
        ) {
          add(
            'MEDIUM',
            'Unusual npm lockfile version',
            'The npm lockfile uses an unrecognized lockfile version.',
            'package-lock.json',
            'Check npm compatibility with this lockfile.'
          );
        }

        const lockedRoot = lock.packages && lock.packages[''];

        if (lockedRoot && pkg) {
          const lockedDeps = {
            ...(lockedRoot.dependencies || {}),
            ...(lockedRoot.devDependencies || {})
          };

          for (const [name, version] of Object.entries(dependencies)) {
            if (
              lockedDeps[name] &&
              lockedDeps[name] !== version
            ) {
              add(
                'MEDIUM',
                'Dependency declaration differs from lockfile',
                name + ' has different declared and locked version ranges.',
                'package-lock.json',
                'Review package.json and package-lock.json consistency.',
                'Manifest: ' + version + '; Lockfile: ' + lockedDeps[name]
              );
            }
          }
        }
      }
    }

    if (!pkg.scripts || Object.keys(pkg.scripts).length === 0) {
      add(
        'INFO',
        'No npm scripts declared',
        'No scripts were found in package.json.',
        'package.json',
        'Check whether build, test and start scripts are needed.'
      );
    }
  }

  // Expo / React Native configuration

  if (dependencies.expo) {
    if (!app && !names.has('app.config.js') && !names.has('app.config.ts')) {
      add(
        'MEDIUM',
        'Expo app configuration not detected',
        'No app.json or app.config file was found.',
        'Project root',
        'Check whether the Expo project requires an app configuration file.'
      );
    }

    if (app && (!app.expo || typeof app.expo !== 'object')) {
      add(
        'HIGH',
        'Invalid Expo app configuration',
        'app.json does not contain a valid expo configuration object.',
        'app.json',
        'Review the Expo configuration structure.'
      );
    }

    if (app && app.expo && !app.expo.name) {
      add(
        'LOW',
        'Expo app name missing',
        'The Expo configuration does not declare an app name.',
        'app.json',
        'Add the required Expo app name.'
      );
    }

    if (app && app.expo && !app.expo.slug) {
      add(
        'LOW',
        'Expo slug missing',
        'The Expo configuration does not declare a slug.',
        'app.json',
        'Add a valid Expo slug.'
      );
    }

    if (app && app.expo && app.expo.sdkVersion) {
      add(
        'INFO',
        'Expo SDK version declaration found',
        'The app configuration declares SDK ' + app.expo.sdkVersion + '.',
        'app.json',
        'Check that the SDK declaration is compatible with installed Expo packages.'
      );
    }
  }

  if (dependencies['react-native'] && !dependencies.expo) {
    add(
      'INFO',
      'React Native project detected',
      'React Native is declared without Expo.',
      'package.json',
      'Check whether this project uses the React Native CLI workflow.'
    );
  }

  // Android / Gradle configuration

  const hasGradle =
    names.has('build.gradle') ||
    names.has('build.gradle.kts') ||
    names.has('settings.gradle') ||
    names.has('settings.gradle.kts');

  if (hasGradle) {
    const hasSettings =
      names.has('settings.gradle') ||
      names.has('settings.gradle.kts');

    const hasBuild =
      names.has('build.gradle') ||
      names.has('build.gradle.kts');

    if (!hasSettings) {
      add(
        'MEDIUM',
        'Gradle settings file not detected',
        'A Gradle build file exists but settings.gradle was not found.',
        'Android project',
        'Check the Gradle project structure.'
      );
    }

    if (!hasBuild) {
      add(
        'MEDIUM',
        'Gradle build file not detected',
        'Gradle settings exist but no build.gradle file was found.',
        'Android project',
        'Check the Android Gradle build configuration.'
      );
    }

    if (!names.has('gradle.properties')) {
      add(
        'INFO',
        'Gradle properties file not detected',
        'No gradle.properties file was found in the scanned project.',
        'Android project',
        'Check whether project-specific Gradle properties are required.'
      );
    }
  }

  // Project identification

  if (!pkg && framework === 'Not detected') {
    add(
      'INFO',
      'Project type not identified',
      'No supported project manifest was detected.',
      'Project root',
      'Select the actual project root folder.'
    );
  }

  if (scannedFiles >= maxFiles) {
    add(
      'INFO',
      'Scan file limit reached',
      'The scan stopped at its 1000-file safety limit.',
      'Project',
      'A larger project may need targeted inspection.'
    );
  }

  if (findings.length === 0) {
    add(
      'INFO',
      'No supported issues detected',
      'Static checks did not identify a supported configuration issue.',
      'Project',
      'Run the appropriate build and test checks separately when ready.'
    );
  }

  return {
    project: {
      name: pkg && pkg.name || path.basename(root),
      framework,
      version: pkg && pkg.version || 'Not declared'
    },
    scannedFiles,
    findings,
    recommendations,
    mode: 'read-only',
    disclaimer:
      'Static inspection only. No project commands were executed and no project files were modified.'
  };
}

// END DEVMATE_READ_ONLY_DIAGNOSE_HELPER

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;

  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return send(res, 403, { error: 'Origin not allowed.' }, origin);
  }

  if (req.method === 'OPTIONS') {
    if (!ALLOWED_ORIGINS.has(origin)) {
      return send(res, 403, { error: 'Origin not allowed.' }, origin);
    }

    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin'
    });

    return res.end();
  }

  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    return send(res, 401, { error: 'Unauthorized.' }, origin);
  }

  try {
    if (req.method === 'GET' && req.url === '/api/health') {
      return send(res, 200, {
        status: 'online',
        service: 'DevMate Local Agent',
        version: '1.9.1'
      }, origin);
    }

    if (req.method !== 'POST') {
      return send(res, 404, { error: 'Route not found.' }, origin);
    }

    const body = await readBody(req);

    // Do not expose local AI generation until the Local Agent can verify
    // the same Pro entitlement enforced by the hosted API.
    if (req.url === '/api/smart-fix/ai-generate') {
      return send(res, 403, {
        success: false,
        code: 'PRO_ENTITLEMENT_UNAVAILABLE',
        error: 'AI code generation is disabled in Local Agent mode until secure Pro subscription verification is available.'
      }, origin);
    }

    if (req.url === '/api/diagnose') {
      const report = diagnoseProject(body.projectPath);
      return send(res, 200, report, origin);
    }

    // DevMate AI Review: read-only code inspection using local Ollama.
    if (req.url === '/api/smart-fix/ai-review') {
      if (typeof body.projectPath !== 'string' || !path.isAbsolute(body.projectPath)) {
        return send(res, 400, { error: 'Enter a valid absolute project path.' }, origin);
      }

      if (typeof body.path !== 'string' || !body.path.trim() || path.isAbsolute(body.path)) {
        return send(res, 400, { error: 'Enter a valid relative file path.' }, origin);
      }

      const root = fs.realpathSync(body.projectPath);
      if (!fs.statSync(root).isDirectory()) {
        return send(res, 400, { error: 'Project path is not a directory.' }, origin);
      }

      const parts = body.path.replace(/\\/g, '/').split('/');
      if (parts.some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
        return send(res, 400, { error: 'Unsafe file path.' }, origin);
      }

      let target = root;
      for (const part of parts) {
        target = path.join(target, part);
        const stat = fs.lstatSync(target);
        if (stat.isSymbolicLink()) {
          return send(res, 400, { error: 'Symbolic links are not allowed.' }, origin);
        }
      }

      const resolved = fs.realpathSync(target);
      const relative = path.relative(root, resolved);

      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        return send(res, 400, { error: 'File must be inside the selected project.' }, origin);
      }

      const stat = fs.statSync(resolved);
      if (!stat.isFile() || stat.size > 1024 * 1024) {
        return send(res, 400, { error: 'Only regular files up to 1 MB are supported.' }, origin);
      }

      const content = fs.readFileSync(resolved, 'utf8');
      if (content.includes(String.fromCharCode(0))) {
        return send(res, 400, { error: 'Binary files are not supported.' }, origin);
      }

      const model = process.env.OLLAMA_MODEL || 'qwen2.5-coder:3b';
      const prompt = [
        'You are DevMate, an expert software reviewer.',
        'Review the supplied source file for genuine bugs, security risks and reliability problems.',
        'Do not rewrite the file.',
        'Do not invent issues.',
        'Return at most five findings.',
        'For each finding include severity, approximate line number, evidence and a practical recommendation.',
        'If no genuine issue is found, say so.',
        'Keep the response under 250 words.',
        '',
        'FILE: ' + body.path,
        '',
        'SOURCE CODE:',
        content
      ].join('\n');

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 300000);

      try {
        const response = await fetch('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            prompt,
            stream: false,
            options: { temperature: 0.1, num_ctx: 8192, num_predict: 500 }
          }),
          signal: controller.signal
        });

        const result = await response.json().catch(() => ({}));

        if (!response.ok || typeof result.response !== 'string') {
          return send(res, 502, {
            error: result.error || 'Local AI review failed.'
          }, origin);
        }

        return send(res, 200, {
          path: relative.split(path.sep).join('/'),
          model,
          review: result.response.trim(),
          readOnly: true,
          message: 'Review completed. No project files were changed.'
        }, origin);
      } catch (error) {
        return send(res, 502, {
          error: error.name === 'AbortError'
            ? 'AI review timed out.'
            : 'Cannot connect to Ollama: ' + error.message
        }, origin);
      } finally {
        clearTimeout(timeout);
      }
    }
    // Ollama local AI Smart Fix proposal. Never writes project files.
    if (req.url === '/api/smart-fix/ai-generate') {
      if (typeof body.projectPath !== 'string' || !path.isAbsolute(body.projectPath)) {
        return send(res, 400, { error: 'Enter a valid absolute project path.' }, origin);
      }

      if (typeof body.path !== 'string' || !body.path.trim() || path.isAbsolute(body.path)) {
        return send(res, 400, { error: 'Enter a valid relative file path.' }, origin);
      }

      if (typeof body.diagnosis !== 'string' || !body.diagnosis.trim() || body.diagnosis.length > 20000) {
        return send(res, 400, { error: 'Provide a diagnosis of up to 20000 characters.' }, origin);
      }

      const root = fs.realpathSync(body.projectPath);
      if (!fs.statSync(root).isDirectory()) {
        return send(res, 400, { error: 'Project path is not a directory.' }, origin);
      }

      const parts = body.path.replace(/\\/g, '/').split('/');
      if (parts.some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
        return send(res, 400, { error: 'Unsafe file path.' }, origin);
      }

      let target = root;
      for (const part of parts) {
        target = path.join(target, part);
        const stat = fs.lstatSync(target);
        if (stat.isSymbolicLink()) {
          return send(res, 400, { error: 'Symbolic links are not allowed.' }, origin);
        }
      }

      const resolved = fs.realpathSync(target);
      const relative = path.relative(root, resolved);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        return send(res, 400, { error: 'File must be inside the selected project.' }, origin);
      }

      const stat = fs.statSync(resolved);
      if (!stat.isFile() || stat.size > 1024 * 1024) {
        return send(res, 400, { error: 'Only regular files up to 1 MB are supported.' }, origin);
      }

      const originalContent = fs.readFileSync(resolved, 'utf8');
      if (originalContent.includes(String.fromCharCode(0))) {
        return send(res, 400, { error: 'Binary files are not supported.' }, origin);
      }

      const model = process.env.OLLAMA_MODEL || 'qwen2.5-coder:3b';
      const prompt = [
        'You are DevMate, a careful software repair assistant.',
        'Return ONLY valid JSON: {"patches":[{"find":"EXACT ORIGINAL TEXT","replace":"CORRECTED TEXT"}]}.',
        'Do not return a complete file, Markdown fences, or explanations.',
        'Return 1 to 10 small targeted patches only.',
        'Every find value must occur exactly once in the original file.',
        'Preserve unrelated code and behavior.',
        'Do not add secrets, telemetry, external network calls, or destructive operations.',
        'Use the diagnosis to fix only the relevant issue.',
        '',
        'DIAGNOSIS:',
        body.diagnosis,
        '',
        'FILE PATH:',
        body.path,
        '',
        'ORIGINAL FILE:',
        originalContent
      ].join('\n');

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 600000);

      try {
        const aiResponse = await fetch('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            prompt,
            stream: false,
            format: 'json',
            options: { temperature: 0, num_ctx: 8192, num_predict: 1200 }
          }),
          signal: controller.signal
        });

        const result = await aiResponse.json().catch(() => ({}));

        if (!aiResponse.ok) {
          return send(res, 502, {
            error: result.error || 'Ollama request failed. Check that Ollama and the model are running.'
          }, origin);
        }

        if (typeof result.response !== 'string' || !result.response.trim()) {
          return send(res, 502, { error: 'Ollama returned an empty proposal.' }, origin);
        }

        const proposedContent = applyAiPatches(originalContent, result.response, body.path);

        return send(res, 200, {
          path: relative.split(path.sep).join('/'),
          model,
          originalContent,
          proposedContent,
          requiresApproval: true,
          message: 'AI proposal only. No project file was changed.'
        }, origin);
      } catch (error) {
        console.error('[DevMate Ollama diagnostic]', error, error.cause || '');
        return send(res, 502, {
          error: error.name === 'AbortError'
            ? 'Ollama request timed out.'
            : 'Cannot connect to local Ollama: ' + error.message +
              (error.cause ? ' | Cause: ' + (error.cause.code || '') + ' ' + (error.cause.message || '') : '')
        }, origin);
      } finally {
        clearTimeout(timeout);
      }
    }

    // Read-only file loader used by Diagnosis -> Smart Fix draft preparation.
    // It only returns regular files located inside the selected project folder.
    if (req.url === '/api/smart-fix/read-file') {
      if (typeof body.projectPath !== 'string' || !path.isAbsolute(body.projectPath)) {
        return send(res, 400, { error: 'Enter a valid absolute project path.' }, origin);
      }
      if (typeof body.path !== 'string' || !body.path.trim() || path.isAbsolute(body.path)) {
        return send(res, 400, { error: 'Enter a valid project-relative file path.' }, origin);
      }

      const root = fs.realpathSync(body.projectPath);
      if (!fs.statSync(root).isDirectory()) {
        return send(res, 400, { error: 'Project path is not a directory.' }, origin);
      }

      const relativePath = normalizeProjectRelativePath(body.path);
      const segments = relativePath.split('/');
      if (segments.some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
        return send(res, 400, { error: 'Unsafe file path.' }, origin);
      }

      let current = root;
      for (const segment of segments) {
        current = path.join(current, segment);
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink()) {
          return send(res, 400, { error: 'Symbolic links are not allowed.' }, origin);
        }
      }

      const resolved = fs.realpathSync(current);
      const relativeCheck = path.relative(root, resolved);
      if (!relativeCheck || relativeCheck.startsWith('..') || path.isAbsolute(relativeCheck)) {
        return send(res, 400, { error: 'File must be inside the selected project folder.' }, origin);
      }

      const stat = fs.statSync(resolved);
      if (!stat.isFile() || stat.size > 1024 * 1024) {
        return send(res, 400, { error: 'Only regular files up to 1 MB can be loaded.' }, origin);
      }

      const content = fs.readFileSync(resolved, 'utf8');
      return send(res, 200, { path: relativeCheck.split(path.sep).join('/'), content, readOnly: true }, origin);
    }

    // Smart Fix Engine v1: multi-file preview, approval, apply and rollback.
    // These routes are separate from the legacy single-file /api/preview flow.
    if (req.url === '/api/smart-fix/preview') {
      const result = smartFix.preview(body.projectPath, body.changes);
      return send(res, 200, result, origin);
    }

    if (req.url === '/api/smart-fix/approve') {
      if (body.approved !== true) {
        return send(res, 400, {
          error: 'Explicit approval is required.'
        }, origin);
      }

      const result = smartFix.approve(body.previewId);
      return send(res, 200, result, origin);
    }

    if (req.url === '/api/smart-fix/apply') {
      const result = smartFix.apply(body.previewId);
      return send(res, 200, result, origin);
    }

    if (req.url === '/api/smart-fix/rollback') {
      if (body.approved !== true) {
        return send(res, 400, {
          error: 'Explicit rollback approval is required.'
        }, origin);
      }

      const result = smartFix.rollback(body.transactionId);
      return send(res, 200, result, origin);
    }

    if (req.url === '/api/preview') {
      const { file } = getProject(body.projectPath);
      const original = fs.readFileSync(file, 'utf8');
      const proposed = makeProposal(original);
      const id = crypto.randomUUID();

      if (!previews.set(id, {
        file, original, proposed, originalHash: hash(original),
        expires: Date.now() + 5 * 60 * 1000
      })) {
        return send(res, 429, { error: 'Local Agent preview capacity reached. Complete or allow an existing preview to expire before creating another.' }, origin);
      }

      return send(res, 200, {
        previewId: id,
        expiresInSeconds: 300,
        changes: [{
          file: 'package.json',
          action: 'Add test script',
          before: JSON.parse(original).scripts?.test || null,
          after: 'node --test'
        }],
        message: 'Preview only. No project files have been changed.'
      }, origin);
    }

    if (req.url === '/api/approve') {
      const item = previews.get(body.previewId);

      if (!item) {
        return send(res, 400, {
          error: 'Preview missing or expired. Create a new preview.'
        }, origin);
      }

      if (body.approved !== true) {
        return send(res, 400, {
          error: 'Explicit approval is required.'
        }, origin);
      }

      if (hash(fs.readFileSync(item.file, 'utf8')) !== item.originalHash) {
        previews.delete(body.previewId);
        return send(res, 409, {
          error: 'File changed since preview. Create a new preview.'
        }, origin);
      }

      if (rollbacks.size >= 20) {
        return send(res, 429, { error: 'Local Agent rollback capacity reached. Complete an existing rollback before applying another fix.' }, origin);
      }

      const backup = item.file + '.devmate-backup';

      if (fs.existsSync(backup)) {
        return send(res, 409, {
          error: 'Existing backup found. Resolve it before applying another fix.'
        }, origin);
      }

      fs.writeFileSync(backup, item.original, { flag: 'wx' });

      const temp = item.file + '.devmate-temp';

      try {
        fs.writeFileSync(temp, item.proposed, { flag: 'wx' });
        JSON.parse(fs.readFileSync(temp, 'utf8'));
        fs.renameSync(temp, item.file);
      } catch (error) {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
        throw error;
      }

      const rollbackId = crypto.randomUUID();

      if (!rollbacks.set(rollbackId, {
        file: item.file, backup, appliedHash: hash(item.proposed)
      })) {
        throw new Error('Rollback record capacity unexpectedly exhausted; backup retained for manual recovery.');
      }

      previews.delete(body.previewId);

      return send(res, 200, {
        success: true,
        rollbackId,
        updated: 'package.json',
        message: 'Approved fix applied and JSON verified. No commands were executed.'
      }, origin);
    }

    if (req.url === '/api/rollback') {
      const item = rollbacks.get(body.rollbackId);

      if (!item || body.approved !== true) {
        return send(res, 400, {
          error: 'Valid rollback ID and explicit approval required.'
        }, origin);
      }

      if (
        !fs.existsSync(item.backup) ||
        hash(fs.readFileSync(item.file, 'utf8')) !== item.appliedHash
      ) {
        return send(res, 409, {
          error: 'File changed after the fix or backup is unavailable. Manual review required.'
        }, origin);
      }

      const oldContent = fs.readFileSync(item.backup, 'utf8');
      JSON.parse(oldContent);

      const temp = item.file + '.devmate-rollback-temp';

      fs.writeFileSync(temp, oldContent, { flag: 'wx' });
      fs.renameSync(temp, item.file);
      fs.unlinkSync(item.backup);

      rollbacks.delete(body.rollbackId);

      return send(res, 200, {
        success: true,
        message: 'Rollback completed and original package.json restored.'
      }, origin);
    }

    return send(res, 404, { error: 'Route not found.' }, origin);

  } catch (error) {
    return send(res, 400, {
      error: error.message || 'Request failed.'
    }, origin);
  }
});

// Bound idle/slow HTTP connections and concurrent sockets for the local-only agent.
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.keepAliveTimeout = 5000;
server.maxConnections = 64;

loadAccessKey().then(() => {
  server.listen(PORT, HOST, () => {
    console.log('\nDevMate Local Agent v1.9.1');
    console.log(`Running: http://${HOST}:${PORT}`);
    console.log('\nAccess token loaded successfully. Value hidden.');
    console.log('\nPress Ctrl+C to stop.\n');
  });
}).catch(error => {
  console.error('Access-key initialization failed:', error.message);
  process.exitCode = 1;
});
