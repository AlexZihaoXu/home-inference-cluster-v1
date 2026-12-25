// A device goes with its login. Where this browser gets a new one by itself, as after changing the password, it goes along.

import { notifications } from "./calls";
import { subscription } from "./device";

/** `change` gives this browser a new login. If it got notifications before, it still does. */
export async function withDevice<T>(change: () => Promise<T>): Promise<T> {
  const mine = await notifications.get().then((n) => n.devices.find((d) => d.here), () => undefined);
  const done = await change();
  if (mine) {
    // If that fails, the settings show it as off.
    await subscription().then((s) => s && notifications.add(s, mine.name)).catch(() => {});
  }
  return done;
}
