import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { testPdf } from "./fixtures/pdf.mjs";

const origin = process.env.VIRALLENS_RAG_TEST_URL;
const original = testPdf([
  ["Budget notes", "Annual review in July."],
  ["Budget item          Amount", "Reserve amount       4200"],
]);

async function api(path, { cookie, method = "GET", body, status = 200 } = {}) {
  const headers = { Origin: origin };
  if (cookie) headers.Cookie = cookie;
  if (body && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const response = await fetch(origin + "/api" + path, { method, headers, body });
  if (response.status !== status) assert.fail("Expected HTTP " + status + ", got " + response.status + ": " + await response.text());
  return response;
}

async function account() {
  const username = "rag_" + randomUUID().slice(0, 8);
  const password = "synthetic passphrase 042";
  await api("/auth/register", {
    method: "POST", body: { username, email: username + "@example.test", password }, status: 201,
  });
  const response = await api("/auth/login", { method: "POST", body: { identifier: username, password } });
  return response.headers.get("set-cookie").split(";")[0];
}

async function upload(cookie, pdf, filename = "budget.pdf") {
  const body = new FormData();
  body.append("file", new Blob([pdf], { type: "application/pdf" }), filename);
  const response = await api("/files", { method: "POST", cookie, body, status: 201 });
  const file = await response.json();
  assert.equal(file.indexStatus, "queued");
  return file;
}

function chat(cookie, id, options) {
  return api("/files/" + id + "/chat", { cookie, ...options });
}

async function waitForIndex(cookie, id, status) {
  let current;
  for (let attempt = 0; attempt < 70; attempt++) {
    current = (await (await chat(cookie, id)).json()).file;
    if (current.indexStatus === status) return current;
    if (current.indexStatus === "failed") break;
    await delay(100);
  }
  assert.fail("Expected " + status + ", got " + JSON.stringify(current));
}

test("new PDFs have owner-only chat, verified citations, and durable turns", {
  skip: !origin && "Set VIRALLENS_RAG_TEST_URL to the stack running the stub",
  timeout: 35_000,
}, async () => {
  const owner = await account();
  const stranger = await account();
  const file = await upload(owner, original);
  await waitForIndex(owner, file.id, "ready");

  const question = { question: "Transient answer fixture: What is the reserve amount? " + randomUUID(), requestId: randomUUID() };
  for (const [suffix, method, body] of [
    ["/chat", "GET"], ["/chat", "POST", question], ["/index/retry", "POST"],
  ]) {
    await api("/files/" + file.id + suffix, { cookie: stranger, method, body, status: 404 });
  }
  const first = await (await chat(owner, file.id, { method: "POST", body: question, status: 201 })).json();
  assert.equal(first.answer, "The reserve amount is 4200.");
  assert.equal(first.citations[0].page, 2);
  assert.equal(first.citations[0].quote, "Reserve amount 4200");
  assert.deepEqual(await (await chat(owner, file.id, { method: "POST", body: question })).json(), first);
  await chat(owner, file.id, {
    method: "POST", body: { ...question, question: "A different question" }, status: 409,
  });

  const greeting = await (await chat(owner, file.id, {
    method: "POST", body: { question: "hi", requestId: randomUUID() }, status: 201,
  })).json();
  assert.equal(greeting.answer, "Hi! What would you like to know about this PDF?");
  assert.deepEqual(greeting.citations, []);

  for (const [next, cited] of [
    ["Hi, Check conversation: how much was it?", true],
    ["Invent citation", false],
    ["PDF with no answer", false],
  ]) {
    const created = await (await chat(owner, file.id, {
      method: "POST", body: { question: next, requestId: randomUUID() }, status: 201,
    })).json();
    assert.equal(created.citations.length, cited ? 1 : 0);
    if (!cited) assert.match(created.answer, /couldn’t find enough/i);
  }

  const history = await (await chat(owner, file.id)).json();
  assert.equal(history.turns.length, 5);
  assert.equal(history.turns[0].id, first.id);
  assert.deepEqual(history.turns[1], greeting);

  const unavailable = await chat(owner, file.id, {
    method: "POST", body: { question: "Unavailable answer fixture " + randomUUID(), requestId: randomUUID() }, status: 503,
  });
  assert.equal((await unavailable.json()).error.code, "chat_unavailable");
  assert.equal((await (await chat(owner, file.id)).json()).turns.length, 5);

  const newer = await upload(owner, testPdf([["New edition with separate content."]]));
  await waitForIndex(owner, newer.id, "ready");
  assert.notEqual(newer.id, file.id);
  assert.deepEqual((await (await chat(owner, newer.id)).json()).turns, []);

  const scan = await upload(owner, testPdf([null]), "scan.pdf");
  assert.equal((await waitForIndex(owner, scan.id, "failed")).indexError, "no_searchable_text");
  const originalDownload = await api("/files/" + scan.id + "/download", { cookie: owner });
  assert.deepEqual(Buffer.from(await originalDownload.arrayBuffer()), testPdf([null]));
  await api("/files/" + scan.id + "/index/retry", { cookie: owner, method: "POST", status: 409 });

  const long = await upload(owner, testPdf(Array(501).fill(null)), "long.pdf");
  assert.equal((await waitForIndex(owner, long.id, "failed")).indexError, "index_limit");

  const later = await upload(owner, testPdf([["Index retry fixture " + randomUUID(), "Reserve amount 4200"]]), "retry.pdf");
  assert.equal((await waitForIndex(owner, later.id, "failed")).indexError, "temporary");
  await api("/files/" + later.id + "/index/retry", { cookie: owner, method: "POST", status: 202 });
  await waitForIndex(owner, later.id, "ready");

  const indexing = await upload(owner, testPdf([["Hold indexing fixture", "Reserve amount 4200"]]), "indexing.pdf");
  await waitForIndex(owner, indexing.id, "indexing");
  await api("/files/" + indexing.id, { cookie: owner, method: "DELETE", status: 204 });
  await chat(owner, indexing.id, { status: 404 });

  const pending = chat(owner, file.id, {
    method: "POST", body: { question: "Hold chat answer", requestId: randomUUID() }, status: 404,
  });
  await delay(350);
  await api("/files/" + file.id, { cookie: owner, method: "DELETE", status: 204 });
  await pending;
  await chat(owner, file.id, { status: 404 });
  await api("/files/" + file.id + "/download", { cookie: owner, status: 404 });
  for (const document of [newer, scan, long, later]) {
    await api("/files/" + document.id, { cookie: owner, method: "DELETE", status: 204 });
  }
});

test("a short follow-up retains the source for a required technology", {
  skip: !origin && "Set VIRALLENS_RAG_TEST_URL to the stack running the stub",
  timeout: 15_000,
}, async () => {
  const requirement = "The frontend must use Next.js and Tailwind CSS.";
  const owner = await account();
  const pages = Array.from({ length: 6 }, (_, index) => ["Unrelated notes for topic " + index]);
  const file = await upload(owner, testPdf([...pages, [requirement]]), "frontend-requirements.pdf");
  try {
    await waitForIndex(owner, file.id, "ready");
    for (const question of ["What is the required frontend?", "so no react js"]) {
      const turn = await (await chat(owner, file.id, {
        method: "POST", body: { question, requestId: randomUUID() }, status: 201,
      })).json();
      assert.equal(turn.citations[0].page, 7);
      assert.equal(turn.citations[0].quote, requirement);
      if (question.startsWith("so")) assert.match(turn.answer, /^No\..*requires Next\.js/);
    }
  } finally {
    await api("/files/" + file.id, { cookie: owner, method: "DELETE", status: 204 });
  }
});

test("table questions return a calculated total and the listed names with page citations", {
  skip: !origin && "Set VIRALLENS_RAG_TEST_URL to the stack running the stub",
  timeout: 15_000,
}, async () => {
  const owner = await account();
  const file = await upload(owner, testPdf([[
    "ID       Name        Category",
    "1        Avery       Type A",
    "2        Blair       Type B",
    "Monthly Report",
    "Month     Revenue    Expenses    Profit",
    "Jan       $12,000    $9,000      $3,000",
    "Feb       $13,000    $9,000      $4,000",
  ]]), "monthly-report.pdf");
  try {
    await waitForIndex(owner, file.id, "ready");
    for (const [question, expected, quote] of [
      ["what is the total revenue", /\$25,000.*Jan.*Feb/, "Month Revenue Expenses Profit Jan $12,000 $9,000 $3,000 Feb $13,000 $9,000 $4,000"],
      ["list the users", /Avery.*Blair/, "ID Name Category 1 Avery Type A 2 Blair Type B"],
    ]) {
      const turn = await (await chat(owner, file.id, {
        method: "POST", body: { question, requestId: randomUUID() }, status: 201,
      })).json();
      assert.match(turn.answer, expected);
      assert.equal(turn.citations[0].page, 1);
      assert.equal(turn.citations[0].quote, quote);
    }
  } finally {
    await api("/files/" + file.id, { cookie: owner, method: "DELETE", status: 204 });
  }
});
