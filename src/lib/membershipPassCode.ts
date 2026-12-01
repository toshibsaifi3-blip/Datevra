/**
 * Pure input sanitization, paste handling, normalization, and validation helpers
 * for Datevra membership privilege pass codes (`MEM-XXXX-XXXX-XXXX`).
 *
 * Canonical format matches `datevra_internal.generate_secure_pass_code()` and
 * `public.redeem_membership_pass(p_code)` in Supabase migrations as well as
 * `mockDb.redeemMembershipPass`.
 */

export const MEMBERSHIP_PASS_CODE_LENGTH = 18;
export const MAX_MEMBERSHIP_PASS_INPUT_LENGTH = 24;
export const MEMBERSHIP_PASS_CODE_REGEX =
  /^MEM-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

const UNICODE_DASH_REGEX = /[\u2010-\u2015\u2212]/g;
const ALLOWED_CHAR_REGEX = /^[A-Z0-9-]$/;

export interface SanitizedPassInput {
  value: string;
  cursor: number;
}

export type MembershipPassValidationResult =
  | { valid: true; code: string }
  | { valid: false; error: string };

/** Replaces common Unicode dashes (en-dash, em-dash, minus, figure dash) with ASCII `-`. */
export function normalizeUnicodeDashes(raw: string): string {
  return raw.replace(UNICODE_DASH_REGEX, "-");
}

/**
 * Sanitizes live keyboard input while preserving the user's logical cursor position.
 *
 * - Normalizes Unicode dashes to `-` and uppercases ASCII characters.
 * - Strips disallowed characters without snapping the caret to the end.
 * - Allows full 18-character `MEM-XXXX-XXXX-XXXX` entry plus brief mid-string edit headroom
 *   (up to 24 chars) so inserting a replacement character before deleting a typo never
 *   silently drops the final character of the code.
 */
export function sanitizeMembershipPassInput(
  raw: string,
  cursorPos?: number | null,
): SanitizedPassInput {
  const normalized = normalizeUnicodeDashes(raw).toUpperCase();
  const safeCursor =
    typeof cursorPos === "number" && Number.isFinite(cursorPos)
      ? Math.max(0, Math.min(cursorPos, normalized.length))
      : normalized.length;

  let out = "";
  let nextCursor = 0;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ALLOWED_CHAR_REGEX.test(ch)) {
      if (out.length < MAX_MEMBERSHIP_PASS_INPUT_LENGTH) {
        out += ch;
        if (i < safeCursor) {
          nextCursor = out.length;
        }
      }
    }
  }

  return {
    value: out,
    cursor: Math.min(nextCursor, out.length),
  };
}

/**
 * Normalizes a membership pass code prior to format validation and backend redemption.
 *
 * Accepts:
 * - Canonical `MEM-XXXX-XXXX-XXXX` (case-insensitive, surrounding whitespace, Unicode dashes)
 * - Space-separated or unhyphenated 15-character `MEMXXXXXXXXXXXX`
 * - Space-separated or unhyphenated 12-character core `XXXXXXXXXXXX` (not starting with `MEM`)
 *
 * Never strips invalid punctuation to coerce a malformed string into a valid pass code.
 */
export function normalizeMembershipPassCode(raw: string): string {
  const cleaned = normalizeUnicodeDashes(raw).trim().toUpperCase();
  if (!cleaned) return "";

  const compactHyphens = cleaned.replace(/\s*-\s*/g, "-");
  if (MEMBERSHIP_PASS_CODE_REGEX.test(compactHyphens)) {
    return compactHyphens;
  }

  if (!compactHyphens.includes("-") && /^[A-Z0-9\s]+$/.test(compactHyphens)) {
    const alnum = compactHyphens.replace(/\s+/g, "");
    if (alnum.length === 15 && alnum.startsWith("MEM")) {
      const core = alnum.slice(3);
      return `MEM-${core.slice(0, 4)}-${core.slice(4, 8)}-${core.slice(8, 12)}`;
    }
    if (alnum.length === 12 && !alnum.startsWith("MEM")) {
      return `MEM-${alnum.slice(0, 4)}-${alnum.slice(4, 8)}-${alnum.slice(8, 12)}`;
    }
  }

  return compactHyphens;
}

/**
 * Handles clipboard paste into the membership pass input without pre-truncating
 * whitespace-padded or Unicode-dashed codes.
 */
export function applyMembershipPassPaste(
  currentValue: string,
  pastedText: string,
  selectionStart?: number | null,
  selectionEnd?: number | null,
): SanitizedPassInput {
  const start =
    typeof selectionStart === "number" && Number.isFinite(selectionStart)
      ? Math.max(0, Math.min(selectionStart, currentValue.length))
      : 0;
  const end =
    typeof selectionEnd === "number" && Number.isFinite(selectionEnd)
      ? Math.max(start, Math.min(selectionEnd, currentValue.length))
      : currentValue.length;

  const replacesAll = start === 0 && end === currentValue.length;

  if (replacesAll) {
    const normalizedWhole = normalizeMembershipPassCode(pastedText);
    if (MEMBERSHIP_PASS_CODE_REGEX.test(normalizedWhole)) {
      return {
        value: normalizedWhole,
        cursor: normalizedWhole.length,
      };
    }
    return sanitizeMembershipPassInput(pastedText);
  }

  const before = currentValue.slice(0, start);
  const after = currentValue.slice(end);
  const combined = `${before}${pastedText}${after}`;
  const rawCursorAfterPaste = before.length + pastedText.length;
  return sanitizeMembershipPassInput(combined, rawCursorAfterPaste);
}

/** Validates and returns the canonical `MEM-XXXX-XXXX-XXXX` pass code for submission. */
export function validateMembershipPassCode(
  raw: string,
): MembershipPassValidationResult {
  const normalized = normalizeMembershipPassCode(raw);
  if (!normalized) {
    return { valid: false, error: "Please enter a membership pass code." };
  }
  if (!MEMBERSHIP_PASS_CODE_REGEX.test(normalized)) {
    return {
      valid: false,
      error: "Pass codes must follow the MEM-XXXX-XXXX-XXXX format.",
    };
  }
  return { valid: true, code: normalized };
}
