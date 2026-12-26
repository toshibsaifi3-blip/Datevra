import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ImagePlus, X } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useBackend } from "../lib/data";
import { ACCEPTED_PHOTO_TYPES, checkSignupFiles, MAX_PHOTOS, validSignupPhotoCount } from "../lib/photos";
import { supaEnsureProfile, supaGetProfile } from "../lib/supabase/auth";
import { Logo } from "./ui";

function Preview({ file, index, disabled, remove }: {
  file: File; index: number; disabled: boolean; remove: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <div className="relative aspect-square rounded-2xl overflow-hidden border border-champagne/30">
      <img ref={image} alt={`Profile photo ${index + 1}`} className="h-full w-full object-cover" />
      {index === 0 && <span className="absolute left-2 bottom-2 rounded-full bg-onyx/85 px-2 py-1 text-xs text-champagne">Main</span>}
      <button type="button" aria-label={`Remove photo ${index + 1}`} disabled={disabled} onClick={remove}
        className="absolute right-1 top-1 rounded-full bg-black/70 p-2 text-ivory">
        <X size={18} />
      </button>
    </div>
  );
}

export function SignupPhotoPicker({ files, onChange, disabled }: {
  files: File[]; onChange: (next: File[]) => void; disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const locked = checking || disabled;

  async function choose(selected: File[]) {
    if (!selected.length || locked) return;
    setError("");
    setChecking(true);
    try {
      const next = [...files, ...selected];
      await checkSignupFiles(next);
      onChange(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please choose another photo.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <fieldset className="min-w-0 space-y-3" disabled={locked}>
      <legend className="text-xs font-semibold uppercase tracking-[0.18em] text-ivory">
        Profile photos <span className="text-rosegold">*</span>
      </legend>
      <p className="text-sm text-ivory-dim">Choose at least 2 different photos. The first is your main profile photo.</p>
      <input ref={input} type="file" multiple accept={ACCEPTED_PHOTO_TYPES.join(",")} className="hidden"
        aria-label="Choose profile photos" onChange={e => {
          const selected = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void choose(selected);
        }} />
      <div className="grid grid-cols-3 gap-2.5">
        {files.map((file, index) => (
          <Preview key={index} file={file} index={index} disabled={locked}
            remove={() => { setError(""); onChange(files.filter((_, i) => i !== index)); }} />
        ))}
        {files.length < MAX_PHOTOS && (
          <button type="button" onClick={() => input.current?.click()}
            className="aspect-square flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-champagne/55 bg-champagne/5 text-champagne hover:bg-champagne/10">
            <ImagePlus size={24} />
            <span className="text-xs">{checking ? "Checking…" : "Add photos"}</span>
          </button>
        )}
      </div>
      <p aria-live="polite" className="text-xs text-mist">{files.length} of {MAX_PHOTOS} selected · JPG, PNG or WebP · 5 MB each</p>
      {error && <p role="alert" className="text-sm text-rosegold">{error}</p>}
    </fieldset>
  );
}

export default function SignupPhotos({ userId }: { userId: string }) {
  const { signupFiles, refresh, logout } = useAuth();
  const [files, setFiles] = useState(signupFiles);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const saving = useRef(false);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const db = useBackend();

  async function finish() {
    if (saving.current || !validSignupPhotoCount(files.length)) return;
    saving.current = true;
    setError("");
    setStatus("Checking photos…");
    const uploaded: string[] = [];
    let submitted = false;
    try {
      if (!await supaGetProfile(userId)) {
        await checkSignupFiles(files);
        for (const file of files) {
          setStatus(`Uploading photo ${uploaded.length + 1} of ${files.length}…`);
          uploaded.push(await db.uploadPhoto(userId, file));
        }
        setStatus("Creating your account…");
        submitted = true;
        const profile = await supaEnsureProfile(userId, uploaded);
        if (!profile) {
          submitted = false;
          throw new Error("We couldn’t save your photos. Please try again.");
        }
      }
      await refresh();
      navigate(pathname === "/onboarding" || pathname === "/register" ? "/onboarding" : "/app", { replace: true });
    } catch {
      // Only remove fresh, unreferenced uploads. Never delete on an ambiguous commit.
      if (!submitted) await Promise.allSettled(uploaded.map(url => db.deletePhoto(userId, url)));
      setError("We couldn’t finish registration. Check your connection and try again.");
      saving.current = false;
      setStatus("");
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-12 relative">
      <div className="absolute inset-0 auth-ambient-glow pointer-events-none" />
      <div className="relative w-full max-w-lg">
        <div className="flex flex-col items-center gap-5 mb-7">
          <Logo size={52} />
          <h1 className="font-display text-3xl text-ivory">Your profile photos</h1>
        </div>
        <div className="glass-strong glow-border rounded-[1.75rem] p-5 sm:p-8 space-y-5">
          <SignupPhotoPicker files={files} onChange={next => { setFiles(next); setError(""); }} disabled={!!status} />
          {error && <p role="alert" className="text-sm text-rosegold">{error}</p>}
          <button type="button" onClick={() => void finish()} disabled={!!status || !validSignupPhotoCount(files.length)}
            className="btn-gold rounded-full px-8 py-3.5 text-sm font-semibold w-full disabled:opacity-50" aria-live="polite">
            {status || "Create my account"}
          </button>
          <button type="button" disabled={!!status} onClick={async () => { await logout(); navigate("/login", { replace: true }); }}
            className="w-full text-sm text-mist hover:text-ivory">Sign out</button>
        </div>
      </div>
    </main>
  );
}
