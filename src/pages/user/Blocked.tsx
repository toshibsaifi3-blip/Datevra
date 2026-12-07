import { useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useAsync, useBackend } from "../../lib/data";
import { Avatar, Badge, EmptyState, Modal, Reveal, Skeleton, useToast } from "../../components/ui";
import { timeAgo, useDbRefresh } from "./shared";
import type { BlockedUserEntry } from "../../lib/types";

export default function Blocked() {
  const { user } = useAuth();
  const { toast } = useToast();
  const db = useBackend();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const tick = useDbRefresh("blocks");

  const [unblockTarget, setUnblockTarget] = useState<BlockedUserEntry | null>(null);
  const [unblocking, setUnblocking] = useState(false);

  const isFromChat =
    location.pathname.startsWith("/chat/blocked") ||
    searchParams.get("from") === "chat";
  const backTo = isFromChat ? "/chat" : "/settings";
  const backLabel = isFromChat ? "Back to Chats" : "Back to Settings";

  const {
    data: blocks,
    loading,
    error,
    refresh,
  } = useAsync(
    async (b): Promise<BlockedUserEntry[]> => {
      if (!user) return [];
      return b.getBlockedUsers(user.id);
    },
    [user?.id, tick],
    [] as BlockedUserEntry[],
  );

  if (!user) return null;
  const me = user;

  const confirmUnblock = async () => {
    if (!unblockTarget || unblocking) return;
    setUnblocking(true);
    try {
      await db.unblockUser(me.id, unblockTarget.blockedId);
      const name = unblockTarget.firstName;
      setUnblockTarget(null);
      refresh();
      toast(`${name} has been unblocked.`);
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't unblock right now.",
        "rose",
      );
    } finally {
      setUnblocking(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-0 sm:px-4 py-2 sm:py-6">
      <Reveal>
        <p className="text-[0.72rem] uppercase tracking-[0.28em] text-rosegold">
          {isFromChat ? "Chat · Privacy" : "Privacy"}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-3 mt-1 mb-2">
          <h1 className="font-display text-3xl text-ivory">Blocked Users</h1>
          <Link
            to={backTo}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full border border-white/10 bg-white/[0.03] text-xs font-medium text-champagne hover:text-ivory hover:border-rosegold/40 hover:bg-white/[0.06] transition-all"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M15 18l-6-6 6-6" />
            </svg>
            <span>{backLabel}</span>
          </Link>
        </div>
        <p className="text-sm text-mist mb-8">
          Blocked members cannot see your profile, message you, send you date invitations, or
          appear in your discovery or search results. Unblocking removes the block and restores
          visibility cleanly.
        </p>
      </Reveal>

      {loading ? (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-20 rounded-2xl" />
          ))}
        </div>
      ) : error ? (
        <p className="text-sm text-rosegold">Couldn&apos;t load blocked users: {error}</p>
      ) : blocks.length === 0 ? (
        <EmptyState
          title="No blocked users"
          body="Your block list is empty. If someone makes you uncomfortable, you can block them from their profile or any conversation."
          action={
            <Link to={backTo} className="btn-ghost rounded-full px-6 py-2.5 text-sm inline-block">
              {backLabel}
            </Link>
          }
        />
      ) : (
        <div className="space-y-3">
          {blocks.map((entry) => (
            <Reveal key={entry.blockedId}>
              <div className="glass rounded-2xl p-4 flex flex-wrap sm:flex-nowrap items-center gap-3 sm:gap-4 border border-white/10">
                <Avatar name={entry.firstName} photo={entry.photo ?? undefined} size={52} />
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-ivory font-medium truncate">{entry.firstName}</p>
                    <Badge tone="rose">Blocked</Badge>
                  </div>
                  <p className="text-xs text-mist mt-0.5">
                    {entry.createdAt ? `Blocked ${timeAgo(entry.createdAt)}` : "Blocked"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setUnblockTarget(entry)}
                  className="btn-ghost rounded-full px-5 min-h-[44px] text-sm shrink-0 hover:border-champagne/45 hover:text-champagne transition-colors"
                >
                  Unblock
                </button>
              </div>
            </Reveal>
          ))}
        </div>
      )}

      <Modal
        open={!!unblockTarget}
        onClose={() => !unblocking && setUnblockTarget(null)}
        title="Unblock member?"
      >
        {unblockTarget && (
          <div className="space-y-4">
            <p className="text-sm text-ivory-dim leading-relaxed">
              Are you sure you want to unblock{" "}
              <span className="text-ivory font-medium">{unblockTarget.firstName}</span>? They will
              be able to see your profile again and any preserved conversations will become visible
              again.
            </p>
            <div className="flex flex-wrap justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={unblocking}
                onClick={() => setUnblockTarget(null)}
                className="btn-ghost rounded-full px-5 min-h-[44px] text-sm disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={unblocking}
                onClick={() => void confirmUnblock()}
                className="btn-gold rounded-full px-5 min-h-[44px] text-sm font-medium disabled:opacity-50"
              >
                {unblocking ? "Unblocking…" : "Yes, unblock"}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
