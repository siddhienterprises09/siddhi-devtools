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
      error: 'Razorpay payment credentials are not configured.'
    };
  }

  if (mode !== 'test' && mode !== 'live') {
    return {
      ok: false,
      status: 503,
      code: 'PAYMENT_MODE_REQUIRED',
      error: 'Payments are disabled until Razorpay test or live mode is explicitly configured.'
    };
  }

  if (mode === 'test' && !/^rzp_test_[A-Za-z0-9]+$/.test(keyId)) {
    return {
      ok: false,
      status: 503,
      code: 'PAYMENT_TEST_KEY_REQUIRED',
      error: 'Test mode requires a Razorpay test key ID.'
    };
  }

  if (mode === 'live') {
    if (!/^rzp_live_[A-Za-z0-9]+$/.test(keyId)) {
      return {
        ok: false,
        status: 503,
        code: 'PAYMENT_LIVE_KEY_REQUIRED',
        error: 'Live mode requires a Razorpay live key ID.'
      };
    }

    // A second explicit opt-in prevents live checkout from being enabled
    // merely by changing or copying the payment credentials.
    if (String(env.RAZORPAY_LIVE_PAYMENTS_ENABLED || '').trim().toLowerCase() !== 'true') {
      return {
        ok: false,
        status: 503,
        code: 'PAYMENT_LIVE_MODE_NOT_ENABLED',
        error: 'Live payments remain disabled until the explicit live-payment switch is enabled.'
      };
    }
  }

  return { ok: true, keyId, keySecret, mode };
}

module.exports = { getRazorpayConfig };
