-- Datevra Migration 041: Hide retired demo cafés without deleting historical data.
-- Applied to production project buendstsgzdcmzaodurp on 2026-12-04.
-- This migration is intentionally non-destructive: demo café rows and all
-- historical foreign-key references remain intact.

BEGIN;

ALTER TABLE public.cafes
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.cafes.is_demo IS
  'True only for retired sample/demo cafés. Retained rows preserve historical booking and pass references but are excluded from café listings.';

UPDATE public.cafes
SET is_demo = false
WHERE id IN ('c-hot-stag-del', 'c-karmala-del', 'c-yumm-club-del');

UPDATE public.cafes
SET is_demo = true
WHERE id IN (
  'c-roastery-mum',
  'c-lodhi-del',
  'c-thirdwave-blr',
  'c-suzette-pune',
  'c-tapri-jpr',
  'c-aerocity-hyd'
);

DROP POLICY IF EXISTS cafes_public_read ON public.cafes;
CREATE POLICY cafes_public_read
ON public.cafes
FOR SELECT
TO anon, authenticated
USING (is_demo IS FALSE);

COMMIT;
