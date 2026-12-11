import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { RequestHandler, Router } from "express";
import multer from "multer";
import { ChatTurn, DocumentChunk, UserFile, sequelize } from "./db";
import { cancelDocumentWork, fileSummary, findOwnedFile, uploadDir, uuidPattern } from "./document-files";
import { HttpError } from "./http";
import { chatAvailable, aiProvider } from "./document-ai";

const maxFileBytes = 50 * 1024 * 1024;
const stagingDir = join(uploadDir, ".incoming");
const signature = Buffer.from("%PDF-");
const receivePdf = multer({
  defParamCharset: "utf8",
  storage: multer.diskStorage({
    destination: stagingDir,
    filename: (_req, _file, done) => done(null, randomUUID()),
  }),
  limits: { fileSize: maxFileBytes, files: 1, fields: 0, parts: 1, fieldNameSize: 32 },
}).single("file");

const upload: RequestHandler = (req, res, next) => {
  if (!req.is("multipart/form-data")) {
    throw new HttpError(415, "multipart_required", "Send one PDF using multipart form data.");
  }
  receivePdf(req, res, (error?: unknown) => {
    // Busboy reports malformed multipart input as plain errors.
    if (error instanceof Error && [
      "Multipart: Boundary not found", "Malformed content type", "Malformed part header",
      "Unexpected end of form", "Unexpected end of file",
    ].includes(error.message)) {
      next(new HttpError(400, "invalid_upload", "The upload was incomplete or malformed. Try again."));
      return;
    }
    next(error);
  });
};

async function purge(file: UserFile) {
  await rm(join(uploadDir, file.id), { force: true });
  await file.update({ purgedAt: new Date() });
}

async function removePartial(path: string) {
  await rm(path, { force: true }).catch((error: unknown) => {
    console.error("Could not clean up an incomplete upload.", error);
  });
}

export async function prepareFileStorage() {
  await mkdir(stagingDir, { recursive: true, mode: 0o700 });

  // Single API instance owns this volume. Startup runs before it accepts uploads.
  for (const name of await readdir(stagingDir)) {
    if (uuidPattern.test(name)) await removePartial(join(stagingDir, name));
  }

  const files = await UserFile.findAll({ attributes: ["id", "active", "purgedAt"] });
  const fileIds = new Set(files.map((file) => file.id));
  for (const name of await readdir(uploadDir)) {
    if (uuidPattern.test(name) && !fileIds.has(name)) await removePartial(join(uploadDir, name));
  }
  for (const file of files) {
    if (!file.active && !file.purgedAt) {
      await purge(file).catch((error: unknown) => {
        console.error("Could not finish removing a document.", error);
      });
    }
  }
}

async function requirePdf(file: Express.Multer.File) {
  const name = basename(file.originalname.replaceAll("\\", "/")).normalize("NFC").trim();
  if (file.size > maxFileBytes) throw new HttpError(413, "file_too_large", "Choose a PDF of 50 MiB or less.");
  if (!/\.pdf$/i.test(name) || name.length > 255 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new HttpError(415, "invalid_pdf", "Choose a PDF with a valid filename.");
  }
  const handle = await open(file.path, "r");
  try {
    const header = Buffer.alloc(signature.length);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead !== signature.length || !header.equals(signature)) {
      throw new HttpError(415, "invalid_pdf", "This file does not have a PDF header.");
    }
  } finally {
    await handle.close();
  }
  return name;
}

export function addFileRoutes(router: Router) {
  router.get("/files", async (_req, res) => {
    const files = await UserFile.findAll({
      where: { userId: res.locals.user.id, active: 1 },
      order: [["createdAt", "DESC"], ["id", "DESC"]],
    });
    res.json({ files: files.map(fileSummary), chatAvailable, aiProvider });
  });

  router.post("/files", upload, async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, "file_required", "Choose one PDF to upload.");

    try {
      const originalName = await requirePdf(file);
      await chmod(file.path, 0o600);
      const finalPath = join(uploadDir, file.filename);
      await rename(file.path, finalPath);
      try {
        const saved = await UserFile.create({
          id: file.filename,
          userId: res.locals.user.id,
          originalName,
          size: file.size,
          indexStatus: "queued",
        });
        res.status(201).json(fileSummary(saved));
      } catch (error) {
        // A lost database response can leave a committed row. Confirm before deleting its bytes.
        const existing = await UserFile.findByPk(file.filename).catch(() => undefined);
        if (existing === null) await removePartial(finalPath);
        throw error;
      }
    } finally {
      await removePartial(file.path);
    }
  });

  router.get("/files/:id/download", async (req, res, next) => {
    const file = await findOwnedFile(req.params.id, res.locals.user.id);
    res.type("application/pdf");
    res.download(file.id, file.originalName, {
      root: uploadDir, cacheControl: false, acceptRanges: false,
    }, (error) => {
      if (error && !res.headersSent && "code" in error && error.code === "ENOENT") {
        res.removeHeader("Content-Disposition");
        res.removeHeader("Content-Type");
        next(new HttpError(404, "file_not_found", "This document could not be found."));
        return;
      }
      if (error) next(error);
    });
  });

  router.delete("/files/:id", async (req, res) => {
    const file = await sequelize.transaction(async (transaction) => {
      const owned = await findOwnedFile(req.params.id, res.locals.user.id, transaction, true);
      if (!owned.active) return owned;

      await owned.update({ active: 0, indexStatus: "not_indexed", indexError: null }, { transaction });
      const options = { where: { fileId: owned.id }, transaction };
      await DocumentChunk.update({ active: 0, text: null, embedding: null }, options);
      await ChatTurn.update({ active: 0, question: null, answer: null, citations: null }, options);
      return owned;
    });
    cancelDocumentWork(file.id);
    if (!file.purgedAt) {
      try {
        await purge(file);
      } catch (error) {
        console.error("Could not finish removing a document.", error);
        throw new HttpError(503, "removal_incomplete", "The document is hidden. Try removing it again to finish cleanup.");
      }
    }
    res.status(204).end();
  });
}
