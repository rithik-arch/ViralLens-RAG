import { randomUUID } from "node:crypto";
import express from "express";
import type { Request, Router } from "express";
import { Op } from "sequelize";
import type { Order } from "sequelize";
import { ChatTurn, DocumentChunk, UserFile, sequelize } from "./db";
import type { Citation } from "./db";
import { beginDocumentWork, fileSummary, findOwnedFile, finishDocumentWork, uuidPattern } from "./document-files";
import { HttpError } from "./http";
import { AiAnswerLimitError, AiProviderError, chatAvailable, createEmbeddings, embeddingDimensions, embeddingModel, requestGroundedAnswer } from "./document-ai";
import { retryableIndexError } from "./pdf-index";

const pageSize = 25;
const historySize = 4;
const maxSources = 6;
const questionLimit = 2000;
const turnOrder: Order = [["createdAt", "DESC"], ["id", "DESC"]];
const insufficientEvidence = { answer: "I couldn’t find enough information in this PDF to answer that.", citations: [] };
const standaloneGreeting = /^(?:(?:hi|hello|hey)(?: there)?|good (?:morning|afternoon|evening))[.!?]*$/i;
type Excerpt = { id: string; page: number; text: string };

function presentTurn(turn: ChatTurn) {
  return {
    id: turn.id, question: turn.question, answer: turn.answer, createdAt: turn.createdAt,
    citations: turn.citations ?? [],
  };
}

function unavailable() {
  return new HttpError(503, "chat_unavailable", "Document chat is temporarily unavailable. Try again.");
}

function removed() {
  return new HttpError(404, "file_not_found", "This document could not be found.");
}

function ready(file: UserFile) {
  if (!file.active) throw removed();
  if (file.indexStatus !== "ready" || file.embeddingModel !== embeddingModel) {
    throw new HttpError(409, "index_not_ready", "This PDF is not ready for chat.");
  }
}

function normalizeQuote(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

function groundedAnswer(raw: unknown, excerpts: Excerpt[]): { answer: string; citations: Citation[] } {
  if (!raw || typeof raw !== "object" || !("answerable" in raw) || raw.answerable !== true ||
    !("answer" in raw) || typeof raw.answer !== "string" || !raw.answer.trim() ||
    !("citations" in raw) || !Array.isArray(raw.citations) ||
    raw.citations.length === 0 || raw.citations.length > maxSources) return insufficientEvidence;

  const citations: Citation[] = [];
  for (const item of raw.citations) {
    if (!item || typeof item.id !== "string" || typeof item.quote !== "string") return insufficientEvidence;
    const excerpt = excerpts.find((candidate) => candidate.id === item.id);
    const quote = normalizeQuote(item.quote);
    if (!excerpt || !quote || quote.length > 420 || !normalizeQuote(excerpt.text).includes(quote)) {
      return insufficientEvidence;
    }
    if (!citations.some((citation) => citation.chunkId === excerpt.id && citation.quote === quote)) {
      citations.push({ chunkId: excerpt.id, page: excerpt.page, quote });
    }
  }
  return { answer: raw.answer.trim(), citations };
}

async function retrieve(fileId: string, query: Buffer, priorCitations: Citation[]): Promise<Excerpt[]> {
  const chunks = await DocumentChunk.findAll({
    attributes: ["id", "page", "position", "text", "embedding"],
    where: { fileId, active: 1 },
  });
  const ranked = chunks.flatMap(({ id, page, position, text, embedding }) => {
    if (!text || !embedding || embedding.length !== query.length) return [];
    let score = 0;
    for (let i = 0; i < embeddingDimensions * 4; i += 4) {
      score += query.readFloatLE(i) * embedding.readFloatLE(i);
    }
    return Number.isFinite(score) ? [{ score, position, excerpt: { id, page, text } }] : [];
  });
  ranked.sort((a, b) => b.score - a.score || a.position - b.position);
  const top = ranked.slice(0, maxSources);
  const priorIds = new Set(priorCitations.map(({ chunkId }) => chunkId));
  const primary = top.slice(0, maxSources - 2);
  const prior = ranked.filter((candidate) => priorIds.has(candidate.excerpt.id) && !primary.includes(candidate)).slice(0, 2);
  return [...new Set([...primary, ...prior, ...top])].slice(0, maxSources).map(({ excerpt }) => excerpt);
}

async function createAnswer(file: UserFile, question: string, signal: AbortSignal) {
  const turns = await ChatTurn.findAll({
    attributes: ["question", "answer", "citations"],
    where: { fileId: file.id, active: 1 },
    order: turnOrder,
    limit: historySize,
  });
  const priorCitations = turns.find((turn) => turn.citations?.length)?.citations ?? [];
  const history = turns.reverse().filter((turn) => !standaloneGreeting.test(turn.question ?? ""))
    .map((turn) => ({ question: turn.question, answer: turn.answer }));
  const previousQuestion = history.at(-1)?.question?.slice(0, 600);
  const retrievalQuestion = [question, previousQuestion].filter(Boolean).join("\n");
  const [embedding] = await createEmbeddings([retrievalQuestion], signal, 12_000, true);
  const excerpts = await retrieve(file.id, embedding, priorCitations);
  if (!excerpts.length) return insufficientEvidence;
  const raw = await requestGroundedAnswer({ question, history, excerpts }, signal);
  return groundedAnswer(raw, excerpts);
}

function questionBody(req: Request) {
  const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
  const requestId = typeof req.body?.requestId === "string" ? req.body.requestId.toLowerCase() : "";
  if (!question || question.length > questionLimit || !uuidPattern.test(requestId)) {
    throw new HttpError(400, "invalid_question", "Enter a question of up to 2,000 characters.");
  }
  return { question, requestId };
}

export function addChatRoutes(router: Router) {
  router.get("/files/:id/chat", async (req, res) => {
    const file = await findOwnedFile(req.params.id, res.locals.user.id);
    const where = { fileId: file.id, active: 1 };
    let before;
    if (req.query.before !== undefined) {
      const cursor = req.query.before;
      const previous = typeof cursor === "string" && uuidPattern.test(cursor) &&
        await ChatTurn.findOne({ where: { ...where, id: cursor }, attributes: ["id", "createdAt"] });
      if (!previous) throw new HttpError(400, "invalid_cursor", "This history page could not be loaded.");
      before = { [Op.or]: [
        { createdAt: { [Op.lt]: previous.createdAt } },
        { createdAt: previous.createdAt, id: { [Op.lt]: previous.id } },
      ] };
    }

    const results = await ChatTurn.findAll({
      where: { ...where, ...before },
      order: turnOrder,
      limit: pageSize + 1,
    });
    const page = results.slice(0, pageSize);
    res.json({
      file: fileSummary(file),
      chatAvailable,
      turns: page.map(presentTurn).reverse(),
      before: results.length > pageSize ? page.at(-1)?.id : null,
    });
  });

  router.post("/files/:id/chat", express.json({ limit: "16kb" }), async (req, res) => {
    const userId = res.locals.user.id;
    const file = await findOwnedFile(req.params.id, userId);
    const { question, requestId } = questionBody(req);
    ready(file);
    const signal = beginDocumentWork(file.id);
    if (!signal) throw new HttpError(409, "chat_busy", "Wait for the current answer before asking another question.");
    try {
      ready(await findOwnedFile(file.id, userId));
      const existing = await ChatTurn.findOne({ where: { fileId: file.id, requestId, active: 1 } });
      if (signal.aborted) throw removed();
      if (existing) {
        if (existing.question !== question) {
          throw new HttpError(409, "request_conflict", "Send the new question separately.");
        }
        res.json(presentTurn(existing));
        return;
      }
      const greeting = standaloneGreeting.test(question);
      if (!greeting && !chatAvailable) throw unavailable();
      let result;
      try {
        result = greeting
          ? { answer: "Hi! What would you like to know about this PDF?", citations: [] }
          : await createAnswer(file, question, signal);
      } catch (error) {
        if (signal.aborted) throw removed();
        const reason = error instanceof AiProviderError ? error.message : error instanceof Error ? error.constructor.name : "Unknown error";
        console.error("Document answer failed.", file.id, reason);
        if (error instanceof AiProviderError && error.status === 429) {
          throw new HttpError(429, "chat_rate_limited", "The AI provider has reached its request limit. Try again after the quota resets.");
        }
        if (error instanceof Error && error.name === "TimeoutError") {
          throw new HttpError(504, "chat_timeout", "The AI provider took too long to answer. Try again.");
        }
        if (error instanceof AiAnswerLimitError) {
          throw new HttpError(502, "chat_answer_limit", "The AI response reached its length limit. Try a narrower question.");
        }
        throw unavailable();
      }
      const saved = await sequelize.transaction(async (transaction) => {
        const current = await findOwnedFile(file.id, userId, transaction);
        ready(current);
        if (signal.aborted) throw removed();
        return await ChatTurn.create({
          id: randomUUID(), fileId: file.id, requestId, question, ...result,
        }, { transaction });
      });
      res.status(201).json(presentTurn(saved));
    } finally {
      finishDocumentWork(file.id);
    }
  });

  router.post("/files/:id/index/retry", async (req, res) => {
    const file = await findOwnedFile(req.params.id, res.locals.user.id);
    if (!chatAvailable) throw unavailable();
    const [changed] = await UserFile.update({ indexStatus: "queued", indexError: null }, {
      where: { id: file.id, active: 1, indexStatus: "failed", indexError: { [Op.in]: [retryableIndexError, "provider_changed"] } },
    });
    if (!changed) throw new HttpError(409, "index_retry_unavailable", "This PDF cannot be retried.");
    res.status(202).json({ ...fileSummary(file), indexStatus: "queued", indexError: null });
  });
}
