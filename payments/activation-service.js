'use strict';

async function queueProActivation(client, { userId, paymentId, email }) {
  if (!client || typeof client.query !== 'function' ||
      userId == null || paymentId == null ||
      typeof email !== 'string' || !email) {
    throw new TypeError('Valid payment activation details are required.');
  }

  await client.query(
    `INSERT INTO subscriptions(user_id,payment_id,plan,status,starts_at,expires_at)
     SELECT $1,$2,'pro','active',s.start_at,s.start_at + INTERVAL '30 days'
     FROM (SELECT GREATEST(NOW(),COALESCE(MAX(expires_at),NOW())) AS start_at
           FROM subscriptions WHERE user_id=$1 AND plan='pro' AND status='active') s
     ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING`,
    [userId, paymentId]
  );

  await client.query(
    `INSERT INTO payment_email_outbox(payment_id,user_id,email,template)
     VALUES ($1,$2,$3,'pro-activated')
     ON CONFLICT (payment_id,template) DO NOTHING`,
    [paymentId, userId, email]
  );
}

module.exports = { queueProActivation };
