import { Brand } from "../brand";
import { requireViewer } from "@/lib/server-session";
import { SignOut } from "./sign-out";

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const viewer = await requireViewer();
  return (
    <div className="workspace">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="navbar workspace-top">
        <Brand />
        <div className="workspace-account">
          <span className="account-initial" aria-hidden="true">{viewer.username.slice(0, 1).toUpperCase()}</span>
          <span className="workspace-username" title={viewer.username}>{viewer.username}</span>
          <SignOut />
        </div>
      </header>
      <main className="workspace-main" id="main-content" tabIndex={-1}>{children}</main>
    </div>
  );
}
