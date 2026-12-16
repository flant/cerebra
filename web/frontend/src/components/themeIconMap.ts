import type { Theme } from "../hooks/useTheme";
import { MoonIcon, SunIcon, SystemIcon } from "./ThemeIcons";

export const THEME_ICON: Record<Theme, typeof SystemIcon> = {
  system: SystemIcon,
  light: SunIcon,
  dark: MoonIcon,
};
