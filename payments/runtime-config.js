'use strict';

function getRazorpayConfig(env = process.env) {
  const keyId = typeof env.RAZORPAY_KEY_ID === 'string' ? env.RAZORPAY_KEY_ID.trim() : '';
  const keySecret = typeof env.RAZORPAY_KEY_SECRET === 'string' ? env.RAZORPAY_KEY_SECRET.trim() : '';
  const mode = typeof env.RAZORPAY_MODE === 'string' ? env.RAZORPAY_MODE.trim().toLowerCase() : '';

  if (!keyId || !keySecret) {
    return {
      ok: false,
      status: 503,
      code: 'PAYMENT_NOT_CONFIGURED',
      error: 'Razorpay credentials are not configured.'
    };
  }

  if (mode !== 'test' && mode !== 'live') {
    return {
      ok: false,
      status: 503,
      code: 'PAYMENT_MODE_REQUIRED',
      error: 'Set RAZORPAY_MODE explicitly to test or live.'
    };
  }

  const expectedPrefix = mode === 'live' ? 'rzp_live_' : 'rzp_test_';
  if (!new RegExp('^' + expectedPrefix + '[A-Za-z0-9]+$').test(keyId)) {
    return {
      ok: false,
      status: 503,
      code: 'PAYMENT_MODE_KEY_MISMATCH',
      error: 'The Razorpay key ID does not match the explicitly selected payment mode.'
    };
  }

  return { ok: true, mode, keyId, keySecret };
}

module.exports = { getRazorpayConfig };
