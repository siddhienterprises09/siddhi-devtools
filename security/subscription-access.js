'use strict';
function hasActiveProSubscription(row, now = Date.now()) {
  if (!row || row.plan !== 'pro' || row.status !== 'active') return false;
  const startsAt = row.starts_at ? new Date(row.starts_at).getTime() : NaN;
  const expiresAt = row.expires_at ? new Date(row.expires_at).getTime() : NaN;
  return Number.isFinite(startsAt) && Number.isFinite(expiresAt) && startsAt <= now && expiresAt > now;
}
function findActiveProSubscription(rows, now = Date.now()) {
  if (!Array.isArray(rows)) return null;
  return rows.find(row => hasActiveProSubscription(row, now)) || null;
}
module.exports = { hasActiveProSubscription, findActiveProSubscription };
