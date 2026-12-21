import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, CreditCard, Eye, Mail, Search, ShieldCheck } from "lucide-react";
import type {
  Cafe,
  DateBooking,
  DateExperience,
  DateInvitationReservation,
  Payment,
  UserProfile,
} from "../../lib/types";
import { useAsync, useBackend } from "../../lib/data";
import { useAuth } from "../../context/AuthContext";
import { Badge, EmptyState, Modal, SectionHead, Skeleton, inputCls } from "../../components/ui";
import { MigrationAlertBanner } from "../../components/MigrationAlertBanner";
import {
  buildUnifiedAdminReservations,
  filterAndSortAdminReservations,
  formatPaymentStatusLabel,
  formatReservationStatusLabel,
  paymentStatusTone,
  reservationStatusTone,
  type AdminReservationSort,
  type AdminUnifiedReservation,
  type NormalizedPaymentStatus,
  type NormalizedReservationStatus,
} from "../../lib/reservationCheckout";
import { fmtDate, inr, rowCls, tdCls, thCls } from "./_util";

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function Bookings() {
  const { session } = useAuth();
  const db = useBackend();
  const actor = session?.userId ?? "admin-1";

  // Search, Filters, Sorting, and Read-Only Detail Modal
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<
    "all" | "table_reservation" | "experience" | "date_invitation"
  >("all");
  const [reservationStatusFilter, setReservationStatusFilter] = useState<
    "all" | NormalizedReservationStatus
  >("all");
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<
    "all" | NormalizedPaymentStatus
  >("all");
  const [sort, setSort] = useState<AdminReservationSort>("newest");
  const [selectedItem, setSelectedItem] = useState<AdminUnifiedReservation | null>(null);

  const { data: bookingsRaw, loading: loadingBookings, error: bookingsError, refresh: refreshBookings } = useAsync(
    (b) => b.allBookings(),
    [db],
    [] as DateBooking[],
  );
  const {
    data: invitationResRaw,
    loading: loadingInvRes,
    error: invResError,
    refresh: refreshInvRes,
  } = useAsync(
    (b) => b.adminListInvitationReservations(actor),
    [db, actor],
    [] as DateInvitationReservation[],
  );
  const { data: paymentsRaw, refresh: refreshPayments } = useAsync(
    (b) => b.allPayments(),
    [db],
    [] as Payment[],
  );
  const { data: users } = useAsync((b) => b.allUsers(), [db], [] as UserProfile[]);
  const { data: cafes } = useAsync((b) => b.listCafes(), [db], [] as Cafe[]);
  const { data: experiences } = useAsync((b) => b.listExperiences(), [db], [] as DateExperience[]);

  useEffect(() => db.subscribe("bookings", refreshBookings), [db, refreshBookings]);
  useEffect(() => db.subscribe("invitation_reservations", refreshInvRes), [db, refreshInvRes]);
  useEffect(() => db.subscribe("payments", refreshPayments), [db, refreshPayments]);

  const unified = useMemo(
    () =>
      buildUnifiedAdminReservations({
        bookings: bookingsRaw,
        invitationReservations: invitationResRaw,
        users,
        experiences,
        cafes,
        payments: paymentsRaw,
      }),
    [bookingsRaw, invitationResRaw, users, experiences, cafes, paymentsRaw],
  );

  const filtered = useMemo(
    () =>
      filterAndSortAdminReservations(unified, {
        search,
        typeFilter,
        reservationStatus: reservationStatusFilter,
        paymentStatus: paymentStatusFilter,
        sort,
      }),
    [unified, search, typeFilter, reservationStatusFilter, paymentStatusFilter, sort],
  );

  const kpis = useMemo(() => {
    const confirmedCount = unified.filter(
      (r) => r.reservationStatus === "confirmed" || r.reservationStatus === "completed",
    ).length;
    const unpaidCount = unified.filter(
      (r) => r.paymentStatus === "pending" || r.paymentStatus === "failed",
    ).length;
    const paidRevenue = unified
      .filter((r) => r.paymentStatus === "paid")
      .reduce((acc, r) => acc + r.paymentAmount, 0);
    return {
      total: unified.length,
      confirmedCount,
      unpaidCount,
      paidRevenue,
    };
  }, [unified]);

  const isMigration038Missing = Boolean(
    invResError && invResError.includes("MIGRATION_REQUIRED:038"),
  );
  const loading = loadingBookings || loadingInvRes;

  return (
    <div className="px-0 sm:px-5 pb-16 sm:pb-24 pt-4 sm:pt-10 md:pt-14">
      <div className="max-w-7xl mx-auto">
        <SectionHead
          kicker="Automated Reservation & Payment Tracking"
          title="Reservation History"
          sub="Unified live history of all Table Reservations, Experience Reservations, and Date Invitation Reservations. Reservations confirm automatically upon verified payment."
          align="left"
        />

        {/* Automated System Status Banner */}
        <div className="mt-5 rounded-2xl bg-emerald-500/10 border border-emerald-400/25 px-4 py-3 flex flex-wrap items-center gap-3 text-xs text-emerald-100">
          <ShieldCheck size={16} className="text-emerald-300 shrink-0" />
          <span>
            <strong>Reservation History Active:</strong> Unified live history of confirmed and historical Table Reservations, Experience Reservations, and Date Invitation Reservations. Direct UPI checkout is available. Table reservations appear here automatically after successful automated payment-proof checks.
          </span>
        </div>

        {/* Migration Alerts / Errors */}
        {isMigration038Missing ? (
          <div className="mt-4">
            <MigrationAlertBanner
              migrationId="038"
              migrationFile="db/migrations/038_member_date_invitations_and_reservations.sql"
              featureName="Date Invitation Reservations"
              description="Apply Migrations 038 and 047 in Supabase to track Date Invitation reservation payments alongside Experience bookings."
              onRefresh={refreshInvRes}
            />
          </div>
        ) : invResError && !invResError.includes("connected Datevra backend") ? (
          <p className="mt-4 text-sm text-rosegold">
            Couldn&apos;t load Date Invitation reservations: {invResError}
          </p>
        ) : null}

        {bookingsError && (
          <p className="mt-4 text-sm text-rosegold">
            Couldn&apos;t load table and experience reservations: {bookingsError}
          </p>
        )}

        {/* KPI Summary Cards */}
        <div className="mt-6 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="glass rounded-2xl p-4 border border-white/10">
            <p className="text-[0.65rem] uppercase tracking-[0.2em] text-mist">
              Total Reservations
            </p>
            <p className="font-display text-2xl sm:text-3xl text-ivory mt-1 tabular-nums">
              {kpis.total}
            </p>
          </div>
          <div className="glass rounded-2xl p-4 border border-emerald-400/20">
            <p className="text-[0.65rem] uppercase tracking-[0.2em] text-emerald-300/90">
              Auto-Confirmed
            </p>
            <p className="font-display text-2xl sm:text-3xl text-emerald-300 mt-1 tabular-nums">
              {kpis.confirmedCount}
            </p>
          </div>
          <div className="glass rounded-2xl p-4 border border-champagne/20">
            <p className="text-[0.65rem] uppercase tracking-[0.2em] text-champagne/90">
              Pending / Failed Pay
            </p>
            <p className="font-display text-2xl sm:text-3xl text-champagne mt-1 tabular-nums">
              {kpis.unpaidCount}
            </p>
          </div>
          <div className="glass rounded-2xl p-4 border border-rosegold/25">
            <p className="text-[0.65rem] uppercase tracking-[0.2em] text-rosegold">
              Verified Revenue
            </p>
            <p className="font-display text-2xl sm:text-3xl text-ivory mt-1 tabular-nums">
              {inr(kpis.paidRevenue)}
            </p>
          </div>
        </div>

        {/* Search, Filter & Sort Toolbar */}
        <div className="mt-6 glass rounded-2xl p-4 space-y-3">
          <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center">
            <div className="relative flex items-center flex-1 min-w-0">
              <Search
                aria-hidden="true"
                size={16}
                className="pointer-events-none absolute left-4 text-champagne/90"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by reservation ID, member name, email, venue, date, or payment reference…"
                className="search-neon w-full rounded-full pl-10 pr-4 py-2.5 min-h-[44px] text-sm"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
              <select
                aria-label="Filter by reservation type"
                value={typeFilter}
                onChange={(e) =>
                  setTypeFilter(
                    e.target.value as
                      | "all"
                      | "table_reservation"
                      | "experience"
                      | "date_invitation",
                  )
                }
                className={`${inputCls} !py-2 text-xs`}
              >
                <option value="all">All Types</option>
                <option value="table_reservation">Table Reservation</option>
                <option value="experience">Experience</option>
                <option value="date_invitation">Date Invitation</option>
              </select>

              <select
                aria-label="Filter by reservation status"
                value={reservationStatusFilter}
                onChange={(e) =>
                  setReservationStatusFilter(
                    e.target.value as "all" | NormalizedReservationStatus,
                  )
                }
                className={`${inputCls} !py-2 text-xs`}
              >
                <option value="all">All Res. Statuses</option>
                <option value="confirmed">Confirmed</option>
                <option value="pending">Payment Pending</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
              </select>

              <select
                aria-label="Filter by payment status"
                value={paymentStatusFilter}
                onChange={(e) =>
                  setPaymentStatusFilter(e.target.value as "all" | NormalizedPaymentStatus)
                }
                className={`${inputCls} !py-2 text-xs`}
              >
                <option value="all">All Pay Statuses</option>
                <option value="paid">Payment Successful</option>
                <option value="pending">Payment Pending</option>
                <option value="failed">Payment Failed</option>
                <option value="refunded">Refunded</option>
                <option value="not_required">Complimentary</option>
              </select>

              <select
                aria-label="Sort reservations"
                value={sort}
                onChange={(e) => setSort(e.target.value as AdminReservationSort)}
                className={`${inputCls} !py-2 text-xs`}
              >
                <option value="newest">Newest Created</option>
                <option value="oldest">Oldest Created</option>
                <option value="booking_date">Booking Date</option>
                <option value="amount_desc">Highest Amount</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-mist">
            <span>
              Showing <strong className="text-ivory">{filtered.length}</strong> of{" "}
              <strong className="text-ivory">{unified.length}</strong> reservations
            </span>
            {(search ||
              typeFilter !== "all" ||
              reservationStatusFilter !== "all" ||
              paymentStatusFilter !== "all") && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setTypeFilter("all");
                  setReservationStatusFilter("all");
                  setPaymentStatusFilter("all");
                }}
                className="text-rosegold hover:text-champagne transition-colors"
              >
                Reset filters
              </button>
            )}
          </div>
        </div>

        {/* Unified Reservation History Table */}
        <div className="glass rounded-3xl mt-6 overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No reservations found"
                body={
                  search ||
                  typeFilter !== "all" ||
                  reservationStatusFilter !== "all" ||
                  paymentStatusFilter !== "all"
                    ? "Try adjusting your search query or filters."
                    : "Table reservations, experience reservations, and Date Invitation reservations will appear here automatically."
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[1320px]">
                <thead>
                  <tr>
                    <th className={thCls}>Reservation ID</th>
                    <th className={thCls}>Member &amp; Email</th>
                    <th className={thCls}>Type</th>
                    <th className={thCls}>Experience / Venue Details</th>
                    <th className={thCls}>Date, Time &amp; Guests</th>
                    <th className={thCls}>Payment Amount &amp; Ref</th>
                    <th className={thCls}>Payment Status</th>
                    <th className={thCls}>Reservation Status</th>
                    <th className={thCls}>Created / Confirmed</th>
                    <th className={thCls}>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((item) => (
                    <tr key={`${item.reservationType}-${item.id}`} className={rowCls}>
                      {/* 1. Reservation ID */}
                      <td className={`${tdCls} font-mono text-xs text-champagne whitespace-nowrap`}>
                        {item.id.length > 14 ? `${item.id.slice(0, 12)}…` : item.id}
                      </td>

                      {/* 2 & 3. User name & email */}
                      <td className={tdCls}>
                        <p className="text-ivory font-medium whitespace-nowrap">{item.userName}</p>
                        <p className="text-xs text-mist break-all max-w-[200px]">
                          {item.userEmail}
                        </p>
                      </td>

                      {/* 4. Reservation type */}
                      <td className={tdCls}>
                        <Badge tone={item.reservationType === "date_invitation" ? "rose" : "gold"}>
                          {item.reservationType === "table_reservation"
                            ? "Table"
                            : item.reservationType === "experience"
                              ? "Experience"
                              : "Date Invite"}
                        </Badge>
                      </td>

                      {/* 5. Experience or Date Invitation details */}
                      <td className={`${tdCls} max-w-[240px]`}>
                        <p className="text-ivory font-medium line-clamp-1 break-words">
                          {item.detailsTitle}
                        </p>
                        <p className="text-xs text-mist line-clamp-1 break-words">
                          {item.venue}
                          {item.city && !item.venue.toLowerCase().includes(item.city.toLowerCase())
                            ? `, ${item.city}`
                            : ""}
                        </p>
                      </td>

                      {/* 6, 7, 8. Booking date, time, participants */}
                      <td className={`${tdCls} text-ivory-dim whitespace-nowrap`}>
                        <p>{item.bookingDate}</p>
                        <p className="text-xs text-mist">
                          {item.bookingTime} · {item.participants}{" "}
                          {item.participants === 1 ? "participant" : "participants"}
                        </p>
                      </td>

                      {/* 10 & 11. Payment amount & reference */}
                      <td className={`${tdCls} whitespace-nowrap`}>
                        <p className="text-champagne font-semibold tabular-nums">
                          {inr(item.paymentAmount)}
                        </p>
                        <p className="text-[0.7rem] font-mono text-mist">
                          {item.paymentReference || "—"}
                        </p>
                      </td>

                      {/* 12. Payment status */}
                      <td className={tdCls}>
                        <Badge tone={paymentStatusTone(item.paymentStatus)}>
                          {formatPaymentStatusLabel(item.paymentStatus)}
                        </Badge>
                      </td>

                      {/* 13. Reservation status */}
                      <td className={tdCls}>
                        <Badge tone={reservationStatusTone(item.reservationStatus)}>
                          {formatReservationStatusLabel(item.reservationStatus)}
                        </Badge>
                        {item.confirmationEmailSentAt && (
                          <p className="text-[0.68rem] text-emerald-300/85 mt-1 whitespace-nowrap">
                            ✓ Email sent
                          </p>
                        )}
                        {!item.confirmationEmailSentAt && item.confirmationEmailError && (
                          <p className="text-[0.68rem] text-rosegold mt-1 whitespace-nowrap">
                            Email logged error
                          </p>
                        )}
                      </td>

                      {/* 9 & 14. Creation date/time & Confirmation timestamp */}
                      <td className={`${tdCls} text-xs text-mist whitespace-nowrap`}>
                        <p>Created: {fmtDate(item.createdAt)}</p>
                        <p className="text-emerald-300/80 mt-0.5">
                          Confirmed: {item.confirmedAt ? fmtDate(item.confirmedAt) : "—"}
                        </p>
                      </td>

                      {/* Read-only details inspector (NO manual approval buttons) */}
                      <td className={tdCls}>
                        <button
                          type="button"
                          onClick={() => setSelectedItem(item)}
                          className="btn-ghost rounded-full px-3 py-1.5 text-xs text-champagne hover:text-ivory inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Eye size={13} />
                          View
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Read-Only Full Reservation & Payment Audit Modal */}
        <Modal
          open={Boolean(selectedItem)}
          onClose={() => setSelectedItem(null)}
          title={selectedItem ? `Reservation Details · ${selectedItem.reservationTypeLabel}` : ""}
          wide
        >
          {selectedItem && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={reservationStatusTone(selectedItem.reservationStatus)}>
                  {formatReservationStatusLabel(selectedItem.reservationStatus)}
                </Badge>
                <Badge tone={paymentStatusTone(selectedItem.paymentStatus)}>
                  {formatPaymentStatusLabel(selectedItem.paymentStatus)}
                </Badge>
                <Badge tone={selectedItem.reservationType === "date_invitation" ? "rose" : "gold"}>
                  {selectedItem.reservationTypeLabel}
                </Badge>
              </div>

              <div className="glass rounded-2xl p-4 sm:p-5 border border-white/10 space-y-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">Reservation ID</span>
                  <span className="font-mono text-xs text-champagne break-all">
                    {selectedItem.id}
                  </span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">User Name</span>
                  <span className="text-ivory font-medium">{selectedItem.userName}</span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">User Email</span>
                  <span className="text-ivory break-all">{selectedItem.userEmail}</span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">
                    Experience / Booking Details
                  </span>
                  <span className="text-ivory font-semibold text-right break-words">
                    {selectedItem.detailsTitle}
                  </span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">Venue</span>
                  <span className="text-ivory text-right break-words">
                    {selectedItem.venue}
                    {selectedItem.city ? `, ${selectedItem.city}` : ""}
                  </span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">
                    Booking Date &amp; Time
                  </span>
                  <span className="text-ivory font-medium">
                    {selectedItem.bookingDate} · {selectedItem.bookingTime}
                  </span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">Participants</span>
                  <span className="text-ivory">
                    {selectedItem.participants}{" "}
                    {selectedItem.participants === 1 ? "participant" : "participants"}
                    {selectedItem.partnerName ? ` (with ${selectedItem.partnerName})` : ""}
                  </span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist inline-flex items-center gap-1.5">
                    <CreditCard size={13} className="text-champagne" />
                    Payment Amount
                  </span>
                  <span className="text-champagne font-semibold tabular-nums">
                    {inr(selectedItem.paymentAmount)}
                  </span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">
                    Payment Reference
                  </span>
                  <span className="font-mono text-xs text-ivory break-all">
                    {selectedItem.paymentReference || "Not yet paid"}
                  </span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist">
                    Created Timestamp
                  </span>
                  <span className="text-xs text-mist">{fmtDateTime(selectedItem.createdAt)}</span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist inline-flex items-center gap-1.5">
                    <CheckCircle2 size={13} className="text-emerald-300" />
                    Confirmed Timestamp
                  </span>
                  <span className="text-xs text-emerald-300">
                    {fmtDateTime(selectedItem.confirmedAt)}
                  </span>
                </div>

                <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2.5">
                  <span className="text-xs uppercase tracking-wider text-mist inline-flex items-center gap-1.5">
                    <Mail size={13} className="text-rosegold" />
                    Confirmation Email Status
                  </span>
                  <span className="text-xs text-right">
                    {selectedItem.confirmationEmailSentAt ? (
                      <span className="text-emerald-300">
                        Sent {fmtDateTime(selectedItem.confirmationEmailSentAt)}
                      </span>
                    ) : selectedItem.confirmationEmailError ? (
                      <span className="text-rosegold break-words">
                        Error logged: {selectedItem.confirmationEmailError}
                      </span>
                    ) : (
                      <span className="text-mist">Pending verified payment</span>
                    )}
                  </span>
                </div>

                {selectedItem.specialRequests && (
                  <div className="pt-1">
                    <span className="text-xs uppercase tracking-wider text-mist block mb-1">
                      Special Requests
                    </span>
                    <p className="text-xs text-ivory-dim bg-black/25 rounded-xl p-3 break-words">
                      {selectedItem.specialRequests}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setSelectedItem(null)}
                  className="btn-ghost rounded-full px-6 py-2.5 min-h-[44px] text-sm"
                >
                  Close
                </button>
              </div>
            </div>
          )}
        </Modal>
      </div>
    </div>
  );
}