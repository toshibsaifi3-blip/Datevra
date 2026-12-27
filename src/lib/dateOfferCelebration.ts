import type {
  AutomaticDateOffer,
  DateOfferSource,
  ManualDateOffer,
} from "./types";

/**
 * Exact approved Date Offer Received video asset stored in /public/assets/aistudio/.
 * Served directly at runtime in both Vite dev and production builds without modification.
 */
export const DATE_OFFER_VIDEO_SRC =
  "/assets/aistudio/DATE-OFFER-no-watermark_735759b1.mp4";

export const DATE_OFFER_VIDEO_WEBM_SRC =
  "/assets/aistudio/DATE-OFFER-no-watermark_735759b1.webm";

export const DATE_OFFER_POSTER_SRC =
  "/assets/aistudio/DATE-OFFER-poster.jpg";

export const DATE_OFFER_HEADLINE =
  "CONGRATULATIONS! YOU HAVE RECEIVED A DATE OFFER!";

export const DATE_OFFER_SUBTEXT =
  "Someone wants to go on a date with you.";

export const DATE_OFFER_PRIMARY_CTA = "VIEW DATE OFFER";
export const DATE_OFFER_SKIP_CTA = "SKIP";

/**
 * Historical offers older than 24 hours are never treated as newly delivered
 * celebrations, preventing stale pre-existing offers from firing as new.
 */
export const DATE_OFFER_FRESHNESS_WINDOW_MS = 24 * 60 * 60 * 1000;

const STORAGE_KEY_PREFIX = "datevra_date_offer_celebration_consumed:";
const MAX_STORED_KEYS = 100;

export type AnyDateOffer = AutomaticDateOffer | ManualDateOffer;

export interface DateOfferCelebrationPayload {
  offerId: string;
  source: DateOfferSource;
  recipientUserId: string;
  createdAt: string;
  expiresAt: string;
  venue: string;
  suggestedDate: string;
  suggestedTime: string;
}

export interface ConsumedOfferStore {
  read(userId: string): Set<string>;
  markConsumed(userId: string, key: string): void;
}

export function dateOfferKey(source: DateOfferSource, offerId: string): string {
  return `${source}:${offerId}`;
}

export function buildDateOfferTargetPath(
  offerId: string,
  source: DateOfferSource,
): string {
  const target = `/bookings?offer=${encodeURIComponent(offerId)}`;
  return source === "manual" ? target + "&source=manual" : target;
}

export function getRecipientCelebrationShownAt(
  offer: AnyDateOffer,
  userId: string,
): string | null {
  if (offer.userA === userId) {
    return offer.userACelebrationShownAt ?? null;
  }
  if (offer.userB === userId) {
    return offer.userBCelebrationShownAt ?? null;
  }
  return null;
}

export function getRecipientResponse(
  offer: AnyDateOffer,
  userId: string,
): boolean | null {
  if (offer.userA === userId) {
    return offer.userAResponse;
  }
  if (offer.userB === userId) {
    return offer.userBResponse;
  }
  return null;
}

export interface OfferEligibilityOptions {
  nowMs?: number;
  freshnessWindowMs?: number;
  consumedKeys?: ReadonlySet<string>;
}

/**
 * Strictly determines whether a server-confirmed date offer is eligible to
 * trigger the Date Offer Received celebration for `userId`.
 *
 * Rules enforced:
 * 1. Must have a real non-empty offer ID.
 * 2. Caller must be an intended recipient (`userA` or `userB`).
 * 3. Offer must be actively delivered and awaiting response (`status === "pending"`),
 *    never failed, cancelled, declined, expired, or already accepted.
 * 4. Recipient must not have already responded (`myResponse === null`).
 * 5. Offer must not be past `expiresAt`.
 * 6. Recipient's durable server-side acknowledgement timestamp must be null/unset.
 * 7. Offer key must not already be marked consumed in session/local store.
 * 8. Offer must be recent (within `freshnessWindowMs`) so old offers never trigger as new.
 */
export function isOfferEligibleForRecipient(
  offer: AnyDateOffer,
  source: DateOfferSource,
  userId: string,
  options: OfferEligibilityOptions = {},
): boolean {
  const uid = userId.trim();
  const offerId = offer.id?.trim();
  if (!uid || !offerId) return false;

  // Strict recipient authorization check
  if (offer.userA !== uid && offer.userB !== uid) {
    return false;
  }

  // Only actively delivered offers awaiting recipient action qualify.
  // Excludes cancelled, expired, declined, accepted, or any non-pending state.
  if (offer.status !== "pending") {
    return false;
  }

  // Already responded by this recipient -> never replay
  if (getRecipientResponse(offer, uid) !== null) {
    return false;
  }

  const nowMs = options.nowMs ?? Date.now();
  const expiresMs = Date.parse(offer.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return false;
  }

  // Durable server-side acknowledgement check (Migration 037)
  if (getRecipientCelebrationShownAt(offer, uid) != null) {
    return false;
  }

  // Already consumed in memory or persisted client fallback store
  if (options.consumedKeys?.has(dateOfferKey(source, offerId))) {
    return false;
  }

  // Old-offer cutoff: pre-existing historical offers never trigger as new celebrations
  const createdMs = Date.parse(offer.createdAt);
  if (!Number.isFinite(createdMs)) {
    return false;
  }
  const freshnessWindowMs =
    options.freshnessWindowMs ?? DATE_OFFER_FRESHNESS_WINDOW_MS;
  if (nowMs - createdMs > freshnessWindowMs) {
    return false;
  }

  return true;
}

/**
 * Selects the newest eligible delivered date offer across automatic and manual
 * date offers for the signed-in recipient.
 */
export function findEligibleDateOfferCelebration(
  autoOffers: AutomaticDateOffer[],
  manualOffers: ManualDateOffer[],
  userId: string,
  options: OfferEligibilityOptions = {},
): DateOfferCelebrationPayload | null {
  const candidates: Array<{
    offer: AnyDateOffer;
    source: DateOfferSource;
    createdMs: number;
  }> = [];

  for (const offer of autoOffers) {
    if (isOfferEligibleForRecipient(offer, "automatic", userId, options)) {
      candidates.push({
        offer,
        source: "automatic",
        createdMs: Date.parse(offer.createdAt),
      });
    }
  }

  for (const offer of manualOffers) {
    if (isOfferEligibleForRecipient(offer, "manual", userId, options)) {
      candidates.push({
        offer,
        source: "manual",
        createdMs: Date.parse(offer.createdAt),
      });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => b.createdMs - a.createdMs);
  const top = candidates[0];
  return {
    offerId: top.offer.id,
    source: top.source,
    recipientUserId: userId,
    createdAt: top.offer.createdAt,
    expiresAt: top.offer.expiresAt,
    venue: top.offer.venue,
    suggestedDate: top.offer.suggestedDate,
    suggestedTime: top.offer.suggestedTime,
  };
}

export function createBrowserConsumedOfferStore(): ConsumedOfferStore {
  return {
    read(userId: string): Set<string> {
      try {
        if (typeof window === "undefined" || !window.localStorage) {
          return new Set();
        }
        const raw = window.localStorage.getItem(
          `${STORAGE_KEY_PREFIX}${userId}`,
        );
        if (!raw) return new Set();
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return new Set();
        return new Set(
          parsed.filter((item): item is string => typeof item === "string"),
        );
      } catch {
        return new Set();
      }
    },
    markConsumed(userId: string, key: string): void {
      try {
        if (typeof window === "undefined" || !window.localStorage) return;
        const current = Array.from(this.read(userId));
        if (current.includes(key)) return;
        current.push(key);
        const bounded =
          current.length > MAX_STORED_KEYS
            ? current.slice(current.length - MAX_STORED_KEYS)
            : current;
        window.localStorage.setItem(
          `${STORAGE_KEY_PREFIX}${userId}`,
          JSON.stringify(bounded),
        );
      } catch {
        // Ignore storage quota or private-mode restrictions; server ack still persists.
      }
    },
  };
}

export function createMemoryConsumedOfferStore(): ConsumedOfferStore {
  const map = new Map<string, Set<string>>();
  return {
    read(userId: string): Set<string> {
      return new Set(map.get(userId) ?? []);
    },
    markConsumed(userId: string, key: string): void {
      const existing = map.get(userId) ?? new Set<string>();
      existing.add(key);
      map.set(userId, existing);
    },
  };
}

export interface DateOfferCelebrationControllerOptions {
  userId: string;
  acknowledge: (
    source: DateOfferSource,
    offerId: string,
    userId: string,
  ) => Promise<string>;
  consumedStore?: ConsumedOfferStore;
  freshnessWindowMs?: number;
}

export interface DateOfferCelebrationController {
  evaluate(
    autoOffers: AutomaticDateOffer[],
    manualOffers: ManualDateOffer[],
    nowMs?: number,
  ): DateOfferCelebrationPayload | null;
  getActive(): DateOfferCelebrationPayload | null;
  consume(payload: DateOfferCelebrationPayload): Promise<void>;
  hasBeenShown(source: DateOfferSource, offerId: string): boolean;
}

/**
 * Stateful per-user controller that prevents duplicate playback across:
 * - React rerenders and StrictMode double-invocations
 * - Repeated realtime events and websocket reconnects
 * - Page refreshes (via durable server ack + persisted consumed store)
 * - Old pre-existing offers (via server backfill + freshness cutoff)
 */
export function createDateOfferCelebrationController(
  opts: DateOfferCelebrationControllerOptions,
): DateOfferCelebrationController {
  const store = opts.consumedStore ?? createBrowserConsumedOfferStore();
  const shownKeys = new Set<string>();
  const dismissedKeys = new Set<string>();
  const inFlightAckKeys = new Set<string>();
  const acknowledgedKeys = new Set<string>();
  let active: DateOfferCelebrationPayload | null = null;

  function mergedConsumedKeys(): Set<string> {
    const persisted = store.read(opts.userId);
    for (const k of shownKeys) persisted.add(k);
    for (const k of dismissedKeys) persisted.add(k);
    for (const k of acknowledgedKeys) persisted.add(k);
    return persisted;
  }

  return {
    evaluate(
      autoOffers: AutomaticDateOffer[],
      manualOffers: ManualDateOffer[],
      nowMs = Date.now(),
    ): DateOfferCelebrationPayload | null {
      // Never stack or replace an already-active celebration
      if (active) return null;

      const candidate = findEligibleDateOfferCelebration(
        autoOffers,
        manualOffers,
        opts.userId,
        {
          nowMs,
          freshnessWindowMs: opts.freshnessWindowMs,
          consumedKeys: mergedConsumedKeys(),
        },
      );

      if (!candidate) return null;

      const key = dateOfferKey(candidate.source, candidate.offerId);
      shownKeys.add(key);
      active = candidate;
      return candidate;
    },

    getActive(): DateOfferCelebrationPayload | null {
      return active;
    },

    async consume(payload: DateOfferCelebrationPayload): Promise<void> {
      const key = dateOfferKey(payload.source, payload.offerId);
      dismissedKeys.add(key);
      shownKeys.add(key);
      store.markConsumed(opts.userId, key);

      if (
        active &&
        active.offerId === payload.offerId &&
        active.source === payload.source
      ) {
        active = null;
      }

      if (acknowledgedKeys.has(key) || inFlightAckKeys.has(key)) {
        return;
      }

      inFlightAckKeys.add(key);
      try {
        await opts.acknowledge(payload.source, payload.offerId, opts.userId);
        acknowledgedKeys.add(key);
      } catch {
        // Consumed locally so current user never gets stuck in a replay loop;
        // server ack can retry if needed on another device if transient.
      } finally {
        inFlightAckKeys.delete(key);
      }
    },

    hasBeenShown(source: DateOfferSource, offerId: string): boolean {
      const key = dateOfferKey(source, offerId);
      return (
        shownKeys.has(key) ||
        dismissedKeys.has(key) ||
        acknowledgedKeys.has(key) ||
        store.read(opts.userId).has(key)
      );
    },
  };
}
