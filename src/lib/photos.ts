/**
 * Shared photo-upload validation for Datevra profile photos.
 *
 * Used by the PhotoManager UI *and* both backends (demo + Supabase), so
 * the rules are identical everywhere. The database/storage RLS policies
 * are the final authority server-side; this is the client-side guard
 * that produces friendly error messages.
 */

export const MAX_PHOTOS = 6;
export const MAX_PHOTO_SIZE = 5 * 1024 * 1024; // 5 MB

export const ACCEPTED_PHOTO_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** Returns a human-readable error, or null when the file is acceptable. */
export function validatePhotoFile(file: File): string | null {
  if (!file || typeof file.size !== "number") {
    return "Please choose a photo file.";
  }
  if (!(ACCEPTED_PHOTO_TYPES as readonly string[]).includes(file.type)) {
    return "Please use a JPG, PNG, or WebP photo.";
  }
  if (file.size === 0) {
    return "That file looks empty — please choose another photo.";
  }
  if (file.size > MAX_PHOTO_SIZE) {
    return `Photos must be under 5 MB (this one is ${(file.size / 1024 / 1024).toFixed(1)} MB).`;
  }
  return null;
}

/** File extension for a validated photo file (defaults to jpg). */
export function extensionFor(file: File): string {
  return EXT_BY_TYPE[file.type] ?? "jpg";
}

/**
 * Extract the storage object path from a profile-photos public URL.
 * Returns null when the URL is not a profile-photos URL (e.g. legacy
 * seed URLs or blob: URLs in demo mode).
 */
export function storagePathFromUrl(photoUrl: string, bucket = "profile-photos"): string | null {
  try {
    const marker = `/${bucket}/`;
    const idx = photoUrl.indexOf(marker);
    if (idx === -1) return null;
    const path = photoUrl.slice(idx + marker.length).split("?")[0];
    return path || null;
  } catch {
    return null;
  }
}

export const MIN_SIGNUP_GALLERY_PHOTOS = 2;
export const MIN_SIGNUP_PHOTOS = 1 + MIN_SIGNUP_GALLERY_PHOTOS;
export const MAX_SIGNUP_GALLERY_PHOTOS = MAX_PHOTOS - 1;
export const SIGNUP_PHOTO_REQUIRED_MESSAGE = "Add one profile photo and at least two gallery photos.";

export type SignupPhotoSelection = { main: File | null; gallery: File[] };

/** The existing profile model stores the primary photo at index 0. */
export function signupPhotoFiles(selection: SignupPhotoSelection): File[] {
  return selection.main ? [selection.main, ...selection.gallery] : [...selection.gallery];
}

export function hasRequiredSignupPhotos(selection: SignupPhotoSelection): boolean {
  return !!selection.main &&
    selection.gallery.length >= MIN_SIGNUP_GALLERY_PHOTOS &&
    selection.gallery.length <= MAX_SIGNUP_GALLERY_PHOTOS;
}

export function validSignupPhotoCount(count: number): boolean {
  return Number.isInteger(count) && count >= MIN_SIGNUP_PHOTOS && count <= MAX_PHOTOS;
}

export async function checkSignupFiles(files: File[]): Promise<void> {
  if (files.length > MAX_PHOTOS) throw new Error("Choose up to six photos.");
  const seen = new Set<string>();
  for (const file of files) {
    const problem = validatePhotoFile(file);
    if (problem) throw new Error(problem);
    const fingerprint = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())).join("-");
    if (seen.has(fingerprint)) throw new Error("Choose different photos. This one is already selected.");
    seen.add(fingerprint);
    const preview = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = preview;
      await image.decode();
      if (!image.naturalWidth || !image.naturalHeight) throw new Error();
    } catch {
      throw new Error("This image couldn’t be opened. Choose another photo.");
    } finally {
      URL.revokeObjectURL(preview);
    }
  }
}
