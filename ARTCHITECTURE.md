# ViralLens architecture

ViralLens is a private PDF workspace. A user creates an account, signs in, uploads a PDF, and asks questions about it. Each PDF has its own chat history. Answers show supporting quotes and page numbers underneath the response.

## 1. System overview

```mermaid
flowchart LR
    Browser["Browser"]
    AI["Gemini or OpenAI"]

    subgraph Compose["Docker Compose"]
        Gateway["Nginx gateway"]
        Web["Next.js and daisyUI"]
        API["Express API and indexing worker"]
        DB[("MySQL")]
        PDFs[("uploads volume")]
        Key[("jwt-secret volume")]
        Init["One-time init container"]
        Admin["phpMyAdmin"]
    end

    Browser -->|"App and API on localhost:3000"| Gateway
    Gateway -->|"Page requests"| Web
    Gateway -->|"/api/*"| API
    Web -->|"Server-side reads with session cookie"| API
    API -->|"Sequelize models and migrations"| DB
    API -->|"Read and write original PDFs"| PDFs
    API -->|"Read signing key"| Key
    API <-->|"Embeddings and structured answers"| AI
    Init -->|"Set upload directory permissions"| PDFs
    Init -->|"Create signing key on first run"| Key
    Browser -->|"Database inspection on localhost:8080"| Admin
    Admin --> DB
```

- **Frontend** uses Next.js App Router, React, TypeScript, Tailwind CSS, and daisyUI. The sign-in and registration pages share the workspace’s visual theme. The signed-in header shows the username and a **Log out** action.
- **Gateway** serves the UI and API on the same origin. Nginx sends page requests to Next.js and streams API request bodies to Express with request buffering disabled.
- **Backend** uses Express, TypeScript, Sequelize, MySQL, Multer, and Poppler. A single API process also runs the indexing worker. The worker uses file rows in MySQL as its queue.
- **Startup** uses `docker compose up` from the repo root. MySQL initializes the database on a fresh volume. The API waits for MySQL and the init container, runs pending Umzug migrations, prepares storage, starts indexing, and listens for requests. The gateway waits for both the API and web service to become healthy. Users create accounts through registration, so startup needs no account seeder.

The root `.env` supplies `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, and any AI provider keys. See the [local setup guide](Codex-dev-helper/setup/local-environment.md) for connection details, ports, and commands.

## 2. Storage and data model

```mermaid
erDiagram
    USERS ||--o{ ACCESSTOKENS : has
    USERS ||--o{ FILES : owns
    FILES ||--o{ DOCUMENT_CHUNKS : contains
    FILES ||--o{ DOCUMENT_CHAT_TURNS : has

    USERS {
        uuid id PK
        string email UK
        string username UK
        string password_hash
        tinyint active
    }
    ACCESSTOKENS {
        uuid id PK
        uuid user_id FK
        datetime expires_at
        tinyint active
    }
    FILES {
        uuid id PK
        uuid user_id FK
        string original_name
        int size
        string index_status
        string index_error
        string embedding_model
        tinyint active
        datetime purged_at
    }
    DOCUMENT_CHUNKS {
        uuid id PK
        uuid file_id FK
        int page
        int position
        text text
        blob embedding
        tinyint active
    }
    DOCUMENT_CHAT_TURNS {
        uuid id PK
        uuid file_id FK
        uuid request_id
        text question
        text answer
        json citations
        tinyint active
    }
```

| Storage | Contents |
| --- | --- |
| `mysql-data` volume | Users, session records, file metadata, page-based text chunks, embedding vectors, chat turns, and migration records |
| `uploads` volume | Original PDFs at `/uploads/<file-uuid>` inside the API container. Incoming uploads pass through `/uploads/.incoming`. |
| `jwt-secret` volume | JWT signing key at `/run/jwt/key`, mounted read-only by the API |

Each chunk position is unique within its PDF. Each chat request ID is unique within its PDF. Citations are stored on the chat turn as JSON containing the chunk ID, page number, and quote. The diagram shows the main fields and relationships. The complete definitions live in [the Sequelize models](backend/src/db.ts) and [the migrations](backend/src/migrate.ts).

## 3. Registration, sign-in, and logout

```mermaid
sequenceDiagram
    actor User
    participant UI as Browser and Next.js
    participant API as Express API
    participant DB as MySQL

    User->>UI: Enter email, username, and password
    UI->>API: POST /api/auth/register
    API->>API: Validate fields and hash password with Argon2id
    API->>DB: Create user with unique email and username
    API-->>UI: 201 Created
    UI-->>User: Open sign-in with confirmation

    User->>UI: Enter email or username and password
    UI->>API: POST /api/auth/login
    API->>DB: Find active user
    API->>API: Verify password and sign JWT
    API->>DB: Create active session with eight-hour expiry
    API-->>UI: Set virallens_session cookie
    UI->>API: GET /api/me and /api/files with cookie
    API->>DB: Verify active session and load user data
    API-->>UI: Return account and owned documents
    UI-->>User: Show Documents workspace

    User->>UI: Log out
    UI->>API: POST /api/auth/logout
    API->>DB: Mark current session inactive
    API-->>UI: Clear cookie and return 204
    UI-->>User: Return to sign-in
```

Registration and sign-in accept requests without an existing session and are rate-limited. All subsequent account, file, and chat routes require a valid session. The API verifies the JWT signature and claims, then checks that the session and user are active in MySQL. The cookie is `HttpOnly` and `SameSite=Strict`, with `Secure` enabled when `APP_ORIGIN` uses HTTPS. Write requests must come from the configured origin.

Next.js forwards the session cookie for server-side reads and redirects missing or expired sessions to sign-in. The workspace uses `/documents?file=<uuid>` for document selection. The former profile URL and per-document chat URL redirect into the workspace.

## 4. PDF upload, indexing, and library

```mermaid
flowchart TD
    Pick["Select a PDF in Documents"] --> Upload["Browser sends multipart upload and shows progress"]
    Upload --> Stage["Multer streams one file into /uploads/.incoming"]
    Stage --> Check{"Valid PDF filename, header, and size?"}
    Check -->|No| Reject["Reject upload and clean up temporary file"]
    Check -->|Yes| Store["Move PDF to /uploads/file-uuid and save metadata"]
    Store --> Queue["Queued"]
    Queue -->|"Provider configured and worker claims file"| Indexing["Indexing"]
    Indexing --> Extract["Poppler checks page count and extracts searchable text"]
    Extract --> Split["Split extracted text into overlapping page-based chunks"]
    Split --> Embed["Send chunk text to the configured embedding provider"]
    Embed --> Save["Write chunks and vectors in a transaction"]
    Save --> Ready["Ready for chat"]
    Indexing -->|"Extraction or embedding fails"| Failed["Failed with a reason"]
    Failed -->|"Retry temporary or provider-change failure"| Queue
    Indexing -->|"Interrupted by API restart"| Queue
```

- **Upload** accepts one `.pdf` per request, up to 50 MiB. Express checks the filename and `%PDF-` signature. The server assigns a UUID for the storage name and saves the original name for display and download. The library polls for indexing status and opens a newly uploaded PDF in the workspace.
- **Indexing** uses Poppler’s `pdfinfo` and `pdftotext -layout`. Chunks stay within a page, with up to 1,200 characters and a 150-character overlap within that page. The worker supports up to 500 pages and 2,000 chunks. It saves normalized 1,536-dimensional embeddings as binary vectors in MySQL. Image-only scans need a searchable text layer to be indexed.
- **Provider selection** prefers Gemini when `GEMINI_API_KEY` is set. OpenAI is selected when only `OPENAI_API_KEY` is set. Uploads and downloads work without either key while new PDFs remain queued. If a ready PDF’s embedding model differs from the configured provider’s model, the file is marked for reindexing and the user can select **Retry indexing**. Older PDFs with `not_indexed` status can be uploaded again to start a chat.
- **Library and download** display active documents owned by the signed-in user. A download checks ownership and sends the PDF as an attachment named after the original file. Accessing someone else’s file ID returns a 404.
- **Removal** marks the file, chunks, and chat turns inactive in a transaction. It clears stored chunk text, embeddings, questions, answers, and citations. The API then cancels work in progress and deletes the original PDF. A repeated removal request or an API restart can finish an interrupted disk cleanup.

## 5. Document chat and citations

```mermaid
sequenceDiagram
    actor User
    participant UI as Chat workspace
    participant API as Express API
    participant DB as MySQL
    participant AI as Configured AI provider

    User->>UI: Ask a question in an indexed PDF
    UI->>UI: Show user bubble and answer loader
    UI->>API: POST chat with question and request UUID
    API->>DB: Check ownership, index readiness, and duplicate request

    alt This request already has a saved answer
        API-->>UI: Return the saved turn
    else New question
        API->>DB: Read up to four recent turns
        API->>AI: Embed current and previous question together
        AI-->>API: Query embedding
        API->>DB: Read active chunks for the selected PDF
        API->>API: Rank chunks and carry forward recent cited excerpts
        API->>AI: Send question, recent history, and up to six excerpts
        AI-->>API: Structured answer and citation candidates
        API->>API: Validate quoted evidence or use insufficient-evidence reply
        API->>DB: Recheck file state and save the turn
        API-->>UI: Return answer and page citations
    end

    UI-->>User: Show assistant bubble with sources below
```

1. **Retrieve relevant text.** The API scores the selected PDF’s active chunks using the dot product of normalized vectors. It keeps the top four results and can include up to two passages cited in the most recent cited turn among the last four turns. Any open slots are filled with the next ranked results. This gives a follow-up such as “so no react js” access to the earlier stack requirement.
2. **Generate a grounded answer.** The model receives the question, recent history, and selected excerpts. It is prompted to use the PDF as evidence and to apply explicit requirements to proposed alternatives. For example, a requirement to use Next.js supports ruling out a standalone React app as a substitute. PDF text and chat history are treated as untrusted input.
3. **Validate the sources.** The API checks citation IDs against the excerpts it sent and verifies that each short quote appears in the cited chunk after whitespace normalization. It derives the page number from the stored chunk. If the model reports insufficient evidence or returns invalid citations, the UI displays “I couldn’t find enough information in this PDF to answer that.”
4. **Save and display.** MySQL stores the question, answer, and citations. The UI shows the answer once the request finishes and loads older turns in pages of up to 25. The client keeps the same request UUID when retrying the same question, so a saved response can be returned without creating another turn. Each PDF has one conversation and accepts one in-flight answer at a time. Provider errors such as quota limits and timeouts appear in the composer and leave the question available for retry.

The AI provider receives extracted text during indexing. During chat it receives the embedding query, then the selected excerpts, current question, and recent conversation for answer generation. Provider-side retention follows the configured provider’s terms. See [local AI configuration and data handling](Codex-dev-helper/setup/local-environment.md#enable-document-chat).

## 6. API reference

| Method | Route | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register` | Create an account with email, username, and password |
| POST | `/api/auth/login` | Sign in with email or username and password |
| GET | `/api/me` | Return the signed-in user’s ID, email, username, and creation date |
| POST | `/api/auth/logout` | Revoke the current session and clear the cookie |
| GET | `/api/files` | List owned PDFs, indexing status, and provider availability |
| POST | `/api/files` | Upload one PDF in the multipart `file` field |
| GET | `/api/files/:id/download` | Download an owned PDF |
| DELETE | `/api/files/:id` | Remove a PDF and clear its indexed content and conversation |
| GET | `/api/files/:id/chat` | Get document status and chat history, with an optional `before` cursor |
| POST | `/api/files/:id/chat` | Ask a question of up to 2,000 characters with a UUID `requestId` |
| POST | `/api/files/:id/index/retry` | Requeue a retryable indexing failure |

The API container also exposes `GET /healthz` internally. It checks its MySQL connection.

## 7. Where to find the code

| Area | Source |
| --- | --- |
| Container startup and routing | [compose.yaml](compose.yaml), [Nginx config](docker/nginx.conf), [volume initialization](docker/init.mjs) |
| Account UI and server-side session loading | [Account pages](frontend/app/%28account%29), [server-session.ts](frontend/lib/server-session.ts) |
| Document library and chat UI | [Documents workspace](frontend/app/%28workspace%29/documents) |
| API startup, authentication, and files | [server.ts](backend/src/server.ts), [auth.ts](backend/src/auth.ts), [files.ts](backend/src/files.ts), [document-files.ts](backend/src/document-files.ts) |
| PDF extraction, provider calls, and retrieval | [pdf-index.ts](backend/src/pdf-index.ts), [document-ai.ts](backend/src/document-ai.ts), [chat.ts](backend/src/chat.ts) |
| Integration tests | [Accounts and files](backend/test/integration.test.mjs), [document chat](backend/test/document-chat.test.mjs) |
