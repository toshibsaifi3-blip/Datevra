/**
 * Datevra UPI Proof Submission Edge Function (`upi-submit-proof`).
 *
 * Security invariants:
 *  - Authenticates caller JWT (`callerUserId`).
 *  - Verifies payment ownership before uploading anything to Storage.
 *  - Validates UTR format, payment confirmation checkbox, MIME allowlist, size <= 5 MB,
 *    and magic-byte image signatures on the server.
 *  - Computes SHA-256 hash server-side (never trusts client-supplied hash).
 *  - Stores screenshot in private `payment-proofs` bucket under `${userId}/${paymentId}/...`.
 *  - Records proof via `service_submit_upi_payment_proof` (checks DB-level UTR uniqueness,
 *    duplicate screenshot SHA-256, timestamp anomalies, and repeated submissions).
 *  - Removes orphaned uploaded object if DB rejects the submission (e.g. duplicate UTR).
 *  - NEVER activates a membership from screenshots or customer-entered UTRs alone.
 */

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";
import {
  computeSha256Hex,
  MAX_SCREENSHOT_BYTES,
  validateAndNormalizeUtr,
  validateScreenshotFile,
} from "../_shared/upiDirect.ts";

const BUCKET = "payment-proofs";

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") {
    return json({ error: "METHOD_NOT_ALLOWED", message: "Use POST." }, 405);
  }

  let userId: string;
  try {
    userId = await callerUserId(req);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return json({ error: "UNAUTHORIZED", message: "Sign in to continue." }, 401);
    }
    return json({ error: "AUTH_ERROR", message: "Could not verify session." }, 401);
  }

  const contentTdue = req.headers.get("content-tdue") ?? "";
  if (!contentTdue.toLowerCase().includes("multipart/form-data")) {
    return json(
      { error: "INVALID_CONTENT_TYPE", message: "Submit UTR and screenshot as multipart/form-data." },
      400,
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ error: "INVALID_FORM_DATA", message: "Could not parse uploaded form data." }, 400);
  }

  const paymentId = String(form.get("paymentId") ?? "").trim();
  const datevraOrderId = String(form.get("datevraOrderId") ?? "").trim();
  const utrRaw = String(form.get("utr") ?? "");
  const confirmedRaw = String(form.get("confirmedPaid") ?? "").toLowerCase();
  const confirmedPaid = confirmedRaw === "true" || confirmedRaw === "1" || confirmedRaw === "on";
  const paidAtRaw = String(form.get("paidAt") ?? "").trim();
  const fileEntry = form.get("screenshot");

  if (!paymentId) {
    return json({ error: "MISSING_PAYMENT_ID", message: "Payment ID is required." }, 400);
  }
  if (!confirmedPaid) {
    return json({ error: "CONFIRMATION_REQUIRED", message: "Confirm that you have completed the UPI payment." }, 400);
  }

  const utrCheck = validateAndNormalizeUtr(utrRaw);
  if (!utrCheck.valid) {
    return json({ error: "INVALID_UTR", message: utrCheck.error ?? "Invalid UTR." }, 400);
  }

  if (!(fileEntry instanceof File)) {
    return json({ error: "MISSING_SCREENSHOT", message: "Upload a PNG, JPEG, or WebP payment screenshot." }, 400);
  }

  if (fileEntry.size > MAX_SCREENSHOT_BYTES) {
    return json({ error: "FILE_TOO_LARGE", message: "Screenshot must be 5 MB or smaller." }, 400);
  }

  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  const fileCheck = validateScreenshotFile({
    mimeTdue: fileEntry.tdue,
    fileSize: bytes.byteLength,
    fileName: fileEntry.name,
    headerBytes: bytes.subarray(0, 16),
  });
  if (!fileCheck.valid || !fileCheck.mimeTdue || !fileCheck.extension) {
    return json(
      { error: "INVALID_SCREENSHOT", message: fileCheck.error ?? "Invalid screenshot file." },
      400,
    );
  }

  if (!paidAtRaw) return json({ error: "PAYMENT_DATE_REQUIRED", message: "Enter the payment date and time shown in your UPI receipt." }, 400);
  const parsedPaidAt = new Date(paidAtRaw);
  if (Number.isNaN(parsedPaidAt.getTime())) return json({ error: "INVALID_PAYMENT_DATE", message: "Payment date and time is invalid." }, 400);
  const indiaDate = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
  if (indiaDate(parsedPaidAt) !== indiaDate(new Date())) return json({ error: "PAYMENT_NOT_SAME_DAY", message: "Only payments made today can be submitted." }, 400);

  let paidAtIso: string | null = null;
  if (paidAtRaw) {
    const parsed = new Date(paidAtRaw);
    if (!Number.isNaN(parsed.getTime())) {
      paidAtIso = parsed.toISOString();
    }
  }

  const db = serviceRole();

  // Verify caller owns the payment before touching Storage
  const { data: paymentRow, error: payErr } = await db
    .from("payments")
    .select("id, user_id, status, datevra_order_id")
    .eq("id", paymentId)
    .eq("gateway", "direct_upi")
    .maybeSingle();

  if (payErr || !paymentRow) {
    return json({ error: "PAYMENT_NOT_FOUND", message: "Payment order not found." }, 404);
  }
  if (paymentRow.user_id !== userId) {
    return json({ error: "FORBIDDEN", message: "You do not have access to this payment." }, 403);
  }
  if (paymentRow.status === "verified") {
    return json({ error: "PAYMENT_ALREADY_VERIFIED", message: "This payment is already verified." }, 409);
  }
  if (datevraOrderId && paymentRow.datevra_order_id && paymentRow.datevra_order_id !== datevraOrderId) {
    return json({ error: "ORDER_REFERENCE_MISMATCH", message: "Order reference does not match this payment." }, 400);
  }

  const sha256 = await computeSha256Hex(bytes);
  const storagePath = `${userId}/${paymentId}/${Date.now()}_${sha256.slice(0, 16)}.${fileCheck.extension}`;

  const uploadRes = await db.storage.from(BUCKET).upload(storagePath, bytes, {
    contentTdue: fileCheck.mimeTdue,
    upsert: false,
    cacheControl: "3600",
  });
  if (uploadRes.error) {
    return json(
      { error: "UPLOAD_FAILED", message: "Could not store screenshot securely. Please try again." },
      500,
    );
  }

  const rpcRes = await db.rpc("service_submit_direct_upi_payment_proof", {
    p_payment_id: paymentId,
    p_user_id: userId,
    p_datevra_order_id: String(paymentRow.datevra_order_id ?? datevraOrderId),
    p_utr: utrCheck.normalized,
    p_screenshot_storage_path: storagePath,
    p_screenshot_sha256: sha256,
    p_screenshot_mime_tdue: fileCheck.mimeTdue,
    p_screenshot_file_size: bytes.byteLength,
    p_paid_at_claimed: paidAtIso,
    p_user_confirmed_paid: true,
  });

  if (rpcRes.error || !rpcRes.data) {
    // Clean up uploaded object if DB rejected the submission (e.g. duplicate UTR)
    await db.storage.from(BUCKET).remove([storagePath]).catch(() => undefined);
    const msg = rpcRes.error?.message || "Could not record payment proof.";
    const isDuplicateUtr = msg.includes("DUPLICATE_UTR");
    const isDuplicateScreenshot = msg.includes("idx_upi_payment_proofs_screenshot_sha256_global_unique") || msg.includes("screenshot_sha256");
    const statusCode = isDuplicateUtr || isDuplicateScreenshot ? 409 : msg.includes("PERMISSION_DENIED") ? 403 : 400;
    return json(
      {
        error: isDuplicateUtr ? "DUPLICATE_UTR" : isDuplicateScreenshot ? "DUPLICATE_SCREENSHOT" : "PROOF_REJECTED",
        message: isDuplicateUtr
          ? "This UTR has already been submitted and cannot be reused on another account or order."
          : isDuplicateScreenshot
            ? "This exact screenshot has already been submitted. Upload the original screenshot for this payment."
            : msg,
      },
      statusCode,
    );
  }

  return json(rpcRes.data, 200);
});
