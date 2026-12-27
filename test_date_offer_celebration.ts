import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Node test shims for tsx classic JSX runtime and mockDb localStorage access
(globalThis as Record<string, unknown>).React = React;
if (typeof (globalThis as Record<string, unknown>).localStorage === "undefined") {
  const storageMap = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => {
      storageMap.clear();
    },
    get length() {
      return storageMap.size;
    },
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
  };
}

import {
  DATE_OFFER_FRESHNESS_WINDOW_MS,
  DATE_OFFER_HEADLINE,
  DATE_OFFER_PRIMARY_CTA,
  DATE_OFFER_SKIP_CTA,
  DATE_OFFER_SUBTEXT,
  DATE_OFFER_VIDEO_SRC,
  buildDateOfferTargetPath,
  createDateOfferCelebrationController,
  createMemoryConsumedOfferStore,
  findEligibleDateOfferCelebration,
  isOfferEligibleForRecipient,
} from "./src/lib/dateOfferCelebration";
import DateOfferCelebrationOverlay from "./src/components/DateOfferCelebrationOverlay";
import * as mockDb from "./src/lib/mockDb";
import { mapAutomaticDateOffer, mapManualDateOffer } from "./src/lib/supabase/mappers";
import type { AutomaticDateOffer, ManualDateOffer } from "./src/lib/types";

const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const FUTURE_ISO = new Date(NOW + 4 * 24 * 60 * 60 * 1000).toISOString();
const RECENT_ISO = new Date(NOW - 5 * 60 * 1000).toISOString();
const OLD_ISO = new Date(NOW - DATE_OFFER_FRESHNESS_WINDOW_MS - 60_000).toISOString();

function makeAutoOffer(overrides: Partial<AutomaticDateOffer> = {}): AutomaticDateOffer {
  return {
    id: "ado-test-1",
    batchId: "batch-1",
    matchId: "m-1",
    userA: "u-aarav",
    userB: "u-meera",
    experienceId: "e-golden-hour",
    cafeId: "c-hot-stag-del",
    suggestedDate: "2026-12-10",
    suggestedTime: "19:00",
    venue: "Café Hot Stag, Dilshad Garden",
    message: "Congratulations on your milestone match!",
    status: "pending",
    userAResponse: null,
    userBResponse: null,
    userACelebrationShownAt: null,
    userBCelebrationShownAt: null,
    expiresAt: FUTURE_ISO,
    bookingId: null,
    createdAt: RECENT_ISO,
    ...overrides,
  };
}

function makeManualOffer(overrides: Partial<ManualDateOffer> = {}): ManualDateOffer {
  return {
    id: "mdo-test-1",
    userA: "u-aarav",
    userB: "u-meera",
    matchId: "m-1",
    experienceId: "e-golden-hour",
    cafeId: "c-karmala-del",
    suggestedDate: "2026-12-12",
    suggestedTime: "18:30",
    venue: "KARMALA CAFE & RESTAURANT",
    message: "Your concierge has curated an evening for you.",
    status: "pending",
    userAResponse: null,
    userBResponse: null,
    userACelebrationShownAt: null,
    userBCelebrationShownAt: null,
    expiresAt: FUTURE_ISO,
    bookingId: null,
    createdByAdminId: "admin-1",
    createdAt: RECENT_ISO,
    ...overrides,
  };
}

test("1. Newly delivered automatic & manual date offers trigger celebration with exact attached video asset", () => {
  const videoFsPath = path.resolve(
    process.cwd(),
    "public",
    DATE_OFFER_VIDEO_SRC.replace(/^\//, ""),
  );
  assert.ok(fs.existsSync(videoFsPath), `Expected exact attached video at ${videoFsPath}`);
  const stat = fs.statSync(videoFsPath);
  assert.ok(stat.size > 1_000_000, "Attached video asset should be the full unmodified MP4");
  assert.equal(
    DATE_OFFER_VIDEO_SRC,
    "/assets/aistudio/DATE-OFFER-no-watermark_735759b1.mp4",
  );

  const auto = makeAutoOffer();
  const autoPayload = findEligibleDateOfferCelebration([auto], [], "u-aarav", {
    nowMs: NOW,
  });
  assert.ok(autoPayload);
  assert.equal(autoPayload.offerId, "ado-test-1");
  assert.equal(autoPayload.source, "automatic");
  assert.equal(autoPayload.recipientUserId, "u-aarav");

  const manual = makeManualOffer();
  const manualPayload = findEligibleDateOfferCelebration([], [manual], "u-meera", {
    nowMs: NOW,
  });
  assert.ok(manualPayload);
  assert.equal(manualPayload.offerId, "mdo-test-1");
  assert.equal(manualPayload.source, "manual");
  assert.equal(manualPayload.recipientUserId, "u-meera");
});

test("2. Only the intended recipient sees the celebration; non-recipients never do; per-recipient ack is independent", () => {
  const offer = makeManualOffer({
    userA: "u-aarav",
    userB: "u-meera",
    userACelebrationShownAt: RECENT_ISO,
    userBCelebrationShownAt: null,
  });

  // Unrelated user never sees it
  assert.equal(
    isOfferEligibleForRecipient(offer, "manual", "u-stranger", { nowMs: NOW }),
    false,
  );
  // userA already acknowledged -> does not replay
  assert.equal(
    isOfferEligibleForRecipient(offer, "manual", "u-aarav", { nowMs: NOW }),
    false,
  );
  // userB has not yet acknowledged -> still eligible
  assert.equal(
    isOfferEligibleForRecipient(offer, "manual", "u-meera", { nowMs: NOW }),
    true,
  );
});

test("3. VIEW DATE OFFER resolves to the exact real offer ID and Bookings page targets that offer card", () => {
  const target = buildDateOfferTargetPath("mdo-real-987", "manual");
  assert.equal(target, "/bookings?offer=mdo-real-987&source=manual");

  const autoTarget = buildDateOfferTargetPath("ado-real-123", "automatic");
  assert.equal(autoTarget, "/bookings?offer=ado-real-123");
  assert.equal(buildDateOfferTargetPath("a&b", "automatic"), "/bookings?offer=a%26b");
  const view = fs.readFileSync("src/pages/user/Bookings.tsx", "utf8");
  assert.doesNotMatch(view, /100[- ]match|milestone date|automatic curated offers|automatic date offer/i);
  assert.match(view, /autoOffers.length > 0/);
  assert.match(view, /respondAuto\(offer.id, true\)/);
  assert.match(view, /respondAuto\(offer.id, false\)/);

  const bookingsSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/pages/user/Bookings.tsx"),
    "utf8",
  );
  assert.ok(bookingsSrc.includes('searchParams.get("offer")'));
  assert.ok(bookingsSrc.includes("id={`date-offer-${offer.id}`}"));
  assert.ok(bookingsSrc.includes("data-offer-id={offer.id}"));
});

test("4. SKIP closes and permanently consumes the celebration for that recipient", async () => {
  const store = createMemoryConsumedOfferStore();
  let ackCalls = 0;
  const controller = createDateOfferCelebrationController({
    userId: "u-aarav",
    consumedStore: store,
    acknowledge: async (source, offerId, userId) => {
      ackCalls += 1;
      assert.equal(source, "manual");
      assert.equal(offerId, "mdo-skip-1");
      assert.equal(userId, "u-aarav");
      return new Date(NOW).toISOString();
    },
  });

  const offer = makeManualOffer({ id: "mdo-skip-1" });
  const first = controller.evaluate([], [offer], NOW);
  assert.ok(first);
  assert.equal(controller.getActive()?.offerId, "mdo-skip-1");

  await controller.consume(first);
  assert.equal(controller.getActive(), null);
  assert.equal(ackCalls, 1);
  assert.equal(controller.hasBeenShown("manual", "mdo-skip-1"), true);

  // Even if server payload still arrives stale, it never replays
  const replay = controller.evaluate([], [offer], NOW + 1000);
  assert.equal(replay, null);
});

test("5. Failed, cancelled, expired, declined, accepted, or already-responded offers never trigger celebration", () => {
  const invalidOffers: ManualDateOffer[] = [
    makeManualOffer({ id: "cancelled-1", status: "cancelled" }),
    makeManualOffer({ id: "declined-1", status: "declined" }),
    makeManualOffer({ id: "expired-status-1", status: "expired" }),
    makeManualOffer({ id: "accepted-1", status: "accepted" }),
    makeManualOffer({
      id: "expired-time-1",
      status: "pending",
      expiresAt: new Date(NOW - 1000).toISOString(),
    }),
    makeManualOffer({
      id: "already-responded-1",
      status: "pending",
      userAResponse: true,
    }),
    makeManualOffer({
      id: "",
      status: "pending",
    }),
  ];

  for (const bad of invalidOffers) {
    assert.equal(
      isOfferEligibleForRecipient(bad, "manual", "u-aarav", { nowMs: NOW }),
      false,
      `Offer ${bad.id || "<empty>"} (${bad.status}) must NOT trigger celebration`,
    );
  }
});

test("6 & 7. Rerenders, repeated realtime events, and reconnects do not replay or duplicate acks", async () => {
  const store = createMemoryConsumedOfferStore();
  let ackCount = 0;
  const controller = createDateOfferCelebrationController({
    userId: "u-aarav",
    consumedStore: store,
    acknowledge: async () => {
      ackCount += 1;
      await new Promise((r) => setTimeout(r, 10));
      return new Date(NOW).toISOString();
    },
  });

  const offer = makeAutoOffer({ id: "ado-dedupe-1" });

  // Initial delivery triggers once
  const first = controller.evaluate([offer], [], NOW);
  assert.ok(first);

  // Simulated React StrictMode double effect, rerenders, and 5 rapid realtime pushes
  for (let i = 0; i < 5; i += 1) {
    assert.equal(controller.evaluate([offer], [], NOW + i * 100), null);
  }

  // Concurrent consume calls (e.g., rapid double-click on VIEW DATE OFFER or SKIP) only ack once
  await Promise.all([controller.consume(first), controller.consume(first)]);
  assert.equal(ackCount, 1);

  // Post-dismissal realtime reconnect with same offer never replays
  assert.equal(controller.evaluate([offer], [], NOW + 5000), null);
});

test("8. Refresh (new controller instance) does not replay consumed offer via server ack or persisted store", async () => {
  const sharedStore = createMemoryConsumedOfferStore();
  const offer = makeManualOffer({ id: "mdo-refresh-1" });

  const session1 = createDateOfferCelebrationController({
    userId: "u-aarav",
    consumedStore: sharedStore,
    acknowledge: async () => new Date(NOW).toISOString(),
  });

  const shown = session1.evaluate([], [offer], NOW);
  assert.ok(shown);
  await session1.consume(shown);

  // Case A: Page refresh where remote server has persisted userACelebrationShownAt
  const refreshedFromServer = createDateOfferCelebrationController({
    userId: "u-aarav",
    consumedStore: createMemoryConsumedOfferStore(),
    acknowledge: async () => new Date(NOW).toISOString(),
  });
  const serverPersistedOffer = makeManualOffer({
    id: "mdo-refresh-1",
    userACelebrationShownAt: new Date(NOW).toISOString(),
  });
  assert.equal(refreshedFromServer.evaluate([], [serverPersistedOffer], NOW + 2000), null);

  // Case B: Page refresh before SQL migration 037 is applied -> persisted client store still blocks replay
  const refreshedLocalFallback = createDateOfferCelebrationController({
    userId: "u-aarav",
    consumedStore: sharedStore,
    acknowledge: async () => new Date(NOW).toISOString(),
  });
  assert.equal(refreshedLocalFallback.evaluate([], [offer], NOW + 2000), null);
});

test("9. Old pre-existing date offers do not trigger as new celebrations", () => {
  const staleOffer = makeAutoOffer({
    id: "ado-old-1",
    createdAt: OLD_ISO,
    userACelebrationShownAt: null,
  });

  assert.equal(
    isOfferEligibleForRecipient(staleOffer, "automatic", "u-aarav", { nowMs: NOW }),
    false,
  );

  // Backfilled historical offer from Migration 037 also never triggers even if recent
  const backfilledOffer = makeManualOffer({
    id: "mdo-backfilled-1",
    createdAt: RECENT_ISO,
    userACelebrationShownAt: RECENT_ISO,
  });
  assert.equal(
    isOfferEligibleForRecipient(backfilledOffer, "manual", "u-aarav", { nowMs: NOW }),
    false,
  );
});

test("10, 11 & 12. Rendered overlay satisfies mobile safe-area, desktop blurred vertical frame, aspect ratio, exact copy & a11y", () => {
  const payload = {
    offerId: "mdo-ui-1",
    source: "manual" as const,
    recipientUserId: "u-aarav",
    createdAt: RECENT_ISO,
    expiresAt: FUTURE_ISO,
    venue: "The Yumm Club, Preet Vihar",
    suggestedDate: "2026-12-15",
    suggestedTime: "19:30",
  };

  const html = renderToStaticMarkup(
    React.createElement(DateOfferCelebrationOverlay, {
      celebration: payload,
      onViewOffer: () => undefined,
      onSkip: () => undefined,
    }),
  );

  // Exact video asset used directly in <video>
  assert.ok(html.includes(DATE_OFFER_VIDEO_SRC));
  assert.ok(html.includes('data-testid="date-offer-celebration-video"'));

  // Exact required headline, subtext, and button labels
  assert.ok(html.includes(DATE_OFFER_HEADLINE));
  assert.ok(html.includes(DATE_OFFER_SUBTEXT));
  assert.ok(html.includes(DATE_OFFER_PRIMARY_CTA));
  assert.ok(html.includes(DATE_OFFER_SKIP_CTA));

  // Mobile safe-area & non-cropping vertical presentation
  assert.ok(html.includes("env(safe-area-inset-top)"));
  assert.ok(html.includes("env(safe-area-inset-bottom)"));
  assert.ok(html.includes("object-contain"));
  assert.ok(html.includes("aspect-[9/16]"));

  // Laptop/desktop blurred ambient extension preserving vertical aspect ratio
  assert.ok(html.includes("hidden md:block"));
  assert.ok(html.includes("blur-3xl"));

  // Accessibility dialog semantics
  assert.ok(html.includes('role="dialog"'));
  assert.ok(html.includes('aria-modal="true"'));
  assert.ok(html.includes('aria-labelledby="date-offer-celebration-title"'));
  assert.ok(html.includes('aria-describedby="date-offer-celebration-desc"'));
});

test("13. MockDb ack, Supabase mappers, and Migration 037 SQL preserve existing workflows & security", () => {
  // Supabase mappers preserve new nullable fields cleanly
  const mappedAuto = mapAutomaticDateOffer({
    id: "ado-map-1",
    batch_id: "b-1",
    match_id: "m-1",
    user_a: "u-a",
    user_b: "u-b",
    experience_id: "e-1",
    suggested_date: "2026-12-12",
    suggested_time: "19:00",
    venue: "Venue",
    status: "pending",
    expires_at: FUTURE_ISO,
    created_at: RECENT_ISO,
    user_a_celebration_shown_at: RECENT_ISO,
    user_b_celebration_shown_at: null,
  });
  assert.equal(mappedAuto.userACelebrationShownAt, RECENT_ISO);
  assert.equal(mappedAuto.userBCelebrationShownAt, null);

  const mappedManual = mapManualDateOffer({
    id: "mdo-map-1",
    user_a: "u-a",
    user_b: "u-b",
    experience_id: "e-1",
    suggested_date: "2026-12-12",
    suggested_time: "19:00",
    venue: "Venue",
    status: "pending",
    expires_at: FUTURE_ISO,
    created_by_admin_id: "admin-1",
    created_at: RECENT_ISO,
    user_a_celebration_shown_at: null,
    user_b_celebration_shown_at: RECENT_ISO,
  });
  assert.equal(mappedManual.userACelebrationShownAt, null);
  assert.equal(mappedManual.userBCelebrationShownAt, RECENT_ISO);

  // MockDb end-to-end recipient-scoped acknowledgement + existing offer creation/acceptance intact
  mockDb.resetDemo();
  const users = mockDb.allUsers().filter((u) => !u.isAdmin);
  assert.ok(users.length >= 3, "Expected seeded demo users");
  const [u1, u2, u3] = users;
  const created = mockDb.createManualDateOffer(
    {
      userAId: u1.id,
      userBId: u2.id,
      experienceId: "e-golden-hour",
      date: "2027-06-15",
      time: "19:00",
      venue: "Café Hot Stag",
    },
    "admin-1",
  );

  // Non-recipient cannot acknowledge
  assert.throws(
    () => mockDb.acknowledgeDateOfferCelebration("manual", created.id, u3.id),
    /OFFER_NOT_FOUND_OR_UNAUTHORIZED/,
  );

  // Recipient A acknowledges without affecting Recipient B
  const tsA = mockDb.acknowledgeDateOfferCelebration("manual", created.id, u1.id);
  assert.ok(tsA);
  const forU1 = mockDb.myManualDateOffers(u1.id).find((o) => o.id === created.id)!;
  const u1Ack = forU1.userA === u1.id ? forU1.userACelebrationShownAt : forU1.userBCelebrationShownAt;
  const u2Ack = forU1.userA === u2.id ? forU1.userACelebrationShownAt : forU1.userBCelebrationShownAt;
  assert.equal(u1Ack, tsA);
  assert.equal(u2Ack ?? null, null);

  // Idempotent second ack returns original timestamp
  const tsA2 = mockDb.acknowledgeDateOfferCelebration("manual", created.id, u1.id);
  assert.equal(tsA2, tsA);

  // Existing acceptance workflow still functions identically
  const afterAccept = mockDb.respondToManualDateOffer(created.id, u1.id, true);
  assert.equal(afterAccept.status, "pending");

  // Migration 037 verification: additive, backfills old rows, SECURITY DEFINER, hardened search_path & grants
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), "db/migrations/037_date_offer_received_celebration.sql"),
    "utf8",
  );
  assert.ok(sql.includes("ALTER TABLE public.automatic_date_offers"));
  assert.ok(sql.includes("ALTER TABLE public.manual_date_offers"));
  assert.ok(sql.includes("ADD COLUMN IF NOT EXISTS user_a_celebration_shown_at timestamptz"));
  assert.ok(sql.includes("ADD COLUMN IF NOT EXISTS user_b_celebration_shown_at timestamptz"));
  assert.ok(sql.includes("UPDATE public.automatic_date_offers"));
  assert.ok(sql.includes("UPDATE public.manual_date_offers"));
  assert.ok(sql.includes("CREATE OR REPLACE FUNCTION public.acknowledge_date_offer_celebration"));
  assert.ok(sql.includes("SECURITY DEFINER"));
  assert.ok(sql.includes("SET search_path = pg_catalog, public, pg_temp"));
  assert.ok(sql.includes("AND (user_a = v_uid OR user_b = v_uid)"));
  assert.ok(sql.includes("REVOKE ALL ON FUNCTION public.acknowledge_date_offer_celebration(text, uuid) FROM PUBLIC, anon;"));
  assert.ok(sql.includes("GRANT EXECUTE ON FUNCTION public.acknowledge_date_offer_celebration(text, uuid) TO authenticated;"));
  assert.ok(!sql.includes("respond_to_automatic_date_offer"), "Must not touch acceptance RPCs");
  assert.ok(!sql.includes("respond_to_manual_date_offer"), "Must not touch acceptance RPCs");
});
