/**
 * Edge Function: create-order (Disabled)
 *
 * Online payment checkout has been removed from Datevra.
 * This endpoint fails closed with HTTP 503 until a new payment gateway is integrated.
 */

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { corsPreflight, json } from "../_shared/supabase.ts";

serve((req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  return json(
    {
      ok: false,
      code: "PAYMENT_GATEWAY_DISABLED",
      error: "Online payments are temporarily unavailable. Please check back soon.",
    },
    503,
  );
});