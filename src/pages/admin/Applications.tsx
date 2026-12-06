import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AnimatePresence } from "framer-motion";
import type {
  ApplicationStatus,
  Cafe,
  DateApplication,
  DateBooking,
  DateExperience,
  UserProfile,
} from "../../lib/types";
import { useAsync, useBackend } from "../../lib/data";
import { useAuth } from "../../context/AuthContext";
import {
  Badge,
  EmptyState,
  Field,
  Modal,
  SectionHead,
  Skeleton,
  inputCls,
  useToast,
} from "../../components/ui";
import { MigrationAlertBanner } from "../../components/MigrationAlertBanner";
import { fmtDate, rowCls, tdCls, thCls } from "./_util";

const STATUS_TONES: Record<ApplicationStatus, "gold" | "rose" | "green" | "muted"> = {
  submitted: "gold",
  under_review: "gold",
  eligible: "gold",
  selected: "rose",
  confirmed: "green",
  completed: "green",
  declined: "muted",
  cancelled: "muted",
};

const REVIEWABLE_STATUSES: ApplicationStatus[] = [
  "submitted",
  "under_review",
  "eligible",
  "selected",
  "declined",
  "cancelled",
];

export function parseApplicationNote(rawNote: string | null | undefined) {
  if (!rawNote) {
    return {
      venue: "",
      experienceTitle: "",
      guestCount: "",
      budgetRange: "",
      userNote: "",
    };
  }

  const venueMatch = rawNote.match(/\[Venue:\s*([^\]]+)\]/);
  const expMatch = rawNote.match(/\[Experience:\s*([^\]]+)\]/);
  const guestsMatch = rawNote.match(/\[Guests:\s*([^\]]+)\]/);
  const budgetMatch = rawNote.match(/\[Budget:\s*([^\]]+)\]/);
  const noteMatch = rawNote.match(/Note:\s*([\s\S]+)$/);

  let userNote = noteMatch ? noteMatch[1].trim() : "";
  if (!userNote && !rawNote.trimStart().startsWith("[")) {
    userNote = rawNote.trim();
  }

  return {
    venue: venueMatch ? venueMatch[1].trim() : "",
    experienceTitle: expMatch ? expMatch[1].trim() : "",
    guestCount: guestsMatch ? guestsMatch[1].trim() : "",
    budgetRange: budgetMatch ? budgetMatch[1].trim() : "",
    userNote,
  };
}

export default function Applications() {
  const db = useBackend();
  const { session } = useAuth();
  const { toast } = useToast();

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [cafeFilter, setCafeFilter] = useState("all");

  // Step 1: Application review modal (strictly status/notes only — never creates a booking)
  const [reviewApp, setReviewApp] = useState<DateApplication | null>(null);
  const [reviewStatus, setReviewStatus] = useState<ApplicationStatus>("under_review");
  const [reviewAdminNote, setReviewAdminNote] = useState("");
  const [savingStatus, setSavingStatus] = useState(false);

  // Step 2: Strictly separate paired booking creation modal
  const [bookingApp, setBookingApp] = useState<DateApplication | null>(null);
  const [partnerId, setPartnerId] = useState("");
  const [venue, setVenue] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [amount, setAmount] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<DateBooking["paymentStatus"]>("pending");
  const [creatingBooking, setCreatingBooking] = useState(false);

  const { data: appsRaw, loading, error, refresh: refreshApps } = useAsync(
    (b) => b.allApplications(),
    [db],
    [] as DateApplication[],
  );
  const { data: all, refresh: refreshUsers } = useAsync(
    (b) => b.allUsers(),
    [db],
    [] as UserProfile[],
  );
  const { data: exps } = useAsync((b) => b.listExperiences(), [db], [] as DateExperience[]);
  const { data: cafes } = useAsync((b) => b.listCafes(), [db], [] as Cafe[]);

  useEffect(() => {
    const off1 = db.subscribe("applications", refreshApps);
    const off2 = db.subscribe("profiles", refreshUsers);
    return () => {
      off1();
      off2();
    };
  }, [db, refreshApps, refreshUsers]);

  const userMap = useMemo(() => new Map(all.map((u) => [u.id, u])), [all]);
  const expMap = useMemo(() => new Map(exps.map((e) => [e.id, e])), [exps]);
  const memberList = useMemo(
    () => all.filter((u) => !u.isAdmin && u.id !== "admin-1"),
    [all],
  );

  const todayStr = useMemo(() => {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }, []);

  const filteredApps = useMemo(() => {
    return appsRaw.filter((app) => {
      if (statusFilter !== "all" && app.status !== statusFilter) return false;
      const parsed = parseApplicationNote(app.note);
      const user = userMap.get(app.userId);
      const exp = expMap.get(app.experienceId);

      if (cafeFilter !== "all") {
        const venueNorm = (parsed.venue || "").toLowerCase();
        if (cafeFilter === "c-hot-stag-del" && !venueNorm.includes("hot stag")) return false;
        if (cafeFilter === "c-karmala-del" && !venueNorm.includes("karma")) return false;
        if (cafeFilter === "other" && (venueNorm.includes("hot stag") || venueNorm.includes("karma"))) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const userName = `${user?.firstName || ""} ${user?.bio || ""}`.toLowerCase();
        const userEmail = (user?.email || "").toLowerCase();
        const appId = app.id.toLowerCase();
        const venueText = parsed.venue.toLowerCase();
        const budgetText = parsed.budgetRange.toLowerCase();
        const expTitle = (exp?.title || parsed.experienceTitle).toLowerCase();
        if (
          !userName.includes(q) &&
          !userEmail.includes(q) &&
          !appId.includes(q) &&
          !venueText.includes(q) &&
          !budgetText.includes(q) &&
          !expTitle.includes(q)
        ) {
          return false;
        }
      }

      return true;
    });
  }, [appsRaw, statusFilter, cafeFilter, searchQuery, userMap, expMap]);

  const openReviewModal = (app: DateApplication) => {
    setReviewApp(app);
    setReviewStatus(
      REVIEWABLE_STATUSES.includes(app.status) ? app.status : "under_review",
    );
    setReviewAdminNote(app.adminNote || "");
  };

  const openBookingModal = (app: DateApplication) => {
    const parsed = parseApplicationNote(app.note);
    const exp = expMap.get(app.experienceId);
    setBookingApp(app);
    setPartnerId("");
    setVenue(parsed.venue || (exp ? `${exp.title} · ${exp.city}` : ""));
    setDate(app.slotDate || todayStr);
    setTime(app.slotTime || "7:30 PM");
    setAmount(String(exp?.priceFrom ?? 0));
    setPaymentStatus("pending");
  };

  // Step 1 ONLY: Application review never creates or confirms a booking automatically
  const handleSaveApplicationStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewApp || !session?.userId || savingStatus) return;
    setSavingStatus(true);
    try {
      await db.setApplicationStatus(
        reviewApp.id,
        reviewStatus,
        reviewAdminNote.trim() || null,
        session.userId,
      );
      toast(`Application status updated to "${reviewStatus.replace("_", " ")}". No booking was created.`, "gold");
      setReviewApp(null);
      refreshApps();
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "Could not update application status.",
        "rose",
      );
    } finally {
      setSavingStatus(false);
    }
  };

  // Step 2 ONLY: Strictly separate booking creation requiring partnerId, venue, date, time, and amount
  const handleCreatePairedBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookingApp || !session?.userId || creatingBooking) return;

    if (!partnerId) {
      toast("Please select a partner member before creating a booking.", "rose");
      return;
    }
    if (partnerId === bookingApp.userId) {
      toast("Partner must be a distinct member from the applicant.", "rose");
      return;
    }
    if (!venue.trim()) {
      toast("Please specify a venue for this booking.", "rose");
      return;
    }
    if (!date || !time) {
      toast("Please specify both a booking date and time.", "rose");
      return;
    }
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      toast("Booking amount must be zero or greater.", "rose");
      return;
    }

    const matchedCafe = cafes.find((c) =>
      venue.toLowerCase().includes(c.name.toLowerCase()),
    );

    setCreatingBooking(true);
    try {
      await db.createBooking(
        {
          userId: bookingApp.userId,
          partnerId,
          experienceId: bookingApp.experienceId,
          cafeId: matchedCafe?.id ?? null,
          date,
          time,
          venue: venue.trim(),
          status: "upcoming",
          amount: parsedAmount,
          paymentStatus,
        },
        session.userId,
      );

      const partnerProfile = userMap.get(partnerId);
      await db.setApplicationStatus(
        bookingApp.id,
        "confirmed",
        `Paired booking scheduled with ${partnerProfile?.firstName || partnerId} at ${venue.trim()} on ${date} (${time})`,
        session.userId,
      );

      toast("Paired booking created and both participants notified.", "gold");
      setBookingApp(null);
      refreshApps();
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "Could not create booking.",
        "rose",
      );
    } finally {
      setCreatingBooking(false);
    }
  };

  return (
    <div className="px-0 sm:px-5 pb-16 sm:pb-24 pt-4 sm:pt-10 md:pt-14">
      <div className="max-w-6xl mx-auto">
        <SectionHead
          kicker="Experience Applications"
          title="Experience Applications & Archive"
          sub="Review structured member experience applications separately from paired booking creation. Payment-confirmed reservations appear live in Reservation History."
          align="left"
        />

        <div className="mt-5 rounded-2xl bg-white/[0.04] border border-champagne/25 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-ivory-dim">
          <span>
            Updating an application status never auto-creates a booking. View all payment-confirmed Experience and Date Invitation reservations in{" "}
            <strong className="text-champagne">Reservation History</strong>.
          </span>
          <Link
            to="/admin/bookings"
            className="btn-gold rounded-full px-4 py-2 text-xs font-semibold whitespace-nowrap"
          >
            Open Reservation History →
          </Link>
        </div>

        {error?.includes("MIGRATION_REQUIRED") ? (
          <div className="mt-4">
            <MigrationAlertBanner
              migrationId="002"
              migrationFile="db/migrations/002_client_parity.sql"
              featureName="Experience Applications"
              description="The database table public.date_applications is not installed in your Supabase backend."
              onRefresh={refreshApps}
            />
          </div>
        ) : error ? (
          <p className="mt-6 text-sm text-rosegold">Couldn&apos;t load applications: {error}</p>
        ) : null}

        {/* Filter & Search Bar */}
        <div className="mt-6 glass rounded-2xl p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
          <div className="flex-1 min-w-0 sm:min-w-[240px]">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search applications by member, email, café, budget, or ID…"
              className="search-neon w-full rounded-full px-4 py-2.5 min-h-[44px] text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={`${inputCls} !py-2 text-xs w-full sm:w-auto sm:max-w-[150px]`}
            >
              <option value="all">All statuses</option>
              {(["submitted", "under_review", "eligible", "selected", "confirmed", "completed", "declined", "cancelled"] as const).map((s) => (
                <option key={s} value={s}>
                  {s.replace("_", " ")}
                </option>
              ))}
            </select>

            <select
              value={cafeFilter}
              onChange={(e) => setCafeFilter(e.target.value)}
              className={`${inputCls} !py-2 text-xs w-full sm:w-auto sm:max-w-[160px]`}
            >
              <option value="all">All Cafés</option>
              <option value="c-hot-stag-del">Café Hot Stag</option>
              <option value="c-karmala-del">Karma La Cafe</option>
              <option value="other">Other Venues</option>
            </select>

            <span className="text-xs text-mist pl-2 whitespace-nowrap">
              {filteredApps.length} of {appsRaw.length} records
            </span>
          </div>
        </div>

        {/* Applications Table */}
        <div className="glass rounded-3xl mt-6 overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-14" />
              ))}
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No experience applications"
                body="All new Datevra reservations proceed directly to automated payment verification and appear in Reservation History."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[980px]">
                <thead>
                  <tr>
                    <th className={thCls}>Member</th>
                    <th className={thCls}>Café / Venue</th>
                    <th className={thCls}>Experience &amp; Budget</th>
                    <th className={thCls}>Slot &amp; Guests</th>
                    <th className={thCls}>Status</th>
                    <th className={thCls}>Submitted</th>
                    <th className={thCls}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredApps.map((a) => {
                    const u = userMap.get(a.userId);
                    const exp = expMap.get(a.experienceId);
                    const parsed = parseApplicationNote(a.note);
                    const canScheduleBooking = a.status === "eligible" || a.status === "selected";
                    return (
                      <tr key={a.id} className={rowCls}>
                        <td className={tdCls}>
                          <p className="text-ivory font-medium whitespace-nowrap">
                            {u?.firstName || "Unknown Member"} {u ? `(${u.age})` : ""}
                          </p>
                          <p className="text-xs text-mist">{u?.email || u?.city || "Member"}</p>
                        </td>
                        <td className={`${tdCls} text-ivory font-medium whitespace-nowrap`}>
                          {parsed.venue || "Partner Café"}
                        </td>
                        <td className={`${tdCls} text-champagne`}>
                          <div className="whitespace-nowrap">
                            {parsed.experienceTitle || exp?.title || a.experienceId}
                          </div>
                          {parsed.budgetRange && (
                            <span className="text-xs text-mist block mt-0.5 whitespace-nowrap">
                              Budget: {parsed.budgetRange}
                            </span>
                          )}
                        </td>
                        <td className={`${tdCls} text-ivory-dim whitespace-nowrap`}>
                          <div>{a.slotDate} · {a.slotTime}</div>
                          <span className="text-xs text-mist">
                            {parsed.guestCount ? `${parsed.guestCount} Guests` : "2 Guests"}
                          </span>
                        </td>
                        <td className={tdCls}>
                          <Badge tone={STATUS_TONES[a.status]}>{a.status.replace("_", " ")}</Badge>
                        </td>
                        <td className={`${tdCls} text-mist whitespace-nowrap`}>
                          {fmtDate(a.createdAt)}
                        </td>
                        <td className={tdCls}>
                          <div className="flex items-center gap-3 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => openReviewModal(a)}
                              className="text-xs text-champagne hover:text-rosegold font-medium underline underline-offset-2"
                            >
                              Review
                            </button>
                            {canScheduleBooking && (
                              <button
                                type="button"
                                onClick={() => openBookingModal(a)}
                                className="btn-gold rounded-full px-3 py-1.5 text-[0.7rem] font-semibold"
                              >
                                Schedule Booking
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Step 1: Application Review Modal (Status Only — Strictly Separate from Booking Creation) */}
      <AnimatePresence>
        {reviewApp && (() => {
          const u = userMap.get(reviewApp.userId);
          const exp = expMap.get(reviewApp.experienceId);
          const parsed = parseApplicationNote(reviewApp.note);

          return (
            <Modal
              open
              onClose={() => !savingStatus && setReviewApp(null)}
              title="Application Details & Status Review"
              wide
            >
              <form onSubmit={handleSaveApplicationStatus} className="space-y-5">
                <div className="glass rounded-2xl p-4 sm:p-5 border border-white/10 space-y-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Record ID</span>
                    <span className="text-xs font-mono text-champagne break-all">
                      {reviewApp.id}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Member</span>
                    <span className="text-ivory font-medium">
                      {u?.firstName || "Member"} ({u?.email || "—"})
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Venue</span>
                    <span className="text-ivory font-medium text-right">
                      {parsed.venue || "Partner Café"}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Experience</span>
                    <span className="text-champagne text-right">
                      {parsed.experienceTitle || exp?.title || reviewApp.experienceId}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Guests</span>
                    <span className="text-ivory">
                      {parsed.guestCount || "2"}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Budget</span>
                    <span className="text-champagne">
                      {parsed.budgetRange || "—"}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Preferred Slot</span>
                    <span className="text-ivory">
                      {reviewApp.slotDate} · {reviewApp.slotTime}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Current Status</span>
                    <Badge tone={STATUS_TONES[reviewApp.status]}>
                      {reviewApp.status.replace("_", " ")}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Submitted</span>
                    <span className="text-xs text-mist">{fmtDate(reviewApp.createdAt)}</span>
                  </div>
                  {parsed.userNote && (
                    <div className="pt-2 border-t border-white/5">
                      <span className="text-xs uppercase tracking-wider text-mist block mb-1">
                        Member Note
                      </span>
                      <p className="text-xs text-ivory-dim italic bg-black/20 p-2.5 rounded-lg break-words">
                        {parsed.userNote}
                      </p>
                    </div>
                  )}
                </div>

                {reviewApp.status !== "confirmed" && reviewApp.status !== "completed" && (
                  <div className="space-y-4">
                    <Field
                      label="Update Application Status"
                      hint="Status changes only update the application record and never create a booking."
                    >
                      <select
                        value={reviewStatus}
                        onChange={(e) => setReviewStatus(e.target.value as ApplicationStatus)}
                        className={inputCls}
                      >
                        {REVIEWABLE_STATUSES.map((s) => (
                          <option key={s} value={s} className="bg-onyx text-ivory">
                            {s.replace("_", " ")}
                          </option>
                        ))}
                      </select>
                    </Field>

                    <Field label="Internal Admin Note (Optional)">
                      <textarea
                        value={reviewAdminNote}
                        onChange={(e) => setReviewAdminNote(e.target.value)}
                        placeholder="Add review context or concierge notes…"
                        className={`${inputCls} min-h-[72px] resize-y`}
                        maxLength={400}
                      />
                    </Field>
                  </div>
                )}

                <div className="flex flex-wrap justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => setReviewApp(null)}
                    disabled={savingStatus}
                    className="btn-ghost rounded-full px-5 py-2.5 text-xs min-h-[44px]"
                  >
                    Close
                  </button>
                  {reviewApp.status !== "confirmed" && reviewApp.status !== "completed" && (
                    <button
                      type="submit"
                      disabled={savingStatus}
                      className="btn-gold rounded-full px-6 py-2.5 text-xs font-semibold min-h-[44px] disabled:opacity-60"
                    >
                      {savingStatus ? "Saving…" : "Save Review Status"}
                    </button>
                  )}
                </div>
              </form>
            </Modal>
          );
        })()}
      </AnimatePresence>

      {/* Step 2: Separate Paired Booking Creation Modal */}
      <AnimatePresence>
        {bookingApp && (() => {
          const applicant = userMap.get(bookingApp.userId);
          const parsed = parseApplicationNote(bookingApp.note);
          const eligiblePartners = memberList.filter((m) => m.id !== bookingApp.userId);

          return (
            <Modal
              open
              onClose={() => !creatingBooking && setBookingApp(null)}
              title="Create Paired Booking"
              wide
            >
              <form onSubmit={handleCreatePairedBooking} className="space-y-4">
                <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-4 text-xs text-ivory-dim space-y-1">
                  <p>
                    <strong className="text-ivory">Applicant:</strong>{" "}
                    {applicant?.firstName || bookingApp.userId} ({applicant?.email || "—"})
                  </p>
                  <p>
                    <strong className="text-ivory">Requested Experience:</strong>{" "}
                    {parsed.experienceTitle || expMap.get(bookingApp.experienceId)?.title || bookingApp.experienceId}
                  </p>
                  {parsed.budgetRange && (
                    <p>
                      <strong className="text-ivory">Budget Range:</strong> {parsed.budgetRange}
                    </p>
                  )}
                </div>

                <Field
                  label="Select Partner Member *"
                  hint="Required. Both members must be distinct, valid, and not blocked."
                >
                  <select
                    value={partnerId}
                    onChange={(e) => setPartnerId(e.target.value)}
                    className={inputCls}
                    required
                  >
                    <option value="" className="bg-onyx text-ivory">
                      Choose partner member…
                    </option>
                    {eligiblePartners.map((m) => (
                      <option key={m.id} value={m.id} className="bg-onyx text-ivory">
                        {m.firstName} ({m.age}, {m.city}) — {m.email}
                      </option>
                    ))}
                  </select>
                </Field>

                <Field label="Venue *">
                  <input
                    type="text"
                    value={venue}
                    onChange={(e) => setVenue(e.target.value)}
                    placeholder="e.g. Café Hot Stag, Delhi"
                    className={inputCls}
                    required
                  />
                </Field>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="Date *">
                    <input
                      type="date"
                      min={todayStr}
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className={inputCls}
                      required
                    />
                  </Field>
                  <Field label="Time *">
                    <input
                      type="text"
                      value={time}
                      onChange={(e) => setTime(e.target.value)}
                      placeholder="7:30 PM"
                      className={inputCls}
                      required
                    />
                  </Field>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="Amount (INR) *">
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className={inputCls}
                      required
                    />
                  </Field>
                  <Field label="Payment Status">
                    <select
                      value={paymentStatus}
                      onChange={(e) =>
                        setPaymentStatus(e.target.value as DateBooking["paymentStatus"])
                      }
                      className={inputCls}
                    >
                      <option value="pending" className="bg-onyx text-ivory">Pending</option>
                      <option value="paid" className="bg-onyx text-ivory">Paid</option>
                      <option value="not_required" className="bg-onyx text-ivory">Not Required</option>
                    </select>
                  </Field>
                </div>

                <div className="flex flex-wrap justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setBookingApp(null)}
                    disabled={creatingBooking}
                    className="btn-ghost rounded-full px-5 py-2.5 text-xs min-h-[44px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creatingBooking}
                    className="btn-gold rounded-full px-6 py-2.5 text-xs font-semibold min-h-[44px] disabled:opacity-60"
                  >
                    {creatingBooking ? "Creating…" : "Create Paired Booking"}
                  </button>
                </div>
              </form>
            </Modal>
          );
        })()}
      </AnimatePresence>
    </div>
  );
}
