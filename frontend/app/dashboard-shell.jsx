import Link from 'next/link';

export default function DashboardShell({ page, children, actions, email }) {
  return <div className="dashboard-shell">
    <aside className="sidebar">
      <Link className="brand" href="/">
        <span className="brand-icon" aria-hidden="true">◈</span> GhostGrid
      </Link>
      <nav aria-label="Main navigation">
        <Link href="/" aria-current={page === 'workspace' ? 'page' : undefined}>Workspace</Link>
        <Link href="/demo" aria-current={page === 'simulator' ? 'page' : undefined}>Simulator</Link>
      </nav>
      {email && <div className="sidebar-account">{email}</div>}
    </aside>
    <div className="dashboard-body">
      {actions && <div className="account-bar actions">{actions}</div>}
      <main>{children}</main>
    </div>
  </div>;
}
