'use strict';

const crypto = require('node:crypto');

function validSignature(rawBody, signature, secret) {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(signature) ||
      typeof secret !== 'string' || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const supplied = Buffer.from(signature, 'hex');
  return supplied.length === expected.length && crypto.timingSafeEqual(expected, supplied);
}

async function handleRazorpayWebhook({ pool, rawBody, signature, secret, eventId }) {
  if (!validSignature(rawBody, signature, secret)) {
    return { status: 400, body: { success: false, error: 'Invalid webhook signature.' } };
  }
  if (typeof eventId !== 'string' || !eventId.trim() || eventId.length > 200) {
    return { status: 400, body: { success: false, error: 'Invalid webhook event ID.' } };
  }

  let event;
  try { event = JSON.parse(rawBody.toString('utf8')); }
  catch { return { status: 400, body: { success: false, error: 'Invalid webhook JSON.' } }; }

  // Acknowledge valid events that do not affect subscription activation.
  if (event.event !== 'payment.captured') {
    return { status: 200, body: { success: true, ignored: true } };
  }

  const payment = event.payload?.payment?.entity;
  if (!payment || typeof payment.id !== 'string' || !/^pay_[A-Za-z0-9]+$/.test(payment.id) ||
      typeof payment.order_id !== 'string' || !/^order_[A-Za-z0-9]+$/.test(payment.order_id) ||
      !Number.isSafeInteger(Number(payment.amount)) || typeof payment.currency !== 'string' ||
      payment.status !== 'captured') {
    return { status: 400, body: { success: false, error: 'Invalid captured-payment payload.' } };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const eventInsert = await client.query(
      `INSERT INTO payment_webhook_events(event_id,event_type)
       VALUES ($1,$2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [eventId.trim(), event.event]
    );
    if (eventInsert.rowCount === 0) {
      await client.query('COMMIT');
      return { status: 200, body: { success: true, duplicate: true } };
    }

    // Read the owner without locking the payment first. Browser verification
    // locks user then payment; using the same order here prevents a lock-order
    // inversion and a possible deadlock between verification and webhook flows.
    const found = await client.query(
      `SELECT p.id,p.user_id
       FROM payments p
       WHERE p.provider='razorpay' AND p.provider_order_id=$1
       LIMIT 1`,
      [payment.order_id]
    );
    const candidate = found.rows[0];
    if (!candidate) {
      await client.query('ROLLBACK');
      return { status: 404, body: { success: false, error: 'Payment order not found; provider may retry.' } };
    }
    // Serialize subscription expiry updates for the same user, then lock and
    // re-read the payment so all activation decisions use current row values.
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [candidate.user_id]);
    const locked = await client.query(
      `SELECT p.id,p.user_id,p.amount_paise,p.currency,p.status,p.provider_payment_id,u.email
       FROM payments p JOIN users u ON u.id=p.user_id
       WHERE p.id=$1 AND p.user_id=$2 AND p.provider='razorpay' AND p.provider_order_id=$3
       FOR UPDATE OF p`,
      [candidate.id, candidate.user_id, payment.order_id]
    );
    const row = locked.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return { status: 404, body: { success: false, error: 'Payment order not found; provider may retry.' } };
    }

    if (Number(row.amount_paise) !== Number(payment.amount) || row.currency !== payment.currency) {
      await client.query('ROLLBACK');
      return { status: 409, body: { success: false, error: 'Payment amount or currency mismatch.' } };
    }
    if (row.status === 'verified') {
      if (row.provider_payment_id !== payment.id) {
        await client.query('ROLLBACK');
        return { status: 409, body: { success: false, error: 'Order already used by another payment.' } };
      }
      await client.query('COMMIT');
      return { status: 200, body: { success: true, alreadyVerified: true } };
    }
    if (row.status !== 'pending') {
      await client.query('ROLLBACK');
      return { status: 409, body: { success: false, error: 'Payment is not pending.' } };
    }

    const updated = await client.query(
      `UPDATE payments SET status='verified',provider_payment_id=$1
       WHERE id=$2 AND status='pending'`,
      [payment.id, row.id]
    );
    if (updated.rowCount !== 1) {
      await client.query('ROLLBACK');
      return { status: 409, body: { success: false, error: 'Payment state changed; retry webhook.' } };
    }

    await client.query(
      `INSERT INTO subscriptions(user_id,plan,status,starts_at,expires_at)
       SELECT $1,'pro','active',s.start_at,s.start_at + INTERVAL '30 days'
       FROM (SELECT GREATEST(NOW(),COALESCE(MAX(expires_at),NOW())) AS start_at
             FROM subscriptions WHERE user_id=$1 AND plan='pro' AND status='active') s`,
      [row.user_id]
    );
    await client.query(
      `INSERT INTO payment_email_outbox(payment_id,user_id,email,template)
       VALUES ($1,$2,$3,'pro-activated')
       ON CONFLICT (payment_id,template) DO NOTHING`,
      [row.id, row.user_id, row.email]
    );
    await client.query('COMMIT');
    return { status: 200, body: { success: true, activated: true, emailQueued: true } };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { validSignature, handleRazorpayWebhook };
