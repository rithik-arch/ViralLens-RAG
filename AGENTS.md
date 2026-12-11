# ViralLens project instructions

- Use TypeScript for the Next.js frontend in `frontend/` and the Express API in `backend/`.
- Start the local stack from the repo root with `docker compose up`. See `Codex-dev-helper/setup/local-environment.md`.
- Apply schema changes through Sequelize migrations. Keep database rows for removed records and mark them inactive.
- Keep credentials and uploaded documents out of Git. Commit or push only with explicit approval.
- Save task plans under `Codex-plans/todo/`, then move completed plans to `Codex-plans/completed/` and record the completion date and outcome.
- Put reference material in a topic subfolder under `Codex-notes/` and developer guides in a topic subfolder under `Codex-dev-helper/`.
