import { api } from "./api";
import { isNative } from "./server";

/**
 * M35: notifications in the store app come through Apple and Google (Firebase), not the browser. Asks the phone for
 * permission, sends its token to the core, and opens the right screen when a notification is tapped.
 */
export async function registerNativePush(): Promise<"granted" | "denied" | "unavailable"> {
  if (!isNative()) return "unavailable";
  const { PushNotifications } = await import("@capacitor/push-notifications");
  const { Capacitor } = await import("@capacitor/core");
  let perm = await PushNotifications.checkPermissions();
  if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") perm = await PushNotifications.requestPermissions();
  if (perm.receive !== "granted") return "denied";
  await PushNotifications.removeAllListeners();
  await PushNotifications.addListener("registration", (t) => {
    void api("/push/native", { method: "POST", body: { platform: Capacitor.getPlatform() === "ios" ? "ios" : "android", token: t.value } }).catch(() => undefined);
  });
  await PushNotifications.addListener("pushNotificationActionPerformed", (a) => {
    const target = (a.notification.data as { url?: string } | undefined)?.url;
    // Only the app's own screens: the core sends "/#/..." paths.
    if (target && /^\/#\/[\w/-]*$/.test(target)) window.location.hash = target.slice(2);
  });
  await PushNotifications.register();
  return "granted";
}
