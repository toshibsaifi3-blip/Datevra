import type { Cafe, DateExperience } from "./types";
import { getVerifiedCafeResearch } from "../data/cafesVerified";

/**
 * Confirmed demo/sample café IDs from initial development / seed catalog.
 * These must never be shown on the live customer-facing website or admin tables.
 */
export const DEMO_CAFE_IDS = new Set<string>([
  "c-roastery-mum",   // Kala Ghoda Roastery
  "c-lodhi-del",       // Lodhi Art House
  "c-thirdwave-blr",   // Indiranagar Brew Room
  "c-suzette-pune",    // Maison Suzette
  "c-tapri-jpr",       // Johari Courtyard
  "c-aerocity-hyd",    // Deccan Table
]);

/**
 * Confirmed demo café name keywords (substring check, case-insensitive).
 */
export const DEMO_NAME_KEYWORDS = [
  "kala ghoda",
  "roastery",
  "lodhi art",
  "indiranagar brew",
  "maison suzette",
  "suzette",
  "johari courtyard",
  "deccan table",
];

/**
 * Confirmed demo café address / location keywords (case-insensitive).
 */
export const DEMO_LOCATION_KEYWORDS = [
  "kala ghoda",
  "lodhi colony market",
  "100 feet road, indiranagar",
  "koregaon park",
  "johari bazaar",
  "jubilee hills",
];

/**
 * Unconditional whitelist identifiers for the three verified Delhi cafés.
 */
export const GENUINE_DELHI_CAFE_IDS = new Set<string>([
  "c-hot-stag-del",
  "c-karmala-del",
  "c-yumm-club-del",
]);

/**
 * Returns true if a café is confirmed to be demo/sample data.
 * Always returns false for the 3 genuine Delhi cafés.
 */
export function isDemoCafe(
  cafe: { id?: string; name?: string; address?: string; city?: string } | null | undefined,
): boolean {
  if (!cafe) return false;

  const id = (cafe.id || "").toLowerCase().trim();
  const name = (cafe.name || "").toLowerCase().trim();
  const address = (cafe.address || "").toLowerCase().trim();

  // 1. Whitelist exemption: NEVER flag the 3 genuine Delhi cafés as demo
  if (
    GENUINE_DELHI_CAFE_IDS.has(id) ||
    name.includes("hot stag") ||
    name.includes("karmala") ||
    name.includes("karma la") ||
    name.includes("yumm club") ||
    address.includes("dilshad garden") ||
    address.includes("majnu ka tilla") ||
    address.includes("new aruna nagar") ||
    address.includes("preet vihar")
  ) {
    return false;
  }

  // 2. Check exact known demo IDs
  if (DEMO_CAFE_IDS.has(id)) return true;

  // 3. Check demo ID substrings
  if (
    id.includes("roastery-mum") ||
    id.includes("lodhi-del") ||
    id.includes("thirdwave-blr") ||
    id.includes("suzette-pune") ||
    id.includes("tapri-jpr") ||
    id.includes("aerocity-hyd") ||
    id.includes("deccan") ||
    id.includes("suzette") ||
    id.includes("kala-ghoda")
  ) {
    return true;
  }

  // 4. Check name substrings
  for (const kw of DEMO_NAME_KEYWORDS) {
    if (name.includes(kw)) return true;
  }

  // 5. Check address / location substrings
  for (const loc of DEMO_LOCATION_KEYWORDS) {
    if (address.includes(loc)) return true;
  }

  return false;
}

/**
 * Enriches a genuine café record with Datevra's static manually researched
 * business metadata (opening hours, weekly schedule, verified address, and
 * honest Google rating verification flags) without overwriting non-empty
 * admin-managed values.
 */
export function enrichCafeWithVerifiedResearch(cafe: Cafe): Cafe {
  const research = getVerifiedCafeResearch(cafe);
  if (!research) return cafe;

  const hasVerifiedResearchRating =
    research.ratingVerified && typeof research.googleRating === "number" && research.googleRating > 0;
  const hasExplicitPositiveGoogleRating =
    typeof cafe.googleRating === "number" && cafe.googleRating > 0;

  const googleRating = hasExplicitPositiveGoogleRating
    ? cafe.googleRating
    : research.googleRating;
  const ratingVerified = hasVerifiedResearchRating
    ? true
    : (cafe.ratingVerified ?? research.ratingVerified);
  const rating =
    cafe.rating > 0
      ? cafe.rating
      : typeof googleRating === "number" && googleRating > 0
        ? googleRating
        : 0;
  const googleReviewCount =
    typeof cafe.googleReviewCount === "number" && cafe.googleReviewCount > 0
      ? cafe.googleReviewCount
      : research.googleReviewCount;
  const priceVerified = cafe.priceVerified ?? research.priceVerified;

  return {
    ...cafe,
    address: cafe.address || research.verifiedAddress,
    openingHours: cafe.openingHours?.trim() ? cafe.openingHours : research.openingHoursSummary,
    rating,
    googleRating,
    googleReviewCount,
    ratingVerified,
    ratingStatusLabel: hasVerifiedResearchRating
      ? research.ratingStatusLabel
      : ratingVerified
        ? (cafe.ratingStatusLabel ?? research.ratingStatusLabel)
        : research.ratingStatusLabel,
    ratingSource: research.ratingSource,
    weeklyHours: cafe.weeklyHours ?? research.weeklyHours,
    hoursVerified: cafe.hoursVerified ?? research.hoursVerified,
    priceVerified,
    priceStatusLabel: priceVerified
      ? (cafe.priceStatusLabel ?? research.priceStatusLabel)
      : research.priceStatusLabel,
    infoSource: research.infoSource,
    infoCheckedAt: research.infoCheckedAt,
  };
}

/**
 * Returns true if a café record is marked inactive, unapproved, or archived
 * via optional database visibility columns.
 */
export function isEligibleCafeRow(raw: Record<string, unknown> | null | undefined): boolean {
  if (!raw) return false;
  if (raw.is_demo === true) return false;
  if (raw.active === false || raw.is_active === false) return false;
  if (raw.approved === false || raw.is_approved === false) return false;
  if (typeof raw.status === "string" && raw.status.trim().length > 0) {
    const normalizedStatus = raw.status.trim().toLowerCase();
    if (!["active", "approved", "published"].includes(normalizedStatus)) {
      return false;
    }
  }
  return true;
}

/**
 * Sanitizes an array of cafés from a real data source:
 * 1. Strictly filters out all demo/sample cafés using exhaustive ID, name, and location matching.
 * 2. Preserves actual records and IDs returned by the source (without fabricating missing seed rows
 *    when the source returns an empty array).
 * 3. Enriches matching genuine Delhi cafés with verified gallery photos, addresses, hours,
 *    and Google ratings without overwriting non-empty admin-managed values.
 * 4. Deduplicates cleanly and guarantees 0 demo cafés under all circumstances.
 */
export function sanitizeCafeList(cafes: Cafe[]): Cafe[] {
  const genuineFromSource = (cafes || []).filter((c) => !isDemoCafe(c));
  const cafeMap = new Map<string, Cafe>();

  for (const c of genuineFromSource) {
    if (isDemoCafe(c)) continue;
    const matchedResearch = getVerifiedCafeResearch(c);
    const canonicalKey = c.id || matchedResearch?.id || c.name;
    const existing = cafeMap.get(canonicalKey);

    if (existing) {
      const hasSourceGoogleRating = typeof c.googleRating === "number" && c.googleRating > 0;
      cafeMap.set(
        canonicalKey,
        enrichCafeWithVerifiedResearch({
          ...existing,
          ...c,
          id: c.id || existing.id,
          image: c.image || existing.image,
          images: c.images && c.images.length > 0 ? c.images : existing.images,
          address: c.address || existing.address,
          openingHours: c.openingHours?.trim() ? c.openingHours : existing.openingHours,
          rating: c.rating > 0 ? c.rating : existing.rating,
          googleRating: hasSourceGoogleRating ? c.googleRating : existing.googleRating,
          ratingVerified: hasSourceGoogleRating ? (c.ratingVerified ?? true) : existing.ratingVerified,
          ratingStatusLabel: hasSourceGoogleRating ? c.ratingStatusLabel : existing.ratingStatusLabel,
          experiences: c.experiences && c.experiences.length > 0 ? c.experiences : existing.experiences,
        }),
      );
    } else {
      cafeMap.set(canonicalKey, enrichCafeWithVerifiedResearch(c));
    }
  }

  return Array.from(cafeMap.values()).filter((c) => !isDemoCafe(c));
}

/**
 * Confirmed retired/demo experience IDs from initial seed data.
 */
export const DEMO_EXPERIENCE_IDS = new Set<string>([
  "e-golden-hour",
  "e-courtyard",
  "e-chefs-table",
  "e-first-sip",
  "e-heritage",
  "e-patisserie",
]);

/**
 * Unconditional whitelist IDs for verified genuine Delhi curated experiences.
 */
export const GENUINE_DELHI_EXPERIENCE_IDS = new Set<string>([
  "e-hotstag-premium-date",
  "e-hotstag-coffee-date",
  "e-hotstag-italian",
  "e-karmala-karaoke",
]);

const DEMO_EXPERIENCE_KEYWORDS = [
  "kala ghoda",
  "golden hour roast",
  "lodhi courtyard",
  "poetry & pour",
  "twilight rooftop supper",
  "indiranagar",
  "maison suzette",
  "suzette",
  "johari",
  "heritage stroll",
  "deccan",
  "first-date coffee walk",
];

/**
 * Returns true if an experience belongs to retired demo/sample seed data.
 * Never flags genuine Delhi experiences.
 */
export function isDemoExperience(
  exp: { id?: string; title?: string; description?: string; city?: string } | null | undefined,
): boolean {
  if (!exp) return false;
  const id = (exp.id || "").toLowerCase().trim();
  const title = (exp.title || "").toLowerCase().trim();
  const description = (exp.description || "").toLowerCase().trim();

  if (
    GENUINE_DELHI_EXPERIENCE_IDS.has(id) ||
    title.includes("hot stag") ||
    description.includes("hot stag") ||
    title.includes("karmala") ||
    description.includes("karma la") ||
    description.includes("yumm club")
  ) {
    return false;
  }

  if (DEMO_EXPERIENCE_IDS.has(id)) return true;

  const haystack = `${id} ${title} ${description}`;
  for (const kw of DEMO_EXPERIENCE_KEYWORDS) {
    if (haystack.includes(kw)) return true;
  }
  return false;
}

export function isEligibleExperienceRow(raw: Record<string, unknown> | null | undefined): boolean {
  if (!raw) return false;
  if (raw.is_demo === true) return false;
  if (raw.active === false || raw.is_active === false) return false;
  return true;
}

export function sanitizeExperienceList(experiences: DateExperience[]): DateExperience[] {
  const seen = new Set<string>();
  const out: DateExperience[] = [];
  for (const exp of experiences || []) {
    if (!exp || isDemoExperience(exp)) continue;
    if (seen.has(exp.id)) continue;
    seen.add(exp.id);
    out.push(exp);
  }
  return out;
}
