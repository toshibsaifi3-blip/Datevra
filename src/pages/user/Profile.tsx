import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "../../context/AuthContext";
import { useAsync, useBackend } from "../../lib/data";
import { CITIES } from "../../data/seed";
import { INTEREST_CATEGORIES } from "../../data/interests";
import { LIFESTYLE_CATEGORIES } from "../../data/lifestyle";
import { CatalogTagPicker } from "../../components/CatalogTagPicker";
import { HobbiesPicker } from "../../components/HobbiesPicker";
import { IndiaLocationPicker } from "../../components/IndiaLocationPicker";
import { RelationshipIntentionsDropdown } from "../../components/RelationshipIntentionsDropdown";
import {
  Field,
  PlanBadge,
  Reveal,
  inputCls,
  useToast,
} from "../../components/ui";
import { useDbRefresh } from "./shared";
import RequiredProfilePhotos from "../../components/SignupPhotos";
import DeleteAccount from "../../components/DeleteAccount";
import { getSupabase } from "../../lib/supabase";
import { mapProfile } from "../../lib/supabase/mappers";
import { getUser as demoUser } from "../../lib/mockDb";
import PhotoManager from "../../components/PhotoManager";
import MembershipProfileHeroCard from "../../components/MembershipProfileHeroCard";
import { TierAccentBar } from "../../components/MembershipTierBadge";
import SelectMugKeychain from "../../components/SelectMugKeychain";
import { resolveMembershipTier } from "../../lib/membershipTier";
import { profileCompleteness } from "../../lib/supabase/mappers";
import {
  GENDERS,
  INTERESTED_OPTIONS,
  validateBasicIdentity,
} from "../../lib/profileFields";
import { sanitizeRealLocation } from "../../data/locationUtils";
import type { Gender, InterestedIn, Subscription } from "../../lib/types";

const reduceMotion =
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---------- Dreamy photo showcase: elegant crossfade between photos ---------- */
function PhotoShowcase({ photos, name }: { photos: string[]; name: string }) {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (idx >= photos.length) setIdx(0);
  }, [photos.length, idx]);

  // Gentle auto-advance, paused for reduced-motion users.
  useEffect(() => {
    if (photos.length < 2 || reduceMotion) return;
    const t = window.setInterval(
      () => setIdx((i) => (i + 1) % photos.length),
      6000,
    );
    return () => window.clearInterval(t);
  }, [photos.length]);

  if (photos.length === 0) {
    return (
      <div className="relative aspect-[4/3] md:aspect-[16/9] overflow-hidden rounded-3xl glass flex flex-col items-center justify-center gap-3 text-center px-6">
        <span className="text-5xl animate-float-slow">✦</span>
        <p className="font-display text-xl text-ivory">Your gallery awaits its first star</p>
        <p className="text-sm text-mist max-w-sm">
          Add a photo below — your first photo becomes your main one in discovery.
        </p>
      </div>
    );
  }

  return (
    <div className="relative aspect-[4/3] md:aspect-[16/9] overflow-hidden rounded-3xl border border-white/10 bg-coal/60">
      <AnimatePresence mode="wait" initial={false}>
        <motion.img
          key={photos[idx]}
          src={photos[idx]}
          alt={`${name}'s photo ${idx + 1}`}
          className="absolute inset-0 h-full w-full object-cover"
          decoding="async"
          initial={{ opacity: 0, scale: 1.04 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.99 }}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
        />
      </AnimatePresence>
      <div className="absolute inset-0 bg-gradient-to-t from-midnight/70 via-transparent to-midnight/30 pointer-events-none" />
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2">
        {photos.map((p, i) => (
          <button
            key={p}
            type="button"
            aria-label={`Show photo ${i + 1}`}
            onClick={() => setIdx(i)}
            className={`h-1.5 rounded-full transition-all duration-500 ${
              i === idx
                ? "w-8 bg-gradient-to-r from-rosegold to-champagne"
                : "w-1.5 bg-white/40 hover:bg-white/70"
            }`}
          />
        ))}
      </div>
      {photos.length > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous photo"
            onClick={() => setIdx((i) => (i - 1 + photos.length) % photos.length)}
            className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 rounded-full glass-strong min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center text-ivory hover:text-rosegold transition-colors touch-manipulation"
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="Next photo"
            onClick={() => setIdx((i) => (i + 1) % photos.length)}
            className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 rounded-full glass-strong min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center text-ivory hover:text-rosegold transition-colors touch-manipulation"
          >
            ›
          </button>
        </>
      )}
      <span className="absolute top-4 right-4 rounded-full glass-strong px-3 py-1 text-xs text-champagne">
        {idx + 1} / {photos.length}
      </span>
    </div>
  );
}

function SectionTitle({ kicker, title, sub }: { kicker: string; title: string; sub?: string }) {
  return (
    <div className="mb-6">
      <p className="text-[0.7rem] uppercase tracking-[0.3em] text-rosegold">{kicker}</p>
      <h2 className="font-display text-2xl text-ivory mt-1">{title}</h2>
      {sub && <p className="text-sm text-mist mt-1.5">{sub}</p>}
    </div>
  );
}

export default function Profile() {
  const { user: member, refresh, logout, pendingProfileId, mode, isAdmin } = useAuth();
  const pending = Boolean(pendingProfileId);
  const [draft, setDraft] = useState<typeof member>(() =>
    mode === "demo" && pendingProfileId ? demoUser(pendingProfileId) ?? null : null,
  );
  const [draftError, setDraftError] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  useEffect(() => {
    if (!pendingProfileId || mode === "demo") return;
    // Display only. No profile, member session or permissions are granted by metadata.
    let active = true;
    void getSupabase()?.auth.getSession().then(({ data }) => {
      const u = data.session?.user;
      if (!active) return;
      if (!u || u.id !== pendingProfileId) {
        setDraftError(true);
        void refresh();
        return;
      }
      const m = u.user_metadata ?? {};
      const name = String(m.full_name || m.name || "Member").trim().split(/\s+/);
      setDraft(mapProfile({
        id: u.id, first_name: m.first_name || m.given_name || name[0],
        last_name: m.last_name || m.family_name || name.slice(1).join(" "),
        age: Number(m.age) || 0, city: m.city, created_at: u.created_at,
        gender: m.gender, interested_in: m.interested_in, photos: [],
      }));
    }).catch(() => { if (active) setDraftError(true); });
    return () => { active = false; };
  }, [pendingProfileId, mode, refresh]);
  const user = pending ? draft : member;
  const { toast } = useToast();
  const db = useBackend();
  const tick = useDbRefresh(...(pending ? [] : ["profiles", "subscriptions", "payments"] as const));
  const { data: activeSub } = useAsync(
    async (b): Promise<Subscription | undefined> =>
      !pending && user ? b.activeSubscription(user.id) : undefined,
    [user, tick],
    undefined as Subscription | undefined,
  );

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [age, setAge] = useState(25);
  const [city, setCity] = useState(CITIES[0]);
  const [bio, setBio] = useState("");
  const [relationshipIntent, setRelationshipIntent] = useState("");
  const [gender, setGender] = useState<Gender>("woman");
  const [interestedIn, setInterestedIn] = useState<InterestedIn>("everyone");
  const [interests, setInterests] = useState<string[]>([]);
  const [hobbies, setHobbies] = useState<string[]>([]);
  const [lifestyle, setLifestyle] = useState<string[]>([]);
  const [online, setOnline] = useState(true);
  const [saving, setSaving] = useState(false);

  // Sync form when the user record changes (e.g. after save).
  useEffect(() => {
    if (!user) return;
    setFirstName(user.firstName);
    setLastName(user.lastName ?? "");
    setAge(user.age);
    setCity(sanitizeRealLocation(user.city));
    setBio(user.bio);
    setRelationshipIntent(user.relationshipIntent);
    setGender(user.gender);
    setInterestedIn(user.interestedIn);
    setInterests(user.interests);
    setHobbies(user.hobbies);
    setLifestyle(user.lifestyle);
    setOnline(user.online);
  }, [user]);

  if (!user && draftError) return (
    <div role="alert" className="p-6 text-center">
      <p>We couldn’t load your profile.</p>
      <button type="button" className="min-h-[44px] underline" onClick={() => window.location.reload()}>Try again</button>
      <button type="button" className="ml-4 min-h-[44px]" onClick={() => void logout()}>Sign out</button>
    </div>
  );
  if (!user) return pending ? <p className="p-6 text-center" role="status">Loading profile…</p> : null;

  const displayName = [firstName || user.firstName, lastName].filter(Boolean).join(" ");

  const liveCompleteness = profileCompleteness({
    bio,
    relationshipIntent,
    city,
    interests,
    photos: user.photos ?? [],
  });

  const saveHobbies = async (nextHobbies: string[]) => {
    const updated = await db.updateUser(user.id, { hobbies: nextHobbies });
    if (!updated) {
      throw new Error("Could not save your hobbies. Please try again.");
    }
    setHobbies(nextHobbies);
    await refresh();
    toast("Hobbies saved.");
  };

  const save = async () => {
    if (pending) return;
    const errs = validateBasicIdentity(firstName, Number(age));
    if (errs.firstName || errs.age) {
      toast(errs.firstName || errs.age || "Please check your profile details.", "rose");
      return;
    }
    if (!sanitizeRealLocation(city)) {
      toast("Please select a valid city or town.", "rose");
      return;
    }
    setSaving(true);
    try {
      await db.updateUser(user.id, {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        age: Number(age),
        city: sanitizeRealLocation(city),
        bio: bio.trim(),
        relationshipIntent,
        gender,
        interestedIn,
        interests,
        hobbies,
        lifestyle,
        online,
      });
      // Sync match_preferences.interested_in so Discover query-level gender filtering reflects changes immediately
      try {
        const existingPrefs = await db.getPrefs(user.id);
        if (existingPrefs.interestedIn !== interestedIn) {
          await db.savePrefs(user.id, { ...existingPrefs, interestedIn });
        }
      } catch {
        /* non-blocking preference sync */
      }
      await refresh();
      toast("Profile saved.");
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't save your profile.",
        "rose",
      );
    } finally {
      setSaving(false);
    }
  };

  const myTier = resolveMembershipTier(user, {
    subscription: activeSub ?? undefined,
  });

  return (
    <div className={`relative max-w-4xl mx-auto sm:px-4 py-2 sm:py-6 overflow-x-clip ${pending ? "px-4" : "px-0"}`}>
      {pending && (
        <div className="relative z-10 flex items-center justify-between mb-4">
          <h1 className="font-display text-2xl text-ivory">My profile</h1>
          <button type="button" disabled={photoBusy} className="text-sm text-mist min-h-[44px]" onClick={() => void logout()}>Sign out</button>
        </div>
      )}
      {/* dreamy ambience */}
      <div className="pointer-events-none absolute -top-24 -left-24 h-96 w-96 rounded-full bg-burgundy/30 blur-[120px] animate-aura-shift" />
      <div className="pointer-events-none absolute top-1/3 -right-32 h-80 w-80 rounded-full bg-rosegold/10 blur-[120px]" />
      {[12, 38, 64, 82].map((left, i) => (
        <span
          key={i}
          aria-hidden
          className="pointer-events-none absolute top-10 text-champagne/30 animate-twinkle"
          style={{ left: `${left}%`, animationDelay: `${i * 0.8}s`, fontSize: `${10 + i * 3}px` }}
        >
          ✦
        </span>
      ))}

      {/* membership profile hero card */}
      <Reveal>
        <MembershipProfileHeroCard
          user={user}
          subscription={activeSub}
          avatarName={firstName || user.firstName}
          displayName={displayName}
          age={pending ? user.age : age}
          awaitingPhotos={pending}
          completeness={liveCompleteness}
          className="mb-8"
          accentBar={<TierAccentBar tier={myTier} />}
          badge={
            <PlanBadge
              plan={user.plan}
              planExpiresAt={user.planExpiresAt}
              subscription={activeSub ?? undefined}
              size="md"
            />
          }
          nameContent={
            <>
              <span>{displayName}</span>
              <SelectMugKeychain
                userId={user.id}
                activeTierKey={myTier.key}
                activationKey={activeSub?.paymentId ?? activeSub?.id ?? user.planExpiresAt ?? null}
              />
            </>
          }
        />
      </Reveal>

      {/* photo showcase + manager */}
      {!pending && <Reveal delay={0.05}>
        <section className="mb-8">
          <PhotoShowcase photos={user.photos} name={displayName} />
        </section>
      </Reveal>}

      <Reveal delay={0.08}>
        <div className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8 relative overflow-hidden">
          <div className="absolute -bottom-20 -left-20 h-56 w-56 rounded-full bg-burgundy/25 blur-[90px]" />
          <div className="relative">
            {pendingProfileId
              ? <RequiredProfilePhotos userId={pendingProfileId} onSaving={setPhotoBusy} />
              : <PhotoManager />}
          </div>
        </div>
      </Reveal>

      <div inert={pending} className={pending ? "opacity-60" : undefined}>
      {/* about */}
      <Reveal>
        <section className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8 relative overflow-hidden">
          <div className="absolute -top-16 -right-16 h-48 w-48 rounded-full bg-champagne/10 blur-[80px]" />
          <div className="relative">
            <SectionTitle
              kicker="About you"
              title="Write your story"
              sub="A few honest lines — what a great first evening looks like, what you're into."
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <Field label="First name">
                <input className={inputCls} value={firstName} onChange={(e) => setFirstName(e.target.value)} maxLength={40} />
              </Field>
              <Field label="Last name">
                <input
                  className={inputCls}
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  maxLength={40}
                  placeholder="Optional"
                />
              </Field>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mt-5">
              <Field label="Age (18+)">
                <input
                  type="number"
                  className={inputCls}
                  value={age}
                  min={18}
                  max={100}
                  onChange={(e) => setAge(Number(e.target.value))}
                />
              </Field>
              <Field label="City">
                <IndiaLocationPicker
                  value={city}
                  onChange={(nextCity) => setCity(nextCity)}
                />
              </Field>
            </div>
            <Field label="Bio" hint="A few honest lines about you — what a great first date looks like, what you're into.">
              <textarea
                className={`${inputCls} min-h-[110px] resize-y`}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={500}
                placeholder="Tell your story…"
              />
            </Field>
          </div>
        </section>
      </Reveal>

      {/* matching preferences */}
      <Reveal>
        <section className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8 relative overflow-hidden">
          <div className="absolute -bottom-16 -right-16 h-48 w-48 rounded-full bg-rosegold/10 blur-[80px]" />
          <div className="relative">
            <SectionTitle
              kicker="Matching preferences"
              title="Who you're hoping to meet"
              sub="These shape your discovery deck and compatibility."
            />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <Field label="I identify as">
                <select className={inputCls} value={gender} onChange={(e) => setGender(e.target.value as Gender)}>
                  {GENDERS.map((g) => (
                    <option key={g.id} value={g.id}>{g.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Interested in">
                <select className={inputCls} value={interestedIn} onChange={(e) => setInterestedIn(e.target.value as InterestedIn)}>
                  {INTERESTED_OPTIONS.map((g) => (
                    <option key={g.id} value={g.id}>{g.label}</option>
                  ))}
                </select>
              </Field>
              <RelationshipIntentionsDropdown
                label="Relationship intentions"
                value={relationshipIntent}
                onChange={setRelationshipIntent}
              />
            </div>
          </div>
        </section>
      </Reveal>

      {/* interests, hobbies, lifestyle */}
      <Reveal>
        <section className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8 relative overflow-hidden">
          <div className="absolute top-0 left-1/3 h-40 w-40 rounded-full bg-celestial/10 blur-[80px]" />
          <div className="relative space-y-8">
            <SectionTitle
              kicker="Your world"
              title="Interests, hobbies & lifestyle"
              sub="Interests power your compatibility scores — the rest helps our curators seat you well."
            />
            <Field label={`Interests (${interests.length})`} hint="Search 400+ curated interests across categories or add your own. Optional — powers compatibility.">
              <CatalogTagPicker
                categories={INTEREST_CATEGORIES}
                selected={interests}
                onChange={setInterests}
                tone="gold"
                searchPlaceholder="Search 400+ interests or categories (e.g. Chai, Bollywood, Trekking, Yoga)…"
                customPlaceholder="Or add your own interest…"
                emptySelectedText="None yet — optional, search or browse categories below."
              />
            </Field>

            <div className="hairline" />

            <div className="block">
              <span className="text-[0.72rem] uppercase tracking-[0.2em] text-mist">
                Hobbies{hobbies.length > 0 ? ` (${hobbies.length}/5)` : ""}
              </span>
              <div className="mt-2">
                <HobbiesPicker value={hobbies} onSave={saveHobbies} />
              </div>
              <span className="block mt-1.5 text-xs text-mist/80">
                Choose 3 to 5 hobbies you genuinely enjoy — displayed in your chosen order.
              </span>
            </div>

            <div className="hairline" />

            <Field label={`Lifestyle (${lifestyle.length})`} hint="Optional — choose from 200+ lifestyle options across 34 categories, or add your own.">
              <CatalogTagPicker
                categories={LIFESTYLE_CATEGORIES}
                selected={lifestyle}
                onChange={setLifestyle}
                tone="rose"
                searchPlaceholder="Search lifestyle options (e.g. Early riser, Vegetarian, Non-smoker, Dog lover)…"
                customPlaceholder="Or add a custom lifestyle note…"
                emptySelectedText="None added — optional, share whatever feels right."
              />
            </Field>
          </div>
        </section>
      </Reveal>

      {/* privacy */}
      <Reveal>
        <section className="glass rounded-[2rem] p-5 sm:p-6 md:p-8 mb-8">
          <SectionTitle
            kicker="Privacy"
            title="Your presence"
            sub="Control how visible you are while you're here."
          />
          <label className="flex items-center justify-between gap-4 glass rounded-2xl px-4 sm:px-5 py-4 cursor-pointer card-hover">
            <div className="min-w-0 flex-1">
              <p className="text-ivory font-medium">Show me as online</p>
              <p className="text-xs text-mist mt-0.5">Matches can see when you're around to chat.</p>
            </div>
            <input
              type="checkbox"
              checked={online}
              onChange={(e) => setOnline(e.target.checked)}
              className="h-5 w-5 accent-[#FF3D9A] shrink-0"
            />
          </label>
        </section>
      </Reveal>

      </div>
      {!pending && <>
      {/* save */}
      <Reveal>
        <div className="flex justify-end mb-10">
          <motion.button
            onClick={save}
            disabled={saving}
            whileTap={{ scale: 0.97 }}
            className="btn-gold rounded-full px-10 py-3.5 min-h-[44px] w-full sm:w-auto font-medium disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save profile"}
          </motion.button>
        </div>
      </Reveal>

      {/* account controls */}
      <Reveal>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
          <Link to="/settings" className="glass rounded-3xl p-6 card-hover block relative overflow-hidden">
            <div className="absolute -top-10 -right-10 h-32 w-32 rounded-full bg-rosegold/10 blur-[60px]" />
            <p className="text-[0.7rem] uppercase tracking-[0.25em] text-rosegold mb-2">Account</p>
            <p className="font-display text-xl text-ivory">Settings & data</p>
            <p className="text-sm text-mist mt-1">Notifications and sign-out.</p>
          </Link>
          <Link to="/settings/privacy" className="glass rounded-3xl p-6 card-hover block relative overflow-hidden">
            <div className="absolute -top-10 -right-10 h-32 w-32 rounded-full bg-champagne/10 blur-[60px]" />
            <p className="text-[0.7rem] uppercase tracking-[0.25em] text-champagne mb-2">Privacy</p>
            <p className="font-display text-xl text-ivory">How you're seen</p>
            <p className="text-sm text-mist mt-1">Blocking, visibility, and who can find you.</p>
          </Link>
        </div>
      </Reveal>
      </>}
      {!isAdmin && <DeleteAccount key={user.id} userId={user.id} disabled={photoBusy || saving} />}
    </div>
  );
}
