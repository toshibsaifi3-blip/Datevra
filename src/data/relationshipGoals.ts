/**
 * Canonical Datevra Relationship Intentions (exact 16 options + descriptions + icon identifiers).
 * Replaces the previous Relationship Intent list across Profile, Onboarding, Discovery, and Matching.
 */

export type RelationshipIntentionIconKey =
  | "ring"
  | "heart"
  | "serious-heart"
  | "rose"
  | "sparkles"
  | "romantic-heart"
  | "handshake"
  | "coffee"
  | "compass"
  | "binoculars"
  | "flame"
  | "globe"
  | "lotus"
  | "envelope"
  | "sprout"
  | "thoughtful";

export interface RelationshipIntentionOption {
  readonly id: string;
  readonly label: RelationshipGoal;
  readonly description: string;
  readonly icon: RelationshipIntentionIconKey;
}

export const PREFER_NOT_TO_SAY_LABEL = "Prefer not to say";

export const RELATIONSHIP_GOALS = [
  "Marriage-Minded",
  "Life Partner",
  "Serious Relationship",
  "Long-Term Relationship",
  "Meaningful Connection",
  "Romantic Relationship",
  "Companionship",
  "Casual Dating",
  "Open to Exploring",
  "Getting to Know Someone",
  "Exclusive Dating",
  "New Experiences",
  "Emotional Connection",
  "Dating with Purpose",
  "Taking It Slow",
  "Still Figuring It Out",
] as const;

export type RelationshipGoal = (typeof RELATIONSHIP_GOALS)[number];
export type RelationshipIntention = RelationshipGoal;

export const RELATIONSHIP_INTENTION_OPTIONS: readonly RelationshipIntentionOption[] = [
  {
    id: "marriage-minded",
    label: "Marriage-Minded",
    description: "Looking for someone to marry.",
    icon: "ring",
  },
  {
    id: "life-partner",
    label: "Life Partner",
    description: "Looking for a lifelong companion.",
    icon: "heart",
  },
  {
    id: "serious-relationship",
    label: "Serious Relationship",
    description: "Interested in a committed relationship.",
    icon: "serious-heart",
  },
  {
    id: "long-term-relationship",
    label: "Long-Term Relationship",
    description: "Looking for something lasting.",
    icon: "rose",
  },
  {
    id: "meaningful-connection",
    label: "Meaningful Connection",
    description: "Seeking a genuine emotional connection.",
    icon: "sparkles",
  },
  {
    id: "romantic-relationship",
    label: "Romantic Relationship",
    description: "Looking for love and romance.",
    icon: "romantic-heart",
  },
  {
    id: "companionship",
    label: "Companionship",
    description: "Someone to share life's experiences with.",
    icon: "handshake",
  },
  {
    id: "casual-dating",
    label: "Casual Dating",
    description: "Interested in relaxed, casual dating.",
    icon: "coffee",
  },
  {
    id: "open-to-exploring",
    label: "Open to Exploring",
    description: "Open to seeing where a connection leads.",
    icon: "compass",
  },
  {
    id: "getting-to-know-someone",
    label: "Getting to Know Someone",
    description: "Interested in building a connection gradually.",
    icon: "binoculars",
  },
  {
    id: "exclusive-dating",
    label: "Exclusive Dating",
    description: "Looking to date one person exclusively.",
    icon: "flame",
  },
  {
    id: "new-experiences",
    label: "New Experiences",
    description: "Looking to meet people and explore new experiences.",
    icon: "globe",
  },
  {
    id: "emotional-connection",
    label: "Emotional Connection",
    description: "Prioritising emotional understanding and compatibility.",
    icon: "lotus",
  },
  {
    id: "dating-with-purpose",
    label: "Dating with Purpose",
    description: "Dating with clear intentions and expectations.",
    icon: "envelope",
  },
  {
    id: "taking-it-slow",
    label: "Taking It Slow",
    description: "Building trust and understanding before commitment.",
    icon: "sprout",
  },
  {
    id: "still-figuring-it-out",
    label: "Still Figuring It Out",
    description: "Exploring possibilities without a fixed intention.",
    icon: "thoughtful",
  },
] as const;

export const RELATIONSHIP_INTENTION_MAP: Readonly<Record<string, RelationshipIntentionOption>> =
  Object.fromEntries(RELATIONSHIP_INTENTION_OPTIONS.map((opt) => [opt.label, opt]));

/**
 * Legacy Datevra relationship intent labels that existing members may have saved
 * before this upgrade. Never deleted or silently overwritten on existing profiles.
 */
export const LEGACY_RELATIONSHIP_GOAL_MAP: Readonly<Record<string, RelationshipGoal>> = {
  "Dating with intention": "Dating with Purpose",
  "Open to something meaningful": "Meaningful Connection",
  "A serious relationship": "Serious Relationship",
  "Marriage-minded": "Marriage-Minded",
  "Long-term partner": "Life Partner",
  "Long-term, open to short": "Long-Term Relationship",
  "Short-term, open to long": "Open to Exploring",
  "Short-term fun": "Casual Dating",
  "New friends": "New Experiences",
  "Still figuring it out": "Still Figuring It Out",
  "Long-term relationship": "Long-Term Relationship",
};

const CANONICAL_SET = new Set<string>(RELATIONSHIP_GOALS);

export function isCanonicalRelationshipGoal(
  value: string | null | undefined,
): value is RelationshipGoal {
  return typeof value === "string" && CANONICAL_SET.has(value.trim());
}

/**
 * Returns the canonical list of 16 Relationship Intentions, plus the member's existing
 * saved legacy value (if any) so existing profiles never lose their saved selection.
 */
export function relationshipGoalOptionsWithLegacy(currentValue?: string | null): string[] {
  const trimmed = (currentValue ?? "").trim();
  if (!trimmed || CANONICAL_SET.has(trimmed)) {
    return [...RELATIONSHIP_GOALS];
  }
  return [trimmed, ...RELATIONSHIP_GOALS];
}

export const relationshipIntentionOptionsWithLegacy = relationshipGoalOptionsWithLegacy;

/**
 * Maps a legacy label to its closest canonical Relationship Intention
 * (used for compatibility alignment, filtering, and icon lookup — never mutates saved member data).
 */
export function mapLegacyRelationshipGoal(
  value: string | null | undefined,
): RelationshipGoal | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  if (isCanonicalRelationshipGoal(trimmed)) return trimmed;
  if (LEGACY_RELATIONSHIP_GOAL_MAP[trimmed]) {
    return LEGACY_RELATIONSHIP_GOAL_MAP[trimmed];
  }
  const lower = trimmed.toLowerCase();
  for (const goal of RELATIONSHIP_GOALS) {
    if (goal.toLowerCase() === lower) return goal;
  }
  for (const [legacy, mapped] of Object.entries(LEGACY_RELATIONSHIP_GOAL_MAP)) {
    if (legacy.toLowerCase() === lower) return mapped;
  }
  return null;
}

/**
 * Looks up the canonical option metadata (including icon & description) for a saved value,
 * gracefully resolving legacy saved labels to their closest canonical artwork.
 */
export function getRelationshipIntentionOption(
  value: string | null | undefined,
): RelationshipIntentionOption | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  if (RELATIONSHIP_INTENTION_MAP[trimmed]) {
    return RELATIONSHIP_INTENTION_MAP[trimmed];
  }
  const mapped = mapLegacyRelationshipGoal(trimmed);
  return mapped ? (RELATIONSHIP_INTENTION_MAP[mapped] ?? null) : null;
}
