'use strict';

const crypto = require('node:crypto');

const ORDER_AMOUNT_PAISE = 49900;
const RAZORPAY_BASE_URL = 'https://api.razorpay.com/v1';

function isCurrentProPrice(payment) {
  return Number(payment.amount_paise) === ORDER_AMOUNT_PAISE && payment.currency === 'INR';
}

function basicAuthorization(keyId, keySecret) {
  return 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64');
}

function makeReceipt() {
  return 'dm_' + crypto.randomBytes(16).toString('hex');
}

async function readJson(response) {
  return response.json().catch(() => ({}));
}

async function createPaymentOrder({
  pool,
  userId,
  keyId,
  keySecret,
  fetchImpl = fetch
}) {
  // Serialize order creation per account. Reuse an existing pending record
  // so parallel tabs/devices cannot create separate provider orders.
  const client = await pool.connect();
  let receipt;
  let paymentRecordId;
  let existingPending = false;
  let pendingPriceMismatch = false;
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('devmate-payment-order:' || $1::text, 0))",
      [userId]
    );
    const pending = await client.query(
      `SELECT id,provider_receipt,amount_paise,currency
       FROM payments
       WHERE user_id=$1 AND provider='razorpay' AND status='pending'
       ORDER BY created_at DESC,id DESC
       LIMIT 1
       FOR UPDATE`,
      [userId]
    );
    if (pending.rows[0]) {
      paymentRecordId = pending.rows[0].id;
      receipt = pending.rows[0].provider_receipt;
      existingPending = true;
      pendingPriceMismatch =
        Number(pending.rows[0].amount_paise) !== ORDER_AMOUNT_PAISE ||
        pending.rows[0].currency !== 'INR';
      if (typeof receipt !== 'string' || !receipt) {
        throw new Error('Existing pending payment has no recovery receipt.');
      }
    } else {
      receipt = makeReceipt();
      const inserted = await client.query(
        `INSERT INTO payments
         (user_id,provider,provider_receipt,amount_paise,currency,status)
         VALUES ($1,'razorpay',$2,$3,'INR','pending')
         RETURNING id`,
        [userId, receipt, ORDER_AMOUNT_PAISE]
      );
      paymentRecordId = inserted.rows[0]?.id;
      if (!paymentRecordId) {
        throw new Error('Payment recovery record could not be created.');
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  if (pendingPriceMismatch) {
    return {
      status: 409,
      body: {
        success: false,
        code: 'PAYMENT_ORDER_PRICE_CHANGED',
        error: 'An older pending payment uses a different amount or currency. It cannot be reused for the current Pro price; contact support for reconciliation.'
      }
    };
  }

  if (existingPending) {
    return recoverPaymentOrder({
      pool, userId, receipt, keyId, keySecret, fetchImpl
    });
  }

  let response;
  let order;
  try {
    response = await fetchImpl(RAZORPAY_BASE_URL + '/orders', {
      method: 'POST',
      headers: {
        Authorization: basicAuthorization(keyId, keySecret),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: ORDER_AMOUNT_PAISE,
        currency: 'INR',
        receipt,
        notes: {
          product: 'DevMate Pro',
          user_id: String(userId),
          term_days: '30'
        }
      }),
      signal: AbortSignal.timeout(20000)
    });
    order = await readJson(response);
  } catch {
    // A timeout/network failure is ambiguous: Razorpay may have created the
    // order even if the response never reached DevMate. Keep it pending.
    return {
      status: 502,
      body: {
        success: false,
        code: 'PAYMENT_ORDER_PENDING',
        receipt,
        error: 'Order status is pending provider confirmation. Retry recovery shortly.'
      }
    };
  }

  if (!response.ok || !order.id) {
    // Only explicit, non-ambiguous client rejections close the local record.
    // Timeouts, rate limits, conflicts and server errors remain recoverable:
    // the provider may have accepted the order despite an unusable response.
    const definitiveRejection = [400, 401, 403, 404, 405, 422].includes(response.status);
    if (definitiveRejection) {
      await pool.query(
        "UPDATE payments SET status='failed' WHERE id=$1 AND status='pending'",
        [paymentRecordId]
      ).catch(() => {});
    }
    return {
      status: 502,
      body: {
        success: false,
        code: definitiveRejection ? 'PAYMENT_PROVIDER_REJECTED' : 'PAYMENT_ORDER_PENDING',
        ...(definitiveRejection ? {} : { receipt }),
        error: definitiveRejection
          ? 'Razorpay rejected the order request. The payment was not opened; contact support if this persists.'
          : 'Order status is pending provider confirmation. Retry recovery shortly.'
      }
    };
  }

  if (
    order.receipt !== receipt ||
    Number(order.amount) !== ORDER_AMOUNT_PAISE ||
    order.currency !== 'INR' ||
    order.notes?.user_id !== String(userId)
  ) {
    return {
      status: 502,
      body: {
        success: false,
        code: 'PAYMENT_ORDER_MISMATCH',
        receipt,
        error: 'Provider order details did not match the pending payment record.'
      }
    };
  }

  try {
    const saved = await pool.query(
      `UPDATE payments SET provider_order_id=$1
       WHERE id=$2 AND user_id=$3 AND provider_receipt=$4
         AND status='pending' AND provider_order_id IS NULL`,
      [order.id, paymentRecordId, userId, receipt]
    );
    if (saved.rowCount !== 1) {
      throw new Error('Payment order association was not saved.');
    }
  } catch {
    return {
      status: 503,
      body: {
        success: false,
        code: 'PAYMENT_ORDER_RECOVERY_REQUIRED',
        receipt,
        error: 'The provider order exists but its local association is pending. Use recovery with this receipt.'
      }
    };
  }

  return {
    status: 200,
    body: {
      success: true,
      keyId,
      orderId: order.id,
      receipt,
      amount: ORDER_AMOUNT_PAISE,
      currency: 'INR',
      name: 'Siddhi Enterprises',
      description: 'DevMate Pro - 30 days'
    }
  };
}

async function recoverPaymentOrder({
  pool,
  userId,
  receipt,
  keyId,
  keySecret,
  fetchImpl = fetch
}) {
  if (typeof receipt !== 'string' || !/^dm_[a-f0-9]{32}$/.test(receipt)) {
    return { status: 400, body: { success: false, error: 'Invalid recovery receipt.' } };
  }

  // Read the current payment state under a row lock. This gives recovery
  // a consistent decision point against concurrent verification updates.
  const readClient = await pool.connect();
  let payment;
  try {
    await readClient.query('BEGIN');
    const local = await readClient.query(
      `SELECT id,provider_order_id,provider_receipt,amount_paise,currency,status
       FROM payments
       WHERE user_id=$1 AND provider='razorpay' AND provider_receipt=$2
       LIMIT 1
       FOR UPDATE`,
      [userId, receipt]
    );
    payment = local.rows[0];
    await readClient.query('COMMIT');
  } catch (error) {
    await readClient.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    readClient.release();
  }
  if (!payment) {
    return { status: 404, body: { success: false, code: 'PAYMENT_RECOVERY_RECORD_NOT_FOUND', error: 'Payment recovery record not found.' } };
  }

  // Closed payment records must never be presented as an open checkout,
  // even when an old provider order ID is still stored locally.
  if (payment.status === 'verified') {
    return {
      status: 200,
      body: {
        success: true,
        alreadyVerified: true,
        completed: true,
        code: 'PAYMENT_ALREADY_VERIFIED',
        plan: 'pro',
        days: 30
      }
    };
  }

  if (payment.status !== 'pending') {
    return {
      status: 409,
      body: {
        success: false,
        code: 'PAYMENT_ORDER_NOT_RECOVERABLE',
        paymentStatus: payment.status,
        error: 'This payment is no longer pending and cannot be reopened.'
      }
    };
  }

  if (!isCurrentProPrice(payment)) {
    return {
      status: 409,
      body: {
        success: false,
        code: 'PAYMENT_ORDER_PRICE_CHANGED',
        error: 'This pending payment uses an older amount or currency and cannot be recovered for the current Pro price; contact support for reconciliation.'
      }
    };
  }

  let response;
  let collection;
  try {
    const query = new URLSearchParams({ receipt, count: '10' });
    response = await fetchImpl(RAZORPAY_BASE_URL + '/orders?' + query.toString(), {
      headers: { Authorization: basicAuthorization(keyId, keySecret) },
      signal: AbortSignal.timeout(20000)
    });
    collection = await readJson(response);
  } catch {
    return {
      status: 502,
      body: { success: false, code: 'PAYMENT_RECOVERY_UNAVAILABLE', error: 'Could not check provider order status. Retry later.' }
    };
  }

  if (!response.ok) {
    return {
      status: 502,
      body: { success: false, code: 'PAYMENT_RECOVERY_UNAVAILABLE', error: 'Could not check provider order status. Retry later.' }
    };
  }

  const matches = Array.isArray(collection.items)
    ? collection.items.filter(item => item.receipt === receipt)
    : [];
  if (matches.length === 0) {
    return {
      status: 404,
      body: { success: false, code: 'PAYMENT_ORDER_NOT_FOUND_YET', receipt, error: 'No provider order is available for this receipt yet. Retry recovery later.' }
    };
  }
  if (matches.length !== 1) {
    return {
      status: 409,
      body: { success: false, error: 'Multiple provider orders matched this recovery receipt. Manual review is required.' }
    };
  }

  const order = matches[0];
  if (
    typeof order.id !== 'string' ||
    !/^order_[A-Za-z0-9]+$/.test(order.id) ||
    Number(order.amount) !== Number(payment.amount_paise) ||
    order.currency !== payment.currency ||
    order.notes?.user_id !== String(userId)
  ) {
    return {
      status: 409,
      body: { success: false, error: 'Provider order details did not match this account and payment record.' }
    };
  }

  let alreadyVerified = false;
  try {
    const saveClient = await pool.connect();
    try {
      await saveClient.query('BEGIN');
      const saved = await saveClient.query(
        `UPDATE payments SET provider_order_id=$1
         WHERE id=$2 AND user_id=$3 AND provider_receipt=$4
           AND status='pending' AND provider_order_id IS NULL`,
        [order.id, payment.id, userId, receipt]
      );

      if (saved.rowCount !== 1) {
        // The provider lookup happened outside a transaction. Recheck both
        // status and order ID under a row lock before returning any checkout.
        const latest = await saveClient.query(
          `SELECT status,provider_order_id
           FROM payments
           WHERE id=$1 AND user_id=$2
           FOR UPDATE`,
          [payment.id, userId]
        );
        if (latest.rows[0]?.status === 'verified') {
          alreadyVerified = true;
        } else if (
          latest.rows[0]?.status !== 'pending' ||
          latest.rows[0]?.provider_order_id !== order.id
        ) {
          await saveClient.query('ROLLBACK');
          return {
            status: 409,
            body: {
              success: false,
              code: 'PAYMENT_ORDER_NOT_RECOVERABLE',
              paymentStatus: latest.rows[0]?.status || 'missing',
              error: 'Payment state changed during recovery. Retry or request manual review.'
            }
          };
        }
      }
      await saveClient.query('COMMIT');
    } catch (error) {
      await saveClient.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      saveClient.release();
    }
  } catch {
    return {
      status: 503,
      body: {
        success: false,
        code: 'PAYMENT_RECOVERY_PERSISTENCE_UNAVAILABLE',
        receipt,
        error: 'The provider order was found, but its recovery details could not be saved. Retry recovery later.'
      }
    };
  }

  if (alreadyVerified) {
    return {
      status: 200,
      body: {
        success: true,
        alreadyVerified: true,
        completed: true,
        code: 'PAYMENT_ALREADY_VERIFIED',
        plan: 'pro',
        days: 30
      }
    };
  }

  return {
    status: 200,
    body: {
      success: true,
      recovered: true,
      keyId,
      orderId: order.id,
      receipt,
      amount: Number(payment.amount_paise),
      currency: payment.currency
    }
  };
}

module.exports = { createPaymentOrder, recoverPaymentOrder, isCurrentProPrice, ORDER_AMOUNT_PAISE };
