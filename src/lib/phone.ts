/**
 * Phone number helpers with country code selection and ITU-T E.164 validation.
 * Used across Sign-Up (profile contact field), Onboarding, and Profile settings.
 */

export interface CountryDialCode {
  code: string; // e.g. "+91"
  iso: string;  // e.g. "IN"
  label: string;
  minDigits: number;
  maxDigits: number;
}

export const COUNTRY_CODES: readonly CountryDialCode[] = [
  { code: "+91", iso: "IN", label: "India (+91)", minDigits: 10, maxDigits: 10 },
  { code: "+1", iso: "US", label: "USA / Canada (+1)", minDigits: 10, maxDigits: 10 },
  { code: "+44", iso: "GB", label: "United Kingdom (+44)", minDigits: 10, maxDigits: 10 },
  { code: "+971", iso: "AE", label: "UAE (+971)", minDigits: 9, maxDigits: 9 },
  { code: "+65", iso: "SG", label: "Singapore (+65)", minDigits: 8, maxDigits: 8 },
  { code: "+61", iso: "AU", label: "Australia (+61)", minDigits: 9, maxDigits: 9 },
  { code: "+49", iso: "DE", label: "Germany (+49)", minDigits: 7, maxDigits: 12 },
  { code: "+33", iso: "FR", label: "France (+33)", minDigits: 9, maxDigits: 9 },
  { code: "+81", iso: "JP", label: "Japan (+81)", minDigits: 9, maxDigits: 10 },
  { code: "+966", iso: "SA", label: "Saudi Arabia (+966)", minDigits: 9, maxDigits: 9 },
  { code: "+60", iso: "MY", label: "Malaysia (+60)", minDigits: 8, maxDigits: 10 },
  { code: "+66", iso: "TH", label: "Thailand (+66)", minDigits: 8, maxDigits: 9 },
  { code: "+62", iso: "ID", label: "Indonesia (+62)", minDigits: 8, maxDigits: 12 },
  { code: "+31", iso: "NL", label: "Netherlands (+31)", minDigits: 9, maxDigits: 9 },
  { code: "+41", iso: "CH", label: "Switzerland (+41)", minDigits: 9, maxDigits: 9 },
  { code: "+64", iso: "NZ", label: "New Zealand (+64)", minDigits: 8, maxDigits: 10 },
];

export const DEFAULT_COUNTRY_CODE = "+91";

export function normalizeNationalDigits(raw: string): string {
  return String(raw ?? "").replace(/\D/g, "").replace(/^0+/, "");
}

export function normalizeDialCode(countryCode: string): string {
  const digits = String(countryCode ?? "").replace(/\D/g, "");
  return digits ? `+${digits}` : DEFAULT_COUNTRY_CODE;
}

export function formatE164Phone(countryCode: string, nationalNumber: string): string {
  const dial = normalizeDialCode(countryCode);
  const national = normalizeNationalDigits(nationalNumber);
  return national ? `${dial}${national}` : "";
}

export type PhoneValidationResult =
  | { ok: true; e164: string }
  | { ok: false; error: string };

export function validatePhoneNumber(
  countryCode: string,
  nationalNumber: string,
): PhoneValidationResult {
  const dial = normalizeDialCode(countryCode);
  const national = normalizeNationalDigits(nationalNumber);
  if (!national) {
    return { ok: false, error: "Please enter your phone number." };
  }

  const rule = COUNTRY_CODES.find((c) => c.code === dial);
  const minDigits = rule?.minDigits ?? 6;
  const maxDigits = rule?.maxDigits ?? 14;

  if (national.length < minDigits || national.length > maxDigits) {
    const expected =
      minDigits === maxDigits
        ? `${minDigits} digits`
        : `${minDigits} to ${maxDigits} digits`;
    return {
      ok: false,
      error: `Please enter a valid phone number (${expected} for ${rule?.label ?? dial}).`,
    };
  }

  const e164 = `${dial}${national}`;
  const totalDigits = e164.slice(1).length;
  if (totalDigits < 7 || totalDigits > 15) {
    return { ok: false, error: "Phone number must be a valid international number." };
  }

  return { ok: true, e164 };
}

/**
 * Splits a stored E.164 phone number (e.g. "+919876543210") back into
 * `{ countryCode, nationalNumber }` for prefilling edit inputs.
 */
export function splitE164Phone(phone: string | null | undefined): {
  countryCode: string;
  nationalNumber: string;
} {
  const clean = String(phone ?? "").trim().replace(/[\s()-]/g, "");
  if (!clean) {
    return { countryCode: DEFAULT_COUNTRY_CODE, nationalNumber: "" };
  }
  if (clean.startsWith("+")) {
    // Match longest dial code first so "+971" beats "+9" etc.
    const sorted = [...COUNTRY_CODES].sort((a, b) => b.code.length - a.code.length);
    for (const c of sorted) {
      if (clean.startsWith(c.code)) {
        return {
          countryCode: c.code,
          nationalNumber: clean.slice(c.code.length).replace(/\D/g, ""),
        };
      }
    }
  }
  return {
    countryCode: DEFAULT_COUNTRY_CODE,
    nationalNumber: normalizeNationalDigits(clean),
  };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_PATTERN = /^\+[1-9]\d{6,14}$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(String(email ?? "").trim());
}

export function isValidE164Phone(phone: string): boolean {
  return E164_PATTERN.test(String(phone ?? "").trim());
}

export type RegistrationContactValidationResult =
  | { ok: true; email: string; phoneE164: string }
  | { ok: false; error: string };

/**
 * Validates that both Email Address and Phone Number are present and well-formed
 * during Datevra registration. OTP is sent to Email ONLY; phone is stored as
 * mandatory profile contact info and never triggers SMS verification.
 */
export function validateRegistrationContact(
  email: string,
  countryCode: string,
  phoneDigits: string,
): RegistrationContactValidationResult {
  const cleanEmail = String(email ?? "").trim().toLowerCase();
  if (!cleanEmail) {
    return { ok: false, error: "Please enter your email address." };
  }
  if (!isValidEmail(cleanEmail)) {
    return { ok: false, error: "Please enter a valid email address." };
  }
  const phoneCheck = validatePhoneNumber(countryCode, phoneDigits);
  if (!phoneCheck.ok) {
    return { ok: false, error: phoneCheck.error };
  }
  return { ok: true, email: cleanEmail, phoneE164: phoneCheck.e164 };
}
