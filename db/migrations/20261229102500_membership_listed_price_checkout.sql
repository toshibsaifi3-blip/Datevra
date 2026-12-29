-- New plan purchases and upgrades use the listed amount. The rate field is
-- the surcharge applied at checkout. Keep original orders and their proof amounts intact.
SET LOCAL lock_timeout = '3s';
DO $pricing$
DECLARE
  create_order text := pg_get_functiondef('public.service_create_direct_upi_order(uuid,text,text,integer)'::regprocedure);
  price_order text := pg_get_functiondef('public.service_create_direct_upi_payment_order_base(uuid,text,text,integer)'::regprocedure);
  old_rate text := 'v_gst_rate_bps    integer := 1800;';
  old_filter text := 'AND gateway = ''direct_upi''';
BEGIN
  IF position(old_rate IN price_order) = 0 OR
     position('v_total_amount_paise := v_amount_due::bigint * 100 + v_gst_amount_paise;' IN price_order) = 0 OR
     array_length(string_to_array(create_order, old_filter), 1) <> 2 OR
     position('INTO v_payment' IN create_order) = 0 OR
     position('gst_rate_bps' IN create_order) <> 0 THEN
    RAISE EXCEPTION 'Unexpected membership pricing definition. Review before applying.';
  END IF;

  -- Keep grants, security settings, payment checks and order generation unchanged.
  EXECUTE replace(price_order, old_rate, 'v_gst_rate_bps    integer := 0;');
  EXECUTE replace(create_order, old_filter, old_filter || $filter$
     AND kind = 'membership'
     AND (metadata->>'gst_rate_bps') IS DISTINCT FROM '1800'$filter$);
END;
$pricing$;

-- An outstanding order at the previous price must remain usable with its own
-- receipt, without being returned for a new checkout. Retain one open order
-- per user/plan for current pricing and one for the previous pricing.
CREATE UNIQUE INDEX payments_pending_per_price_version ON public.payments
  (user_id, plan_id, (CASE WHEN gateway = 'direct_upi' AND kind = 'membership'
    AND metadata->>'gst_rate_bps' = '1800' THEN 1 ELSE 0 END))
  WHERE status = 'pending';
DROP INDEX public.payments_one_pending_per_user_plan;
ALTER INDEX public.payments_pending_per_price_version RENAME TO payments_one_pending_per_user_plan;
