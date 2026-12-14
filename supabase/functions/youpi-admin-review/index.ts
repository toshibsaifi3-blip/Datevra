/**
 * YOUPI-PG Authenticated Admin Manual Review Edge Function (`youpi-admin-review`).
 *
 * Allows authenticated Datevra administrators to approve (with mandatory verified UTR + note),
 * hold for investigation, or reject a YOUPI-PG payment after reviewing bank statements.
 * Re-validates admin identity via `callerUserId(req)` + `profiles.is_admin`, then delegates
 * to `public.admin_review_youpi_payment` (or trusted lock-step review).
 */

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";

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

  const adminDb = serviceRole();
  const { data: profile } = await adminDb
    .from("profiles")
    .select("is_admin")
    .eq("id", userId)
    .maybeSingle();

  if (!profile?.is_admin) {
    return json({ error: "FORBIDDEN", message: "Admin access is required." }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "INVALID_JSON", message: "Request body must be JSON." }, 400);
  }

  const paymentId = typeof body.paymentId === "string" ? body.paymentId.trim() : "";
  const decision = typeof body.decision === "string" ? body.decision.trim().toLowerCase() : "";
  const utr = typeof body.utr === "string" ? body.utr.trim().toUpperCase() : null;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";

  if (!paymentId || !["approve", "reject", "hold"].includes(decision)) {
    return json(
      { error: "INVALID_REVIEW_INPUT", message: "Provide paymentId and decision (approve | hold | reject)." },
      400,
    );
  }
  if (!reason) {
    return json(
      { error: "REVIEW_REASON_REQUIRED", message: "Enter a bank reconciliation or investigation note." },
      400,
    );
  }

  // Forward the authenticated admin JWT to `admin_review_youpi_payment` so `auth.uid()` and `is_admin()` are enforced inside PostgreSQL too.
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });

  const rpcRes = await callerClient.rpc("admin_review_youpi_payment", {
    p_payment_id: paymentId,
    p_decision: decision,
    p_utr: utr,
    p_reason: reason,
  });

  if (rpcRes.error) {
    return json(
      { error: "ADMIN_REVIEW_FAILED", message: rpcRes.error.message },
      400,
    );
  }

  return json({ payment: rpcRes.data }, 200);
});
