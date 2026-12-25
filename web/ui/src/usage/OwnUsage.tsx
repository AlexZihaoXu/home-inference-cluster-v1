// Settings, "Usage": one's own.

import { api } from "@/lib/api";
import { useApp } from "@/state";
import { Head } from "@/settings/parts";
import { Failed } from "./Failed";
import { useReport } from "./data";
import { Electricity } from "./Electricity";
import { measureIn, measureText } from "./energy";
import { daysLabel } from "./period";
import { PeriodPicker } from "./PeriodPicker";
import { usePeriod } from "./use-period";
import { UsageView } from "./UsageView";

export function OwnUsage() {
  const { user } = useApp();
  const { period, setPeriod, asked, query, change } = usePeriod();
  const { data, stale, error, retry } = useReport(`own?${asked}`, () => api.usage(asked));
  const electricity = useReport(`electricity/own?${asked}`, () => api.ownElectricity(asked));
  return (
    <>
      <Head title="Usage" action={<PeriodPicker value={period} onChange={setPeriod} />}>
        {daysLabel(period, data)}
      </Head>
      {error && <Failed retry={retry}>{error}</Failed>}
      {data && (
        <UsageView report={data} period={period} stale={stale} empty="Nothing used yet. Once you've written in a chat, this shows how many tokens that took.">
          <Electricity loaded={electricity} person={user.id} aged={stale} measure={measureIn(query)} onMeasure={(m) => change(measureText(m))} />
        </UsageView>
      )}
    </>
  );
}
