import { readFileSync } from "node:fs";

export function secret(name: string): string {
  const path = process.env[name + "_FILE"];
  const value = path ? readFileSync(path, "utf8").trim() : process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}
