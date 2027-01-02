'use strict';

const crypto = require('node:crypto');

function verifyRazorpayWebhookSignature(rawBody, signature, secret) {
  if (
    !(typeof rawBody === 'string' || Buffer.isBuffer(rawBody)) ||
    typeof signature !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(signature) ||
    typeof secret !== 'string' ||
    !secret
  ) return false;

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(signature, 'hex');
  return received.length === expected.length &&
    crypto.timingSafeEqual(received, expected);
}

async function activateCapturedPaymentFromWebhook({ pool, event }) {
  if (event?.event !== 'payment.captured') {
    return { handled: false, reason: 'unsupported_event' };
  }

  const payment = event?.payload?.payment?.entity;
  const order = event?.payload?.order?.entity;
  // If Razorpay supplies both payment and order entities, they must agree.
  // Never activate a database order using a conflicting secondary order entity.
  if (payment?.order_id && order?.id && payment.order_id !== order.id) {
    return { handled: false, reason: 'order_id_mismatch' };
  }

  const orderId = payment?.order_id || order?.id;
  const paymentId = payment?.id;

  if (
    typeof orderId !== 'string' || !/^order_[A-Za-z0-9]+$/.test(orderId) ||
    typeof paymentId !== 'string' || !/^pay_[A-Za-z0-9]+$/.test(paymentId) ||
    (payment?.status !== 'captured' && payment?.captured !== true) ||
    !Number.isSafeInteger(Number(payment?.amount)) ||
    typeof payment?.currency !== 'string'
  ) {
    return { handled: false, reason: 'invalid_or_uncaptured_payment' };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const match = await client.query(
      `SELECT id,user_id
       FROM payments
       WHERE provider='razorpay' AND provider_order_id=$1
       LIMIT 1`,
      [orderId]
    );
    const paymentRecord = match.rows[0];
    if (!paymentRecord) {
      await client.query('COMMIT');
      return { handled: false, reason: 'payment_order_not_found' };
    }

    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [paymentRecord.user_id]);
    const locked = await client.query(
      `SELECT status,provider_payment_id,amount_paise,currency
       FROM payments
       WHERE id=$1 AND user_id=$2
       FOR UPDATE`,
      [paymentRecord.id, paymentRecord.user_id]
    );
    const current = locked.rows[0];
    if (!current) throw new Error('Payment record disappeared during webhook processing.');

    if (current.status === 'verified') {
      await client.query('COMMIT');
      return {
        handled: current.provider_payment_id === paymentId,
        duplicate: current.provider_payment_id === paymentId,
        reason: current.provider_payment_id === paymentId ? 'already_verified' : 'order_already_used'
      };
    }

    if (current.status !== 'pending') {
      await client.query('COMMIT');
      return { handled: false, reason: 'payment_not_pending' };
    }

    if (
      Number(current.amount_paise) !== Number(payment.amount) ||
      current.currency !== payment.currency ||
      Number(current.amount_paise) !== 49900 ||
      current.currency !== 'INR'
    ) {
      await client.query('COMMIT');
      return { handled: false, reason: 'payment_details_mismatch' };
    }

    const updated = await client.query(
      `UPDATE payments SET status='verified',provider_payment_id=$1
       WHERE id=$2 AND user_id=$3 AND status='pending'`,
      [paymentId, paymentRecord.id, paymentRecord.user_id]
    );
    if (updated.rowCount !== 1) throw new Error('Payment webhook update did not affect exactly one record.');

    await client.query(
      `INSERT INTO subscriptions(user_id,plan,status,starts_at,expires_at,source_payment_id)
       SELECT $1,'pro','active',
         GREATEST(NOW(),COALESCE((
           SELECT MAX(expires_at) FROM subscriptions
           WHERE user_id=$1 AND plan='pro' AND status='active'
         ),NOW())),
         GREATEST(NOW(),COALESCE((
           SELECT MAX(expires_at) FROM subscriptions
           WHERE user_id=$1 AND plan='pro' AND status='active'
         ),NOW()))+INTERVAL '30 days',
         $2`,
      [paymentRecord.user_id, paymentRecord.id]
    );

    await client.query('COMMIT');
    return { handled: true, activated: true };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  verifyRazorpayWebhookSignature,
  activateCapturedPaymentFromWebhook
};
