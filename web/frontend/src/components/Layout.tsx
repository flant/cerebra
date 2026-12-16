import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useNavigate, useParams } from "react-router-dom";
import type { HostInfo } from "../api/types";
import { MeContext } from "../hooks/meContext";
import { useHosts } from "../hooks/useHosts";
import { useMe } from "../hooks/useMeContext";
import { useViewportClass } from "../styles/breakpoints";
import { ClusterSettingsModal } from "../pages/ClusterSettingsPage";
import { BrandMark } from "./BrandMark";
import { CommandPalette } from "./CommandPalette";
import { displayName, initials } from "../identity";
import { IdentityPopover } from "./IdentityPopover";
import { PhoneMenu } from "./PhoneMenu";
import { ThemeToggle } from "./ThemeToggle";
import { MenuIcon } from "./ThemeIcons";
import { NAV_ITEMS } from "./navItems";
import styles from "./Layout.module.css";

// Keyboard glyph for the Jump button; the handler accepts both Meta and Ctrl.
const SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";

export function Layout() {
  const { host } = useParams<{ host: string }>();
  const { hosts, loading, error } = useHosts();
  const { me } = useMe();
  const current = hosts.find((cluster) => cluster.name === host);

  if (loading) return <p className={styles.content}>Loading…</p>;
  if (error) return <p className={styles.content}>Could not load clusters: {error}</p>;
  if (!current) {
    return (
      <div className={styles.content}>
        <p>This cluster is unavailable to your account.</p>
        <Link to="/">Go to an available cluster</Link>
      </div>
    );
  }

  return (
    <MeContext.Provider value={{
      me: me && { ...me, role: current.role, permissions: current.permissions },
      can: (permission) => current.permissions.includes(permission),
    }}>
      <ClusterLayout key={current.name} host={current.name} hosts={hosts} />
    </MeContext.Provider>
  );
}

function ClusterLayout({ host, hosts }: { host: string; hosts: HostInfo[] }) {
  const { me, can } = useMe();
  const [identityOpen, setIdentityOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [clusterSettingsOpen, setClusterSettingsOpen] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function handleHostChange(next: string) {
    void navigate(`/${encodeURIComponent(next)}`);
  }

  const phone = useViewportClass() === "phone";

  const hostSelect = hosts.length > 1 && (
    <select
      id="host-select"
      aria-label="Cluster"
      className={styles.hostSelect}
      value={host}
      onChange={(e) => handleHostChange(e.target.value)}
    >
      {hosts.map((h) => (
        <option key={h.name} value={h.name}>
          {h.name}
        </option>
      ))}
    </select>
  );

  return (
    <div className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.start}>
          {/* The version is for whoever asks which build runs: in the logo's
              tooltip and the account dialog, not in the bar. */}
          <div
            className={styles.brand}
            data-tooltip={me?.version ? `Cerebra ${me.version}` : undefined}
            data-tooltip-pos="below"
          >
            <BrandMark className={styles.brandMark} />
            {!phone && <span className={styles.brandName}>Cerebra</span>}
          </div>
          {hostSelect}
        </div>

        {phone ? (
          <button
            type="button"
            className={styles.menuButton}
            data-e2e="phone-menu-button"
            aria-label="Menu"
            aria-haspopup="dialog"
            onClick={() => setMenuOpen(true)}
          >
            <MenuIcon className={styles.menuIcon} />
          </button>
        ) : (
          <>
            <div className={styles.navGroup}>
              <nav className={styles.nav}>
                {NAV_ITEMS.filter(({ permission }) => can(permission)).map((item) => (
                  <NavLink
                    key={item.to}
                    to={`/${encodeURIComponent(host)}/${item.to}`}
                    className={({ isActive }) => `${styles.navLink} ${isActive ? styles.navLinkActive : ""}`}
                  >
                    {item.label}
                  </NavLink>
                ))}
              </nav>

              <button
                type="button"
                className={styles.commandButton}
                onClick={() => setPaletteOpen(true)}
                aria-label="Open command palette"
              >
                <span>Jump…</span>
                <kbd className={styles.commandKbd}>{SHORTCUT}</kbd>
              </button>
            </div>

            <div className={styles.tools}>
              <ThemeToggle />
              {me?.username && (
                <div className={styles.identity}>
                  <button
                    type="button"
                    className={styles.identityUser}
                    data-e2e="identity"
                    aria-label={`Account ${me.username}${me.role ? `, role ${me.role}` : ""}`}
                    data-tooltip={[displayName(me.username), me.username, me.role && `role: ${me.role}`].filter(Boolean).join("\n")}
                    data-tooltip-pos="below"
                    onClick={() => setIdentityOpen(true)}
                  >
                    <span className={styles.avatar} aria-hidden="true">
                      {initials(me.username)}
                    </span>
                    <span className={styles.identityName}>{displayName(me.username)}</span>
                  </button>
                  <a className={styles.identityLogout} href="/auth/logout">
                    Log out
                  </a>
                </div>
              )}
            </div>
          </>
        )}
      </header>

      {phone && menuOpen && (
        <PhoneMenu
          host={host}
          username={me?.username}
          onOpenIdentity={() => {
            setMenuOpen(false);
            setIdentityOpen(true);
          }}
          onClose={() => setMenuOpen(false)}
        />
      )}

      {identityOpen && me && <IdentityPopover me={me} onClose={() => setIdentityOpen(false)} />}
      {paletteOpen && host && (
        <CommandPalette
          host={host}
          onOpenClusterSettings={() => setClusterSettingsOpen(true)}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {clusterSettingsOpen && host && (
        <ClusterSettingsModal host={host} onClose={() => setClusterSettingsOpen(false)} />
      )}

      <div className={styles.content}>
        <Outlet />
      </div>
    </div>
  );
}
