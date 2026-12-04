/**
 * Edge Function: create-order
 *
 * Supports two authoritative server-priced checkout flows:
 *
 * 1. Membership purchase (existing):
 *    POST { planId: "connect" | "plus" | "elite" }
 *    → { paymentId, orderId, amount, currency, keyId, reused?: true }
 *
 * 2. Partner-free Experience reservation:
 *    POST {
 *      kind: "experience",
 *      experienceId: string,
 *      slotDate: "YYYY-MM-DD",
 *      slotTime: string,
 *      cafeId?: string | null,
 *      venue?: string | null,
 *      guestCount?: number,
 *      contactName?: string,
 *      contactEmail?: string,
 *      note?: string
 *    }
 *    → { paymentId, orderId, amount, currency, keyId, experienceTitle }
 *
 * Security rules:
 *  - Caller must be an authenticated member (JWT).
 *  - Amount ALWAYS comes from `membership_plans` or `experiences` in Postgres,
 *    never from the client request body.
 *  - Rate-limited: max 5 orders per member per hour.
 */

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { callerUserId, serviceRole, json, corsPreflight, UnauthorizedError } from "../_shared/supabase.ts";

const VALID_PLANS = ["connect", "plus", "elite"] as const;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let userId: string;
  try {
    userId = await callerUserId(req);
  } catch (e) {
    if (e instanceof UnauthorizedError) return json({ error: "Unauthorized" }, 401);
    throw e;
  }

  const keyId = Deno.env.get("RAZORPAY_KEY_ID");
  const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
  if (!keyId || !keySecret) {
    return json(
      { error: "Payments are not configured yet (test mode).", code: "PAYMENTS_NOT_CONFIGURED" },
      503,
    );
  }

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const db = serviceRole();

  // Rate limit: max 5 orders per member per hour (abuse prevention).
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count: recentCount } = await db
    .from("payments")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", hourAgo);
  if ((recentCount ?? 0) >= 5) {
    return json({ error: "Too many payment attempts. Please try again later." }, 429);
  }

  // ---- Flow 2: Partner-Free Experience Reservation ----
  if (body.kind === "experience") {
    const experienceId = String(body.experienceId ?? "").trim();
    const slotDate = String(body.slotDate ?? "").trim();
    const slotTime = String(body.slotTime ?? "").trim();
    const cafeId = typeof body.cafeId === "string" && body.cafeId.trim() ? body.cafeId.trim() : null;
    const rawVenue = typeof body.venue === "string" ? body.venue.trim().slice(0, 160) : "";
    const guestCountRaw = Number(body.guestCount ?? 1);
    const guestCount = Number.isFinite(guestCountRaw)
      ? Math.max(1, Math.min(12, Math.round(guestCountRaw)))
      : 1;
    const contactName = String(body.contactName ?? "").trim().slice(0, 120);
    const contactEmail = String(body.contactEmail ?? "").trim().slice(0, 180);
    const note = String(body.note ?? "").trim().slice(0, 600);

    if (!experienceId) {
      return json({ error: "Please select an experience." }, 400);
    }
    if (!ISO_DATE_RE.test(slotDate)) {
      return json({ error: "Please choose a valid reservation date (YYYY-MM-DD)." }, 400);
    }
    if (!slotTime || slotTime.length > 40) {
      return json({ error: "Please choose a valid reservation time." }, 400);
    }
    if (contactEmail && !EMAIL_RE.test(contactEmail)) {
      return json({ error: "Please enter a valid confirmation email address." }, 400);
    }

    const { data: exp, error: expErr } = await db
      .from("experiences")
      .select("id, title, city, price_from, elite_only")
      .eq("id", experienceId)
      .single();
    if (expErr || !exp) {
      return json({ error: "Selected experience was not found." }, 404);
    }

    // Enforce elite_only eligibility server-side when applicable
    if (exp.elite_only) {
      const { data: activeSub } = await db
        .from("subscriptions")
        .select("plan_id")
        .eq("user_id", userId)
        .eq("status", "active")
        .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
        .limit(1)
        .maybeSingle();
      if (activeSub?.plan_id !== "elite") {
        return json({ error: "This experience is exclusively available to Privé members." }, 403);
      }
    }

    let resolvedVenue = rawVenue;
    let validCafeId: string | null = null;
    if (cafeId) {
      const { data: cafe } = await db
        .from("cafes")
        .select("id, name, city")
        .eq("id", cafeId)
        .maybeSingle();
      if (cafe) {
        validCafeId = cafe.id;
        if (!resolvedVenue) resolvedVenue = `${cafe.name}, ${cafe.city}`;
      }
    }
    if (!resolvedVenue) {
      resolvedVenue = `${exp.title} · ${exp.city}`;
    }

    const amountInr = Number(exp.price_from);
    const amountPaise = Math.round(amountInr * 100);
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      return json({ error: "Invalid experience pricing configuration." }, 500);
    }

    const orderRes = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + btoa(`${keyId}:${keySecret}`),
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: "INR",
        receipt: `dvr_exp_${crypto.randomUUID().slice(0, 28)}`,
        notes: {
          kind: "experience",
          experience_id: exp.id,
          user_id: userId,
          slot_date: slotDate,
          slot_time: slotTime,
          app: "datevra",
        },
      }),
    });

    if (!orderRes.ok) {
      const text = await orderRes.text().catch(() => "");
      console.error("[create-order] Razorpay experience order failed:", orderRes.status, text);
      return json({ error: "Could not create a payment order. Please try again." }, 502);
    }
    const order = await orderRes.json();

    const { data: payment, error: payErr } = await db
      .from("payments")
      .insert({
        user_id: userId,
        kind: "experience",
        amount: amountInr,
        plan_id: null,
        experience_id: exp.id,
        status: "pending",
        razorpay_order_id: order.id,
        method: "razorpay",
        metadata: {
          slotDate,
          slotTime,
          cafeId: validCafeId,
          venue: resolvedVenue,
          guestCount,
          contactName,
          contactEmail,
          note,
        },
      })
      .select("id")
      .single();

    if (payErr || !payment) {
      console.error("[create-order] Could not record experience payment:", payErr);
      return json({ error: "Could not record the reservation payment. Please try again." }, 500);
    }

    return json({
      paymentId: payment.id,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId,
      experienceTitle: exp.title,
    });
  }

  // ---- Flow 1: Membership Purchase (existing behavior preserved) ----
  const planId = body.planId as string;
  if (!VALID_PLANS.includes(planId as (typeof VALID_PLANS)[number])) {
    return json({ error: "Invalid plan" }, 400);
  }

  // Price is authoritative from the database.
  const { data: plan, error: planErr } = await db
    .from("membership_plans")
    .select("id, price")
    .eq("id", planId)
    .single();
  if (planErr || !plan) return json({ error: "Unknown plan" }, 400);

  const amountPaise = Math.round(Number(plan.price) * 100);
  if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
    return json({ error: "Invalid plan price" }, 500);
  }

  // Idempotency: reuse a recent pending payment for the same plan instead
  // of creating a duplicate Razorpay order.
  const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { data: existing } = await db
    .from("payments")
    .select("id, razorpay_order_id, amount")
    .eq("user_id", userId)
    .eq("plan_id", planId)
    .eq("status", "pending")
    .gte("created_at", thirtyMinAgo)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing?.razorpay_order_id) {
    return json({
      paymentId: existing.id,
      orderId: existing.razorpay_order_id,
      amount: amountPaise,
      currency: "INR",
      keyId,
      reused: true,
    });
  }

  const orderRes = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Basic " + btoa(`${keyId}:${keySecret}`),
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: "INR",
      receipt: `dvr_${crypto.randomUUID()}`,
      notes: { plan_id: planId, user_id: userId, app: "datevra" },
    }),
  });

  if (!orderRes.ok) {
    const text = await orderRes.text().catch(() => "");
    console.error("[create-order] Razorpay order failed:", orderRes.status, text);
    return json({ error: "Could not create a payment order. Please try again." }, 502);
  }
  const order = await orderRes.json();

  const { data: payment, error: payErr } = await db
    .from("payments")
    .insert({
      user_id: userId,
      kind: "membership",
      amount: plan.price,
      plan_id: planId,
      status: "pending",
      razorpay_order_id: order.id,
      method: "razorpay",
    })
    .select("id")
    .single();

  if (payErr || !payment) {
    if (payErr && String(payErr.code) === "23505") {
      const { data: winner } = await db
        .from("payments")
        .select("id, razorpay_order_id")
        .eq("user_id", userId)
        .eq("plan_id", planId)
        .eq("status", "pending")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (winner?.razorpay_order_id) {
        return json({
          paymentId: winner.id,
          orderId: winner.razorpay_order_id,
          amount: amountPaise,
          currency: "INR",
          keyId,
          reused: true,
        });
      }
    }
    console.error("[create-order] Could not record payment:", payErr);
    return json({ error: "Could not record the payment. Please try again." }, 500);
  }

  return json({
    paymentId: payment.id,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    keyId,
  });
});