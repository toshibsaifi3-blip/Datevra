-- Enforce global, cross-account uniqueness for every submitted UTR and screenshot.
-- Existing rows were checked for duplicates before index creation.
CREATE UNIQUE INDEX IF NOT EXISTS idx_upi_payment_proofs_utr_global_unique
  ON public.upi_payment_proofs (upper(btrim(utr)));

CREATE UNIQUE INDEX IF NOT EXISTS idx_upi_payment_proofs_screenshot_sha256_global_unique
  ON public.upi_payment_proofs (screenshot_sha256);

COMMENT ON INDEX public.idx_upi_payment_proofs_utr_global_unique IS
  'A UTR can only ever be submitted once, including across accounts and rejected proofs.';

COMMENT ON INDEX public.idx_upi_payment_proofs_screenshot_sha256_global_unique IS
  'An identical payment screenshot file can only ever be submitted once, across all accounts.';
