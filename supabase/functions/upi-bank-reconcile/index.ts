/**
 * Authenticated Admin Bank Reconciliation Edge Function (`upi-bank-reconcile`).
 *
 * Accepts either:
 *  - A single trusted bank transaction `{ utr, amountPaise, orderRef?, transactionAt?, narration?, source? }`
 *  - Or a CSV bank statement batch `{ csv: string, sourceBatchId?: string }`
 *
 * Forwards the caller's verified JWT to `public.admin_reconcile_bank_transaction`
 * so PostgreSQL enforces `auth.uid()`, `public.is_admin()`, unique bank UTRs,
 * exact amount matching, idempotency, and atomic membership activation.
 */

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { callerUserId, corsPreflight, json, serviceRole, UnauthorizedError } from "../_shared/supabase.ts";
import { parseBankStatementCsv, validateAndNormalizeUtr } from "../_shared/upiDirect.ts";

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

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });

  if (typeof body.csv === "string" && body.csv.trim()) {
    const parsed = parseBankStatementCsv(body.csv);
    const batchId =
      typeof body.sourceBatchId === "string" && body.sourceBatchId.trim()
        ? body.sourceBatchId.trim().slice(0, 80)
        : `csv_${Date.now()}`;

    const results: Array<Record<string, unknown>> = [];
    for (const row of parsed.rows) {
      const res = await callerClient.rpc("admin_reconcile_direct_upi_bank_transaction", {
        p_utr: row.utr,
        p_amount_paise: row.amountPaise,
        p_order_ref: row.orderRef,
        p_transaction_at: row.transactionAt,
        p_narration: row.narration,
        p_source: "bank_csv_import",
        p_source_batch_id: batchId,
      });
      if (res.error) {
        results.push({ utr: row.utr, ok: false, error: res.error.message });
      } else {
        results.push({ utr: row.utr, ok: true, ...(res.data as Record<string, unknown>) });
      }
    }

    return json({ batchId, parseErrors: parsed.errors, results }, 200);
  }

  const utrCheck = validateAndNormalizeUtr(body.utr);
  if (!utrCheck.valid) {
    return json({ error: "INVALID_UTR", message: utrCheck.error ?? "Invalid UTR." }, 400);
  }
  const amountPaise = Math.round(Number(body.amountPaise ?? 0));
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    return json({ error: "INVALID_AMOUNT", message: "amountPaise must be a positive integer." }, 400);
  }

  const rpcRes = await callerClient.rpc("admin_reconcile_direct_upi_bank_transaction", {
    p_utr: utrCheck.normalized,
    p_amount_paise: amountPaise,
    p_order_ref: typeof body.orderRef === "string" && body.orderRef.trim() ? body.orderRef.trim() : null,
    p_transaction_at: typeof body.transactionAt === "string" && body.transactionAt.trim() ? body.transactionAt.trim() : null,
    p_narration: typeof body.narration === "string" ? body.narration.trim() : "",
    p_source: typeof body.source === "string" ? body.source.trim() : "admin_manual",
    p_source_batch_id: null,
  });

  if (rpcRes.error) {
    return json({ error: "RECONCILE_FAILED", message: rpcRes.error.message }, 400);
  }

  return json(rpcRes.data, 200);
});
