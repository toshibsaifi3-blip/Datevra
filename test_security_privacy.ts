/** Run the actual TypeScript response helpers with local substitutes for Deno and the network. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

type Handler = (req: Request) => Promise<Response>;

function loadEdge(path: string, imports: Record<string, unknown>, globals: Record<string, unknown>) {
  const source = readFileSync("supabase/functions/" + path + ".ts", "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, Request, Response, URL, ...globals,
    require(name: string) {
      if (!Object.hasOwn(imports, name)) throw new Error("Unexpected module: " + name);
      return imports[name];
    },
  }, { filename: path });
  return exports;
}

function fixture() {
  const logs: string[] = [];
  const capture = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  let handler: Handler | undefined;
  const globals = {
    console: { error: capture, warn: capture },
    Deno: {
      env: { get: (key: string) => key.includes("ORIGIN") || key.endsWith("URL") ? undefined : "fixture" },
      serve: (fn: Handler) => { handler = fn; },
    },
  };
  const supabase = loadEdge("_shared/supabase", { "https://esm.sh/@supabase/supabase-js@2": {} }, globals);
  const limits = loadEdge("_shared/rateLimit", { "./supabase.ts": supabase }, globals);
  return { globals, supabase, limits, logs, serve: () => handler! };
}

const origin = "https://datevra.com";
const request = (body: object) => new Request("https://example.invalid/", {
  method: "POST", headers: { Origin: origin, Authorization: "fixture" }, body: JSON.stringify(body),
});

test("Private JSON and throttled replies preserve status, origin, payload and retry time", async () => {
  const { supabase, limits } = fixture();
  const { json } = supabase as { json: (body: unknown, status: number, req: Request) => Response };
  const { rateLimitExceededResponse } = limits as { rateLimitExceededResponse: (req: Request, retry: number) => Response };
  for (const status of [200, 401, 403, 422, 500]) {
    const body = { ok: status === 200 };
    const res = json(body, status, request({}));
    assert.equal(res.status, status);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), origin);
    assert.deepEqual(await res.json(), body);
  }
  const limited = rateLimitExceededResponse(request({}), 41);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "41");
  assert.equal(limited.headers.get("Cache-Control"), "no-store");
});

test("Date email keeps the delivery outcome and omits private provider error text", async () => {
  const { globals, logs, limits, serve } = fixture();
  const marker = "private-provider-detail";
  const client = {
    auth: { getUser: () => ({ data: { user: { id: "member" } } }) },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: () => ({ data: { user_id: "member", partner_id: "partner" } }) }) }),
    }),
    rpc: (name: string) => {
      if (name === "service_check_rate_limit") return { data: { allowed: true } };
      if (name === "service_claim_date_confirmation_email") return {
        data: { eligible: true, user_email: "a@example.invalid", partner_email: "b@example.invalid" },
      };
      return { error: null };
    },
  };
  let sends = 0;
  loadEdge("send-date-confirmation-email/index", {
    "https://esm.sh/@supabase/supabase-js@2": { createClient: () => client },
    "../_shared/rateLimit.ts": limits,
  }, {
    ...globals,
    Deno: { ...globals.Deno, env: { get: () => "fixture" } },
    fetch: async () => ++sends === 1 ? new Response(marker, { status: 503 }) : new Response("ok"),
  });
  const res = await serve()(request({ bookingId: "00000000-0000-0000-0000-000000000001" }));
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.status, 200);
  assert.equal(sends, 2);
  assert.deepEqual(await res.json(), { ok: true, dispatched: true, sentCount: 1, errors: ["user:RESEND_HTTP_503"] });
  assert.ok(logs.some(log => log.includes("503")));
  assert.ok(logs.every(log => !log.includes(marker)));
});
