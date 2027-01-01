'use strict';

const SEMVER =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function isAllowedPackageVersion(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 214) return false;
  if (SEMVER.test(value)) return true;
  // npm dist-tags must be simple labels, not version/range-like strings.
  return /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/.test(value) &&
    !/^v?[0-9]/i.test(value);
}

module.exports = isAllowedPackageVersion;
