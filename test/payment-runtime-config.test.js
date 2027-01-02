'use strict';

const assert = require('node:assert/strict');
const { getRazorpayConfig } = require('../payments/runtime-config');

const validTest = {
  RAZORPAY_MODE: 'test',
  RAZORPAY_KEY_ID: 'rzp_test_example123',
  RAZORPAY_KEY_SECRET: 'test-secret'
};

const validLive = {
  RAZORPAY_MODE: 'live',
  RAZORPAY_KEY_ID: 'rzp_live_example123',
  RAZORPAY_KEY_SECRET: 'live-secret',
  RAZORPAY_LIVE_PAYMENTS_ENABLED: 'true'
};

assert.deepEqual(getRazorpayConfig({}), {
  ok: false,
  status: 503,
  code: 'PAYMENT_NOT_CONFIGURED',
  error: 'Razorpay payment credentials are not configured.'
});

const noExplicitMode = getRazorpayConfig({
  RAZORPAY_KEY_ID: validTest.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: validTest.RAZORPAY_KEY_SECRET
});
assert.equal(noExplicitMode.ok, false);
assert.equal(noExplicitMode.code, 'PAYMENT_MODE_REQUIRED');

const liveKeyBlockedInTestMode = getRazorpayConfig({
  ...validTest,
  RAZORPAY_KEY_ID: 'rzp_live_example123'
});
assert.equal(liveKeyBlockedInTestMode.ok, false);
assert.equal(liveKeyBlockedInTestMode.code, 'PAYMENT_TEST_KEY_REQUIRED');

const testKeyBlockedInLiveMode = getRazorpayConfig({
  ...validLive,
  RAZORPAY_KEY_ID: validTest.RAZORPAY_KEY_ID
});
assert.equal(testKeyBlockedInLiveMode.ok, false);
assert.equal(testKeyBlockedInLiveMode.code, 'PAYMENT_LIVE_KEY_REQUIRED');

const liveModeRequiresSecondOptIn = getRazorpayConfig({
  ...validLive,
  RAZORPAY_LIVE_PAYMENTS_ENABLED: 'false'
});
assert.equal(liveModeRequiresSecondOptIn.ok, false);
assert.equal(liveModeRequiresSecondOptIn.code, 'PAYMENT_LIVE_MODE_NOT_ENABLED');

const acceptedTest = getRazorpayConfig(validTest);
assert.equal(acceptedTest.ok, true);
assert.equal(acceptedTest.keyId, validTest.RAZORPAY_KEY_ID);
assert.equal(acceptedTest.keySecret, validTest.RAZORPAY_KEY_SECRET);
assert.equal(acceptedTest.mode, 'test');

const acceptedLive = getRazorpayConfig(validLive);
assert.equal(acceptedLive.ok, true);
assert.equal(acceptedLive.keyId, validLive.RAZORPAY_KEY_ID);
assert.equal(acceptedLive.keySecret, validLive.RAZORPAY_KEY_SECRET);
assert.equal(acceptedLive.mode, 'live');

console.log('Razorpay test/live mode gate tests passed.');
