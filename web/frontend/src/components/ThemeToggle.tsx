import { useTheme, type Theme } from "../hooks/useTheme";
import { THEME_ICON } from "./themeIconMap";
import styles from "./ThemeToggle.module.css";

const ORDER: Theme[] = ["dark", "light", "system"];
const LABEL: Record<Theme, string> = { system: "System", light: "Light", dark: "Dark" };

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();

  function cycle() {
    const next = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
    setTheme(next);
  }

  const Icon = THEME_ICON[theme];

  return (
    <button className={styles.button} onClick={cycle}>
      <Icon className={styles.icon} />
      {LABEL[theme]}
    </button>
  );
}
