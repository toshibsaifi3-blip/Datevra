/**
 * Shared YOUPI-PG protocol, pricing, verification, and lifecycle helpers.
 *
 * Uses only WebCrypto (`hmacSha256Hex`, `timingSafeEqual`) and standard ES/TS
 * so both Deno Edge Functions and Node `node --test` / `tsx --test` suites
 * execute the exact same verification and security rules.
 */

import { hmacSha256Hex, timingSafeEqual } from "./crypto.ts";

export type MembershipTierId = "connect" | "plus" | "elite";

export interface AuthoritativePlanSpec {
  id: MembershipTierId;
  name: string;
  /** Membership plan amount before GST; used to validate the configured plan price. */
  amountInr: number;
  gstPaise: number;
  /** Complete amount charged to the member, in paise, including 18% GST. */
  amountPaise: number;
  durationDays: number;
}

export const AUTHORITATIVE_MEMBERSHIP_PLANS: Record<MembershipTierId, AuthoritativePlanSpec> = {
  connect: {
    id: "connect",
    name: "Select",
    amountInr: 499,
    gstPaise: 8982,
    amountPaise: 58882,
    durationDays: 30,
  },
  plus: {
    id: "plus",
    name: "Signature",
    amountInr: 799,
    gstPaise: 14382,
    amountPaise: 94282,
    durationDays: 30,
  },
  elite: {
    id: "elite",
    name: "Privé",
    amountInr: 1199,
    gstPaise: 21582,
    amountPaise: 141482,
    durationDays: 30,
  },
};

export function resolveMembershipPlanSpec(planId: unknown): AuthoritativePlanSpec | null {
  if (typeof planId !== "string") return null;
  const key = planId.trim() as MembershipTierId;
  return AUTHORITATIVE_MEMBERSHIP_PLANS[key] ?? null;
}

/** Generate a unique, deterministic-prefix Datevra order reference for YOUPI-PG. */
export function buildDatevraOrderId(now = Date.now()): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  const stamp = now.toString(36).toUpperCase();
  return `DVR_MEM_${stamp}_${rand}`;
}

export function buildReturnUrl(publicSiteUrl: string, datevraOrderId: string): string {
  const cleanBase = publicSiteUrl.trim().replace(/\/+$/, "");
  const sep = cleanBase.includes("?") ? "&" : "?";
  return `${cleanBase}/membership${sep}youpi_order=${encodeURIComponent(datevraOrderId)}`;
}

export interface VerifyYoupiWebhookInput {
  rawBody: string;
  signatureHeader: string | null | undefined;
  timestampHeader?: string | null | undefined;
  deliveryIdHeader?: string | null | undefined;
  eventHeader?: string | null | undefined;
  webhookSecret: string;
  expectedMerchantId?: string | null;
  toleranceMs?: number;
  nowMs?: number;
}

export interface VerifiedYoupiWebhookEvent {
  valid: true;
  deliveryId: string;
  event: string;
  settlementState: string;
  paymentId: string;
  orderId: string;
  amountPaise: number;
  amountInr: string;
  currency: string;
  method: string;
  utr: string | null;
  merchantId: string | null;
  timestampMs: number;
  reason: string | null;
  shouldActivate: boolean;
  classification:
    | "RECONCILED_UPI"
    | "OBSERVED_ONLY"
    | "COD_OR_COUNTER_SUCCESS"
    | "MANUAL_REVIEW"
    | "TERMINAL_FAILURE"
    | "NON_ACTIVATING";
  payload: Record<string, unknown>;
}

export interface InvalidYoupiWebhookResult {
  valid: false;
  code:
    | "MISSING_SECRET"
    | "INVALID_SIGNATURE_FORMAT"
    | "MISSING_TIMESTAMP"
    | "TIMESTAMP_EXPIRED"
    | "SIGNATURE_MISMATCH"
    | "INVALID_JSON"
    | "TIMESTAMP_MISMATCH"
    | "DELIVERY_ID_MISMATCH"
    | "EVENT_HEADER_MISMATCH"
    | "MISSING_DELIVERY_ID"
    | "MISSING_IDENTIFIERS"
    | "INVALID_AMOUNT"
    | "INVALID_CURRENCY"
    | "MERCHANT_MISMATCH";
  reason: string;
}

export type YoupiWebhookVerificationResult = VerifiedYoupiWebhookEvent | InvalidYoupiWebhookResult;

const DEFAULT_WEBHOOK_TOLERANCE_MS = 2 * 60 * 60 * 1000; // Matches YouPI-PG 2h retry backoff window

function normalizeUtr(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const clean = val.trim().toUpperCase();
  return clean.length > 0 ? clean : null;
}

function parseAmountPaise(payload: Record<string, unknown>): number | null {
  const rawPaise = payload.amountPaise ?? payload.amount_paise;
  if (typeof rawPaise === "number" && Number.isInteger(rawPaise) && rawPaise > 0) {
    return rawPaise;
  }
  if (typeof rawPaise === "string" && /^\d+$/.test(rawPaise.trim())) {
    const n = Number(rawPaise.trim());
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  if (typeof payload.amount === "string" || typeof payload.amount === "number") {
    const num = Number(payload.amount);
    if (Number.isFinite(num) && num > 0) {
      const paise = Math.round(num * 100);
      if (Number.isSafeInteger(paise) && paise > 0) return paise;
    }
  }
  return null;
}

export function classifyYoupiLifecycleEvent(input: {
  event: string;
  settlementState: string;
  method: string;
}): {
  shouldActivate: boolean;
  classification: VerifiedYoupiWebhookEvent["classification"];
} {
  const event = input.event.trim().toUpperCase();
  const settlementState = input.settlementState.trim().toUpperCase();
  const method = input.method.trim().toUpperCase();

  if (event === "RECONCILED" && settlementState === "RECONCILED" && method === "UPI") {
    return { shouldActivate: true, classification: "RECONCILED_UPI" };
  }
  if (event === "OBSERVED_SUCCESS") {
    return { shouldActivate: false, classification: "OBSERVED_ONLY" };
  }
  if (event === "SUCCESS") {
    return { shouldActivate: false, classification: "COD_OR_COUNTER_SUCCESS" };
  }
  if (event === "MANUAL_REVIEW" || event === "RECONCILED") {
    // A RECONCILED event without settlementState='RECONCILED' or non-UPI method is held for review.
    return { shouldActivate: false, classification: "MANUAL_REVIEW" };
  }
  if (event === "FAILED" || event === "EXPIRED" || event === "CANCELLED") {
    return { shouldActivate: false, classification: "TERMINAL_FAILURE" };
  }
  return { shouldActivate: false, classification: "NON_ACTIVATING" };
}

/**
 * Cryptographically verifies and validates an incoming YOUPI-PG webhook against the raw request body.
 * Never parses JSON before signature validation completes.
 */
export async function verifyYoupiWebhookRequest(
  input: VerifyYoupiWebhookInput,
): Promise<YoupiWebhookVerificationResult> {
  const secret = (input.webhookSecret ?? "").trim();
  if (!secret) {
    return {
      valid: false,
      code: "MISSING_SECRET",
      reason: "YOUPI_WEBHOOK_SECRET is not configured.",
    };
  }

  const sigHeader = (input.signatureHeader ?? "").trim();
  if (!sigHeader.startsWith("sha256=")) {
    return {
      valid: false,
      code: "INVALID_SIGNATURE_FORMAT",
      reason: "X-Gateway-Signature must use sha256=<hex> format.",
    };
  }
  const actualHex = sigHeader.slice("sha256=".length).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(actualHex)) {
    return {
      valid: false,
      code: "INVALID_SIGNATURE_FORMAT",
      reason: "X-Gateway-Signature digest is malformed.",
    };
  }

  const nowMs = input.nowMs ?? Date.now();
  const toleranceMs =
    typeof input.toleranceMs === "number" && Number.isFinite(input.toleranceMs) && input.toleranceMs > 0
      ? input.toleranceMs
      : DEFAULT_WEBHOOK_TOLERANCE_MS;

  const tsHeaderRaw = (input.timestampHeader ?? "").trim();
  if (!tsHeaderRaw) {
    return {
      valid: false,
      code: "MISSING_TIMESTAMP",
      reason: "X-Gateway-Timestamp header is required.",
    };
  }

  const tsHeaderMs = Number(tsHeaderRaw);
  if (!Number.isFinite(tsHeaderMs) || Math.abs(nowMs - tsHeaderMs) > toleranceMs) {
    return {
      valid: false,
      code: "TIMESTAMP_EXPIRED",
      reason: "Webhook timestamp is outside the permitted freshness window.",
    };
  }

  const expectedRawHex = await hmacSha256Hex(secret, input.rawBody);
  const expectedTimestampedHex = await hmacSha256Hex(secret, `${tsHeaderRaw}.${input.rawBody}`);

  const matchesRaw = timingSafeEqual(actualHex, expectedRawHex);
  const matchesTimestamped = timingSafeEqual(actualHex, expectedTimestampedHex);

  if (!matchesRaw && !matchesTimestamped) {
    return {
      valid: false,
      code: "SIGNATURE_MISMATCH",
      reason: "Webhook HMAC-SHA256 signature verification failed.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return {
      valid: false,
      code: "INVALID_JSON",
      reason: "Webhook body is not valid JSON.",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      valid: false,
      code: "INVALID_JSON",
      reason: "Webhook body must be a JSON object.",
    };
  }

  const payload = parsed as Record<string, unknown>;

  if (payload.timestamp !== undefined && payload.timestamp !== null) {
    const bodyTs = Number(payload.timestamp);
    if (!Number.isFinite(bodyTs) || Math.abs(nowMs - bodyTs) > toleranceMs) {
      return {
        valid: false,
        code: "TIMESTAMP_EXPIRED",
        reason: "Signed payload timestamp is outside the permitted freshness window.",
      };
    }
    if (String(payload.timestamp).trim() !== tsHeaderRaw) {
      return {
        valid: false,
        code: "TIMESTAMP_MISMATCH",
        reason: "X-Gateway-Timestamp header does not match signed payload timestamp.",
      };
    }
  } else if (!matchesTimestamped) {
    return {
      valid: false,
      code: "TIMESTAMP_MISMATCH",
      reason: "Payload timestamp missing and header timestamp was not signed.",
    };
  }

  const bodyDeliveryId =
    typeof payload.deliveryId === "string" ? payload.deliveryId.trim() : "";
  const headerDeliveryId = (input.deliveryIdHeader ?? "").trim();
  if (headerDeliveryId && bodyDeliveryId && headerDeliveryId !== bodyDeliveryId) {
    return {
      valid: false,
      code: "DELIVERY_ID_MISMATCH",
      reason: "X-Gateway-Delivery-Id header does not match payload deliveryId.",
    };
  }
  const deliveryId = bodyDeliveryId || headerDeliveryId;
  if (!deliveryId) {
    return {
      valid: false,
      code: "MISSING_DELIVERY_ID",
      reason: "Webhook deliveryId is required for idempotent deduplication.",
    };
  }

  const event = typeof payload.event === "string" ? payload.event.trim().toUpperCase() : "";
  const headerEvent = (input.eventHeader ?? "").trim().toUpperCase();
  if (headerEvent && event && headerEvent !== event) {
    return {
      valid: false,
      code: "EVENT_HEADER_MISMATCH",
      reason: "X-Gateway-Event header does not match payload event.",
    };
  }

  const expectedMerchant = (input.expectedMerchantId ?? "").trim();
  const payloadMerchant =
    typeof payload.merchantId === "string"
      ? payload.merchantId.trim()
      : payload.metadata &&
          typeof payload.metadata === "object" &&
          !Array.isArray(payload.metadata) &&
          typeof (payload.metadata as Record<string, unknown>).merchantId === "string"
        ? String((payload.metadata as Record<string, unknown>).merchantId).trim()
        : null;
  if (expectedMerchant && payloadMerchant && payloadMerchant !== expectedMerchant) {
    return {
      valid: false,
      code: "MERCHANT_MISMATCH",
      reason: "Webhook merchantId does not match configured Datevra merchant.",
    };
  }

  const orderId = typeof payload.orderId === "string" ? payload.orderId.trim() : "";
  const paymentId = typeof payload.paymentId === "string" ? payload.paymentId.trim() : "";
  if (!orderId || !paymentId) {
    return {
      valid: false,
      code: "MISSING_IDENTIFIERS",
      reason: "Webhook payload must include both orderId and paymentId.",
    };
  }

  const currency =
    typeof payload.currency === "string" ? payload.currency.trim().toUpperCase() : "";
  if (currency !== "INR") {
    return {
      valid: false,
      code: "INVALID_CURRENCY",
      reason: "Webhook currency must be INR.",
    };
  }

  const amountPaise = parseAmountPaise(payload);
  if (!amountPaise) {
    return {
      valid: false,
      code: "INVALID_AMOUNT",
      reason: "Webhook amountPaise must be a positive integer.",
    };
  }

  const settlementState =
    typeof payload.settlementState === "string"
      ? payload.settlementState.trim().toUpperCase()
      : "";
  const method =
    typeof payload.method === "string" ? payload.method.trim().toUpperCase() : "";
  const utr = normalizeUtr(payload.utr);
  const reason =
    typeof payload.reason === "string" && payload.reason.trim().length > 0
      ? payload.reason.trim().slice(0, 500)
      : null;

  const lifecycle = classifyYoupiLifecycleEvent({
    event: event || headerEvent,
    settlementState,
    method,
  });

  return {
    valid: true,
    deliveryId,
    event: event || headerEvent,
    settlementState,
    paymentId,
    orderId,
    amountPaise,
    amountInr: (amountPaise / 100).toFixed(2),
    currency,
    method,
    utr,
    merchantId: payloadMerchant,
    timestampMs: tsHeaderMs,
    reason,
    shouldActivate: lifecycle.shouldActivate,
    classification: lifecycle.classification,
    payload,
  };
}

export interface CreateYoupiSessionConfig {
  apiUrl: string;
  merchantId: string;
  merchantApiKey: string;
}

export interface CreateYoupiSessionRequest {
  orderId: string;
  amountInr: number;
  returnUrl: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
}

export interface CreateYoupiSessionResponse {
  paymentId: string;
  orderId: string;
  amount: string;
  amountPaise: number;
  currency: string;
  status: string;
  checkoutUrl: string;
}

export async function createYoupiGatewaySession(
  config: CreateYoupiSessionConfig,
  params: CreateYoupiSessionRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<CreateYoupiSessionResponse> {
  const baseUrl = config.apiUrl.trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error("YOUPI_API_URL is not configured.");
  }
  const amountStr = params.amountInr.toFixed(2);
  const res = await fetchImpl(`${baseUrl}/api/v1/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Merchant-Id": config.merchantId,
      "X-Merchant-Key": config.merchantApiKey,
      "Idempotency-Key": params.idempotencyKey,
    },
    body: JSON.stringify({
      orderId: params.orderId,
      amount: amountStr,
      currency: "INR",
      returnUrl: params.returnUrl,
      metadata: params.metadata ?? {},
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`YOUPI create payment failed [HTTP ${res.status}]: ${errText.slice(0, 240)}`);
  }

  const data = (await res.json()) as Record<string, unknown>;
  const paymentId = typeof data.paymentId === "string" ? data.paymentId.trim() : "";
  const checkoutUrl = typeof data.checkoutUrl === "string" ? data.checkoutUrl.trim() : "";
  const orderId = typeof data.orderId === "string" ? data.orderId.trim() : params.orderId;
  if (!paymentId || !checkoutUrl) {
    throw new Error("YOUPI create payment returned incomplete session data.");
  }

  return {
    paymentId,
    orderId,
    amount: typeof data.amount === "string" ? data.amount : amountStr,
    amountPaise: Number(data.amountPaise ?? Math.round(params.amountInr * 100)),
    currency: typeof data.currency === "string" ? data.currency : "INR",
    status: typeof data.status === "string" ? data.status.toUpperCase() : "ACTIVE",
    checkoutUrl,
  };
}

export interface FetchYoupiGatewayPaymentResult {
  paymentId: string;
  orderId: string;
  status: string;
  settlementState: string | null;
  utr: string | null;
  method: string | null;
}

export async function fetchYoupiGatewayPayment(
  config: Pick<CreateYoupiSessionConfig, "apiUrl" | "merchantApiKey">,
  gatewayPaymentId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchYoupiGatewayPaymentResult | null> {
  const baseUrl = config.apiUrl.trim().replace(/\/+$/, "");
  if (!baseUrl || !gatewayPaymentId.trim()) return null;

  const res = await fetchImpl(`${baseUrl}/api/v1/payments/${encodeURIComponent(gatewayPaymentId)}`, {
    method: "GET",
    headers: {
      "X-Merchant-Key": config.merchantApiKey,
    },
  });

  if (!res.ok) return null;
  const data = (await res.json()) as Record<string, unknown>;
  return {
    paymentId: typeof data.paymentId === "string" ? data.paymentId : gatewayPaymentId,
    orderId: typeof data.orderId === "string" ? data.orderId : "",
    status: typeof data.status === "string" ? data.status.toUpperCase() : "ACTIVE",
    settlementState:
      typeof data.settlementState === "string" ? data.settlementState.toUpperCase() : null,
    utr: normalizeUtr(data.utr),
    method: typeof data.method === "string" ? data.method.toUpperCase() : null,
  };
}
