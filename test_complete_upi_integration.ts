import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";

// Minimal browser storage polyfill for mockDb
const memoryStorage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => memoryStorage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memoryStorage.set(k, v);
    },
    removeItem: (k: string) => {
      memoryStorage.delete(k);
    },
    clear: () => {
      memoryStorage.clear();
    },
  },
});

import * as mockDb from "./src/lib/mockDb.ts";
import { getMembershipPriceBreakdown } from "./src/lib/membershipPricing.ts";
import {
  DATEVRA_UPI_BANK,
  DATEVRA_UPI_ID,
  DATEVRA_UPI_PAYEE_NAME,
  MAX_SCREENSHOT_BYTES,
  REFERENCE_FULL_PRICE_PAISE,
  REFERENCE_FULL_PRICE_UPI_LINKS,
  buildUpiIntentUri,
  extractUpiIntentParams,
  parseBankStatementCsv,
  sanitizeUpiIntentUri,
  validateAndNormalizeUtr,
  validateScreenshotFile,
} from "./src/lib/upiDirect.ts";

function makePngFile(name: string, extraByte = 1): File {
  // Valid PNG header magic bytes + realistic screenshot byte length (> 2 KB)
  const bytes = new Uint8Array(4096);
  bytes.set([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  for (let i = 16; i < bytes.length; i++) {
    bytes[i] = (extraByte * 31 + i * 7) & 0xff;
  }
  return new File([bytes], name, { type: "image/png" });
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function resetDb() {
  memoryStorage.clear();
  // Re-seed users cleanly
  const users = mockDb.allUsers();
  assert.ok(users.length >= 2, "Expected seeded demo users");
}

function findNonAdminUser() {
  const u = mockDb.allUsers().find((x) => !x.isAdmin && x.id !== "admin-1");
  assert.ok(u, "Expected a non-admin demo user");
  return u;
}

function findSecondNonAdminUser(excludeId: string) {
  const u = mockDb.allUsers().find((x) => !x.isAdmin && x.id !== "admin-1" && x.id !== excludeId);
  assert.ok(u, "Expected a second non-admin demo user");
  return u;
}

test("exact three full-price reference UPI intent URIs match byte-for-byte", () => {
  assert.equal(DATEVRA_UPI_ID, "9971480701-1@nyes");
  assert.equal(DATEVRA_UPI_PAYEE_NAME, "NEW RUBBER TYRES");
  assert.equal(DATEVRA_UPI_BANK, "Indian Overseas Bank");

  assert.equal(
    REFERENCE_FULL_PRICE_UPI_LINKS.connect,
    "upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=599.00&cu=INR&tn=Datevra%20Select",
  );
  assert.equal(
    REFERENCE_FULL_PRICE_UPI_LINKS.plus,
    "upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=999.00&cu=INR&tn=Datevra%20Signature",
  );
  assert.equal(
    REFERENCE_FULL_PRICE_UPI_LINKS.elite,
    "upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=1499.00&cu=INR&tn=Datevra%20Prive",
  );

  // Confirm the displayed prices and payable amounts agree
  assert.equal(getMembershipPriceBreakdown(599).totalPaise, REFERENCE_FULL_PRICE_PAISE.connect);
  assert.equal(getMembershipPriceBreakdown(999).totalPaise, REFERENCE_FULL_PRICE_PAISE.plus);
  assert.equal(getMembershipPriceBreakdown(1499).totalPaise, REFERENCE_FULL_PRICE_PAISE.elite);

  // Confirm builder generates the exact reference links when no orderRef is appended
  assert.equal(
    buildUpiIntentUri({ planId: "connect", amountPaise: 59900 }),
    REFERENCE_FULL_PRICE_UPI_LINKS.connect,
  );
  assert.equal(
    buildUpiIntentUri({ planId: "plus", amountPaise: 99900 }),
    REFERENCE_FULL_PRICE_UPI_LINKS.plus,
  );
  assert.equal(
    buildUpiIntentUri({ planId: "elite", amountPaise: 149900 }),
    REFERENCE_FULL_PRICE_UPI_LINKS.elite,
  );
});

test("sanitizeUpiIntentUri rejects javascript:, data:, wrong VPA, and wrong currency", () => {
  assert.equal(sanitizeUpiIntentUri(REFERENCE_FULL_PRICE_UPI_LINKS.connect), REFERENCE_FULL_PRICE_UPI_LINKS.connect);
  assert.equal(sanitizeUpiIntentUri("javascript:alert(1)"), null);
  assert.equal(sanitizeUpiIntentUri("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(
    sanitizeUpiIntentUri("upi://pay?pa=evil@ybl&pn=Scammer&am=599.00&cu=INR&tn=Fake"),
    null,
  );
  assert.equal(
    sanitizeUpiIntentUri("upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=599.00&cu=USD&tn=Datevra"),
    null,
  );
  assert.equal(
    sanitizeUpiIntentUri("upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=0&cu=INR&tn=Zero"),
    null,
  );
});

test("local QR code generation produces valid PNG data URL without third-party APIs", async () => {
  const dataUrl = await QRCode.toDataURL(REFERENCE_FULL_PRICE_UPI_LINKS.plus, {
    errorCorrectionLevel: "H",
    margin: 2,
    width: 260,
  });
  assert.ok(dataUrl.startsWith("data:image/png;base64,"));
  assert.ok(dataUrl.length > 500);

  const qrComponent = readRepoFile("src/components/UpiQrCode.tsx");
  assert.ok(!/api\.qrserver\.com|chart\.googleapis\.com|quickchart\.io/i.test(qrComponent));
  assert.ok(qrComponent.includes("QRCode.toDataURL"));
  assert.ok(qrComponent.includes("sanitizeUpiIntentUri"));
});

test("screenshot and UTR validation reject malicious or invalid inputs", () => {
  assert.equal(validateAndNormalizeUtr("abc").valid, false);
  assert.equal(validateAndNormalizeUtr("4123-4567!").valid, false);
  assert.deepEqual(validateAndNormalizeUtr("  412345678901  "), {
    valid: true,
    normalized: "412345678901",
  });

  // SVG must be rejected
  assert.equal(
    validateScreenshotFile({
      mimeType: "image/svg+xml",
      fileName: "fake.svg",
      fileSize: 128,
      headerBytes: new Uint8Array([0x3c, 0x73, 0x76, 0x67]),
    }).valid,
    false,
  );

  // Bad magic bytes disguised as PNG
  assert.equal(
    validateScreenshotFile({
      mimeType: "image/png",
      fileName: "exploit.png",
      fileSize: 2048,
      headerBytes: new Uint8Array([
        0x4d, 0x5a, 0x90, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
      ]),
    }).valid,
    false,
  );

  // Oversized > 5MB
  assert.equal(
    validateScreenshotFile({
      mimeType: "image/png",
      fileName: "huge.png",
      fileSize: MAX_SCREENSHOT_BYTES + 1,
      headerBytes: new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      ]),
    }).valid,
    false,
  );

  // Empty file
  assert.equal(
    validateScreenshotFile({
      mimeType: "image/png",
      fileName: "empty.png",
      fileSize: 0,
      headerBytes: new Uint8Array(0),
    }).valid,
    false,
  );

  // Valid PNG magic bytes
  assert.equal(
    validateScreenshotFile({
      mimeType: "image/png",
      fileName: "receipt.png",
      fileSize: 4096,
      headerBytes: new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      ]),
    }).valid,
    true,
  );
});

test("bank CSV parser extracts valid credits and ignores headers/blank/zero rows", () => {
  const csv = [
    "UTR,Amount,Date,Narration,OrderRef",
    "412345678901,599.00,2026-12-19,UPI/NEW RUBBER TYRES,DTV-ORD-001",
    "412345678902,0,2026-12-19,Zero ignored,",
    "412345678903,999.00,2026-12-19,\"UPI, Ref Quote\",DTV-ORD-002",
  ].join("\n");
  const { rows } = parseBankStatementCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].utr, "412345678901");
  assert.equal(rows[0].amountPaise, 59900);
  assert.equal(rows[0].orderRef, "DTV-ORD-001");
  assert.equal(rows[1].utr, "412345678903");
  assert.equal(rows[1].amountPaise, 99900);
  assert.equal(rows[1].orderRef, "DTV-ORD-002");
});

test("unverified proof NEVER activates membership; duplicate UTR rejected; duplicate screenshot flagged", async () => {
  resetDb();
  const memberA =
    mockDb.allUsers().find((x) => !x.isAdmin && x.id !== "admin-1" && !mockDb.activeSubscription(x.id)) ??
    findNonAdminUser();
  const memberB =
    mockDb
      .allUsers()
      .find(
        (x) =>
          !x.isAdmin &&
          x.id !== "admin-1" &&
          x.id !== memberA.id &&
          !mockDb.activeSubscription(x.id),
      ) ?? findSecondNonAdminUser(memberA.id);

  // Member A creates Select order
  const orderA = mockDb.createDirectUpiMembershipOrder(memberA.id, "connect");
  assert.equal(orderA.amountPaise, 59900);
  assert.ok(orderA.upiIntentUri);
  const parsedA = extractUpiIntentParams(orderA.upiIntentUri!);
  assert.equal(parsedA?.pa, DATEVRA_UPI_ID);
  assert.equal(parsedA?.am, "599.00");
  assert.ok(parsedA?.tn.includes(orderA.datevraOrderId));

  // Member A submits valid UTR + PNG screenshot
  const sharedScreenshot = makePngFile("receipt-shared.png", 42);
  const proofResA = await mockDb.submitUpiPaymentProof(
    {
      paymentId: orderA.paymentId,
      datevraOrderId: orderA.datevraOrderId,
      utr: "900011112222",
      confirmedPaid: true,
      file: sharedScreenshot,
    },
    memberA.id,
  );
  assert.equal(proofResA.autoReconciled, false);
  assert.equal(proofResA.proof.verificationStatus, "pending_review");
  assert.equal(mockDb.activeSubscription(memberA.id), undefined, "Proof alone must NOT activate membership");

  // Duplicate UTR rejected across Member B
  const orderB = mockDb.createDirectUpiMembershipOrder(memberB.id, "connect");
  await assert.rejects(
    () =>
      mockDb.submitUpiPaymentProof(
        {
          paymentId: orderB.paymentId,
          datevraOrderId: orderB.datevraOrderId,
          utr: "900011112222",
          confirmedPaid: true,
          file: makePngFile("unique-b.png", 99),
        },
        memberB.id,
      ),
    /DUPLICATE_UTR/,
  );

  // Duplicate screenshot SHA-256 with distinct UTR is flagged for review
  const proofResB = await mockDb.submitUpiPaymentProof(
    {
      paymentId: orderB.paymentId,
      datevraOrderId: orderB.datevraOrderId,
      utr: "900011113333",
      confirmedPaid: true,
      file: makePngFile("reused-a.png", 42),
    },
    memberB.id,
  );
  assert.equal(proofResB.autoReconciled, false);
  assert.equal(proofResB.proof.duplicateScreenshotDetected, true);
  assert.equal(proofResB.proof.verificationStatus, "flagged");
  assert.ok(proofResB.proof.fraudFlags.some((f) => f.code === "DUPLICATE_SCREENSHOT_HASH"));
  assert.equal(mockDb.activeSubscription(memberB.id), undefined, "Flagged proof must NOT activate membership");
});

test("bank reconciliation enforces exact amount, activates atomically, is idempotent, and enforces RBAC", () => {
  resetDb();
  const member = findNonAdminUser();
  const otherMember = findSecondNonAdminUser(member.id);
  const order = mockDb.createDirectUpiMembershipOrder(member.id, "connect");

  // Non-admin CANNOT reconcile bank transactions
  assert.throws(
    () =>
      mockDb.adminReconcileBankTransaction(
        {
          utr: "777700001111",
          amountPaise: 59900,
          orderRef: order.datevraOrderId,
        },
        otherMember.id,
      ),
    /PERMISSION_DENIED/,
  );

  // Wrong bank credit amount rejected
  assert.throws(
    () =>
      mockDb.adminReconcileBankTransaction(
        {
          utr: "777700001112",
          amountPaise: 50000,
          orderRef: order.datevraOrderId,
        },
        "admin-1",
      ),
    /AMOUNT_MISMATCH/,
  );
  assert.equal(mockDb.activeSubscription(member.id), undefined);

  // Exact trusted bank credit activates Select subscription
  const rec1 = mockDb.adminReconcileBankTransaction(
    {
      utr: "777700001113",
      amountPaise: 59900,
      orderRef: order.datevraOrderId,
    },
    "admin-1",
  );
  assert.equal(rec1.matched, true);
  assert.equal(rec1.alreadyReconciled, false);
  const activeSelect = mockDb.activeSubscription(member.id);
  assert.ok(activeSelect);
  assert.equal(activeSelect.planId, "connect");
  const originalExpiry = activeSelect.expiresAt;

  // Duplicate reconciliation is strictly idempotent
  const recDup = mockDb.adminReconcileBankTransaction(
    {
      utr: "777700001113",
      amountPaise: 59900,
      orderRef: order.datevraOrderId,
    },
    "admin-1",
  );
  assert.equal(recDup.alreadyReconciled, true);
  assert.equal(recDup.paymentId, order.paymentId);

  // Upgrade from Select -> Signature charges difference (₹400.00) & preserves expiry
  const upgradeOrder = mockDb.createDirectUpiMembershipOrder(member.id, "plus");
  assert.equal(upgradeOrder.amountPaise, 40000);
  assert.equal(upgradeOrder.baseAmountPaise, 40000);
  assert.equal(upgradeOrder.gstAmountPaise, 0);
  assert.notEqual(upgradeOrder.upiIntentUri, REFERENCE_FULL_PRICE_UPI_LINKS.plus);
  const upgradeUriParams = extractUpiIntentParams(upgradeOrder.upiIntentUri!);
  assert.equal(upgradeUriParams?.am, "400.00");

  mockDb.adminReconcileBankTransaction(
    {
      utr: "777700001114",
      amountPaise: 40000,
      orderRef: upgradeOrder.datevraOrderId,
    },
    "admin-1",
  );
  const activeSig = mockDb.activeSubscription(member.id);
  assert.ok(activeSig);
  assert.equal(activeSig.planId, "plus");
  assert.equal(activeSig.expiresAt, originalExpiry, "Upgrade MUST preserve existing expiry date");

  // Same-tier renewal extends expiry by 30 days
  const renewOrder = mockDb.createDirectUpiMembershipOrder(member.id, "plus");
  assert.equal(renewOrder.amountPaise, 99900);
  mockDb.adminReconcileBankTransaction(
    {
      utr: "777700001115",
      amountPaise: 99900,
      orderRef: renewOrder.datevraOrderId,
    },
    "admin-1",
  );
  const renewedSig = mockDb.activeSubscription(member.id);
  assert.ok(renewedSig?.expiresAt && originalExpiry);
  const deltaDays = Math.round(
    (new Date(renewedSig.expiresAt).getTime() - new Date(originalExpiry).getTime()) /
      (24 * 60 * 60 * 1000),
  );
  assert.equal(deltaDays, 30);
});

test("static security checks on migration 060, edge functions, and UI copy", () => {
  const mig060 = readRepoFile("db/migrations/060_direct_upi_proofs_and_bank_reconciliation.sql");
  assert.ok(mig060.includes("public = false") || mig060.includes("VALUES ('payment-proofs', 'payment-proofs', false"));
  assert.ok(mig060.includes("ENABLE ROW LEVEL SECURITY"));
  assert.ok(mig060.includes("is_admin"));
  assert.ok(mig060.includes("idx_upi_payment_proofs_utr_active_unique"));
  assert.ok(mig060.includes("idx_bank_transactions_utr_unique"));
  assert.ok(mig060.includes("admin_reconcile_bank_transaction"));
  assert.ok(mig060.includes("service_submit_upi_payment_proof"));

  const submitFn = readRepoFile("supabase/functions/upi-submit-proof/index.ts");
  assert.ok(submitFn.includes("validateScreenshotFile"));
  assert.ok(submitFn.includes("computeSha256Hex"));
  assert.ok(submitFn.includes("service_submit_direct_upi_payment_proof"));
  assert.ok(submitFn.includes("checkRateLimit"));

  const signedUrlFn = readRepoFile("supabase/functions/upi-proof-signed-url/index.ts");
  assert.ok(signedUrlFn.includes("createSignedUrl"));
  assert.ok(signedUrlFn.includes("120"));

  const memberPublic = readRepoFile("src/pages/public/MembershipPublic.tsx");
  assert.ok(memberPublic.includes("/month"));
  assert.ok(memberPublic.includes("pay using UPI"));

  const memberPage = readRepoFile("src/pages/user/Membership.tsx");
  assert.doesNotMatch(memberPage, /\bGST\b/);
  assert.ok(memberPage.includes("UpiQrCode"));
  assert.ok(memberPage.includes("submitUpiPaymentProof"));
  assert.ok(memberPage.includes("confirm payment"));
});

test("every plan and upgrade QR carries exactly the quoted INR amount", async () => {
  for (const [planId, price, credit, expected] of [
    ["connect", 599, 0, "599.00"], ["plus", 999, 0, "999.00"], ["elite", 1499, 0, "1499.00"],
    ["plus", 999, 599, "400.00"], ["elite", 1499, 999, "500.00"], ["elite", 1499, 599, "900.00"],
  ] as const) {
    const { totalPaise } = getMembershipPriceBreakdown(price - credit);
    const uri = sanitizeUpiIntentUri(buildUpiIntentUri({
      planId, amountPaise: totalPaise, isUpgrade: credit > 0, datevraOrderId: "DVR_MEM_QR_TEST",
    }));
    assert.ok(uri);
    const query = new URL(uri).searchParams;
    assert.deepEqual(query.getAll("am"), [expected]);
    assert.equal(query.get("cu"), "INR");
    assert.equal(query.get("tr"), "DVRMEMQRTEST");
    const image = await QRCode.toDataURL(uri, { errorCorrectionLevel: "H", margin: 2, width: 260 });
    assert.ok(image.startsWith("data:image/png;base64,"));
  }
});
