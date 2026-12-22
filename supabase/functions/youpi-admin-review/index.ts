import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { corsHeadersFor, corsPreflight } from "../_shared/supabase.ts";

serve((req) => {
  if (req.method === "OPTIONS") return corsPreflight(req);
  return new Response(JSON.stringify({
    error: "PAYMENT_ENDPOINT_RETIRED",
    message: "This payment endpoint has been retired. Use Datevra's native direct UPI checkout.",
  }), {
    status: 410,
    headers: { ...corsHeadersFor(req), "Content-Type": "application/json; charset=utf-8" },
  });
});
