// Self-service only. Never use a submitted ID as the account to remove.
const origins = ["https://www.datevra.com", "https://datevra.com"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get("origin") || "";
  function reply(status: number, payload: Record<string, unknown>) {
    return Response.json(payload, { status, headers: {
      "Access-Control-Allow-Origin": origins.includes(origin) ? origin : origins[0],
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Cache-Control": "no-store", Vary: "Origin",
    } });
  }
  const failed = () => reply(409, { error: "Deletion could not be confirmed." });
  if (origin && !origins.includes(origin)) return reply(403, { error: "Forbidden" });
  if (req.method === "OPTIONS") return reply(200, {});
  if (req.method !== "POST") return reply(405, { error: "POST required" });
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/i.test(auth)) return reply(401, { error: "Sign in again." });
  if (Number(req.headers.get("content-length")) > 512 ||
      !req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return reply(400, { error: "Invalid confirmation" });
  }
  try {
    const reader = req.body?.getReader();
    if (!reader) return reply(400, { error: "Missing confirmation" });
    const buf = new Uint8Array(512);
    let n = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > buf.length) {
        await reader.cancel();
        return reply(413, { error: "Invalid confirmation" });
      }
      buf.set(value, n);
      n += value.length;
    }
    const input = JSON.parse(new TextDecoder().decode(buf.subarray(0, n)));
    if (input?.confirmation !== "DELETE" || !uuid.test(input?.expectedUserId) ||
        Object.keys(input).length !== 2) return reply(400, { error: "Confirmation required" });
    const base = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_ANON_KEY");
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!base || !key || !service) return failed();
    const identity = await fetch(base + "/auth/v1/user", {
      headers: { apikey: key, Authorization: auth }, redirect: "error",
    });
    if (!identity.ok) return reply(401, { error: "Sign in again." });
    const member = (await identity.json()).id;
    // Auth validated this exact token. Require its active session again in both DB phases.
    const part = auth.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")));
    if (claims.role !== "authenticated" || !uuid.test(member) || member !== claims.sub ||
        !uuid.test(claims.session_id) || member !== input.expectedUserId) {
      return reply(403, { error: "Session changed. Sign in again." });
    }
    async function phase(finish: boolean) {
      const result = await fetch(base + "/rest/v1/rpc/service_delete_own_account", {
        method: "POST", redirect: "error",
        headers: { apikey: service!, Authorization: "Bearer " + service, "Content-Type": "application/json" },
        body: JSON.stringify({ p_member: member, p_session: claims.session_id, p_finish: finish }),
      });
      if (!result.ok) throw new Error("Account check failed");
      return await result.json();
    }
    const { paths } = await phase(false);
    if (!Array.isArray(paths) || !paths.every((p: unknown) => typeof p === "string" &&
      p.startsWith(member + "/") && !p.split("/").some(s => !s || s === "." || s === ".."))) return failed();
    // Use the caller's permissions and the Storage API, never direct table writes.
    for (let i = 0; i < paths.length; i += 100) {
      const removed = await fetch(base + "/storage/v1/object/profile-photos", {
        method: "DELETE", redirect: "error",
        headers: { apikey: key, Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify({ prefixes: paths.slice(i, i + 100) }),
      });
      if (!removed.ok) return failed();
      await removed.body?.cancel();
    }
    const result = await phase(true);
    if (result?.deleted !== true) return failed();
    return reply(200, { deleted: true });
  } catch {
    return failed();
  }
}

Deno.serve(handle);
