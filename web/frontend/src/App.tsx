import type { ReactNode } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import type { Permission } from "./api/types";
import { Layout } from "./components/Layout";
import { NAV_ITEMS } from "./components/navItems";
import { useHosts } from "./hooks/useHosts";
import { useMe } from "./hooks/useMeContext";
import { NodesPage } from "./pages/NodesPage";
import { OverviewPage } from "./pages/OverviewPage";
import { SnapshotsPage } from "./pages/SnapshotsPage";
import { TemplatesPage } from "./pages/TemplatesPage";

function HomeRedirect() {
  const { hosts, loading, error } = useHosts();
  if (loading) return <p style={{ padding: 32 }}>Loading…</p>;
  if (error) return <p style={{ padding: 32 }}>Could not load clusters: {error}</p>;
  if (hosts.length === 0) {
    return (
      <p style={{ padding: 32 }}>
        No clusters are available to your account.
      </p>
    );
  }
  return <Navigate to={`/${encodeURIComponent(hosts[0].name)}`} replace />;
}

function ClusterHome() {
  const { host } = useParams<{ host: string }>();
  const { can } = useMe();
  const first = NAV_ITEMS.find(({ permission }) => can(permission));
  if (!host || !first) return <p>Your role has no available pages on this cluster.</p>;
  return <Navigate to={`/${encodeURIComponent(host)}/${first.to}`} replace />;
}

function ClusterPage({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useMe();
  return can(permission) ? children : <ClusterHome />;
}

const pages = {
  overview: <OverviewPage />,
  nodes: <NodesPage />,
  templates: <TemplatesPage />,
  snapshots: <SnapshotsPage />,
};

export function App() {
  return (
    <Routes>
      <Route path="/" element={<HomeRedirect />} />
      <Route path="/:host" element={<Layout />}>
        <Route index element={<ClusterHome />} />
        {NAV_ITEMS.map(({ to, permission }) => (
          <Route key={to} path={to} element={<ClusterPage permission={permission}>{pages[to]}</ClusterPage>} />
        ))}
        <Route path="*" element={<ClusterHome />} />
      </Route>
    </Routes>
  );
}
