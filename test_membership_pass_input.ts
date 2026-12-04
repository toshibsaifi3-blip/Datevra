/**
 * DATEVRA — Task 7: Membership Pass Code Input Truncation Test Suite
 *
 * Covers all 11 required verification areas:
 *  1. Complete membership pass code entry (`MEM-XXXX-XXXX-XXXX`, 18 chars)
 *  2. Typing every character sequentially (no truncation at 8–9 chars)
 *  3. Pasting a complete code (standard, lowercase, padded spaces, Unicode dashes, unhyphenated)
 *  4. Backspace and deletion (end, middle, range deletion, across hyphens)
 *  5. Cursor positioning and mid-string editing (lowercase insertion, invalid char rejection, insertion before delete)
 *  6. Correct submitted code value matching canonical backend format
 *  7. Invalid code handling (empty, 8–9 char partial, bad prefix, invalid punctuation, overlong)
 *  8. Valid code redemption flow end-to-end via mockDb
 *  9. Laptop and desktop display sizing & layout verification
 * 10. Mobile and tablet responsive display & touch-target verification
 * 11. Existing redemption security intact (single-use, revoked, assigned-user, backend SQL lock/rate-limit unchanged)
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// In-memory localStorage shim for mockDb in Node runtime
const memStorage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => memStorage.get(k) ?? null,
    setItem: (k: string, v: string) => memStorage.set(k, String(v)),
    removeItem: (k: string) => memStorage.delete(k),
    clear: () => memStorage.clear(),
  },
  configurable: true,
});

import {
  MEMBERSHIP_PASS_CODE_LENGTH,
  MEMBERSHIP_PASS_CODE_REGEX,
  applyMembershipPassPaste,
  normalizeMembershipPassCode,
  sanitizeMembershipPassInput,
  validateMembershipPassCode,
} from "./src/lib/membershipPassCode";
import * as mockDb from "./src/lib/mockDb";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("1. Complete membership pass code entry preserves all 18 characters in MEM-XXXX-XXXX-XXXX format", () => {
  const fullCode = "MEM-AB23-CD45-EF67";
  assert.equal(fullCode.length, MEMBERSHIP_PASS_CODE_LENGTH);

  const sanitized = sanitizeMembershipPassInput(fullCode, fullCode.length);
  assert.equal(sanitized.value, fullCode);
  assert.equal(sanitized.value.length, 18);
  assert.equal(sanitized.cursor, 18);
  assert.equal(MEMBERSHIP_PASS_CODE_REGEX.test(sanitized.value), true);
});

test("2. Typing every character sequentially never truncates after 8-9 characters", () => {
  const target = "mem-7k9p-2m4x-8q3r";
  let value = "";
  let cursor = 0;

  for (let i = 0; i < target.length; i++) {
    const ch = target[i];
    const nextRaw = value.slice(0, cursor) + ch + value.slice(cursor);
    const res = sanitizeMembershipPassInput(nextRaw, cursor + 1);
    value = res.value;
    cursor = res.cursor;

    assert.equal(
      value.length,
      i + 1,
      `Expected length ${i + 1} after typing character ${i + 1} ('${ch}'), got '${value}'`,
    );
    assert.equal(cursor, i + 1);
  }

  assert.equal(value, "MEM-7K9P-2M4X-8Q3R");
  assert.equal(value.length, 18);
});

test("3. Pasting a complete code works for standard, lowercase, whitespace-padded, Unicode-dash, and unhyphenated formats", () => {
  // Standard canonical paste
  const standard = applyMembershipPassPaste("", "MEM-AB23-CD45-EF67", 0, 0);
  assert.equal(standard.value, "MEM-AB23-CD45-EF67");
  assert.equal(standard.cursor, 18);

  // Lowercase with leading/trailing whitespace and newline (23 chars total > old maxLength=19)
  const padded = applyMembershipPassPaste("", "  mem-ab23-cd45-ef67 \n", 0, 0);
  assert.equal(padded.value, "MEM-AB23-CD45-EF67");
  assert.equal(padded.cursor, 18);

  // En-dash / em-dash with spaces copied from chat/email (24 chars total)
  const unicodeDash = applyMembershipPassPaste("", "MEM – AB23 — CD45 − EF67", 0, 0);
  assert.equal(unicodeDash.value, "MEM-AB23-CD45-EF67");
  assert.equal(unicodeDash.cursor, 18);

  // Space-separated groups
  const spaced = applyMembershipPassPaste("", "MEM AB23 CD45 EF67", 0, 0);
  assert.equal(spaced.value, "MEM-AB23-CD45-EF67");
  assert.equal(spaced.cursor, 18);

  // Unhyphenated 15-char MEM code
  const unhyphenated15 = applyMembershipPassPaste("", "memab23cd45ef67", 0, 0);
  assert.equal(unhyphenated15.value, "MEM-AB23-CD45-EF67");
  assert.equal(unhyphenated15.cursor, 18);

  // Unhyphenated 12-char core code
  const unhyphenated12 = applyMembershipPassPaste("", "ab23cd45ef67", 0, 0);
  assert.equal(unhyphenated12.value, "MEM-AB23-CD45-EF67");
  assert.equal(unhyphenated12.cursor, 18);

  // Replacing existing full selection with a new pasted code
  const replaced = applyMembershipPassPaste(
    "MEM-OLD1-OLD2-OLD3",
    "  MEM-NEW1-NEW2-NEW3  ",
    0,
    18,
  );
  assert.equal(replaced.value, "MEM-NEW1-NEW2-NEW3");
  assert.equal(replaced.cursor, 18);
});

test("4. Backspace and deletion work cleanly at the end, in the middle, across hyphens, and over selections", () => {
  let value = "MEM-AB23-CD45-EF67";

  // Backspace from end 3 times
  for (let i = 0; i < 3; i++) {
    const res = sanitizeMembershipPassInput(value.slice(0, -1), value.length - 1);
    value = res.value;
    assert.equal(res.cursor, value.length);
  }
  assert.equal(value, "MEM-AB23-CD45-E");

  // Delete middle segment including hyphens ("-CD45")
  const afterRangeDelete = sanitizeMembershipPassInput(
    value.slice(0, 8) + value.slice(13),
    8,
  );
  assert.equal(afterRangeDelete.value, "MEM-AB23-E");
  assert.equal(afterRangeDelete.cursor, 8);

  // Delete single hyphen at index 3
  const afterHyphenDelete = sanitizeMembershipPassInput(
    afterRangeDelete.value.slice(0, 3) + afterRangeDelete.value.slice(4),
    3,
  );
  assert.equal(afterHyphenDelete.value, "MEMAB23-E");
  assert.equal(afterHyphenDelete.cursor, 3);
});

test("5. Cursor positioning and mid-string editing preserve caret location without dropping trailing characters", () => {
  // User has full 18-char code with a typo ('X' at index 5) and inserts 'B' before deleting 'X'
  const initial = "MEM-AX23-CD45-EF67";
  const insertedRaw = initial.slice(0, 5) + "b" + initial.slice(5); // lowercase 'b' at cursor 5 -> raw cursor 6
  const afterInsert = sanitizeMembershipPassInput(insertedRaw, 6);
  assert.equal(afterInsert.value, "MEM-ABX23-CD45-EF67");
  assert.equal(afterInsert.cursor, 6, "Cursor must remain right after inserted 'B', not jump to end");
  assert.equal(afterInsert.value.endsWith("EF67"), true, "Final characters must not be dropped during mid-string edit");

  // Now user deletes 'X' (Delete key at cursor 6)
  const deletedRaw = afterInsert.value.slice(0, 6) + afterInsert.value.slice(7);
  const afterDelete = sanitizeMembershipPassInput(deletedRaw, 6);
  assert.equal(afterDelete.value, "MEM-AB23-CD45-EF67");
  assert.equal(afterDelete.cursor, 6);

  // Typing an ignored character ('@') in the middle keeps cursor exactly where it was
  const withIgnored = afterDelete.value.slice(0, 9) + "@" + afterDelete.value.slice(9);
  const afterIgnored = sanitizeMembershipPassInput(withIgnored, 10);
  assert.equal(afterIgnored.value, "MEM-AB23-CD45-EF67");
  assert.equal(afterIgnored.cursor, 9);

  // Mid-string paste of a 4-char segment keeps cursor right after pasted segment
  const midPaste = applyMembershipPassPaste("MEM--CD45-EF67", "ab23", 4, 4);
  assert.equal(midPaste.value, "MEM-AB23-CD45-EF67");
  assert.equal(midPaste.cursor, 8);
});

test("6. Submitted code normalization produces exact canonical MEM-XXXX-XXXX-XXXX value", () => {
  const validInputs = [
    "MEM-AB23-CD45-EF67",
    "mem-ab23-cd45-ef67",
    "  mem-ab23-cd45-ef67  ",
    "MEM – AB23 – CD45 – EF67",
    "MEM AB23 CD45 EF67",
    "MEMAB23CD45EF67",
    "AB23CD45EF67",
  ];

  for (const input of validInputs) {
    const result = validateMembershipPassCode(input);
    assert.equal(result.valid, true, `Expected '${input}' to validate`);
    if (result.valid) {
      assert.equal(result.code, "MEM-AB23-CD45-EF67");
    }
  }
});

test("7. Invalid code handling rejects empty, partial (8-9 char), malformed, bad-prefix, and overlong codes", () => {
  const emptyRes = validateMembershipPassCode("   ");
  assert.equal(emptyRes.valid, false);
  if (!emptyRes.valid) {
    assert.match(emptyRes.error, /enter a membership pass code/i);
  }

  const invalidCodes = [
    "MEM-AB23", // 8 chars
    "MEM-AB23-", // 9 chars
    "MEM-AB23-CD45", // 13 chars
    "MEM-AB23-CD45-EF6", // 17 chars
    "MEM-AB23-CD45-EF679", // 19 chars (overlong must NOT be silently truncated to valid!)
    "VIP-AB23-CD45-EF67", // wrong prefix
    "MEM--AB23-CD45-EF67", // double hyphen
    "MEM!AB23@CD45#EF67", // invalid punctuation must NOT be stripped into a valid code
    "MEM-AB23-CD45-EF67-EXTRA",
  ];

  for (const bad of invalidCodes) {
    const res = validateMembershipPassCode(bad);
    assert.equal(res.valid, false, `Expected '${bad}' to be rejected`);
    if (!res.valid) {
      assert.match(res.error, /MEM-XXXX-XXXX-XXXX/);
    }
  }

  // Verify normalizeMembershipPassCode never strips illegal punctuation to fabricate a valid code
  assert.equal(normalizeMembershipPassCode("MEM!AB23@CD45#EF67"), "MEM!AB23@CD45#EF67");
});

test("8. Valid code redemption flow works end-to-end with generated MEM-XXXX-XXXX-XXXX pass code", () => {
  memStorage.clear();
  mockDb.resetDemo();

  const created = mockDb.createMembershipPass(
    {
      planId: "plus",
      durationDays: 30,
      note: "Task 7 test pass",
    },
    "admin-1",
  );

  // Confirm generated format is canonical 18-char MEM-XXXX-XXXX-XXXX
  assert.equal(created.code.length, 18);
  assert.equal(MEMBERSHIP_PASS_CODE_REGEX.test(created.code), true);

  // Simulate user pasting lowercase pass with surrounding spaces
  const pasted = applyMembershipPassPaste("", `  ${created.code.toLowerCase()}  `, 0, 0);
  assert.equal(pasted.value, created.code);

  // Validate before submitting
  const validation = validateMembershipPassCode(pasted.value);
  assert.equal(validation.valid, true);
  if (!validation.valid) return;

  // Redeem against mockDb for a Free user
  const freeUser = mockDb
    .allUsers()
    .find((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(freeUser, "Expected a free member in seed database");

  const redeemed = mockDb.redeemMembershipPass(validation.code, freeUser.id);
  assert.equal(redeemed.success, true);
  assert.equal(redeemed.planId, "plus");
  assert.equal(mockDb.activeSubscription(freeUser.id)?.planId, "plus");
});

test("9. Laptop and desktop display gives full unclipped width for all 18 characters without restrictive maxLength", () => {
  const membershipSrc = read("src/pages/user/Membership.tsx");

  // Old cramped width and pre-sanitization maxLength={19} must be gone
  assert.equal(membershipSrc.includes("sm:w-60"), false, "Must remove cramped sm:w-60 input width");
  assert.equal(membershipSrc.includes("maxLength={19}"), false, "Must remove pre-sanitization maxLength={19}");
  assert.equal(
    membershipSrc.includes("md:flex-row md:items-center justify-between gap-5"),
    false,
    "Privilege Pass card must not squeeze form side-by-side at md width",
  );

  // New generous laptop/desktop layout & sizing must be present
  assert.match(membershipSrc, /flex flex-col lg:flex-row lg:items-center justify-between gap-5/);
  assert.match(membershipSrc, /lg:w-\[22\.5rem\] xl:w-\[24rem\]/);
  assert.match(membershipSrc, /placeholder="MEM-XXXX-XXXX-XXXX"/);
  assert.match(membershipSrc, /onPaste=\{handlePassCodePaste\}/);
  assert.match(membershipSrc, /onChange=\{handlePassCodeChange\}/);
  assert.match(membershipSrc, /ref=\{passInputRef\}/);
});

test("10. Mobile and tablet display preserves full-width fluid input and 44px touch targets", () => {
  const membershipSrc = read("src/pages/user/Membership.tsx");

  // Full width on mobile, fluid flex-1 on sm/md tablet before switching to lg:w-[22.5rem]
  assert.match(membershipSrc, /className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2\.5 w-full lg:w-auto lg:shrink-0"/);
  assert.match(membershipSrc, /className="relative flex-1 min-w-0 sm:min-w-\[20\.5rem\] lg:flex-none lg:w-\[22\.5rem\] xl:w-\[24rem\]"/);
  assert.match(membershipSrc, /min-h-\[44px\][\s\S]*w-full/);
  assert.match(membershipSrc, /autoComplete="off"/);
  assert.match(membershipSrc, /spellCheck=\{false\}/);
});

test("11. Existing redemption security remains intact across mockDb and Supabase SQL RPC", () => {
  memStorage.clear();
  mockDb.resetDemo();

  const users = mockDb.allUsers().filter((u) => !u.isAdmin && !mockDb.activeSubscription(u.id));
  assert.ok(users.length >= 2, "Expected at least two free members in seed database");
  const [userA, userB] = users;

  // Single-use enforcement: redeeming twice fails with ALREADY_REDEEMED
  const pass1 = mockDb.createMembershipPass({ planId: "connect", durationDays: 30 }, "admin-1");
  const firstRedeem = mockDb.redeemMembershipPass(pass1.code, userA.id);
  assert.equal(firstRedeem.success, true);
  const secondRedeem = mockDb.redeemMembershipPass(pass1.code, userB.id);
  assert.equal(secondRedeem.success, false);
  assert.equal(secondRedeem.error, "ALREADY_REDEEMED");

  // Revocation enforcement
  const pass2 = mockDb.createMembershipPass({ planId: "connect", durationDays: 30 }, "admin-1");
  mockDb.revokeMembershipPass(pass2.id, "Security test", "admin-1");
  const revokedRedeem = mockDb.redeemMembershipPass(pass2.code, userB.id);
  assert.equal(revokedRedeem.success, false);
  assert.equal(revokedRedeem.error, "PASS_REVOKED");

  // Account assignment enforcement
  const pass3 = mockDb.createMembershipPass(
    { planId: "plus", durationDays: 30, issuedToUserId: userA.id },
    "admin-1",
  );
  const wrongUserRedeem = mockDb.redeemMembershipPass(pass3.code, userB.id);
  assert.equal(wrongUserRedeem.success, false);
  assert.equal(wrongUserRedeem.error, "NOT_ASSIGNED_TO_CALLER");

  // Supabase SQL RPC rate limiting & row locking remain intact and unmodified
  const migration024 = read("db/migrations/024_subscription_operations_lock_order_and_cancellation_fix.sql");
  assert.match(migration024, /CREATE OR REPLACE FUNCTION public\.redeem_membership_pass\(p_code text\)/);
  assert.match(migration024, /RATE_LIMITED/);
  assert.match(migration024, /FOR UPDATE/);
  assert.match(migration024, /upper\(btrim\(p_code\)\)/);
});
