-- Shared fixed-window rate limits across application instances.
CREATE TABLE IF NOT EXISTS rate_limit_counters (
    bucket_key TEXT PRIMARY KEY,
    window_id BIGINT NOT NULL,
    request_count INTEGER NOT NULL CHECK (request_count > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_counters_updated
    ON rate_limit_counters(updated_at);

CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subscriptions (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan TEXT NOT NULL DEFAULT 'free'
        CHECK (plan IN ('free', 'pro')),
    status TEXT NOT NULL DEFAULT 'inactive'
        CHECK (status IN ('inactive', 'active', 'cancelled', 'expired')),
    starts_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id),
    provider TEXT NOT NULL DEFAULT 'razorpay',
    provider_order_id TEXT UNIQUE,
    provider_payment_id TEXT UNIQUE,
    provider_receipt TEXT,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    currency TEXT NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'verified', 'failed', 'refunded')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user
    ON sessions(user_id);

CREATE INDEX IF NOT EXISTS idx_sessions_expiry
    ON sessions(expires_at);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user
    ON subscriptions(user_id);

CREATE INDEX IF NOT EXISTS idx_payments_user
    ON payments(user_id);

-- Safe additive migration for databases created before payment recovery.
ALTER TABLE payments
ADD COLUMN IF NOT EXISTS provider_receipt TEXT;

-- Detect historical receipt collisions before enforcing uniqueness. Do not
-- silently delete or rewrite payment records during startup migrations.
DO $$
DECLARE
    duplicate_receipt_count BIGINT;
BEGIN
    SELECT COUNT(*) INTO duplicate_receipt_count
    FROM (
        SELECT provider_receipt
        FROM payments
        WHERE provider_receipt IS NOT NULL
        GROUP BY provider_receipt
        HAVING COUNT(*) > 1
    ) AS duplicate_receipts;

    IF duplicate_receipt_count > 0 THEN
        RAISE EXCEPTION
            'Payment receipt migration blocked: % duplicate receipt value(s) exist. Resolve historical duplicates before retrying startup.',
            duplicate_receipt_count;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_provider_receipt_unique
    ON payments(provider_receipt);

-- DevMate Admin Role (safe additive migration)
ALTER TABLE users
ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'users_role_valid'
    ) THEN
        ALTER TABLE users
        ADD CONSTRAINT users_role_valid
        CHECK (role IN ('user', 'admin'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- DevMate Email Verification Migration
ALTER TABLE users
ADD COLUMN IF NOT EXISTS verification_required BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS email_verification_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_verification_user
ON email_verification_tokens(user_id);

CREATE INDEX IF NOT EXISTS idx_email_verification_expiry
ON email_verification_tokens(expires_at);


-- Revocable CLI/API credentials. Only SHA-256 token hashes are stored.
CREATE TABLE IF NOT EXISTS api_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT 'Siddhi CLI',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_api_tokens_expiry ON api_tokens(expires_at);

-- Phase 4 payment lifecycle support. Additive only: existing payment and
-- subscription records are preserved; existing subscriptions receive NULL payment_id.
CREATE TABLE IF NOT EXISTS payment_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Durable operator queue for captured payments that cannot safely activate
-- because their stored price has been superseded. The webhook event and case
-- are committed atomically before the provider receives an acknowledgement.
CREATE TABLE IF NOT EXISTS payment_reconciliation_cases (
  id BIGSERIAL PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE REFERENCES payment_webhook_events(event_id),
  event_type TEXT NOT NULL,
  payment_id BIGINT NOT NULL REFERENCES payments(id),
  provider_order_id TEXT NOT NULL,
  provider_payment_id TEXT NOT NULL,
  stored_amount_paise BIGINT NOT NULL CHECK (stored_amount_paise > 0),
  stored_currency TEXT NOT NULL,
  provider_amount_paise BIGINT NOT NULL CHECK (provider_amount_paise > 0),
  provider_currency TEXT NOT NULL,
  expected_amount_paise BIGINT NOT NULL CHECK (expected_amount_paise > 0),
  payment_status TEXT NOT NULL CHECK (payment_status IN ('pending','verified','failed','refunded')),
  reason_code TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'open'
    CHECK (review_status IN ('open','in_review','resolved','closed')),
  resolution_note TEXT,
  reviewed_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payment_reconciliation_open
  ON payment_reconciliation_cases(review_status, created_at)
  WHERE review_status IN ('open','in_review');
CREATE INDEX IF NOT EXISTS idx_payment_reconciliation_payment
  ON payment_reconciliation_cases(payment_id, created_at DESC);

-- Explicitly widen the status constraint on databases where the table
-- already existed before failed/refunded cases were added. This migration
-- changes only the constraint and preserves every reconciliation row.
DO $
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'payment_reconciliation_cases'::regclass
      AND conname = 'payment_reconciliation_cases_payment_status_check'
      AND contype = 'c'
  ) THEN
    ALTER TABLE payment_reconciliation_cases
      DROP CONSTRAINT payment_reconciliation_cases_payment_status_check;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'payment_reconciliation_cases'::regclass
      AND conname = 'payment_reconciliation_cases_payment_status_check'
      AND contype = 'c'
  ) THEN
    ALTER TABLE payment_reconciliation_cases
      ADD CONSTRAINT payment_reconciliation_cases_payment_status_check
      CHECK (payment_status IN ('pending','verified','failed','refunded'));
  END IF;
END $;

CREATE TABLE IF NOT EXISTS payment_email_outbox (
  id BIGSERIAL PRIMARY KEY,
  payment_id BIGINT NOT NULL REFERENCES payments(id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  email TEXT NOT NULL,
  template TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  UNIQUE (payment_id, template)
);
CREATE INDEX IF NOT EXISTS idx_payment_email_outbox_pending
  ON payment_email_outbox(status, next_attempt_at, created_at);

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_id BIGINT REFERENCES payments(id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_payment_unique
  ON subscriptions(payment_id) WHERE payment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_disputes (
  dispute_id TEXT PRIMARY KEY,
  payment_id BIGINT NOT NULL REFERENCES payments(id),
  status TEXT NOT NULL CHECK (status IN ('open','under_review','action_required','won','lost','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payment_disputes_payment
  ON payment_disputes(payment_id, status);

CREATE TABLE IF NOT EXISTS payment_refunds (
  refund_id TEXT PRIMARY KEY,
  payment_id BIGINT NOT NULL REFERENCES payments(id),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processed','failed','pending')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payment_refunds_payment
  ON payment_refunds(payment_id, status);

DO $$
BEGIN
  -- The original inline status CHECK is named subscriptions_status_check.
  -- Replace only that known legacy constraint; preserve every unrelated CHECK.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'subscriptions'::regclass
      AND conname = 'subscriptions_status_check'
      AND contype = 'c'
      AND pg_get_constraintdef(oid) NOT ILIKE '%suspended%'
  ) THEN
    ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_status_check;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'subscriptions'::regclass
      AND conname = 'subscriptions_status_check'
      AND contype = 'c'
  ) THEN
    ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_status_check
      CHECK (status IN ('inactive','active','cancelled','expired','suspended'));
  END IF;
END $$;
