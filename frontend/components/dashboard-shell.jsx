import Link from 'next/link';

export default function DashboardShell({ page, children, actions, email, status }) {
  return <div className="dashboard-shell">
    <aside className="sidebar">
      <Link className="brand" href="/">
        <span className="brand-icon" aria-hidden="true">◈</span> GhostGrid
      </Link>
      <nav aria-label="Main navigation">
        <Link href="/" aria-current={page === 'workspace' ? 'page' : undefined}><span aria-hidden="true">▦</span> Workspace</Link>
        <Link href="/demo" aria-current={page === 'simulator' ? 'page' : undefined}><span aria-hidden="true">⚬</span> Simulator</Link>
      </nav>
      {email && <div className="sidebar-account"><span className="avatar" aria-hidden="true">{email.charAt(0).toUpperCase()}</span>{email}</div>}
    </aside>
    <div className="dashboard-body">
      {actions && <div className="account-bar actions">{status && <div className="account-status">{status}</div>}{actions}</div>}
      <main>{children}</main>
    </div>
  </div>;
}
