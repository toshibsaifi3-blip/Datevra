import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";

// Lightweight in-memory localStorage polyfill for Node execution
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

import {
  MIN_COMPATIBILITY_SCORE,
  COMPATIBILITY_THRESHOLD_MESSAGE,
  isGenderOriented,
  normalizeGender,
  normalizeInterestedIn,
  rankCandidates,
} from "./src/lib/compat";
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  formatE164Phone,
  splitE164Phone,
  validatePhoneNumber,
  validateRegistrationContact,
} from "./src/lib/phone";
import {
  hasSeenSelectKeychain,
  markSelectKeychainPending,
  markSelectKeychainSeen,
  shouldTriggerSelectMugAnimation,
} from "./src/components/SelectMugKeychain";
import {
  MEMBER_PROFILE_COLUMNS,
  MEMBER_PROFILE_COLUMNS_BASE,
  mapMemberSearchCandidate,
  mapProfile,
  mapPublicProfile,
  unmapProfilePatch,
} from "./src/lib/supabase/mappers";
import * as mockDb from "./src/lib/mockDb";
import type { MatchPreferences, UserProfile } from "./src/lib/types";

function read(path: string): string {
  return fs.readFileSync(path, "utf-8");
}

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-test",
    email: "test@datevra.test",
    firstName: "Aarav",
    lastName: "Mehta",
    phone: "+919876543210",
    age: 27,
    gender: "man",
    interestedIn: "women",
    city: "Mumbai",
    bio: "Thoughtful reader and coffee fan.",
    interests: ["Cinema", "Jazz", "Coffee", "Travel"],
    hobbies: [],
    relationshipIntent: "A serious relationship",
    lifestyle: ["Non-smoker", "Early riser"],
    photos: ["https://example.com/p1.jpg"],
    verified: true,
    online: true,
    lastActive: new Date().toISOString(),
    profileComplete: 90,
    plan: null,
    planExpiresAt: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("DATEVRA MASTER PRODUCTION REPAIRS (ALL 10 TASKS)", () => {
  beforeEach(() => {
    localStorage.clear();
    mockDb.resetDemo();
  });

  it("TASK 1: Membership purchase animation hides X/Skip/Continue/Replay and auto-dismisses on finish or error", () => {
    const src = read("src/components/PassCelebrationOverlay.tsx");
    assert.match(src, /const isPurchase = activeEventType === "purchase";/);
    // Purchase must NOT render skip/close/continue/replay buttons
    assert.match(src, /\{!isPurchase && \(/);
    assert.match(src, /aria-label="Skip celebration"/);
    assert.match(src, /onEnded=\{/);
    assert.match(src, /finishPurchaseAuto\(celebration\)/);
    // Non-trapping fallback if video errors, reduced-motion, or autoplay is blocked
    assert.match(src, /if \(hasError \|\| reducedMotion\)/);
    assert.match(src, /if \(needsPlayPrompt\)/);
  });

  it("TASK 2: Partner-free Experience direct reservation, server-side pricing/HMAC verification, and Resend confirmation email", () => {
    const exp = mockDb.listExperiences()[0];
    assert.ok(exp, "Expected at least one seeded experience");
    const order = mockDb.createExperienceOrder("u-meera", {
      experienceId: exp.id,
      slotDate: "2026-12-20",
      slotTime: "19:30",
      guestCount: 2,
      contactName: "Meera Kapoor",
      contactEmail: "meera@datevra.test",
      note: "Window table preferred",
    });
    assert.equal(order.amount, exp.priceFrom);
    assert.equal(order.kind, "experience");
    assert.equal(order.status, "pending");
    assert.ok(order.razorpayOrderId?.startsWith("order_exp_"));

    const verified = mockDb.verifyExperiencePayment(order.id, "u-meera");
    assert.equal(verified.payment.status, "verified");
    assert.ok(verified.bookingId, "Expected bookingId to be created");
    const booking = mockDb.bookingsFor("u-meera").find((b) => b.id === verified.bookingId);
    assert.ok(booking, "Confirmed booking must appear in bookingsFor");
    assert.equal(booking.partnerId, null, "Experience booking must NOT require a partner");
    assert.equal(booking.status, "upcoming");
    assert.equal(booking.amount, exp.priceFrom);
    assert.equal(booking.guestCount, 2);
    assert.equal(booking.contactEmail, "meera@datevra.test");

    // Idempotent retry does not create duplicate bookings
    const replay = mockDb.verifyExperiencePayment(order.id, "u-meera");
    assert.equal(replay.bookingId, verified.bookingId);

    // Server-side Edge Functions + Resend email security contracts
    const createOrderSrc = read("supabase/functions/create-order/index.ts");
    const verifyPaymentSrc = read("supabase/functions/verify-payment/index.ts");
    const webhookSrc = read("supabase/functions/razorpay-webhook/index.ts");
    const emailSrc = read("supabase/functions/_shared/email.ts");
    const sharedSupa = read("supabase/functions/_shared/supabase.ts");

    assert.match(createOrderSrc, /kind === "experience"/);
    assert.match(createOrderSrc, /from\("experiences"\)/, "Experience price must be fetched authoritatively from DB");
    assert.match(verifyPaymentSrc, /activateVerifiedExperiencePayment/);
    assert.match(verifyPaymentSrc, /sendExperienceConfirmationEmail/);
    assert.match(webhookSrc, /activateVerifiedExperiencePayment/);
    assert.match(webhookSrc, /sendExperienceConfirmationEmail/);
    assert.match(sharedSupa, /service_activate_verified_experience_payment/);
    assert.match(sharedSupa, /service_mark_booking_email_sent/);
    assert.match(emailSrc, /RESEND_API_KEY/);
    assert.match(emailSrc, /RESERVATION_EMAIL_FROM/);
    assert.match(emailSrc, /escapeHtml/, "Email HTML template must escape user-controlled fields");

    // UI uses automated partner-free Reserve & Pay redirecting directly to /reservation-payment (no manual approval)
    const expPublic = read("src/pages/public/ExperiencesPublic.tsx");
    assert.match(expPublic, /Reserve & Pay/);
    assert.match(expPublic, /\/reservation-payment/);
    const bookingsPage = read("src/pages/user/Bookings.tsx");
    assert.match(bookingsPage, /Confirmation email sent/);
  });

  it("TASK 3: Discover likes always persist eligible likes even when compatibility < 60%, while matches require >= 60%", () => {
    const aRes = mockDb.register({
      firstName: "Vikram",
      lastName: "Rao",
      email: "vikram.like@datevra.test",
      password: "Password123!",
      age: 28,
      gender: "man",
      interestedIn: "women",
      city: "Delhi",
    });
    assert.equal(aRes.ok, true);
    if (!aRes.ok) throw new Error(aRes.error);

    const bRes = mockDb.register({
      firstName: "Ananya",
      lastName: "Sen",
      email: "ananya.like@datevra.test",
      password: "Password123!",
      age: 40,
      gender: "woman",
      interestedIn: "men",
      city: "Jaipur",
    });
    assert.equal(bRes.ok, true);
    if (!bRes.ok) throw new Error(bRes.error);

    const uA = aRes.session.userId;
    const uB = bRes.session.userId;

    // One-way like at low compatibility persists
    const first = mockDb.sendLike(uA, uB);
    assert.equal(mockDb.hasLiked(uA, uB), true);
    assert.equal(first.match, null);

    // Reciprocal like at low compatibility STILL persists the like, while blocking match creation
    const second = mockDb.sendLike(uB, uA);
    assert.equal(mockDb.hasLiked(uB, uA), true, "Reciprocal like must be persisted even below 60%");
    assert.equal(second.match, null, "Match must NOT be created below 60%");
    assert.equal(second.compatibilityBlocked, true);
    assert.equal(second.minCompatibility, 60);

    // Supabase adapter must persist the like insert before evaluating reciprocal 60% match eligibility
    const sbDb = read("src/lib/supabase/db.ts");
    const sendLikeBlock = sbDb.slice(
      sbDb.indexOf("async function sendLike("),
      sbDb.indexOf("async function sendPass("),
    );
    const insertIdx = sendLikeBlock.indexOf('.from("likes").insert(');
    const eligIdx = sendLikeBlock.indexOf("evaluateMutualCompatibility(");
    assert.ok(
      insertIdx > 0 && eligIdx > insertIdx,
      "Supabase sendLike must persist like before checking reciprocal 60% match eligibility",
    );
  });

  it("TASK 4: Strict gender/interest filtering (Man->man only, Woman->woman only) in frontend, auth signup, and SQL discovery_profiles", () => {
    assert.equal(normalizeGender("Man"), "man");
    assert.equal(normalizeGender("male"), "man");
    assert.equal(normalizeGender("Woman"), "woman");
    assert.equal(normalizeGender("Female"), "woman");
    assert.equal(normalizeGender(""), null);

    assert.equal(normalizeInterestedIn("Men"), "men");
    assert.equal(normalizeInterestedIn("Male"), "men");
    assert.equal(normalizeInterestedIn("Women"), "women");
    assert.equal(normalizeInterestedIn("Female"), "women");

    const man = makeProfile({ id: "m1", gender: "man", interestedIn: "women" });
    const woman = makeProfile({ id: "w1", gender: "woman", interestedIn: "men" });
    const nonBinary = makeProfile({ id: "nb1", gender: "nonbinary", interestedIn: "everyone" });
    const missingGender = makeProfile({ id: "u-missing", gender: "" as UserProfile["gender"], interestedIn: "everyone" });

    assert.equal(isGenderOriented("men", man.gender), true);
    assert.equal(isGenderOriented("men", woman.gender), false);
    assert.equal(isGenderOriented("men", nonBinary.gender), false);
    assert.equal(isGenderOriented("men", missingGender.gender), false);

    assert.equal(isGenderOriented("women", woman.gender), true);
    assert.equal(isGenderOriented("women", man.gender), false);
    assert.equal(isGenderOriented("women", nonBinary.gender), false);
    assert.equal(isGenderOriented("women", missingGender.gender), false);

    assert.equal(isGenderOriented("everyone", man.gender), true);
    assert.equal(isGenderOriented("everyone", woman.gender), true);
    assert.equal(isGenderOriented("everyone", nonBinary.gender), true);

    const prefsWomen: MatchPreferences = {
      ageMin: 18,
      ageMax: 60,
      interestedIn: "women",
      cities: [],
      maxDistanceKm: 100,
      relationshipIntents: [],
      minSharedInterests: 0,
    };
    const rankedWomen = rankCandidates(man, [man, woman, nonBinary, missingGender], prefsWomen, new Set());
    assert.deepEqual(rankedWomen.map((r) => r.profile.id), ["w1"]);

    const prefsMen: MatchPreferences = { ...prefsWomen, interestedIn: "men" };
    const rankedMen = rankCandidates(woman, [man, woman, nonBinary, missingGender], prefsMen, new Set());
    assert.deepEqual(rankedMen.map((r) => r.profile.id), ["m1"]);

    // Signup must persist user's chosen interested_in to match_preferences (never hardcode "everyone")
    const authTs = read("src/lib/supabase/auth.ts");
    assert.doesNotMatch(authTs, /interested_in:\s*"everyone"/);

    // SQL discovery_profiles filters strictly by normalized interested_in / gender
    const m040 = read("db/migrations/040_master_production_repairs.sql");
    assert.match(m040, /CREATE OR REPLACE FUNCTION public\.discovery_profiles\(/);
    assert.match(m040, /WHEN cp\.interested_in IN \('men', 'man', 'male'\)[\s\S]*lower\(btrim\(COALESCE\(p\.gender, ''\)\)\) IN \('man', 'male'\)/);
    assert.match(m040, /WHEN cp\.interested_in IN \('women', 'woman', 'female'\)[\s\S]*lower\(btrim\(COALESCE\(p\.gender, ''\)\)\) IN \('woman', 'female'\)/);
  });

  it("TASK 5: Email-only OTP auth, mandatory Email + Phone registration validation, Google/Apple OAuth, and zero SMS/Phone OTP", () => {
    assert.ok(COUNTRY_CODES.length >= 10);
    assert.equal(DEFAULT_COUNTRY_CODE, "+91");
    assert.equal(formatE164Phone("+91", "98765 43210"), "+919876543210");
    assert.equal(validatePhoneNumber("+91", "9876543210").ok, true);
    assert.equal(validatePhoneNumber("+91", "123").ok, false);
    assert.deepEqual(splitE164Phone("+919876543210"), { countryCode: "+91", nationalNumber: "9876543210" });

    // Registration validation: valid email + phone accepted; missing/invalid email or phone rejected
    const validContact = validateRegistrationContact("kabir.m@datevra.test", "+91", "98112 23344");
    assert.equal(validContact.ok, true);
    if (validContact.ok) {
      assert.equal(validContact.email, "kabir.m@datevra.test");
      assert.equal(validContact.phoneE164, "+919811223344");
    }
    assert.equal(validateRegistrationContact("", "+91", "9811223344").ok, false, "Missing email must be rejected");
    assert.equal(validateRegistrationContact("kabir.m@datevra.test", "+91", "").ok, false, "Missing phone must be rejected");
    assert.equal(validateRegistrationContact("not-an-email", "+91", "9811223344").ok, false, "Invalid email must be rejected");
    assert.equal(validateRegistrationContact("kabir.m@datevra.test", "+91", "12345").ok, false, "Invalid phone must be rejected");

    // Demo registration persists lastName + phone and rejects duplicate email
    const reg = mockDb.register({
      firstName: "Kabir",
      lastName: "Malhotra",
      phone: "+919811223344",
      email: "kabir.m@datevra.test",
      password: "Password123!",
      age: 29,
      gender: "man",
      interestedIn: "women",
      city: "Mumbai",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) throw new Error(reg.error);
    const saved = mockDb.getUser(reg.session.userId);
    assert.equal(saved?.lastName, "Malhotra");
    assert.equal(saved?.phone, "+919811223344");

    // Existing-user email/password login works and rejects wrong password
    mockDb.logout();
    const badLogin = mockDb.login("kabir.m@datevra.test", "WrongPass!");
    assert.equal(badLogin.ok, false);
    const goodLogin = mockDb.login("kabir.m@datevra.test", "Password123!");
    assert.equal(goodLogin.ok, true);

    // Auth service wires Email OTP (signUp + verifyOtp type signup), Google OAuth, zero Apple login, zero SMS/Phone OTP/Twilio
    const authTs = read("src/lib/supabase/auth.ts");
    const authCtx = read("src/context/AuthContext.tsx");
    const envExample = read(".env.example");
    assert.match(authTs, /supaSignInWithOAuth/);
    assert.match(authTs, /provider:\s*"google"/);
    assert.doesNotMatch(authTs, /"apple"/i);
    assert.doesNotMatch(authCtx, /"apple"|Apple/);
    assert.match(authTs, /const redirectTo = getOAuthRedirectUrl\(\);/);
    assert.match(authTs, /`\$\{base\}\/auth\/callback`/);
    assert.match(authTs, /c\.auth\.signUp\(/);
    assert.match(authTs, /verifyOtp\(\{[\s\S]*type:\s*"signup"/);
    assert.match(authTs, /supaResendSignupOtp/);
    assert.match(authTs, /supaEnsureProfile/);
    assert.doesNotMatch(authTs, /supaSendPhoneOtp|supaVerifyPhoneOtp|signInWithOtp|type:\s*"sms"|twilio/i);
    assert.doesNotMatch(authCtx, /sendPhoneOtp|verifyPhoneOtp|supaSendPhoneOtp|supaVerifyPhoneOtp/);
    assert.doesNotMatch(envExample, /TWILIO|MSG91/);
    assert.doesNotMatch(authTs, /datevra\.com/i);

    // Register: single panel, both Email & Phone mandatory, exact button text, email OTP only, Google OAuth only, zero Apple/SMS
    const registerTsx = read("src/pages/public/Register.tsx");
    assert.match(registerTsx, /Last name/i);
    assert.match(registerTsx, /Email address/i);
    assert.match(registerTsx, /Phone number/i);
    assert.match(registerTsx, /Send Email Verification Code/);
    assert.match(registerTsx, /verifySignupOtp/);
    assert.match(registerTsx, /resendSignupOtp/);
    assert.match(registerTsx, /Continue with Google/);
    assert.doesNotMatch(registerTsx, /Continue with Apple|Sign in with Apple|handleOAuth\("apple"\)|/i);
    assert.doesNotMatch(registerTsx, /sendPhoneOtp|verifyPhoneOtp|phone_otp|Phone Number OTP|Email & Password/);

    // Login: email + password + Google OAuth only, zero Apple login, zero Phone OTP or tab switcher
    const loginTsx = read("src/pages/public/Login.tsx");
    assert.match(loginTsx, /Email address/i);
    assert.match(loginTsx, /Password/i);
    assert.match(loginTsx, /Sign in/);
    assert.match(loginTsx, /Forgot password\?/);
    assert.match(loginTsx, /oauthBusy === "google"/);
    assert.doesNotMatch(loginTsx, /oauthBusy === "apple"|handleOAuth\("apple"\)|Sign in with Apple|Continue with Apple|/i);
    assert.doesNotMatch(loginTsx, /sendPhoneOtp|verifyPhoneOtp|Phone OTP|setMode\(/);

    // Preserved Dates & Invitations UI refinements (Invite by Member Code section removed; HeartDivider above search card)
    const bookingsTsx = read("src/pages/user/Bookings.tsx");
    const memberInvTsx = read("src/components/MemberDateInvitationsSection.tsx");
    assert.match(bookingsTsx, /Find &amp; Invite Members|Find & Invite Members/);
    assert.doesNotMatch(memberInvTsx, /Invite by Member Code/);
    assert.ok(
      memberInvTsx.indexOf("<HeartDivider") > -1 &&
        memberInvTsx.indexOf("<HeartDivider") < memberInvTsx.indexOf('role="search"'),
      "HeartDivider must appear above the member search card",
    );
    assert.match(memberInvTsx, /placeholder="Search members by name\.\.\."/);
  });

  it("TASK 6: Membership pass code input is wide enough on desktop for full 18-character MEM-XXXX-XXXX-XXXX code", () => {
    const membershipTsx = read("src/pages/user/Membership.tsx");
    assert.match(membershipTsx, /sm:min-w-\[20\.5rem\] lg:flex-none lg:w-\[22\.5rem\] xl:w-\[24rem\]/);
    assert.match(membershipTsx, /size=\{22\}/);
    assert.match(membershipTsx, /maxLength=\{24\}/);
    assert.match(membershipTsx, /placeholder="MEM-XXXX-XXXX-XXXX"/);
  });

  it("TASK 7: Compatibility threshold is aligned to 60% across TS, UI, and Migration 040 SQL", () => {
    assert.equal(MIN_COMPATIBILITY_SCORE, 60);
    assert.ok(COMPATIBILITY_THRESHOLD_MESSAGE.includes("60%"));
    const m040 = read("db/migrations/040_master_production_repairs.sql");
    assert.match(m040, /CREATE OR REPLACE FUNCTION public\.min_match_compatibility\(\)[\s\S]*?SELECT 60;/);
    const dateOffers = read("src/pages/admin/DateOffers.tsx");
    assert.match(dateOffers, /60%/);
    assert.doesNotMatch(dateOffers, /75%/);
  });

  it("TASK 8: Immediate membership & profile refresh across Membership, Dashboard, Profile, and AuthContext", () => {
    const authCtx = read("src/context/AuthContext.tsx");
    assert.match(authCtx, /table:\s*"subscriptions"/);
    assert.match(authCtx, /table:\s*"profiles"/);

    const membershipTsx = read("src/pages/user/Membership.tsx");
    assert.match(membershipTsx, /await refresh\(\)/);
    assert.match(membershipTsx, /"subscriptions"/);

    const dashboardTsx = read("src/pages/user/Dashboard.tsx");
    assert.match(dashboardTsx, /"subscriptions"/);

    const profileTsx = read("src/pages/user/Profile.tsx");
    assert.match(profileTsx, /activeSubscription/);
    assert.match(profileTsx, /"subscriptions"/);

    const sbDb = read("src/lib/supabase/db.ts");
    assert.match(sbDb, /queued:/, "Supabase activatePlan/redeemMembershipPass must preserve queued pass metadata");
  });

  it("TASK 9: Select Pass Coffee Mug Keychain triggers ONLY for Select, is idempotent, and mounts on Dashboard & Profile", () => {
    // Non-Select tiers never show charm or animate
    for (const tier of ["free", "signature", "prive"] as const) {
      markSelectKeychainPending("u-tier", "act-1");
      const res = shouldTriggerSelectMugAnimation({
        userId: "u-tier",
        activeTierKey: tier,
        activationKey: "act-1",
      });
      assert.equal(res.shouldShowCharm, false, `${tier} must NOT show Select mug keychain`);
      assert.equal(res.shouldAnimate, false, `${tier} must NOT play Select mug animation`);
    }

    // Select tier animates once when pending, then settles cleanly without repeating
    markSelectKeychainPending("u-select", "sub-123");
    const firstVisit = shouldTriggerSelectMugAnimation({
      userId: "u-select",
      activeTierKey: "select",
      activationKey: "sub-123",
    });
    assert.equal(firstVisit.shouldShowCharm, true);
    assert.equal(firstVisit.shouldAnimate, true);

    markSelectKeychainSeen("u-select", "sub-123");
    assert.equal(hasSeenSelectKeychain("u-select", "sub-123"), true);

    // Re-marking the same activationKey pending must remain idempotent
    markSelectKeychainPending("u-select", "sub-123");
    const secondVisit = shouldTriggerSelectMugAnimation({
      userId: "u-select",
      activeTierKey: "select",
      activationKey: "sub-123",
    });
    assert.equal(secondVisit.shouldShowCharm, true);
    assert.equal(secondVisit.shouldAnimate, false, "Already-seen activation must NOT replay animation");

    const dashboardTsx = read("src/pages/user/Dashboard.tsx");
    const profileTsx = read("src/pages/user/Profile.tsx");
    assert.match(dashboardTsx, /SelectMugKeychain/);
    assert.match(profileTsx, /SelectMugKeychain/);
  });

  it("TASK 10: Migration 040 is additive/idempotent and preserves production blocked_pair & Migration 038 intact", () => {
    const m040NoComments = read("db/migrations/040_master_production_repairs.sql").replace(/--.*$/gm, "");
    // Must NOT modify blocked_pair function or its grants (Screenshots A & B)
    assert.doesNotMatch(m040NoComments, /FUNCTION\s+public\.blocked_pair/i);
    assert.doesNotMatch(m040NoComments, /REVOKE[^;]*blocked_pair/i);
    // Must NOT overwrite send_member_date_invitation from Migration 038 (Screenshot C)
    assert.doesNotMatch(m040NoComments, /FUNCTION\s+public\.send_member_date_invitation/i);
    // Idempotent DDL patterns
    assert.match(m040NoComments, /ADD COLUMN IF NOT EXISTS last_name/);
    assert.match(m040NoComments, /ADD COLUMN IF NOT EXISTS phone/);
    assert.match(m040NoComments, /ADD COLUMN IF NOT EXISTS guest_count/);
    assert.match(m040NoComments, /ADD COLUMN IF NOT EXISTS confirmation_email_sent_at/);
    assert.match(m040NoComments, /CREATE OR REPLACE FUNCTION public\.service_activate_verified_experience_payment/);
    assert.match(m040NoComments, /CREATE OR REPLACE FUNCTION public\.service_mark_booking_email_sent/);
  });

  it("TASK 11: Phone number privacy — mandatory at registration, stored internally, never exposed in public profiles, discovery, search, or client profile queries", () => {
    // 1. Member column projections strictly exclude `phone`
    assert.doesNotMatch(MEMBER_PROFILE_COLUMNS, /\bphone\b/i);
    assert.doesNotMatch(MEMBER_PROFILE_COLUMNS_BASE, /\bphone\b/i);

    // 2. Mappers strip phone by default & on public profiles; only authorized admin option includes phone
    const rawRow = {
      id: "user-privacy-1",
      email: "private@datevra.test",
      first_name: "Ananya",
      last_name: "Verma",
      phone: "+919822334455",
      age: 26,
      gender: "woman",
      interested_in: "men",
      city: "Mumbai",
      created_at: new Date().toISOString(),
    };
    const memberMapped = mapProfile(rawRow);
    assert.equal(memberMapped.phone, undefined, "Default mapProfile must NOT expose phone");
    assert.equal("phone" in memberMapped, false, "Default mapProfile must NOT include phone key");

    const publicMapped = mapPublicProfile(rawRow);
    assert.equal(publicMapped.phone, undefined, "mapPublicProfile must NOT expose phone");
    assert.equal("phone" in publicMapped, false, "mapPublicProfile must NOT include phone key");
    assert.equal(publicMapped.email, "", "mapPublicProfile must NOT expose email");

    const adminMapped = mapProfile(rawRow, { includePhone: true });
    assert.equal(adminMapped.phone, "+919822334455", "Authorized admin mapper retains phone");

    // 3. Routine profile edits cannot overwrite/clear phone
    const patchRow = unmapProfilePatch({ firstName: "Ananya", phone: "" });
    assert.equal("phone" in patchRow, false, "unmapProfilePatch must never mutate profiles.phone");

    // 4. Demo backend stores phone at registration, preserves it across profile edits,
    //    and NEVER exposes it in listProfiles(), cross-member getUser(), or member search
    const regA = mockDb.register({
      firstName: "Meera",
      lastName: "Kapoor",
      phone: "+919800112233",
      email: "meera.privacy@datevra.test",
      password: "Password123!",
      age: 26,
      gender: "woman",
      interestedIn: "men",
      city: "Mumbai",
    });
    assert.equal(regA.ok, true);
    if (!regA.ok) throw new Error(regA.error);

    // Profile edit must preserve stored registration phone
    mockDb.updateUser(regA.session.userId, { bio: "Updated bio", phone: "" });
    const internalRecord = mockDb.allUsers().find((u) => u.id === regA.session.userId);
    assert.equal(internalRecord?.phone, "+919800112233", "Profile edit must preserve stored phone internally");

    // Public discovery list must NEVER expose phone or email
    const publicList = mockDb.listProfiles();
    for (const p of publicList) {
      assert.equal(p.phone, undefined, `Public discovery profile ${p.id} must not expose phone`);
      assert.equal("phone" in p, false, `Public discovery profile ${p.id} must not contain phone key`);
      assert.equal(p.email, "", `Public discovery profile ${p.id} must not expose email`);
    }

    // Another signed-in member looking up Meera via getUser or search must NEVER see her phone
    const regB = mockDb.register({
      firstName: "Rohan",
      lastName: "Joshi",
      phone: "+919800445566",
      email: "rohan.privacy@datevra.test",
      password: "Password123!",
      age: 28,
      gender: "man",
      interestedIn: "women",
      city: "Mumbai",
    });
    assert.equal(regB.ok, true);
    if (!regB.ok) throw new Error(regB.error);

    const viewedOther = mockDb.getUser(regA.session.userId);
    assert.ok(viewedOther, "Other member profile should be readable");
    assert.equal(viewedOther.phone, undefined, "Cross-member getUser must NOT expose phone");
    assert.equal("phone" in viewedOther, false, "Cross-member getUser must NOT contain phone key");
    assert.equal(viewedOther.email, "", "Cross-member getUser must NOT expose email");

    // Member search candidate mapper NEVER includes phone or email even if passed in a row
    const candidate = mapMemberSearchCandidate({
      id: regA.session.userId,
      first_name: "Meera",
      age: 26,
      city: "Mumbai",
      photo: "",
      verified: true,
      plan_id: "free",
      public_member_code: "DV-123456",
      phone: "+919800112233",
      email: "meera.privacy@datevra.test",
    });
    assert.equal("phone" in (candidate as unknown as Record<string, unknown>), false, "Member search candidate must NEVER expose phone");
    assert.equal("email" in (candidate as unknown as Record<string, unknown>), false, "Member search candidate must NEVER expose email");

    // 5. Public/member UI pages never display phone numbers
    const memberUiFiles = [
      "src/pages/user/Profile.tsx",
      "src/pages/user/Onboarding.tsx",
      "src/pages/user/Discover.tsx",
      "src/pages/public/DiscoverPublic.tsx",
      "src/pages/user/Likes.tsx",
      "src/pages/user/Matches.tsx",
      "src/pages/user/Chat.tsx",
      "src/pages/user/Bookings.tsx",
      "src/pages/user/Dashboard.tsx",
      "src/components/MemberDateInvitationsSection.tsx",
    ];
    for (const file of memberUiFiles) {
      const content = read(file);
      assert.doesNotMatch(content, /\.phone\b|phoneDigits|Phone number/i, `${file} must not display or reference phone`);
    }

    // 6. Supabase auth/db member queries use explicit phone-free column projection & mapPublicProfile
    const authTs = read("src/lib/supabase/auth.ts");
    const dbTs = read("src/lib/supabase/db.ts");
    assert.match(authTs, /select\(MEMBER_PROFILE_COLUMNS\)/);
    assert.doesNotMatch(authTs, /from\("profiles"\)\s*\.select\("\*"\)/);
    assert.match(dbTs, /select\(MEMBER_PROFILE_COLUMNS\)/);
    assert.match(dbTs, /mapPublicProfile\(row\)/);
    assert.match(dbTs, /mapPublicProfile\(r\)/);
    assert.match(dbTs, /includePhone:\s*true/);

    // 7. SQL public discovery and member search functions never select or return phone
    const m036 = read("db/migrations/036_discovery_active_membership_tier.sql");
    const m038 = read("db/migrations/038_member_date_invitations_and_reservations.sql");
    const m040 = read("db/migrations/040_master_production_repairs.sql");
    const discoveryFn = m040.slice(m040.indexOf("CREATE OR REPLACE FUNCTION public.discovery_profiles("));
    assert.doesNotMatch(discoveryFn.slice(0, discoveryFn.indexOf("$$;")), /\bp\.phone\b|\bphone\s+text\b/i);
    assert.doesNotMatch(m036, /\bp\.phone\b|\bphone\s+text\b/i);
    const searchFn = m038.slice(m038.indexOf("CREATE OR REPLACE FUNCTION public.search_members_for_date_invitation("));
    assert.doesNotMatch(searchFn.slice(0, searchFn.indexOf("$$;")), /\bp\.phone\b|\bphone\s+text\b/i);
  });
});
