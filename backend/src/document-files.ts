import { join, resolve } from "node:path";
import type { Transaction } from "sequelize";
import { UserFile } from "./db";
import { HttpError } from "./http";

export const uploadDir = resolve(process.env.UPLOAD_DIR ?? "data/uploads");
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function storedPdfPath(id: string) {
  if (!uuidPattern.test(id)) throw new Error("Invalid document storage ID.");
  return join(uploadDir, id);
}

export function fileSummary(file: UserFile) {
  return {
    id: file.id, name: file.originalName, size: file.size, createdAt: file.createdAt,
    indexStatus: file.indexStatus, indexError: file.indexError,
  };
}

export async function findOwnedFile(id: string, userId: string, transaction?: Transaction, includeInactive = false) {
  const file = uuidPattern.test(id) && await UserFile.findOne({
    where: { id, userId, ...(includeInactive ? {} : { active: 1 }) },
    transaction,
    lock: transaction?.LOCK.UPDATE,
  });
  if (!file) throw new HttpError(404, "file_not_found", "This document could not be found.");
  return file;
}

const activeWork = new Map<string, AbortController>();

export function beginDocumentWork(id: string) {
  if (activeWork.has(id)) return;
  const controller = new AbortController();
  activeWork.set(id, controller);
  return controller.signal;
}

export function finishDocumentWork(id: string) {
  activeWork.delete(id);
}

export function cancelDocumentWork(id: string) {
  activeWork.get(id)?.abort();
}
