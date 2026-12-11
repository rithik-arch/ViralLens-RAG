"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { failureMessage, type ChatTurn, type Citation, type DocumentChat, type DocumentFile } from "@/lib/api";

const indexingMessages = {
  no_searchable_text: "This PDF has no searchable text. Upload a text-based copy to chat.",
  encrypted_pdf: "This PDF is encrypted. Upload an unlocked copy to chat.",
  unreadable_pdf: "ViralLens couldn’t read this PDF. Try another copy.",
  index_limit: "This PDF exceeds the indexing limit. Upload a shorter copy to chat.",
  provider_changed: "The AI provider changed. Prepare this PDF again to continue chatting.",
  temporary: "Indexing paused. Try again to prepare this PDF for chat.",
};

function documentStatus(file: DocumentFile, available: boolean) {
  if (file.indexStatus === "not_indexed") return "Upload this PDF again to start a chat.";
  if (!available) return "Document chat is unavailable. Configure an AI provider key to continue.";
  if (file.indexStatus === "queued") return "Your PDF is queued for indexing.";
  if (file.indexStatus === "indexing") return "Preparing searchable text from your PDF.";
  if (file.indexStatus === "failed") return file.indexError ? indexingMessages[file.indexError] : "Indexing stopped.";
  return "";
}

function SourceList({ sources }: { sources: Citation[] }) {
  return (
    <ol className="chat-source-list">
      {sources.map((citation, index) => (
        <li key={citation.chunkId + "-" + index}>
          <strong>Page {citation.page}</strong>
          <blockquote>{citation.quote}</blockquote>
        </li>
      ))}
    </ol>
  );
}

export function ChatWorkspace({ initial }: { initial: DocumentChat }) {
  const endpoint = "/api/files/" + initial.file.id;
  const [file, setFile] = useState(initial.file);
  const [available, setAvailable] = useState(initial.chatAvailable);
  const [turns, setTurns] = useState(initial.turns);
  const [before, setBefore] = useState(initial.before);
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState("");
  const pendingQuestion = useRef<{ requestId: string; question: string }>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const canAsk = available && file.indexStatus === "ready";
  const pendingIndex = available && ["queued", "indexing"].includes(file.indexStatus);

  function scrollToLatest() {
    const panel = scrollArea.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }

  useEffect(scrollToLatest, []);

  useEffect(() => {
    if (!pendingIndex) return;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch(endpoint + "/chat", { signal: controller.signal });
        if (response.status === 401) {
          window.location.replace("/login?expired=1");
          return;
        }
        if (response.status === 404) {
          window.location.replace("/documents");
          return;
        }
        if (response.ok) {
          const data = await response.json() as DocumentChat;
          setFile(data.file);
          setAvailable(data.chatAvailable);
          if (!["queued", "indexing"].includes(data.file.indexStatus) || !data.chatAvailable) return;
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2500);
    }
    timer = setTimeout(poll, 2500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [endpoint, pendingIndex]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = question.trim();
    if (!canAsk || !text || sending) return;

    if (pendingQuestion.current?.question !== text) {
      pendingQuestion.current = { question: text, requestId: crypto.randomUUID() };
    }
    setError("");
    setSending(true);
    requestAnimationFrame(scrollToLatest);
    try {
      const response = await fetch(endpoint + "/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pendingQuestion.current),
      });
      if (response.status === 401) {
        window.location.replace("/login?expired=1");
        return;
      }
      if (response.status === 404) {
        window.location.replace("/documents");
        return;
      }
      if (!response.ok) {
        setError(await failureMessage(response, "Could not answer this question. Try again."));
        return;
      }
      const turn = await response.json() as ChatTurn;
      setTurns((current) => current.some(({ id }) => id === turn.id) ? current : [...current, turn]);
      setQuestion("");
      pendingQuestion.current = null;
      requestAnimationFrame(scrollToLatest);
    } catch {
      setError("Could not reach ViralLens. Check your connection and try again.");
    } finally {
      setSending(false);
      requestAnimationFrame(() => composer.current?.focus());
    }
  }

  async function loadHistory() {
    if (!before || loadingHistory) return;
    setError("");
    setLoadingHistory(true);
    try {
      const response = await fetch(endpoint + "/chat?before=" + encodeURIComponent(before));
      if (response.status === 401) {
        window.location.replace("/login?expired=1");
        return;
      }
      if (!response.ok) {
        setError(await failureMessage(response, "Could not load earlier questions."));
        return;
      }
      const data = await response.json() as DocumentChat;
      setTurns((current) => [...data.turns, ...current]);
      setBefore(data.before);
    } catch {
      setError("Could not load earlier questions. Try again.");
    } finally {
      setLoadingHistory(false);
    }
  }

  async function retryIndex() {
    setError("");
    setRetrying(true);
    try {
      const response = await fetch(endpoint + "/index/retry", { method: "POST" });
      if (response.status === 401) {
        window.location.replace("/login?expired=1");
        return;
      }
      if (!response.ok) {
        setError(await failureMessage(response, "Could not restart indexing. Try again."));
        return;
      }
      setFile(await response.json() as DocumentFile);
    } catch {
      setError("Could not reach ViralLens. Check your connection and try again.");
    } finally {
      setRetrying(false);
    }
  }

  const status = documentStatus(file, available);
  return (
    <section className="chat-conversation" aria-labelledby="chat-heading">
      <h2 className="sr-only" id="chat-heading">Conversation</h2>
      <div className="chat-scroll" ref={scrollArea}>
        {status && <p className="chat-notice" role="status">{status}</p>}
        {file.indexStatus === "failed" && (file.indexError === "temporary" || file.indexError === "provider_changed") && available && (
          <button type="button" className="btn btn-sm workspace-subtle" disabled={retrying} onClick={retryIndex}>
            {retrying ? "Retrying…" : "Retry indexing"}
          </button>
        )}
        {before && (
          <button type="button" className="btn btn-ghost btn-sm chat-history" disabled={loadingHistory} onClick={loadHistory}>
            {loadingHistory ? "Loading…" : "Load earlier questions"}
          </button>
        )}
        {turns.length === 0 && canAsk && !sending && (
          <div className="chat-empty">
            <h2>What would you like to know?</h2>
            <p>Ask about a detail, a summary, or a page in this PDF.</p>
          </div>
        )}
        <div className="chat-log" role="log" aria-labelledby="chat-heading">
          {turns.map((turn) => (
            <article key={turn.id} className="chat-turn">
              <div className="chat chat-end">
                <h3 className="chat-header">You</h3>
                <p className="chat-bubble chat-question">{turn.question}</p>
              </div>
              <div className="chat chat-start">
                <h3 className="chat-header">ViralLens</h3>
                <div className="chat-bubble chat-answer">
                  <p>{turn.answer}</p>
                  {turn.citations.length > 0 && (
                    <div className="chat-inline-sources">
                      <h4>Sources</h4>
                      <SourceList sources={turn.citations} />
                    </div>
                  )}
                </div>
              </div>
            </article>
          ))}
          {sending && (
            <>
              <div className="chat chat-end">
                <h3 className="chat-header">You</h3>
                <p className="chat-bubble chat-question">{question.trim()}</p>
              </div>
              <div className="chat chat-start">
                <h3 className="chat-header">ViralLens</h3>
                <div className="chat-bubble chat-answer chat-loading" role="status">
                  <span className="loading loading-dots loading-sm" aria-hidden="true" /> Finding an answer…
                </div>
              </div>
            </>
          )}
        </div>
      </div>
        <form className="chat-composer" onSubmit={send}>
          <label className="sr-only" htmlFor="document-question">Ask a question</label>
          <textarea className="textarea" ref={composer} id="document-question" value={question} maxLength={2000} rows={2}
            placeholder="Ask a question about this PDF" disabled={!canAsk} readOnly={sending}
            onChange={(event) => setQuestion(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }} />
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="chat-send-row">
            <button type="submit" className="btn workspace-primary" disabled={!canAsk || !question.trim() || sending}>
              Send
            </button>
          </div>
        </form>
    </section>
  );
}
