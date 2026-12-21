import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path: string) => fs.readFileSync(path, "utf8");

describe("Production café UPI reservation contract", () => {
  it("routes the protected checkout and customer confirmation", () => {
    const app = read("src/App.tsx");
    const checkout = read("src/pages/user/CafeReservationCheckout.tsx");
    assert.match(app, /path="cafe-reservation" element={<CafeReservationCheckout \/>}/);
    const experiences = read("src/pages/public/ExperiencesPublic.tsx");
    assert.match(experiences, /cafe-reservation\\?cafeId=/);
    assert.match(checkout, /new URLSearchParams\(location\.search\)\.get\("cafeId"\)/);
    assert.match(checkout, /functions\.invoke\("cafe-upi-create-order"/);
    assert.match(checkout, /functions\.invoke\("upi-submit-proof"/);
    assert.match(checkout, /reservation_status !== "CONFIRMED"/);
    assert.match(checkout, /Your table is booked\./);
  });

  it("keeps automated proof checks server-side and creates the table booking atomically", () => {
    const createOrder = read("supabase/functions/cafe-upi-create-order/index.ts");
    const proof = read("supabase/functions/upi-submit-proof/index.ts");
    const migration = read("db/migrations/20261221090000_cafe_direct_upi_automated_reservations.sql");
    const rpcHardening = read("db/migrations/20261221120000_harden_public_rpc_execute_privileges.sql");
    const legacyOrderFix = read("db/migrations/20261221130000_fix_legacy_pending_orders_blocking_direct_upi.sql");
    assert.match(createOrder, /callerUserId\(req\)/);
    assert.match(createOrder, /service_create_cafe_upi_order/);
    assert.match(proof, /analyzeScreenshot\(bytes, fileCheck\.mimeType\)/);
    assert.match(proof, /service_submit_direct_upi_cafe_payment_proof/);
    assert.match(migration, /INSERT INTO public\.date_bookings/);
    assert.match(migration, /'table_reservation'/);
    assert.match(migration, /'reservation_status','CONFIRMED'/);
    assert.match(migration, /'confirmation_message','Your table is booked\.'/);
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.service_submit_direct_upi_cafe_payment_proof/);
    assert.match(rpcHardening, /REVOKE ALL ON FUNCTION public\._like_quota_window\(uuid\)/);
    assert.match(rpcHardening, /REVOKE ALL ON FUNCTION public\._has_active_membership\(uuid\)/);
    assert.match(rpcHardening, /REVOKE EXECUTE ON FUNCTION public\.get_my_blocked_users\(\)/);
    assert.match(rpcHardening, /REVOKE EXECUTE ON FUNCTION public\.get_received_likes_summary\(\)/);
    assert.match(legacyOrderFix, /AND gateway = 'direct_upi'/);
    assert.doesNotMatch(legacyOrderFix, /PENDING_PAYMENT_EXISTS/);
  });

  it("maps table bookings into the admin live reservation history", () => {
    const mapper = read("src/lib/supabase/mappers.ts");
    const unified = read("src/lib/reservationCheckout.ts");
    const admin = read("src/pages/admin/Bookings.tsx");
    assert.match(mapper, /str\(r\.booking_type\) === "table_reservation"/);
    assert.match(unified, /b\.bookingType === "table_reservation"/);
    assert.match(admin, /b\.allBookings\(\)/);
    assert.match(admin, /db\.subscribe\("bookings", refreshBookings\)/);
    assert.match(admin, /Table reservations, experience reservations, and Date Invitation reservations will appear here automatically\./);
  });
});
