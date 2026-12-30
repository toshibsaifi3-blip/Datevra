-- No benefit is active until an operator opens a private verification window.
-- Close with ends_at = clock_timestamp(). Retain closed windows for late redemptions.
CREATE TABLE datevra_internal.pass_benefit_windows (
  benefit_key text PRIMARY KEY,
  purchased_plan text NOT NULL CHECK (purchased_plan IN ('connect','plus')),
  granted_plan text NOT NULL CHECK (granted_plan IN ('plus','elite')),
  price_inr integer NOT NULL CHECK (price_inr > 0),
  starts_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ends_at timestamptz,
  message text NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 160),
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK (granted_plan <> purchased_plan)
);
ALTER TABLE datevra_internal.pass_benefit_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON datevra_internal.pass_benefit_windows FROM PUBLIC, anon, authenticated, service_role;
CREATE UNIQUE INDEX pass_benefit_one_open_window ON datevra_internal.pass_benefit_windows
  (purchased_plan) WHERE ends_at IS NULL;

-- Preserve the deployed RPC's authorization, locking, scheduling, audit and grants.
DO $migration$
DECLARE
  fn text := pg_get_functiondef('public.redeem_membership_pass(text)'::regprocedure);
  anchor text;
BEGIN
  FOREACH anchor IN ARRAY ARRAY[
    'v_is_paid_upgrade boolean := false;',
    '  v_pass_priority := CASE v_pass.plan_id',
    '  -- Sync profile only to the currently active membership.',
    '''subscription_id'', v_sub_id'
  ] LOOP
    IF array_length(string_to_array(fn,anchor),1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected redemption definition at %', anchor;
    END IF;
  END LOOP;
  IF position('v_benefit' IN fn) > 0 OR position('AND status = ''verified''' IN fn) = 0 THEN
    RAISE EXCEPTION 'Review redemption source before applying';
  END IF;
  fn := replace(fn,'v_is_paid_upgrade boolean := false;', $patch$v_is_paid_upgrade boolean := false;
  v_benefit datevra_internal.pass_benefit_windows%ROWTYPE;$patch$);

  fn := replace(fn,'  v_pass_priority := CASE v_pass.plan_id',$patch$  -- Only use the verified payment already locked for the authenticated pass owner.
  -- Change the working record only. Preserve the pass and original purchase as sold.
  IF v_source_payment.id = v_pass.source_payment_id
     AND v_pass.issued_to_user_id = v_uid AND v_pass.duration_days = 30
     AND v_source_payment.user_id = v_uid AND v_source_payment.status = 'verified'
     AND v_source_payment.kind = 'membership' AND v_source_payment.plan_id = v_pass.plan_id
     AND v_source_payment.gateway = 'direct_upi' AND v_source_payment.currency = 'INR'
     AND NOT v_is_paid_upgrade AND v_source_payment.metadata->>'upgrade_credit_inr' = '0'
  THEN
    SELECT w.* INTO v_benefit
    FROM datevra_internal.pass_benefit_windows w
    WHERE w.purchased_plan = v_pass.plan_id
      AND w.price_inr = v_source_payment.amount
      AND w.price_inr::bigint * 100 = v_source_payment.amount_paise
      AND w.price_inr::text = v_source_payment.metadata->>'full_plan_price_inr'
      AND w.starts_at <= v_source_payment.verified_at
      AND (w.ends_at IS NULL OR v_source_payment.verified_at < w.ends_at)
    ORDER BY w.starts_at DESC LIMIT 1;
    IF FOUND THEN
      v_pass.plan_id := v_benefit.granted_plan;
    END IF;
  END IF;

  v_pass_priority := CASE v_pass.plan_id$patch$);

  fn := replace(fn,'  -- Sync profile only to the currently active membership.',$patch$  IF v_benefit.benefit_key IS NOT NULL THEN
    IF v_queued THEN
      v_benefit.message := v_benefit.message || ' Starts on ' ||
        to_char(v_start AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') || '.';
    END IF;
    -- Persist on the zero-value redemption event for the existing one-time recovery path.
    UPDATE public.payments
       SET metadata = metadata || jsonb_build_object('celebration_message', v_benefit.message)
     WHERE id = v_payment_id AND user_id = v_uid AND method = 'membership_pass';
  END IF;

  -- Sync profile only to the currently active membership.$patch$);
  fn := replace(fn,'''subscription_id'', v_sub_id',$patch$'subscription_id', v_sub_id,
    'celebration_message', v_benefit.message$patch$);
  EXECUTE fn;
END;
$migration$;
