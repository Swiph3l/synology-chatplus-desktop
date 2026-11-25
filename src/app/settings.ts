import { invoke } from "@tauri-apps/api/core";
import type { ServiceConfig } from "./providers";
import type { Language } from "../i18n";
export type Theme = "system" | "light" | "dark" | "retro";
export interface Settings {
  performance?: import("./performance").PerformancePreferences;
  sidebar?: import("./sidebar").Sidebar;
  onboardingCompleted: boolean;
  serverUrl: string;
  services: ServiceConfig[];
  activeService: string | null;
  serviceSchema: number;
  theme: Theme;
  language: Language;
  autostart: boolean;
  minimizeToTray: boolean;
  closeToTray: boolean;
  externalLinks: boolean;
  automaticUpdates: boolean;
  includeBetaUpdates: boolean;
  desktopNotifications: boolean;
  notificationPolicy?: import("./notifications").NotificationPolicy;
  notificationPreview: "full" | "sender" | "generic";
  notificationCooldown: 0 | 30 | 60 | 90;
  notificationSound: boolean;
  unreadTitle: boolean;
  unreadTray: boolean;
}
export const getSettings = () => invoke<Settings>("get_settings");
export const saveSettings = (settings: Settings) =>
  invoke<void>("save_settings", { settings });
