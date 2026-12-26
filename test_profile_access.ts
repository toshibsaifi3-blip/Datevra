import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const read = (f: string) => readFileSync(f, "utf8");
test("Email and OAuth send new accounts to the real Profile, with deletion available before photo completion", () => {
  const app = read("src/App.tsx");
  assert.match(app, /pathname !== "\/profile".+Navigate to="\/profile"/);
  assert.match(app, /<Profile key=\{pendingProfileId\}/);
  assert.doesNotMatch(app, /<SignupPhotos/);
  assert.match(read("src/pages/public/Register.tsx"), /navigate\("\/profile"/);
  assert.match(read("src/pages/public/AuthCallback.tsx"), /pendingProfileId \|\| profileUnavailable\) \{\s*navigate\("\/profile"/);
  const profile = read("src/pages/user/Profile.tsx");
  assert.match(profile, /<RequiredProfilePhotos/);
  assert.ok(profile.lastIndexOf("<DeleteAccount") > profile.indexOf("Settings & data"));
  assert.doesNotMatch(read("src/pages/user/Settings.tsx"), /db\.deleteAccount|Delete my account/);
  assert.doesNotMatch(read("src/lib/supabase/db.ts"), /\.rpc\("delete_own_account"/);
});

const uid = "11111111-1111-4111-8111-111111111111";
const sid = "22222222-2222-4222-8222-222222222222";
const path = uid + "/profile.jpg";
const token = "Bearer header." + Buffer.from(JSON.stringify({sub:uid,session_id:sid,role:"authenticated"})).toString("base64url") + ".signature";
const compiled = ts.transpileModule(read("supabase/functions/delete-own-account/index.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

async function run(mode: string) {
  const log: string[] = [];
  const body = { expectedUserId: mode === "switched" ? sid : uid, confirmation: mode === "missing" ? "" : "DELETE" };
  let endpoint!: (req: Request) => Promise<Response>;
  const mock = async (url: string, init: RequestInit) => {
    if (url.endsWith("/auth/v1/user")) {
      log.push("auth");
      return Response.json({id:uid}, {status:mode==="bad"?401:200});
    }
    const args = JSON.parse(init.body as string);
    if (url.endsWith("/rpc/service_delete_own_account")) {
      assert.equal(args.p_member, uid);
      assert.equal(args.p_session, sid);
      log.push(args.p_finish ? "finish" : "check");
      if (mode === "admin" || (mode === "incomplete" && args.p_finish)) return Response.json({details:"internal"},{status:403});
      return Response.json(args.p_finish ? {deleted:true} : {paths:mode==="empty"?[]:mode==="other"?[sid + "/photo.jpg"]:[path]});
    }
    assert.ok(url.endsWith("/storage/v1/object/profile-photos"));
    assert.equal(init.method,"DELETE");
    assert.equal(new Headers(init.headers).get("authorization"),token);
    assert.deepEqual(args.prefixes,[path]);
    log.push("storage");
    return Response.json([], {status:mode === "storageFailure" ? 500 : 200});
  };
  runInNewContext(compiled, {
    exports:{}, Response, TextDecoder, atob, fetch:mock,
    Deno: { serve: (fn:typeof endpoint) => { endpoint=fn; }, env:{get:()=>"mock"} },
  });
  const req = new Request("https://local.test", {method:"POST",headers:{
    "Content-Type":"application/json", Authorization:mode==="unauthorized"?"":token,
    Origin:mode==="wrongOrigin"?"https://invalid.example":"https://datevra.com",
  },body:JSON.stringify(body)});
  const result = await endpoint(req);
  const json = await result.json();
  assert.ok(!JSON.stringify(json).includes("internal"));
  return {ok:result.ok && json.deleted===true,log};
}
test("Deletion requires exact confirmation, an authorized member, matching identity and successful Storage API cleanup",async()=>{
  for (const mode of ["missing","wrongOrigin","unauthorized","switched","bad","admin","other"]) {
    const result=await run(mode);
    assert.equal(result.ok,false,mode);
    assert.ok(!result.log.includes("storage")&&!result.log.includes("finish"),mode);
  }
  assert.deepEqual(await run("storageFailure"),{ok:false,log:["auth","check","storage"]});
  assert.equal((await run("incomplete")).ok,false);
  assert.deepEqual(await run("empty"),{ok:true,log:["auth","check","finish"]});
  assert.deepEqual(await run("ok"),{ok:true,log:["auth","check","storage","finish"]});
});
