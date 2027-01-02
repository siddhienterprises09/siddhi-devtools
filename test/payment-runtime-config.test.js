'use strict';

const assert = require('node:assert/strict');
const { getRazorpayConfig } = require('../payments/runtime-config');

const testConfig = {
  RAZORPAY_MODE: 'test',
  RAZORPAY_KEY_ID: 'rzp_test_example123',
  RAZORPAY_KEY_SECRET: 'test-secret'
};

const liveConfig = {
  RAZORPAY_MODE: 'live',
  RAZORPAY_KEY_ID: 'rzp_live_example123',
  RAZORPAY_KEY_SECRET: 'live-secret'
};

assert.deepEqual(getRazorpayConfig({}), {
  ok: false,
  status: 503,
  code: 'PAYMENT_NOT_CONFIGURED',
  error: 'Razorpay credentials are not configured.'
});

const noExplicitMode = getRazorpayConfig({
  RAZORPAY_KEY_ID: testConfig.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: testConfig.RAZORPAY_KEY_SECRET
});
assert.equal(noExplicitMode.ok, false);
assert.equal(noExplicitMode.code, 'PAYMENT_MODE_REQUIRED');

const mismatchedKey = getRazorpayConfig({
  ...testConfig,
  RAZORPAY_KEY_ID: 'rzp_live_example123'
});
assert.equal(mismatchedKey.ok, false);
assert.equal(mismatchedKey.code, 'PAYMENT_MODE_KEY_MISMATCH');

const mismatchedLiveKey = getRazorpayConfig({
  ...liveConfig,
  RAZORPAY_KEY_ID: 'rzp_test_example123'
});
assert.equal(mismatchedLiveKey.ok, false);
assert.equal(mismatchedLiveKey.code, 'PAYMENT_MODE_KEY_MISMATCH');

const acceptedTest = getRazorpayConfig(testConfig);
assert.equal(acceptedTest.ok, true);
assert.equal(acceptedTest.mode, 'test');
assert.equal(acceptedTest.keyId, testConfig.RAZORPAY_KEY_ID);
assert.equal(acceptedTest.keySecret, testConfig.RAZORPAY_KEY_SECRET);

const acceptedLive = getRazorpayConfig(liveConfig);
assert.equal(acceptedLive.ok, true);
assert.equal(acceptedLive.mode, 'live');
assert.equal(acceptedLive.keyId, liveConfig.RAZORPAY_KEY_ID);
assert.equal(acceptedLive.keySecret, liveConfig.RAZORPAY_KEY_SECRET);

const trimmedCredentials = getRazorpayConfig({
  RAZORPAY_MODE: ' LIVE ',
  RAZORPAY_KEY_ID: ' rzp_live_example123 ',
  RAZORPAY_KEY_SECRET: ' live-secret '
});
assert.equal(trimmedCredentials.ok, true);
assert.equal(trimmedCredentials.keyId, 'rzp_live_example123');
assert.equal(trimmedCredentials.keySecret, 'live-secret');

console.log('Razorpay explicit-mode and key-prefix configuration tests passed.');
