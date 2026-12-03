/** The Battery Status API (Chromium only; not in TypeScript's DOM lib). */
interface BatteryManager extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}

interface Navigator {
  getBattery?: () => Promise<BatteryManager>;
}
