'use strict';

// Test-only preload used by the isolated payment verification integration test.
// It intercepts only the Razorpay payment lookup and never contacts the provider.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input && input.url;
  if (
    typeof url === 'string' &&
    /^https:\/\/api\.razorpay\.com\/v1\/payments\/pay_[A-Za-z0-9]+$/.test(url)
  ) {
    const paymentId = url.split('/').pop();
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: paymentId,
        order_id: process.env.PAYMENT_VERIFY_MOCK_ORDER_ID,
        status: 'captured',
        amount: 49900,
        currency: 'INR'
      })
    };
  }
  return originalFetch(input, init);
};
