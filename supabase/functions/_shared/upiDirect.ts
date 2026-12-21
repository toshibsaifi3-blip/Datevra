/**
 * Authoritative Datevra Direct UPI Payment Helpers.
 *
 * Shared across frontend React checkout/admin screens, Supabase Deno Edge Functions,
 * and Node test suites using pure WebCrypto and standard ES/TS.
 *
 * Security invariants:
 *  - Server always computes base price, 18% GST, upgrade difference, and total payable.
 *  - UPI intent links always lock `pa`, `pn`, `cu=INR`, and exact 2-decimal `am`.
 *  - Customer-submitted UTRs and screenshots are NEVER proof of payment.
 *  - Membership activation happens strictly after trusted bank reconciliation.
 */

export type DirectUpiPlanId = "connect" | "plus" | "elite";

export const DATEVRA_UPI_ID = "9971480701-1@nyes";
export const DATEVRA_UPI_PAYEE_NAME = "NEW RUBBER TYRES";
export const DATEVRA_UPI_BANK = "Indian Overseas Bank";
export const DATEVRA_UPI_CURRENCY = "INR";
export const DATEVRA_GST_RATE_BPS = 1800;

export const ALLOWED_SCREENSHOT_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type AllowedScreenshotMimeType = (typeof ALLOWED_SCREENSHOT_MIME_TYPES)[number];

export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024; // 5 MB

export const PLAN_UPI_NOTES: Record<DirectUpiPlanId, string> = {
  connect: "Datevra Select",
  plus: "Datevra Signature",
  elite: "Datevra Prive",
};

export const PLAN_BASE_PRICES_INR: Record<DirectUpiPlanId, number> = {
  connect: 499,
  plus: 799,
  elite: 1199,
};

export const REFERENCE_FULL_PRICE_PAISE: Record<DirectUpiPlanId, number> = {
  connect: 58882,
  plus: 94282,
  elite: 141482,
};

export const REFERENCE_FULL_PRICE_UPI_LINKS: Record<DirectUpiPlanId, string> = {
  connect: "upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=588.82&cu=INR&tn=Datevra%20Select",
  plus: "upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=942.82&cu=INR&tn=Datevra%20Signature",
  elite: "upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=1414.82&cu=INR&tn=Datevra%20Prive",
};

export interface BuildUpiIntentInput {
  planId: DirectUpiPlanId;
  amountPaise: number;
  datevraOrderId?: string | null;
  isUpgrade?: boolean;
  /** When false, emits the clean reference note (e.g. "Datevra Select"). Defaults to true when orderId provided. */
  includeOrderRef?: boolean;
}

function sanitizeNote(raw: string): string {
  return raw
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/**
 * Builds an RFC-compliant `upi://pay` deep link using `%20` encoding (not `+`)
 * so all major Indian UPI apps (GPay, PhonePe, Paytm, BHIM) pre-fill exact
 * beneficiary, INR amount, currency, and transaction note.
 */
export function buildUpiIntentUri(input: BuildUpiIntentInput): string {
  const paise = Math.round(input.amountPaise);
  if (!Number.isSafeInteger(paise) || paise <= 0) {
    throw new Error("INVALID_UPI_AMOUNT: Payment amount must be a positive integer in paise.");
  }
  const baseNote = PLAN_UPI_NOTES[input.planId];
  if (!baseNote) {
    throw new Error("INVALID_PLAN: Unknown membership plan for UPI intent.");
  }

  const amountStr = (paise / 100).toFixed(2);
  const cleanOrderId = (input.datevraOrderId ?? "").trim();
  // NPCI requires UPI transaction references to be strictly alphanumeric.
  // Keep the original Datevra order ID in tn, but use a compliant tr value.
  const upiTransactionRef = cleanOrderId.replace(/[^A-Za-z0-9]/g, "");
  if (cleanOrderId && (!upiTransactionRef || upiTransactionRef.length > 35)) {
    throw new Error("INVALID_UPI_REFERENCE: UPI transaction reference must be 1–35 alphanumeric characters.");
  }
  const shouldIncludeOrderRef = input.includeOrderRef ?? Boolean(cleanOrderId);

  let note = baseNote;
  if (input.isUpgrade) {
    note = `${baseNote} Upgrade`;
  }
  if (shouldIncludeOrderRef && cleanOrderId) {
    note = `${note} ${cleanOrderId}`;
  }
  const safeNote = sanitizeNote(note);

  return (
    `upi://pay?pa=${DATEVRA_UPI_ID}` +
    `&pn=${encodeURIComponent(DATEVRA_UPI_PAYEE_NAME)}` +
    (upiTransactionRef ? `&tr=${encodeURIComponent(upiTransactionRef)}` : "") +
    `&am=${amountStr}` +
    `&cu=${DATEVRA_UPI_CURRENCY}` +
    `&tn=${encodeURIComponent(safeNote)}`
  );
}

/**
 * Strictly validates that a UPI deep link uses `upi://pay`, Datevra's authorized VPA,
 * INR currency, and a positive 2-decimal amount. Blocks `javascript:`, `data:`, and foreign VPAs.
 */
export function sanitizeUpiIntentUri(uri: string | null | undefined): string | null {
  if (!uri || typeof uri !== "string") return null;
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith("upi://pay?")) return null;
  try {
    const query = trimmed.slice("upi://pay?".length);
    const params = new URLSearchParams(query);
    const pa = (params.get("pa") ?? "").trim();
    const cu = (params.get("cu") ?? "").trim().toUpperCase();
    const am = (params.get("am") ?? "").trim();
    if (pa !== DATEVRA_UPI_ID) return null;
    if (cu !== DATEVRA_UPI_CURRENCY) return null;
    if (!/^\d+(\.\d{1,2})?$/.test(am) || Number(am) <= 0) return null;

    // Repair legacy/database-generated references containing underscores or
    // other punctuation before the URI is used by app links or QR generation.
    const refs = params.getAll("tr");
    if (refs.length > 1) return null;
    if (refs.length === 1) {
      const normalizedRef = refs[0].replace(/[^A-Za-z0-9]/g, "");
      if (!normalizedRef || normalizedRef.length > 35) return null;
      params.set("tr", normalizedRef);
    }

    // Keep URI-space encoding compatible with UPI clients (%20, not '+')
    // and preserve the literal '@' in Datevra's authorized VPA (`pa=...`).
    const normalizedQuery = params
      .toString()
      .replace(/\+/g, "%20")
      .replace(/(^|&)pa=[^&]*/, `$1pa=${DATEVRA_UPI_ID}`);
    return `upi://pay?${normalizedQuery}`;
  } catch {
    return null;
  }
}

export interface BuildFallbackUpiIntentInput {
  amountPaise: number | null | undefined;
  orderRef?: string | null;
  note?: string | null;
}

/**
 * Reconstructs a compliant `upi://pay` URI with Datevra's authoritative VPA and `%20` encoding
 * when a server order response omits or corrupts `upiIntentUri`. Never invents an amount.
 */
export function buildDirectUpiFallbackIntentUri(
  input: BuildFallbackUpiIntentInput,
): string | null {
  const rawPaise = Number(input.amountPaise);
  if (!Number.isFinite(rawPaise)) return null;
  const paise = Math.round(rawPaise);
  if (!Number.isSafeInteger(paise) || paise <= 0) return null;

  const rawRef = (input.orderRef ?? "").trim();
  // NPCI requires `tr` to be strictly alphanumeric (1–35 chars); keep original ref in `tn`.
  const cleanRef = rawRef.replace(/[^A-Za-z0-9]/g, "").slice(0, 35);
  const amountStr = (paise / 100).toFixed(2);
  const baseNote = sanitizeNote(input.note || "Datevra payment");
  const fullNote = sanitizeNote(rawRef && !baseNote.includes(rawRef) ? `${baseNote} ${rawRef}` : baseNote);

  const uri =
    `upi://pay?pa=${DATEVRA_UPI_ID}` +
    `&pn=${encodeURIComponent(DATEVRA_UPI_PAYEE_NAME)}` +
    (cleanRef ? `&tr=${encodeURIComponent(cleanRef)}` : "") +
    `&am=${amountStr}` +
    `&cu=${DATEVRA_UPI_CURRENCY}` +
    `&tn=${encodeURIComponent(fullNote || "Datevra payment")}`;

  return sanitizeUpiIntentUri(uri);
}

/**
 * Returns the sanitized server-provided UPI URI, or safely reconstructs it from the
 * authoritative order amount in paise and order reference.
 */
export function resolveDirectUpiIntentUri(input: {
  intentUri?: string | null;
  amountPaise?: number | null;
  orderRef?: string | null;
  note?: string | null;
}): string | null {
  return (
    sanitizeUpiIntentUri(input.intentUri) ??
    buildDirectUpiFallbackIntentUri({
      amountPaise: input.amountPaise,
      orderRef: input.orderRef,
      note: input.note,
    })
  );
}

export function extractUpiIntentParams(uri: string): {
  pa: string;
  pn: string;
  am: string;
  cu: string;
  tn: string;
} | null {
  const safe = sanitizeUpiIntentUri(uri);
  if (!safe) return null;
  const params = new URLSearchParams(safe.slice("upi://pay?".length));
  return {
    pa: params.get("pa") ?? "",
    pn: params.get("pn") ?? "",
    am: params.get("am") ?? "",
    cu: params.get("cu") ?? "",
    tn: params.get("tn") ?? "",
  };
}

export interface UtrValidationResult {
  valid: boolean;
  normalized: string;
  error?: string;
}

/**
 * Validates and normalizes a UPI UTR / Transaction Reference Number.
 * Standard NPCI UPI UTRs are 12 digits; allows 6–40 alphanumeric chars for bank variants.
 */
export function validateAndNormalizeUtr(raw: unknown): UtrValidationResult {
  if (typeof raw !== "string") {
    return { valid: false, normalized: "", error: "Enter your UPI UTR / transaction reference number." };
  }
  const normalized = raw.replace(/\s+/g, "").toUpperCase();
  if (!normalized) {
    return { valid: false, normalized: "", error: "Enter your UPI UTR / transaction reference number." };
  }
  if (!/^[A-Z0-9]{6,40}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "UTR must be 6–40 letters or digits with no symbols (typically a 12-digit number).",
    };
  }
  // Reject obviously fake repeated-character strings like "000000000000" or "111111"
  if (/^(.)\1+$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "Enter the real UTR / reference number from your UPI payment app.",
    };
  }
  return { valid: true, normalized };
}

export interface ScreenshotValidationInput {
  mimeType: string;
  fileSize: number;
  fileName?: string;
  headerBytes?: Uint8Array;
}

export interface ScreenshotValidationResult {
  valid: boolean;
  mimeType: AllowedScreenshotMimeType | null;
  extension: "png" | "jpg" | "webp" | null;
  error?: string;
}

function matchesMagicBytes(bytes: Uint8Array, mime: AllowedScreenshotMimeType): boolean {
  if (bytes.length < 12) return false;
  if (mime === "image/png") {
    return (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mime === "image/jpeg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/webp") {
    return (
      bytes[0] === 0x52 && // R
      bytes[1] === 0x49 && // I
      bytes[2] === 0x46 && // F
      bytes[3] === 0x46 && // F
      bytes[8] === 0x57 && // W
      bytes[9] === 0x45 && // E
      bytes[10] === 0x42 && // B
      bytes[11] === 0x50 // P
    );
  }
  return false;
}

export function validateScreenshotFile(input: ScreenshotValidationInput): ScreenshotValidationResult {
  const mimeRaw = (input.mimeType ?? "").trim().toLowerCase();
  const normalizedMime = mimeRaw === "image/jpg" ? "image/jpeg" : mimeRaw;

  if (!(ALLOWED_SCREENSHOT_MIME_TYPES as readonly string[]).includes(normalizedMime)) {
    return {
      valid: false,
      mimeType: null,
      extension: null,
      error: "Upload a PNG, JPEG, or WebP payment screenshot.",
    };
  }
  const mime = normalizedMime as AllowedScreenshotMimeType;

  if (!Number.isFinite(input.fileSize) || input.fileSize <= 0) {
    return {
      valid: false,
      mimeType: null,
      extension: null,
      error: "Screenshot file appears to be empty.",
    };
  }
  if (input.fileSize > MAX_SCREENSHOT_BYTES) {
    return {
      valid: false,
      mimeType: null,
      extension: null,
      error: "Screenshot must be 5 MB or smaller.",
    };
  }

  if (input.fileName) {
    const lower = input.fileName.trim().toLowerCase();
    if (/\.(svg|html|htm|js|mjs|ts|php|exe|sh|bat|pdf)$/i.test(lower)) {
      return {
        valid: false,
        mimeType: null,
        extension: null,
        error: "Unsupported file type. Upload a PNG, JPEG, or WebP image.",
      };
    }
  }

  if (input.headerBytes && !matchesMagicBytes(input.headerBytes, mime)) {
    return {
      valid: false,
      mimeType: null,
      extension: null,
      error: "File contents do not match a valid PNG, JPEG, or WebP image.",
    };
  }

  const extension = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  return { valid: true, mimeType: mime, extension };
}

export async function computeSha256Hex(data: Uint8Array | ArrayBuffer): Promise<string> {
  const copy = new Uint8Array(data instanceof ArrayBuffer ? data : data.slice());
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface FraudFlag {
  code:
    | "DUPLICATE_UTR"
    | "DUPLICATE_SCREENSHOT_HASH"
    | "AMOUNT_MISMATCH"
    | "INVALID_ORDER_REFERENCE"
    | "TIMESTAMP_BEFORE_ORDER"
    | "TIMESTAMP_IN_FUTURE"
    | "REPEATED_SUBMISSION"
    | "SUSPICIOUS_FILE_METADATA"
    | "UNVERIFIED_EVIDENCE";
  severity: "low" | "medium" | "high" | "critical";
  message: string;
}

export interface EvaluateFraudSignalsInput {
  duplicateUtr: boolean;
  duplicateScreenshot: boolean;
  expectedAmountPaise: number;
  claimedAmountPaise?: number | null;
  orderCreatedAtMs: number;
  submittedAtMs: number;
  claimedPaidAtMs?: number | null;
  orderRefMatches: boolean;
  priorProofsOnSamePayment: number;
  recentProofsBySameUser24h: number;
  fileSizeBytes: number;
}

export interface FraudEvaluationResult {
  riskScore: number;
  flagged: boolean;
  flags: FraudFlag[];
}

/**
 * Deterministic fraud-signal evaluator.
 * NOTE: Flags help admins triage suspicious submissions. Screenshots and user-entered UTRs
 * are NEVER conclusive proof of payment and cannot trigger automatic membership activation.
 */
export function evaluateSubmissionFraudSignals(
  input: EvaluateFraudSignalsInput,
): FraudEvaluationResult {
  const flags: FraudFlag[] = [
    {
      code: "UNVERIFIED_EVIDENCE",
      severity: "low",
      message: "Customer UTR and screenshot require independent bank-statement confirmation.",
    },
  ];
  let score = 0;

  if (input.duplicateUtr) {
    score += 100;
    flags.push({
      code: "DUPLICATE_UTR",
      severity: "critical",
      message: "This UTR has already been submitted or reconciled on another payment.",
    });
  }
  if (input.duplicateScreenshot) {
    score += 80;
    flags.push({
      code: "DUPLICATE_SCREENSHOT_HASH",
      severity: "critical",
      message: "Identical screenshot file (SHA-256 match) was previously uploaded.",
    });
  }
  if (
    input.claimedAmountPaise !== undefined &&
    input.claimedAmountPaise !== null &&
    Math.round(input.claimedAmountPaise) !== Math.round(input.expectedAmountPaise)
  ) {
    score += 90;
    flags.push({
      code: "AMOUNT_MISMATCH",
      severity: "critical",
      message: "Payment amount does not match the authoritative order payable total.",
    });
  }
  if (!input.orderRefMatches) {
    score += 60;
    flags.push({
      code: "INVALID_ORDER_REFERENCE",
      severity: "high",
      message: "Submitted order reference does not match the payment order.",
    });
  }
  if (input.claimedPaidAtMs !== undefined && input.claimedPaidAtMs !== null) {
    if (input.claimedPaidAtMs < input.orderCreatedAtMs - 60_000) {
      score += 50;
      flags.push({
        code: "TIMESTAMP_BEFORE_ORDER",
        severity: "high",
        message: "Claimed payment time is earlier than order creation time.",
      });
    }
    if (input.claimedPaidAtMs > input.submittedAtMs + 5 * 60_000) {
      score += 40;
      flags.push({
        code: "TIMESTAMP_IN_FUTURE",
        severity: "medium",
        message: "Claimed payment time is in the future.",
      });
    }
  }
  if (input.priorProofsOnSamePayment >= 1 || input.recentProofsBySameUser24h >= 3) {
    score += 30;
    flags.push({
      code: "REPEATED_SUBMISSION",
      severity: "medium",
      message: "Repeated proof submissions detected for this order or member within 24 hours.",
    });
  }
  if (input.fileSizeBytes < 2048) {
    score += 35;
    flags.push({
      code: "SUSPICIOUS_FILE_METADATA",
      severity: "medium",
      message: "Screenshot file size is unusually small (< 2 KB) and may be invalid or truncated.",
    });
  }

  return {
    riskScore: Math.min(100, score),
    flagged: score >= 30,
    flags,
  };
}

export interface ParsedBankStatementRow {
  utr: string;
  amountPaise: number;
  orderRef: string | null;
  transactionAt: string | null;
  narration: string;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parses a bank-statement CSV into normalized transaction records.
 * Expected columns (header-matched or positional):
 *   utr, amount (or amount_inr / credit), order_ref (optional), date (optional), narration (optional)
 */
export function parseBankStatementCsv(csvText: string): {
  rows: ParsedBankStatementRow[];
  errors: string[];
} {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { rows: [], errors: ["CSV is empty."] };
  }

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase().replace(/[^a-z0-9_]/g, ""));
  const hasHeader =
    firstCells.some((c) => c.includes("utr") || c.includes("ref")) &&
    firstCells.some((c) => c.includes("amount") || c.includes("credit"));

  const colIdx = {
    utr: hasHeader ? firstCells.findIndex((c) => c === "utr" || c.includes("utr") || c.includes("rrn")) : 0,
    amount: hasHeader ? firstCells.findIndex((c) => c.includes("amount") || c.includes("credit")) : 1,
    orderRef: hasHeader ? firstCells.findIndex((c) => c.includes("order")) : 2,
    date: hasHeader ? firstCells.findIndex((c) => c.includes("date") || c.includes("time")) : 3,
    narration: hasHeader ? firstCells.findIndex((c) => c.includes("narrat") || c.includes("desc") || c.includes("remark")) : 4,
  };

  const rows: ParsedBankStatementRow[] = [];
  const errors: string[] = [];
  const startIdx = hasHeader ? 1 : 0;

  for (let i = startIdx; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const rawUtr = colIdx.utr >= 0 ? cells[colIdx.utr] ?? "" : "";
    const utrCheck = validateAndNormalizeUtr(rawUtr);
    if (!utrCheck.valid) {
      errors.push(`Line ${i + 1}: Invalid UTR "${rawUtr}".`);
      continue;
    }

    const rawAmount = (colIdx.amount >= 0 ? cells[colIdx.amount] ?? "" : "")
      .replace(/[₹,\s]/g, "");
    const amountNum = Number(rawAmount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      errors.push(`Line ${i + 1}: Invalid amount "${rawAmount}".`);
      continue;
    }
    const amountPaise = Math.round(amountNum * 100);

    const narration = colIdx.narration >= 0 ? (cells[colIdx.narration] ?? "").slice(0, 500) : "";
    let orderRef =
      colIdx.orderRef >= 0 && cells[colIdx.orderRef]
        ? cells[colIdx.orderRef].trim()
        : null;
    if (!orderRef && narration) {
      const m = narration.match(/DVR_MEM_[A-Z0-9_]+/i);
      if (m) orderRef = m[0].toUpperCase();
    }

    const rawDate = colIdx.date >= 0 ? (cells[colIdx.date] ?? "").trim() : "";
    let transactionAt: string | null = null;
    if (rawDate) {
      const parsed = new Date(rawDate);
      if (!Number.isNaN(parsed.getTime())) {
        transactionAt = parsed.toISOString();
      }
    }

    rows.push({
      utr: utrCheck.normalized,
      amountPaise,
      orderRef,
      transactionAt,
      narration,
    });
  }

  return { rows, errors };
}
