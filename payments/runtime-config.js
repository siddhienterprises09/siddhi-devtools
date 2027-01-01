'use strict';

function getRazorpayConfig(env = process.env) {
  const keyId = typeof env.RAZORPAY_KEY_ID === 'string' ? env.RAZORPAY_KEY_ID.trim() : '';
  const keySecret = typeof env.RAZORPAY_KEY_SECRET === 'string' ? env.RAZORPAY_KEY_SECRET : '';
  const mode = typeof env.RAZORPAY_MODE === 'string' ? env.RAZORPAY_MODE.trim().toLowerCase() : '';

  if (!keyId || !keySecret) {
    return {
      ok: false,
      status: 503,
      code: 'PAYMENT_NOT_CONFIGURED',
      error: 'Razorpay test keys are not configured.'
    };
  }

  // Never allow the hosted checkout route to use live credentials.
  // Test mode must be explicit, and the key ID must be a Razorpay test key.
  if (mode !== 'test' || !/^rzp_test_[A-Za-z0-9]+$/.test(keyId)) {
    return {
      ok: false,
      status: 503,
      code: 'PAYMENT_TEST_MODE_REQUIRED',
      error: 'Payments are disabled until Razorpay test mode is explicitly configured.'
    };
  }

  return { ok: true, keyId, keySecret };
}

module.exports = { getRazorpayConfig };
