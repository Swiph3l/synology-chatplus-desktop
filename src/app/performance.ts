export type Profile = "performance" | "balanced" | "eco" | "custom";
export type BackgroundPolicy = "inherit" | "always-active" | "optimized";
export interface PerformancePreferences {
  profile: Profile;
  smartStartup: boolean;
  batteryAware: boolean;
  reducedMotion: boolean;
  optimizeBackground: boolean;
}
export const defaultPerformance: PerformancePreferences = {
  profile: "balanced",
  smartStartup: true,
  batteryAware: false,
  reducedMotion: false,
  optimizeBackground: true,
};
export type ServiceRuntimeState =
  | "foreground"
  | "background"
  | "optimized"
  | "not-initialized"
  | "recovering"
  | "unavailable"
  | "unknown";
export interface PerformanceSnapshot {
  memoryTargets: boolean;
  suspension: boolean;
  batteryAware: boolean;
  onBattery: boolean | null;
  effectiveProfile: Profile;
  reducedMotion: boolean;
  services: Record<string, ServiceRuntimeState>;
}
