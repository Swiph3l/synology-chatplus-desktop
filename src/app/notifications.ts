import { invoke } from "@tauri-apps/api/core";
export type Preview = "full" | "sender" | "generic";
export type QuietHours = { startMinute: number; endMinute: number };
export interface NotificationPolicy {
  doNotDisturb: boolean;
  quietHours: QuietHours | null;
  services: Record<
    string,
    {
      muteUntil: number | null;
      sound: boolean;
      preview: Preview | null;
      priority?: boolean;
    }
  >;
}
export interface Notice {
  id: number;
  conversationGroup?: number;
  serviceId: string;
  time: number;
  read: boolean;
}
export interface NotificationPermission {
  webviewState: string;
  granted: boolean;
  state: "enabled" | "blocked" | "not-registered" | "unavailable";
  bridgeAvailable: boolean;
  message: string;
  authority?: "windows-native" | "native-plugin";
  lastSendSucceeded?: boolean | null;
}
export const notifications = {
  openSettings: () => invoke<void>("open_notification_settings"),
  sendTest: (sound: boolean) =>
    invoke<void>("send_test_notification", { sound }),
  isPermissionGranted: (serviceId?: string | null) =>
    invoke<NotificationPermission>("get_notification_permission", {
      serviceId,
    }),
  requestPermission: (serviceId?: string | null) =>
    invoke<NotificationPermission>("request_notification_permission", {
      serviceId,
    }),
};
