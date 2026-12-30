import { Capacitor } from "@capacitor/core";

/**
 * M35: inside the store app the page does not come from the core, so every request needs the core's address
 * (its Tailscale address and port). In the browser the app is served by the core itself and paths stay relative.
 */
const SERVER_KEY = "agent-core-server";
const DEMO_KEY = "agent-core-demo";

export const isNative = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

export const serverStore = {
  get(): string | null {
    try {
      return localStorage.getItem(SERVER_KEY);
    } catch {
      return null;
    }
  },
  set(address: string): void {
    localStorage.setItem(SERVER_KEY, normaliseServer(address));
  },
  clear(): void {
    try {
      localStorage.removeItem(SERVER_KEY);
    } catch {
      // nothing to clear
    }
  },
};

/** "100.84.12.7:8787" or a full URL becomes "http://100.84.12.7:8787", without a trailing slash. */
export function normaliseServer(address: string): string {
  const a = address.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(a) ? a : `http://${a}`;
}

/** The URL for an API path: relative in the browser, on the core's address in the store app. */
export function url(path: string): string {
  if (!isNative()) return path;
  const base = serverStore.get();
  return base ? `${base}${path}` : path;
}

/** Demo mode shows sample data and changes nothing, for a first look and for the store's reviewers. */
export const demoStore = {
  on: (): boolean => {
    try {
      return localStorage.getItem(DEMO_KEY) === "1";
    } catch {
      return false;
    }
  },
  set(on: boolean): void {
    if (on) localStorage.setItem(DEMO_KEY, "1");
    else localStorage.removeItem(DEMO_KEY);
  },
};
