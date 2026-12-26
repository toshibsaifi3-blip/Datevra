import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ImagePlus, X } from "lucide-react";
import { demoPhotoSetupKey, useAuth } from "../context/AuthContext";
import { useBackend } from "../lib/data";
import {
  ACCEPTED_PHOTO_TYPES, checkSignupFiles, MAX_SIGNUP_GALLERY_PHOTOS,
  MIN_SIGNUP_GALLERY_PHOTOS, hasRequiredSignupPhotos, signupPhotoFiles,
  type SignupPhotoSelection,
} from "../lib/photos";
import { recordSignupPrivacyConsent, supaEnsureProfile, supaGetProfile } from "../lib/supabase/auth";

function Preview({ file, label, main, disabled, remove }: {
  file: File; label: string; main?: boolean; disabled: boolean; remove: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <div className="relative aspect-square rounded-2xl overflow-hidden border border-champagne/30">
      <img ref={image} alt={label} className="h-full w-full object-cover" />
      {main && <span className="absolute left-2 bottom-2 rounded-full bg-onyx/85 px-2 py-1 text-xs text-champagne">Main</span>}
      <button type="button" aria-label={`Remove ${label.toLowerCase()}`} disabled={disabled} onClick={remove}
        className="absolute right-1 top-1 rounded-full bg-black/70 p-2 text-ivory">
        <X size={18} />
      </button>
    </div>
  );
}

export function SignupPhotoPicker({ selection, onChange, disabled }: {
  selection: SignupPhotoSelection; onChange: (next: SignupPhotoSelection) => void; disabled: boolean;
}) {
  const mainInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const locked = checking || disabled;

  async function choose(selected: File[], target: "main" | "gallery") {
    if (!selected.length || locked) return;
    setError("");
    setChecking(true);
    try {
      const next: SignupPhotoSelection = target === "main"
        ? { ...selection, main: selected[0] }
        : { ...selection, gallery: [...selection.gallery, ...selected] };
      if (next.gallery.length > MAX_SIGNUP_GALLERY_PHOTOS) {
        throw new Error("Choose up to five gallery photos.");
      }
      await checkSignupFiles(signupPhotoFiles(next));
      onChange(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please choose another photo.");
    } finally {
      setChecking(false);
    }
  }

  const tileClass = "aspect-square flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-champagne/55 bg-champagne/5 text-champagne hover:bg-champagne/10";
  return (
    <fieldset className="min-w-0 space-y-5" disabled={locked}>
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-[0.18em] text-ivory">
          Profile photo <span className="text-rosegold">*</span>
        </h3>
        <p className="text-sm text-ivory-dim">Add the main photo members will see on your profile.</p>
        <input ref={mainInput} type="file" accept={ACCEPTED_PHOTO_TYPES.join(",")} className="hidden"
          aria-label="Choose main profile photo" onChange={e => {
            const selected = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            void choose(selected, "main");
          }} />
        <div className="w-36 max-w-full">
          {selection.main ? (
            <Preview file={selection.main} label="Main profile photo" main disabled={locked}
              remove={() => { setError(""); onChange({ ...selection, main: null }); }} />
          ) : (
            <button type="button" onClick={() => mainInput.current?.click()} className={`${tileClass} w-full`}>
              <ImagePlus size={24} />
              <span className="text-xs">Add profile photo</span>
            </button>
          )}
        </div>
      </div>
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-[0.18em] text-ivory">Gallery photos <span className="text-rosegold">*</span></h3>
        <p className="text-sm text-ivory-dim">Add at least two more different photos to your gallery.</p>
        <input ref={galleryInput} type="file" multiple accept={ACCEPTED_PHOTO_TYPES.join(",")} className="hidden"
          aria-label="Choose gallery photos" onChange={e => {
            const selected = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            void choose(selected, "gallery");
          }} />
        <div className="grid grid-cols-3 gap-2.5">
          {selection.gallery.map((file, index) => (
            <Preview key={index} file={file} label={`Gallery photo ${index + 1}`} disabled={locked}
              remove={() => { setError(""); onChange({ ...selection, gallery: selection.gallery.filter((_, i) => i !== index) }); }} />
          ))}
          {selection.gallery.length < MAX_SIGNUP_GALLERY_PHOTOS && (
            <button type="button" onClick={() => galleryInput.current?.click()} className={tileClass}>
              <ImagePlus size={24} />
              <span className="text-xs">Add gallery photos</span>
            </button>
          )}
        </div>
        <p aria-live="polite" className="text-xs text-mist">{selection.gallery.length} gallery photos selected · minimum {MIN_SIGNUP_GALLERY_PHOTOS}</p>
      </div>
      <p className="text-xs text-mist">JPG, PNG or WebP · 5 MB each · up to 5 gallery photos</p>
      {checking && <p role="status" className="text-sm text-mist">Checking photos…</p>}
      {error && <p role="alert" className="text-sm text-rosegold">{error}</p>}
    </fieldset>
  );
}

export default function RequiredProfilePhotos({ userId, onSaving }: {
  userId: string;
  onSaving: (saving: boolean) => void;
}) {
  const { refresh, mode } = useAuth();
  const [selection, setSelection] = useState<SignupPhotoSelection>({ main: null, gallery: [] });
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const saving = useRef(false);
  const db = useBackend();

  async function finish() {
    if (saving.current || !consent || !hasRequiredSignupPhotos(selection)) return;
    const files = signupPhotoFiles(selection);
    saving.current = true;
    onSaving(true);
    setError("");
    setStatus("Checking photos…");
    const uploaded: string[] = [];
    let submitted = false;
    try {
      if (mode === "demo") {
        await checkSignupFiles(files);
        for (const file of files) uploaded.push(await db.uploadPhoto(userId, file));
        await db.updateUser(userId, { photos: uploaded });
        submitted = true;
        localStorage.removeItem(demoPhotoSetupKey(userId));
      } else if (!await supaGetProfile(userId)) {
        await checkSignupFiles(files);
        await recordSignupPrivacyConsent(userId);
        for (const file of files) {
          setStatus(`Uploading photo ${uploaded.length + 1} of ${files.length}…`);
          uploaded.push(await db.uploadPhoto(userId, file));
        }
        setStatus("Saving your profile…");
        submitted = true;
        const profile = await supaEnsureProfile(userId, uploaded);
        if (!profile) {
          submitted = false;
          throw new Error("We couldn’t save your photos. Please try again.");
        }
      }
      await refresh();
      onSaving(false);
    } catch {
      // Only remove fresh, unreferenced uploads. Never delete on an ambiguous commit.
      if (!submitted) await Promise.allSettled(uploaded.map(url => db.deletePhoto(userId, url)));
      setError("We couldn’t save your profile photos. Check your connection and try again.");
      saving.current = false;
      onSaving(false);
      setStatus("");
    }
  }

  return (
    <div className="space-y-5">
      <p className="text-sm text-champagne">Add one profile photo and at least two different gallery photos to unlock Datevra.</p>
      <SignupPhotoPicker selection={selection} onChange={next => { setSelection(next); setError(""); }} disabled={!!status} />
      <label className="flex items-start gap-3 text-sm text-ivory-dim">
        <input type="checkbox" checked={consent} disabled={!!status} onChange={e => setConsent(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[#c97e5f]" />
        <span>I agree to Datevra using my account details and photos to provide my profile, matching and safety features. My profile photos may be viewed by people who can access their image links. Read the <Link to="/privacy" target="_blank" rel="noopener noreferrer" className="text-champagne underline">Privacy Policy</Link> for details and how to withdraw consent.</span>
      </label>
      {error && <p role="alert" className="text-sm text-rosegold">{error}</p>}
      <button type="button" onClick={() => void finish()} disabled={!!status || !consent || !hasRequiredSignupPhotos(selection)}
        className="btn-gold rounded-full px-8 py-3.5 text-sm font-semibold w-full disabled:opacity-50" aria-live="polite">
        {status || "Save photos & continue"}
      </button>
    </div>
  );
}
