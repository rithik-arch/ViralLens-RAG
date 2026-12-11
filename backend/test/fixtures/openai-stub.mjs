import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const retried = new Set();
const answerAttempts = new Map();
createServer(async (req, res) => {
  function json(data, status = 200) {
    if (res.destroyed) return;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  }
  if (req.url === "/healthz") return json({ ready: true });
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks));
    if (req.url === "/v1/embeddings") {
      assert.equal(input.model, "text-embedding-3-small");
      assert.equal(input.dimensions, 1536);
      assert.ok(input.input.every((text) => !text.split("\n").includes("hi")), "The greeting should stay out of retrieval");
      const transient = input.input.find((text) => text.includes("Index retry fixture"));
      if (transient && !retried.has(transient)) {
        retried.add(transient);
        return json({}, 503);
      }
      if (input.input.some((text) => text.includes("Hold indexing fixture"))) await delay(3500);
      return json({ data: input.input.map((text, index) => {
        const values = Array(1536).fill(0);
        values[/so no react/i.test(text) ? 1 : /reserve|amount|limit|next\.js|frontend/i.test(text) ? 0 : 1] = 1;
        return { index, embedding: values };
      }) });
    }
    assert.equal(req.url, "/v1/responses");
    assert.equal(input.store, false);
    assert.ok(!input.tools);
    const { question, excerpts, history } = JSON.parse(input.input);
    if (question === "what is the total revenue" || question === "list the users") {
      const revenue = question === "what is the total revenue";
      assert.match(input.instructions, revenue ? /calculate totals/i : /map natural wording to table headings/i);
      const source = excerpts.find(({ text }) => text.includes("Monthly Report"));
      assert.ok(source);
      const quote = revenue
        ? source.text.split("Monthly Report")[1].trim()
        : source.text.split("Monthly Report")[0].trim();
      const answer = revenue ? "Total revenue was $25,000 for Jan through Feb ($12,000 + $13,000)." : "The entries listed are Avery and Blair.";
      return json({
        status: "completed", output: [{ type: "message", content: [{ type: "output_text",
          text: JSON.stringify({ answerable: true, answer, citations: [{ id: source.id, quote }] }) }] }],
      });
    }
    if (question.startsWith("Transient answer fixture")) {
      const attempts = (answerAttempts.get(question) ?? 0) + 1;
      answerAttempts.set(question, attempts);
      if (attempts <= 2) return json({}, 503);
    }
    if (question.startsWith("Unavailable answer fixture")) {
      const attempts = (answerAttempts.get(question) ?? 0) + 1;
      answerAttempts.set(question, attempts);
      return json({}, attempts <= 3 ? 503 : 429);
    }
    if (question.includes("Hold chat answer")) await delay(3500);
    if (question.includes("Check conversation")) assert.ok(history.length > 0);
    if (question.includes("PDF with no answer")) return json({
      status: "completed", output: [{ type: "message", content: [{ type: "output_text",
        text: JSON.stringify({ answerable: false, answer: "", citations: [] }) }] }],
    });
    const stackQuestion = /frontend|so no react/i.test(question);
    const followUp = /so no react/i.test(question);
    const requirement = "The frontend must use Next.js and Tailwind CSS.";
    const found = excerpts.find(({ text }) => text.includes(stackQuestion ? requirement : "Reserve amount"));
    if (stackQuestion) {
      assert.match(input.instructions, /apply explicit requirements/i);
      assert.ok(found, "The cited frontend requirement should be available for the follow-up");
      if (followUp) assert.equal(history.at(-1).answer, requirement);
    }
    const answer = stackQuestion
      ? followUp ? "No. The assignment requires Next.js for the frontend, so standalone React is not a substitute." : requirement
      : "The reserve amount is 4200.";
    const quote = stackQuestion ? requirement
      : question.includes("Invent citation") ? "Never stated in this document" : "Reserve amount   4200";
    return json({
      status: "completed", output: [{ type: "message", content: [{ type: "output_text",
        text: JSON.stringify({ answerable: true, answer,
          citations: [{ id: found?.id ?? "unknown", quote }] }) }] }],
    });
  } catch (error) {
    console.error(error.name, error.message);
    json({}, 400);
  }
}).listen(4400, "0.0.0.0");
