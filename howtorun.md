# Run ViralLens locally

1. Install Docker with the Compose plugin.
2. From the repository root, copy `.env.example` to `.env` if you don't already have one. Set `GEMINI_API_KEY` or `OPENAI_API_KEY` in `.env` to enable PDF indexing and chat.
3. Start the app from the repository root.

   ```bash
   docker compose up
   ```

4. Open [http://localhost:3000](http://localhost:3000).
