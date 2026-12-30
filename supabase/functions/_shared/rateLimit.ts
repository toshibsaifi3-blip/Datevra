/**
 * Shared server-side rate-limiting helper backed by `public.service_check_rate_limit`.
 *
 * Uses generous per-user / per-IP windows so genuine users and retries are never disrupted.
 * Fails open with a warning if the rate-limit RPC is unavailable (e.g. before the migration
 * is applied in staging/production) so rollout ordering never takes down checkout or login.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeadersFor } from "./supabase.ts";

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function clientIpFromRequest(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.slice(0, 64);
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  return "unknown";
}

export async function checkRateLimit(
  db: SupabaseClient,
  bucket: string,
  subject: string,
  maxRequests: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const safeSubject = (subject.trim() || "unknown").slice(0, 128);
  try {
    const { data, error } = await db.rpc("service_check_rate_limit", {
      p_bucket: bucket,
      p_subject: safeSubject,
      p_max_requests: maxRequests,
      p_window_seconds: windowSeconds,
    });
    if (error || !data || typeof data !== "object") {
      console.warn(`[rate-limit] RPC unavailable for ${bucket}; allowing request.`);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const payload = data as { allowed?: unknown; retry_after_seconds?: unknown };
    const allowed = payload.allowed !== false;
    const retryAfter = Number(payload.retry_after_seconds ?? 0);
    return {
      allowed,
      retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : 60,
    };
  } catch {
    console.warn(`[rate-limit] Unexpected error for ${bucket}; allowing request.`);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export function rateLimitExceededResponse(req: Request, retryAfterSeconds: number): Response {
  const retry = Math.max(1, Math.ceil(retryAfterSeconds || 60));
  return new Response(
    JSON.stringify({
      error: "RATE_LIMITED",
      message: "Too many requests right now. Please wait a moment and try again.",
      retryAfterSeconds: retry,
    }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Retry-After": String(retry),
        ...corsHeadersFor(req),
      },
    },
  );
}
