import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { useAuth } from "../../context/AuthContext";
import { useBackend } from "../../lib/data";
import { CITIES } from "../../data/seed";
import { INTEREST_CATEGORIES } from "../../data/interests";
import { LIFESTYLE_CATEGORIES } from "../../data/lifestyle";
import { relationshipGoalOptionsWithLegacy } from "../../data/relationshipGoals";
import { CatalogTagPicker } from "../../components/CatalogTagPicker";
import { HobbiesPicker } from "../../components/HobbiesPicker";
import { IndiaLocationPicker } from "../../components/IndiaLocationPicker";
import {
  Avatar,
  Badge,
  Field,
  Logo,
  inputCls,
  useToast,
} from "../../components/ui";
import PhotoManager from "../../components/PhotoManager";
import { MembershipTierBadge, TierAccentBar } from "../../components/MembershipTierBadge";
import { resolveMembershipTier } from "../../lib/membershipTier";
import { profileCompleteness } from "../../lib/supabase/mappers";
import {
  GENDERS,
  INTERESTED_OPTIONS,
  determineInitialOnboardingStep,
  isProfileSetupComplete,
  validateBasicIdentity,
  type BasicIdentityErrors,
} from "../../lib/profileFields";
import { sanitizeRealLocation } from "../../data/worldLocations";
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  splitE164Phone,
  validatePhoneNumber,
} from "../../lib/phone";
import type { Gender, InterestedIn, UserProfile } from "../../lib/types";

const STEPS = [
  { id: 1, title: "Identity", kicker: "Step 1 of 6" },
  { id: 2, title: "Your Story", kicker: "Step 2 of 6" },
  { id: 3, title: "Intentions", kicker: "Step 3 of 6" },
  { id: 4, title: "Interests", kicker: "Step 4 of 6" },
  { id: 5, title: "Photos", kicker: "Step 5 of 6" },
  { id: 6, title: "Review", kicker: "Step 6 of 6" },
] as const;

export default function Onboarding() {
  const { user, refresh } = useAuth();
  const db = useBackend();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { toast } = useToast();
  const prefersReducedMotion = useReducedMotion();

  const isResumeMode = searchParams.get("resume") === "1" || searchParams.has("step");
  const requestedStepParam = Number(searchParams.get("step"));
  const hasValidRequestedStep =
    Number.isInteger(requestedStepParam) && requestedStepParam >= 1 && requestedStepParam <= 6;

  const [step, setStep] = useState(1);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [phoneDigits, setPhoneDigits] = useState("");
  const [age, setAge] = useState(25);
  const [gender, setGender] = useState<Gender>("woman");
  const [city, setCity] = useState(CITIES[0]);
  const [bio, setBio] = useState("");
  const [interestedIn, setInterestedIn] = useState<InterestedIn>("everyone");
  const [relationshipIntent, setRelationshipIntent] = useState("");
  const [interests, setInterests] = useState<string[]>([]);
  const [hobbies, setHobbies] = useState<string[]>([]);
  const [lifestyle, setLifestyle] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<BasicIdentityErrors>({});
  const [error, setError] = useState("");
  const [offlineError, setOfflineError] = useState(false);

  const hydratedUserIdRef = useRef<string | null>(null);
  const savingRef = useRef(false);

  // Completed members bypass onboarding unless they intentionally came to resume/review
  useEffect(() => {
    if (!user) return;
    if (!isResumeMode && isProfileSetupComplete(user)) {
      navigate("/app", { replace: true });
    }
  }, [user, isResumeMode, navigate]);

  // Hydrate form fields once per authenticated member without overwriting local edits
  useEffect(() => {
    if (!user) return;
    if (hydratedUserIdRef.current === user.id) return;
    hydratedUserIdRef.current = user.id;

    setFirstName(user.firstName || "");
    setLastName(user.lastName || "");
    const split = splitE164Phone(user.phone);
    setCountryCode(split.countryCode);
    setPhoneDigits(split.nationalNumber);
    setAge(user.age >= 18 ? user.age : 18);
    setGender(user.gender || "woman");
    setCity(sanitizeRealLocation(user.city) || CITIES[0]);
    setBio(user.bio || "");
    setInterestedIn(user.interestedIn || "everyone");
    setRelationshipIntent(user.relationshipIntent || "");
    setInterests(user.interests ?? []);
    setHobbies(user.hobbies ?? []);
    setLifestyle(user.lifestyle ?? []);

    if (hasValidRequestedStep) {
      setStep(requestedStepParam);
    } else {
      setStep(determineInitialOnboardingStep(user));
    }
  }, [user, hasValidRequestedStep, requestedStepParam]);

  const currentCompleteness = useMemo(
    () =>
      profileCompleteness({
        bio,
        relationshipIntent,
        city,
        interests,
        photos: user?.photos ?? [],
      }),
    [bio, relationshipIntent, city, interests, user?.photos],
  );

  const relationshipGoalOptions = useMemo(
    () => relationshipGoalOptionsWithLegacy(relationshipIntent),
    [relationshipIntent],
  );

  if (!user) return null;

  const saveHobbies = async (nextHobbies: string[]) => {
    const updated = await db.updateUser(user.id, { hobbies: nextHobbies });
    if (!updated) {
      throw new Error("Could not save your hobbies. Please try again.");
    }
    setHobbies(nextHobbies);
    await refresh();
    toast("Hobbies saved.");
  };

  const buildPatchForStep = (currentStep: number): Partial<UserProfile> | null => {
    if (currentStep === 1) {
      let phoneVal = "";
      if (phoneDigits.trim()) {
        const res = validatePhoneNumber(countryCode, phoneDigits);
        if (res.ok) phoneVal = res.e164;
      }
      return {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: phoneVal,
        age: Number(age),
        gender,
        city: sanitizeRealLocation(city) || CITIES[0],
      };
    }
    if (currentStep === 2) {
      return {
        bio: bio.trim(),
      };
    }
    if (currentStep === 3) {
      return {
        interestedIn,
        relationshipIntent,
      };
    }
    if (currentStep === 4) {
      return {
        interests,
        hobbies,
        lifestyle,
      };
    }
    // Step 5 (photos) persists immediately via PhotoManager; Step 6 is review.
    return null;
  };

  const validateCurrentStep = (currentStep: number): boolean => {
    setError("");
    setFieldErrors({});
    if (currentStep === 1) {
      const errs = validateBasicIdentity(firstName, Number(age));
      if (errs.firstName || errs.age) {
        setFieldErrors(errs);
        setError(errs.firstName || errs.age || "Please check your details.");
        return false;
      }
      if (phoneDigits.trim()) {
        const phoneCheck = validatePhoneNumber(countryCode, phoneDigits);
        if (!phoneCheck.ok) {
          setError(phoneCheck.error);
          return false;
        }
      }
    }
    return true;
  };

  const saveStepProgress = async (nextStep?: number) => {
    if (savingRef.current || saving) return;
    if (!validateCurrentStep(step)) return;

    const patch = buildPatchForStep(step);
    if (!patch) {
      if (nextStep !== undefined) {
        setStep(nextStep);
      }
      return;
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setOfflineError(true);
      setError("You appear to be offline. Your answers are preserved here — reconnect and tap Retry.");
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setOfflineError(false);
    setError("");
    try {
      const updated = await db.updateUser(user.id, patch);
      if (!updated) {
        throw new Error("Could not verify your saved profile update. Please try again.");
      }
      if (patch.interestedIn) {
        try {
          const existingPrefs = await db.getPrefs(user.id);
          if (existingPrefs.interestedIn !== patch.interestedIn) {
            await db.savePrefs(user.id, { ...existingPrefs, interestedIn: patch.interestedIn });
          }
        } catch {
          /* non-blocking preference sync */
        }
      }
      await refresh();
      if (nextStep !== undefined) {
        setStep(nextStep);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Couldn't save progress. Please retry.";
      setError(msg);
      toast("Couldn't save step progress", "rose");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleNext = async () => {
    if (step < 6) {
      await saveStepProgress(step + 1);
    } else {
      toast(
        currentCompleteness >= 100
          ? "Your Datevra constellation is complete."
          : "Progress saved — you can finish remaining details anytime in Profile.",
        "gold",
      );
      navigate("/discover", { replace: true });
    }
  };

  const handleBack = () => {
    if (step > 1 && !saving) {
      setStep(step - 1);
      setError("");
      setFieldErrors({});
      setOfflineError(false);
    }
  };

  return (
    <div className="min-h-screen bg-midnight text-ivory flex flex-col relative overflow-x-clip">
      {/* Ambient luxury glows */}
      <div className="pointer-events-none absolute -top-40 -left-40 h-[32rem] w-[32rem] rounded-full bg-burgundy/30 blur-[140px]" />
      <div className="pointer-events-none absolute top-1/2 -right-40 h-[30rem] w-[30rem] rounded-full bg-rosegold/15 blur-[140px]" />

      {/* Header bar */}
      <header className="relative z-10 border-b hairline glass-strong px-4 sm:px-6 py-3.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            to="/app"
            aria-label="Datevra home"
            className="min-h-[44px] flex items-center"
          >
            <Logo size={30} />
          </Link>
          <div className="hidden sm:block h-5 w-px bg-white/10" />
          <div className="hidden sm:flex items-center gap-2 text-xs text-mist">
            <span>{STEPS[step - 1].kicker}</span>
            <span>·</span>
            <span className="text-champagne font-medium">{STEPS[step - 1].title}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-4 shrink-0">
          <div className="flex items-center gap-2">
            <div className="hidden md:flex flex-col text-right text-xs">
              <span className="text-ivory font-medium">{currentCompleteness}%</span>
              <span className="text-[0.68rem] text-mist">profile strength</span>
            </div>
            <div
              className="w-16 sm:w-24 h-2 rounded-full bg-white/10 overflow-hidden"
              role="progressbar"
              aria-label="Onboarding step progress"
              aria-valuenow={step}
              aria-valuemin={1}
              aria-valuemax={6}
            >
              <motion.div
                className="h-full bg-gradient-to-r from-rosegold via-champagne to-rosegold"
                animate={{ width: `${(step / 6) * 100}%` }}
                transition={{ duration: prefersReducedMotion ? 0 : 0.35, ease: "easeOut" }}
              />
            </div>
          </div>
          <Link
            to="/app"
            className="text-xs text-mist hover:text-ivory transition-colors px-3 min-h-[44px] flex items-center rounded-full border border-white/10 touch-manipulation whitespace-nowrap"
          >
            Skip to App →
          </Link>
        </div>
      </header>

      {/* Main wizard content */}
      <main className="flex-1 flex items-center justify-center px-4 py-6 sm:py-8 relative z-10">
        <div className="w-full max-w-2xl">
          <div className="flex sm:hidden items-center justify-between text-xs text-mist mb-3 px-1">
            <span>{STEPS[step - 1].kicker}</span>
            <span className="text-champagne font-medium">{STEPS[step - 1].title} · {currentCompleteness}%</span>
          </div>

          <AnimatePresence mode="wait">
            <motion.div
              key={step}
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -16 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.28 }}
              className="glass-strong rounded-[2rem] p-5 sm:p-10 border hairline relative overflow-hidden"
            >
              {/* Step 1: Basic Identity */}
              {step === 1 && (
                <div className="space-y-6">
                  <div>
                    <p className="text-[0.7rem] uppercase tracking-[0.28em] text-rosegold">Step 1</p>
                    <h1 className="font-display text-3xl text-ivory mt-1">First impressions</h1>
                    <p className="text-sm text-mist mt-1">Let&apos;s start with the basics of who you are.</p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <Field label="First name" hint="What should matches call you?">
                      <input
                        className={inputCls}
                        value={firstName}
                        onChange={(e) => {
                          setFirstName(e.target.value);
                          if (fieldErrors.firstName) setFieldErrors((fe) => ({ ...fe, firstName: undefined }));
                        }}
                        placeholder="Aarav"
                        maxLength={40}
                        autoComplete="given-name"
                        aria-invalid={Boolean(fieldErrors.firstName)}
                        aria-describedby={fieldErrors.firstName ? "ob-err-firstName" : undefined}
                      />
                      {fieldErrors.firstName && (
                        <p id="ob-err-firstName" className="mt-1.5 text-xs text-rosegold" role="alert">
                          {fieldErrors.firstName}
                        </p>
                      )}
                    </Field>
                    <Field label="Last name" hint="Optional — helps personalize your account">
                      <input
                        className={inputCls}
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        placeholder="Sharma"
                        maxLength={40}
                        autoComplete="family-name"
                      />
                    </Field>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <Field label="Age" hint="Must be 18 or older">
                      <input
                        type="number"
                        min={18}
                        max={100}
                        className={inputCls}
                        value={age}
                        onChange={(e) => {
                          setAge(Number(e.target.value));
                          if (fieldErrors.age) setFieldErrors((fe) => ({ ...fe, age: undefined }));
                        }}
                        placeholder="25"
                        aria-invalid={Boolean(fieldErrors.age)}
                        aria-describedby={fieldErrors.age ? "ob-err-age" : undefined}
                      />
                      {fieldErrors.age && (
                        <p id="ob-err-age" className="mt-1.5 text-xs text-rosegold" role="alert">
                          {fieldErrors.age}
                        </p>
                      )}
                    </Field>
                    <Field label="Phone number" hint="Private — kept for security & bookings">
                      <div className="grid grid-cols-[105px_1fr] gap-2">
                        <select
                          aria-label="Country dial code"
                          className={inputCls}
                          value={countryCode}
                          onChange={(e) => setCountryCode(e.target.value)}
                        >
                          {COUNTRY_CODES.map((c) => (
                            <option key={c.code} value={c.code} className="bg-onyx text-ivory">
                              {c.iso} {c.code}
                            </option>
                          ))}
                        </select>
                        <input
                          className={inputCls}
                          type="tel"
                          inputMode="numeric"
                          value={phoneDigits}
                          onChange={(e) => setPhoneDigits(e.target.value.replace(/[^\d\s-]/g, "").slice(0, 15))}
                          placeholder="98765 43210"
                          autoComplete="tel-national"
                        />
                      </div>
                    </Field>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <Field label="I identify as">
                      <select
                        className={inputCls}
                        value={gender}
                        onChange={(e) => setGender(e.target.value as Gender)}
                      >
                        {GENDERS.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="City">
                      <IndiaLocationPicker
                        value={city}
                        onChange={(nextCity) => setCity(nextCity)}
                      />
                    </Field>
                  </div>
                </div>
              )}

              {/* Step 2: About You (Bio only — public.profiles has no headline column) */}
              {step === 2 && (
                <div className="space-y-6">
                  <div>
                    <p className="text-[0.7rem] uppercase tracking-[0.28em] text-rosegold">Step 2</p>
                    <h1 className="font-display text-3xl text-ivory mt-1">Write your introduction</h1>
                    <p className="text-sm text-mist mt-1">
                      Optional — share what makes you tick, what you enjoy, and what a memorable evening looks like.
                    </p>
                  </div>

                  <Field label="Bio" hint={`${500 - bio.length} characters left`}>
                    <textarea
                      rows={5}
                      className={`${inputCls} resize-none`}
                      value={bio}
                      maxLength={500}
                      onChange={(e) => setBio(e.target.value.slice(0, 500))}
                      placeholder="e.g. Architect by day, vinyl enthusiast by night. I appreciate quiet coffee corners, art galleries, and authentic conversation..."
                    />
                  </Field>
                </div>
              )}

              {/* Step 3: Dating Intention */}
              {step === 3 && (
                <div className="space-y-6">
                  <div>
                    <p className="text-[0.7rem] uppercase tracking-[0.28em] text-rosegold">Step 3</p>
                    <h1 className="font-display text-3xl text-ivory mt-1">Your intentions</h1>
                    <p className="text-sm text-mist mt-1">
                      Clarity creates better chemistry. What kind of connection are you seeking?
                    </p>
                  </div>

                  <Field label="I am interested in meeting">
                    <div className="grid grid-cols-1 min-[340px]:grid-cols-3 gap-2.5 sm:gap-3">
                      {INTERESTED_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setInterestedIn(opt.id)}
                          aria-pressed={interestedIn === opt.id}
                          className={`min-h-[44px] py-3 px-2 sm:px-4 rounded-xl border text-xs sm:text-sm font-medium transition-all ${
                            interestedIn === opt.id
                              ? "border-champagne bg-champagne/15 text-champagne shadow-sm"
                              : "border-white/10 bg-white/5 text-ivory hover:border-white/20"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </Field>

                  <Field label="Relationship intent (optional)">
                    <div className="space-y-2">
                      {relationshipGoalOptions.map((intent) => {
                        const selected = relationshipIntent === intent;
                        return (
                          <button
                            key={intent}
                            type="button"
                            onClick={() => setRelationshipIntent(selected ? "" : intent)}
                            aria-pressed={selected}
                            className={`w-full text-left min-h-[44px] py-3 px-4 rounded-xl border text-sm transition-all flex items-center justify-between ${
                              selected
                                ? "border-champagne bg-champagne/15 text-champagne"
                                : "border-white/10 bg-white/5 text-ivory hover:border-white/20"
                            }`}
                          >
                            <span>{intent}</span>
                            {selected && <span aria-hidden>✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  </Field>
                </div>
              )}

              {/* Step 4: Interests, Hobbies & Lifestyle */}
              {step === 4 && (
                <div className="space-y-6">
                  <div>
                    <p className="text-[0.7rem] uppercase tracking-[0.28em] text-rosegold">Step 4</p>
                    <h1 className="font-display text-3xl text-ivory mt-1">Passions & lifestyle</h1>
                    <p className="text-sm text-mist mt-1">
                      Optional — select interests to power your compatibility score with other members.
                    </p>
                  </div>

                  <Field
                    label={`Interests (${interests.length})`}
                    hint="Optional — search 400+ curated interests across categories or add your own."
                  >
                    <CatalogTagPicker
                      categories={INTEREST_CATEGORIES}
                      selected={interests}
                      onChange={setInterests}
                      tone="gold"
                      searchPlaceholder="Search 400+ interests or categories (e.g. Chai, Bollywood, Trekking, Yoga)…"
                      customPlaceholder="Add custom interest (e.g. Scuba diving)…"
                      emptySelectedText="No interests selected yet — optional, pick any below."
                    />
                  </Field>

                  <div className="hairline" />

                  <div className="block">
                    <span className="text-[0.72rem] uppercase tracking-[0.2em] text-mist">
                      Hobbies{hobbies.length > 0 ? ` (${hobbies.length}/5)` : ""} (optional)
                    </span>
                    <div className="mt-2">
                      <HobbiesPicker value={hobbies} onSave={saveHobbies} />
                    </div>
                    <span className="block mt-1.5 text-xs text-mist/80">
                      Choose 3 to 5 hobbies you genuinely enjoy — displayed in your chosen order.
                    </span>
                  </div>

                  <div className="hairline" />

                  <Field
                    label={`Lifestyle (${lifestyle.length})`}
                    hint="Optional — pick from 200+ options across 34 categories, or add your own."
                  >
                    <CatalogTagPicker
                      categories={LIFESTYLE_CATEGORIES}
                      selected={lifestyle}
                      onChange={setLifestyle}
                      tone="rose"
                      searchPlaceholder="Search lifestyle options (e.g. Early riser, Vegetarian, Non-smoker)…"
                      customPlaceholder="Add a custom lifestyle note…"
                      emptySelectedText="None selected yet — optional, share whatever feels right."
                    />
                  </Field>
                </div>
              )}

              {/* Step 5: Photos */}
              {step === 5 && (
                <div className="space-y-6">
                  <div>
                    <p className="text-[0.7rem] uppercase tracking-[0.28em] text-rosegold">Step 5</p>
                    <h1 className="font-display text-3xl text-ivory mt-1">Your photo gallery</h1>
                    <p className="text-sm text-mist mt-1">
                      Add clear, warm photos of yourself. Your first photo becomes your discovery card image.
                    </p>
                  </div>

                  <PhotoManager />
                </div>
              )}

              {/* Step 6: Summary & Review */}
              {step === 6 && (
                <div className="space-y-6">
                  <div>
                    <p className="text-[0.7rem] uppercase tracking-[0.28em] text-rosegold">Step 6</p>
                    <h1 className="font-display text-3xl text-ivory mt-1">Review your constellation</h1>
                    <p className="text-sm text-mist mt-1">
                      Here is how your profile appears to eligible members in Discovery ({currentCompleteness}% complete).
                    </p>
                  </div>

                  {/* Discovery Preview Card */}
                  <div
                    data-tier={resolveMembershipTier(user).key}
                    className={`glass glow-border rounded-2xl overflow-hidden border hairline max-w-sm mx-auto relative ${resolveMembershipTier(user).cardAccentClassName}`}
                  >
                    <TierAccentBar tier={resolveMembershipTier(user)} />
                    <div className="relative h-64 bg-coal">
                      {user.photos && user.photos[0] ? (
                        <img
                          src={user.photos[0]}
                          alt={`${firstName || user.firstName}'s primary photo`}
                          className="h-full w-full object-cover"
                          decoding="async"
                        />
                      ) : (
                        <div className="h-full w-full flex items-center justify-center bg-gradient-to-br from-coal via-burgundy-deep to-midnight">
                          <Avatar
                            name={firstName || "You"}
                            size={80}
                            ring
                            ringClassName={resolveMembershipTier(user).avatarRingClassName}
                          />
                        </div>
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-midnight via-transparent to-transparent" />
                      <MembershipTierBadge
                        profile={user}
                        size="xs"
                        variant="overlay"
                        className="absolute top-3 left-3 z-10"
                      />
                      <div className="absolute bottom-3 left-4 right-4">
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className="font-display text-2xl text-ivory break-words">{firstName || user.firstName}, {age}</span>
                          {user.verified && <Badge tone="green">Verified</Badge>}
                        </div>
                        <p className="text-xs text-rosegold">
                          {city}
                        </p>
                      </div>
                    </div>

                    <div className="p-4 space-y-3">
                      {relationshipIntent && (
                        <p className="text-xs text-champagne italic">“{relationshipIntent}”</p>
                      )}
                      {bio && (
                        <p className="text-xs text-ivory-dim leading-relaxed line-clamp-2">{bio}</p>
                      )}
                      {interests.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {interests.slice(0, 4).map((tag) => (
                            <span
                              key={tag}
                              className="rounded-full bg-champagne/10 border border-champagne/30 text-champagne px-2 py-0.5 text-[0.68rem]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="text-center pt-2">
                    <p className="text-xs text-mist">
                      Want to refine anything? Jump directly to any step below.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 mt-3">
                      {STEPS.slice(0, 5).map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setStep(s.id)}
                          className="text-xs text-champagne/90 hover:text-champagne px-3.5 min-h-[38px] rounded-full border border-champagne/25"
                        >
                          Edit {s.title}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Error & retry banner */}
              {error && (
                <div
                  role="alert"
                  className="mt-5 p-3.5 rounded-xl bg-burgundy/30 border border-rosegold/30 text-xs text-rosegold flex items-center justify-between gap-3 flex-wrap"
                >
                  <span className="break-words min-w-0 flex-1">{error}</span>
                  {(offlineError || step <= 4) && (
                    <button
                      type="button"
                      onClick={() => void saveStepProgress(step < 6 ? step + 1 : undefined)}
                      disabled={saving}
                      className="btn-ghost rounded-full px-3.5 py-1.5 text-xs text-ivory shrink-0"
                    >
                      Retry save
                    </button>
                  )}
                </div>
              )}

              {/* Navigation controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 mt-8 pt-6 border-t hairline">
                <button
                  type="button"
                  onClick={handleBack}
                  disabled={step === 1 || saving}
                  className="btn-ghost rounded-full px-5 min-h-[44px] text-xs disabled:opacity-40"
                >
                  ← Back
                </button>

                <button
                  type="button"
                  onClick={() => void handleNext()}
                  disabled={saving}
                  className="btn-gold rounded-full px-6 sm:px-7 min-h-[44px] text-xs font-semibold disabled:opacity-60 flex items-center gap-2"
                >
                  {saving
                    ? "Saving…"
                    : step === 6
                      ? currentCompleteness >= 100
                        ? "Complete & Enter Datevra ✨"
                        : "Enter Discovery →"
                      : "Continue →"}
                </button>
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
    </div>
  );
}
