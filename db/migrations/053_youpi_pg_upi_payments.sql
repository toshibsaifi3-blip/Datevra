-- ============================================================================
-- DATEVRA Migration 053: Self-Hosted YOUPI-PG UPI Membership Payments
-- (Additive, Idempotent, Non-Destructive, Zero Legacy Mutability)
--
-- Goals:
--   1. Preserve ALL historical Razorpay / cash / pass payments, columns, and
--      existing RPCs (`admin_verify_payment`, `admin_refund_payment`, etc.).
--   2. Add isolated gateway tracking & reconciliation columns to `public.payments`:
--      - `gateway`, `datevra_order_id`, `gateway_payment_id`, `amount_paise`,
--        `currency`, `gateway_status`, `reconciliation_status`, `utr`,
--        `checkout_url`, `last_delivery_id`, `observed_at`, `reconciled_at`,
--        `manual_review_reason`, `reviewed_by`, `reviewed_at`.
--   3. Prevent one UTR from activating multiple memberships (`idx_payments_verified_utr_unique`)
--      and prevent duplicate orders/gateway sessions (`idx_payments_datevra_order_id_unique`,
--      `idx_payments_gateway_payment_id_unique`).
--   4. Create isolated webhook delivery & verification audit tables:
--      - `public.youpi_webhook_deliveries` (delivery deduplication + raw audit)
--      - `public.youpi_payment_events` (status & reconciliation history)
--      Both with RLS enabled, ZERO `anon` access, and admin-only SELECT.
--   5. Provide atomic `service_role` & admin-authenticated RPCs:
--      - `public.service_create_youpi_payment_order`
--      - `public.service_attach_youpi_session`
--      - `public.service_process_youpi_webhook` (activates membership ONLY on
--        verified `RECONCILED` + `settlementState = 'RECONCILED'` + `method = 'UPI'`)
--      - `public.service_sync_youpi_payment_observation` (read-only gateway sync for
--        non-activating states such as OBSERVED_SUCCESS, FAILED, EXPIRED, CANCELLED)
--      - `public.admin_review_youpi_payment` (bank-statement verified manual review)
--
-- IMPORTANT: Run `053_youpi_pg_read_only_preflight.sql` first and take a
-- restorable database backup before applying this migration.
-- ============================================================================

-- 1. Additive gateway & reconciliation columns on public.payments
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS gateway text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS datevra_order_id text,
  ADD COLUMN IF NOT EXISTS gateway_payment_id text,
  ADD COLUMN IF NOT EXISTS amount_paise bigint,
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS gateway_status text,
  ADD COLUMN IF NOT EXISTS reconciliation_status text NOT NULL DEFAULT 'unreconciled',
  ADD COLUMN IF NOT EXISTS utr text,
  ADD COLUMN IF NOT EXISTS checkout_url text,
  ADD COLUMN IF NOT EXISTS last_delivery_id text,
  ADD COLUMN IF NOT EXISTS observed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reconciled_at timestamptz,
  ADD COLUMN IF NOT EXISTS manual_review_reason text,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;

COMMENT ON COLUMN public.payments.gateway IS
  'Payment provider identifier (''legacy'', ''youpi_pg'', ''pass''). Preserves historical Razorpay rows untouched.';
COMMENT ON COLUMN public.payments.reconciliation_status IS
  'Independent settlement verification posture: unreconciled, observed_not_reconciled, reconciled, manual_review_required, rejected, failed, expired, cancelled.';
COMMENT ON COLUMN public.payments.utr IS
  'Verified/observed 12-digit UPI UTR / bank reference number. Enforced unique across verified payments.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_amount_paise_non_negative'
      AND conrelid = 'public.payments'::regclass
  ) THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT payments_amount_paise_non_negative
      CHECK (amount_paise IS NULL OR amount_paise >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_reconciliation_status_check'
      AND conrelid = 'public.payments'::regclass
  ) THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT payments_reconciliation_status_check
      CHECK (reconciliation_status IN (
        'unreconciled',
        'observed_not_reconciled',
        'reconciled',
        'manual_review_required',
        'rejected',
        'failed',
        'expired',
        'cancelled'
      ));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_datevra_order_id_unique
  ON public.payments (datevra_order_id)
  WHERE datevra_order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_gateway_payment_id_unique
  ON public.payments (gateway_payment_id)
  WHERE gateway_payment_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_verified_utr_unique
  ON public.payments (upper(btrim(utr)))
  WHERE utr IS NOT NULL AND btrim(utr) <> '' AND status = 'verified';

CREATE INDEX IF NOT EXISTS idx_payments_utr_lookup
  ON public.payments (upper(btrim(utr)))
  WHERE utr IS NOT NULL AND btrim(utr) <> '';

CREATE INDEX IF NOT EXISTS idx_payments_reconciliation_queue
  ON public.payments (gateway, reconciliation_status, created_at DESC);

-- Prevent direct client-side spoofing of YOUPI gateway payment rows
CREATE OR REPLACE FUNCTION public.protect_youpi_payment_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.gateway = 'youpi_pg'
     AND current_setting('datevra.youpi_trusted_rpc', true) IS DISTINCT FROM '1'
     AND COALESCE(auth.role(), '') <> 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'YOUPI_PAYMENT_SERVER_ONLY: YOUPI-PG payment records may only be created or updated through trusted server endpoints.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_youpi_payment_writes ON public.payments;
CREATE TRIGGER trg_protect_youpi_payment_writes
  BEFORE INSERT OR UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_youpi_payment_writes();

-- Trigger-only SECURITY DEFINER helper must never be callable as a public RPC.
REVOKE ALL ON FUNCTION public.protect_youpi_payment_writes() FROM PUBLIC, anon, authenticated;

-- 2. Isolated YOUPI Webhook Delivery Ledger (deduplication + signature audit)
CREATE TABLE IF NOT EXISTS public.youpi_webhook_deliveries (
  delivery_id        text PRIMARY KEY,
  event_type         text NOT NULL,
  settlement_state   text,
  datevra_order_id   text,
  gateway_payment_id text,
  payment_id         uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  signature_valid    boolean NOT NULL DEFAULT false,
  amount_paise       bigint,
  currency           text,
  utr                text,
  processing_outcome text NOT NULL,
  detail             text,
  raw_payload        jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_youpi_webhook_deliveries_payment
  ON public.youpi_webhook_deliveries (payment_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_youpi_webhook_deliveries_order
  ON public.youpi_webhook_deliveries (datevra_order_id, received_at DESC);

ALTER TABLE public.youpi_webhook_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.youpi_webhook_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.youpi_webhook_deliveries TO authenticated;
GRANT ALL ON TABLE public.youpi_webhook_deliveries TO postgres, service_role;

DROP POLICY IF EXISTS youpi_webhook_deliveries_admin_select ON public.youpi_webhook_deliveries;
CREATE POLICY youpi_webhook_deliveries_admin_select
  ON public.youpi_webhook_deliveries
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

-- 3. Isolated Payment Verification & Reconciliation Timeline Ledger
CREATE TABLE IF NOT EXISTS public.youpi_payment_events (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id            uuid NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  datevra_order_id      text,
  gateway_payment_id    text,
  event_type            text NOT NULL,
  gateway_status        text,
  reconciliation_status text,
  settlement_state      text,
  utr                   text,
  delivery_id           text,
  actor_type            text NOT NULL DEFAULT 'system',
  actor_id              uuid,
  note                  text,
  metadata              jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_youpi_payment_events_payment
  ON public.youpi_payment_events (payment_id, created_at DESC);

ALTER TABLE public.youpi_payment_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.youpi_payment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.youpi_payment_events TO authenticated;
GRANT ALL ON TABLE public.youpi_payment_events TO postgres, service_role;

DROP POLICY IF EXISTS youpi_payment_events_admin_select ON public.youpi_payment_events;
CREATE POLICY youpi_payment_events_admin_select
  ON public.youpi_payment_events
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

-- 4. Internal Queue-Aware Membership Activation Helper (must run under lock)
CREATE OR REPLACE FUNCTION datevra_internal.activate_youpi_membership_locked(
  p_payment_id uuid,
  p_actor_type text,
  p_actor_id uuid,
  p_utr text,
  p_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_payment         public.payments%ROWTYPE;
  v_active          public.subscriptions%ROWTYPE;
  v_last            public.subscriptions%ROWTYPE;
  v_sub             public.subscriptions%ROWTYPE;
  v_plan_price      integer;
  v_plan_priority   integer;
  v_active_priority integer := 0;
  v_last_priority   integer := 0;
  v_now             timestamptz := now();
  v_start           timestamptz := v_now;
  v_end             timestamptz;
  v_shift           interval := interval '30 days';
  v_queued          boolean := false;
  v_clean_utr       text := NULLIF(upper(btrim(COALESCE(p_utr, ''))), '');
  v_utr_conflict    uuid;
BEGIN
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  IF v_payment.kind <> 'membership' OR v_payment.user_id IS NULL OR v_payment.plan_id NOT IN ('connect', 'plus', 'elite') THEN
    RAISE EXCEPTION 'INVALID_MEMBERSHIP_PAYMENT';
  END IF;

  SELECT price INTO v_plan_price
  FROM public.membership_plans
  WHERE id = v_payment.plan_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_PLAN';
  END IF;

  IF v_payment.amount <> v_plan_price OR COALESCE(v_payment.amount_paise, v_plan_price * 100) <> (v_plan_price::bigint * 100) THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH';
  END IF;

  IF v_payment.status = 'verified' THEN
    SELECT * INTO v_sub FROM public.subscriptions WHERE payment_id = v_payment.id LIMIT 1;
    IF NOT FOUND THEN
      SELECT * INTO v_sub
      FROM public.subscriptions
      WHERE user_id = v_payment.user_id AND status = 'active'
      ORDER BY started_at DESC, created_at DESC
      LIMIT 1;
    END IF;
    RETURN jsonb_build_object(
      'already_verified', true,
      'payment_id', v_payment.id,
      'subscription_id', v_sub.id,
      'plan_id', v_payment.plan_id,
      'verified_at', v_payment.verified_at,
      'expires_at', v_sub.expires_at,
      'queued', COALESCE(v_sub.status = 'scheduled', false)
    );
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_STATUS';
  END IF;

  IF v_clean_utr IS NOT NULL THEN
    SELECT id INTO v_utr_conflict
    FROM public.payments
    WHERE id <> v_payment.id
      AND status = 'verified'
      AND utr IS NOT NULL
      AND upper(btrim(utr)) = v_clean_utr
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'UTR_ALREADY_USED';
    END IF;
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = v_payment.user_id FOR UPDATE;
  PERFORM public.activate_due_scheduled_subscriptions(v_payment.user_id);

  SELECT * INTO v_active
  FROM public.subscriptions
  WHERE user_id = v_payment.user_id
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  ORDER BY started_at DESC, created_at DESC
  LIMIT 1
  FOR UPDATE;

  SELECT * INTO v_last
  FROM public.subscriptions
  WHERE user_id = v_payment.user_id
    AND status = 'scheduled'
  ORDER BY started_at DESC, created_at DESC, id DESC
  LIMIT 1
  FOR UPDATE;

  v_plan_priority := CASE v_payment.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
  IF v_last.id IS NOT NULL THEN
    v_last_priority := CASE v_last.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
  END IF;

  IF v_active.id IS NOT NULL THEN
    IF v_active.expires_at IS NULL THEN
      RAISE EXCEPTION 'LIFETIME_ACTIVE';
    END IF;
    v_active_priority := CASE v_active.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
    IF v_plan_priority < v_active_priority THEN
      RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED';
    END IF;
  END IF;

  IF v_last.id IS NOT NULL
     AND v_plan_priority < v_last_priority
     AND NOT (v_active.id IS NOT NULL AND v_payment.plan_id = v_active.plan_id) THEN
    RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED';
  END IF;

  UPDATE public.payments
     SET status = 'verified',
         gateway_status = 'RECONCILED',
         reconciliation_status = 'reconciled',
         utr = COALESCE(v_clean_utr, utr),
         razorpay_payment_id = COALESCE(v_clean_utr, gateway_payment_id, razorpay_payment_id),
         verified_at = v_now,
         reconciled_at = COALESCE(reconciled_at, v_now),
         reviewed_by = CASE WHEN p_actor_type = 'admin' THEN p_actor_id ELSE reviewed_by END,
         reviewed_at = CASE WHEN p_actor_type = 'admin' THEN v_now ELSE reviewed_at END,
         manual_review_reason = NULL,
         updated_at = v_now
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  IF v_active.id IS NOT NULL AND v_active.plan_id = v_payment.plan_id THEN
    v_end := v_active.expires_at + v_shift;

    UPDATE public.subscriptions
       SET expires_at = v_end,
           updated_at = v_now
     WHERE id = v_active.id
    RETURNING * INTO v_sub;

    UPDATE public.subscriptions
       SET started_at = started_at + v_shift,
           expires_at = expires_at + v_shift,
           updated_at = v_now
     WHERE user_id = v_payment.user_id
       AND status = 'scheduled';

    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at, created_at)
    VALUES (v_payment.user_id, v_active.plan_id, v_end, v_now)
    ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now;

    UPDATE public.profiles
       SET plan_id = v_active.plan_id,
           plan_expires_at = v_end
     WHERE id = v_payment.user_id;
  ELSIF v_active.id IS NULL AND v_last.id IS NULL THEN
    v_end := v_start + v_shift;

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, duration_days,
      status, started_at, activated_at, expires_at, auto_renew
    ) VALUES (
      v_payment.user_id, v_payment.plan_id, v_payment.id, 30,
      'active', v_start, v_now, v_end, false
    )
    ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_sub;

    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at, created_at)
    VALUES (v_payment.user_id, v_payment.plan_id, v_end, v_now)
    ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now;

    UPDATE public.profiles
       SET plan_id = v_payment.plan_id,
           plan_expires_at = v_end
     WHERE id = v_payment.user_id;
  ELSE
    v_queued := true;
    v_start := COALESCE(v_last.expires_at, v_active.expires_at);
    IF v_start IS NULL THEN
      RAISE EXCEPTION 'INVALID_QUEUE_START';
    END IF;
    v_end := v_start + v_shift;

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, duration_days,
      status, started_at, activated_at, expires_at, auto_renew
    ) VALUES (
      v_payment.user_id, v_payment.plan_id, v_payment.id, 30,
      'scheduled', v_start, NULL, v_end, false
    )
    ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_sub;
  END IF;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    v_payment.user_id,
    'membership',
    CASE WHEN v_queued THEN 'Membership scheduled' ELSE 'Membership activated' END,
    CASE WHEN v_queued THEN
      'Your UPI payment has been reconciled. ' || v_payment.plan_id || ' starts on ' || to_char(v_start AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.'
    ELSE
      'Your UPI payment has been verified and reconciled. Membership active until ' || to_char(v_end AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.'
    END,
    '/membership'
  );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    CASE WHEN p_actor_type = 'admin' THEN p_actor_id ELSE v_payment.user_id END,
    CASE WHEN p_actor_type = 'admin' THEN 'admin' ELSE 'system' END,
    'payment.youpi_reconciled',
    'Verified YOUPI UPI payment ' || v_payment.id::text ||
    ' (order=' || COALESCE(v_payment.datevra_order_id, '-') ||
    ', utr=' || COALESCE(v_payment.utr, '-') ||
    ', ₹' || v_payment.amount::text || ')' ||
    CASE WHEN NULLIF(btrim(COALESCE(p_note, '')), '') IS NOT NULL THEN ': ' || btrim(p_note) ELSE '' END
  );

  RETURN jsonb_build_object(
    'already_verified', false,
    'payment_id', v_payment.id,
    'subscription_id', v_sub.id,
    'plan_id', v_payment.plan_id,
    'verified_at', v_now,
    'reconciled_at', v_payment.reconciled_at,
    'expires_at', v_end,
    'queued', v_queued
  );
END;
$$;

REVOKE ALL ON FUNCTION datevra_internal.activate_youpi_membership_locked(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION datevra_internal.activate_youpi_membership_locked(uuid, text, uuid, text, text) TO service_role;

-- 5. Service-Role RPC: Create Trusted YOUPI UPI Payment Order
CREATE OR REPLACE FUNCTION public.service_create_youpi_payment_order(
  p_user_id uuid,
  p_plan_id text,
  p_datevra_order_id text,
  p_expected_amount_inr integer
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_plan_price      integer;
  v_plan_priority   integer;
  v_active          public.subscriptions%ROWTYPE;
  v_last            public.subscriptions%ROWTYPE;
  v_active_priority integer := 0;
  v_last_priority   integer := 0;
  v_clean_order     text := btrim(COALESCE(p_datevra_order_id, ''));
  v_payment         public.payments%ROWTYPE;
  v_now             timestamptz := now();
BEGIN
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  IF p_user_id IS NULL OR v_clean_order = '' THEN
    RAISE EXCEPTION 'INVALID_ORDER_PARAMETERS';
  END IF;

  IF p_plan_id NOT IN ('connect', 'plus', 'elite') THEN
    RAISE EXCEPTION 'INVALID_PLAN';
  END IF;

  SELECT price INTO v_plan_price
  FROM public.membership_plans
  WHERE id = p_plan_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_PLAN';
  END IF;

  IF p_expected_amount_inr IS NOT NULL AND p_expected_amount_inr <> v_plan_price THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH';
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND';
  END IF;

  PERFORM public.activate_due_scheduled_subscriptions(p_user_id);

  SELECT * INTO v_active
  FROM public.subscriptions
  WHERE user_id = p_user_id
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  ORDER BY started_at DESC, created_at DESC
  LIMIT 1;

  SELECT * INTO v_last
  FROM public.subscriptions
  WHERE user_id = p_user_id
    AND status = 'scheduled'
  ORDER BY started_at DESC, created_at DESC, id DESC
  LIMIT 1;

  v_plan_priority := CASE p_plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
  IF v_active.id IS NOT NULL THEN
    IF v_active.expires_at IS NULL THEN
      RAISE EXCEPTION 'LIFETIME_ACTIVE';
    END IF;
    v_active_priority := CASE v_active.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
    IF v_plan_priority < v_active_priority THEN
      RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED';
    END IF;
  END IF;

  IF v_last.id IS NOT NULL THEN
    v_last_priority := CASE v_last.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
    IF v_plan_priority < v_last_priority AND NOT (v_active.id IS NOT NULL AND p_plan_id = v_active.plan_id) THEN
      RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED';
    END IF;
  END IF;

  INSERT INTO public.payments (
    user_id,
    kind,
    amount,
    amount_paise,
    currency,
    plan_id,
    status,
    gateway,
    datevra_order_id,
    razorpay_order_id,
    gateway_status,
    reconciliation_status,
    method,
    metadata,
    created_at,
    updated_at
  ) VALUES (
    p_user_id,
    'membership',
    v_plan_price,
    v_plan_price::bigint * 100,
    'INR',
    p_plan_id,
    'pending',
    'youpi_pg',
    v_clean_order,
    v_clean_order,
    'INITIATED',
    'unreconciled',
    'youpi_upi',
    jsonb_build_object('gateway', 'youpi_pg', 'paymentMethod', 'UPI', 'planId', p_plan_id),
    v_now,
    v_now
  )
  RETURNING * INTO v_payment;

  INSERT INTO public.youpi_payment_events (
    payment_id, datevra_order_id, event_type, gateway_status, reconciliation_status,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_clean_order, 'ORDER_CREATED', 'INITIATED', 'unreconciled',
    'member', p_user_id, 'Created Datevra membership UPI order.', v_now
  );

  RETURN v_payment;
END;
$$;

REVOKE ALL ON FUNCTION public.service_create_youpi_payment_order(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_create_youpi_payment_order(uuid, text, text, integer) TO service_role;

-- 6. Service-Role RPC: Attach YOUPI Gateway Session Details to Order
CREATE OR REPLACE FUNCTION public.service_attach_youpi_session(
  p_payment_id uuid,
  p_gateway_payment_id text,
  p_checkout_url text,
  p_gateway_status text DEFAULT 'ACTIVE'
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_now     timestamptz := now();
BEGIN
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  UPDATE public.payments
     SET gateway_payment_id = btrim(p_gateway_payment_id),
         checkout_url = NULLIF(btrim(COALESCE(p_checkout_url, '')), ''),
         gateway_status = COALESCE(NULLIF(btrim(COALESCE(p_gateway_status, '')), ''), 'ACTIVE'),
         updated_at = v_now
   WHERE id = p_payment_id
     AND gateway = 'youpi_pg'
  RETURNING * INTO v_payment;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  INSERT INTO public.youpi_payment_events (
    payment_id, datevra_order_id, gateway_payment_id, event_type,
    gateway_status, reconciliation_status, actor_type, note, created_at
  ) VALUES (
    v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'SESSION_CREATED',
    v_payment.gateway_status, v_payment.reconciliation_status, 'system',
    'Gateway checkout session created.', v_now
  );

  RETURN v_payment;
END;
$$;

REVOKE ALL ON FUNCTION public.service_attach_youpi_session(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_attach_youpi_session(uuid, text, text, text) TO service_role;

-- 7. Service-Role RPC: Fail Order Creation Safely (if gateway session call fails)
CREATE OR REPLACE FUNCTION public.service_mark_youpi_order_failed(
  p_payment_id uuid,
  p_reason text DEFAULT 'Gateway unavailable'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_now     timestamptz := now();
BEGIN
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  UPDATE public.payments
     SET status = 'failed',
         gateway_status = 'FAILED',
         reconciliation_status = 'failed',
         manual_review_reason = NULLIF(left(btrim(COALESCE(p_reason, '')), 500), ''),
         updated_at = v_now
   WHERE id = p_payment_id
     AND gateway = 'youpi_pg'
     AND status = 'pending'
  RETURNING * INTO v_payment;

  IF FOUND THEN
    INSERT INTO public.youpi_payment_events (
      payment_id, datevra_order_id, event_type, gateway_status,
      reconciliation_status, actor_type, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, 'SESSION_INIT_FAILED', 'FAILED',
      'failed', 'system', p_reason, v_now
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.service_mark_youpi_order_failed(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_mark_youpi_order_failed(uuid, text) TO service_role;

-- 8. Service-Role RPC: Process Verified YOUPI Webhook Atomically & Idempotently
CREATE OR REPLACE FUNCTION public.service_process_youpi_webhook(
  p_delivery_id text,
  p_event_type text,
  p_settlement_state text,
  p_datevra_order_id text,
  p_gateway_payment_id text,
  p_method text,
  p_currency text,
  p_amount_paise bigint,
  p_utr text,
  p_reason text DEFAULT NULL,
  p_signature_valid boolean DEFAULT true,
  p_raw_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_delivery_id   text := btrim(COALESCE(p_delivery_id, ''));
  v_event         text := upper(btrim(COALESCE(p_event_type, '')));
  v_settlement    text := upper(btrim(COALESCE(p_settlement_state, '')));
  v_order_id      text := btrim(COALESCE(p_datevra_order_id, ''));
  v_gw_pay_id     text := btrim(COALESCE(p_gateway_payment_id, ''));
  v_method        text := upper(btrim(COALESCE(p_method, '')));
  v_currency      text := upper(btrim(COALESCE(p_currency, 'INR')));
  v_clean_utr     text := NULLIF(upper(btrim(COALESCE(p_utr, ''))), '');
  v_existing_del  public.youpi_webhook_deliveries%ROWTYPE;
  v_payment       public.payments%ROWTYPE;
  v_utr_conflict  uuid;
  v_activation    jsonb;
  v_now           timestamptz := now();
  v_outcome       text := 'ignored';
  v_detail        text := '';
BEGIN
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  IF v_delivery_id = '' THEN
    RAISE EXCEPTION 'MISSING_DELIVERY_ID';
  END IF;

  -- Serialize delivery deduplication on delivery_id
  INSERT INTO public.youpi_webhook_deliveries (
    delivery_id, event_type, settlement_state, datevra_order_id, gateway_payment_id,
    signature_valid, amount_paise, currency, utr, processing_outcome, detail, raw_payload, received_at
  ) VALUES (
    v_delivery_id, v_event, v_settlement, NULLIF(v_order_id, ''), NULLIF(v_gw_pay_id, ''),
    p_signature_valid, p_amount_paise, v_currency, v_clean_utr, 'processing', 'Accepted', COALESCE(p_raw_payload, '{}'::jsonb), v_now
  )
  ON CONFLICT (delivery_id) DO NOTHING;

  IF NOT FOUND THEN
    SELECT * INTO v_existing_del FROM public.youpi_webhook_deliveries WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object(
      'deduplicated', true,
      'delivery_id', v_delivery_id,
      'previous_outcome', v_existing_del.processing_outcome,
      'payment_id', v_existing_del.payment_id,
      'activated', false
    );
  END IF;

  IF NOT p_signature_valid THEN
    v_outcome := 'rejected_invalid_signature';
    v_detail := 'Invalid webhook signature.';
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'outcome', v_outcome, 'activated', false);
  END IF;

  -- Locate matching Datevra order
  SELECT * INTO v_payment
  FROM public.payments
  WHERE gateway = 'youpi_pg'
    AND (
      (v_order_id <> '' AND datevra_order_id = v_order_id)
      OR (v_order_id = '' AND v_gw_pay_id <> '' AND gateway_payment_id = v_gw_pay_id)
    )
  FOR UPDATE;

  IF NOT FOUND THEN
    v_outcome := 'rejected_order_not_found';
    v_detail := 'Matching Datevra payment order not found.';
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'outcome', v_outcome, 'activated', false);
  END IF;

  UPDATE public.youpi_webhook_deliveries SET payment_id = v_payment.id WHERE delivery_id = v_delivery_id;

  -- Strict identifier, amount & currency checks
  IF v_gw_pay_id <> '' AND v_payment.gateway_payment_id IS NOT NULL AND v_payment.gateway_payment_id <> v_gw_pay_id THEN
    v_outcome := 'rejected_payment_id_mismatch';
    v_detail := 'Gateway paymentId does not match order session.';
    UPDATE public.payments
       SET reconciliation_status = CASE WHEN status = 'verified' THEN reconciliation_status ELSE 'manual_review_required' END,
           manual_review_reason = COALESCE(manual_review_reason, v_detail),
           last_delivery_id = v_delivery_id,
           updated_at = v_now
     WHERE id = v_payment.id;
    INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
    VALUES (v_payment.id, v_payment.datevra_order_id, v_gw_pay_id, v_event, v_payment.gateway_status, 'manual_review_required', v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail);
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
  END IF;

  IF v_currency <> COALESCE(v_payment.currency, 'INR')
     OR p_amount_paise IS NULL
     OR p_amount_paise <> COALESCE(v_payment.amount_paise, v_payment.amount::bigint * 100) THEN
    v_outcome := 'rejected_amount_or_currency_mismatch';
    v_detail := 'Webhook currency/amount mismatch against expected INR paise.';
    UPDATE public.payments
       SET reconciliation_status = CASE WHEN status = 'verified' THEN reconciliation_status ELSE 'manual_review_required' END,
           manual_review_reason = COALESCE(manual_review_reason, v_detail),
           last_delivery_id = v_delivery_id,
           updated_at = v_now
     WHERE id = v_payment.id;
    INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
    VALUES (v_payment.id, v_payment.datevra_order_id, COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id), v_event, v_payment.gateway_status, 'manual_review_required', v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail);
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
  END IF;

  -- Check UTR collision against any other payment
  IF v_clean_utr IS NOT NULL THEN
    SELECT id INTO v_utr_conflict
    FROM public.payments
    WHERE id <> v_payment.id
      AND utr IS NOT NULL
      AND upper(btrim(utr)) = v_clean_utr
      AND status IN ('verified', 'pending')
    LIMIT 1;
  END IF;

  -- If payment is already verified or refunded, do NOT re-activate or downgrade
  IF v_payment.status IN ('verified', 'refunded') THEN
    v_outcome := 'ignored_already_final_' || v_payment.status;
    v_detail := 'Payment already finalized in Datevra.';
    INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
    VALUES (v_payment.id, v_payment.datevra_order_id, COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id), v_event, v_payment.gateway_status, v_payment.reconciliation_status, v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail);
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
  END IF;

  -- ONLY RECONCILED + settlementState='RECONCILED' + UPI + clean UTR activates membership!
  IF v_event = 'RECONCILED' AND v_settlement = 'RECONCILED' AND v_method = 'UPI' THEN
    IF v_utr_conflict IS NOT NULL THEN
      v_outcome := 'held_duplicate_utr';
      v_detail := 'UTR already associated with another payment (' || v_utr_conflict::text || '). Held for manual review.';
      UPDATE public.payments
         SET gateway_status = 'MANUAL_REVIEW',
             reconciliation_status = 'manual_review_required',
             utr = COALESCE(v_clean_utr, utr),
             last_delivery_id = v_delivery_id,
             manual_review_reason = v_detail,
             updated_at = v_now
       WHERE id = v_payment.id;
      INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
      VALUES (v_payment.id, v_payment.datevra_order_id, COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id), v_event, 'MANUAL_REVIEW', 'manual_review_required', v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail);
      UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
      RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
    END IF;

    IF v_payment.status = 'failed' THEN
      -- Re-check status before activation: failed/expired orders that receive late bank statement match
      -- must be routed to manual review rather than silently activating after failure/timeout.
      v_outcome := 'held_reconciled_after_failed';
      v_detail := 'RECONCILED event arrived after order entered failed state; held for admin verification.';
      UPDATE public.payments
         SET status = 'pending',
             gateway_status = 'MANUAL_REVIEW',
             reconciliation_status = 'manual_review_required',
             utr = COALESCE(v_clean_utr, utr),
             last_delivery_id = v_delivery_id,
             manual_review_reason = v_detail,
             updated_at = v_now
       WHERE id = v_payment.id;
      INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
      VALUES (v_payment.id, v_payment.datevra_order_id, COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id), v_event, 'MANUAL_REVIEW', 'manual_review_required', v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail);
      UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
      RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
    END IF;

    UPDATE public.payments
       SET gateway_payment_id = COALESCE(NULLIF(v_gw_pay_id, ''), gateway_payment_id),
           last_delivery_id = v_delivery_id,
           observed_at = COALESCE(observed_at, v_now),
           reconciled_at = v_now,
           updated_at = v_now
     WHERE id = v_payment.id;

    v_activation := datevra_internal.activate_youpi_membership_locked(
      v_payment.id,
      'webhook',
      NULL,
      v_clean_utr,
      'Webhook RECONCILED (' || v_delivery_id || ')'
    );
    v_outcome := 'activated_reconciled';
    v_detail := 'Membership activated after RECONCILED UPI settlement event.';
    INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note, metadata)
    VALUES (v_payment.id, v_payment.datevra_order_id, COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id), v_event, 'RECONCILED', 'reconciled', v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail, v_activation);
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object(
      'deduplicated', false,
      'delivery_id', v_delivery_id,
      'payment_id', v_payment.id,
      'outcome', v_outcome,
      'activated', true,
      'activation', v_activation
    );
  END IF;

  -- OBSERVED_SUCCESS: bank alert observed ONLY; DO NOT activate membership!
  IF v_event = 'OBSERVED_SUCCESS' THEN
    v_outcome := CASE WHEN v_utr_conflict IS NOT NULL THEN 'observed_duplicate_utr_held' ELSE 'recorded_observed_pending_reconciliation' END;
    v_detail := CASE WHEN v_utr_conflict IS NOT NULL
      THEN 'Observed alert shares UTR with another payment (' || v_utr_conflict::text || '); held for manual review.'
      ELSE 'UPI bank alert observed (NOT reconciled). Membership remains pending bank statement reconciliation.'
    END;

    UPDATE public.payments
       SET gateway_payment_id = COALESCE(NULLIF(v_gw_pay_id, ''), gateway_payment_id),
           gateway_status = CASE WHEN v_utr_conflict IS NOT NULL THEN 'MANUAL_REVIEW' ELSE 'OBSERVED_SUCCESS' END,
           reconciliation_status = CASE WHEN v_utr_conflict IS NOT NULL THEN 'manual_review_required' ELSE 'observed_not_reconciled' END,
           utr = COALESCE(v_clean_utr, utr),
           observed_at = COALESCE(observed_at, v_now),
           last_delivery_id = v_delivery_id,
           manual_review_reason = CASE WHEN v_utr_conflict IS NOT NULL THEN v_detail ELSE manual_review_reason END,
           updated_at = v_now
     WHERE id = v_payment.id;

    INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
    VALUES (
      v_payment.id,
      v_payment.datevra_order_id,
      COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id),
      v_event,
      CASE WHEN v_utr_conflict IS NOT NULL THEN 'MANUAL_REVIEW' ELSE 'OBSERVED_SUCCESS' END,
      CASE WHEN v_utr_conflict IS NOT NULL THEN 'manual_review_required' ELSE 'observed_not_reconciled' END,
      v_settlement,
      v_clean_utr,
      v_delivery_id,
      'webhook',
      v_detail
    );
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
  END IF;

  -- MANUAL_REVIEW or COD/counter SUCCESS on an online UPI order
  IF v_event IN ('MANUAL_REVIEW', 'SUCCESS') THEN
    v_outcome := CASE WHEN v_event = 'SUCCESS' THEN 'held_non_upi_settlement_success' ELSE 'held_manual_review' END;
    v_detail := COALESCE(
      NULLIF(btrim(COALESCE(p_reason, '')), ''),
      CASE WHEN v_event = 'SUCCESS'
        THEN 'Gateway emitted COD/counter SUCCESS (settlementState=' || COALESCE(NULLIF(v_settlement,''), 'NOT_BANK_SETTLEMENT') || '); never activates UPI membership automatically.'
        ELSE 'Flagged by gateway for manual review (ambiguous or manual UTR).'
      END
    );

    UPDATE public.payments
       SET gateway_payment_id = COALESCE(NULLIF(v_gw_pay_id, ''), gateway_payment_id),
           gateway_status = v_event,
           reconciliation_status = 'manual_review_required',
           utr = COALESCE(v_clean_utr, utr),
           last_delivery_id = v_delivery_id,
           manual_review_reason = v_detail,
           updated_at = v_now
     WHERE id = v_payment.id;

    INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
    VALUES (v_payment.id, v_payment.datevra_order_id, COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id), v_event, v_event, 'manual_review_required', v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail);
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
  END IF;

  -- FAILED / EXPIRED / CANCELLED
  IF v_event IN ('FAILED', 'EXPIRED', 'CANCELLED') THEN
    v_outcome := 'recorded_terminal_' || lower(v_event);
    v_detail := COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Gateway checkout ended with ' || v_event || '.');

    UPDATE public.payments
       SET status = 'failed',
           gateway_payment_id = COALESCE(NULLIF(v_gw_pay_id, ''), gateway_payment_id),
           gateway_status = v_event,
           reconciliation_status = lower(v_event),
           last_delivery_id = v_delivery_id,
           manual_review_reason = v_detail,
           updated_at = v_now
     WHERE id = v_payment.id
       AND status = 'pending';

    INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
    VALUES (v_payment.id, v_payment.datevra_order_id, COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id), v_event, v_event, lower(v_event), v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail);
    UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
    RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
  END IF;

  v_outcome := 'ignored_unhandled_event';
  v_detail := 'Event ' || v_event || ' does not trigger state transition.';
  INSERT INTO public.youpi_payment_events (payment_id, datevra_order_id, gateway_payment_id, event_type, gateway_status, reconciliation_status, settlement_state, utr, delivery_id, actor_type, note)
  VALUES (v_payment.id, v_payment.datevra_order_id, COALESCE(NULLIF(v_gw_pay_id,''), v_payment.gateway_payment_id), v_event, v_payment.gateway_status, v_payment.reconciliation_status, v_settlement, v_clean_utr, v_delivery_id, 'webhook', v_detail);
  UPDATE public.youpi_webhook_deliveries SET processing_outcome = v_outcome, detail = v_detail WHERE delivery_id = v_delivery_id;
  RETURN jsonb_build_object('deduplicated', false, 'delivery_id', v_delivery_id, 'payment_id', v_payment.id, 'outcome', v_outcome, 'activated', false);
END;
$$;

REVOKE ALL ON FUNCTION public.service_process_youpi_webhook(text, text, text, text, text, text, text, bigint, text, text, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_process_youpi_webhook(text, text, text, text, text, text, text, bigint, text, text, boolean, jsonb) TO service_role;

-- 9. Service-Role RPC: Non-Activating Gateway Observation Sync (never verifies/activates!)
CREATE OR REPLACE FUNCTION public.service_sync_youpi_payment_observation(
  p_payment_id uuid,
  p_gateway_status text,
  p_utr text DEFAULT NULL
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_gw      text := upper(btrim(COALESCE(p_gateway_status, '')));
  v_now     timestamptz := now();
BEGIN
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND gateway = 'youpi_pg'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  -- Never modify already finalized payments
  IF v_payment.status IN ('verified', 'refunded') THEN
    RETURN v_payment;
  END IF;

  -- Strictly non-activating status updates only
  IF v_gw IN ('INITIATED', 'QUEUED', 'ACTIVE', 'PROCESSING') THEN
    UPDATE public.payments
       SET gateway_status = v_gw,
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;
  ELSIF v_gw = 'OBSERVED_SUCCESS' THEN
    UPDATE public.payments
       SET gateway_status = 'OBSERVED_SUCCESS',
           reconciliation_status = CASE WHEN reconciliation_status = 'reconciled' THEN reconciliation_status ELSE 'observed_not_reconciled' END,
           observed_at = COALESCE(observed_at, v_now),
           utr = COALESCE(NULLIF(upper(btrim(COALESCE(p_utr, ''))), ''), utr),
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;
  ELSIF v_gw IN ('MANUAL_REVIEW', 'SUCCESS') THEN
    UPDATE public.payments
       SET gateway_status = v_gw,
           reconciliation_status = 'manual_review_required',
           utr = COALESCE(NULLIF(upper(btrim(COALESCE(p_utr, ''))), ''), utr),
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;
  ELSIF v_gw IN ('FAILED', 'EXPIRED', 'CANCELLED') AND v_payment.status = 'pending' THEN
    UPDATE public.payments
       SET status = 'failed',
           gateway_status = v_gw,
           reconciliation_status = lower(v_gw),
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;
  END IF;

  RETURN v_payment;
END;
$$;

REVOKE ALL ON FUNCTION public.service_sync_youpi_payment_observation(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_sync_youpi_payment_observation(uuid, text, text) TO service_role;

-- 10. Authenticated Admin RPC: Bank-Statement Verified Manual Review
CREATE OR REPLACE FUNCTION public.admin_review_youpi_payment(
  p_payment_id uuid,
  p_decision text,
  p_utr text DEFAULT NULL,
  p_reason text DEFAULT ''
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_admin_id   uuid := auth.uid();
  v_payment    public.payments%ROWTYPE;
  v_decision   text := lower(btrim(COALESCE(p_decision, '')));
  v_clean_utr  text := NULLIF(upper(btrim(COALESCE(p_utr, ''))), '');
  v_clean_note text := btrim(COALESCE(p_reason, ''));
  v_now        timestamptz := now();
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_decision NOT IN ('approve', 'reject', 'hold') THEN
    RAISE EXCEPTION 'INVALID_DECISION';
  END IF;
  IF v_clean_note = '' THEN
    RAISE EXCEPTION 'REVIEW_REASON_REQUIRED';
  END IF;

  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND gateway = 'youpi_pg'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  IF v_payment.status = 'refunded' THEN
    RAISE EXCEPTION 'ALREADY_REFUNDED';
  END IF;

  IF v_decision = 'approve' THEN
    IF v_clean_utr IS NULL AND NULLIF(upper(btrim(COALESCE(v_payment.utr, ''))), '') IS NULL THEN
      RAISE EXCEPTION 'UTR_REQUIRED_FOR_APPROVAL';
    END IF;

    PERFORM datevra_internal.activate_youpi_membership_locked(
      v_payment.id,
      'admin',
      v_admin_id,
      COALESCE(v_clean_utr, v_payment.utr),
      v_clean_note
    );

    SELECT * INTO v_payment FROM public.payments WHERE id = p_payment_id;
    INSERT INTO public.youpi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_RECONCILED',
      'RECONCILED', 'reconciled', 'RECONCILED', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );
    RETURN v_payment;
  ELSIF v_decision = 'reject' THEN
    IF v_payment.status = 'verified' THEN
      RAISE EXCEPTION 'CANNOT_REJECT_VERIFIED_PAYMENT';
    END IF;
    UPDATE public.payments
       SET status = 'failed',
           gateway_status = 'FAILED',
           reconciliation_status = 'rejected',
           utr = COALESCE(v_clean_utr, utr),
           manual_review_reason = v_clean_note,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;

    INSERT INTO public.youpi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_REJECTED',
      'FAILED', 'rejected', 'NOT_RECONCILED', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );

    INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
    VALUES (v_admin_id, 'admin', 'payment.youpi_rejected',
      'Rejected YOUPI payment ' || v_payment.id::text || ': ' || v_clean_note);

    RETURN v_payment;
  ELSE
    -- 'hold' -> flag for investigation without activating or expiring
    UPDATE public.payments
       SET status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
           gateway_status = 'MANUAL_REVIEW',
           reconciliation_status = 'manual_review_required',
           utr = COALESCE(v_clean_utr, utr),
           manual_review_reason = v_clean_note,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;

    INSERT INTO public.youpi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_HELD_FOR_REVIEW',
      'MANUAL_REVIEW', 'manual_review_required', 'MANUAL_REVIEW', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );

    RETURN v_payment;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_youpi_payment(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_youpi_payment(uuid, text, text, text) TO authenticated;
