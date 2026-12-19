-- ============================================================================
-- Datevra Migration 060: Direct Amount-Prefilled UPI Checkout, Payment Proofs,
-- Private Screenshot Storage, Fraud Signals & Trusted Bank Reconciliation
--
-- Additive only — preserves migrations 053, 054, 056, 057, 058, and 059.
-- Never trusts browser-supplied prices, UTRs, or screenshots as proof of payment.
-- Automatic membership activation happens strictly after trusted bank match
-- via the existing `datevra_internal.activate_youpi_membership_locked` RPC.
-- ============================================================================

-- 1. Additive columns on public.payments
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS upi_intent_uri text,
  ADD COLUMN IF NOT EXISTS proof_submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS bank_transaction_id uuid;

-- 2. Private Supabase Storage bucket for payment screenshots (strictly non-public)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'payment-proofs',
  'payment-proofs',
  false,
  5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = 5242880,
      allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp'];

-- Storage RLS: owner can upload/read own folder; admin can read all; immutable (no update/delete)
DROP POLICY IF EXISTS "payment_proofs_member_insert" ON storage.objects;
CREATE POLICY "payment_proofs_member_insert"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'payment-proofs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "payment_proofs_member_read_own" ON storage.objects;
CREATE POLICY "payment_proofs_member_read_own"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'payment-proofs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "payment_proofs_admin_read_all" ON storage.objects;
CREATE POLICY "payment_proofs_admin_read_all"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'payment-proofs'
    AND public.is_admin()
  );

-- 3. Trusted Bank Transaction Ledger (independent source of payment truth)
CREATE TABLE IF NOT EXISTS public.bank_transactions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  utr                 text NOT NULL,
  amount_paise        bigint NOT NULL CHECK (amount_paise > 0),
  currency            text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  order_ref           text,
  beneficiary_upi_id  text NOT NULL DEFAULT '9971480701-1@nyes',
  bank_name           text NOT NULL DEFAULT 'Indian Overseas Bank',
  transaction_at      timestamptz,
  narration           text,
  source              text NOT NULL DEFAULT 'admin_manual'
                      CHECK (source IN ('admin_manual', 'bank_csv_import', 'trusted_webhook')),
  source_batch_id     text,
  matched_payment_id  uuid REFERENCES public.payments(id),
  reconciled_at       timestamptz,
  recorded_by         uuid REFERENCES public.profiles(id),
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_transactions_utr_unique
  ON public.bank_transactions (upper(btrim(utr)));

CREATE INDEX IF NOT EXISTS idx_bank_transactions_order_ref
  ON public.bank_transactions (upper(btrim(order_ref)))
  WHERE order_ref IS NOT NULL AND btrim(order_ref) <> '';

CREATE INDEX IF NOT EXISTS idx_bank_transactions_matched_payment
  ON public.bank_transactions (matched_payment_id)
  WHERE matched_payment_id IS NOT NULL;

ALTER TABLE public.bank_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "bank_transactions_admin_select" ON public.bank_transactions;
CREATE POLICY "bank_transactions_admin_select"
  ON public.bank_transactions
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

REVOKE ALL ON TABLE public.bank_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.bank_transactions TO authenticated;
GRANT ALL ON TABLE public.bank_transactions TO service_role;

-- Link payments.bank_transaction_id safely if FK missing
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'payments_bank_transaction_id_fkey'
      AND conrelid = 'public.payments'::regclass
  ) THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT payments_bank_transaction_id_fkey
      FOREIGN KEY (bank_transaction_id) REFERENCES public.bank_transactions(id);
  END IF;
END $$;

-- 4. Payment Proof Submissions (UTR + Private Screenshot Metadata + Fraud Signals)
CREATE TABLE IF NOT EXISTS public.upi_payment_proofs (
  id                            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id                    uuid NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  user_id                       uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  datevra_order_id              text NOT NULL,
  utr                           text NOT NULL,
  screenshot_storage_path       text NOT NULL,
  screenshot_sha256             text NOT NULL,
  screenshot_mime_type          text NOT NULL CHECK (screenshot_mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
  screenshot_file_size          integer NOT NULL CHECK (screenshot_file_size > 0 AND screenshot_file_size <= 5242880),
  paid_at_claimed               timestamptz,
  user_confirmed_paid           boolean NOT NULL DEFAULT false,
  verification_status           text NOT NULL DEFAULT 'pending_review'
                                CHECK (verification_status IN ('pending_review', 'flagged', 'verified', 'rejected')),
  duplicate_utr_detected        boolean NOT NULL DEFAULT false,
  duplicate_screenshot_detected boolean NOT NULL DEFAULT false,
  fraud_flags                   jsonb NOT NULL DEFAULT '[]'::jsonb,
  fraud_risk_score              integer NOT NULL DEFAULT 0 CHECK (fraud_risk_score >= 0 AND fraud_risk_score <= 100),
  review_note                   text,
  reviewed_by                   uuid REFERENCES public.profiles(id),
  reviewed_at                   timestamptz,
  submitted_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                    timestamptz NOT NULL DEFAULT now()
);

-- DB-level UTR uniqueness across all non-rejected proof submissions
CREATE UNIQUE INDEX IF NOT EXISTS idx_upi_payment_proofs_utr_active_unique
  ON public.upi_payment_proofs (upper(btrim(utr)))
  WHERE verification_status <> 'rejected';

-- Lookup index for SHA-256 duplicate screenshot detection (non-unique to retain forensic evidence)
CREATE INDEX IF NOT EXISTS idx_upi_payment_proofs_sha256
  ON public.upi_payment_proofs (screenshot_sha256);

CREATE INDEX IF NOT EXISTS idx_upi_payment_proofs_payment_id
  ON public.upi_payment_proofs (payment_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_upi_payment_proofs_user_id
  ON public.upi_payment_proofs (user_id, submitted_at DESC);

ALTER TABLE public.upi_payment_proofs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "upi_payment_proofs_member_select_own" ON public.upi_payment_proofs;
CREATE POLICY "upi_payment_proofs_member_select_own"
  ON public.upi_payment_proofs
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

REVOKE ALL ON TABLE public.upi_payment_proofs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.upi_payment_proofs TO authenticated;
GRANT ALL ON TABLE public.upi_payment_proofs TO service_role;

-- 5. Service RPC: Create Direct Amount-Prefilled UPI Order (reuses 059 GST + upgrade rules)
CREATE OR REPLACE FUNCTION public.service_create_direct_upi_order(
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
  v_payment      public.payments%ROWTYPE;
  v_plan_note    text;
  v_is_upgrade   boolean;
  v_note         text;
  v_encoded_note text;
  v_amount_str   text;
  v_intent_uri   text;
  v_now          timestamptz := now();
BEGIN
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  v_payment := public.service_create_youpi_payment_order(
    p_user_id,
    p_plan_id,
    p_datevra_order_id,
    p_expected_amount_inr
  );

  v_plan_note := CASE p_plan_id
    WHEN 'connect' THEN 'Datevra Select'
    WHEN 'plus' THEN 'Datevra Signature'
    ELSE 'Datevra Prive'
  END;
  v_is_upgrade := COALESCE((v_payment.metadata->>'upgrade_credit_inr')::integer, 0) > 0;
  v_note := left(
    CASE WHEN v_is_upgrade THEN v_plan_note || ' Upgrade ' ELSE v_plan_note || ' ' END || v_payment.datevra_order_id,
    80
  );
  v_encoded_note := replace(replace(replace(v_note, ' ', '%20'), '&', '%26'), '=', '%3D');
  v_amount_str := to_char(v_payment.amount_paise::numeric / 100.0, 'FM9999999990.00');
  v_intent_uri := 'upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am='
    || v_amount_str || '&cu=INR&tn=' || v_encoded_note;

  UPDATE public.payments
     SET gateway_status = 'ACTIVE',
         method = 'direct_upi',
         upi_intent_uri = v_intent_uri,
         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'upi_id', '9971480701-1@nyes',
           'payee_name', 'NEW RUBBER TYRES',
           'bank_name', 'Indian Overseas Bank',
           'upi_intent_uri', v_intent_uri,
           'checkout_mode', 'direct_upi'
         ),
         updated_at = v_now
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  RETURN v_payment;
END;
$$;

REVOKE ALL ON FUNCTION public.service_create_direct_upi_order(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_create_direct_upi_order(uuid, text, text, integer) TO service_role;

-- 6. Service RPC: Submit UTR & Private Screenshot Proof (with DB-level fraud checks)
CREATE OR REPLACE FUNCTION public.service_submit_upi_payment_proof(
  p_payment_id uuid,
  p_user_id uuid,
  p_datevra_order_id text,
  p_utr text,
  p_screenshot_storage_path text,
  p_screenshot_sha256 text,
  p_screenshot_mime_type text,
  p_screenshot_file_size integer,
  p_paid_at_claimed timestamptz DEFAULT NULL,
  p_user_confirmed_paid boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_payment             public.payments%ROWTYPE;
  v_clean_utr           text := upper(regexp_replace(COALESCE(p_utr, ''), '\s+', '', 'g'));
  v_clean_order         text := btrim(COALESCE(p_datevra_order_id, ''));
  v_clean_sha           text := lower(btrim(COALESCE(p_screenshot_sha256, '')));
  v_dup_utr_payment     boolean := false;
  v_dup_utr_proof       boolean := false;
  v_dup_screenshot      boolean := false;
  v_prior_same_payment  integer := 0;
  v_recent_same_user    integer := 0;
  v_flags               jsonb := jsonb_build_array(
    jsonb_build_object(
      'code', 'UNVERIFIED_EVIDENCE',
      'severity', 'low',
      'message', 'Customer UTR and screenshot require independent bank-statement confirmation.'
    )
  );
  v_risk                integer := 0;
  v_status              text := 'pending_review';
  v_proof               public.upi_payment_proofs%ROWTYPE;
  v_bank_tx             public.bank_transactions%ROWTYPE;
  v_now                 timestamptz := now();
  v_expected_paise      bigint;
BEGIN
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  IF NOT COALESCE(p_user_confirmed_paid, false) THEN
    RAISE EXCEPTION 'CONFIRMATION_REQUIRED';
  END IF;
  IF v_clean_utr !~ '^[A-Z0-9]{6,40}$' THEN
    RAISE EXCEPTION 'INVALID_UTR_FORMAT';
  END IF;
  IF v_clean_sha !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_SCREENSHOT_HASH';
  END IF;
  IF p_screenshot_mime_type NOT IN ('image/png', 'image/jpeg', 'image/webp') THEN
    RAISE EXCEPTION 'INVALID_SCREENSHOT_MIME';
  END IF;
  IF p_screenshot_file_size IS NULL OR p_screenshot_file_size <= 0 OR p_screenshot_file_size > 5242880 THEN
    RAISE EXCEPTION 'INVALID_SCREENSHOT_SIZE';
  END IF;

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND gateway = 'youpi_pg'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;
  IF v_payment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_payment.status = 'verified' THEN
    RAISE EXCEPTION 'PAYMENT_ALREADY_VERIFIED';
  END IF;
  IF v_payment.status = 'refunded' THEN
    RAISE EXCEPTION 'PAYMENT_ALREADY_REFUNDED';
  END IF;
  IF v_clean_order <> '' AND COALESCE(v_payment.datevra_order_id, '') <> v_clean_order THEN
    RAISE EXCEPTION 'ORDER_REFERENCE_MISMATCH';
  END IF;

  -- Strict duplicate UTR check across verified payments and active proof submissions
  SELECT EXISTS (
    SELECT 1 FROM public.payments
    WHERE id <> v_payment.id
      AND status = 'verified'
      AND utr IS NOT NULL
      AND upper(btrim(utr)) = v_clean_utr
  ) INTO v_dup_utr_payment;

  SELECT EXISTS (
    SELECT 1 FROM public.upi_payment_proofs
    WHERE upper(btrim(utr)) = v_clean_utr
      AND verification_status <> 'rejected'
  ) INTO v_dup_utr_proof;

  IF v_dup_utr_payment OR v_dup_utr_proof THEN
    INSERT INTO public.youpi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'DUPLICATE_UTR_REJECTED',
      v_payment.gateway_status, 'manual_review_required', 'DUPLICATE_UTR', v_clean_utr,
      'member', p_user_id, 'Rejected duplicate UTR submission before activation.', v_now
    );
    RAISE EXCEPTION 'DUPLICATE_UTR';
  END IF;

  -- Duplicate screenshot SHA-256 detection (flag for forensic review, do not lose evidence)
  SELECT EXISTS (
    SELECT 1 FROM public.upi_payment_proofs
    WHERE screenshot_sha256 = v_clean_sha
  ) INTO v_dup_screenshot;

  IF v_dup_screenshot THEN
    v_risk := v_risk + 80;
    v_flags := v_flags || jsonb_build_array(jsonb_build_object(
      'code', 'DUPLICATE_SCREENSHOT_HASH',
      'severity', 'critical',
      'message', 'Identical screenshot file (SHA-256 match) was previously uploaded.'
    ));
  END IF;

  SELECT count(*)::integer INTO v_prior_same_payment
  FROM public.upi_payment_proofs WHERE payment_id = v_payment.id;

  SELECT count(*)::integer INTO v_recent_same_user
  FROM public.upi_payment_proofs
  WHERE user_id = p_user_id AND submitted_at > v_now - interval '24 hours';

  IF v_prior_same_payment >= 1 OR v_recent_same_user >= 3 THEN
    v_risk := v_risk + 30;
    v_flags := v_flags || jsonb_build_array(jsonb_build_object(
      'code', 'REPEATED_SUBMISSION',
      'severity', 'medium',
      'message', 'Repeated proof submissions detected for this order or member within 24 hours.'
    ));
  END IF;

  IF p_paid_at_claimed IS NOT NULL THEN
    IF p_paid_at_claimed < v_payment.created_at - interval '1 minute' THEN
      v_risk := v_risk + 50;
      v_flags := v_flags || jsonb_build_array(jsonb_build_object(
        'code', 'TIMESTAMP_BEFORE_ORDER',
        'severity', 'high',
        'message', 'Claimed payment time is earlier than order creation time.'
      ));
    ELSIF p_paid_at_claimed > v_now + interval '5 minutes' THEN
      v_risk := v_risk + 40;
      v_flags := v_flags || jsonb_build_array(jsonb_build_object(
        'code', 'TIMESTAMP_IN_FUTURE',
        'severity', 'medium',
        'message', 'Claimed payment time is in the future.'
      ));
    END IF;
  END IF;

  IF p_screenshot_file_size < 2048 THEN
    v_risk := v_risk + 35;
    v_flags := v_flags || jsonb_build_array(jsonb_build_object(
      'code', 'SUSPICIOUS_FILE_METADATA',
      'severity', 'medium',
      'message', 'Screenshot file size is unusually small (< 2 KB).'
    ));
  END IF;

  v_risk := least(100, v_risk);
  IF v_risk >= 30 THEN
    v_status := 'flagged';
  END IF;

  INSERT INTO public.upi_payment_proofs (
    payment_id, user_id, datevra_order_id, utr,
    screenshot_storage_path, screenshot_sha256, screenshot_mime_type, screenshot_file_size,
    paid_at_claimed, user_confirmed_paid, verification_status,
    duplicate_utr_detected, duplicate_screenshot_detected,
    fraud_flags, fraud_risk_score, submitted_at, updated_at
  ) VALUES (
    v_payment.id, p_user_id, COALESCE(v_payment.datevra_order_id, v_clean_order), v_clean_utr,
    p_screenshot_storage_path, v_clean_sha, p_screenshot_mime_type, p_screenshot_file_size,
    p_paid_at_claimed, true, v_status,
    false, v_dup_screenshot,
    v_flags, v_risk, v_now, v_now
  )
  RETURNING * INTO v_proof;

  UPDATE public.payments
     SET utr = v_clean_utr,
         status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
         gateway_status = 'MANUAL_REVIEW',
         reconciliation_status = 'manual_review_required',
         proof_submitted_at = v_now,
         manual_review_reason = CASE
           WHEN v_dup_screenshot THEN 'Duplicate screenshot hash flagged; awaiting bank-statement reconciliation.'
           ELSE 'UTR and screenshot submitted; awaiting independent bank-statement reconciliation.'
         END,
         updated_at = v_now
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  INSERT INTO public.youpi_payment_events (
    payment_id, datevra_order_id, gateway_payment_id, event_type,
    gateway_status, reconciliation_status, settlement_state, utr,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id,
    CASE WHEN v_dup_screenshot THEN 'PROOF_SUBMITTED_FLAGGED' ELSE 'PROOF_SUBMITTED' END,
    'MANUAL_REVIEW', 'manual_review_required', 'AWAITING_BANK_RECONCILIATION', v_clean_utr,
    'member', p_user_id,
    'Submitted UTR and screenshot proof (risk_score=' || v_risk::text || '). Not verified until bank credit matches.',
    v_now
  );

  -- Auto-reconcile ONLY if a trusted bank transaction with matching UTR & exact amount ALREADY exists!
  v_expected_paise := COALESCE(v_payment.amount_paise, v_payment.amount::bigint * 100);
  SELECT * INTO v_bank_tx
  FROM public.bank_transactions
  WHERE upper(btrim(utr)) = v_clean_utr
    AND matched_payment_id IS NULL
  FOR UPDATE;

  IF FOUND
     AND v_bank_tx.amount_paise = v_expected_paise
     AND (v_bank_tx.order_ref IS NULL OR btrim(v_bank_tx.order_ref) = '' OR upper(btrim(v_bank_tx.order_ref)) = upper(btrim(COALESCE(v_payment.datevra_order_id, ''))))
     AND NOT v_dup_screenshot THEN
    UPDATE public.bank_transactions
       SET matched_payment_id = v_payment.id,
           reconciled_at = v_now
     WHERE id = v_bank_tx.id;

    UPDATE public.upi_payment_proofs
       SET verification_status = 'verified',
           review_note = 'Auto-reconciled against pre-imported trusted bank transaction.',
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = v_proof.id
    RETURNING * INTO v_proof;

    UPDATE public.payments
       SET bank_transaction_id = v_bank_tx.id
     WHERE id = v_payment.id;

    PERFORM datevra_internal.activate_youpi_membership_locked(
      v_payment.id,
      'system',
      p_user_id,
      v_clean_utr,
      'Auto-matched against trusted bank transaction ' || v_bank_tx.id::text
    );

    RETURN jsonb_build_object(
      'proof', to_jsonb(v_proof),
      'auto_reconciled', true,
      'bank_transaction_id', v_bank_tx.id
    );
  END IF;

  RETURN jsonb_build_object(
    'proof', to_jsonb(v_proof),
    'auto_reconciled', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_submit_upi_payment_proof(uuid, uuid, text, text, text, text, text, integer, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_submit_upi_payment_proof(uuid, uuid, text, text, text, text, text, integer, timestamptz, boolean) TO service_role;

-- 7. Admin RPC: Trusted Bank Transaction Reconciliation & Automatic Activation
CREATE OR REPLACE FUNCTION public.admin_reconcile_bank_transaction(
  p_utr text,
  p_amount_paise bigint,
  p_order_ref text DEFAULT NULL,
  p_transaction_at timestamptz DEFAULT NULL,
  p_narration text DEFAULT '',
  p_source text DEFAULT 'admin_manual',
  p_source_batch_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_admin_id       uuid := auth.uid();
  v_clean_utr      text := upper(regexp_replace(COALESCE(p_utr, ''), '\s+', '', 'g'));
  v_clean_order    text := NULLIF(upper(btrim(COALESCE(p_order_ref, ''))), '');
  v_clean_source   text := CASE WHEN p_source IN ('admin_manual', 'bank_csv_import', 'trusted_webhook') THEN p_source ELSE 'admin_manual' END;
  v_bank_tx        public.bank_transactions%ROWTYPE;
  v_payment        public.payments%ROWTYPE;
  v_expected_paise bigint;
  v_activation     jsonb;
  v_now            timestamptz := now();
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_clean_utr !~ '^[A-Z0-9]{6,40}$' THEN
    RAISE EXCEPTION 'INVALID_UTR_FORMAT';
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;

  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  -- Record bank transaction idempotently (unique on UTR)
  INSERT INTO public.bank_transactions (
    utr, amount_paise, currency, order_ref, transaction_at,
    narration, source, source_batch_id, recorded_by, created_at
  ) VALUES (
    v_clean_utr, p_amount_paise, 'INR', v_clean_order, p_transaction_at,
    left(COALESCE(p_narration, ''), 500), v_clean_source, NULLIF(btrim(COALESCE(p_source_batch_id, '')), ''),
    v_admin_id, v_now
  )
  ON CONFLICT ((upper(btrim(utr)))) DO NOTHING;

  SELECT * INTO v_bank_tx
  FROM public.bank_transactions
  WHERE upper(btrim(utr)) = v_clean_utr
  FOR UPDATE;

  IF v_bank_tx.matched_payment_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'already_reconciled', true,
      'matched', true,
      'bank_transaction_id', v_bank_tx.id,
      'payment_id', v_bank_tx.matched_payment_id,
      'utr', v_clean_utr
    );
  END IF;

  IF v_bank_tx.amount_paise <> p_amount_paise THEN
    RAISE EXCEPTION 'BANK_TRANSACTION_AMOUNT_CONFLICT';
  END IF;

  -- Locate matching payment by order reference first (strongest match), then UTR
  IF v_clean_order IS NOT NULL THEN
    SELECT * INTO v_payment
    FROM public.payments
    WHERE gateway = 'youpi_pg'
      AND upper(btrim(COALESCE(datevra_order_id, ''))) = v_clean_order
    FOR UPDATE;
  END IF;

  IF v_payment.id IS NULL THEN
    SELECT * INTO v_payment
    FROM public.payments
    WHERE gateway = 'youpi_pg'
      AND (
        (utr IS NOT NULL AND upper(btrim(utr)) = v_clean_utr)
        OR id IN (
          SELECT payment_id FROM public.upi_payment_proofs
          WHERE upper(btrim(utr)) = v_clean_utr AND verification_status <> 'rejected'
        )
      )
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF v_payment.id IS NULL THEN
    RETURN jsonb_build_object(
      'already_reconciled', false,
      'matched', false,
      'bank_transaction_id', v_bank_tx.id,
      'utr', v_clean_utr,
      'message', 'Bank transaction saved securely. No matching pending order found yet.'
    );
  END IF;

  IF v_payment.status = 'verified' THEN
    UPDATE public.bank_transactions
       SET matched_payment_id = v_payment.id,
           reconciled_at = COALESCE(reconciled_at, v_now)
     WHERE id = v_bank_tx.id;
    RETURN jsonb_build_object(
      'already_reconciled', true,
      'matched', true,
      'bank_transaction_id', v_bank_tx.id,
      'payment_id', v_payment.id,
      'utr', v_clean_utr
    );
  END IF;

  v_expected_paise := COALESCE(v_payment.amount_paise, v_payment.amount::bigint * 100);
  IF v_expected_paise <> p_amount_paise THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH: Expected % paise, bank credit is % paise.', v_expected_paise, p_amount_paise;
  END IF;

  UPDATE public.bank_transactions
     SET matched_payment_id = v_payment.id,
         reconciled_at = v_now
   WHERE id = v_bank_tx.id;

  UPDATE public.payments
     SET status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
         bank_transaction_id = v_bank_tx.id,
         utr = v_clean_utr,
         updated_at = v_now
   WHERE id = v_payment.id;

  UPDATE public.upi_payment_proofs
     SET verification_status = CASE WHEN upper(btrim(utr)) = v_clean_utr THEN 'verified' ELSE verification_status END,
         review_note = COALESCE(NULLIF(btrim(COALESCE(p_narration, '')), ''), 'Verified against bank transaction ' || v_clean_utr),
         reviewed_by = v_admin_id,
         reviewed_at = v_now,
         updated_at = v_now
   WHERE payment_id = v_payment.id
     AND verification_status <> 'rejected';

  v_activation := datevra_internal.activate_youpi_membership_locked(
    v_payment.id,
    'admin',
    v_admin_id,
    v_clean_utr,
    'Bank transaction reconciled (' || v_clean_source || '): ' || COALESCE(NULLIF(btrim(COALESCE(p_narration, '')), ''), v_clean_utr)
  );

  INSERT INTO public.youpi_payment_events (
    payment_id, datevra_order_id, gateway_payment_id, event_type,
    gateway_status, reconciliation_status, settlement_state, utr,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'BANK_RECONCILED',
    'RECONCILED', 'reconciled', 'RECONCILED', v_clean_utr,
    'admin', v_admin_id,
    'Matched trusted bank transaction ' || v_bank_tx.id::text || ' (' || v_clean_source || ').',
    v_now
  );

  RETURN jsonb_build_object(
    'already_reconciled', false,
    'matched', true,
    'bank_transaction_id', v_bank_tx.id,
    'payment_id', v_payment.id,
    'utr', v_clean_utr,
    'activation', v_activation
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reconcile_bank_transaction(text, bigint, text, timestamptz, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reconcile_bank_transaction(text, bigint, text, timestamptz, text, text, text) TO authenticated;

-- 8. Admin RPC: Flag or Reject a Submitted Payment Proof (audited)
CREATE OR REPLACE FUNCTION public.admin_review_upi_proof(
  p_proof_id uuid,
  p_decision text,
  p_reason text
)
RETURNS public.upi_payment_proofs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_admin_id   uuid := auth.uid();
  v_decision   text := lower(btrim(COALESCE(p_decision, '')));
  v_clean_note text := btrim(COALESCE(p_reason, ''));
  v_proof      public.upi_payment_proofs%ROWTYPE;
  v_now        timestamptz := now();
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_decision NOT IN ('flag', 'reject') THEN
    RAISE EXCEPTION 'INVALID_DECISION';
  END IF;
  IF v_clean_note = '' THEN
    RAISE EXCEPTION 'REVIEW_REASON_REQUIRED';
  END IF;

  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

  SELECT * INTO v_proof FROM public.upi_payment_proofs WHERE id = p_proof_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROOF_NOT_FOUND';
  END IF;
  IF v_proof.verification_status = 'verified' THEN
    RAISE EXCEPTION 'CANNOT_MODIFY_VERIFIED_PROOF';
  END IF;

  UPDATE public.upi_payment_proofs
     SET verification_status = CASE WHEN v_decision = 'flag' THEN 'flagged' ELSE 'rejected' END,
         review_note = v_clean_note,
         reviewed_by = v_admin_id,
         reviewed_at = v_now,
         updated_at = v_now
   WHERE id = p_proof_id
  RETURNING * INTO v_proof;

  IF v_decision = 'reject' THEN
    UPDATE public.payments
       SET status = CASE WHEN status = 'verified' THEN status ELSE 'failed' END,
           gateway_status = CASE WHEN status = 'verified' THEN gateway_status ELSE 'FAILED' END,
           reconciliation_status = CASE WHEN status = 'verified' THEN reconciliation_status ELSE 'rejected' END,
           manual_review_reason = CASE WHEN status = 'verified' THEN manual_review_reason ELSE v_clean_note END,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = v_proof.payment_id;
  ELSE
    UPDATE public.payments
       SET gateway_status = CASE WHEN status = 'verified' THEN gateway_status ELSE 'MANUAL_REVIEW' END,
           reconciliation_status = CASE WHEN status = 'verified' THEN reconciliation_status ELSE 'manual_review_required' END,
           manual_review_reason = CASE WHEN status = 'verified' THEN manual_review_reason ELSE v_clean_note END,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = v_proof.payment_id;
  END IF;

  INSERT INTO public.youpi_payment_events (
    payment_id, datevra_order_id, event_type, gateway_status, reconciliation_status,
    settlement_state, utr, actor_type, actor_id, note, created_at
  ) VALUES (
    v_proof.payment_id, v_proof.datevra_order_id,
    CASE WHEN v_decision = 'flag' THEN 'PROOF_FLAGGED_SUSPICIOUS' ELSE 'PROOF_REJECTED' END,
    CASE WHEN v_decision = 'flag' THEN 'MANUAL_REVIEW' ELSE 'FAILED' END,
    CASE WHEN v_decision = 'flag' THEN 'manual_review_required' ELSE 'rejected' END,
    CASE WHEN v_decision = 'flag' THEN 'SUSPICIOUS' ELSE 'REJECTED' END,
    v_proof.utr, 'admin', v_admin_id, v_clean_note, v_now
  );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id, 'admin',
    CASE WHEN v_decision = 'flag' THEN 'payment.proof_flagged' ELSE 'payment.proof_rejected' END,
    'Proof ' || v_proof.id::text || ' (utr=' || v_proof.utr || '): ' || v_clean_note
  );

  RETURN v_proof;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_upi_proof(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_upi_proof(uuid, text, text) TO authenticated;
