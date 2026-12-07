import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as mockDb from "./src/lib/mockDb";

function read(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

describe("DATEVRA — Blocked Users Management in Chat Section", () => {
  it("1. Chat page header includes a three-dot menu with Blocked Users item + ban icon linking to /chat/blocked", () => {
    const chatSrc = read("src/pages/user/Chat.tsx");
    const appSrc = read("src/App.tsx");

    // Chat page header three-dot menu & Blocked Users entry
    assert.match(chatSrc, /aria-label="Chat options"/);
    assert.match(chatSrc, /aria-haspopup="menu"/);
    assert.match(chatSrc, /role="menu"/);
    assert.match(chatSrc, /to="\/chat\/blocked"/);
    assert.match(chatSrc, /role="menuitem"/);
    assert.match(chatSrc, /<span>Blocked Users<\/span>/);
    // Ban icon SVG (circle + diagonal slash)
    assert.match(chatSrc, /<circle cx="12" cy="12" r="9" \/>[\s\S]*?<path d="M5\.64 5\.64 18\.36 18\.36" \/>/);

    // Protected route /chat/blocked reuses existing Blocked page component
    assert.match(appSrc, /<Route element=\{<ProtectedRoute \/>\}>[\s\S]*?<Route path="chat\/blocked" element=\{<Blocked \/>\} \/>/);
    // Existing /blocked route remains intact
    assert.match(appSrc, /<Route path="blocked" element=\{<Blocked \/>\} \/>/);
  });

  it("2. Blocked Users screen supports Back to Chats navigation, avatar/initials, name, Unblock button, and empty state", () => {
    const blockedSrc = read("src/pages/user/Blocked.tsx");

    // Context-aware back navigation to Chats when opened from Chat
    assert.match(blockedSrc, /location\.pathname\.startsWith\("\/chat\/blocked"\)/);
    assert.match(blockedSrc, /Back to Chats/);
    assert.match(blockedSrc, /const backTo = isFromChat \? "\/chat" : "\/settings"/);

    // Displays avatar/initials, member name, Unblock action, empty state, and live refresh
    assert.match(blockedSrc, /<Avatar name=\{entry\.firstName\} photo=\{entry\.photo \?\? undefined\}/);
    assert.match(blockedSrc, /\{entry\.firstName\}/);
    assert.match(blockedSrc, /Unblock/);
    assert.match(blockedSrc, /title="No blocked users"/);
    assert.match(blockedSrc, /useDbRefresh\("blocks"\)/);
    assert.match(blockedSrc, /db\.unblockUser\(me\.id, unblockTarget\.blockedId\)/);
    assert.match(blockedSrc, /refresh\(\)/);

    // Privacy invariant: never renders or references phone/email
    assert.doesNotMatch(blockedSrc, /\.phone\b|\.email\b|phoneDigits/i);
  });

  it("3. Blocking shows member in blocker's Blocked Users list, unblocking removes them, and other members cannot access or modify the list", () => {
    const users = mockDb.listProfiles();
    assert.ok(users.length >= 3, "Need at least 3 seeded profiles for block isolation test");

    const alice = users[0];
    const bob = users[1];
    const charlie = users[2];

    // Clean start
    mockDb.unblockUser(alice.id, bob.id);
    mockDb.unblockUser(bob.id, alice.id);
    mockDb.unblockUser(charlie.id, bob.id);

    assert.equal(mockDb.getBlockedUsers(alice.id).length, 0);

    // Alice blocks Bob
    mockDb.blockUser(alice.id, bob.id);
    assert.equal(mockDb.isBlocked(alice.id, bob.id), true);
    assert.equal(mockDb.isBlocked(bob.id, alice.id), true, "Blocking must be bidirectional");

    // Bob appears in Alice's Blocked Users list with safe display fields only
    const aliceList = mockDb.getBlockedUsers(alice.id);
    assert.equal(aliceList.length, 1);
    assert.equal(aliceList[0].blockedId, bob.id);
    assert.equal(aliceList[0].firstName, bob.firstName);
    assert.equal("phone" in (aliceList[0] as Record<string, unknown>), false, "Must not expose phone");
    assert.equal("email" in (aliceList[0] as Record<string, unknown>), false, "Must not expose email");

    // Neither Bob nor Charlie can view Alice's block list
    assert.equal(mockDb.getBlockedUsers(bob.id).length, 0, "Blocked target must NOT see blocker's block list");
    assert.equal(mockDb.getBlockedUsers(charlie.id).length, 0, "Third party must NOT see another member's block list");

    // Unauthorized unblock attempt by Bob or Charlie must NOT remove Alice's block
    mockDb.unblockUser(bob.id, alice.id);
    mockDb.unblockUser(charlie.id, bob.id);
    assert.equal(mockDb.isBlocked(alice.id, bob.id), true, "Unauthorized member cannot modify Alice's block");
    assert.equal(mockDb.getBlockedUsers(alice.id).length, 1);

    // Alice unblocks Bob -> Bob disappears from Alice's Blocked Users list
    mockDb.unblockUser(alice.id, bob.id);
    assert.equal(mockDb.isBlocked(alice.id, bob.id), false);
    assert.equal(mockDb.getBlockedUsers(alice.id).length, 0);
  });

  it("4. Supabase layer and SQL RLS enforce least-privilege access to existing blocks table with no private data leakage", () => {
    const supaDb = read("src/lib/supabase/db.ts");
    const sql048 = read("db/migrations/048_master_production_fixes.sql");

    // Reuses existing blocks table & get_my_blocked_users RPC
    assert.match(supaDb, /sb\(\)\.rpc\("get_my_blocked_users"\)/);
    assert.match(supaDb, /sb\(\)\.from\("blocks"\)\.delete\(\)\.eq\("blocker_id", blockerId\)\.eq\("blocked_id", blockedId\)/);

    // Server-side RPC takes no user-id argument and binds strictly to auth.uid()
    assert.match(sql048, /CREATE OR REPLACE FUNCTION public\.get_my_blocked_users\(\)/);
    assert.match(sql048, /WHERE bl\.blocker_id = auth\.uid\(\)/);
    assert.match(sql048, /REVOKE ALL ON FUNCTION public\.get_my_blocked_users\(\) FROM PUBLIC;/);
    assert.match(sql048, /GRANT EXECUTE ON FUNCTION public\.get_my_blocked_users\(\) TO authenticated;/);

    // RLS policies prevent unauthorized viewing, inserting, or deleting another member's blocks
    assert.match(sql048, /CREATE POLICY "blocks_select_own_or_admin"[\s\S]*?USING \(blocker_id = \(SELECT auth\.uid\(\)\) OR public\.is_admin\(\)\)/);
    assert.match(sql048, /CREATE POLICY "blocks_insert_own"[\s\S]*?blocker_id = \(SELECT auth\.uid\(\)\)/);
    assert.match(sql048, /CREATE POLICY "blocks_delete_own"[\s\S]*?USING \(blocker_id = \(SELECT auth\.uid\(\)\)\)/);

    // get_my_blocked_users() never exposes email or phone
    const fnStart = sql048.indexOf("CREATE OR REPLACE FUNCTION public.get_my_blocked_users()");
    const fnEnd = sql048.indexOf("$$;", fnStart);
    const fnBody = sql048.slice(fnStart, fnEnd);
    assert.doesNotMatch(fnBody, /\bphone\b|\bemail\b/i);
  });
});
