import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as unknown as { React: typeof React }).React = React;

import { ALL_LIFESTYLE_OPTIONS, LIFESTYLE_CATEGORIES } from "./src/data/lifestyle";
import { ALL_INTEREST_OPTIONS, INTEREST_CATEGORIES } from "./src/data/interests";
import { ALL_HOBBY_OPTIONS, HOBBY_CATEGORIES } from "./src/data/hobbies";
import {
  getRelationshipIntentionOption,
  isCanonicalRelationshipGoal,
  mapLegacyRelationshipGoal,
  PREFER_NOT_TO_SAY_LABEL,
  RELATIONSHIP_GOALS,
  RELATIONSHIP_INTENTION_OPTIONS,
  relationshipGoalOptionsWithLegacy,
} from "./src/data/relationshipGoals";
import { RELATIONSHIP_INTENTS } from "./src/data/seed";
import { CatalogTagPicker } from "./src/components/CatalogTagPicker";
import { HobbiesPicker } from "./src/components/HobbiesPicker";
import { RelationshipIntentionsDropdown } from "./src/components/RelationshipIntentionsDropdown";
import { computeCompatibility, matchesPreferences } from "./src/lib/compat";
import { mapProfile, unmapProfilePatch } from "./src/lib/supabase/mappers";
import * as mockDb from "./src/lib/mockDb";
import type { MatchPreferences, UserProfile } from "./src/lib/types";

const EXPECTED_16_INTENTIONS: readonly { label: string; description: string }[] = [
  { label: "Marriage-Minded", description: "Looking for someone to marry." },
  { label: "Life Partner", description: "Looking for a lifelong companion." },
  { label: "Serious Relationship", description: "Interested in a committed relationship." },
  { label: "Long-Term Relationship", description: "Looking for something lasting." },
  { label: "Meaningful Connection", description: "Seeking a genuine emotional connection." },
  { label: "Romantic Relationship", description: "Looking for love and romance." },
  { label: "Companionship", description: "Someone to share life's experiences with." },
  { label: "Casual Dating", description: "Interested in relaxed, casual dating." },
  { label: "Open to Exploring", description: "Open to seeing where a connection leads." },
  { label: "Getting to Know Someone", description: "Interested in building a connection gradually." },
  { label: "Exclusive Dating", description: "Looking to date one person exclusively." },
  { label: "New Experiences", description: "Looking to meet people and explore new experiences." },
  { label: "Emotional Connection", description: "Prioritising emotional understanding and compatibility." },
  { label: "Dating with Purpose", description: "Dating with clear intentions and expectations." },
  { label: "Taking It Slow", description: "Building trust and understanding before commitment." },
  { label: "Still Figuring It Out", description: "Exploring possibilities without a fixed intention." },
];

const RETIRED_OLD_OPTIONS = [
  "Long-term partner",
  "Long-term, open to short",
  "Short-term, open to long",
  "Short-term fun",
  "New friends",
  "A serious relationship",
  "Dating with intention",
  "Open to something meaningful",
];

function decodeHtmlEntities(html: string): string {
  return html
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: overrides.id ?? "u-test",
    email: overrides.email ?? "member@datevra.test",
    firstName: overrides.firstName ?? "Aarav",
    age: overrides.age ?? 28,
    gender: overrides.gender ?? "man",
    interestedIn: overrides.interestedIn ?? "women",
    city: overrides.city ?? "Mumbai",
    bio: overrides.bio ?? "Thoughtful bio for testing.",
    interests: overrides.interests ?? ["Chai", "Bollywood", "Trekking"],
    hobbies: overrides.hobbies ?? ["Chess", "Coffee brewing", "Cycling"],
    relationshipIntent: overrides.relationshipIntent ?? "Serious Relationship",
    lifestyle: overrides.lifestyle ?? ["Non-smoker", "Early riser"],
    photos: overrides.photos ?? ["https://example.com/p1.jpg"],
    verified: overrides.verified ?? true,
    online: overrides.online ?? true,
    lastActive: overrides.lastActive ?? new Date().toISOString(),
    profileComplete: overrides.profileComplete ?? 95,
    plan: overrides.plan ?? null,
    planExpiresAt: overrides.planExpiresAt ?? null,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
  };
}

test("CHANGE 1: Lifestyle displays all 216 options across 34 categories immediately with zero Show More buttons", () => {
  assert.equal(LIFESTYLE_CATEGORIES.length, 34, "Expected exactly 34 lifestyle categories");
  assert.equal(ALL_LIFESTYLE_OPTIONS.length, 216, "Expected exactly 216 lifestyle options");

  const lifestyleHtml = decodeHtmlEntities(
    renderToStaticMarkup(
      React.createElement(CatalogTagPicker, {
        categories: LIFESTYLE_CATEGORIES,
        selected: ["Non-smoker"],
        onChange: () => {},
        tone: "rose",
      }),
    ),
  );

  assert.ok(lifestyleHtml.includes("All (34)"), "All 34 categories tab must render");
  assert.ok(lifestyleHtml.includes("Showing all 216 options"), "Must display all 216 options immediately");
  assert.equal(/show more|show fewer|load more|view more/i.test(lifestyleHtml), false, "Must not render Show More button");

  // Verify every single one of the 216 lifestyle options is immediately rendered in the DOM
  for (const option of ALL_LIFESTYLE_OPTIONS) {
    assert.ok(
      lifestyleHtml.includes(option),
      `Lifestyle option "${option}" must be immediately visible without clicking Show More`,
    );
  }
  for (const cat of LIFESTYLE_CATEGORIES) {
    assert.ok(lifestyleHtml.includes(cat.label), `Lifestyle category "${cat.label}" must be rendered`);
  }
});

test("CHANGE 1: Interests (421 options / 36 categories) and Hobbies display all predefined options immediately with zero Show More buttons", () => {
  assert.equal(INTEREST_CATEGORIES.length, 36);
  assert.equal(ALL_INTEREST_OPTIONS.length, 421);

  const interestsHtml = decodeHtmlEntities(
    renderToStaticMarkup(
      React.createElement(CatalogTagPicker, {
        categories: INTEREST_CATEGORIES,
        selected: ["Chai"],
        onChange: () => {},
        tone: "gold",
      }),
    ),
  );
  assert.ok(interestsHtml.includes("Showing all 421 options"));
  assert.equal(/show more|show fewer|load more|view more/i.test(interestsHtml), false);
  assert.ok(interestsHtml.includes(ALL_INTEREST_OPTIONS[0]));
  assert.ok(interestsHtml.includes(ALL_INTEREST_OPTIONS[ALL_INTEREST_OPTIONS.length - 1]));

  const hobbiesHtml = decodeHtmlEntities(
    renderToStaticMarkup(
      React.createElement(HobbiesPicker, {
        value: ["Chess", "Cricket", "Yoga"],
        onSave: () => {},
        defaultOpen: true,
      }),
    ),
  );
  assert.equal(/show more|show less|load more|view more/i.test(hobbiesHtml), false);
  assert.ok(hobbiesHtml.includes(HOBBY_CATEGORIES[0].label));
  assert.ok(hobbiesHtml.includes(HOBBY_CATEGORIES[HOBBY_CATEGORIES.length - 1].label));
  assert.ok(hobbiesHtml.includes(ALL_HOBBY_OPTIONS[ALL_HOBBY_OPTIONS.length - 1]));

  // Verify IndiaLocationPicker keeps incremental pagination for large dynamic worldwide dataset (35,621+ cities)
  const locPickerSrc = fs.readFileSync(path.resolve("src/components/IndiaLocationPicker.tsx"), "utf8");
  assert.ok(locPickerSrc.includes("Load more locations"), "Large location dataset pagination must remain intact");
});

test("CHANGE 2: Exact 16 Relationship Intentions with exact descriptions, Prefer not to say, and zero retired options", () => {
  assert.equal(RELATIONSHIP_INTENTION_OPTIONS.length, 16);
  assert.equal(RELATIONSHIP_GOALS.length, 16);
  assert.deepEqual(RELATIONSHIP_INTENTS, [...RELATIONSHIP_GOALS]);
  assert.equal(PREFER_NOT_TO_SAY_LABEL, "Prefer not to say");

  RELATIONSHIP_INTENTION_OPTIONS.forEach((opt, i) => {
    assert.equal(opt.label, EXPECTED_16_INTENTIONS[i].label, `Option #${i + 1} label mismatch`);
    assert.equal(
      opt.description,
      EXPECTED_16_INTENTIONS[i].description,
      `Option #${i + 1} description mismatch`,
    );
    assert.equal(isCanonicalRelationshipGoal(opt.label), true);
    assert.ok(opt.icon.length > 0, `Option #${i + 1} must define a pink line-art icon`);
  });

  // Ensure zero retired old labels exist in canonical lists
  for (const oldLabel of RETIRED_OLD_OPTIONS) {
    assert.equal(
      RELATIONSHIP_INTENTS.includes(oldLabel),
      false,
      `Retired option "${oldLabel}" must not appear in canonical RELATIONSHIP_INTENTS`,
    );
    assert.equal(isCanonicalRelationshipGoal(oldLabel), false);
    assert.ok(
      mapLegacyRelationshipGoal(oldLabel) !== null,
      `Legacy option "${oldLabel}" must map safely to a canonical intention`,
    );
  }
});

test("CHANGE 3: RelationshipIntentionsDropdown renders closed & open states matching screenshot (dark aubergine glass, pink icons, descriptions, checkmarks)", () => {
  // Closed state with default Prefer not to say
  const closedDefaultHtml = decodeHtmlEntities(
    renderToStaticMarkup(
      React.createElement(RelationshipIntentionsDropdown, {
        value: "",
        onChange: () => {},
      }),
    ),
  );
  assert.ok(closedDefaultHtml.includes("Relationship intentions"));
  assert.ok(closedDefaultHtml.includes("Prefer not to say"));
  assert.ok(closedDefaultHtml.includes('role="combobox"'));
  assert.ok(closedDefaultHtml.includes('aria-expanded="false"'));
  assert.equal(closedDefaultHtml.includes('role="listbox"'), false, "Closed dropdown must not render listbox");

  // Open state with Prefer not to say selected
  const openPreferNotHtml = decodeHtmlEntities(
    renderToStaticMarkup(
      React.createElement(RelationshipIntentionsDropdown, {
        value: "",
        onChange: () => {},
        defaultOpen: true,
      }),
    ),
  );
  assert.ok(openPreferNotHtml.includes('aria-expanded="true"'));
  assert.ok(openPreferNotHtml.includes('role="listbox"'));
  assert.ok(openPreferNotHtml.includes("Prefer not to say"));
  assert.ok(openPreferNotHtml.includes('aria-selected="true"'));
  assert.equal(/show more|load more/i.test(openPreferNotHtml), false, "Dropdown must never have Show More");

  // All 16 titles AND descriptions must appear together inside the open dropdown
  for (const expected of EXPECTED_16_INTENTIONS) {
    assert.ok(openPreferNotHtml.includes(expected.label), `Dropdown missing option "${expected.label}"`);
    assert.ok(
      openPreferNotHtml.includes(expected.description),
      `Dropdown missing description "${expected.description}"`,
    );
  }

  // Verify pink line-art SVG stroke (#f062b5) appears for all 16 option icons
  const pinkStrokeCount = (openPreferNotHtml.match(/stroke="#f062b5"/g) ?? []).length;
  assert.ok(
    pinkStrokeCount >= 16,
    `Expected at least 16 pink line-art SVG icons in open dropdown, found ${pinkStrokeCount}`,
  );

  // Open state with a selected canonical option ("Marriage-Minded")
  const openSelectedHtml = decodeHtmlEntities(
    renderToStaticMarkup(
      React.createElement(RelationshipIntentionsDropdown, {
        value: "Marriage-Minded",
        onChange: () => {},
        defaultOpen: true,
      }),
    ),
  );
  assert.ok(openSelectedHtml.includes("Marriage-Minded"));
  assert.ok(openSelectedHtml.includes("bg-[#3c1b56]/75"), "Selected row must have subtle lighter purple highlight");

  // Legacy saved value preserved safely without erasing user data
  const openLegacyHtml = decodeHtmlEntities(
    renderToStaticMarkup(
      React.createElement(RelationshipIntentionsDropdown, {
        value: "A serious relationship",
        onChange: () => {},
        defaultOpen: true,
      }),
    ),
  );
  assert.ok(openLegacyHtml.includes("A serious relationship"), "Legacy saved value must remain visible and selected");
  assert.ok(relationshipGoalOptionsWithLegacy("A serious relationship").length === 17);
  assert.equal(getRelationshipIntentionOption("A serious relationship")?.label, "Serious Relationship");
});

test("CHANGE 4: All pages updated to Relationship Intentions and persistence + compatibility + discovery filters work end-to-end", () => {
  // Audit UI source files for renamed labels & shared dropdown usage
  const profileSrc = fs.readFileSync(path.resolve("src/pages/user/Profile.tsx"), "utf8");
  const onboardingSrc = fs.readFileSync(path.resolve("src/pages/user/Onboarding.tsx"), "utf8");
  const adminUsersSrc = fs.readFileSync(path.resolve("src/pages/admin/Users.tsx"), "utf8");
  const adminVerifSrc = fs.readFileSync(path.resolve("src/pages/admin/Verification.tsx"), "utf8");

  assert.ok(profileSrc.includes("<RelationshipIntentionsDropdown"));
  assert.ok(profileSrc.includes('label="Relationship intentions"'));
  assert.equal(profileSrc.includes('label="Relationship intent"'), false);

  assert.ok(onboardingSrc.includes("<RelationshipIntentionsDropdown"));
  assert.ok(onboardingSrc.includes('label="Relationship intentions (optional)"'));
  assert.equal(onboardingSrc.includes('label="Relationship intent (optional)"'), false);

  assert.ok(adminUsersSrc.includes("Relationship Intentions:"));
  assert.equal(adminUsersSrc.includes("Relationship Intent:"), false);

  assert.ok(adminVerifSrc.includes("Relationship Intentions:"));
  assert.equal(adminVerifSrc.includes("Relationship Goal:"), false);

  // Supabase mapper round-trip for every one of the 16 canonical values + Prefer not to say ("")
  for (const value of ["", ...RELATIONSHIP_GOALS]) {
    const patch = unmapProfilePatch({ relationshipIntent: value });
    const mapped = mapProfile({
      id: "u-rt",
      email: "rt@datevra.test",
      first_name: "Meera",
      age: 26,
      gender: "woman",
      interested_in: "men",
      ...patch,
      created_at: new Date().toISOString(),
    });
    assert.equal(mapped.relationshipIntent, value);
  }

  // mockDb save + reload persistence check
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; },
  };
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  (globalThis as { localStorage?: Storage }).localStorage = mockStorage as unknown as Storage;
  try {
    const reg = mockDb.register({
      email: "intentions.member@datevra.test",
      password: "Password123!",
      firstName: "Diya",
      age: 27,
      gender: "woman",
      interestedIn: "men",
      city: "Mumbai",
    });
    assert.equal(reg.ok, true);
    if (!reg.ok) return;
    const uid = reg.session.userId;

    mockDb.updateUser(uid, { relationshipIntent: "Dating with Purpose" });
    assert.equal(mockDb.getUser(uid)?.relationshipIntent, "Dating with Purpose");

    mockDb.updateUser(uid, { relationshipIntent: "" });
    assert.equal(mockDb.getUser(uid)?.relationshipIntent, "");
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
    }
  }

  // Compatibility & Discover preference filter alignment (including legacy-to-canonical compatibility)
  const me = makeProfile({ id: "u1", gender: "man", interestedIn: "women", relationshipIntent: "Serious Relationship" });
  const alignedNew = makeProfile({ id: "u2", gender: "woman", interestedIn: "men", relationshipIntent: "Serious Relationship" });
  const alignedLegacy = makeProfile({ id: "u3", gender: "woman", interestedIn: "men", relationshipIntent: "A serious relationship" });
  const different = makeProfile({ id: "u4", gender: "woman", interestedIn: "men", relationshipIntent: "Casual Dating" });

  const cNew = computeCompatibility(me, alignedNew);
  const cLegacy = computeCompatibility(me, alignedLegacy);
  const cDiff = computeCompatibility(me, different);
  assert.equal(cNew.score, cLegacy.score, "Legacy saved 'A serious relationship' must align with canonical 'Serious Relationship'");
  assert.ok(cNew.score > cDiff.score, "Aligned Relationship Intentions must score higher than differing intentions");

  const prefs: MatchPreferences = {
    ageMin: 21,
    ageMax: 35,
    interestedIn: "women",
    cities: [],
    maxDistanceKm: 100,
    relationshipIntents: ["Serious Relationship"],
    minSharedInterests: 0,
  };
  assert.equal(matchesPreferences(me, alignedNew, prefs), true);
  assert.equal(matchesPreferences(me, alignedLegacy, prefs), true);
  assert.equal(matchesPreferences(me, different, prefs), false);
});
