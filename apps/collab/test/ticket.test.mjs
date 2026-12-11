import { test } from "node:test";
import assert from "node:assert/strict";
import { signTicket, verifyTicket } from "../ticket.mjs";

const SECRET = "x".repeat(40);
const now = Date.now();
const base = {
  v: 1,
  u: "11111111-1111-4111-8111-111111111111",
  n: "Asha",
  p: "aaaaaaaa-1111-4111-8111-111111111111",
  f: "bbbbbbbb-1111-4111-8111-111111111111",
  g: "cccccccc-1111-4111-8111-111111111111",
  r: "editor",
  c: 3,
  exp: Math.floor(now / 1000) + 60,
};

test("a good ticket verifies", () => {
  const t = verifyTicket(signTicket(base, SECRET), SECRET, now);
  assert.equal(t.user, base.u);
  assert.equal(t.role, "editor");
});

test("wrong secret, tampering and junk are refused", () => {
  assert.equal(verifyTicket(signTicket(base, SECRET), "y".repeat(40), now), null);
  const tok = signTicket(base, SECRET);
  const [body, mac] = tok.split(".");
  const forged = Buffer.from(JSON.stringify({ ...base, r: "owner" })).toString("base64url");
  assert.equal(verifyTicket(`${forged}.${mac}`, SECRET, now), null);
  assert.equal(verifyTicket(`${body}.${mac}x`, SECRET, now), null);
  assert.equal(verifyTicket(`${body}`, SECRET, now), null);
  assert.equal(verifyTicket("a.b.c", SECRET, now), null);
  assert.equal(verifyTicket(null, SECRET, now), null);
  assert.equal(verifyTicket("x".repeat(5000), SECRET, now), null);
});

test("expired or too-long-lived tickets are refused", () => {
  assert.equal(verifyTicket(signTicket({ ...base, exp: Math.floor(now / 1000) - 1 }, SECRET), SECRET, now), null);
  assert.equal(verifyTicket(signTicket({ ...base, exp: Math.floor(now / 1000) + 3600 }, SECRET), SECRET, now), null);
});

test("fields are checked", () => {
  for (const bad of [{ r: "admin" }, { u: "not-a-uuid" }, { f: "../x" }, { g: undefined }, { n: "x".repeat(81) }, { c: 9 }, { v: 2 }]) {
    assert.equal(verifyTicket(signTicket({ ...base, ...bad }, SECRET), SECRET, now), null, JSON.stringify(bad));
  }
  const presence = verifyTicket(signTicket({ ...base, f: "presence", g: null }, SECRET), SECRET, now);
  assert.equal(presence.file, "presence");
});
