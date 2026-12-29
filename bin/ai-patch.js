'use strict';

const path = require('path');
const vm = require('vm');
const espree = require('espree');
const eslintScope = require('eslint-scope');

const COMMON_GLOBALS = new Set([
  'console', 'globalThis', 'global',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'queueMicrotask', 'URL', 'URLSearchParams',
  'AbortController', 'AbortSignal', 'fetch',
  'TextEncoder', 'TextDecoder', 'Buffer',
  'process', 'require', 'module', 'exports',
  '__dirname', '__filename',
  'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet',
  'Symbol', 'Reflect', 'Proxy',
  'JSON', 'Math', 'Date', 'RegExp',
  'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'ReferenceError', 'EvalError', 'URIError',
  'Array', 'Object', 'Function', 'String', 'Number',
  'Boolean', 'BigInt', 'Intl',
  'ArrayBuffer', 'SharedArrayBuffer', 'DataView',
  'Atomics', 'Uint8Array', 'Uint8ClampedArray',
  'Int8Array', 'Uint16Array', 'Int16Array',
  'Uint32Array', 'Int32Array', 'Float32Array',
  'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'NaN', 'Infinity', 'undefined', 'eval',
  'decodeURI', 'decodeURIComponent',
  'encodeURI', 'encodeURIComponent',
  'window', 'document', 'navigator', 'location', 'history', 'screen',
  'localStorage', 'sessionStorage', 'performance', 'crypto',
  'requestAnimationFrame', 'cancelAnimationFrame', 'Image', 'File', 'Blob',
  'FormData', 'XMLHttpRequest', 'WebSocket', 'Event', 'CustomEvent',
  'HTMLElement', 'Element', 'Node', 'MutationObserver', 'IntersectionObserver',
  'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate',
  'alert', 'confirm', 'prompt', 'atob', 'btoa', 'self', 'window',
  '__DEV__', 'Platform', 'NativeModules', 'AppState', 'Dimensions', 'PixelRatio'
]);

function checkUndefinedIdentifiers(source, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const sourceType = ext === '.mjs' ? 'module' : 'script';

  const ast = espree.parse(source, {
    ecmaVersion: 2022,
    sourceType,
    loc: true,
    range: true
  });

  const manager = eslintScope.analyze(ast, {
    ecmaVersion: 2022,
    sourceType,
    optimistic: false,
    ignoreEval: false
  });

  const unresolved = new Map();

  for (const ref of manager.globalScope.through) {
    const name = ref.identifier.name;

    if (!COMMON_GLOBALS.has(name)) {
      const line = ref.identifier.loc.start.line;
      const column = ref.identifier.loc.start.column + 1;
      unresolved.set(name, `${name} (line ${line}, column ${column})`);
    }
  }

  if (unresolved.size) {
    throw new Error(
      'Undefined identifier(s) in AI proposal: ' +
      [...unresolved.values()].join(', ')
    );
  }
}

function applyAiPatches(originalContent, rawResponse, filePath) {
  if (
    typeof originalContent !== 'string' ||
    typeof rawResponse !== 'string' ||
    typeof filePath !== 'string'
  ) {
    throw new Error('Invalid input.');
  }

  let raw = rawResponse.trim();

  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) raw = fenced[1].trim();

  let data;

  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('AI returned invalid patch JSON');
  }

  if (
    !data ||
    !Array.isArray(data.patches) ||
    data.patches.length === 0 ||
    data.patches.length > 10
  ) {
    throw new Error('Invalid or empty patch list.');
  }

  let out = originalContent;

  for (const p of data.patches) {
    if (
      !p ||
      typeof p.find !== 'string' ||
      !p.find.length ||
      typeof p.replace !== 'string'
    ) {
      throw new Error('Invalid patch entry.');
    }

    const i = out.indexOf(p.find);

    if (i === -1 || out.indexOf(p.find, i + 1) !== -1) {
      throw new Error(
        'Patch must match exactly once: ' + filePath
      );
    }

    out =
      out.slice(0, i) +
      p.replace +
      out.slice(i + p.find.length);
  }

  const ext = path.extname(filePath).toLowerCase();

  if (['.js', '.cjs', '.mjs'].includes(ext)) {
    if (ext !== '.mjs') {
      new vm.Script(out, { filename: filePath });
    }

    checkUndefinedIdentifiers(out, filePath);
  } else if (ext === '.json') {
    JSON.parse(out);
  }

  return out;
}

module.exports = { applyAiPatches, checkUndefinedIdentifiers };