import { invoke } from "@tauri-apps/api/core";

// Only the bundled shell observes network availability. It has no provider
// contents, and returning online does not establish that any service is healthy.
export function observeNetworkRecovery() {
  let wasOffline = window.navigator?.onLine === false;
  const offline = () => {
    wasOffline = true;
  };
  const online = () => {
    if (!wasOffline) return;
    wasOffline = false;
    void invoke("network_restored").catch(() => {});
  };
  const dispose = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    window.removeEventListener("online", online);
    window.removeEventListener("offline", offline);
    window.removeEventListener("pagehide", dispose);
  };
  window.addEventListener("online", online);
  window.addEventListener("offline", offline);
  window.addEventListener("pagehide", dispose);
}
