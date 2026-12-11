import { randomBytes } from "node:crypto";
import { chmodSync, chownSync, existsSync, renameSync, writeFileSync } from "node:fs";

const path = "/run/jwt/key";
if (!existsSync(path)) {
  const temporaryPath = path + ".tmp";
  writeFileSync(temporaryPath, randomBytes(32).toString("hex"), { mode: 0o400 });
  chmodSync(temporaryPath, 0o444);
  renameSync(temporaryPath, path);
}
chownSync("/uploads", 1000, 1000);
chmodSync("/uploads", 0o700);
