-- ============================================================================
-- DATEVRA — MIGRATION 053 READ-ONLY PREFLIGHT AUDIT
-- Target Project Ref: buendstsgzdcmzaodurp
--
-- PURPOSE:
--   Run these read-only queries in the Supabase SQL Editor BEFORE applying
--   053_youpi_pg_upi_payments.sql. Zero writes, zero locks, zero mutations.
-- ============================================================================

-- 1. Verify baseline tables, private schema, and existing payment/subscription indexes
SELECT
  object_type,
  object_name,
  present,
  details
FROM (
  SELECT 1 AS ord, 'schema' AS object_type, 'datevra_internal' AS object_name,
         EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'datevra_internal') AS present,
         COALESCE((SELECT string_agg(tablename, ', ' ORDER BY tablename) FROM pg_tables WHERE schemaname = 'datevra_internal'), 'ABSENT') AS details
  UNION ALL
  SELECT 2, 'table', t.name,
         to_regclass('public.' || t.name) IS NOT NULL,
         CASE WHEN to_regclass('public.' || t.name) IS NOT NULL THEN 'EXISTS' ELSE 'ABSENT' END
  FROM (VALUES
    ('membership_plans'),
    ('payments'),
    ('subscriptions'),
    ('profiles'),
    ('payment_webhook_events'),
    ('youpi_webhook_deliveries'),
    ('youpi_payment_events')
  ) AS t(name)
  UNION ALL
  SELECT 3, 'index', i.name,
         to_regclass('public.' || i.name) IS NOT NULL,
         CASE WHEN to_regclass('public.' || i.name) IS NOT NULL THEN 'EXISTS' ELSE 'ABSENT' END
  FROM (VALUES
    ('idx_subscriptions_unique_payment_id'),
    ('idx_payments_datevra_order_id_unique'),
    ('idx_payments_gateway_payment_id_unique'),
    ('idx_payments_verified_utr_unique')
  ) AS i(name)
  UNION ALL
  SELECT 4, 'function', f.sig,
         to_regprocedure(f.sig) IS NOT NULL,
         COALESCE((SELECT CASE WHEN p.prosecdef THEN 'SECURITY DEFINER' ELSE 'INVOKER' END FROM pg_proc p WHERE p.oid = to_regprocedure(f.sig)), 'ABSENT')
  FROM (VALUES
    ('public.is_admin()'),
    ('public.protect_profile_fields()'),
    ('public.activate_due_scheduled_subscriptions(uuid)'),
    ('public.admin_verify_payment(uuid)'),
    ('public.admin_refund_payment(uuid,text)'),
    ('public.service_create_youpi_payment_order(uuid,text,text,integer)'),
    ('public.service_process_youpi_webhook(text,text,text,text,text,text,text,bigint,text,text,boolean,text,jsonb)'),
    ('public.admin_review_youpi_payment(uuid,text,text,text)')
  ) AS f(sig)
) audit
ORDER BY ord, object_name;

-- 2. Verify authoritative membership plan pricing matches expected INR rates
--    (Select ₹499, Signature ₹799, Privé ₹1,199)
SELECT id, name, price, priority, updated_at
FROM public.membership_plans
ORDER BY priority ASC;

-- 3. Inspect current columns on public.payments (ensure additive migration has no naming collisions)
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'payments'
ORDER BY ordinal_position;

-- 4. Inspect existing RLS policies and grants on public.payments & public.subscriptions
SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('payments', 'subscriptions', 'youpi_webhook_deliveries', 'youpi_payment_events')
ORDER BY tablename, policyname;

-- 5. Historical payments count breakdown by status & method (must remain untouched)
SELECT status, kind, COALESCE(method, '(null)') AS method, count(*) AS row_count
FROM public.payments
GROUP BY status, kind, COALESCE(method, '(null)')
ORDER BY status, kind;
