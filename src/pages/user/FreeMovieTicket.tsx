import { useCallback, useEffect, useState } from "react";
import {
  Ticket,
  Clock3,
  CheckCircle2,
  AlertCircle,
  BadgeCheck,
  XCircle,
} from "lucide-react";
import kingPosterAvif from "../../assets/images/king_official_poster.avif";
import kingPosterJpg from "../../assets/images/king_official_poster.jpg";
import { useAuth } from "../../context/AuthContext";
import { getSupabase } from "../../lib/supabase";
import KingMovieTicketCard from "../../components/KingMovieTicketCard";
import {
  isTicketIssued,
  type MovieTicketRequestRecord,
} from "../../lib/movieTicket";

const STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Puducherry",
  "Chandigarh",
  "Andaman and Nicobar Islands",
  "Lakshadweep",
  "Dadra and Nagar Haveli and Daman and Diu",
];

const labels = {
  pending: "Pending review",
  approved: "Approved",
  rejected: "Not approved",
  ticket_sent: "Ticket confirmed",
};

const INFO_CARDS = [
  ["Ticket benefit", "Complimentary KING movie ticket"],
  ["For Datevra members", "Exclusive member request"],
  ["Limited availability", "Subject to approval and seats"],
] as const;

export default function FreeMovieTicket() {
  const { user, session } = useAuth();
  const sb = getSupabase();

  const [rows, setRows] = useState<MovieTicketRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [state, setState] = useState("");

  useEffect(() => {
    setName([user?.firstName, user?.lastName].filter(Boolean).join(" "));
    setPhone(user?.phone ?? "");
    setEmail(user?.email ?? "");
  }, [user]);

  const load = useCallback(async () => {
    if (!sb || !session?.userId) {
      setLoading(false);
      return;
    }
    const { data, error: fetchError } = await sb
      .from("movie_ticket_requests")
      .select("*")
      .eq("user_id", session.userId)
      .order("created_at", { ascending: false });
    if (fetchError) setError(fetchError.message);
    else setRows((data ?? []) as MovieTicketRequestRecord[]);
    setLoading(false);
  }, [sb, session?.userId]);

  useEffect(() => {
    void load();
    if (!sb || !session?.userId) return;
    const ch = sb
      .channel(`member-movie-ticket-${session.userId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "movie_ticket_requests",
          filter: `user_id=eq.${session.userId}`,
        },
        () => void load(),
      )
      .subscribe();
    return () => {
      void sb.removeChannel(ch);
    };
  }, [load, sb, session?.userId]);

  const active = rows.some(
    (r) => r.status === "pending" || r.status === "approved",
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setOk(false);
    if (!sb || !session?.userId) {
      setError("Please sign in again.");
      return;
    }
    setBusy(true);
    const { data, error: insertError } = await sb
      .from("movie_ticket_requests")
      .insert({
        user_id: session.userId,
        event_slug: "king-movie-ticket",
        event_title: "KING",
        full_name: name.trim(),
        phone: phone.trim(),
        email: email.trim(),
        state,
      })
      .select("*")
      .single();
    setBusy(false);
    if (insertError) {
      setError(
        insertError.code === "23505"
          ? "You already have an active request. Check its status below."
          : insertError.message,
      );
      return;
    }
    setRows((p) => [
      data as MovieTicketRequestRecord,
      ...p.filter((x) => x.id !== (data as MovieTicketRequestRecord).id),
    ]);
    setOk(true);
  };

  const latest = rows[0];
  const latestIssued = isTicketIssued(latest);

  return (
    <div className="w-full max-w-6xl mx-auto space-y-5 sm:space-y-6 pb-[calc(6.5rem+env(safe-area-inset-bottom))] lg:pb-12 overflow-x-clip">
      {/* Hero section: compact headings + king-size 100% opaque portrait KING poster */}
      <section className="w-full rounded-[1.75rem] border border-rosegold/40 bg-[#100816] opacity-100 p-4 sm:p-6 lg:p-8 shadow-[0_20px_52px_-24px_rgba(0,0,0,0.92)]">
        <div className="flex flex-col items-center text-center gap-4 sm:gap-5">
          {/* Compact header block above the poster */}
          <div className="space-y-2 max-w-2xl mx-auto">
            <p className="text-[11px] font-medium uppercase tracking-[0.26em] text-champagne">
              Exclusive for Datevra family
            </p>
            <h1 className="font-display text-[clamp(1.65rem,3.4vw,2.4rem)] leading-[1.12] font-semibold text-ivory">
              Get a <span className="italic text-rosegold">Free</span> Movie Ticket
            </h1>
            <p className="text-[clamp(0.84rem,1.4vw,0.95rem)] leading-relaxed text-ivory-dim">
              Watch Shah Rukh Khan in{" "}
              <strong className="font-semibold text-champagne">KING</strong> — on us. Limited seats. Submit a request for review.
            </p>
            <div className="pt-1.5">
              <a
                href="#claim-ticket"
                className="inline-flex items-center justify-center rounded-full px-6 py-2.5 btn-gold text-sm font-semibold"
              >
                Claim your ticket →
              </a>
            </div>
          </div>

          {/* King-size portrait official KING poster — 100% opacity, object-contain, zero overlays, zero cropping */}
          <div className="w-[min(100%,360px)] sm:w-[clamp(300px,46vw,430px)] lg:w-[clamp(340px,36vw,440px)] aspect-[661/805] rounded-2xl border border-rosegold/45 bg-[#0b0612] overflow-hidden shadow-[0_24px_60px_-20px_rgba(0,0,0,0.98)] opacity-100 mx-auto flex items-center justify-center">
            {!posterFailed ? (
              <picture className="block h-full w-full opacity-100">
                <source srcSet={kingPosterAvif} type="image/avif" />
                <img
                  src={kingPosterJpg}
                  alt="Official KING movie poster featuring Shah Rukh Khan"
                  width={661}
                  height={805}
                  fetchPriority="high"
                  decoding="async"
                  onError={() => setPosterFailed(true)}
                  className="block h-full w-full object-contain opacity-100"
                />
              </picture>
            ) : (
              <div className="h-full w-full flex flex-col items-center justify-center bg-[#0b0612] p-6 text-center">
                <p className="text-xs uppercase tracking-[0.22em] text-rosegold">
                  Official Poster
                </p>
                <p className="font-display text-4xl font-bold tracking-[0.2em] text-ivory mt-2">
                  KING
                </p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Three static info boxes — solid dark purple with rose-gold borders, 100% readable */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-3.5">
        {INFO_CARDS.map(([title, copy]) => (
          <div
            key={title}
            className="min-w-0 rounded-2xl border border-rosegold/35 bg-[#120918] opacity-100 p-4 sm:p-5"
          >
            <p className="text-[11px] font-medium tracking-[0.16em] text-rosegold uppercase">
              {title}
            </p>
            <p className="text-sm text-ivory mt-1.5 leading-snug">{copy}</p>
          </div>
        ))}
      </div>

      {/* Balanced two-column Request Form + Status / Static Ticket Pass */}
      <section
        id="claim-ticket"
        className={`grid grid-cols-1 gap-4 sm:gap-5 items-start scroll-mt-24 ${
          latestIssued
            ? "lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)]"
            : "lg:grid-cols-[minmax(0,1fr)_minmax(0,0.88fr)]"
        }`}
      >
        {/* Left Column: Request Form */}
        <form
          onSubmit={submit}
          className="min-w-0 rounded-3xl border border-rosegold/35 bg-[#120918] opacity-100 p-5 sm:p-6 lg:p-7 space-y-4"
        >
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.25em] text-rosegold">
              Request form
            </p>
            <h2 className="font-display text-[clamp(1.4rem,2.4vw,1.75rem)] leading-tight text-ivory mt-1">
              Claim your free ticket
            </h2>
            <p className="text-xs text-mist mt-1 leading-relaxed">
              Submission is a request, not a confirmed ticket.
            </p>
          </div>

          {(
            [
              ["Full name", name, setName, "text", 100],
              ["Phone number", phone, setPhone, "tel", 100],
              ["Email address", email, setEmail, "email", 254],
            ] as const
          ).map(([label, value, set, type, maxLen]) => (
            <label key={label} className="block text-sm text-ivory">
              {label}
              <input
                required
                type={type}
                value={value}
                onChange={(e) => set(e.target.value)}
                maxLength={maxLen}
                className="mt-1.5 w-full input-lux rounded-xl px-4 py-3 text-base sm:text-sm"
              />
            </label>
          ))}

          <label className="block text-sm text-ivory">
            State
            <select
              required
              value={state}
              onChange={(e) => setState(e.target.value)}
              className="mt-1.5 w-full input-lux rounded-xl px-4 py-3 bg-[#160d20] text-base sm:text-sm"
            >
              <option value="">Select your state</option>
              {STATES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>

          {error && (
            <p role="alert" className="text-sm text-rose-300 flex gap-2 leading-snug">
              <AlertCircle size={18} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}
          {ok && (
            <p className="text-sm text-emerald-300 flex gap-2 leading-snug">
              <CheckCircle2 size={18} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>Request submitted. Track it in the panel beside this form.</span>
            </p>
          )}

          <button
            disabled={busy || active}
            className="w-full btn-gold rounded-full py-3 font-semibold disabled:opacity-50"
          >
            {busy
              ? "Submitting…"
              : active
                ? "Request already under review"
                : "Submit request →"}
          </button>
        </form>

        {/* Right Column: Your request status / Issued static ticket pass */}
        <div className="min-w-0 space-y-4">
          {loading ? (
            <div className="rounded-3xl border border-rosegold/35 bg-[#120918] opacity-100 p-5 sm:p-6 lg:p-7 space-y-4">
              <div className="flex items-center gap-3">
                <Ticket className="text-rosegold shrink-0" size={24} aria-hidden="true" />
                <h2 className="font-display text-[clamp(1.3rem,2.2vw,1.6rem)] leading-tight text-ivory">
                  Your request status
                </h2>
              </div>
              <p className="text-sm text-mist">Loading…</p>
            </div>
          ) : latestIssued && latest ? (
            <div className="space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Ticket className="text-rosegold shrink-0" size={22} aria-hidden="true" />
                  <h2 className="font-display text-[clamp(1.3rem,2.2vw,1.6rem)] leading-tight text-ivory truncate">
                    Your request status
                  </h2>
                </div>
                <span className="shrink-0 text-xs text-emerald-300 font-medium">
                  {labels[latest.status]}
                </span>
              </div>
              <KingMovieTicketCard request={latest} notchBgClassName="bg-[#150a13]" />
            </div>
          ) : (
            <div className="rounded-3xl border border-rosegold/35 bg-[#120918] opacity-100 p-5 sm:p-6 lg:p-7 space-y-4">
              <div className="flex items-center gap-3">
                <Ticket className="text-rosegold shrink-0" size={24} aria-hidden="true" />
                <h2 className="font-display text-[clamp(1.3rem,2.2vw,1.6rem)] leading-tight text-ivory">
                  Your request status
                </h2>
              </div>

              {latest ? (
                <div className="rounded-2xl border border-rosegold/25 bg-[#0d0612] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <b className="text-ivory">
                      {latest.event_title} · Movie ticket
                    </b>
                    <span
                      className={`text-xs font-medium ${
                        latest.status === "rejected"
                          ? "text-rose-300"
                          : latest.status === "approved"
                            ? "text-sky-300"
                            : "text-champagne"
                      }`}
                    >
                      {labels[latest.status]}
                    </span>
                  </div>
                  <p className="text-xs text-mist">
                    Submitted {new Date(latest.created_at).toLocaleString("en-IN")}
                  </p>
                  {latest.status === "pending" && (
                    <p className="text-sm text-ivory-dim flex items-start gap-2 leading-relaxed">
                      <Clock3
                        size={16}
                        className="shrink-0 mt-0.5 text-champagne"
                        aria-hidden="true"
                      />
                      <span>
                        Your request is under manual review. Ticket details will appear here once approved and issued.
                      </span>
                    </p>
                  )}
                  {latest.status === "approved" && (
                    <p className="text-sm text-sky-200 flex items-start gap-2 leading-relaxed">
                      <BadgeCheck
                        size={16}
                        className="shrink-0 mt-0.5 text-sky-300"
                        aria-hidden="true"
                      />
                      <span>
                        Your request has been approved! Your digital movie ticket and QR pass will appear here once our team finishes issuing your seat details.
                      </span>
                    </p>
                  )}
                  {latest.status === "rejected" && (
                    <p className="text-sm text-rose-200 flex items-start gap-2 leading-relaxed">
                      <XCircle
                        size={16}
                        className="shrink-0 mt-0.5 text-rose-300"
                        aria-hidden="true"
                      />
                      <span>This request was not approved.</span>
                    </p>
                  )}
                  {latest.admin_note && (
                    <p className="text-sm text-ivory-dim border-t border-white/10 pt-2.5 leading-relaxed">
                      {latest.admin_note}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-sm text-mist leading-relaxed">
                  No request yet. Complete the form to request your ticket.
                </p>
              )}

              <p className="text-xs text-mist flex gap-2 leading-relaxed">
                <Clock3 size={16} className="shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Our team reviews requests manually. Ticket details appear here after issuance.
                </span>
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}