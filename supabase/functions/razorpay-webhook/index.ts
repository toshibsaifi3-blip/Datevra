/**
 * Edge Function: razorpay-webhook (Disabled)
 *
 * Legacy Razorpay webhook handler disabled following Razorpay removal.
 * Always fails closed with HTTP 503 and performs zero database mutations.
 */

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { corsPreflight, json } from "../_shared/supabase.ts";

serve((req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  return json(
    {
      ok: false,
      code: "PAYMENT_GATEWAY_DISABLED",
      error: "Legacy payment webhook endpoint is disabled.",
    },
    503,
  );
});