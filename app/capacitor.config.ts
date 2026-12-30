import type { CapacitorConfig } from "@capacitor/cli";

/**
 * M35: the store app for iPhone and Android, the same web app inside a native shell. The app id is temporary: Yuval sets
 * the final one under his developer accounts (see docs/mobile/YUVAL.md). The app talks to the core over Tailscale; the
 * core address is entered on first launch, nothing is built in.
 */
const config: CapacitorConfig = {
  appId: "com.titancode.agentcore",
  appName: "סוכנים",
  webDir: "dist",
  backgroundColor: "#141413",
  server: { androidScheme: "https" },
  ios: { contentInset: "always", backgroundColor: "#141413" },
  android: { backgroundColor: "#141413" },
  plugins: {
    PushNotifications: { presentationOptions: ["badge", "sound", "alert"] },
  },
};

export default config;
