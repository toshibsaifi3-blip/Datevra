/**
 * Short-lived signed URL generator for private UPI payment screenshots (`upi-proof-signed-url`).
 * Strictly restricted to authenticated admins or the member who owns the proof row.
 */

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";
import { checkRateLimit, rateLimitExceededResponse } from "../_shared/rateLimit.ts";

const BUCKET = "payment-proofs";
const SIGNED_URL_TTL_SECONDS = 120; // 2 minutes

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight(req);
  if (req.method !== "POST") {
    return json({ error: "METHOD_NOT_ALLOWED", message: "Use POST." }, 405, req);
  }

  let userId: string;
  try {
    userId = await callerUserId(req);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return json({ error: "UNAUTHORIZED", message: "Sign in to continue." }, 401, req);
    }
    return json({ error: "AUTH_ERROR", message: "Could not verify session." }, 401, req);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "INVALID_JSON", message: "Request body must be JSON." }, 400, req);
  }

  const proofId = typeof body.proofId === "string" ? body.proofId.trim() : "";
  if (!proofId) {
    return json({ error: "MISSING_PROOF_ID", message: "proofId is required." }, 400, req);
  }

  const db = serviceRole();
  const rate = await checkRateLimit(db, "upi_proof_signed_url", userId, 60, 60);
  if (!rate.allowed) return rateLimitExceededResponse(req, rate.retryAfterSeconds);
  const [{ data: profile }, { data: proof, error: proofErr }] = await Promise.all([
    db.from("profiles").select("is_admin").eq("id", userId).maybeSingle(),
    db.from("upi_payment_proofs").select("id, user_id, screenshot_storage_path").eq("id", proofId).maybeSingle(),
  ]);

  if (proofErr || !proof) {
    return json({ error: "PROOF_NOT_FOUND", message: "Payment proof not found." }, 404, req);
  }

  const isAdmin = Boolean(profile?.is_admin);
  if (!isAdmin && proof.user_id !== userId) {
    return json({ error: "FORBIDDEN", message: "Admin or owner access required." }, 403, req);
  }

  const { data: signed, error: signErr } = await db.storage
    .from(BUCKET)
    .createSignedUrl(String(proof.screenshot_storage_path), SIGNED_URL_TTL_SECONDS);

  if (signErr || !signed?.signedUrl) {
    return json({ error: "SIGN_FAILED", message: "Could not generate screenshot preview URL." }, 500, req);
  }

  return json(
    {
      signedUrl: signed.signedUrl,
      expiresInSeconds: SIGNED_URL_TTL_SECONDS,
    },
    200,
    req,
  );
});
