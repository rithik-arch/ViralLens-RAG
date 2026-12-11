# ViralLens

ViralLens gives each account a private PDF workspace with document chat and page citations.

## Run locally

Install Docker with the Compose plugin. On a fresh checkout, copy `.env.example` to `.env` in the repo root. Set `GEMINI_API_KEY` or `OPENAI_API_KEY` to enable indexing and chat. Gemini takes precedence when both keys are set. Without a key, you can sign up and upload PDFs, which stay queued for indexing.

```bash
docker compose up
```

Compose starts the app and MySQL, runs the database migrations, and creates a session signing key. Open ViralLens, create an account, and upload a searchable PDF. Wait for it to be ready, then ask a question. Supporting quotes and page numbers appear below the answer. [ViralLens on localhost:3000](http://localhost:3000)

The local database is available in phpMyAdmin. Compose keeps accounts and uploaded files in Docker volumes across restarts. The app and database admin UI bind to localhost. [phpMyAdmin on localhost:8080](http://localhost:8080)

## How it works

The frontend uses Next.js, TypeScript, and Tailwind CSS. The TypeScript Express API checks ownership before serving PDFs or chat history. Poppler extracts text with its page layout, then the indexing worker splits it into page-based chunks and stores their embeddings in MySQL. For each question, the API ranks chunks from the selected PDF and sends up to six excerpts with recent conversation context to the configured model. It checks the model's quotes against those excerpts and derives page numbers from the index. If evidence is missing or a citation fails validation, the app says it could not find enough information to answer. [Architecture and API reference](ARTCHITECTURE.md)

## Decisions and trade-offs

- **One PDF per conversation.** This keeps the source of each answer clear and gives each upload a separate history. To replace a document, upload the revision, wait for indexing, and remove the old copy. Both versions stay available until you remove one. Cross-document search and automatic version replacement are outside this version's scope.
- **Searchable PDFs first.** Poppler preserves enough text layout for many tables and gives us page locations for citations. Files are limited to 50 MiB, 500 pages, and 2,000 chunks. Scanned PDFs need a searchable text layer. OCR and structured table extraction would extend support for image-only pages and complex tables.
- **MySQL for the index and queue.** The app can rank chunks from one PDF in the API and use the same database for accounts, chat history, and indexing jobs. That keeps local setup small. Indexing and chat coordination assume a single API instance.

## Biggest risks

- **Answer accuracy.** A valid quote can accompany a wrong claim or calculation. Multi-page tables can span more excerpts than retrieval sends, and unusual layouts can scramble columns. Document text is treated as untrusted input in the answer prompt. The model can still mishandle that input. [Answer instructions](backend/src/document-ai-instructions.ts)
- **Privacy and deletion.** Account checks keep documents and conversations private within ViralLens. The configured provider receives extracted text during indexing and selected excerpts, questions, and recent conversation during chat. Removal deletes the original file and clears stored text, embeddings, and chat content in ViralLens. Inactive file metadata stays in the database. Data already sent to the provider follows its retention terms. [Storage and removal](ARTCHITECTURE.md#4-pdf-upload-indexing-and-library)
- **Provider availability.** Indexing and answers depend on provider latency, quotas, and uptime. The app surfaces failures and lets users retry temporary indexing errors.

## Verification

Use Node.js 24 or later to run the integration suite against an isolated Compose project. It uses synthetic PDFs and a local AI stub, so it needs no provider key.

```bash
APP_PORT=3101 PHPMYADMIN_PORT=8181 docker compose --env-file .env.example -p virallens-chat-test -f compose.yaml -f backend/test/compose.stub.yaml up --build --wait
VIRALLENS_URL=http://localhost:3101 VIRALLENS_RAG_TEST_URL=http://localhost:3101 npm --prefix backend test
```

The suite covers account isolation, upload and deletion, citation validation, follow-up questions, and a table calculation. [Account and file tests](backend/test/integration.test.mjs) · [Document chat tests](backend/test/document-chat.test.mjs)

## AI setup

Codex was used to review ViralLens against the take-home brief and verify the submission from a clean checkout. The repository's agent instructions cover the TypeScript stack, Docker startup, migrations, and handling of credentials and uploaded files. The runtime answer prompt is shared by Gemini and OpenAI. [Agent instructions](AGENTS.md) · [Answer prompt](backend/src/document-ai-instructions.ts)

**One AI mistake we caught.** The answer model failed to calculate a table total even though the PDF contained the input values. We checked Poppler's output and the saved index and confirmed that both the headers and rows were present. We updated the prompt to calculate from the relevant rows and cite the inputs. A regression test uses a synthetic table with January revenue of $12,000 and February revenue of $13,000 and checks for a $25,000 answer with a page citation. We also checked cited Gemini replies with synthetic data. [Table regression](backend/test/document-chat.test.mjs#L172)
