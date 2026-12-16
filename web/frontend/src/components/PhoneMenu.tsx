import { useCallback } from "react";
import { displayName } from "../identity";
import { NavLink } from "react-router-dom";
import { useMe } from "../hooks/useMeContext";
import { useTheme, type Theme } from "../hooks/useTheme";
import { NAV_ITEMS } from "./navItems";
import { THEME_ICON } from "./themeIconMap";
import styles from "./PhoneMenu.module.css";

const THEMES: { value: Theme; label: string }[] = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
];

interface Props {
  host: string | undefined;
  username: string | undefined;
  onOpenIdentity: () => void;
  onClose: () => void;
}

// Phone bottom sheet: pages, theme, account, and logout. Native <dialog>, not Modal (yet).
export function PhoneMenu({ host, username, onOpenIdentity, onClose }: Props) {
  const { theme, setTheme } = useTheme();
  const { can } = useMe();

  // Ref callback so showModal() runs immediately (gives top layer, focus trap, Escape).
  const attach = useCallback((node: HTMLDialogElement | null) => {
    if (node && !node.open) node.showModal();
  }, []);

  return (
    <dialog
      ref={attach}
      className={styles.sheet}
      data-e2e="phone-menu"
      aria-label="Menu"
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // Backdrop clicks land on dialog itself; dismiss then.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={styles.grip} aria-hidden="true" />

      <div className={styles.section}>Pages</div>
      <nav className={styles.list}>
        {NAV_ITEMS.filter(({ permission }) => can(permission)).map((item) => (
          <NavLink
            key={item.to}
            to={`/${encodeURIComponent(host ?? "")}/${item.to}`}
            onClick={onClose}
            className={({ isActive }) => `${styles.row} ${isActive ? styles.rowActive : ""}`}
          >
            {item.label}
          </NavLink>
        ))}
      </nav>

      <div className={styles.section}>Theme</div>
      <div className={styles.themes} role="group" aria-label="Theme">
        {THEMES.map(({ value, label }) => {
          const Icon = THEME_ICON[value];
          return (
            <button
              key={value}
              type="button"
              className={`${styles.themeButton} ${theme === value ? styles.themeActive : ""}`}
              aria-pressed={theme === value}
              onClick={() => setTheme(value)}
            >
              <Icon className={styles.themeIcon} />
              {label}
            </button>
          );
        })}
      </div>

      {username && (
        <>
          <div className={styles.section}>Account</div>
          <div className={styles.list}>
            <button type="button" className={styles.row} onClick={onOpenIdentity}>
              {displayName(username)}
              <span className={styles.rowHint}>{username}</span>
            </button>
            <a className={styles.row} href="/auth/logout">
              Log out
            </a>
          </div>
        </>
      )}
    </dialog>
  );
}
