import { Op } from "sequelize";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { DocumentChunk, UserFile, sequelize } from "./db";
import type { IndexError as IndexErrorCode } from "./db";
import { beginDocumentWork, finishDocumentWork, storedPdfPath } from "./document-files";
import { chatAvailable, createEmbeddings, embeddingModel } from "./document-ai";

const runPdfTool = promisify(execFile);
const maxPages = 500;
const maxChunks = 2000;
const chunkLength = 1200;
const overlap = 150;
const batchSize = 64;
export const retryableIndexError = "temporary";

class IndexError extends Error {
  constructor(readonly reason: IndexErrorCode) {
    super(reason);
  }
}

async function extractPdf(id: string, signal: AbortSignal) {
  const source = storedPdfPath(id);
  const options = {
    encoding: "utf8" as const,
    signal,
    timeout: 90_000,
    killSignal: "SIGKILL" as const,
    env: { PATH: process.env.PATH, LC_ALL: "C.UTF-8" },
  };
  try {
    const info = await runPdfTool("pdfinfo", [source], { ...options, maxBuffer: 64 * 1024 });
    const pages = Number(/^Pages:\s+(\d+)/m.exec(info.stdout)?.[1]);
    if (/^Encrypted:\s+yes/m.test(info.stdout)) throw new IndexError("encrypted_pdf");
    if (!pages) throw new IndexError("unreadable_pdf");
    if (pages > maxPages) throw new IndexError("index_limit");

    const { stdout } = await runPdfTool("pdftotext", ["-layout", "-enc", "UTF-8", source, "-"], {
      ...options, maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.split("\f").slice(0, pages);
  } catch (error) {
    if (signal.aborted || error instanceof IndexError) throw error;
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new IndexError("index_limit");
      if (typeof error.code === "number") {
        const stderr = "stderr" in error ? error.stderr : undefined;
        throw new IndexError(typeof stderr === "string" && /incorrect password/i.test(stderr)
          ? "encrypted_pdf" : "unreadable_pdf");
      }
    }
    throw error;
  }
}

function splitPages(pages: string[]) {
  const chunks: { page: number; text: string }[] = [];
  for (const [page, value] of pages.entries()) {
    const text = Array.from(value.replaceAll("\u0000", "").trim());
    if (!text.some((character) => /[\p{L}\p{N}]/u.test(character))) continue;

    let start = 0;
    while (start < text.length) {
      let end = Math.min(text.length, start + chunkLength);
      if (end < text.length) {
        let boundary = end;
        while (boundary > end - overlap && !/\s/u.test(text[boundary])) boundary--;
        if (boundary > end - overlap) end = boundary;
      }
      const fragment = text.slice(start, end).join("").trim();
      if (fragment) chunks.push({ page: page + 1, text: fragment });
      if (chunks.length > maxChunks) throw new IndexError("index_limit");
      if (end === text.length) break;
      start = end - overlap;
    }
  }

  if (!chunks.length) throw new IndexError("no_searchable_text");
  return chunks;
}

async function indexFile(file: UserFile, signal: AbortSignal) {
  try {
    const chunks = splitPages(await extractPdf(file.id, signal));
    const embeddings: Buffer[] = [];
    for (let start = 0; start < chunks.length; start += batchSize) {
      const batch = chunks.slice(start, start + batchSize);
      embeddings.push(...await createEmbeddings(batch.map((chunk) => chunk.text), signal));
    }

    await sequelize.transaction(async (transaction) => {
      const current = await UserFile.findByPk(file.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (signal.aborted || !current?.active || current.indexStatus !== "indexing") return;
      if (current.embeddingModel !== embeddingModel) {
        await DocumentChunk.update({ active: 0, text: null, embedding: null }, {
          where: { fileId: current.id }, transaction,
        });
      }
      for (let start = 0; start < chunks.length; start += batchSize) {
        await DocumentChunk.bulkCreate(chunks.slice(start, start + batchSize).map((chunk, offset) => ({
          ...chunk, id: randomUUID(), fileId: file.id, position: start + offset, embedding: embeddings[start + offset], active: 1,
        })), { transaction, updateOnDuplicate: ["page", "text", "embedding", "active"] });
      }
      await current.update({ indexStatus: "ready", indexError: null, embeddingModel }, { transaction });
    });
  } catch (error) {
    if (signal.aborted) return;
    const indexError = error instanceof IndexError ? error.reason : retryableIndexError;
    await UserFile.update({ indexStatus: "failed", indexError }, {
      where: { id: file.id, active: 1, indexStatus: "indexing" },
    });
    if (indexError === retryableIndexError) console.error("Document indexing is temporarily unavailable.", file.id);
  }
}

export async function startPdfIndexer() {
  // shortcut: One API instance owns indexing and the upload volume. Use leased jobs before running multiple API instances.
  await UserFile.update({ indexStatus: "queued", indexError: null }, { where: { indexStatus: "indexing", active: 1 } });
  if (!chatAvailable) return;
  await UserFile.update({ indexStatus: "failed", indexError: "provider_changed" }, {
    where: { active: 1, indexStatus: "ready", embeddingModel: { [Op.ne]: embeddingModel } },
  });

  async function poll() {
    let jobId: string | undefined;
    try {
      const file = await UserFile.findOne({
        where: { indexStatus: "queued", active: 1 },
        order: [["createdAt", "ASC"], ["id", "ASC"]],
      });
      if (!file) return;

      const signal = beginDocumentWork(file.id);
      if (!signal) return;
      jobId = file.id;
      const [claimed] = await UserFile.update({ indexStatus: "indexing", indexError: null }, {
        where: { id: file.id, active: 1, indexStatus: "queued" },
      });
      if (claimed) await indexFile(file, signal);
    } catch {
      console.error("Document indexing worker could not complete its database operation.");
    } finally {
      if (jobId) finishDocumentWork(jobId);
      setTimeout(poll, 1000).unref();
    }
  }

  void poll();
}
