export type Viewer = { id: string; username: string; email: string; createdAt: string };
export type IndexStatus = "not_indexed" | "queued" | "indexing" | "ready" | "failed";
export type IndexError = "no_searchable_text" | "encrypted_pdf" | "unreadable_pdf" | "index_limit" | "temporary" | "provider_changed";
export type DocumentFile = {
  id: string;
  name: string;
  size: number;
  createdAt: string;
  indexStatus: IndexStatus;
  indexError: IndexError | null;
};
export type Citation = { chunkId: string; page: number; quote: string };
export type ChatTurn = { id: string; question: string; answer: string; createdAt: string; citations: Citation[] };
export type DocumentChat = { file: DocumentFile; chatAvailable: boolean; turns: ChatTurn[]; before: string | null };

export async function failureMessage(response: Response, fallback: string) {
  const data: { error?: { message?: string } } | null = await response.json().catch(() => null);
  return data?.error?.message || fallback;
}
