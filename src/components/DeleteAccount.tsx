import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useBackend } from "../lib/data";
import { inputCls, useToast } from "./ui";

export default function DeleteAccount({ userId, disabled }: { userId: string; disabled: boolean }) {
  const db = useBackend();
  const { logout } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  async function remove() {
    if (inFlight.current || disabled || confirmation.trim() !== "DELETE") return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await db.deleteAccount(userId);
    } catch {
      setError("We couldn’t confirm deletion. Some photos may already be removed. Try again or contact support.");
      setBusy(false);
      inFlight.current = false;
      return;
    }
    await logout().catch(() => undefined);
    navigate("/", { replace: true });
    toast("Your Datevra account has been deleted.");
  }

  return (
    <section aria-label="Account deletion" className="relative mt-6 mb-10 border-t border-white/10 pt-5">
      {!open ? (
        <button type="button" aria-expanded={false} disabled={disabled} onClick={() => setOpen(true)}
          className="min-h-[44px] text-sm font-medium text-rosegold underline underline-offset-4 disabled:opacity-50">
          Delete account
        </button>
      ) : (
        <div className="space-y-4 text-sm text-ivory-dim">
          <h2 className="font-display text-xl text-ivory">Delete your account?</h2>
          <p>This permanently removes your profile, photos, matches and messages. You’ll lose membership access and be signed out. This cannot be undone.</p>
          <p>Payment and subscription records are retained for accounting and legal purposes.</p>
          <label className="block">
            Type DELETE to confirm
            <input className={inputCls + " mt-2"} autoComplete="off" autoCapitalize="characters"
              disabled={busy} value={confirmation} onChange={e => setConfirmation(e.target.value)} maxLength={12} />
          </label>
          {error && <p role="alert" className="text-rosegold break-words">{error}</p>}
          <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
            <button type="button" className="btn-ghost rounded-full px-5 min-h-[44px]" disabled={busy}
              onClick={() => { setOpen(false); setConfirmation(""); setError(""); }}>Cancel</button>
            <button type="button" onClick={() => void remove()} disabled={busy || disabled || confirmation.trim() !== "DELETE"}
              className="rounded-full px-5 min-h-[44px] bg-burgundy text-ivory disabled:opacity-50">
              {busy ? "Deleting…" : "Permanently delete account"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
