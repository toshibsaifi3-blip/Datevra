import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

(globalThis as { React?: typeof React }).React = React;

import Legal from "./src/pages/public/Legal";
import { isDemoCafe, isEligibleCafeRow, sanitizeCafeList } from "./src/lib/cafeFilter";
import { mapCafe } from "./src/lib/supabase/mappers";
import type { Cafe } from "./src/lib/types";

test("BUG 2: /refund renders Select (₹499), Signature (₹799), and Privé (₹1,199) with zero outdated tier names and intact policy terms", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ["/refund"] },
      React.createElement(Legal, { slug: "refund" }),
    ),
  );

  assert.ok(html.includes("Refund Policy"));
  assert.ok(html.includes("Select ₹499"), "Refund policy must mention Select ₹499");
  assert.ok(html.includes("Signature ₹799"), "Refund policy must mention Signature ₹799");
  assert.ok(html.includes("Privé ₹1,199"), "Refund policy must mention Privé ₹1,199");
  assert.equal(/\bConnect\b/.test(html), false, "Outdated tier name 'Connect' must not appear on /refund");
  assert.equal(/\bPlus\b/.test(html), false, "Outdated tier name 'Plus' must not appear on /refund");
  assert.equal(/\bElite\b/.test(html), false, "Outdated tier name 'Elite' must not appear on /refund");

  // Legal meaning & eligibility criteria preserved
  assert.ok(html.includes("within 7 days of purchase"));
  assert.ok(html.includes("at least 72 hours before"));
  assert.ok(html.includes("7–10 business days"));
  assert.ok(html.includes("never guarantee matches"));
});

test("BUG 1: sanitizeCafeList & isEligibleCafeRow preserve real DB records and IDs while returning empty when no eligible records exist", () => {
  // 1. Empty DB result returns [] instead of fabricating seed venues
  assert.deepEqual(sanitizeCafeList([]), []);

  // 2. Real Supabase rows (both partner=false and partner=true) remain eligible when not demo/inactive
  const realRows = [
    {
      id: "c-hot-stag-del",
      name: "Café Hot Stag",
      city: "Delhi",
      address: "1st Floor, Opp. Deer Park, Ayyappa Temple Road, Dilshad Garden, Delhi-110095",
      description: "",
      image: "/assets/cafes/hot-stag-1.jpg",
      price_range: "₹₹",
      opening_hours: "",
      experiences: ["Premium Date"],
      booking_info: "",
      rating: 0,
      partner: false,
      commission_pct: 0,
      agreement_ref: null,
      total_bookings: 0,
      revenue: 0,
      is_demo: false,
    },
    {
      id: "cf-custom-partner-1",
      name: "Atelier Velvet",
      city: "Mumbai",
      address: "Bandra West, Mumbai",
      description: "Intimate candlelit coffee room.",
      image: "/assets/cafes/custom.jpg",
      price_range: "₹₹₹",
      opening_hours: "11:00 AM – 11:00 PM",
      experiences: ["Candlelight Coffee"],
      booking_info: "Reserved corner seating.",
      rating: 4.9,
      partner: true,
      commission_pct: 10,
      agreement_ref: "CAFE-2026-01",
      total_bookings: 4,
      revenue: 8000,
      is_demo: false,
      status: "approved",
      active: true,
    },
  ];

  const mappedEligible: Cafe[] = realRows.filter((r) => isEligibleCafeRow(r)).map((r) => mapCafe(r));
  const sanitized = sanitizeCafeList(mappedEligible);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].id, "c-hot-stag-del");
  assert.equal(sanitized[1].id, "cf-custom-partner-1");
  assert.equal(sanitized[1].partner, true);

  // 3. Retired demo, inactive, or unapproved rows are excluded
  assert.equal(isEligibleCafeRow({ id: "c-lodhi-del", is_demo: true }), false);
  assert.equal(isEligibleCafeRow({ id: "cf-x", is_demo: false, active: false }), false);
  assert.equal(isEligibleCafeRow({ id: "cf-y", is_demo: false, approved: false }), false);
  assert.equal(isEligibleCafeRow({ id: "cf-z", is_demo: false, status: "inactive" }), false);
  assert.equal(isEligibleCafeRow({ id: "cf-p", is_demo: false, status: "pending" }), false);
  assert.equal(
    isDemoCafe(mapCafe({ id: "c-roastery-mum", name: "Kala Ghoda Roastery", city: "Mumbai", address: "Kala Ghoda" })),
    true,
  );
  assert.deepEqual(
    sanitizeCafeList([
      mapCafe({ id: "c-roastery-mum", name: "Kala Ghoda Roastery", city: "Mumbai", address: "Kala Ghoda" }),
    ]),
    [],
  );

  // 4. Supabase listCafes and getCafe surface query errors cleanly and NEVER use SEED_CAFES
  const sbDbSrc = fs.readFileSync(path.resolve("src/lib/supabase/db.ts"), "utf8");
  assert.equal(sbDbSrc.includes("SEED_CAFES"), false, "src/lib/supabase/db.ts must not reference SEED_CAFES");

  const listCafesSlice = sbDbSrc.slice(
    sbDbSrc.indexOf("async function listCafes()"),
    sbDbSrc.indexOf("async function getCafe("),
  );
  assert.ok(listCafesSlice.includes("throw new Error"), "listCafes must surface Supabase query errors");
  assert.equal(listCafesSlice.includes("sanitizeCafeList([])"), false, "listCafes must not inject seed fallback on error");

  const getCafeSlice = sbDbSrc.slice(
    sbDbSrc.indexOf("async function getCafe("),
    sbDbSrc.indexOf("async function upsertCafe("),
  );
  assert.ok(getCafeSlice.includes("throw new Error"), "getCafe must surface Supabase query errors");
  assert.equal(getCafeSlice.includes("SEED_CAFES"), false, "getCafe must not inject or merge SEED_CAFES");
});

test("BUG 1: public café modules isolate SEED_CAFES to mockDb, avoid false partner-café claims, and surface error/retry UI", () => {
  const checkedPaths = [
    "src/lib/cafeFilter.ts",
    "src/lib/supabase/db.ts",
    "src/pages/public/CafesPublic.tsx",
    "src/pages/CafesPage.tsx",
    "src/pages/public/CafeDetail.tsx",
  ];
  for (const rel of checkedPaths) {
    const src = fs.readFileSync(path.resolve(rel), "utf8");
    assert.equal(src.includes("SEED_CAFES"), false, `${rel} must not import or use SEED_CAFES`);
  }

  const cafesPublicSrc = fs.readFileSync(path.resolve("src/pages/public/CafesPublic.tsx"), "utf8");
  const cafesPageSrc = fs.readFileSync(path.resolve("src/pages/CafesPage.tsx"), "utf8");
  const cafeDetailSrc = fs.readFileSync(path.resolve("src/pages/public/CafeDetail.tsx"), "utf8");

  assert.equal(
    /Hand-picked partner cafés/i.test(cafesPublicSrc),
    false,
    "CafesPublic hero must not falsely claim listed partner=false venues are partner cafés",
  );
  assert.equal(
    /Hand-picked partner cafés/i.test(cafesPageSrc),
    false,
    "CafesPage hero must not falsely claim listed partner=false venues are partner cafés",
  );
  assert.ok(cafesPublicSrc.includes("c.partner && <Badge"), "Partner badge must stay gated strictly on c.partner");
  assert.ok(cafeDetailSrc.includes("cafe.partner && <Badge"), "Detail partner badge must stay gated strictly on cafe.partner");

  // Error UI with Retry button distinct from EmptyState
  assert.ok(cafesPublicSrc.includes('role="alert"'), "CafesPublic must render a genuine alert container on error");
  assert.ok(cafesPublicSrc.includes("Try again"), "CafesPublic error state must provide a retry button");
  assert.ok(cafesPublicSrc.includes("onClick={refresh}"), "CafesPublic retry button must trigger refresh");

  assert.ok(cafeDetailSrc.includes('role="alert"'), "CafeDetail must render a genuine alert container on error");
  assert.ok(cafeDetailSrc.includes("Try again"), "CafeDetail error state must provide a retry button");
  assert.ok(cafeDetailSrc.includes("onClick={refresh}"), "CafeDetail retry button must trigger refresh");
});

