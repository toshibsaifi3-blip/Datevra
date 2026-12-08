import { useState, useMemo, useRef, useEffect } from "react";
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
  DEFAULT_CAFE_RESERVATION_FEE_INR,
  resolveCafeReservationFee,
  savePendingReservationCheckout,
  type ReservationCheckoutPayload,
} from "../../lib/reservationCheckout";
import type { Cafe, DateExperience, PlatformSettings } from "../../lib/types";
import { CafePhotoSlider } from "../../components/CafePhotoSlider";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface PublicReservationCafeSpec {
  cafeId: string;
  displayName: string;
  city: string;
  defaultAddress: string;
  defaultImages: string[];
}

const PUBLIC_RESERVATION_CAFES: PublicReservationCafeSpec[] = [
  {
    cafeId: "c-hot-stag-del",
    displayName: "Café Hot Stag",
    city: "Delhi",
    defaultAddress:
      "1st Floor, Opp. Deer Park, Ayyappa Temple Road, Dilshad Garden, Delhi-110095",
    defaultImages: [
      "/assets/cafes/hot-stag-1.jpg",
      "/assets/cafes/hot-stag-2.jpg",
      "/assets/cafes/hot-stag-3.jpg",
      "/assets/cafes/hot-stag-4.jpg",
    ],
  },
  {
    cafeId: "c-karmala-del",
    displayName: "Karma La Cafe",
    city: "Delhi",
    defaultAddress:
      "Tsampa House, 5th Floor, Plot Nos. 18 & 19, Gate No. 3, Majnu Ka Tilla, New Aruna Nagar Colony, Delhi-110054",
    defaultImages: [
      "/assets/cafes/karmala-1.jpg",
      "/assets/cafes/karmala-2.jpg",
      "/assets/cafes/karmala-3.jpg",
      "/assets/cafes/karmala-4.jpg",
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

function buildFallbackCafe(spec: PublicReservationCafeSpec): Cafe {
  return {
    id: spec.cafeId,
    name: spec.displayName,
    city: spec.city,
    address: spec.defaultAddress,
    description: "",
    image: spec.defaultImages[0] ?? "",
    images: spec.defaultImages,
    priceRange: "₹₹",
    openingHours: "",
    experiences: [],
    bookingInfo: "",
    rating: 0,
    partner: true,
    commissionPct: 0,
    agreementRef: null,
    totalBookings: 0,
    revenue: 0,
    menu: "",
    reservationFee: DEFAULT_CAFE_RESERVATION_FEE_INR,
  };
}

export default function ExperiencesPublic({ hideHero = false }: { hideHero?: boolean }) {
  const { session, user } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const db = useBackend();

  const { data: allCafes, loading: loadingCafes, error: cafesError } = useAsync(
    (b) => b.listCafes(),
    [db],
    [] as Cafe[],
  );

  const { data: settings, loading: loadingSettings } = useAsync(
    (b) => b.getSettings().catch(() => null),
    [db],
    null as PlatformSettings | null,
  );

  const premiumEnabled = Boolean(settings?.premiumExperiencesEnabled);

  const { data: allExperiences } = useAsync(
    (b) => (premiumEnabled ? b.listExperiences() : Promise.resolve([] as DateExperience[])),
    [db, premiumEnabled],
    [] as DateExperience[],
  );

  // Reservation modal state
  const [selectedSpec, setSelectedSpec] = useState<PublicReservationCafeSpec | null>(null);
  const [selectedCafe, setSelectedCafe] = useState<Cafe | null>(null);
  const [reservationKind, setReservationKind] = useState<"table_reservation" | "experience">(
    "table_reservation",
  );
  const [selectedExperienceId, setSelectedExperienceId] = useState<string>("");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [preferredTime, setPreferredTime] = useState<string>("7:30 PM");
  const [guestCount, setGuestCount] = useState<number>(2);
  const [contactName, setContactName] = useState<string>("");
  const [contactEmail, setContactEmail] = useState<string>("");
  const [note, setNote] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const busyRef = useRef<boolean>(false);

  // Ensure modal defaults stay clean if feature flag switches off
  useEffect(() => {
    if (!premiumEnabled && reservationKind !== "table_reservation") {
      setReservationKind("table_reservation");
      setSelectedExperienceId("");
    }
  }, [premiumEnabled, reservationKind]);

  // Today's date string YYYY-MM-DD for date-picker min
  const todayStr = useMemo(() => {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }, []);

  // Display ONLY the two curated venues: Café Hot Stag & Karma La Cafe
  const displayedCafes = useMemo(() => {
    return PUBLIC_RESERVATION_CAFES.map((spec) => {
      const liveCafe = allCafes.find((c) => c.id === spec.cafeId);
      const cafe = liveCafe ?? buildFallbackCafe(spec);
      const dynamicExperiences = premiumEnabled
        ? allExperiences.filter((exp) =>
            cafe.experiences.some(
              (title) => title.trim().toLowerCase() === exp.title.trim().toLowerCase(),
            ),
          )
        : [];
      return { spec, cafe, dynamicExperiences };
    });
  }, [allCafes, allExperiences, premiumEnabled]);

  const activeDynamicExperiences = useMemo(() => {
    if (!premiumEnabled || !selectedCafe || !selectedSpec) return [] as DateExperience[];
    return allExperiences.filter((exp) =>
      selectedCafe.experiences.some(
        (title) => title.trim().toLowerCase() === exp.title.trim().toLowerCase(),
      ),
    );
  }, [allExperiences, premiumEnabled, selectedCafe, selectedSpec]);

  const activeExperience = useMemo(
    () => activeDynamicExperiences.find((e) => e.id === selectedExperienceId) ?? null,
    [activeDynamicExperiences, selectedExperienceId],
  );

  const modalPayableAmount = useMemo(() => {
    if (premiumEnabled && reservationKind === "experience" && activeExperience) {
      return activeExperience.priceFrom;
    }
    return resolveCafeReservationFee(selectedCafe);
  }, [premiumEnabled, reservationKind, activeExperience, selectedCafe]);

  const openReservationModal = (
    spec: PublicReservationCafeSpec,
    cafe: Cafe,
    dynamicExps: DateExperience[],
  ) => {
    if (!session || !user) {
      navigate("/login");
      return;
    }
    setSelectedSpec(spec);
    setSelectedCafe(cafe);
    if (premiumEnabled && dynamicExps.length > 0) {
      setReservationKind("table_reservation");
      setSelectedExperienceId(dynamicExps[0].id);
    } else {
      setReservationKind("table_reservation");
      setSelectedExperienceId("");
    }
    setSelectedDate(todayStr);
    setPreferredTime("7:30 PM");
    setGuestCount(2);
    setContactName([user.firstName, user.lastName].filter(Boolean).join(" ").trim());
    setContactEmail(user.email || "");
    setNote("");
  };

  const closeModal = () => {
    if (busyRef.current || busy) return;
    setSelectedSpec(null);
    setSelectedCafe(null);
  };

  const handleProceedToPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selectedSpec || !selectedCafe || busyRef.current || busy) return;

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
    const cleanNote = note.trim();
    const useExperienceOrder =
      premiumEnabled && reservationKind === "experience" && Boolean(activeExperience);

    busyRef.current = true;
    setBusy(true);
    try {
      if (useExperienceOrder && activeExperience) {
        const venueLabel = `${selectedSpec.displayName}, ${selectedCafe.city || selectedSpec.city}`;
        const structuredNote = [
          `[Venue: ${selectedSpec.displayName}]`,
          `[Experience: ${activeExperience.title}]`,
          `[Guests: ${guestCount}]`,
          `[Budget: ₹${activeExperience.priceFrom.toLocaleString("en-IN")}]`,
          cleanNote ? `Note: ${cleanNote}` : null,
        ]
          .filter(Boolean)
          .join("\n");

        const order = await db.createExperienceOrder(user.id, {
          experienceId: activeExperience.id,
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
          title: activeExperience.title,
          venue: selectedSpec.displayName,
          city: selectedCafe.city || selectedSpec.city,
          date: selectedDate,
          time: preferredTime,
          participants: guestCount,
          contactName: cleanName,
          contactEmail: cleanEmail,
          note: cleanNote || null,
          returnTo: "/experiences",
        };

        savePendingReservationCheckout(checkoutPayload);
        setSelectedSpec(null);
        setSelectedCafe(null);
        navigate("/reservation-payment", { state: checkoutPayload });
        return;
      }

      // Dormant default & explicit Table Reservation flow — server reads ₹499 strictly from DB
      const order = await db.createTableReservationOrder(user.id, {
        cafeId: selectedCafe.id,
        reservationDate: selectedDate,
        preferredTime,
        guestCount,
        contactName: cleanName,
        contactEmail: cleanEmail,
        note: cleanNote,
      });

      const checkoutPayload: ReservationCheckoutPayload = {
        kind: "table_reservation",
        paymentId: order.id,
        orderId: order.razorpayOrderId,
        razorpayKeyId: order.razorpayKeyId,
        amountInr: order.amount,
        currency: "INR",
        title: "Reserve a Table by Datevra",
        venue: selectedSpec.displayName,
        city: selectedCafe.city || selectedSpec.city,
        date: selectedDate,
        time: preferredTime,
        participants: guestCount,
        contactName: cleanName,
        contactEmail: cleanEmail,
        note: cleanNote || null,
        returnTo: "/experiences",
      };

      savePendingReservationCheckout(checkoutPayload);
      setSelectedSpec(null);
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
      busyRef.current = false;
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
          kicker={premiumEnabled ? "Curated experiences" : "Table Reservations"}
          title={premiumEnabled ? "Dates, arranged like art" : "Reserve your table"}
          sub={
            premiumEnabled
              ? "Select a partner café reservation or curated experience, complete secure payment, and receive instant automated confirmation."
              : "Choose a curated Delhi venue, reserve your table for ₹499/-, and receive instant automated confirmation."
          }
        />
      )}

      <section className="relative max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10 md:py-14">
        {/* ============================================================== */}
        {/* CAFÉ CARDS (Café Hot Stag & Karma La Cafe only)               */}
        {/* ============================================================== */}
        {loadingCafes || loadingSettings ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-[32rem] rounded-[2rem]" />
            ))}
          </div>
        ) : cafesError ? (
          <p className="text-center text-rosegold">{cafesError}</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8">
            {displayedCafes.map(({ spec, cafe, dynamicExperiences }, i) => {
              const reservationFee = resolveCafeReservationFee(cafe);
              return (
                <Reveal key={spec.cafeId} delay={i * 0.1} className="h-full">
                  <motion.article
                    whileHover={{ y: -8 }}
                    transition={{ type: "spring", stiffness: 240, damping: 22 }}
                    className="glass rounded-[2rem] overflow-hidden h-full flex flex-col card-hover relative border border-white/10"
                  >
                    {/* Photo Slider */}
                    <div className="relative">
                      <CafePhotoSlider
                        images={cafe.images && cafe.images.length > 0 ? cafe.images : spec.defaultImages}
                        cafeName={spec.displayName}
                        aspectRatioClassName="h-64 sm:h-72"
                        fallbackLetter={spec.displayName.charAt(0)}
                      />
                      <div className="absolute top-3.5 left-3.5 right-14 z-20 flex flex-wrap items-center gap-1.5 pointer-events-none">
                        <Badge tone="gold">✦ Curated Venue</Badge>
                        <Badge tone="muted">{cafe.city || spec.city}</Badge>
                      </div>
                    </div>

                    {/* Card Content */}
                    <div className="p-5 sm:p-7 flex-1 flex flex-col">
                      <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-3">
                        <h3 className="font-display text-2xl md:text-3xl text-ivory">
                          {spec.displayName}
                        </h3>
                        <div className="sm:text-right shrink-0">
                          <span className="text-[0.65rem] uppercase tracking-widest text-mist block">
                            Table Fee
                          </span>
                          <span className="text-sm font-semibold text-champagne whitespace-nowrap">
                            ₹{reservationFee.toLocaleString("en-IN")}/-
                          </span>
                        </div>
                      </div>

                      {/* Full Address */}
                      <p className="text-xs text-champagne/90 mt-2 leading-relaxed break-words font-medium">
                        {cafe.address}
                      </p>

                      {/* Primary Table Reservation Card Block */}
                      <div className="mt-6 flex-1 space-y-3">
                        <div className="rounded-2xl bg-gradient-to-br from-white/[0.05] to-rosegold/[0.06] border border-rosegold/25 p-4 sm:p-5 space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="font-display text-xl text-ivory leading-snug">
                                Reserve a Table by Datevra
                              </p>
                              <p className="text-sm text-ivory-dim/85 italic mt-1">
                                and have a nice experience.
                              </p>
                            </div>
                            <span aria-hidden className="text-rosegold text-lg shrink-0">
                              ✦
                            </span>
                          </div>
                          <div className="pt-2.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[0.68rem] uppercase tracking-[0.18em] text-mist">
                              Instant Venue Booking
                            </span>
                            <span className="text-sm sm:text-base font-semibold text-champagne tabular-nums whitespace-nowrap">
                              Table Booking: ₹{reservationFee.toLocaleString("en-IN")}/-
                            </span>
                          </div>
                        </div>

                        {premiumEnabled && dynamicExperiences.length > 0 && (
                          <div className="pt-2 space-y-2">
                            <p className="text-[0.68rem] uppercase tracking-[0.25em] text-rosegold font-semibold">
                              Available Experiences ({dynamicExperiences.length})
                            </p>
                            {dynamicExperiences.map((exp) => (
                              <div
                                key={exp.id}
                                className="flex items-center justify-between gap-2.5 p-3 rounded-xl bg-white/[0.03] border border-white/5"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <span className="text-rosegold text-sm shrink-0">✦</span>
                                  <span className="text-sm text-ivory font-medium min-w-0 break-words">
                                    {exp.title}
                                  </span>
                                </div>
                                <span className="text-xs font-semibold text-champagne whitespace-nowrap shrink-0">
                                  ₹{exp.priceFrom.toLocaleString("en-IN")}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Card Actions */}
                      <div className="mt-7 pt-5 border-t border-white/10 flex flex-col sm:flex-row items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => openReservationModal(spec, cafe, dynamicExperiences)}
                          className="btn-gold rounded-full px-6 py-3 min-h-[44px] inline-flex items-center justify-center text-sm font-semibold w-full sm:flex-1 touch-manipulation"
                        >
                          Reserve & Pay
                        </button>
                        <Link
                          to={`/cafes/${spec.cafeId}`}
                          className="btn-ghost rounded-full px-4 py-3 min-h-[44px] inline-flex items-center justify-center text-xs text-mist hover:text-ivory w-full sm:w-auto text-center touch-manipulation"
                        >
                          Café details
                        </Link>
                      </div>
                      <p className="text-[0.7rem] text-mist/75 text-center mt-2.5">
                        Instant automated confirmation &amp; email receipt after verified Razorpay payment
                      </p>
                    </div>
                  </motion.article>
                </Reveal>
              );
            })}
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
              Choose your preferred venue, date, timing, and guests, then complete your secure ₹499/- table booking payment. As soon as your payment is verified, your reservation is confirmed automatically and your confirmation email is dispatched immediately.
            </p>
          </div>
        </Reveal>
      </section>

      {/* ============================================================== */}
      {/* TABLE RESERVATION MODAL → REDIRECTS TO PAYMENT PAGE            */}
      {/* ============================================================== */}
      <Modal
        open={Boolean(selectedSpec && selectedCafe)}
        onClose={closeModal}
        title={`Reserve a Table · ${selectedSpec?.displayName || ""}`}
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
                {selectedSpec?.displayName}
              </span>
              <span className="text-xs text-mist block line-clamp-1 mt-0.5">
                {selectedCafe?.address}
              </span>
            </div>
            <Badge tone="gold">
              {reservationKind === "experience" && activeExperience
                ? `₹${activeExperience.priceFrom.toLocaleString("en-IN")}`
                : `Table Booking: ₹${resolveCafeReservationFee(selectedCafe).toLocaleString("en-IN")}/-`}
            </Badge>
          </div>

          {/* Reservation Type Selector (only shown if admin activates Premium Experiences) */}
          {premiumEnabled && activeDynamicExperiences.length > 0 ? (
            <Field label="Select Reservation Option">
              <div className="space-y-2 mt-1">
                <label
                  className={`flex items-center gap-3 p-3.5 rounded-xl border transition-all cursor-pointer touch-manipulation ${
                    reservationKind === "table_reservation"
                      ? "border-rosegold bg-rosegold/10 text-ivory shadow-[0_0_15px_rgba(232,74,168,0.18)]"
                      : "border-white/10 bg-white/[0.02] text-ivory-dim hover:border-white/20"
                  }`}
                >
                  <input
                    type="radio"
                    name="reservationOption"
                    checked={reservationKind === "table_reservation"}
                    onChange={() => setReservationKind("table_reservation")}
                    className="accent-rosegold h-4 w-4"
                  />
                  <div className="flex-1">
                    <span className="text-sm font-medium block">Reserve a Table by Datevra</span>
                    <span className="text-xs text-mist italic">and have a nice experience.</span>
                  </div>
                  <span className="text-sm font-semibold text-champagne whitespace-nowrap">
                    ₹{resolveCafeReservationFee(selectedCafe).toLocaleString("en-IN")}/-
                  </span>
                </label>

                {activeDynamicExperiences.map((exp) => (
                  <label
                    key={exp.id}
                    className={`flex items-center gap-3 p-3.5 rounded-xl border transition-all cursor-pointer touch-manipulation ${
                      reservationKind === "experience" && selectedExperienceId === exp.id
                        ? "border-rosegold bg-rosegold/10 text-ivory shadow-[0_0_15px_rgba(232,74,168,0.18)]"
                        : "border-white/10 bg-white/[0.02] text-ivory-dim hover:border-white/20"
                    }`}
                  >
                    <input
                      type="radio"
                      name="reservationOption"
                      checked={reservationKind === "experience" && selectedExperienceId === exp.id}
                      onChange={() => {
                        setReservationKind("experience");
                        setSelectedExperienceId(exp.id);
                      }}
                      className="accent-rosegold h-4 w-4"
                    />
                    <span className="text-sm font-medium flex-1">{exp.title}</span>
                    <span className="text-sm font-semibold text-champagne whitespace-nowrap">
                      ₹{exp.priceFrom.toLocaleString("en-IN")}
                    </span>
                  </label>
                ))}
              </div>
            </Field>
          ) : (
            <div className="rounded-2xl bg-gradient-to-br from-white/[0.04] to-rosegold/[0.06] border border-rosegold/25 p-4">
              <p className="font-display text-lg text-ivory">Reserve a Table by Datevra</p>
              <p className="text-xs text-ivory-dim/85 italic mt-0.5">
                and have a nice experience.
              </p>
            </div>
          )}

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
            hint="Book solo, as a couple, or with guests — table reservation only."
          >
            <select
              value={guestCount}
              onChange={(e) => setGuestCount(Number(e.target.value))}
              className={inputCls}
            >
              <option value={1} className="bg-onyx text-ivory">1 Participant (Solo Table)</option>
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
              placeholder="e.g. Prefer a quiet corner table…"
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
              ₹{modalPayableAmount.toLocaleString("en-IN")}/-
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
                : `Proceed to Payment · ₹${modalPayableAmount.toLocaleString("en-IN")}/- →`}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
