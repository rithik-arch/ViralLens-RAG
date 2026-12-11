import { Brand } from "../brand";

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="workspace account-page">
      <header className="navbar workspace-top">
        <Brand />
      </header>
      <main className="account-main">
        {children}
      </main>
    </div>
  );
}
