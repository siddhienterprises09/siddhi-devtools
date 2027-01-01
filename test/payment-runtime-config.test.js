'use strict';

const assert = require('node:assert/strict');
const { getRazorpayConfig } = require('../payments/runtime-config');

const valid = {
  RAZORPAY_MODE: 'test',
  RAZORPAY_KEY_ID: 'rzp_test_example123',
  RAZORPAY_KEY_SECRET: 'test-secret'
};

assert.deepEqual(getRazorpayConfig({}), {
  ok: false,
  status: 503,
  code: 'PAYMENT_NOT_CONFIGURED',
  error: 'Razorpay test keys are not configured.'
});

const noExplicitMode = getRazorpayConfig({
  RAZORPAY_KEY_ID: valid.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: valid.RAZORPAY_KEY_SECRET
});
assert.equal(noExplicitMode.ok, false);
assert.equal(noExplicitMode.code, 'PAYMENT_TEST_MODE_REQUIRED');

const liveKeyBlocked = getRazorpayConfig({
  ...valid,
  RAZORPAY_KEY_ID: 'rzp_live_example123'
});
assert.equal(liveKeyBlocked.ok, false);
assert.equal(liveKeyBlocked.code, 'PAYMENT_TEST_MODE_REQUIRED');

const liveModeBlocked = getRazorpayConfig({
  ...valid,
  RAZORPAY_MODE: 'live'
});
assert.equal(liveModeBlocked.ok, false);
assert.equal(liveModeBlocked.code, 'PAYMENT_TEST_MODE_REQUIRED');

const accepted = getRazorpayConfig(valid);
assert.equal(accepted.ok, true);
assert.equal(accepted.keyId, valid.RAZORPAY_KEY_ID);
assert.equal(accepted.keySecret, valid.RAZORPAY_KEY_SECRET);

console.log('Razorpay test-mode gate tests passed.');
