import { useApp } from "@/state";
import { useCallback, useEffect } from "react";
import { timeZone } from "@/lib/time-zone";
import { type Period, periodIn, periodQuery, rememberedPeriod, rememberPeriod } from "./period";

/** The period in the address (put there if it's missing), and what else the page keeps in it. */
export function usePeriod() {
  const { settings, navigate } = useApp();
  const path = settings?.path ?? "";
  const query = new URLSearchParams(settings?.search);
  const named = periodIn(query);
  const period = named ?? rememberedPeriod();
  /** Changes this page's address without a step in the browser's history. Undefined takes something out. */
  const change = useCallback(
    (values: Record<string, string | undefined>) => {
      const q = new URLSearchParams(window.location.search);
      for (const [k, v] of Object.entries(values)) v === undefined ? q.delete(k) : q.set(k, v);
      navigate(`${window.location.pathname}?${q}`, true);
    },
    [navigate],
  );
  const missing = settings !== null && !named;
  useEffect(() => {
    if (missing && window.location.pathname === path) change({ from: undefined, to: undefined, ...periodQuery(rememberedPeriod()) });
  }, [missing, path, change]);
  const setPeriod = (p: Period) => {
    rememberPeriod(p);
    change({ from: undefined, to: undefined, ...periodQuery(p) });
  };
  /** For the API. */
  const asked = new URLSearchParams({ ...periodQuery(period), tz: timeZone() }).toString();
  return { period, setPeriod, query, change, asked };
}
