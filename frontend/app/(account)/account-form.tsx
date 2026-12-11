"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { failureMessage } from "@/lib/api";

type AccountFormProps =
  | { mode: "register" }
  | { mode: "login"; registered: boolean; expired: boolean };

export function AccountForm(props: AccountFormProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const registering = props.mode === "register";
  const title = registering ? "Create your account" : "Sign in";
  const action = registering ? "Create account" : "Sign in";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    setPending(true);
    try {
      const response = await fetch("/api/auth/" + props.mode, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(form)),
      });
      if (!response.ok) {
        setError(await failureMessage(response, "Try again in a moment."));
        return;
      }
      window.location.replace(registering ? "/login?registered=1" : "/documents");
    } catch {
      setError("Could not reach ViralLens. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="sky-panel account-content" aria-labelledby="account-title">
      <h1 id="account-title">{title}</h1>
      <p className="account-intro">{registering ? "Keep your PDFs in a private workspace." : "Open your private PDF workspace."}</p>
      {props.mode === "login" && props.registered && (
        <p className="account-notice" role="status">Your account is ready. Sign in to open your workspace.</p>
      )}
      {props.mode === "login" && props.expired && (
        <p className="account-notice" role="status">Your session ended. Sign in to continue.</p>
      )}
      <form className="account-form" method="post" onSubmit={submit} aria-busy={pending}>
        {registering ? (
          <>
            <div className="field">
              <label htmlFor="email">Email address</label>
              <input className="input" id="email" name="email" type="email" autoComplete="email" autoCorrect="off"
                autoCapitalize="none" spellCheck={false} maxLength={254} required />
            </div>
            <div className="field">
              <label htmlFor="username">Username</label>
              <p id="username-hint" className="field-hint">Use 3–32 letters, numbers, or underscores.</p>
              <input className="input" id="username" name="username" autoComplete="username" autoCorrect="off" autoCapitalize="none" spellCheck={false}
                pattern="[a-zA-Z0-9_]{3,32}" minLength={3} maxLength={32} aria-describedby="username-hint" required />
            </div>
          </>
        ) : (
          <div className="field">
            <label htmlFor="identifier">Email or username</label>
            <input className="input" id="identifier" name="identifier" autoComplete="username" autoCorrect="off"
              autoCapitalize="none" spellCheck={false} maxLength={254} required />
          </div>
        )}
        <div className="field">
          <label htmlFor="password">Password</label>
          {registering && <p id="password-hint" className="field-hint">Use 12–128 characters.</p>}
          <div className="password-control">
            <input className="input" id="password" name="password" type={showPassword ? "text" : "password"}
              autoComplete={registering ? "new-password" : "current-password"}
              minLength={registering ? 12 : undefined} maxLength={128}
              aria-describedby={registering ? "password-hint" : undefined} spellCheck={false} autoCapitalize="none" autoCorrect="off" required />
            <button className="btn workspace-subtle password-visibility" type="button"
              aria-controls="password" onClick={() => setShowPassword(!showPassword)}>
              {showPassword ? "Hide" : "Show"}<span className="sr-only"> password</span>
            </button>
          </div>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn workspace-primary" type="submit" disabled={pending}>
          {pending && <span className="loading loading-dots loading-xs" aria-hidden="true" />}
          {pending ? (registering ? "Creating account…" : "Signing in…") : action}
        </button>
      </form>
      <p className="account-switch">
        {registering ? "Already have an account? " : "New to ViralLens? "}
        <Link href={registering ? "/login" : "/register"}>{registering ? "Sign in" : "Create an account"}</Link>
      </p>
    </section>
  );
}
