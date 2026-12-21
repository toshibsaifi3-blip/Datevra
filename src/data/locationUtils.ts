/**
 * Zero-dependency location string helpers extracted from `worldLocations.ts`
 * so core app modules (mappers, profile validation, onboarding) never pull the
 * 1.5+ MB GeoNames/LGD location datasets into the initial entry bundle.
 */

/**
 * Rejects placeholder/non-geographical values such as "Worldwide" so they can
 * never be stored or displayed as a city, state, or country.
 */
export function isNonGeographicalLocation(raw: string | null | undefined): boolean {
  const clean = (raw ?? "").trim().toLowerCase();
  return clean === "worldwide" || clean === "__worldwide__";
}

/**
 * Cleans a city/location string, returning `""` if blank or non-geographical.
 */
export function sanitizeRealLocation(raw: string | null | undefined): string {
  const clean = (raw ?? "").trim();
  if (!clean || isNonGeographicalLocation(clean)) return "";
  return clean;
}
