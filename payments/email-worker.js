'use strict';

const MAX_ATTEMPTS = 5;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function activationMessage(row) {
  const name = escapeHtml(row.email);
  return {
    subject: 'Your DevMate Pro subscription is active',
    text: 'Your DevMate Pro subscription is now active for 30 days. Sign in to your DevMate account to use your Pro features.',
    html: '<p>Hello ' + name + ',</p><p>Your DevMate Pro subscription is now active for 30 days.</p><p>Sign in to your DevMate account to use your Pro features.</p><p>— Siddhi Enterprises</p>'
  };
}

async function claimEmail(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // If a process crashed during its final leased attempt, do not send a
    // sixth time after the lease expires. Move that abandoned row to review.
    await client.query(
      `UPDATE payment_email_outbox
       SET status='failed',locked_until=NULL,
           last_error=COALESCE(last_error,'Delivery worker stopped during the final attempt.')
       WHERE status='pending' AND attempts >= $1
         AND (locked_until IS NULL OR locked_until < NOW())`,
      [MAX_ATTEMPTS]
    );
    const selected = await client.query(
      `SELECT id,payment_id,user_id,email,template,attempts
       FROM payment_email_outbox
       WHERE status='pending' AND attempts < $1
         AND next_attempt_at <= NOW()
         AND (locked_until IS NULL OR locked_until < NOW())
       ORDER BY created_at,id
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      [MAX_ATTEMPTS]
    );
    const row = selected.rows[0];
    if (!row) {
      await client.query('COMMIT');
      return null;
    }
    const claimed = await client.query(
      `UPDATE payment_email_outbox
       SET attempts=attempts+1,locked_until=NOW()+INTERVAL '5 minutes'
       WHERE id=$1 AND status='pending'
       RETURNING attempts`,
      [row.id]
    );
    await client.query('COMMIT');
    if (!claimed.rows[0]) return null;
    row.attempts = Number(claimed.rows[0].attempts);
    return row;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function deliverWithResend(row, { apiKey, from }) {
  if (row.template !== 'pro-activated') throw new Error('Unsupported email template.');
  const message = activationMessage(row);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
      // Stable key prevents duplicate sends when the provider accepted a request
      // but the worker lost the response before persisting the outbox status.
      'Idempotency-Key': 'devmate-payment-email-' + row.id
    },
    body: JSON.stringify({
      from,
      to: [row.email],
      subject: message.subject,
      text: message.text,
      html: message.html
    }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = typeof result.message === 'string' ? result.message : 'Email provider rejected the message.';
    throw new Error(reason.slice(0, 500));
  }
  return result;
}

async function processNextEmail(pool, config) {
  const row = await claimEmail(pool);
  if (!row) return { processed: false };

  try {
    await deliverWithResend(row, config);
    await pool.query(
      `UPDATE payment_email_outbox
       SET status='sent',sent_at=NOW(),last_error=NULL,locked_until=NULL
       WHERE id=$1 AND status='pending'`,
      [row.id]
    );
    return { processed: true, sent: true, id: row.id };
  } catch (error) {
    const finalAttempt = row.attempts >= MAX_ATTEMPTS;
    const delaySeconds = Math.min(3600, 30 * (2 ** Math.max(0, row.attempts - 1)));
    await pool.query(
      `UPDATE payment_email_outbox
       SET status=$2,last_error=$3,locked_until=NULL,
           next_attempt_at=NOW()+($4 * INTERVAL '1 second')
       WHERE id=$1 AND status='pending'`,
      [row.id, finalAttempt ? 'failed' : 'pending',
        String(error.message || 'Email delivery failed.').slice(0, 500), delaySeconds]
    );
    return { processed: true, sent: false, failedPermanently: finalAttempt, id: row.id };
  }
}

function startEmailWorker(pool, config, logger = console) {
  if (!pool || !config.apiKey || !config.from) {
    logger.log('Payment email worker disabled: RESEND_API_KEY and EMAIL_FROM are required.');
    return () => {};
  }
  let stopped = false;
  let activeTick = null;
  const tick = () => {
    if (activeTick || stopped) return activeTick;
    activeTick = (async () => {
      try {
        // Bound each poll to one message so payment processing stays responsive.
        const result = await processNextEmail(pool, config);
        if (result.sent) logger.log('Payment activation email delivered.');
        if (result.failedPermanently) logger.error('Payment activation email permanently failed after retries.');
      } catch (error) {
        logger.error('Payment email worker poll failed:', error.message);
      } finally {
        activeTick = null;
      }
    })();
    return activeTick;
  };
  const timer = setInterval(tick, 15000);
  timer.unref?.();
  tick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    // Do not let server shutdown close the database pool while a delivery is
    // still updating its outbox row.
    if (activeTick) await activeTick;
  };
}

module.exports = { activationMessage, claimEmail, deliverWithResend, processNextEmail, startEmailWorker };
