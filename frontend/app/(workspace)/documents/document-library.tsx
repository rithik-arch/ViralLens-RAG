"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { failureMessage, type DocumentFile } from "@/lib/api";

const maxBytes = 50 * 1024 * 1024;
const dateFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "UTC",
});
const sizeFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

function displaySize(bytes: number) {
  if (bytes >= 1024 * 1024) return sizeFormat.format(bytes / (1024 * 1024)) + " MiB";
  if (bytes >= 1024) return sizeFormat.format(bytes / 1024) + " KiB";
  return bytes + " B";
}

function sendUpload(file: File, onProgress: (value: number) => void) {
  return new Promise<XMLHttpRequest>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/files");
    request.responseType = "json";
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    request.addEventListener("load", () => resolve(request));
    request.addEventListener("error", reject);
    request.addEventListener("abort", reject);
    const form = new FormData();
    form.append("file", file);
    request.send(form);
  });
}

const indexLabels = {
  not_indexed: "Upload again to chat",
  queued: "Queued for chat",
  indexing: "Indexing",
  ready: "Ready to chat",
  failed: "Indexing stopped",
};

export function UploadShortcut() {
  return (
    <button type="button" className="btn workspace-primary" onClick={() => {
      const input = document.getElementById("document-file");
      if (input instanceof HTMLInputElement) input.click();
    }}>Choose PDF</button>
  );
}

export function DocumentLibrary({ initialFiles, chatAvailable, aiProvider, selectedId }: {
  initialFiles: DocumentFile[]; chatAvailable: boolean; aiProvider: string | null; selectedId?: string;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const libraryHeading = useRef<HTMLHeadingElement>(null);
  const [files, setFiles] = useState(initialFiles);
  const [chosen, setChosen] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [removing, setRemoving] = useState<DocumentFile | null>(null);
  const [removalPending, setRemovalPending] = useState(false);
  const [removalError, setRemovalError] = useState("");
  const [expanded, setExpanded] = useState(!selectedId);
  const hasPending = chatAvailable && files.some((file) => ["queued", "indexing"].includes(file.indexStatus));

  useEffect(() => {
    if (!hasPending) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch("/api/files", { signal: controller.signal });
        if (response.status === 401) {
          window.location.replace("/login?expired=1");
          return;
        }
        if (response.ok) {
          const { files: refreshed } = await response.json() as { files: DocumentFile[] };
          const byId = new Map(refreshed.map((file) => [file.id, file]));
          setFiles((current) => current.map((file) => byId.get(file.id) ?? file));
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
  }, [hasPending]);

  function choose(file: File | null) {
    setExpanded(true);
    setError("");
    setNotice("");
    if (file && (!/\.pdf$/i.test(file.name) || file.size > maxBytes)) {
      setError("Choose one PDF of 50 MiB or less.");
      if (input.current) input.current.value = "";
      setChosen(null);
      return;
    }
    setChosen(file);
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!chosen || uploading) return;
    setError("");
    setNotice("");
    setProgress(undefined);
    setUploading(true);
    try {
      const response = await sendUpload(chosen, setProgress);
      if (response.status === 401) {
        window.location.replace("/login?expired=1");
        return;
      }
      if (response.status !== 201) {
        setError(response.response?.error?.message ?? "Could not upload this PDF. Try again.");
        return;
      }
      const file = response.response as DocumentFile;
      setFiles((current) => [file, ...current]);
      setChosen(null);
      if (input.current) input.current.value = "";
      setNotice("Uploaded " + file.name + ".");
      setExpanded(false);
      router.replace("/documents?file=" + file.id, { scroll: false });
    } catch {
      setError("Upload interrupted. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
  }

  function confirmRemoval(file: DocumentFile) {
    setRemoving(file);
    setRemovalError("");
    dialog.current?.showModal();
  }

  async function removeDocument() {
    if (!removing || removalPending) return;
    setRemovalError("");
    setRemovalPending(true);
    try {
      const response = await fetch("/api/files/" + removing.id, { method: "DELETE" });
      if (response.status === 401) {
        dialog.current?.close();
        window.location.replace("/login?expired=1");
        return;
      }
      if (!response.ok) {
        setRemovalError(await failureMessage(response, "Could not remove this PDF. Try again."));
        return;
      }
      setFiles((current) => current.filter((file) => file.id !== removing.id));
      setNotice("Removed " + removing.name + ".");
      dialog.current?.close();
      libraryHeading.current?.focus();
      if (removing.id === selectedId) router.replace("/documents", { scroll: false });
    } catch {
      setRemovalError("Could not reach ViralLens. Try removing this PDF again.");
    } finally {
      setRemovalPending(false);
    }
  }

  return (
    <aside className="workspace-documents" aria-label="Document library">
      <button className="btn workspace-subtle workspace-files-toggle" type="button"
        aria-expanded={expanded} aria-controls="workspace-files" onClick={() => setExpanded(!expanded)}>
        Documents <span aria-hidden="true">{expanded ? "−" : "+"}</span>
      </button>
      <div className="workspace-files" id="workspace-files" data-expanded={expanded}>
      <form className="intake" onSubmit={upload} aria-labelledby="upload-title" aria-busy={uploading}>
        <div className="intake-content">
          <h2 id="upload-title">Upload a PDF</h2>
          <p id="upload-hint">PDFs up to 50 MiB. {aiProvider ? "Searchable text goes to " + aiProvider + " for chat." : "Chat sends searchable text to the configured AI provider."}</p>
          <div className="intake-controls">
            <input ref={input} className="file-picker" id="document-file" type="file"
              accept=".pdf,application/pdf" aria-describedby="upload-hint" disabled={uploading}
              onChange={(event) => choose(event.currentTarget.files?.[0] ?? null)} />
            <label className="btn btn-sm workspace-subtle file-label" htmlFor="document-file">Choose PDF</label>
            <button className="btn btn-sm workspace-primary" type="submit" disabled={!chosen || uploading}>
              {uploading ? "Uploading…" : "Upload"}
            </button>
          </div>
          {chosen && <p className="chosen-file">{chosen.name} <span>{displaySize(chosen.size)}</span></p>}
          {uploading && (
            <div className="upload-progress">
              <progress className="progress" max={1} value={progress} aria-label="Upload progress" />
              <span>{progress === 1 ? "Saving PDF…" : progress === undefined ? "Starting upload…" : Math.round(progress * 100) + "%"}</span>
            </div>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
        </div>
      </form>

      <section className="library" aria-labelledby="library-title">
        <header className="library-heading">
          <h2 id="library-title" ref={libraryHeading} tabIndex={-1}>Your files</h2>
          <span>{files.length} {files.length === 1 ? "PDF" : "PDFs"}</span>
        </header>
        {notice && <p className="notice library-notice" role="status">{notice}</p>}
        {files.length === 0 ? (
          <div className="library-empty"><p>Upload a PDF to start your library.</p></div>
        ) : (
          <ul className="file-list">
            {files.map((file) => (
              <li className="file-row" key={file.id} data-selected={file.id === selectedId}>
                <span className="file-type" aria-hidden="true">PDF</span>
                <div className="file-information">
                  <p>{file.name}</p>
                  <div className="file-meta">
                    <time dateTime={file.createdAt}>{dateFormat.format(new Date(file.createdAt))} UTC</time>
                    <span>{displaySize(file.size)}</span>
                  </div>
                  <p className="file-index-status">
                    {chatAvailable || file.indexStatus === "not_indexed" ? indexLabels[file.indexStatus] : "Chat unavailable"}
                  </p>
                </div>
                <div className="file-actions">
                  <Link className="text-action" href={"/documents?file=" + file.id} scroll={false} prefetch={false}
                    aria-current={file.id === selectedId ? "page" : undefined} onClick={() => setExpanded(false)}
                    aria-label={"Open " + file.name}>{file.indexStatus === "not_indexed" ? "Open" : "Chat"}</Link>
                  <a className="text-action" href={"/api/files/" + file.id + "/download"}
                    aria-label={"Download " + file.name}>Download</a>
                  <button className="text-action" type="button" onClick={() => confirmRemoval(file)}
                    aria-label={"Remove " + file.name}>Remove</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      </div>

      <dialog ref={dialog} className="remove-dialog" aria-labelledby="remove-title" aria-describedby="remove-description"
        onCancel={(event) => { if (removalPending) event.preventDefault(); }}>
        <h2 id="remove-title">Remove this PDF?</h2>
        <p className="dialog-document">{removing?.name}</p>
        <p id="remove-description">This removes the PDF and its conversation.</p>
        {removalError && <p className="form-error" role="alert">{removalError}</p>}
        <div className="dialog-actions">
          <button className="btn workspace-subtle" type="button" onClick={() => dialog.current?.close()}
            disabled={removalPending}>Cancel</button>
          <button className="btn workspace-primary" type="button" onClick={removeDocument}
            disabled={removalPending}>{removalPending ? "Removing…" : "Remove PDF"}</button>
        </div>
      </dialog>
    </aside>
  );
}
