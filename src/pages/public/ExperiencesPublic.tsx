import { useState, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
  Badge,
  Field,
  Modal,
  PageHero,
  Reveal,
  Skeleton,
  inputCls,
  useToast,
} from "../../components/ui";
import { useBackend, useAsync } from "../../lib/data";
import { useAuth } from "../../context/AuthContext";
import {
  savePendingReservationCheckout,
  type ReservationCheckoutPayload,
} from "../../lib/reservationCheckout";
import type { Cafe, DateExperience } from "../../lib/types";
import { CafePhotoSlider } from "../../components/CafePhotoSlider";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface CafeExperienceConfig {
  cafeId: string;
  displayName: string;
  minBudget: number;
  maxBudget: number;
  experiences: {
    id: string;
    title: string;
    fallbackPrice: number;
  }[];
}

const EXPERIENCES_CONFIG: CafeExperienceConfig[] = [
  {
    cafeId: "c-hot-stag-del",
    displayName: "Café Hot Stag",
    minBudget: 3200,
    maxBudget: 13000,
    experiences: [
      { id: "e-hotstag-premium-date", title: "Premium Date", fallbackPrice: 3200 },
      { id: "e-hotstag-coffee-date", title: "Premium Coffee Date", fallbackPrice: 3200 },
      { id: "e-hotstag-italian", title: "Italian Cuisine Date with Premium Experience", fallbackPrice: 3200 },
    ],
  },
  {
    cafeId: "c-karmala-del",
    displayName: "Karma La Cafe",
    minBudget: 4500,
    maxBudget: 25000,
    experiences: [
      { id: "e-karmala-karaoke", title: "Premium Date with Live Karaoke", fallbackPrice: 4500 },
    ],
  },
];

const PREFERRED_TIME_SLOTS = [
  "12:00 PM",
  "1:30 PM",
  "3:00 PM",
  "4:30 PM",
  "6:00 PM",
  "7:30 PM",
  "8:30 PM",
  "9:30 PM",
];

export default function ExperiencesPublic({ hideHero = false }: { hideHero?: boolean }) {
  const { session, user } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const db = useBackend();

  // Load cafes and experiences (for authoritative DB pricing)
  const { data: allCafes, loading: loadingCafes, error: cafesError } = useAsync(
    (b) => b.listCafes(),
    [db],
    [] as Cafe[],
  );
  const { data: allExperiences } = useAsync(
    (b) => b.listExperiences(),
    [db],
    [] as DateExperience[],
  );

  const experiencePriceMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const exp of allExperiences) {
      if (exp.id && exp.priceFrom > 0) map.set(exp.id, exp.priceFrom);
    }
    return map;
  }, [allExperiences]);

  // Direct automated payment-confirmed reservation modal state
  const [activeCafeConfig, setActiveCafeConfig] = useState<CafeExperienceConfig | null>(null);
  const [selectedCafe, setSelectedCafe] = useState<Cafe | null>(null);
  const [selectedExperience, setSelectedExperience] = useState<string>("");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [preferredTime, setPreferredTime] = useState<string>("7:30 PM");
  const [guestCount, setGuestCount] = useState<number>(2);
  const [contactName, setContactName] = useState<string>("");
  const [contactEmail, setContactEmail] = useState<string>("");
  const [note, setNote] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);

  // Today's date string YYYY-MM-DD for date-picker min
  const todayStr = useMemo(() => {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }, []);

  // Display ONLY the two specified cafés: Café Hot Stag and Karma La Cafe
  const displayedCafes = useMemo(() => {
    return EXPERIENCES_CONFIG.map((cfg) => {
      const cafeRecord = allCafes.find((c) => c.id === cfg.cafeId);
      return {
        cfg,
        cafe: cafeRecord || {
          id: cfg.cafeId,
          name: cfg.displayName,
          city: "Delhi",
          address:
            cfg.cafeId === "c-hot-stag-del"
              ? "1st Floor, Opp. Deer Park, Ayyappa Temple Road, Dilshad Garden, Delhi-110095"
              : "Tsampa House, 5th Floor, Plot Nos. 18 & 19, Gate No. 3, Majnu Ka Tilla, New Aruna Nagar Colony, Delhi-110054",
          description: "",
          image: cfg.cafeId === "c-hot-stag-del" ? "/assets/cafes/hot-stag-1.jpg" : "/assets/cafes/karmala-1.jpg",
          images:
            cfg.cafeId === "c-hot-stag-del"
              ? [
                  "/assets/cafes/hot-stag-1.jpg",
                  "/assets/cafes/hot-stag-2.jpg",
                  "/assets/cafes/hot-stag-3.jpg",
                  "/assets/cafes/hot-stag-4.jpg",
                ]
              : [
                  "/assets/cafes/karmala-1.jpg",
                  "/assets/cafes/karmala-2.jpg",
                  "/assets/cafes/karmala-3.jpg",
                  "/assets/cafes/karmala-4.jpg",
                ],
          priceRange: "₹₹" as const,
          openingHours: "",
          experiences: cfg.experiences.map((e) => e.title),
          bookingInfo: "",
          rating: 0,
          partner: false,
          commissionPct: 0,
          agreementRef: null,
          totalBookings: 0,
          revenue: 0,
          menu: "",
        },
      };
    });
  }, [allCafes]);

  const resolvePrice = (expId: string, cfg?: CafeExperienceConfig | null): number => {
    const live = experiencePriceMap.get(expId);
    if (live && live > 0) return live;
    const found = cfg?.experiences.find((e) => e.id === expId);
    return found?.fallbackPrice ?? cfg?.minBudget ?? 3200;
  };

  const openReservationModal = (cfg: CafeExperienceConfig, cafe: Cafe) => {
    if (!session || !user) {
      navigate("/login");
      return;
    }
    setActiveCafeConfig(cfg);
    setSelectedCafe(cafe);
    setSelectedExperience(cfg.experiences[0]?.id ?? "");
    setSelectedDate(todayStr);
    setPreferredTime("7:30 PM");
    setGuestCount(2);
    setContactName([user.firstName, user.lastName].filter(Boolean).join(" ").trim());
    setContactEmail(user.email || "");
    setNote("");
  };

  const closeModal = () => {
    if (busy) return;
    setActiveCafeConfig(null);
    setSelectedCafe(null);
  };

  // Step 2 → Step 3: Validate reservation details, create server order, and redirect immediately to /reservation-payment
  const handleProceedToPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !activeCafeConfig || !selectedCafe || busy) return;
    if (!selectedDate) {
      toast("Please choose a reservation date", "rose");
      return;
    }
    if (selectedDate < todayStr) {
      toast("Past dates cannot be selected", "rose");
      return;
    }
    const cleanEmail = contactEmail.trim();
    if (!cleanEmail || !EMAIL_RE.test(cleanEmail)) {
      toast("Please enter a valid email address for your booking confirmation.", "rose");
      return;
    }
    const cleanName = contactName.trim() || user.firstName;
    const expObj = activeCafeConfig.experiences.find((item) => item.id === selectedExperience);
    const expTitle = expObj?.title || "Curated Date Experience";
    const venueLabel = `${activeCafeConfig.displayName}, ${selectedCafe.city || "Delhi"}`;
    const structuredNote = [
      `[Venue: ${activeCafeConfig.displayName}]`,
      `[Experience: ${expTitle}]`,
      `[Guests: ${guestCount}]`,
      `[Budget: ₹${activeCafeConfig.minBudget.toLocaleString("en-IN")} – ₹${activeCafeConfig.maxBudget.toLocaleString("en-IN")}]`,
      note.trim() ? `Note: ${note.trim()}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    setBusy(true);
    try {
      const order = await db.createExperienceOrder(user.id, {
        experienceId: selectedExperience,
        slotDate: selectedDate,
        slotTime: preferredTime,
        cafeId: selectedCafe.id,
        venue: venueLabel,
        guestCount,
        contactName: cleanName,
        contactEmail: cleanEmail,
        note: structuredNote,
      });

      const checkoutPayload: ReservationCheckoutPayload = {
        kind: "experience",
        paymentId: order.id,
        orderId: order.razorpayOrderId,
        razorpayKeyId: order.razorpayKeyId,
        amountInr: order.amount,
        currency: "INR",
        title: expTitle,
        venue: activeCafeConfig.displayName,
        city: selectedCafe.city || "Delhi",
        date: selectedDate,
        time: preferredTime,
        participants: guestCount,
        contactName: cleanName,
        contactEmail: cleanEmail,
        note: note.trim() || null,
        returnTo: "/experiences",
      };

      savePendingReservationCheckout(checkoutPayload);
      setActiveCafeConfig(null);
      setSelectedCafe(null);
      navigate("/reservation-payment", { state: checkoutPayload });
    } catch (err) {
      toast(
        err instanceof Error
          ? err.message
          : "Could not initialize reservation payment. Please try again.",
        "rose",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative overflow-x-clip">
      {/* Dreamy ambience background sparkles */}
      <div className="pointer-events-none absolute top-0 right-1/4 h-96 w-96 rounded-full bg-rosegold/10 blur-[130px] animate-aura-shift" />
      {[8, 30, 52, 76, 92].map((left, i) => (
        <span
          key={i}
          aria-hidden
          className="pointer-events-none absolute text-champagne/25 animate-twinkle"
          style={{
            left: `${left}%`,
            top: `${70 + i * 170}px`,
            animationDelay: `${i * 0.7}s`,
            fontSize: `${9 + (i % 3) * 4}px`,
          }}
        >
          ✦
        </span>
      ))}

      {!hideHero && (
        <PageHero
          kicker="Curated experiences"
          title="Dates, arranged like art"
          sub="Select a partner café experience, complete secure payment, and receive instant automated confirmation."
        />
      )}

      <section className="relative max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10 md:py-14">
        {/* ============================================================== */}
        {/* CAFÉ EXPERIENCE CARDS (Café Hot Stag & Karma La Cafe only)      */}
        {/* ============================================================== */}
        {loadingCafes ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-[34rem] rounded-[2rem]" />
            ))}
          </div>
        ) : cafesError ? (
          <p className="text-center text-rosegold">{cafesError}</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8">
            {displayedCafes.map(({ cfg, cafe }, i) => (
              <Reveal key={cfg.cafeId} delay={i * 0.1} className="h-full">
                <motion.article
                  whileHover={{ y: -8 }}
                  transition={{ type: "spring", stiffness: 240, damping: 22 }}
                  className="glass rounded-[2rem] overflow-hidden h-full flex flex-col card-hover relative border border-white/10"
                >
                  {/* Photo Slider */}
                  <div className="relative">
                    <CafePhotoSlider
                      images={cafe.images && cafe.images.length > 0 ? cafe.images : [cafe.image]}
                      cafeName={cfg.displayName}
                      aspectRatioClassName="h-64 sm:h-72"
                      fallbackLetter={cfg.displayName.charAt(0)}
                    />
                    <div className="absolute top-4 left-4 z-20 pointer-events-none">
                      <Badge tone="gold">✦ Curated Venue</Badge>
                    </div>
                    <div className="absolute top-4 right-4 z-20 pointer-events-none">
                      <Badge tone="muted">Delhi</Badge>
                    </div>
                  </div>

                  {/* Card Content */}
                  <div className="p-5 sm:p-7 flex-1 flex flex-col">
                    <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-3">
                      <h3 className="font-display text-2xl md:text-3xl text-ivory">
                        {cfg.displayName}
                      </h3>
                      <div className="sm:text-right shrink-0">
                        <span className="text-[0.65rem] uppercase tracking-widest text-mist block">
                          Starting from
                        </span>
                        <span className="text-sm font-semibold text-champagne whitespace-nowrap">
                          ₹{resolvePrice(cfg.experiences[0]?.id ?? "", cfg).toLocaleString("en-IN")}
                        </span>
                      </div>
                    </div>

                    {/* Full Address */}
                    <p className="text-xs text-champagne/90 mt-2 leading-relaxed break-words font-medium">
                      {cafe.address}
                    </p>

                    {/* Available Experiences for this Cafe */}
                    <div className="mt-6 flex-1">
                      <p className="text-[0.68rem] uppercase tracking-[0.25em] text-rosegold mb-2.5 font-semibold">
                        Available Experiences ({cfg.experiences.length})
                      </p>
                      <div className="space-y-2">
                        {cfg.experiences.map((exp) => (
                          <div
                            key={exp.id}
                            className="flex items-center justify-between gap-2.5 p-3 rounded-xl bg-white/[0.03] border border-white/5 hover:border-white/15 transition-colors"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="text-rosegold text-sm shrink-0">✦</span>
                              <span className="text-sm text-ivory font-medium min-w-0 break-words">
                                {exp.title}
                              </span>
                            </div>
                            <span className="text-xs font-semibold text-champagne whitespace-nowrap shrink-0">
                              ₹{resolvePrice(exp.id, cfg).toLocaleString("en-IN")}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Card Actions */}
                    <div className="mt-7 pt-5 border-t border-white/10 flex flex-col sm:flex-row items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => openReservationModal(cfg, cafe)}
                        className="btn-gold rounded-full px-6 py-3 min-h-[44px] inline-flex items-center justify-center text-sm font-semibold w-full sm:flex-1 touch-manipulation"
                      >
                        Reserve & Pay
                      </button>
                      <Link
                        to={`/cafes/${cfg.cafeId}`}
                        className="btn-ghost rounded-full px-4 py-3 min-h-[44px] inline-flex items-center justify-center text-xs text-mist hover:text-ivory w-full sm:w-auto text-center touch-manipulation"
                      >
                        Café details
                      </Link>
                    </div>
                    <p className="text-[0.7rem] text-mist/75 text-center mt-2.5">
                      Instant automated confirmation &amp; email receipt after verified Razorpay payment — no waiting for approval
                    </p>
                  </div>
                </motion.article>
              </Reveal>
            ))}
          </div>
        )}

        {/* Automated Confirmation Reassurance Section */}
        <Reveal className="mt-16">
          <div className="glass-strong glow-border rounded-[2rem] p-6 sm:p-8 text-center max-w-3xl mx-auto relative overflow-hidden">
            <div className="absolute -top-16 left-1/2 -translate-x-1/2 h-40 w-72 rounded-full bg-rosegold/15 blur-[80px]" />
            <p className="text-[0.7rem] uppercase tracking-[0.3em] text-rosegold relative">
              Instant confirmation
            </p>
            <h3 className="font-display text-2xl text-ivory mt-2 relative">
              How Datevra reservations work
            </h3>
            <p className="mt-3 text-sm text-ivory-dim/85 leading-relaxed relative">
              Choose your preferred experience, date, timing, and guests, then proceed directly to secure payment. As soon as your payment is verified, your reservation is confirmed automatically and your confirmation email is dispatched immediately — no manual review delays.
            </p>
          </div>
        </Reveal>
      </section>

      {/* ============================================================== */}
      {/* EXPERIENCE RESERVATION FORM MODAL → REDIRECTS TO PAYMENT PAGE  */}
      {/* ============================================================== */}
      <Modal
        open={Boolean(activeCafeConfig && selectedCafe)}
        onClose={closeModal}
        title={`Reserve Experience · ${activeCafeConfig?.displayName || ""}`}
        wide
      >
        <form onSubmit={handleProceedToPayment} className="space-y-5">
          {/* Selected Venue Banner */}
          <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <span className="text-[0.68rem] uppercase tracking-wider text-mist block">
                Selected Venue
              </span>
              <span className="font-display text-xl text-ivory font-semibold">
                {activeCafeConfig?.displayName}
              </span>
              <span className="text-xs text-mist block line-clamp-1 mt-0.5">
                {selectedCafe?.address}
              </span>
            </div>
            <Badge tone="gold">Instant Confirmation</Badge>
          </div>

          {/* Choose Experience Package */}
          <Field label="Choose Experience Package">
            <div className="space-y-2 mt-1">
              {activeCafeConfig?.experiences.map((exp) => (
                <label
                  key={exp.id}
                  className={`flex items-center gap-3 p-3.5 rounded-xl border transition-all cursor-pointer touch-manipulation ${
                    selectedExperience === exp.id
                      ? "border-rosegold bg-rosegold/10 text-ivory shadow-[0_0_15px_rgba(232,74,168,0.18)]"
                      : "border-white/10 bg-white/[0.02] text-ivory-dim hover:border-white/20"
                  }`}
                >
                  <input
                    type="radio"
                    name="selectedExperience"
                    value={exp.id}
                    checked={selectedExperience === exp.id}
                    onChange={() => setSelectedExperience(exp.id)}
                    className="accent-rosegold h-4 w-4"
                  />
                  <span className="text-sm font-medium flex-1">{exp.title}</span>
                  <span className="text-sm font-semibold text-champagne whitespace-nowrap">
                    ₹{resolvePrice(exp.id, activeCafeConfig).toLocaleString("en-IN")}
                  </span>
                </label>
              ))}
            </div>
          </Field>

          {/* Date & Time */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Reservation Date" hint="Past dates are disabled.">
              <input
                type="date"
                min={todayStr}
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className={`${inputCls} appearance-none min-w-0 accent-rosegold cursor-pointer`}
                required
              />
            </Field>

            <Field label="Reservation Time">
              <select
                value={preferredTime}
                onChange={(e) => setPreferredTime(e.target.value)}
                className={inputCls}
              >
                {PREFERRED_TIME_SLOTS.map((t) => (
                  <option key={t} value={t} className="bg-onyx text-ivory">
                    {t}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          {/* Participants */}
          <Field
            label="Participants / Guest Count"
            hint="Book solo, as a couple, or with guests — no matched partner required."
          >
            <select
              value={guestCount}
              onChange={(e) => setGuestCount(Number(e.target.value))}
              className={inputCls}
            >
              <option value={1} className="bg-onyx text-ivory">1 Participant (Solo Reservation)</option>
              <option value={2} className="bg-onyx text-ivory">2 Participants</option>
              <option value={3} className="bg-onyx text-ivory">3 Participants</option>
              <option value={4} className="bg-onyx text-ivory">4 Participants</option>
              <option value={5} className="bg-onyx text-ivory">5 Participants</option>
              <option value={6} className="bg-onyx text-ivory">6 Participants</option>
            </select>
          </Field>

          {/* Contact Name & Confirmation Email */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Reservation Name" hint="Name on the venue booking">
              <input
                type="text"
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                placeholder="Your name"
                maxLength={120}
                className={inputCls}
                required
              />
            </Field>
            <Field label="Confirmation Email" hint="Your confirmation email is sent here immediately after payment">
              <input
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="you@example.com"
                maxLength={180}
                className={inputCls}
                required
              />
            </Field>
          </div>

          {/* Additional Note */}
          <Field
            label="Special Requests (Optional)"
            hint="Dietary preferences, seating requests, or celebrations."
          >
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Celebrating an anniversary; prefer a quiet corner table…"
              className={`${inputCls} min-h-[80px] resize-y`}
              maxLength={400}
            />
          </Field>

          {/* Summary & Proceed to Payment */}
          <div className="rounded-2xl bg-white/[0.03] border border-champagne/25 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[0.65rem] uppercase tracking-[0.2em] text-mist">
                Total Payable on Next Step
              </p>
              <p className="text-xs text-ivory-dim mt-0.5">
                Confirmed automatically as soon as payment succeeds
              </p>
            </div>
            <p className="font-display text-2xl text-champagne font-semibold tabular-nums">
              ₹{resolvePrice(selectedExperience, activeCafeConfig).toLocaleString("en-IN")}
            </p>
          </div>

          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={closeModal}
              disabled={busy}
              className="btn-ghost rounded-full px-6 py-3 min-h-[44px] text-sm flex-1 min-w-[120px] touch-manipulation"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="btn-gold rounded-full px-6 py-3 min-h-[44px] text-sm font-semibold flex-1 min-w-[180px] disabled:opacity-60 touch-manipulation"
            >
              {busy
                ? "Preparing Payment…"
                : `Proceed to Payment · ₹${resolvePrice(selectedExperience, activeCafeConfig).toLocaleString("en-IN")} →`}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
