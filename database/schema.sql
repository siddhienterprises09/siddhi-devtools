CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    verification_required BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade existing installations as well as fresh databases. CREATE TABLE IF NOT EXISTS
-- does not add columns to a users table that already exists.
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS verification_required BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS email_verification_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user
    ON email_verification_tokens(user_id);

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

-- DevMate Pro payment compatibility migration.
-- Safe for existing installations: adds a nullable column; existing payment rows
-- remain unchanged and receive NULL. PostgreSQL UNIQUE permits multiple NULLs.
ALTER TABLE payments
    ADD COLUMN IF NOT EXISTS provider_receipt TEXT;

-- Refuse to build the unique index if a pre-existing installation already
-- contains duplicate non-NULL receipts. Never choose or delete a payment row
-- automatically; an operator must reconcile those records explicitly.
DO $$
BEGIN
    IF EXISTS (
        SELECT provider_receipt
        FROM payments
        WHERE provider_receipt IS NOT NULL
        GROUP BY provider_receipt
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Cannot create unique provider receipt index: duplicate non-NULL provider_receipt values exist; reconcile them manually before migration.';
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_provider_receipt_unique
    ON payments(provider_receipt);

-- Razorpay webhook event idempotency ledger.
CREATE TABLE IF NOT EXISTS payment_webhook_events (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Durable email outbox: payment activation and email delivery are decoupled.
CREATE TABLE IF NOT EXISTS payment_email_outbox (
    id BIGSERIAL PRIMARY KEY,
    payment_id BIGINT NOT NULL REFERENCES payments(id),
    user_id BIGINT NOT NULL REFERENCES users(id),
    email TEXT NOT NULL,
    template TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error TEXT,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,
    UNIQUE (payment_id, template)
);

CREATE INDEX IF NOT EXISTS idx_payment_email_outbox_pending
    ON payment_email_outbox(status, created_at);

-- Retry and lease fields for safely recoverable email delivery.
ALTER TABLE payment_email_outbox
    ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE payment_email_outbox
    ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;


-- Link each Pro entitlement to the payment that created it so refunds and
-- disputes affect only the matching subscription period.
ALTER TABLE subscriptions
    ADD COLUMN IF NOT EXISTS payment_id BIGINT REFERENCES payments(id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_payment_unique
    ON subscriptions(payment_id)
    WHERE payment_id IS NOT NULL;

-- Razorpay dispute lifecycle. A dispute remains unresolved until a definitive
-- win/loss event; "closed" alone does not restore access.
CREATE TABLE IF NOT EXISTS payment_disputes (
    dispute_id TEXT PRIMARY KEY,
    payment_id BIGINT NOT NULL REFERENCES payments(id),
    status TEXT NOT NULL
        CHECK (status IN ('open', 'under_review', 'action_required', 'won', 'lost', 'closed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_disputes_payment
    ON payment_disputes(payment_id, status);

-- Record processed refunds individually so partial and cumulative refunds can
-- be reconciled without losing provider-level refund identifiers.
CREATE TABLE IF NOT EXISTS payment_refunds (
    refund_id TEXT PRIMARY KEY,
    payment_id BIGINT NOT NULL REFERENCES payments(id),
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    currency TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('processed', 'failed', 'pending')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_refunds_payment
    ON payment_refunds(payment_id, status);

-- Suspended subscriptions are inaccessible while a chargeback is under review.
ALTER TABLE subscriptions
    DROP CONSTRAINT IF EXISTS subscriptions_status_check;
ALTER TABLE subscriptions
    ADD CONSTRAINT subscriptions_status_check
    CHECK (status IN ('inactive', 'active', 'cancelled', 'expired', 'suspended'));
