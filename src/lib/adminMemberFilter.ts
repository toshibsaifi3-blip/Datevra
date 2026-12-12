import type { UserProfile } from "./types";

export function filterAdminMemberCandidates(
  members: UserProfile[],
  query: string,
  excludeId?: string,
): UserProfile[] {
  const cleanExclude = excludeId?.trim();
  const q = query.trim().toLowerCase();
  const digits = q.replace(/[^0-9]/g, "");

  return (members || []).filter((u) => {
    if (!u || u.isAdmin || u.id === "admin-1") return false;
    if (cleanExclude && u.id === cleanExclude) return false;
    if (!q) return true;

    const fullName = `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim().toLowerCase();
    const email = (u.email ?? "").toLowerCase();
    const code = (u.publicMemberCode ?? "").toLowerCase();
    const uuid = (u.id ?? "").toLowerCase();
    const city = (u.city ?? "").toLowerCase();

    if (
      fullName.includes(q) ||
      email.includes(q) ||
      code.includes(q) ||
      uuid.includes(q) ||
      city.includes(q)
    ) {
      return true;
    }

    if (digits.length >= 2 && code.replace(/[^0-9]/g, "").includes(digits)) {
      return true;
    }

    return false;
  });
}
