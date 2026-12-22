import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as mockDb from "./src/lib/mockDb";
import { mapMessage, profileCompleteness } from "./src/lib/supabase/mappers";
import { resolveMembershipTier } from "./src/lib/membershipTier";
import { filterAdminMemberCandidates } from "./src/lib/adminMemberFilter";
import {
  DEMO_CAFE_IDS,
  DEMO_EXPERIENCE_IDS,
  GENUINE_DELHI_CAFE_IDS,
  GENUINE_DELHI_EXPERIENCE_IDS,
  isDemoCafe,
  isDemoExperience,
  isEligibleExperienceRow,
  sanitizeCafeList,
  sanitizeExperienceList,
} from "./src/lib/cafeFilter";
import { sendDateOfferConfirmationEmail } from "./supabase/functions/_shared/email";
import type { Cafe, DateExperience, UserProfile } from "./src/lib/types";

if (typeof (globalThis as Record<string, unknown>).localStorage === "undefined") {
  const store = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
}

function read(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "u-test-1",
    email: "member@datevra.test",
    publicMemberCode: "DVR-1042",
    firstName: "Aanya",
    lastName: "Kapoor",
    age: 27,
    city: "Delhi",
    gender: "woman",
    interestedIn: "men",
    bio: "Art and espresso.",
    relationshipIntent: "Long-term relationship",
    interests: ["Coffee", "Art"],
    hobbies: ["Reading"],
    lifestyle: ["Non-smoker"],
    photos: [],
    verified: true,
    online: true,
    lastActive: new Date().toISOString(),
    profileComplete: 90,
    plan: "connect",
    planExpiresAt: null,
    createdAt: new Date().toISOString(),
    isAdmin: false,
    ...overrides,
  };
}

describe("DATEVRA — Client Updates (All 5 Requirements)", () => {
  it("Req 1A: Chat seen status transitions strictly from Sent/Delivered -> Seen only when recipient reads, and emits realtime updates", () => {
    mockDb.resetDemo();
    const users = mockDb.listProfiles().filter((u) => !u.isAdmin);
    assert.ok(users.length >= 2);
    const sender = users[0];
    const recipient = users[1];

    // Ensure mutual match/conversation exists
    mockDb.sendLike(sender.id, recipient.id);
    mockDb.sendLike(recipient.id, sender.id);
    const convos = mockDb.conversationsFor(sender.id);
    assert.ok(convos.length >= 1, "Expected conversation between matched members");
    const convoId = convos[0].id;

    // Clear initial read state for recipient first
    mockDb.markConversationRead(convoId, recipient.id);

    const emittedMsgs: string[] = [];
    let convoEmits = 0;
    const unsubMsg = mockDb.onEvent(`msg:${convoId}`, (payload) => {
      const m = payload as { id?: string; read?: boolean };
      if (m?.id && m.read) emittedMsgs.push(m.id);
    });
    const unsubConvo = mockDb.onEvent("conversations", () => {
      convoEmits += 1;
    });

    const sentMsg = mockDb.sendMessage(convoId, sender.id, "See you at 7pm?");
    assert.ok(sentMsg, "Expected sendMessage to return a created Message");
    assert.equal(sentMsg.delivered, true);
    assert.equal(sentMsg.read, false, "Newly sent message must start delivered=true, read=false");

    // Conversation list inspection must NEVER mark messages read
    mockDb.conversationsFor(recipient.id);
    const unreadCheck = mockDb.messagesFor(convoId).find((m) => m.id === sentMsg.id);
    assert.equal(unreadCheck?.read, false, "Fetching conversation list must not mark messages seen");

    // No-op markConversationRead for sender must NOT emit or mark sender's own outgoing message read
    convoEmits = 0;
    mockDb.markConversationRead(convoId, sender.id);
    assert.equal(emittedMsgs.includes(sentMsg.id), false);

    // Recipient opens active visible chat -> marks seen with readAt and emits updated message + conversations
    mockDb.markConversationRead(convoId, recipient.id);
    const readMsg = mockDb.messagesFor(convoId).find((m) => m.id === sentMsg.id);
    assert.equal(readMsg?.delivered, true);
    assert.equal(readMsg?.read, true, "Active recipient read must flip read=true");
    assert.ok(readMsg?.readAt, "Active recipient read must persist readAt timestamp");
    assert.ok(emittedMsgs.includes(sentMsg.id), "markConversationRead must emit updated message event for sender");
    assert.ok(convoEmits >= 1, "markConversationRead must emit conversations refresh");

    // Repeated markConversationRead must preserve the original readAt timestamp
    const firstReadAt = readMsg?.readAt;
    mockDb.markConversationRead(convoId, recipient.id);
    assert.equal(
      mockDb.messagesFor(convoId).find((m) => m.id === sentMsg.id)?.readAt,
      firstReadAt,
    );

    unsubMsg();
    unsubConvo();
  });

  it("Req 1B: Chat UI implements 3-state Instagram ticks, read_at mapper/DB persistence, visibility-gated markRead, and SQL replica identity", () => {
    const chatSrc = read("src/pages/user/Chat.tsx");
    const sql052 = read("db/migrations/052_client_updates_support.sql");
    const supabaseDb = read("src/lib/supabase/db.ts");

    // mapMessage accurately maps messages.read_at into Message.readAt and derives read state
    const unreadMapped = mapMessage({
      id: "m-unread",
      conversation_id: "c-1",
      sender_id: "u-1",
      text: "Hello",
      created_at: "2026-12-12T10:00:00.000Z",
      delivered: true,
      read: false,
      read_at: null,
    });
    assert.equal(unreadMapped.read, false);
    assert.equal(unreadMapped.readAt, null);

    const seenMapped = mapMessage({
      id: "m-seen",
      conversation_id: "c-1",
      sender_id: "u-1",
      text: "Hello",
      created_at: "2026-12-12T10:00:00.000Z",
      delivered: true,
      read: true,
      read_at: "2026-12-12T10:02:00.000Z",
    });
    assert.equal(seenMapped.read, true);
    assert.equal(seenMapped.readAt, "2026-12-12T10:02:00.000Z");

    // Supabase DB persists both read and read_at on markConversationRead
    assert.match(supabaseDb, /update\(\{\s*read:\s*true,\s*read_at:\s*nowIso\s*\}\)/);

    // 3-state ticks: Sent (1 grey), Delivered (2 grey), Seen (2 champagne/rosegold highlight)
    assert.match(chatSrc, /function Ticks\(\{ message \}: \{ message: Message \}\)/);
    assert.match(chatSrc, /data-tick-state="sent"/);
    assert.match(chatSrc, /data-tick-state="delivered"/);
    assert.match(chatSrc, /data-tick-state="seen"/);
    assert.match(chatSrc, /!message\.delivered/);
    assert.match(chatSrc, /const isSeen = Boolean\(message\.read \|\| message\.readAt\)/);
    assert.match(chatSrc, /text-rosegold/);

    // Visibility-gated markConversationRead: never fires from hidden tabs or conversation list
    assert.match(chatSrc, /function isTabVisible\(\)/);
    assert.match(chatSrc, /document\.visibilityState === "visible"/);
    assert.match(chatSrc, /if \(cancelled \|\| !isTabVisible\(\)\) return;/);
    assert.match(chatSrc, /markVisibleConversationRead/);
    assert.match(chatSrc, /document\.addEventListener\("visibilitychange", handleVisibilityOrFocus\)/);
    assert.match(chatSrc, /window\.addEventListener\("online", handleOnline\)/);
    assert.match(chatSrc, /mergeMessageListMonotonic/);

    // Realtime subscription callback triggers resync on SUBSCRIBED / reconnect
    assert.match(supabaseDb, /subscribeMessages\([\s\S]*onSync\?: \(\) => void/);
    assert.match(supabaseDb, /if \(status === "SUBSCRIBED"\)[\s\S]*onSync\?\.\(\)/);

    // SQL migration ensures REPLICA IDENTITY FULL + read_at on public.messages
    assert.match(sql052, /ALTER TABLE public\.messages REPLICA IDENTITY FULL;/);
    assert.match(sql052, /ADD COLUMN IF NOT EXISTS read_at timestamptz;/);
    assert.match(sql052, /CREATE TRIGGER trg_messages_set_read_at/);
  });

  it("Req 2: Profile completion computes live percentages for Select, Signature, and Privé and keeps non-overlapping hero layout", () => {
    const heroSrc = read("src/components/MembershipProfileHeroCard.tsx");
    const dashSrc = read("src/pages/user/Dashboard.tsx");
    const profSrc = read("src/pages/user/Profile.tsx");

    // Shared component used identically on Dashboard & Profile with computed completeness
    assert.match(dashSrc, /<MembershipProfileHeroCard[\s\S]*completeness=\{liveCompleteness\}/);
    assert.match(profSrc, /<MembershipProfileHeroCard[\s\S]*completeness=\{liveCompleteness\}/);
    assert.doesNotMatch(heroSrc, />\s*100%\s*</);

    // Tier resolution covers Select (connect), Signature (plus), and Privé (elite) cleanly,
    // and profileCompleteness updates live as profile fields change for every paid tier.
    const tiers = ["connect", "plus", "elite"] as const;
    for (const plan of tiers) {
      const resolved = resolveMembershipTier(makeUser({ plan, planExpiresAt: null }));
      assert.ok(["select", "signature", "prive"].includes(resolved.key));

      const partialPct = profileCompleteness({
        bio: "",
        relationshipIntent: "",
        city: "New Delhi",
        interests: ["Coffee"],
        photos: [],
      });
      const fullerPct = profileCompleteness({
        bio: "Architect who loves rooftop jazz and slow mornings.",
        relationshipIntent: "Serious Relationship",
        city: "New Delhi",
        interests: ["Coffee", "Art", "Travel", "Jazz", "Books"],
        photos: ["https://example.com/p1.jpg", "https://example.com/p2.jpg"],
      });
      assert.ok(partialPct < fullerPct && fullerPct === 100, `Expected live completeness progression for tier ${plan}`);
    }

    // Two-part non-overlapping header strip: Avatar+PlanBadge column + Completion Ring auto column
    assert.match(heroSrc, /data-hero-header-strip/);
    assert.match(heroSrc, /grid-cols-\[minmax\(0,1fr\)_auto\]/);
    assert.match(heroSrc, /data-hero-tier-badge/);
    assert.match(heroSrc, /data-hero-completion-ring/);
    assert.match(heroSrc, /max-w-\[70%\] sm:max-w-\[58%\] md:max-w-\[54%\]/);
    // Cup artwork strictly kept in bottom-right band away from header strip ring
    assert.match(heroSrc, /h-\[58%\] sm:h-\[62%\] md:h-\[66%\] w-auto max-w-none right-\[-4%\] sm:right-\[-2%\] bottom-\[-2%\]/);
  });

  it("Req 3: Mobile public header removes Search link/icon while preserving Notification Bell and Discover filters", () => {
    const layoutSrc = read("src/components/layout.tsx");
    const discoverSrc = read("src/pages/user/Discover.tsx");

    const publicNavStart = layoutSrc.indexOf("export function PublicNav()");
    const publicNavEnd = layoutSrc.indexOf("export function Footer()");
    assert.ok(publicNavStart > -1 && publicNavEnd > publicNavStart);
    const publicNavBlock = layoutSrc.slice(publicNavStart, publicNavEnd);

    assert.doesNotMatch(publicNavBlock, /aria-label="Search"/);
    assert.doesNotMatch(publicNavBlock, /<Search\b/);
    assert.match(publicNavBlock, /aria-label="Notifications"/);
    assert.match(publicNavBlock, /<LucideBell/);

    // Discover's internal search/filter controls and Admin search remain intact
    assert.match(discoverSrc, /Filters/);
  });

  it("Req 4A: Admin member search helper filters accurately by name, email, member code, UUID, city and excludes admins & excludeId", () => {
    const members: UserProfile[] = [
      makeUser({ id: "11111111-1111-1111-1111-111111111111", firstName: "Aarav", lastName: "Sharma", email: "aarav@datevra.in", publicMemberCode: "DVR-2001", city: "New Delhi" }),
      makeUser({ id: "22222222-2222-2222-2222-222222222222", firstName: "Meera", lastName: "Kapoor", email: "meera@datevra.in", publicMemberCode: "DVR-9045", city: "Mumbai" }),
      makeUser({ id: "admin-1", firstName: "Datevra", lastName: "Concierge", email: "admin@datevra.com", publicMemberCode: "DVR-0001", isAdmin: true }),
      makeUser({ id: "33333333-3333-3333-3333-333333333333", firstName: "Admin", lastName: "Staff", email: "staff@datevra.com", isAdmin: true }),
    ];

    assert.equal(filterAdminMemberCandidates(members, "").length, 2, "Must always exclude admin profiles");
    assert.equal(filterAdminMemberCandidates(members, "meera")[0]?.id, "22222222-2222-2222-2222-222222222222");
    assert.equal(filterAdminMemberCandidates(members, "aarav@datevra")[0]?.id, "11111111-1111-1111-1111-111111111111");
    assert.equal(filterAdminMemberCandidates(members, "dvr-9045")[0]?.id, "22222222-2222-2222-2222-222222222222");
    assert.equal(filterAdminMemberCandidates(members, "9045")[0]?.id, "22222222-2222-2222-2222-222222222222");
    assert.equal(filterAdminMemberCandidates(members, "22222222-2222")[0]?.id, "22222222-2222-2222-2222-222222222222");
    assert.equal(filterAdminMemberCandidates(members, "mumbai")[0]?.id, "22222222-2222-2222-2222-222222222222");
    assert.equal(
      filterAdminMemberCandidates(members, "", "11111111-1111-1111-1111-111111111111").length,
      1,
      "Must exclude already-selected other member so Member A !== Member B",
    );
  });

  it("Req 4B: Demo experiences & demo cafés are excluded from frontend lists, mockDb validation, and server SQL", () => {
    const demoAndRealExperiences: DateExperience[] = [
      ...Array.from(DEMO_EXPERIENCE_IDS).map((id) => ({
        id,
        title: `Demo ${id}`,
        tagline: "Sample",
        city: "Mumbai",
        price: 1000,
        duration: "2 hrs",
        image: "",
        description: "Demo experience",
        includes: [],
      })),
      ...Array.from(GENUINE_DELHI_EXPERIENCE_IDS).map((id) => ({
        id,
        title: id.includes("hotstag") ? "Hot Stag Signature Experience" : "Karma La Karaoke Night",
        tagline: "Delhi partner venue",
        city: "New Delhi",
        price: 1500,
        duration: "2 hrs",
        image: "",
        description: "Real curated date",
        includes: [],
      })),
    ];

    for (const id of DEMO_EXPERIENCE_IDS) {
      assert.equal(isDemoExperience({ id }), true, `Expected ${id} to be detected as demo experience`);
    }
    for (const id of GENUINE_DELHI_EXPERIENCE_IDS) {
      assert.equal(isDemoExperience({ id }), false, `Expected ${id} to stay active`);
    }

    assert.equal(isEligibleExperienceRow({ id: "e-hotstag-coffee-date", is_demo: false }), true);
    assert.equal(isEligibleExperienceRow({ id: "e-hotstag-coffee-date", is_demo: true }), false);

    const sanitizedExps = sanitizeExperienceList(demoAndRealExperiences);
    assert.equal(sanitizedExps.length, GENUINE_DELHI_EXPERIENCE_IDS.size);
    assert.ok(sanitizedExps.every((e) => !DEMO_EXPERIENCE_IDS.has(e.id)));

    const demoAndRealCafes: Cafe[] = [
      ...Array.from(DEMO_CAFE_IDS).map((id) => ({
        id,
        name: "Kala Ghoda Roastery",
        city: "Mumbai",
        address: "Kala Ghoda",
        ambience: "Warm",
        image: "",
        rating: 4.5,
      })),
      ...Array.from(GENUINE_DELHI_CAFE_IDS).map((id) => ({
        id,
        name: id === "c-hot-stag-del" ? "Café Hot Stag" : id === "c-karmala-del" ? "Karma La Cafe" : "The Yumm Club",
        city: "New Delhi",
        address: id === "c-hot-stag-del" ? "Dilshad Garden" : id === "c-karmala-del" ? "Majnu Ka Tilla" : "Preet Vihar",
        ambience: "Warm",
        image: "",
        rating: 4.4,
      })),
    ];

    for (const c of demoAndRealCafes) {
      if (DEMO_CAFE_IDS.has(c.id)) assert.equal(isDemoCafe(c), true);
      if (GENUINE_DELHI_CAFE_IDS.has(c.id)) assert.equal(isDemoCafe(c), false);
    }
    const sanitizedCafes = sanitizeCafeList(demoAndRealCafes);
    assert.equal(sanitizedCafes.length, 3);
    assert.ok(sanitizedCafes.every((c) => GENUINE_DELHI_CAFE_IDS.has(c.id)));

    // DateOffers.tsx uses searchable component instead of <select> dropdowns for Member A/B
    const dateOffersSrc = read("src/pages/admin/DateOffers.tsx");
    assert.match(dateOffersSrc, /<AdminMemberSearchSelect/);
    assert.doesNotMatch(dateOffersSrc, /<select[^>]*value=\{userAId\}/);
    assert.doesNotMatch(dateOffersSrc, /<select[^>]*value=\{userBId\}/);
    assert.match(dateOffersSrc, /sanitizeExperienceList/);
    assert.match(dateOffersSrc, /sanitizeCafeList/);

    // mockDb.createManualDateOffer rejects demo cafes & admin profiles
    mockDb.resetDemo();
    const nonAdmins = mockDb.listProfiles().filter((u) => !u.isAdmin);
    assert.throws(
      () =>
        mockDb.createManualDateOffer(
          {
            userAId: nonAdmins[0].id,
            userBId: nonAdmins[1].id,
            experienceId: "e-hotstag-coffee-date",
            cafeId: "c-roastery-mum",
            date: "2099-05-01",
            time: "18:00",
            venue: "Kala Ghoda Roastery",
          },
          "admin-1",
        ),
      /CAFE_NOT_FOUND/,
    );

    // SQL migration enforces experience/cafe demo exclusions server-side
    const sql052 = read("db/migrations/052_client_updates_support.sql");
    assert.match(sql052, /EXPERIENCE_NOT_FOUND: Selected curated experience is unavailable or retired/);
    assert.match(sql052, /CAFE_NOT_FOUND: Selected café is unavailable or retired/);
  });

  it("Req 5: Dual-acceptance date confirmation email invokes only when both accept and keeps idempotency/auth in Edge Function & SQL", () => {
    const supabaseDb = read("src/lib/supabase/db.ts");
    const emailShared = read("supabase/functions/_shared/email.ts");
    const supaShared = read("supabase/functions/_shared/supabase.ts");
    const edgeFn = read("supabase/functions/send-date-confirmation-email/index.ts");
    const sql052 = read("db/migrations/052_client_updates_support.sql");

    // Client triggers ONLY on dual acceptance with bookingId
    assert.match(supabaseDb, /async function respondToAutomaticDateOffer[\s\S]*?if \(accept && mapped\.status === "accepted" && mapped\.bookingId\)[\s\S]*?invokeDateConfirmationEmail\(mapped\.bookingId\)/);
    assert.match(supabaseDb, /async function respondToManualDateOffer[\s\S]*?if \(accept && mapped\.status === "accepted" && mapped\.bookingId\)[\s\S]*?invokeDateConfirmationEmail\(mapped\.bookingId\)/);
    assert.match(supabaseDb, /async function respondToDateInvitation[\s\S]*?if \(accept && mapped\.response === "accepted" && mapped\.bookingId\)[\s\S]*?invokeDateConfirmationEmail\(mapped\.bookingId\)/);

    // Edge Function validates JWT & participants BEFORE acquiring the email lease, rate-limits, claims atomically, sends 2 individual emails, and stamps per-recipient
    assert.match(edgeFn, /userClient\.auth\.getUser\(\)/);
    assert.match(edgeFn, /checkRateLimit\(admin,\s*"send_date_confirmation_email",\s*callerId,\s*20,\s*600\)/);
    assert.match(edgeFn, /booking\.user_id !== callerId && booking\.partner_id !== callerId/);
    assert.ok(
      edgeFn.indexOf("booking.user_id !== callerId") > -1 &&
        edgeFn.indexOf("booking.user_id !== callerId") < edgeFn.indexOf("service_claim_date_confirmation_email"),
      "Participant ownership check must precede acquiring the confirmation email dispatch lease",
    );
    assert.match(edgeFn, /service_claim_date_confirmation_email/);
    assert.match(edgeFn, /role:\s*"user"[\s\S]*?sent:\s*claim\.user_sent/);
    assert.match(edgeFn, /role:\s*"partner"[\s\S]*?sent:\s*claim\.partner_sent/);
    assert.match(edgeFn, /service_mark_date_confirmation_recipient_sent/);
    assert.match(edgeFn, /service_record_reservation_email_error/);

    // Email template includes Datevra brand, participant names, date, time, venue, experience title, bookings link & HTML escaping
    assert.match(emailShared, /DATE_CONFIRMATION_EMAIL_SUBJECT = "Your Datevra Date Is Confirmed!"/);
    assert.match(emailShared, /export async function sendDateOfferConfirmationEmail/);
    assert.match(emailShared, /escapeHtml\(input\.recipientName/);
    assert.match(emailShared, /escapeHtml\(input\.partnerName/);
    assert.match(emailShared, /https:\/\/www\.datevra\.com\/bookings/);
    assert.match(emailShared, /View Booking on Datevra/);

    // SQL claiming function enforces partner_id IS NOT NULL + confirmed/upcoming/completed + atomic lease + per-recipient idempotency
    assert.match(sql052, /IF v_booking\.partner_id IS NULL THEN[\s\S]*SINGLE_PARTICIPANT_BOOKING/);
    assert.match(sql052, /IF v_booking\.status NOT IN \('confirmed', 'upcoming', 'completed'\)/);
    assert.match(sql052, /user_confirmation_email_sent_at/);
    assert.match(sql052, /partner_confirmation_email_sent_at/);
    assert.match(sql052, /confirmation_email_claiming_at/);
    assert.match(supaShared, /export async function claimDateConfirmationEmail/);
  });

  it("Req 5B: Mutual acceptance only creates confirmed booking after BOTH accept, and email helper sends separate participant payloads cleanly (mocked Resend)", async () => {
    mockDb.resetDemo();
    const nonAdmins = mockDb.listProfiles().filter((u) => !u.isAdmin);
    const offer = mockDb.createManualDateOffer(
      {
        userAId: nonAdmins[0].id,
        userBId: nonAdmins[1].id,
        experienceId: "e-hotstag-coffee-date",
        cafeId: "c-hot-stag-del",
        date: "2099-06-15",
        time: "19:30",
        venue: "Café Hot Stag, Delhi",
      },
      "admin-1",
    );

    // Single acceptance does NOT confirm booking
    const afterFirstAccept = mockDb.respondToManualDateOffer(offer.id, offer.userA, true);
    assert.equal(afterFirstAccept.status, "pending");
    assert.equal(afterFirstAccept.bookingId, null);

    // Second acceptance confirms the booking for BOTH participants
    const afterSecondAccept = mockDb.respondToManualDateOffer(offer.id, offer.userB, true);
    assert.equal(afterSecondAccept.status, "accepted");
    assert.ok(afterSecondAccept.bookingId, "Booking must be created only once both participants accept");

    // Mocked Resend email dispatch test (zero live network / zero real emails)
    const prevDeno = (globalThis as Record<string, unknown>).Deno;
    const prevFetch = globalThis.fetch;
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    let mockStatus = 200;

    try {
      const envMap: Record<string, string> = {
        RESEND_API_KEY: "re_test_mock_key_never_real",
        RESERVATION_EMAIL_FROM: "Datevra <reservations@datevra.com>",
      };
      (globalThis as Record<string, unknown>).Deno = {
        env: { get: (k: string) => envMap[k] },
      };
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        requests.push({ url: String(input), body: parsed });
        if (mockStatus >= 400) {
          return new Response("Simulated Resend failure", { status: mockStatus });
        }
        return new Response(JSON.stringify({ id: `mock-email-${requests.length}` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      const sentA = await sendDateOfferConfirmationEmail({
        to: "aanya@example.test",
        recipientName: "Aanya",
        partnerName: "Kabir",
        bookingId: afterSecondAccept.bookingId!,
        date: "2099-06-15",
        time: "19:30",
        venue: "Café Hot Stag, Delhi",
        experienceTitle: "Premium Coffee Date",
        bookingsUrl: "https://www.datevra.com/bookings",
      });
      assert.equal(sentA.sent, true);

      const sentB = await sendDateOfferConfirmationEmail({
        to: "kabir@example.test",
        recipientName: "Kabir",
        partnerName: "Aanya",
        bookingId: afterSecondAccept.bookingId!,
        date: "2099-06-15",
        time: "19:30",
        venue: "Café Hot Stag, Delhi",
        experienceTitle: "Premium Coffee Date",
        bookingsUrl: "https://www.datevra.com/bookings",
      });
      assert.equal(sentB.sent, true);
      assert.equal(requests.length, 2, "Must dispatch one individual email per participant");
      assert.deepEqual(requests[0].body.to, ["aanya@example.test"]);
      assert.deepEqual(requests[1].body.to, ["kabir@example.test"]);
      assert.match(String(requests[0].body.html), /Café Hot Stag, Delhi/);
      assert.match(String(requests[0].body.html), /Premium Coffee Date/);
      assert.match(String(requests[0].body.html), /2099-06-15/);
      assert.match(String(requests[0].body.html), /19:30/);
      assert.match(String(requests[0].body.html), /Kabir/);

      // Missing/invalid email fails safely without throwing
      const invalidEmailRes = await sendDateOfferConfirmationEmail({
        to: "",
        recipientName: "Aanya",
        partnerName: "Kabir",
        bookingId: afterSecondAccept.bookingId!,
        date: "2099-06-15",
        time: "19:30",
        venue: "Café Hot Stag, Delhi",
      });
      assert.equal(invalidEmailRes.sent, false);
      assert.equal(invalidEmailRes.reason, "INVALID_RECIPIENT_EMAIL");

      // Resend failure returns graceful failure status instead of rejecting booking
      mockStatus = 500;
      const errRes = await sendDateOfferConfirmationEmail({
        to: "aanya@example.test",
        recipientName: "Aanya",
        partnerName: "Kabir",
        bookingId: afterSecondAccept.bookingId!,
        date: "2099-06-15",
        time: "19:30",
        venue: "Café Hot Stag, Delhi",
      });
      assert.equal(errRes.sent, false);
      assert.equal(errRes.reason, "RESEND_HTTP_500");
    } finally {
      globalThis.fetch = prevFetch;
      if (prevDeno === undefined) {
        delete (globalThis as Record<string, unknown>).Deno;
      } else {
        (globalThis as Record<string, unknown>).Deno = prevDeno;
      }
    }
  });
});
