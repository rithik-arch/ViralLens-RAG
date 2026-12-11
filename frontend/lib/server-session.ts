import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import type { Viewer } from "./api";

const apiOrigin = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";

export async function privateRequest(path: "/me" | "/files" | `/files/${string}/chat`) {
  const session = (await cookies()).get("virallens_session");
  if (!session) redirect("/login");

  const response = await fetch(apiOrigin + "/api" + path, {
    headers: { cookie: session.name + "=" + encodeURIComponent(session.value) },
    cache: "no-store",
  });
  if (response.status === 401) redirect("/login?expired=1");
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error("Unable to load your ViralLens workspace.");
  return response;
}

export const requireViewer = cache(async () => {
  const response = await privateRequest("/me");
  return await response.json() as Viewer;
});
