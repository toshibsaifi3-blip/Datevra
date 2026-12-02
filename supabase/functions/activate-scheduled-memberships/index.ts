/**
 * Edge Function: activate-scheduled-memberships
 *
 * Scheduled / cron-callable Edge Function that invokes
 * `public.activate_due_scheduled_subscriptions(NULL)` with service-role
 * privileges so queued higher-tier memberships activate automatically
 * right when a member's prior lower-tier membership expires — even if the
 * member has not logged in.
 *
 * Authentication:
 *   Requires header `x-cron-secret` (or `Authorization: Bearer <secret>`)
 *   matching `ACTIVATE_MEMBERSHIPS_SECRET` (or `EXPIRE_STALE_DATE_OFFERS_SECRET`).
 */

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { timingSafeEqual } from "../_shared/crypto.ts";
import { serviceRole, json } from "../_shared/supabase.ts";

serve(async (req) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const expectedSecret =
    Deno.env.get("ACTIVATE_MEMBERSHIPS_SECRET") ||
    Deno.env.get("EXPIRE_STALE_DATE_OFFERS_SECRET");

  if (!expectedSecret) {
    console.error("[activate-scheduled-memberships] Secret not configured");
    return json({ error: "Scheduled activation secret not configured" }, 503);
  }

  const headerSecret = req.headers.get("x-cron-secret")?.trim() ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";
  const bearerSecret = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const provided = headerSecret || bearerSecret;

  if (!provided || !timingSafeEqual(provided, expectedSecret)) {
    return json({ error: "Unauthorized" }, 401);
  }

  const db = serviceRole();
  const { data, error } = await db.rpc("activate_due_scheduled_subscriptions", {
    p_user_id: null,
  });

  if (error) {
    console.error("[activate-scheduled-memberships] RPC failed:", error);
    return json({ error: "Could not activate scheduled memberships" }, 500);
  }

  return json({ ok: true, result: data ?? {} });
});
