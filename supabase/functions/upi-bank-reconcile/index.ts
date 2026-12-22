import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { corsHeadersFor, corsPreflight } from "../_shared/supabase.ts";

serve((req) => {
  if (req.method === "OPTIONS") return corsPreflight(req);
  return new Response(JSON.stringify({
    error: "MANUAL_BANK_RECONCILIATION_DISABLED",
    message: "Manual UTR entry and CSV reconciliation are disabled. Membership activation requires the signed trusted bank feed.",
  }), {
    status: 410,
    headers: { ...corsHeadersFor(req), "Content-Type": "application/json; charset=utf-8" },
  });
});
