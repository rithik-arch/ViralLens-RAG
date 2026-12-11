import { redirect } from "next/navigation";

export default async function ChatRedirect({ params }: PageProps<"/documents/[id]/chat">) {
  const { id } = await params;
  redirect("/documents?file=" + encodeURIComponent(id));
}
