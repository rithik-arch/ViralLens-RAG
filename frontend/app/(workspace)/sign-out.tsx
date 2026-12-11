"use client";

import { useState } from "react";
import { failureMessage } from "@/lib/api";

export function SignOut() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function signOut() {
    setError("");
    setPending(true);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (response.ok || response.status === 401) {
        window.location.replace("/login");
        return;
      }
      setError(await failureMessage(response, "Could not sign out. Try again."));
    } catch {
      setError("Could not reach ViralLens. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="workspace-logout">
      <button type="button" className="btn btn-sm workspace-subtle" onClick={signOut} disabled={pending}>
        {pending ? "Logging out…" : "Log out"}
      </button>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
