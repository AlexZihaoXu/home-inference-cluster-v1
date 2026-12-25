/** This device's. */
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

let known: string[] | undefined;
/** All that can be chosen. */
export const zones = () => (known ??= Intl.supportedValuesOf?.("timeZone") ?? []);
