import type { Metadata } from "next";
import type { DocumentChat, DocumentFile } from "@/lib/api";
import { privateRequest } from "@/lib/server-session";
import { ChatWorkspace } from "./chat-workspace";
import { DocumentLibrary, UploadShortcut } from "./document-library";

export const metadata: Metadata = { title: "Documents" };

export default async function DocumentsPage({ searchParams }: PageProps<"/documents">) {
  const { file } = await searchParams;
  const response = await privateRequest("/files");
  const { files, chatAvailable, aiProvider } = await response.json() as {
    files: DocumentFile[]; chatAvailable: boolean; aiProvider: string | null;
  };
  const selected = files.find(({ id }) => id === file);
  const chat = selected && await (await privateRequest(`/files/${selected.id}/chat`)).json() as DocumentChat | undefined;
  return (
    <div className="document-workspace">
      <DocumentLibrary initialFiles={files} chatAvailable={chatAvailable} aiProvider={aiProvider} selectedId={selected?.id} />
      {chat ? (
        <section className="sky-panel chat-surface" aria-labelledby="document-title">
          <header className="chat-document-header">
            <div className="chat-document-name">
              <span className="file-type" aria-hidden="true">PDF</span>
              <h1 id="document-title">{chat.file.name}</h1>
            </div>
            <a className="btn btn-sm workspace-subtle" href={"/api/files/" + chat.file.id + "/download"}>Download PDF</a>
          </header>
          <ChatWorkspace key={chat.file.id} initial={chat} />
        </section>
      ) : (
        <section className="workspace-welcome" aria-labelledby="welcome-title">
          <div className="welcome-content">
            <span className="welcome-mark" aria-hidden="true"><span /></span>
            <h1 id="welcome-title">Ask your documents.</h1>
            <p>Open a PDF to ask a question and see the pages behind each answer.</p>
            <div className="welcome-attachment">
              <span>Start with a document</span>
              <UploadShortcut />
            </div>
            {typeof file === "string" && <p role="status">This document is no longer available.</p>}
          </div>
        </section>
      )}
    </div>
  );
}
