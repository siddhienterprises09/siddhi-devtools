'use strict';

async function processProcessedRefundWebhook({ pool, event }) {
  if (event?.event !== 'refund.processed') {
    return { handled: false, reason: 'unsupported_event' };
  }

  const refund = event?.payload?.refund?.entity;
  const refundId = refund?.id;
  const providerPaymentId = refund?.payment_id;
  const amount = Number(refund?.amount);
  if (
    typeof refundId !== 'string' || !/^rfnd_[A-Za-z0-9]+$/.test(refundId) ||
    typeof providerPaymentId !== 'string' || !/^pay_[A-Za-z0-9]+$/.test(providerPaymentId) ||
    !Number.isSafeInteger(amount) || amount <= 0 ||
    refund?.status !== 'processed'
  ) {
    return { handled: false, reason: 'invalid_refund' };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT id,user_id,amount_paise,status
       FROM payments
       WHERE provider='razorpay' AND provider_payment_id=$1
       FOR UPDATE`,
      [providerPaymentId]
    );
    const payment = found.rows[0];
    if (!payment) {
      await client.query('COMMIT');
      return { handled: false, reason: 'payment_not_found' };
    }
    if (payment.status !== 'verified' && payment.status !== 'refunded') {
      await client.query('COMMIT');
      return { handled: false, reason: 'payment_not_verified' };
    }

    const inserted = await client.query(
      `INSERT INTO payment_refunds
       (payment_id,provider_refund_id,amount_paise,status)
       VALUES ($1,$2,$3,'processed')
       ON CONFLICT (provider_refund_id) DO NOTHING`,
      [payment.id, refundId, amount]
    );
    if (inserted.rowCount === 0) {
      const prior = await client.query(
        'SELECT payment_id,amount_paise FROM payment_refunds WHERE provider_refund_id=$1',
        [refundId]
      );
      const record = prior.rows[0];
      if (!record || Number(record.payment_id) !== Number(payment.id) ||
          Number(record.amount_paise) !== amount) {
        throw new Error('Refund identifier was previously recorded with conflicting payment details.');
      }
      await client.query('COMMIT');
      return { handled: true, duplicate: true, reason: 'refund_already_recorded' };
    }

    const total = await client.query(
      `SELECT COALESCE(SUM(amount_paise),0) AS refunded_paise
       FROM payment_refunds
       WHERE payment_id=$1 AND status='processed'`,
      [payment.id]
    );
    const refundedPaise = Number(total.rows[0]?.refunded_paise || 0);
    if (!Number.isSafeInteger(refundedPaise) || refundedPaise > Number(payment.amount_paise)) {
      throw new Error('Processed refunds exceed the original payment amount or are invalid.');
    }

    const fullyRefunded = refundedPaise === Number(payment.amount_paise);
    if (fullyRefunded) {
      await client.query(
        `UPDATE payments SET status='refunded'
         WHERE id=$1 AND status IN ('verified','refunded')`,
        [payment.id]
      );
      await client.query(
        `UPDATE subscriptions
         SET status='cancelled'
         WHERE source_payment_id=$1 AND plan='pro' AND status='active'`,
        [payment.id]
      );
    }

    await client.query('COMMIT');
    return { handled: true, refunded: true, fullyRefunded, refundedPaise };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { processProcessedRefundWebhook };
