"use client";

export default function WorkspaceError({ reset }: { reset: () => void }) {
  return (
    <main className="workspace-main workspace-heading">
      <h1>Workspace unavailable</h1>
      <p>ViralLens couldn’t load your workspace. Try again in a moment.</p>
      <button type="button" className="button button-primary" onClick={reset}>Try again</button>
    </main>
  );
}
