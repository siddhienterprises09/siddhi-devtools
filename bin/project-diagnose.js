const fs = require('fs');
const path = require('path');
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


module.exports = { diagnoseProject };
