/**
 * Edge Function: create-order
 *
 * Supports three authoritative server-priced Razorpay checkout flows:
 *
 * 1. Membership purchase (existing):
 *    POST { planId: "connect" | "plus" | "elite" }
 *
 * 2. Experience reservation:
 *    POST { kind: "experience", experienceId, slotDate, slotTime, cafeId?, venue?, guestCount?, contactName?, contactEmail?, note? }
 *
 * 3. Date Invitation café reservation:
 *    POST { kind: "date_invitation_reservation", invitationId, cafeId, reservationDate, preferredTime, guestCount, specialRequests?, contactName?, contactEmail? }
 *
 * Security rules:
 *  - Caller must be an authenticated member (JWT).
 *  - Amount ALWAYS comes from `membership_plans`, `experiences`, or `cafes.reservation_fee`
 *    in Postgres, never from the client request body.
 *  - Rate-limited: max 10 orders per member per hour.
 */

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { callerUserId, serviceRole, json, corsPreflight, UnauthorizedError } from "../_shared/supabase.ts";

const VALID_PLANS = ["connect", "plus", "elite"] as const;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_CAFE_FEE_INR = 499;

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

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const db = serviceRole();

  // Rate limit: max 10 orders per member per hour (abuse prevention while allowing safe payment retries).
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count: recentCount } = await db
    .from("payments")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", hourAgo);
  if ((recentCount ?? 0) >= 10) {
    return json({ error: "Too many payment attempts. Please try again later." }, 429);
  }

  // ---- Flow 3: Date Invitation Café Reservation Payment ----
  if (body.kind === "date_invitation_reservation") {
    const invitationId = String(body.invitationId ?? "").trim();
    const cafeId = String(body.cafeId ?? "").trim();
    const reservationDate = String(body.reservationDate ?? "").trim();
    const preferredTime = String(body.preferredTime ?? "").trim().slice(0, 40);
    const guestCountRaw = Number(body.guestCount ?? 2);
    const guestCount = Number.isFinite(guestCountRaw)
      ? Math.max(1, Math.min(10, Math.round(guestCountRaw)))
      : 2;
    const specialRequests = String(body.specialRequests ?? "").trim().slice(0, 1000);
    const contactName = String(body.contactName ?? "").trim().slice(0, 120);
    const contactEmail = String(body.contactEmail ?? "").trim().slice(0, 180);

    if (!invitationId) {
      return json({ error: "Missing Date Invitation ID." }, 400);
    }
    if (!cafeId) {
      return json({ error: "Please select a partner café." }, 400);
    }
    if (!ISO_DATE_RE.test(reservationDate)) {
      return json({ error: "Please choose a valid reservation date (YYYY-MM-DD)." }, 400);
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    if (reservationDate < todayIso) {
      return json({ error: "Past dates cannot be selected." }, 400);
    }
    if (!preferredTime) {
      return json({ error: "Please select a preferred time." }, 400);
    }
    if (contactEmail && !EMAIL_RE.test(contactEmail)) {
      return json({ error: "Please enter a valid confirmation email address." }, 400);
    }

    // 1. Validate caller belongs to an accepted member Date Invitation
    const { data: invitation, error: invErr } = await db
      .from("member_date_invitations")
      .select("id, sender_id, recipient_id, status, arrangement")
      .eq("id", invitationId)
      .single();

    if (invErr || !invitation) {
      return json({ error: "Date Invitation not found." }, 404);
    }
    if (invitation.sender_id !== userId && invitation.recipient_id !== userId) {
      return json({ error: "You do not have permission to reserve for this invitation." }, 403);
    }
    if (invitation.status !== "accepted") {
      return json({ error: "The invitee must accept this Date Invitation before making a reservation." }, 409);
    }
    if (invitation.arrangement === "manage_by_own") {
      return json({ error: "This invitation is already set to Manage by Own." }, 409);
    }

    // 2. Lookup authoritative café & reservation fee from Postgres
    const { data: cafe, error: cafeErr } = await db
      .from("cafes")
      .select("id, name, city, reservation_fee")
      .eq("id", cafeId)
      .single();

    if (cafeErr || !cafe) {
      return json({ error: "Selected café was not found." }, 404);
    }

    const amountInr =
      typeof cafe.reservation_fee === "number" && cafe.reservation_fee > 0
        ? Math.round(cafe.reservation_fee)
        : DEFAULT_CAFE_FEE_INR;
    const amountPaise = amountInr * 100;

    // 3. Resolve member contact info if not explicitly provided
    let resolvedName = contactName;
    let resolvedEmail = contactEmail;
    if (!resolvedName || !resolvedEmail) {
      const { data: prof } = await db
        .from("profiles")
        .select("first_name, last_name, email")
        .eq("id", userId)
        .maybeSingle();
      if (prof) {
        if (!resolvedName) {
          resolvedName = [prof.first_name, prof.last_name].filter(Boolean).join(" ").trim() || "Datevra Member";
        }
        if (!resolvedEmail && prof.email) {
          resolvedEmail = String(prof.email).trim();
        }
      }
    }

    // 4. Create or safely reuse pending unpaid reservation row (never duplicate reservations)
    const { data: existingRes } = await db
      .from("date_invitation_reservations")
      .select("id, status, payment_status, payment_id")
      .eq("invitation_id", invitationId)
      .maybeSingle();

    let reservationId: string;
    if (existingRes) {
      if (existingRes.status === "confirmed" || existingRes.payment_status === "paid") {
        return json({ error: "This Date Invitation already has a confirmed reservation." }, 409);
      }
      // Update pending/failed unpaid reservation details so retrying keeps a single reservation record
      const { data: updatedRes, error: updErr } = await db
        .from("date_invitation_reservations")
        .update({
          requested_by_user_id: userId,
          cafe_id: cafe.id,
          cafe_name: cafe.name,
          reservation_date: reservationDate,
          preferred_time: preferredTime,
          guest_count: guestCount,
          special_requests: specialRequests,
          status: "pending",
          payment_status: "pending",
          payment_amount: amountInr,
          contact_name: resolvedName || null,
          contact_email: resolvedEmail || null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingRes.id)
        .select("id")
        .single();

      if (updErr || !updatedRes) {
        console.error("[create-order] Could not update pending invitation reservation:", updErr);
        return json({ error: "Could not prepare reservation for payment. Please try again." }, 500);
      }
      reservationId = updatedRes.id;
    } else {
      const { data: insertedRes, error: insErr } = await db
        .from("date_invitation_reservations")
        .insert({
          invitation_id: invitation.id,
          sender_id: invitation.sender_id,
          recipient_id: invitation.recipient_id,
          requested_by_user_id: userId,
          cafe_id: cafe.id,
          cafe_name: cafe.name,
          reservation_date: reservationDate,
          preferred_time: preferredTime,
          guest_count: guestCount,
          special_requests: specialRequests,
          status: "pending",
          payment_status: "pending",
          payment_amount: amountInr,
          contact_name: resolvedName || null,
          contact_email: resolvedEmail || null,
        })
        .select("id")
        .single();

      if (insErr || !insertedRes) {
        console.error("[create-order] Could not create pending invitation reservation:", insErr);
        return json({ error: "Could not create reservation. Please try again." }, 500);
      }
      reservationId = insertedRes.id;
    }

    // 5. Create authoritative Razorpay order
    const orderRes = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + btoa(`${keyId}:${keySecret}`),
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: "INR",
        receipt: `dvr_inv_${crypto.randomUUID().slice(0, 28)}`,
        notes: {
          kind: "date_invitation_reservation",
          invitation_id: invitation.id,
          reservation_id: reservationId,
          cafe_id: cafe.id,
          user_id: userId,
          app: "datevra",
        },
      }),
    });

    if (!orderRes.ok) {
      const text = await orderRes.text().catch(() => "");
      console.error("[create-order] Razorpay invitation reservation order failed:", orderRes.status, text);
      return json({ error: "Could not create a payment order. Please try again." }, 502);
    }
    const order = await orderRes.json();

    // 6. Record pending payment linked to invitation_reservation_id
    const { data: payment, error: payErr } = await db
      .from("payments")
      .insert({
        user_id: userId,
        kind: "date_invitation_reservation",
        amount: amountInr,
        plan_id: null,
        invitation_reservation_id: reservationId,
        status: "pending",
        razorpay_order_id: order.id,
        method: "razorpay",
        metadata: {
          invitationId: invitation.id,
          reservationId,
          cafeId: cafe.id,
          cafeName: cafe.name,
          cafeCity: cafe.city,
          reservationDate,
          preferredTime,
          guestCount,
          specialRequests,
          contactName: resolvedName,
          contactEmail: resolvedEmail,
        },
      })
      .select("id")
      .single();

    if (payErr || !payment) {
      console.error("[create-order] Could not record invitation reservation payment:", payErr);
      return json({ error: "Could not record the reservation payment. Please try again." }, 500);
    }

    // Link latest payment_id on pending reservation row
    await db
      .from("date_invitation_reservations")
      .update({ payment_id: payment.id, updated_at: new Date().toISOString() })
      .eq("id", reservationId);

    return json({
      paymentId: payment.id,
      reservationId,
      invitationId: invitation.id,
      orderId: order.id,
      amount: order.amount,
      amountInr,
      currency: order.currency,
      keyId,
      cafeName: cafe.name,
      cafeCity: cafe.city,
    });
  }

  // ---- Flow 4: Standalone Café Table Reservation (Fixed ₹499 server fee) ----
  if (body.kind === "table_reservation") {
    const cafeId = String(body.cafeId ?? "").trim();
    const reservationDate = String(body.reservationDate ?? "").trim();
    const preferredTime = String(body.preferredTime ?? "").trim().slice(0, 40);
    const guestCountRaw = Number(body.guestCount ?? 2);
    const guestCount = Number.isFinite(guestCountRaw)
      ? Math.max(1, Math.min(10, Math.round(guestCountRaw)))
      : 2;
    const contactName = String(body.contactName ?? "").trim().slice(0, 120);
    const contactEmail = String(body.contactEmail ?? "").trim().slice(0, 180);
    const note = String(body.note ?? "").trim().slice(0, 600);

    if (!cafeId) {
      return json({ error: "Please select a café." }, 400);
    }
    if (!ISO_DATE_RE.test(reservationDate)) {
      return json({ error: "Please choose a valid reservation date (YYYY-MM-DD)." }, 400);
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    if (reservationDate < todayIso) {
      return json({ error: "Past dates cannot be selected." }, 400);
    }
    if (!preferredTime) {
      return json({ error: "Please select a reservation time." }, 400);
    }
    if (contactEmail && !EMAIL_RE.test(contactEmail)) {
      return json({ error: "Please enter a valid confirmation email address." }, 400);
    }

    const { data: cafe, error: cafeErr } = await db
      .from("cafes")
      .select("id, name, city, reservation_fee")
      .eq("id", cafeId)
      .single();
    if (cafeErr || !cafe) {
      return json({ error: "Selected café was not found." }, 404);
    }

    const amountInr =
      typeof cafe.reservation_fee === "number" && cafe.reservation_fee > 0
        ? Math.round(cafe.reservation_fee)
        : DEFAULT_CAFE_FEE_INR;
    const amountPaise = amountInr * 100;

    // Prevent duplicate confirmed/active table reservations for the same user + café + date + time
    const { data: existingConfirmed } = await db
      .from("date_bookings")
      .select("id")
      .eq("user_id", userId)
      .eq("booking_type", "table_reservation")
      .eq("cafe_id", cafe.id)
      .eq("date", reservationDate)
      .eq("time", preferredTime)
      .neq("status", "cancelled")
      .neq("payment_status", "refunded")
      .limit(1)
      .maybeSingle();

    if (existingConfirmed) {
      return json(
        { error: "You already have a confirmed table reservation for this café, date, and time." },
        409,
      );
    }

    let resolvedName = contactName;
    let resolvedEmail = contactEmail;
    if (!resolvedName || !resolvedEmail) {
      const { data: prof } = await db
        .from("profiles")
        .select("first_name, last_name, email")
        .eq("id", userId)
        .maybeSingle();
      if (prof) {
        if (!resolvedName) {
          resolvedName = [prof.first_name, prof.last_name].filter(Boolean).join(" ").trim() || "Datevra Member";
        }
        if (!resolvedEmail && prof.email) {
          resolvedEmail = String(prof.email).trim();
        }
      }
    }

    const resolvedVenue = `${cafe.name}, ${cafe.city}`;
    const updatedMeta = {
      cafeId: cafe.id,
      cafeName: cafe.name,
      cafeCity: cafe.city,
      slotDate: reservationDate,
      slotTime: preferredTime,
      venue: resolvedVenue,
      guestCount,
      contactName: resolvedName,
      contactEmail: resolvedEmail,
      note,
      partnerId: null,
    };

    // Reuse an unpaid pending table reservation order created within the last 30 minutes for the same slot
    const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: pendingRows } = await db
      .from("payments")
      .select("id, razorpay_order_id, amount, metadata")
      .eq("user_id", userId)
      .eq("kind", "table_reservation")
      .eq("status", "pending")
      .gte("created_at", thirtyMinAgo)
      .order("created_at", { ascending: false })
      .limit(5);

    const reusable = (pendingRows ?? []).find((row) => {
      const m = (row.metadata ?? {}) as Record<string, unknown>;
      return (
        row.razorpay_order_id &&
        Number(row.amount) === amountInr &&
        m.cafeId === cafe.id &&
        m.slotDate === reservationDate &&
        m.slotTime === preferredTime
      );
    });

    if (reusable?.razorpay_order_id) {
      await db.from("payments").update({ metadata: updatedMeta }).eq("id", reusable.id);
      return json({
        paymentId: reusable.id,
        orderId: reusable.razorpay_order_id,
        amount: amountPaise,
        amountInr,
        currency: "INR",
        keyId,
        cafeName: cafe.name,
        cafeCity: cafe.city,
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
        receipt: `dvr_tbl_${crypto.randomUUID().slice(0, 28)}`,
        notes: {
          kind: "table_reservation",
          cafe_id: cafe.id,
          slot_date: reservationDate,
          slot_time: preferredTime,
          user_id: userId,
          app: "datevra",
        },
      }),
    });

    if (!orderRes.ok) {
      const text = await orderRes.text().catch(() => "");
      console.error("[create-order] Razorpay table reservation order failed:", orderRes.status, text);
      return json({ error: "Could not create a payment order. Please try again." }, 502);
    }
    const order = await orderRes.json();

    const { data: payment, error: payErr } = await db
      .from("payments")
      .insert({
        user_id: userId,
        kind: "table_reservation",
        amount: amountInr,
        plan_id: null,
        experience_id: null,
        status: "pending",
        razorpay_order_id: order.id,
        method: "razorpay",
        metadata: updatedMeta,
      })
      .select("id")
      .single();

    if (payErr || !payment) {
      console.error("[create-order] Could not record table reservation payment:", payErr);
      return json({ error: "Could not record the table reservation payment. Please try again." }, 500);
    }

    return json({
      paymentId: payment.id,
      orderId: order.id,
      amount: order.amount,
      amountInr,
      currency: order.currency,
      keyId,
      cafeName: cafe.name,
      cafeCity: cafe.city,
    });
  }

  // ---- Flow 2: Experience Reservation (Dormant unless enabled by admin) ----
  if (body.kind === "experience") {
    const { data: settingsRow } = await db
      .from("platform_settings")
      .select("premium_experiences_enabled")
      .eq("id", 1)
      .maybeSingle();
    if (!settingsRow?.premium_experiences_enabled) {
      return json(
        {
          error: "Premium date experiences are currently unavailable. Please use Table Reservation.",
          code: "PREMIUM_EXPERIENCES_DORMANT",
        },
        403,
      );
    }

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
      amountInr,
      currency: order.currency,
      keyId,
      experienceTitle: exp.title,
      venue: resolvedVenue,
    });
  }

  // ---- Flow 1: Membership Purchase (existing behavior preserved) ----
  const planId = body.planId as string;
  if (!VALID_PLANS.includes(planId as (typeof VALID_PLANS)[number])) {
    return json({ error: "Invalid plan" }, 400);
  }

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