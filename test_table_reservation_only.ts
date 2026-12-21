import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const memStorage = new Map<string, string>();
(globalThis as unknown as Record<string, unknown>).window = {
  localStorage: {
    getItem: (k: string) => memStorage.get(k) ?? null,
    setItem: (k: string, v: string) => memStorage.set(k, v),
    removeItem: (k: string) => memStorage.delete(k),
    clear: () => memStorage.clear(),
  },
  sessionStorage: {
    getItem: (k: string) => memStorage.get(`s:${k}`) ?? null,
    setItem: (k: string, v: string) => memStorage.set(`s:${k}`, v),
    removeItem: (k: string) => memStorage.delete(`s:${k}`),
    clear: () => {},
  },
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};
(globalThis as unknown as Record<string, unknown>).localStorage = (
  globalThis as unknown as { window: { localStorage: Storage } }
).window.localStorage;

import * as mockDb from "./src/lib/mockDb";
import { buildUnifiedAdminReservations } from "./src/lib/reservationCheckout";

const ROOT = process.cwd();
function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function futureIsoDate(daysAhead = 7): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return d.toISOString().slice(0, 10);
}

describe("Change 3 — Table Reservation Only (₹499/-) & Dormant Premium Experiences", () => {
  beforeEach(() => {
    memStorage.clear();
    mockDb.resetDemo();
  });

  it("keeps premiumExperiencesEnabled dormant (false) by default across DB, mappers, SQL, and UI", () => {
    const settings = mockDb.getSettings();
    assert.equal(settings.premiumExperiencesEnabled, false);

    const mig050 = read("db/migrations/050_table_reservation_and_dormant_premium_flag.sql");
    assert.match(mig050, /premium_experiences_enabled boolean NOT NULL DEFAULT false/);

    const mappersSrc = read("src/lib/supabase/mappers.ts");
    assert.match(mappersSrc, /premiumExperiencesEnabled:\s*bool\(r\.premium_experiences_enabled,\s*false\)/);

    const expPageSrc = read("src/pages/ExperiencesPage.tsx");
    assert.match(expPageSrc, /premiumEnabled \? TABS : TABS\.filter\(\(t\) => t\.id !== "applications"\)/);
  });

  it("public Experiences UI removes legacy Premium Date packages & prices and renders exact ₹499/- copy", () => {
    const expPublicSrc = read("src/pages/public/ExperiencesPublic.tsx");

    // Forbidden hardcoded packages & prices
    for (const forbidden of [
      "Premium Date",
      "Premium Coffee Date",
      "Italian Cuisine Date",
      "Live Karaoke",
      "3200",
      "3,200",
      "4500",
      "4,500",
      "13000",
      "13,000",
      "25000",
      "25,000",
    ]) {
      assert.equal(
        expPublicSrc.includes(forbidden),
        false,
        `ExperiencesPublic.tsx must not contain legacy package/price '${forbidden}'`,
      );
    }

    // Exact required copy & actions
    assert.ok(expPublicSrc.includes("Café Hot Stag"));
    assert.ok(expPublicSrc.includes("Karma La Cafe"));
    assert.ok(expPublicSrc.includes("Reserve a Table by Datevra"));
    assert.ok(expPublicSrc.includes("and have a nice experience."));
    assert.ok(expPublicSrc.includes("Table Booking: ₹{reservationFee"));
    assert.ok(expPublicSrc.includes("Reserve a Table"));
    assert.ok(expPublicSrc.includes('navigate("/cafe-reservation"'));
    assert.ok(!expPublicSrc.includes("Online Payments Unavailable"));
    assert.ok(!expPublicSrc.includes("Table reservation payments are temporarily unavailable."));

    const adminBookingsSrc = read("src/pages/admin/Bookings.tsx");
    assert.ok(adminBookingsSrc.includes("Table reservations, experience reservations, and Date Invitation reservations will appear here automatically."));
    assert.ok(adminBookingsSrc.includes("Direct UPI checkout is available."));
    assert.ok(!expPublicSrc.includes("/reservation-payment"));
    assert.ok(expPublicSrc.includes("Café details"));
  });

  it("enforces server-authoritative ₹499 fee and rejects tampered payment amounts", () => {
    const reg = mockDb.register({
      firstName: "Dev",
      lastName: "Malhotra",
      email: "dev.table@datevra.test",
      password: "Password123!",
      age: 29,
      gender: "man",
      interestedIn: "women",
      city: "Delhi",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const userId = reg.session.userId;

    const order = mockDb.createTableReservationOrder(userId, {
      cafeId: "c-hot-stag-del",
      reservationDate: futureIsoDate(5),
      preferredTime: "7:30 PM",
      guestCount: 2,
      contactName: "Dev Malhotra",
      contactEmail: "dev.table@datevra.test",
      note: "Corner table please",
    });

    assert.equal(order.kind, "table_reservation");
    assert.equal(order.amount, 499);
    assert.equal(order.status, "pending");
    assert.equal(mockDb.bookingsFor(userId).length, 0, "Unpaid reservation must not confirm booking");

    // Simulate tampered payment amount in storage
    const raw = JSON.parse(memStorage.get("datevra-db-v1") || "{}");
    const payRow = raw.payments.find((p: { id: string }) => p.id === order.id);
    assert.ok(payRow);
    payRow.amount = 1;
    memStorage.set("datevra-db-v1", JSON.stringify(raw));
    mockDb.reloadDemoFromStorage();

    assert.throws(
      () => mockDb.verifyTableReservationPayment(order.id, userId),
      /AMOUNT_MISMATCH/,
    );
    assert.equal(mockDb.bookingsFor(userId).length, 0);
  });

  it("strictly isolates table reservations from Premium Date experiences and partner pairing", () => {
    const reg = mockDb.register({
      firstName: "Ria",
      lastName: "Sen",
      email: "ria.table@datevra.test",
      password: "Password123!",
      age: 26,
      gender: "woman",
      interestedIn: "men",
      city: "Delhi",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const userId = reg.session.userId;

    const order = mockDb.createTableReservationOrder(userId, {
      cafeId: "c-karmala-del",
      reservationDate: futureIsoDate(8),
      preferredTime: "8:30 PM",
      guestCount: 4,
      contactName: "Ria Sen",
      contactEmail: "ria.table@datevra.test",
    });

    const verified = mockDb.verifyTableReservationPayment(order.id, userId);
    assert.equal(verified.reservationStatus, "CONFIRMED");
    assert.equal(verified.payment.amount, 499);

    const bookings = mockDb.bookingsFor(userId);
    assert.equal(bookings.length, 1);
    assert.equal(bookings[0].bookingType, "table_reservation");
    assert.equal(bookings[0].experienceId, null);
    assert.equal(bookings[0].partnerId, null);
    assert.equal(bookings[0].cafeId, "c-karmala-del");
    assert.equal(bookings[0].amount, 499);
    assert.equal(bookings[0].paymentStatus, "paid");

    // Admin history classifies it distinctly as Table Reservation
    const unified = buildUnifiedAdminReservations({
      bookings: mockDb.allBookings(),
      invitationReservations: [],
      users: mockDb.allUsers(),
      experiences: mockDb.listExperiences(),
      cafes: mockDb.listCafes(),
      payments: mockDb.allPayments(),
    });
    const row = unified.find((r) => r.id === bookings[0].id);
    assert.ok(row);
    assert.equal(row.reservationType, "table_reservation");
    assert.equal(row.reservationTypeLabel, "Table Reservation");
  });

  it("prevents duplicate order spam and blocks duplicate confirmed slots", () => {
    const reg = mockDb.register({
      firstName: "Karan",
      lastName: "Gill",
      email: "karan.dup@datevra.test",
      password: "Password123!",
      age: 30,
      gender: "man",
      interestedIn: "women",
      city: "Delhi",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const userId = reg.session.userId;

    const slotDate = futureIsoDate(10);
    const firstOrder = mockDb.createTableReservationOrder(userId, {
      cafeId: "c-hot-stag-del",
      reservationDate: slotDate,
      preferredTime: "7:30 PM",
      guestCount: 2,
    });
    const secondOrder = mockDb.createTableReservationOrder(userId, {
      cafeId: "c-hot-stag-del",
      reservationDate: slotDate,
      preferredTime: "7:30 PM",
      guestCount: 2,
    });

    assert.equal(
      firstOrder.id,
      secondOrder.id,
      "Repeated pending checkout click for same slot must reuse the existing order",
    );

    // Confirm payment, then duplicate booking attempt for same slot must be blocked
    mockDb.verifyTableReservationPayment(firstOrder.id, userId);
    assert.throws(
      () =>
        mockDb.createTableReservationOrder(userId, {
          cafeId: "c-hot-stag-del",
          reservationDate: slotDate,
          preferredTime: "7:30 PM",
          guestCount: 2,
        }),
      /DUPLICATE_TABLE_RESERVATION/,
    );
  });
});
