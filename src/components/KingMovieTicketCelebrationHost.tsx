import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { getSupabase } from "../lib/supabase";
import {
  KING_TICKET_REVEAL_EVENT,
  isTicketIssued,
  markTicketRevealSeen,
  shouldAutoPlayTicketReveal,
  type MovieTicketRequestRecord,
} from "../lib/movieTicket";
import KingMovieTicketRevealOverlay from "./KingMovieTicketRevealOverlay";

/**
 * Global authenticated member host (mounted inside UserShell beside DateOfferCelebrationHost).
 * Watches `public.movie_ticket_requests` on load and via Supabase Realtime so that a newly
 * approved & issued KING ticket triggers the full-screen ~5.6s reveal animation exactly once,
 * regardless of which member page the user is viewing. Never writes to the database.
 */
export default function KingMovieTicketCelebrationHost() {
  const { session } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const sb = getSupabase();

  const [activeTicket, setActiveTicket] = useState<MovieTicketRequestRecord | null>(null);
  const [isReplay, setIsReplay] = useState(false);

  const userId = session?.userId ?? null;

  const checkForNewIssuedTicket = useCallback(async () => {
    if (!sb || !userId) return;
    const { data, error } = await sb
      .from("movie_ticket_requests")
      .select("*")
      .eq("user_id", userId)
      .eq("status", "ticket_sent")
      .order("created_at", { ascending: false })
      .limit(5);

    if (error || !data || data.length === 0) return;

    const rows = data as MovieTicketRequestRecord[];
    const unseen = rows.find((row) => shouldAutoPlayTicketReveal(userId, row));
    if (!unseen) return;

    markTicketRevealSeen(userId, unseen);
    setIsReplay(false);
    setActiveTicket(unseen);
  }, [sb, userId]);

  useEffect(() => {
    if (!sb || !userId) {
      setActiveTicket(null);
      return;
    }

    void checkForNewIssuedTicket();

    const channel = sb
      .channel(`global-king-ticket-reveal-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "movie_ticket_requests",
          filter: `user_id=eq.${userId}`,
        },
        () => {
          void checkForNewIssuedTicket();
        },
      )
      .subscribe();

    return () => {
      void sb.removeChannel(channel);
    };
  }, [sb, userId, checkForNewIssuedTicket]);

  // Listen for explicit "Replay reveal" triggers from /free-movie-ticket
  useEffect(() => {
    const onReplay = (event: Event) => {
      const req = (event as CustomEvent<MovieTicketRequestRecord>).detail;
      if (!isTicketIssued(req)) return;
      setIsReplay(true);
      setActiveTicket(req);
    };
    window.addEventListener(KING_TICKET_REVEAL_EVENT, onReplay);
    return () => window.removeEventListener(KING_TICKET_REVEAL_EVENT, onReplay);
  }, []);

  const handleComplete = useCallback(() => {
    const shouldNavigate = !isReplay && location.pathname !== "/free-movie-ticket";
    setActiveTicket(null);
    setIsReplay(false);
    if (shouldNavigate) {
      navigate("/free-movie-ticket");
    }
  }, [isReplay, location.pathname, navigate]);

  return (
    <KingMovieTicketRevealOverlay
      open={Boolean(activeTicket)}
      request={activeTicket}
      onComplete={handleComplete}
    />
  );
}
