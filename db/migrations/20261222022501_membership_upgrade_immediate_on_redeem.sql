-- Apply paid membership upgrades immediately when their verified pass is redeemed.
-- The active subscription expiry is preserved; only its plan tier changes.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef('public.redeem_membership_pass(text)'::regprocedure);

  IF position('v_is_paid_upgrade' in v_definition) > 0 THEN
    RAISE NOTICE 'Paid membership upgrade redemption logic is already installed.';
    RETURN;
  END IF;

  IF position('IF v_has_active AND v_active.plan_id = v_pass.plan_id THEN' in v_definition) = 0
     OR position('v_pass_priority := CASE v_pass.plan_id' in v_definition) = 0
     OR position('upgrade_credit_inr' in pg_get_functiondef('public.service_create_direct_upi_payment_order_base(uuid,text,text,integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'PREFLIGHT_FAILED: Current membership pass or direct-UPI upgrade function does not match the expected production definition.';
  END IF;

  v_old := '  v_pass public.membership_passes%ROWTYPE;';
  v_new := v_old || E'\n  v_source_payment public.payments%ROWTYPE;\n  v_is_paid_upgrade boolean := false;';
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '  v_pass_priority := CASE v_pass.plan_id';
  v_new := E'  IF v_pass.source_payment_id IS NOT NULL THEN\n'
    || E'    SELECT * INTO v_source_payment\n'
    || E'    FROM public.payments\n'
    || E'    WHERE id = v_pass.source_payment_id\n'
    || E'      AND user_id = v_uid\n'
    || E'      AND kind = ''membership''\n'
    || E'      AND status = ''verified''\n'
    || E'    FOR SHARE;\n'
    || E'    IF FOUND THEN\n'
    || E'      v_is_paid_upgrade := CASE\n'
    || E'        WHEN COALESCE(v_source_payment.metadata->>''upgrade_credit_inr'', '''') ~ ''^[0-9]+$''\n'
    || E'          THEN (v_source_payment.metadata->>''upgrade_credit_inr'')::integer > 0\n'
    || E'        ELSE false\n'
    || E'      END;\n'
    || E'    END IF;\n'
    || E'  END IF;\n\n'
    || v_old;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '  IF v_has_active AND v_active.plan_id = v_pass.plan_id THEN';
  v_new := E'  IF v_is_paid_upgrade AND v_has_active AND v_pass_priority > v_active_priority THEN\n'
    || E'    -- A verified price-difference pass upgrades the current tier immediately.\n'
    || E'    -- Keep the original subscription start and expiry; do not add or remove days.\n'
    || E'    v_queued := false;\n'
    || E'    v_start := v_active.started_at;\n'
    || E'    v_end := v_active.expires_at;\n'
    || E'    v_active_plan := v_pass.plan_id;\n'
    || E'    v_active_expiry := v_active.expires_at;\n'
    || E'    UPDATE public.subscriptions\n'
    || E'       SET plan_id = v_pass.plan_id,\n'
    || E'           payment_id = v_payment_id,\n'
    || E'           source_pass_id = v_pass.id,\n'
    || E'           updated_at = v_now\n'
    || E'     WHERE id = v_active.id\n'
    || E'    RETURNING id INTO v_sub_id;\n\n'
    || E'  ELSIF v_has_active AND v_active.plan_id = v_pass.plan_id THEN';
  v_definition := replace(v_definition, v_old, v_new);

  IF position('v_is_paid_upgrade' in v_definition) = 0
     OR position('price-difference pass upgrades the current tier immediately' in v_definition) = 0
     OR position('ELSIF v_has_active AND v_active.plan_id = v_pass.plan_id THEN' in v_definition) = 0 THEN
    RAISE EXCEPTION 'PATCH_VALIDATION_FAILED: Could not safely patch membership pass redemption.';
  END IF;

  EXECUTE v_definition;
END;
$migration$;
