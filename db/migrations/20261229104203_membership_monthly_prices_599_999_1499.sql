-- Change the membership catalogue only. Keep the original order total for
-- receipts issued before this change, including the prior surcharge schedule.
SET LOCAL lock_timeout = '3s';
DO $prices$
DECLARE
  checkout text := pg_get_functiondef('public.service_create_direct_upi_order(uuid,text,text,integer)'::regprocedure);
  activation text := pg_get_functiondef('datevra_internal.activate_direct_upi_membership_locked(uuid,text,uuid,text,text)'::regprocedure);
  pending_filter text := 'AND (metadata->>''gst_rate_bps'') IS DISTINCT FROM ''1800''';
  price_line text := 'v_expected_amount := v_plan_price;';
  credit_line text := 'GREATEST(v_plan_price - price, 0)';
  affected integer;
BEGIN
  IF position(pending_filter IN checkout) = 0 OR position(price_line IN activation) = 0
     OR position(credit_line IN activation) = 0 OR position('v_previous_prices' IN activation) > 0 THEN
    RAISE EXCEPTION 'Unexpected membership order functions';
  END IF;

  UPDATE public.membership_plans AS p SET price = v.new_price
  FROM (VALUES ('connect',499,599),('plus',799,999),('elite',1199,1499)) AS v(plan,previous_price,new_price)
  WHERE p.id = v.plan AND p.price = v.previous_price;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 3 THEN RAISE EXCEPTION 'Unexpected membership prices'; END IF;

  -- Reuse a pending QR only if its server-created quote matches today's catalogue.
  EXECUTE replace(checkout, pending_filter, pending_filter || $filter$
     AND metadata->>'full_plan_price_inr' = (SELECT price::text FROM public.membership_plans WHERE id = p_plan_id)$filter$);

  -- Validate old orders against the previous fixed catalogue, never a client-supplied price.
  activation := replace(activation, 'v_expected_amount integer;', 'v_expected_amount integer;
  v_previous_prices boolean;');
  activation := replace(activation, price_line, $legacy$v_previous_prices := coalesce(
    v_payment.metadata->>'full_plan_price_inr' =
      CASE v_payment.plan_id WHEN 'connect' THEN '499' WHEN 'plus' THEN '799' WHEN 'elite' THEN '1199' END,
    false);
  IF v_previous_prices THEN
    v_plan_price := CASE v_payment.plan_id WHEN 'connect' THEN 499 WHEN 'plus' THEN 799 WHEN 'elite' THEN 1199 END;
  END IF;
  v_expected_amount := v_plan_price;$legacy$);
  EXECUTE replace(activation, credit_line, $credit$GREATEST(v_plan_price - CASE
    WHEN v_previous_prices AND id = 'connect' THEN 499
    WHEN v_previous_prices AND id = 'plus' THEN 799
    ELSE price END, 0)$credit$);
END;
$prices$;

-- Separate outstanding quotes by their original catalogue and surcharge status.
CREATE UNIQUE INDEX payments_pending_by_quote ON public.payments
  (user_id, plan_id, (CASE WHEN gateway = 'direct_upi' AND kind = 'membership'
     THEN coalesce(metadata->>'full_plan_price_inr','') ELSE '' END),
   (CASE WHEN gateway = 'direct_upi' AND kind = 'membership'
     AND metadata->>'gst_rate_bps' = '1800' THEN 1 ELSE 0 END))
  WHERE status = 'pending';
DROP INDEX public.payments_one_pending_per_user_plan;
ALTER INDEX public.payments_pending_by_quote RENAME TO payments_one_pending_per_user_plan;
