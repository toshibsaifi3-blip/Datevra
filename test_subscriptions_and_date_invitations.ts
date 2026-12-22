import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// tsx executes JSX using classic React.createElement unless global React is bound
(globalThis as unknown as { React: typeof React }).React = React;

// Minimal in-memory localStorage shim for Node test execution
if (typeof (globalThis as { localStorage?: Storage }).localStorage === "undefined") {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
  };
}

import { PLANS } from "./src/data/seed";
import {
  PLAN_ENTITLEMENTS,
  SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT,
  SUBSCRIPTION_COMPARISON_ROWS,
  computeBillingPeriodWindow,
  derivePublicMemberCode,
} from "./src/lib/subscriptionPlans";
import { SubscriptionComparisonTable } from "./src/components/SubscriptionComparisonTable";
import { mapPlan } from "./src/lib/supabase/mappers";
import * as mockDb from "./src/lib/mockDb";

function resetState() {
  mockDb.resetDemo();
}

function futureDateIso(daysAhead = 5): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// PART 1 — COMPLETE SUBSCRIPTION PLANS & COMPARISON TABLE
// ---------------------------------------------------------------------------

test("Part 1.1: Exact subscription tiers, prices (₹499/₹799/₹1,199), taglines, descriptions, and features", () => {
  assert.equal(PLANS.length, 3);

  const [select, signature, prive] = PLANS;

  // Select — ₹499/month
  assert.equal(select.id, "connect");
  assert.equal(select.name, "Select");
  assert.equal(select.price, 499);
  assert.equal(select.tagline, "Begin with intention.");
  assert.equal(select.description, "For people who want a better dating experience.");
  assert.deepEqual(select.features, [
    "Premium membership badge",
    "Priority profile visibility",
    "5 Daily Super Likes",
    "3 Profile Boosts per month",
    "Advanced age and distance filters",
    "See who liked your profile",
    "Unlimited profile discovery",
    "Rewind your last 5 skipped profiles",
    "Verified profile preference",
    "Premium profile themes",
  ]);

  // Signature — ₹799/month
  assert.equal(signature.id, "plus");
  assert.equal(signature.name, "Signature");
  assert.equal(signature.price, 799);
  assert.equal(signature.tagline, "Be discovered, beautifully.");
  assert.equal(signature.description, "For people who want to make meaningful connections.");
  assert.deepEqual(signature.features, [
    "Everything in Select, plus:",
    "10 Daily Super Likes",
    "6 Profile Boosts per month",
    "Priority discovery placement",
    "Advanced compatibility filters",
    "See who viewed your profile",
    "Read receipts for your messages",
    "Unlimited profile rewinds",
    "Incognito browsing mode",
    "Exclusive profile customization",
    "Voice introduction on your profile",
    "Priority customer support",
  ]);

  // Privé — ₹1,199/month (NEVER ₹1,499)
  assert.equal(prive.id, "elite");
  assert.equal(prive.name, "Privé");
  assert.equal(prive.price, 1199);
  assert.equal(prive.tagline, "The Datevra signature.");
  assert.equal(prive.description, "For those who appreciate something beyond ordinary dating.");
  assert.deepEqual(prive.features, [
    "Everything in Signature, plus:",
    "15 Daily Super Likes",
    "12 Profile Boosts per month",
    "Highest discovery priority",
    "Exclusive Privé membership badge",
    "Advanced compatibility insights",
    "Private browsing experience",
    "Unlimited profile customization",
    "Exclusive profile spotlight",
    "Personalised dating recommendations",
    "Priority assistance from the Datevra team",
    "Monthly curated introductions (mutual interest required)",
    "Early access to new Datevra features",
    "Invitations to selected Privé experiences and events",
  ]);

  // Entitlements align with exact plan pricing and Date Invitation quotas
  assert.equal(PLAN_ENTITLEMENTS.free.dateInvitationsPerPeriod, 0);
  assert.equal(PLAN_ENTITLEMENTS.connect.dateInvitationsPerPeriod, 0);
  assert.equal(PLAN_ENTITLEMENTS.plus.dateInvitationsPerPeriod, 50);
  assert.equal(PLAN_ENTITLEMENTS.elite.dateInvitationsPerPeriod, null);

  // Legacy DB row enrichment via mapPlan never surfaces outdated ₹1,499
  const enrichedPrive = mapPlan({ id: "elite", name: "Privé", price: 1499, tagline: "old", features: [] });
  assert.equal(enrichedPrive.price, 1199);
  assert.equal(enrichedPrive.tagline, "The Datevra signature.");
  assert.equal(enrichedPrive.description, "For those who appreciate something beyond ordinary dating.");
  assert.equal(enrichedPrive.features.length, 14);
});

test("Part 1.2: SubscriptionComparisonTable renders itemized GST pricing and all plan benefits", () => {
  assert.equal(SUBSCRIPTION_COMPARISON_ROWS.length, 13);

  const html = renderToStaticMarkup(React.createElement(SubscriptionComparisonTable));
  assert.match(html, /Plan price \(excl\. GST\)/);
  assert.match(html, /GST \(18%\)/);
  assert.match(html, /Total payable \(incl\. GST\)/);
  assert.match(html, /₹499/);
  assert.match(html, /₹799/);
  assert.match(html, /₹1,199/);
  assert.match(html, /₹588\.82/);
  assert.match(html, /₹942\.82/);
  assert.match(html, /₹1,414\.82/);
  assert.doesNotMatch(html, /1,499|1499/);
  assert.match(html, /Premium Badge/);
  assert.match(html, /Exclusive/);
  assert.match(html, /Daily Super Likes/);
  assert.match(html, /Monthly Profile Boosts/);
  assert.match(html, /Advanced Filters/);
  assert.match(html, /See Who Liked You/);
  assert.match(html, /See Profile Visitors/);
  assert.match(html, /Read Receipts/);
  assert.match(html, /Incognito Mode/);
  assert.match(html, /Voice Introduction/);
  assert.match(html, /Compatibility Insights/);
  assert.match(html, /Basic/);
  assert.match(html, /Advanced/);
  assert.match(html, /Curated Introductions/);
  assert.match(html, /Profile Makeover/);
  assert.match(html, /Privé Concierge/);
  assert.match(html, /50 invitations per billing period/);
  assert.match(html, /Unlimited invitations/);
});

// ---------------------------------------------------------------------------
// PART 2 — INSTAGRAM-STYLE SEARCH
// ---------------------------------------------------------------------------

test("Parts 2–6: Offline demo mode intentionally fails closed and enforces backend-only member invitations & reservations", () => {
  resetState();

  assert.throws(
    () => mockDb.searchMembersForDateInvitation("u-aarav", "Meera"),
    /Member invitations require the connected Datevra backend\./,
  );
  assert.throws(
    () => mockDb.getMyDateInvitationAllowance("u-vivaan"),
    /Member invitation allowances require the connected Datevra backend\./,
  );
  assert.throws(
    () => mockDb.sendMemberDateInvitation("u-vivaan", "u-meera"),
    /Sending member invitations requires the connected Datevra backend\./,
  );
  assert.throws(
    () => mockDb.listMyMemberDateInvitations("u-aarav"),
    /Member invitations require the connected Datevra backend\./,
  );
  assert.throws(
    () => mockDb.respondToMemberDateInvitation("inv-1", "u-meera", true),
    /Responding to member invitations requires the connected Datevra backend\./,
  );
  assert.throws(
    () => mockDb.chooseDateInvitationManageByOwn("inv-1", "u-aarav"),
    /Managing a member invitation requires the connected Datevra backend\./,
  );

  const realCafe = mockDb.listCafes()[0];
  assert.ok(realCafe, "Real seeded cafes must exist");
  assert.throws(
    () =>
      mockDb.submitDateInvitationReservation(
        {
          invitationId: "inv-1",
          cafeId: realCafe.id,
          reservationDate: futureDateIso(4),
          preferredTime: "7:30 PM",
          guestCount: 2,
        },
        "u-meera",
      ),
    /Reservation requests require the connected Datevra backend\./,
  );

  // Ordinary members CANNOT access admin reservation endpoints
  assert.throws(() => mockDb.adminListInvitationReservations("u-aarav"), /PERMISSION_DENIED/);
  assert.throws(
    () => mockDb.adminUpdateInvitationReservationStatus("res-1", "confirmed", "u-aarav"),
    /PERMISSION_DENIED/,
  );

  // Even admins cannot manually approve reservations — confirmation requires verified payment
  assert.deepEqual(mockDb.adminListInvitationReservations("admin-1"), []);
  assert.throws(
    () => mockDb.adminUpdateInvitationReservationStatus("res-1", "confirmed", "admin-1", "Manual"),
    /MANUAL_APPROVAL_DISABLED/,
  );
});

// ---------------------------------------------------------------------------
// PART 7 — MIGRATION 038 STRUCTURAL & SECURITY VERIFICATION
// ---------------------------------------------------------------------------

test("Migration 038 SQL enforces concurrency locks, RLS, least-privilege grants, exact ₹499/₹799/₹1,199 pricing, and zero private search leaks", () => {
  const migPath = path.join(
    process.cwd(),
    "db/migrations/038_member_date_invitations_and_reservations.sql",
  );
  assert.ok(fs.existsSync(migPath), "Migration 038 file must exist");
  const sql = fs.readFileSync(migPath, "utf-8");

  // Authoritative plan pricing, never ₹1,499
  assert.match(sql, /'connect',\s*'Select',\s*499/);
  assert.match(sql, /'plus',\s*'Signature',\s*799/);
  assert.match(sql, /'elite',\s*'Privé',\s*1199/);
  assert.doesNotMatch(sql, /\b1499\b|1,499/);

  // Row-level locking for concurrency-safe 50-cap enforcement
  assert.match(sql, /FROM public\.profiles\s+WHERE id = v_uid\s+FOR UPDATE/);
  assert.match(sql, /FROM public\.subscriptions s[\s\S]+FOR UPDATE/);
  assert.match(sql, /IF v_used >= 50 THEN/);

  // Unique constraint preventing duplicate reservation requests per invitation
  assert.match(sql, /invitation_id\s+uuid NOT NULL UNIQUE REFERENCES public\.member_date_invitations/);
  assert.match(sql, /status\s+text NOT NULL DEFAULT 'pending'/);

  // Strict RLS & least-privilege grants
  assert.match(sql, /ALTER TABLE public\.member_date_invitations ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE public\.date_invitation_reservations ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON public\.member_date_invitations FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT SELECT ON public\.member_date_invitations TO authenticated/);
  assert.match(sql, /REVOKE ALL ON public\.date_invitation_reservations FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT SELECT ON public\.date_invitation_reservations TO authenticated/);
  assert.match(sql, /SET search_path = pg_catalog, public, pg_temp/);
  assert.match(sql, /NOT public\.is_admin\(\)/);

  // Search RPC never returns email/phone and returns 0 rows on empty query
  const searchFnStart = sql.indexOf("CREATE OR REPLACE FUNCTION public.search_members_for_date_invitation");
  const searchFnEnd = sql.indexOf("REVOKE ALL ON FUNCTION public.search_members_for_date_invitation");
  const searchFnSql = sql.slice(searchFnStart, searchFnEnd);
  assert.match(searchFnSql, /IF char_length\(v_clean\) = 0 THEN\s+RETURN;/);
  assert.doesNotMatch(searchFnSql, /p\.email|phone/i);

  // Billing period window helper matches 30-day cycle math
  const cycle1 = computeBillingPeriodWindow(
    "2026-01-01T00:00:00.000Z",
    "2026-04-01T00:00:00.000Z",
    Date.parse("2026-01-15T00:00:00.000Z"),
  );
  const cycle2 = computeBillingPeriodWindow(
    "2026-01-01T00:00:00.000Z",
    "2026-04-01T00:00:00.000Z",
    Date.parse("2026-02-05T00:00:00.000Z"),
  );
  assert.equal(cycle1.periodStart, "2026-01-01T00:00:00.000Z");
  assert.equal(cycle1.periodEnd, "2026-01-31T00:00:00.000Z");
  assert.equal(cycle2.periodStart, "2026-01-31T00:00:00.000Z");
  assert.equal(cycle2.periodEnd, "2026-03-02T00:00:00.000Z");
});
