import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const baseUrl = new URL(process.env.VIRALLENS_URL ?? "http://localhost:3000");
const maxBytes = 50 * 1024 * 1024;
const password = "correct battery staple 42";
const sample = Buffer.from("%PDF-1.7\n% viralLens integration sample\n%%EOF\n");

async function expectStatus(response, status) {
  if (response.status !== status) {
    assert.fail("Expected " + status + ", got " + response.status + ": " + await response.text());
  }
  return response;
}

function api(path, options = {}) {
  const { json, cookie, origin = baseUrl.origin, headers, ...rest } = options;
  return fetch(new URL("/api" + path, baseUrl), {
    ...rest,
    headers: {
      Origin: origin,
      ...(json && { "Content-Type": "application/json" }),
      ...(cookie && { Cookie: cookie }),
      ...headers,
    },
    body: json ? JSON.stringify(json) : rest.body,
  });
}

function account() {
  const username = "smoke_" + randomUUID().slice(0, 8);
  return { username, email: username + "@example.test", password };
}

async function signIn(identifier) {
  const response = await expectStatus(await api("/auth/login", {
    method: "POST", json: { identifier, password },
  }), 200);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  return cookie.split(";")[0];
}

function upload(cookie, bytes, filename = "Résumé.pdf") {
  const body = new FormData();
  body.append("file", new Blob([bytes], { type: "application/pdf" }), filename);
  return api("/files", { method: "POST", cookie, body });
}

async function list(cookie) {
  const response = await expectStatus(await api("/files", { cookie }), 200);
  return (await response.json()).files;
}

async function abortUpload(cookie) {
  const boundary = randomUUID();
  const part = Buffer.from(
    "--" + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="interrupted.pdf"\r\n' +
    "Content-Type: application/pdf\r\n\r\n",
  );
  const connection = request(new URL("/api/files", baseUrl), {
    method: "POST",
    headers: { Origin: baseUrl.origin, Cookie: cookie, "Content-Type": "multipart/form-data; boundary=" + boundary },
  });
  connection.on("error", () => {});
  connection.write(Buffer.concat([part, sample, Buffer.alloc(256 * 1024)]));
  await delay(100);
  connection.destroy();
}

test("accounts and private PDFs through the Compose gateway", { timeout: 40_000 }, async () => {
  const alice = account();
  const bob = account();
  await expectStatus(await api("/me"), 401);
  await expectStatus(await api("/auth/register", { method: "POST", json: alice, origin: "http://foreign.test" }), 403);
  await expectStatus(await api("/auth/register", { method: "POST", json: { ...alice, password: "short" } }), 400);
  const registration = await expectStatus(await api("/auth/register", { method: "POST", json: alice }), 201);
  assert.equal(registration.headers.get("set-cookie"), null);
  await expectStatus(await api("/auth/register", {
    method: "POST", json: { ...alice, email: "other-" + alice.email, username: alice.username.toUpperCase() },
  }), 409);
  await expectStatus(await api("/auth/register", {
    method: "POST", json: { ...alice, email: alice.email.toUpperCase(), username: "other_" + alice.username },
  }), 409);
  await expectStatus(await api("/auth/register", { method: "POST", json: bob }), 201);
  await expectStatus(await api("/auth/login", {
    method: "POST", json: { identifier: alice.email, password: "incorrect password" },
  }), 401);

  const aliceCookie = await signIn(alice.email.toUpperCase());
  const bobCookie = await signIn(bob.username.toUpperCase());
  const me = await expectStatus(await api("/me", { cookie: aliceCookie }), 200);
  const { username, email, createdAt, passwordHash } = await me.json();
  assert.equal(username, alice.username);
  assert.equal(email, alice.email);
  assert.ok(createdAt);
  assert.equal(passwordHash, undefined);

  const first = await (await expectStatus(await upload(aliceCookie, sample), 201)).json();
  const second = await (await expectStatus(await upload(aliceCookie, sample), 201)).json();
  assert.notEqual(first.id, second.id);
  assert.equal(first.name, "Résumé.pdf");
  assert.equal((await list(aliceCookie)).length, 2);
  assert.deepEqual(await list(bobCookie), []);
  const download = "/files/" + first.id + "/download";
  await expectStatus(await api(download, { cookie: bobCookie }), 404);
  await expectStatus(await api("/files/" + first.id, { method: "DELETE", cookie: bobCookie }), 404);
  const response = await expectStatus(await api(download, { cookie: aliceCookie }), 200);
  assert.match(response.headers.get("content-disposition"), /^attachment;/i);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), sample);

  await expectStatus(await upload(aliceCookie, Buffer.from("Invalid PDF content.")), 415);
  await expectStatus(await upload(aliceCookie, sample, "document.txt"), 415);
  await expectStatus(await api("/files", {
    method: "POST", cookie: aliceCookie, headers: { "Content-Type": "multipart/form-data" }, body: sample,
  }), 400);
  await abortUpload(aliceCookie);
  assert.equal((await list(aliceCookie)).length, 2);
  const large = Buffer.alloc(maxBytes + 1, 32);
  sample.copy(large);
  const exact = await (await expectStatus(await upload(aliceCookie, large.subarray(0, maxBytes), "limit.pdf"), 201)).json();
  assert.equal(exact.size, maxBytes);
  await expectStatus(await upload(aliceCookie, large, "over-limit.pdf"), 413);
  assert.equal((await list(aliceCookie)).length, 3);

  for (const file of [first, second, exact]) {
    await expectStatus(await api("/files/" + file.id, { method: "DELETE", cookie: aliceCookie }), 204);
  }
  await expectStatus(await api("/files/" + first.id, { method: "DELETE", cookie: aliceCookie }), 204);
  await expectStatus(await api(download, { cookie: aliceCookie }), 404);
  assert.deepEqual(await list(aliceCookie), []);
  await expectStatus(await api("/auth/logout", { method: "POST", cookie: aliceCookie }), 204);
  await expectStatus(await api("/me", { cookie: aliceCookie }), 401);
});
