import express from "express";
import type { ErrorRequestHandler } from "express";
import multer from "multer";
import { addAuthRoutes, checkOrigin } from "./auth";
import { sequelize } from "./db";
import { addChatRoutes } from "./chat";
import { startPdfIndexer } from "./pdf-index";
import { addFileRoutes, prepareFileStorage } from "./files";
import { HttpError, sendError } from "./http";
import { migrator } from "./migrate";

const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.destroyed) return;
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error instanceof HttpError) {
    sendError(res, error.status, error.code, error.message);
    return;
  }
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      sendError(res, 413, "file_too_large", "Choose a PDF of 50 MiB or less.");
      return;
    }
    sendError(res, 400, "invalid_upload", "Send exactly one PDF.");
    return;
  }

  if (error && typeof error === "object" && "type" in error) {
    if (error.type === "entity.too.large") {
      sendError(res, 413, "request_too_large", "The request is too large.");
      return;
    }
    if (error.type === "entity.parse.failed") {
      sendError(res, 400, "invalid_json", "Send valid JSON.");
      return;
    }
  }

  console.error("ViralLens API request failed.", error instanceof Error ? error.name : "Unknown error");
  sendError(res, 500, "internal_error", "Something went wrong. Try again.");
};

async function start() {
  await sequelize.authenticate();
  await migrator.up();
  await prepareFileStorage();
  await startPdfIndexer();

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.get("/healthz", async (_req, res) => {
    await sequelize.authenticate();
    res.sendStatus(204);
  });

  const api = express.Router();
  api.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("X-Content-Type-Options", "nosniff");
    next();
  });
  api.use(checkOrigin);
  await addAuthRoutes(api);
  addFileRoutes(api);
  addChatRoutes(api);
  api.use((_req, res) => sendError(res, 404, "not_found", "This endpoint could not be found."));
  app.use("/api", api);
  app.use(errorHandler);

  const port = Number(process.env.PORT ?? 4000);
  app.listen(port, "0.0.0.0", () => console.log("ViralLens API listening on port", port));
}

start().catch(async (error: unknown) => {
  console.error("Could not start the ViralLens API.", error);
  process.exitCode = 1;
  await sequelize.close();
});
