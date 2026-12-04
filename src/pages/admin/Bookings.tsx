import { useEffect, useMemo, useState } from "react";
import type {
  BookingStatus,
  Cafe,
  DateBooking,
  DateExperience,
  DateInvitationReservation,
  DateInvitationReservationStatus,
  UserProfile,
} from "../../lib/types";
import { useAsync, useBackend } from "../../lib/data";
import { useAuth } from "../../context/AuthContext";
import { Badge, EmptyState, Modal, SectionHead, Skeleton, inputCls, useToast } from "../../components/ui";
import { MigrationAlertBanner } from "../../components/MigrationAlertBanner";
import { fmtDate, inr, rowCls, tdCls, thCls } from "./_util";

const STATUS_TONES: Record<BookingStatus, "gold" | "green" | "muted"> = {
  upcoming: "gold",
  completed: "green",
  cancelled: "muted",
};

const PAY_TONES: Record<DateBooking["paymentStatus"], "gold" | "green" | "muted"> = {
  pending: "gold",
  paid: "green",
  refunded: "muted",
  not_required: "muted",
};

const RES_STATUS_TONES: Record<
  DateInvitationReservationStatus,
  "gold" | "green" | "muted" | "rose"
> = {
  pending: "gold",
  approved: "green",
  confirmed: "green",
  rejected: "rose",
  cancelled: "muted",
};

export default function Bookings() {
  const { session } = useAuth();
  const { toast } = useToast();
  const db = useBackend();
  const [activeTab, setActiveTab] = useState<"reservations" | "curated">("reservations");

  // Curated Bookings state
  const [statusFilter, setStatusFilter] = useState("all");
  const [cancelTarget, setCancelTarget] = useState<DateBooking | null>(null);
  const [inFlight, setInFlight] = useState(false);

  // Invitation Reservations state
  const [resStatusFilter, setResStatusFilter] = useState("all");
  const [resSearch, setResSearch] = useState("");
  const [manageTarget, setManageTarget] = useState<DateInvitationReservation | null>(null);
  const [nextResStatus, setNextResStatus] = useState<DateInvitationReservationStatus>("approved");
  const [nextAdminNote, setNextAdminNote] = useState("");
  const [updatingRes, setUpdatingRes] = useState(false);

  const actor = session?.userId ?? "admin-1";

  const { data: bookingsRaw, loading, error, refresh } = useAsync(
    (b) => b.allBookings(),
    [db],
    [] as DateBooking[],
  );
  const {
    data: reservationsRaw,
    loading: loadingRes,
    error: resError,
    refresh: refreshRes,
  } = useAsync(
    (b) => b.adminListInvitationReservations(actor),
    [db, actor],
    [] as DateInvitationReservation[],
  );
  const { data: all } = useAsync((b) => b.allUsers(), [db], [] as UserProfile[]);
  const { data: cafes } = useAsync((b) => b.listCafes(), [db], [] as Cafe[]);
  const { data: exps } = useAsync((b) => b.listExperiences(), [db], [] as DateExperience[]);

  useEffect(() => db.subscribe("bookings", refresh), [db, refresh]);
  useEffect(
    () => db.subscribe("invitation_reservations", refreshRes),
    [db, refreshRes],
  );

  const userMap = useMemo(() => new Map(all.map((u) => [u.id, u])), [all]);
  const cafeMap = useMemo(() => new Map(cafes.map((c) => [c.id, c])), [cafes]);
  const expMap = useMemo(() => new Map(exps.map((e) => [e.id, e])), [exps]);

  const bookings = bookingsRaw.filter((b) => statusFilter === "all" || b.status === statusFilter);
  const pendingResCount = useMemo(
    () => reservationsRaw.filter((r) => r.status === "pending").length,
    [reservationsRaw],
  );
  const filteredReservations = useMemo(() => {
    const q = resSearch.trim().toLowerCase();
    return reservationsRaw.filter((r) => {
      if (resStatusFilter !== "all" && r.status !== resStatusFilter) return false;
      if (!q) return true;
      const sender = (r.senderName || userMap.get(r.senderId)?.firstName || "").toLowerCase();
      const recipient = (r.recipientName || userMap.get(r.recipientId)?.firstName || "").toLowerCase();
      return (
        sender.includes(q) ||
        recipient.includes(q) ||
        r.cafeName.toLowerCase().includes(q) ||
        (r.cafeCity || "").toLowerCase().includes(q) ||
        r.reservationDate.includes(q)
      );
    });
  }, [reservationsRaw, resStatusFilter, resSearch, userMap]);

  const isMigration038Missing = Boolean(resError && resError.includes("MIGRATION_REQUIRED:038"));

  const setStatus = async (b: DateBooking, status: BookingStatus) => {
    if (status === "cancelled") {
      setCancelTarget(b);
      return;
    }
    setInFlight(true);
    try {
      await db.setBookingStatus(b.id, status, actor);
      refresh();
      toast(`Booking → ${status}`, "gold");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update booking", "rose");
    } finally {
      setInFlight(false);
    }
  };

  const confirmCancel = async () => {
    if (!cancelTarget) return;
    setInFlight(true);
    try {
      await db.setBookingStatus(cancelTarget.id, "cancelled", actor);
      refresh();
      toast(`Booking at ${cancelTarget.venue} cancelled`, "gold");
      setCancelTarget(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not cancel booking", "rose");
    } finally {
      setInFlight(false);
    }
  };

  const openManageModal = (r: DateInvitationReservation) => {
    setManageTarget(r);
    setNextResStatus(r.status === "pending" ? "approved" : r.status);
    setNextAdminNote(r.adminNote || "");
  };

  const submitReservationStatus = async () => {
    if (!manageTarget || updatingRes) return;
    setUpdatingRes(true);
    try {
      await db.adminUpdateInvitationReservationStatus(
        manageTarget.id,
        nextResStatus,
        actor,
        nextAdminNote.trim(),
      );
      refreshRes();
      toast(`Reservation at ${manageTarget.cafeName} → ${nextResStatus}`, "gold");
      setManageTarget(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update reservation status", "rose");
    } finally {
      setUpdatingRes(false);
    }
  };

  return (
    <div className="px-0 sm:px-5 pb-16 sm:pb-24 pt-4 sm:pt-10 md:pt-14">
      <div className="max-w-6xl mx-auto">
        <SectionHead
          kicker="Curated dates & reservations"
          title="Bookings & Reservations"
          sub="Manage member Date Invitation café reservation requests alongside curated experience bookings. Only authorized staff and participants see these details."
          align="left"
        />

        {/* Tab switch */}
        <div className="mt-6 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("reservations")}
            className={`rounded-full px-5 py-2.5 min-h-[44px] text-sm font-medium transition-all flex items-center gap-2 ${
              activeTab === "reservations"
                ? "btn-gold"
                : "btn-ghost text-ivory-dim hover:text-ivory"
            }`}
          >
            <span>Invitation Reservations</span>
            {pendingResCount > 0 && (
              <span className="rounded-full bg-obsidian/40 px-2 py-0.5 text-xs font-semibold">
                {pendingResCount} pending
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("curated")}
            className={`rounded-full px-5 py-2.5 min-h-[44px] text-sm font-medium transition-all flex items-center gap-2 ${
              activeTab === "curated"
                ? "btn-gold"
                : "btn-ghost text-ivory-dim hover:text-ivory"
            }`}
          >
            <span>Curated Bookings ({bookingsRaw.length})</span>
          </button>
        </div>

        {/* TAB 1: Date Invitation Café Reservation Requests */}
        {activeTab === "reservations" && (
          <div className="mt-6">
            {isMigration038Missing ? (
              <MigrationAlertBanner
                migrationId="038"
                migrationFile="db/migrations/038_member_date_invitations_and_reservations.sql"
                featureName="Date Invitation Reservations"
                description="Apply Migration 038 in Supabase to enable member-to-member Date Invitations and café reservation request management."
                onRefresh={refreshRes}
              />
            ) : resError ? (
              <p className="mt-4 text-sm text-rosegold">
                Couldn&apos;t load reservation requests: {resError}
              </p>
            ) : null}

            <div className="glass rounded-2xl p-4 flex flex-wrap items-center gap-3">
              <div className="relative flex items-center w-full sm:w-72">
                <svg
                  aria-hidden
                  className="pointer-events-none absolute left-4 h-4 w-4 text-champagne/90"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" strokeLinecap="round" />
                </svg>
                <input
                  type="search"
                  value={resSearch}
                  onChange={(e) => setResSearch(e.target.value)}
                  placeholder="Search by member or café…"
                  className="search-neon w-full rounded-full pl-10 pr-4 py-2.5 min-h-[44px] text-sm"
                />
              </div>
              <select
                value={resStatusFilter}
                onChange={(e) => setResStatusFilter(e.target.value)}
                className={`${inputCls} w-full sm:w-auto sm:max-w-xs`}
              >
                <option value="all">All statuses</option>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="confirmed">Confirmed</option>
                <option value="rejected">Rejected</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <span className="text-sm text-mist">
                {filteredReservations.length} reservation{" "}
                {filteredReservations.length === 1 ? "request" : "requests"}
              </span>
            </div>

            <div className="glass rounded-3xl mt-6 overflow-hidden">
              {loadingRes ? (
                <div className="p-6 space-y-3">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <Skeleton key={i} className="h-14" />
                  ))}
                </div>
              ) : filteredReservations.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No reservation requests"
                    body="Café reservation requests submitted from accepted Date Invitations appear here for review."
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm min-w-[1000px]">
                    <thead>
                      <tr>
                        <th className={thCls}>Sender &amp; Recipient</th>
                        <th className={thCls}>Café</th>
                        <th className={thCls}>Date &amp; Time</th>
                        <th className={thCls}>Guests</th>
                        <th className={thCls}>Special Requests</th>
                        <th className={thCls}>Submitted</th>
                        <th className={thCls}>Status</th>
                        <th className={thCls}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredReservations.map((r) => {
                        const senderName =
                          r.senderName || userMap.get(r.senderId)?.firstName || "Member";
                        const recipientName =
                          r.recipientName || userMap.get(r.recipientId)?.firstName || "Member";
                        const cafe = cafeMap.get(r.cafeId);
                        return (
                          <tr key={r.id} className={rowCls}>
                            <td className={tdCls}>
                              <p className="text-ivory whitespace-nowrap">
                                {senderName} <span className="text-rosegold">✦</span>{" "}
                                {recipientName}
                              </p>
                              <p className="text-xs text-mist mt-0.5">
                                Requested by{" "}
                                {r.requestedByName ||
                                  userMap.get(r.requestedByUserId)?.firstName ||
                                  "Participant"}
                              </p>
                            </td>
                            <td className={`${tdCls} max-w-[200px]`}>
                              <p className="text-champagne font-medium break-words">{r.cafeName}</p>
                              {(r.cafeCity || cafe?.city) && (
                                <p className="text-xs text-mist">{r.cafeCity || cafe?.city}</p>
                              )}
                            </td>
                            <td className={`${tdCls} text-ivory-dim whitespace-nowrap`}>
                              {r.reservationDate} · {r.preferredTime}
                            </td>
                            <td className={`${tdCls} text-ivory-dim whitespace-nowrap`}>
                              {r.guestCount}
                            </td>
                            <td className={`${tdCls} text-ivory-dim max-w-[220px]`}>
                              <p className="line-clamp-2 break-words text-xs">
                                {r.specialRequests || "—"}
                              </p>
                              {r.adminNote && (
                                <p className="text-[0.7rem] text-champagne/80 mt-1 line-clamp-1">
                                  Note: {r.adminNote}
                                </p>
                              )}
                            </td>
                            <td className={`${tdCls} text-xs text-mist whitespace-nowrap`}>
                              {fmtDate(r.createdAt)}
                            </td>
                            <td className={tdCls}>
                              <Badge tone={RES_STATUS_TONES[r.status]}>{r.status}</Badge>
                            </td>
                            <td className={tdCls}>
                              <button
                                type="button"
                                onClick={() => openManageModal(r)}
                                className="btn-ghost rounded-full px-3.5 py-1.5 text-xs text-champagne hover:text-ivory whitespace-nowrap"
                              >
                                Update status
                              </button>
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
        )}

        {/* TAB 2: Existing Curated Experience Bookings */}
        {activeTab === "curated" && (
          <div className="mt-6">
            {error && <p className="mb-4 text-sm text-rosegold">Couldn&apos;t load bookings: {error}</p>}

            <div className="glass rounded-2xl p-4 flex flex-wrap items-center gap-3">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className={`${inputCls} w-full sm:w-auto sm:max-w-xs`}
              >
                <option value="all">All statuses</option>
                <option value="upcoming">Upcoming</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <span className="text-sm text-mist">{bookings.length} bookings</span>
            </div>

            <div className="glass rounded-3xl mt-6 overflow-hidden">
              {loading ? (
                <div className="p-6 space-y-3">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Skeleton key={i} className="h-14" />
                  ))}
                </div>
              ) : bookings.length === 0 ? (
                <div className="p-6">
                  <EmptyState title="No bookings" body="Confirmed experience bookings appear here." />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm min-w-[960px]">
                    <thead>
                      <tr>
                        <th className={thCls}>Pair</th>
                        <th className={thCls}>Experience</th>
                        <th className={thCls}>Venue</th>
                        <th className={thCls}>When</th>
                        <th className={thCls}>Amount</th>
                        <th className={thCls}>Payment</th>
                        <th className={thCls}>Status</th>
                        <th className={thCls}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bookings.map((b) => {
                        const u = userMap.get(b.userId);
                        const p = b.partnerId ? userMap.get(b.partnerId) : null;
                        const exp = expMap.get(b.experienceId);
                        const cafe = b.cafeId ? cafeMap.get(b.cafeId) : null;
                        return (
                          <tr key={b.id} className={rowCls}>
                            <td className={tdCls}>
                              <p className="text-ivory whitespace-nowrap">
                                {u?.firstName} <span className="text-rosegold">✦</span>{" "}
                                {p?.firstName ?? "—"}
                              </p>
                            </td>
                            <td className={`${tdCls} text-champagne whitespace-nowrap`}>
                              {exp?.title ?? "—"}
                            </td>
                            <td className={`${tdCls} text-ivory-dim max-w-[180px]`}>
                              <p className="line-clamp-1 break-words">{b.venue}</p>
                              {cafe && <p className="text-xs text-mist break-words">{cafe.name}</p>}
                            </td>
                            <td className={`${tdCls} text-ivory-dim whitespace-nowrap`}>
                              {b.date} · {b.time}
                            </td>
                            <td className={`${tdCls} text-ivory-dim whitespace-nowrap`}>
                              {inr(b.amount)}
                            </td>
                            <td className={tdCls}>
                              <Badge tone={PAY_TONES[b.paymentStatus]}>{b.paymentStatus === "not_required" ? "No payment required" : b.paymentStatus}</Badge>
                            </td>
                            <td className={tdCls}>
                              <Badge tone={STATUS_TONES[b.status]}>{b.status}</Badge>
                              <p className="text-xs text-mist mt-1">{fmtDate(b.createdAt)}</p>
                            </td>
                            <td className={tdCls}>
                              <div className="flex flex-wrap gap-2">
                                {b.status === "upcoming" && (
                                  <>
                                    <button
                                      onClick={() => setStatus(b, "completed")}
                                      className="text-xs text-emerald-300 hover:text-emerald-200 whitespace-nowrap"
                                    >
                                      Complete
                                    </button>
                                    <button
                                      onClick={() => setStatus(b, "cancelled")}
                                      className="text-xs text-rosegold hover:text-champagne whitespace-nowrap"
                                    >
                                      Cancel
                                    </button>
                                  </>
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
        )}

        {/* Modal: Admin Update Date Invitation Reservation Status */}
        <Modal
          open={!!manageTarget}
          title={manageTarget ? `Manage Reservation — ${manageTarget.cafeName}` : ""}
          onClose={() => !updatingRes && setManageTarget(null)}
        >
          {manageTarget && (
            <div className="space-y-4">
              <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-4 space-y-1.5 text-sm">
                <p className="text-ivory font-medium">
                  {manageTarget.senderName || userMap.get(manageTarget.senderId)?.firstName || "Sender"}{" "}
                  <span className="text-rosegold">✦</span>{" "}
                  {manageTarget.recipientName ||
                    userMap.get(manageTarget.recipientId)?.firstName ||
                    "Recipient"}
                </p>
                <p className="text-xs text-champagne">
                  {manageTarget.cafeName} · {manageTarget.reservationDate} ·{" "}
                  {manageTarget.preferredTime} · {manageTarget.guestCount}{" "}
                  {manageTarget.guestCount === 1 ? "guest" : "guests"}
                </p>
                {manageTarget.specialRequests && (
                  <p className="text-xs text-mist pt-1">
                    Special requests: {manageTarget.specialRequests}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs uppercase tracking-[0.18em] text-mist mb-1.5">
                  Reservation status
                </label>
                <select
                  value={nextResStatus}
                  onChange={(e) =>
                    setNextResStatus(e.target.value as DateInvitationReservationStatus)
                  }
                  className={inputCls}
                >
                  <option value="pending">Pending</option>
                  <option value="approved">Approved</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="rejected">Rejected</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>

              <div>
                <label className="block text-xs uppercase tracking-[0.18em] text-mist mb-1.5">
                  Admin note to participants (optional)
                </label>
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={nextAdminNote}
                  onChange={(e) => setNextAdminNote(e.target.value)}
                  placeholder="Table confirmation reference, arrival details, or reason for rejection…"
                  className={`${inputCls} resize-none`}
                />
              </div>

              <p className="text-xs text-mist">
                Both participants will receive a persistent in-app notification when the status changes.
              </p>

              <div className="flex flex-wrap justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setManageTarget(null)}
                  disabled={updatingRes}
                  className="btn-ghost rounded-full px-5 py-2.5 text-sm min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={submitReservationStatus}
                  disabled={updatingRes}
                  className="btn-gold rounded-full px-6 py-2.5 text-sm font-medium min-h-[44px] disabled:opacity-50"
                >
                  {updatingRes ? "Updating…" : "Save Status"}
                </button>
              </div>
            </div>
          )}
        </Modal>

        {/* Modal: Cancel Curated Booking */}
        {cancelTarget && (
          <Modal open={!!cancelTarget} title="Cancel Booking" onClose={() => setCancelTarget(null)}>
            <div className="space-y-4">
              <p className="text-sm text-ivory-dim">
                Are you sure you want to cancel the booking at{" "}
                <span className="text-ivory font-medium">{cancelTarget.venue}</span> on{" "}
                <span className="text-champagne font-medium">{cancelTarget.date}</span> at{" "}
                <span className="text-champagne font-medium">{cancelTarget.time}</span>?
              </p>
              <p className="text-xs text-mist">
                Both participants will be notified in-app immediately.
              </p>
              <div className="flex flex-wrap justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setCancelTarget(null)}
                  disabled={inFlight}
                  className="btn-ghost rounded-xl px-5 py-2.5 text-sm min-h-[44px]"
                >
                  Keep Booking
                </button>
                <button
                  type="button"
                  onClick={confirmCancel}
                  disabled={inFlight}
                  className="rounded-xl px-5 py-2.5 text-sm font-medium bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 border border-rose-500/30 transition-colors disabled:opacity-50 min-h-[44px]"
                >
                  {inFlight ? "Cancelling..." : "Confirm Cancellation"}
                </button>
              </div>
            </div>
          </Modal>
        )}
      </div>
    </div>
  );
}