'use strict';

const crypto = require('node:crypto');
const { queueProActivation } = require('./activation-service');
const { isCurrentProPrice, ORDER_AMOUNT_PAISE } = require('./order-service');

function validSignature(rawBody, signature, secret) {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(signature) ||
      typeof secret !== 'string' || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const supplied = Buffer.from(signature, 'hex');
  return supplied.length === expected.length && crypto.timingSafeEqual(expected, supplied);
}

const ID = {
  payment: /^pay_[A-Za-z0-9]+$/,
  order: /^order_[A-Za-z0-9]+$/,
  refund: /^rfnd_[A-Za-z0-9]+$/,
  dispute: /^disp_[A-Za-z0-9]+$/
};

async function handleRazorpayWebhook({ pool, rawBody, signature, secret, eventId }) {
  if (!validSignature(rawBody, signature, secret))
    return { status: 400, body: { success: false, error: 'Invalid webhook signature.' } };
  if (typeof eventId !== 'string' || !eventId.trim() || eventId.length > 200)
    return { status: 400, body: { success: false, error: 'Invalid webhook event ID.' } };

  let event;
  try { event = JSON.parse(rawBody.toString('utf8')); }
  catch { return { status: 400, body: { success: false, error: 'Invalid webhook JSON.' } }; }

  const type = event.event;
  const supported = new Set([
    'payment.captured', 'refund.processed',
    'payment.dispute.created', 'payment.dispute.under_review',
    'payment.dispute.action_required', 'payment.dispute.won',
    'payment.dispute.lost', 'payment.dispute.closed'
  ]);
  if (!supported.has(type))
    return { status: 200, body: { success: true, ignored: true } };

  const entity = type === 'payment.captured'
    ? event.payload?.payment?.entity
    : type === 'refund.processed'
      ? event.payload?.refund?.entity
      : event.payload?.dispute?.entity;

  if (!entity || typeof entity.payment_id !== 'string' && type !== 'payment.captured')
    return { status: 400, body: { success: false, error: 'Invalid payment lifecycle payload.' } };

  if (type === 'payment.captured') {
    if (typeof entity.id !== 'string' || !ID.payment.test(entity.id) ||
        typeof entity.order_id !== 'string' || !ID.order.test(entity.order_id) ||
        !Number.isSafeInteger(Number(entity.amount)) || Number(entity.amount) <= 0 ||
        typeof entity.currency !== 'string' || entity.status !== 'captured')
      return { status: 400, body: { success: false, error: 'Invalid captured-payment payload.' } };
  } else if (!ID.payment.test(entity.payment_id)) {
    return { status: 400, body: { success: false, error: 'Invalid payment reference in lifecycle event.' } };
  }

  if (type === 'refund.processed' &&
      (typeof entity.id !== 'string' || !ID.refund.test(entity.id) ||
       !Number.isSafeInteger(Number(entity.amount)) || Number(entity.amount) <= 0 ||
       typeof entity.currency !== 'string' || entity.status !== 'processed')) {
    return { status: 400, body: { success: false, error: 'Invalid processed-refund payload.' } };
  }
  if (type.startsWith('payment.dispute.') &&
      (typeof entity.id !== 'string' || !ID.dispute.test(entity.id))) {
    return { status: 400, body: { success: false, error: 'Invalid dispute payload.' } };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const eventInsert = await client.query(
      `INSERT INTO payment_webhook_events(event_id,event_type)
       VALUES ($1,$2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [eventId.trim(), type]
    );
    if (eventInsert.rowCount === 0) {
      await client.query('COMMIT');
      return { status: 200, body: { success: true, duplicate: true } };
    }

    let candidate;
    if (type === 'payment.captured') {
      const found = await client.query(
        `SELECT p.id,p.user_id FROM payments p
         WHERE p.provider='razorpay' AND p.provider_order_id=$1 LIMIT 1`,
        [entity.order_id]
      );
      candidate = found.rows[0];
    } else {
      const found = await client.query(
        `SELECT p.id,p.user_id FROM payments p
         WHERE p.provider='razorpay' AND p.provider_payment_id=$1 LIMIT 1`,
        [entity.payment_id]
      );
      candidate = found.rows[0];
    }
    if (!candidate) {
      await client.query('ROLLBACK');
      return { status: 404, body: { success: false, error: 'Payment not found; provider may retry.' } };
    }

    // Consistent lock order: user first, then payment.
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [candidate.user_id]);
    const locked = await client.query(
      `SELECT p.id,p.user_id,p.amount_paise,p.currency,p.status,p.provider_payment_id,
              p.provider_order_id,u.email
       FROM payments p JOIN users u ON u.id=p.user_id
       WHERE p.id=$1 AND p.user_id=$2 FOR UPDATE OF p`,
      [candidate.id, candidate.user_id]
    );
    const row = locked.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return { status: 404, body: { success: false, error: 'Payment not found; provider may retry.' } };
    }

    if (type === 'payment.captured') {
      if (Number(row.amount_paise) !== Number(entity.amount) || row.currency !== entity.currency) {
        await client.query('ROLLBACK');
        return { status: 409, body: { success: false, error: 'Payment amount or currency mismatch.' } };
      }
      // Validate the stored plan price before either the pending or
      // already-verified path. Older verified records must not enqueue a
      // fresh activation when a delayed webhook is replayed after a price change.
      if (!isCurrentProPrice(row)) {
        // Persist the exception in the same transaction as the webhook event.
        // Razorpay will not need to retry after the 200 response: operators can
        // still find every captured stale-price payment in this durable queue.
        const reconciliation = await client.query(
          `INSERT INTO payment_reconciliation_cases
             (event_id,event_type,payment_id,provider_order_id,provider_payment_id,
              stored_amount_paise,stored_currency,provider_amount_paise,provider_currency,
              expected_amount_paise,payment_status,reason_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (event_id) DO NOTHING
           RETURNING id`,
          [
            eventId.trim(), type, row.id, entity.order_id, entity.id,
            Number(row.amount_paise), row.currency, Number(entity.amount), entity.currency,
            ORDER_AMOUNT_PAISE, row.status, 'stored_price_superseded'
          ]
        );
        if (reconciliation.rowCount !== 1) {
          throw new Error('Payment reconciliation case could not be persisted.');
        }
        await client.query('COMMIT');
        return {
          status: 200,
          body: {
            success: true,
            activated: false,
            manualReviewRequired: true,
            reconciliationRecorded: true,
            code: 'PAYMENT_PRICE_REQUIRES_RECONCILIATION'
          }
        };
      }
      if (row.status === 'verified') {
        if (row.provider_payment_id !== entity.id) {
          await client.query('ROLLBACK');
          return { status: 409, body: { success: false, error: 'Order already used by another payment.' } };
        }
        // Backfill any missing activation email outbox row for browser-first
        // verification. Both writes are idempotent and stay in this transaction.
        await queueProActivation(client, {
          userId: row.user_id,
          paymentId: row.id,
          email: row.email
        });
        await client.query('COMMIT');
        return { status: 200, body: { success: true, alreadyVerified: true, emailQueued: true } };
      }
      if (row.status !== 'pending') {
        await client.query('ROLLBACK');
        return { status: 409, body: { success: false, error: 'Payment is not pending.' } };
      }
      const updated = await client.query(
        `UPDATE payments SET status='verified',provider_payment_id=$1
         WHERE id=$2 AND status='pending'`,
        [entity.id, row.id]
      );
      if (updated.rowCount !== 1) {
        await client.query('ROLLBACK');
        return { status: 409, body: { success: false, error: 'Payment state changed; retry webhook.' } };
      }
      await queueProActivation(client, {
        userId: row.user_id,
        paymentId: row.id,
        email: row.email
      });
      await client.query('COMMIT');
      return { status: 200, body: { success: true, activated: true, emailQueued: true } };
    }

    if (row.status !== 'verified' && row.status !== 'refunded') {
      await client.query('ROLLBACK');
      return { status: 409, body: { success: false, error: 'Payment is not verified.' } };
    }

    if (type === 'refund.processed') {
      if (row.currency !== entity.currency) {
        await client.query('ROLLBACK');
        return { status: 409, body: { success: false, error: 'Refund currency mismatch.' } };
      }
      const refundInsert = await client.query(
        `INSERT INTO payment_refunds(refund_id,payment_id,amount_paise,currency,status)
         VALUES ($1,$2,$3,$4,'processed')
         ON CONFLICT (refund_id) DO NOTHING
         RETURNING refund_id,payment_id,amount_paise,currency,status`,
        [entity.id, row.id, Number(entity.amount), entity.currency]
      );
      if (refundInsert.rowCount === 0) {
        const existingRefund = await client.query(
          `SELECT payment_id,amount_paise,currency,status
           FROM payment_refunds WHERE refund_id=$1 FOR UPDATE`,
          [entity.id]
        );
        const existing = existingRefund.rows[0];
        if (!existing || String(existing.payment_id) !== String(row.id) ||
            Number(existing.amount_paise) !== Number(entity.amount) ||
            existing.currency !== entity.currency || existing.status !== 'processed') {
          await client.query('ROLLBACK');
          return { status: 409, body: { success: false, error: 'Refund ID is already associated with different payment data.' } };
        }
      }
      const totals = await client.query(
        `SELECT COALESCE(SUM(amount_paise),0) AS refunded_paise
         FROM payment_refunds WHERE payment_id=$1 AND status='processed'`,
        [row.id]
      );
      const refundedTotal = Number(totals.rows[0]?.refunded_paise || 0);
      if (!Number.isSafeInteger(refundedTotal) || refundedTotal > Number(row.amount_paise)) {
        await client.query('ROLLBACK');
        return { status: 409, body: { success: false, error: 'Cumulative refunds exceed the original payment amount; manual reconciliation is required.' } };
      }
      const fullyRefunded = refundedTotal === Number(row.amount_paise);
      if (fullyRefunded) {
        await client.query(`UPDATE payments SET status='refunded' WHERE id=$1`, [row.id]);
        await client.query(
          `UPDATE subscriptions SET status='cancelled'
           WHERE payment_id=$1 AND status IN ('active','suspended')`,
          [row.id]
        );
      }
      await client.query('COMMIT');
      return { status: 200, body: { success: true, refundRecorded: true, fullyRefunded } };
    }

    const disputeStatus = type === 'payment.dispute.created' ? 'open'
      : type === 'payment.dispute.under_review' ? 'under_review'
        : type === 'payment.dispute.action_required' ? 'action_required'
          : type === 'payment.dispute.won' ? 'won'
            : type === 'payment.dispute.lost' ? 'lost' : 'closed';
    const existingDisputeResult = await client.query(
      `SELECT payment_id,status FROM payment_disputes
       WHERE dispute_id=$1 FOR UPDATE`,
      [entity.id]
    );
    const existingDispute = existingDisputeResult.rows[0];
    if (existingDispute && String(existingDispute.payment_id) !== String(row.id)) {
      await client.query('ROLLBACK');
      return { status: 409, body: { success: false, error: 'Dispute ID is already associated with another payment.' } };
    }

    // Provider retries or delayed deliveries must not regress a dispute after
    // a terminal outcome. A later explicit win/loss may resolve a prior
    // 'closed' state, but non-terminal events cannot overwrite any terminal
    // state and conflicting win/loss outcomes cannot overwrite each other.
    const terminal = new Set(['won', 'lost', 'closed']);
    if (existingDispute && terminal.has(existingDispute.status) &&
        (['open', 'under_review', 'action_required'].includes(disputeStatus) ||
         (['won', 'lost'].includes(existingDispute.status) &&
          disputeStatus !== existingDispute.status))) {
      await client.query('COMMIT');
      return { status: 200, body: { success: true, disputeStatus: existingDispute.status, staleEventIgnored: true } };
    }

    const disputeInsert = await client.query(
      `INSERT INTO payment_disputes(dispute_id,payment_id,status)
       VALUES ($1,$2,$3)
       ON CONFLICT (dispute_id) DO UPDATE SET status=EXCLUDED.status,updated_at=NOW()
       WHERE payment_disputes.payment_id=EXCLUDED.payment_id
       RETURNING dispute_id`,
      [entity.id, row.id, disputeStatus]
    );
    if (disputeInsert.rowCount !== 1) {
      await client.query('ROLLBACK');
      return { status: 409, body: { success: false, error: 'Dispute lifecycle record could not be safely associated.' } };
    }

    if (['open', 'under_review', 'action_required'].includes(disputeStatus)) {
      await client.query(
        `UPDATE subscriptions SET status='suspended'
         WHERE payment_id=$1 AND status='active'`,
        [row.id]
      );
    } else if (disputeStatus === 'lost') {
      await client.query(
        `UPDATE subscriptions SET status='cancelled'
         WHERE payment_id=$1 AND status IN ('active','suspended')`,
        [row.id]
      );
    } else if (disputeStatus === 'won') {
      const refundTotals = await client.query(
        `SELECT COALESCE(SUM(amount_paise),0) AS refunded_paise
         FROM payment_refunds WHERE payment_id=$1 AND status='processed'`,
        [row.id]
      );
      const otherOpen = await client.query(
        `SELECT COUNT(*)::int AS unresolved
         FROM payment_disputes
         WHERE payment_id=$1 AND status IN ('open','under_review','action_required')`,
        [row.id]
      );
      if (Number(refundTotals.rows[0]?.refunded_paise || 0) < Number(row.amount_paise) &&
          Number(otherOpen.rows[0]?.unresolved || 0) === 0) {
        await client.query(
          `UPDATE subscriptions SET status='active'
           WHERE payment_id=$1 AND status='suspended'
             AND starts_at <= NOW() AND expires_at > NOW()`,
          [row.id]
        );
      } else if (Number(refundTotals.rows[0]?.refunded_paise || 0) >= Number(row.amount_paise)) {
        await client.query(
          `UPDATE subscriptions SET status='cancelled'
           WHERE payment_id=$1 AND status='suspended'`,
          [row.id]
        );
      }
    }
    // A "closed" dispute is not treated as a win: keep any suspension in place
    // until Razorpay sends an explicit won/lost outcome.
    await client.query('COMMIT');
    return { status: 200, body: { success: true, disputeStatus } };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { validSignature, handleRazorpayWebhook };
