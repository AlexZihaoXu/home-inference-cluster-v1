// Settings, "Nodes" (admins only): the machines that write the replies, with how each is doing, and adding one. A node's own
// page is NodePage.tsx.

import { Button } from "@/components/ui/button";
import { api, type ComputeNode } from "@/lib/api";
import { Head, Tag, useLink, useScrollPlace } from "@/settings/parts";
import { PILL } from "@/settings/Row";
import { SETTINGS_PATH, useApp } from "@/state";
import { Failed } from "@/usage/Failed";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { AddNode } from "./AddNode";
import { useLive } from "./data";
import { NodePage } from "./NodePage";
import { Changes, Fact, State } from "./shared";
import { nameOf, NONE, running, speed, usedOf } from "./text";

export const NODES_PATH = `${SETTINGS_PATH}/nodes`;

export const Nodes = ({ rest }: { rest: string }) => (rest ? <NodePage key={rest} id={rest} /> : <List />);

function List() {
  const { refreshBoot, navigate } = useApp();
  const { data, error, again } = useLive("nodes", () => api.nodes().then((r) => r.nodes));
  const [adding, setAdding] = useState(false);
  const place = useScrollPlace("nodes", data !== null);
  return (
    <div ref={place.ref}>
      <Head title="Nodes" action={
        <Button variant="outline" className={PILL} onClick={() => setAdding(true)}>
          <PlusIcon aria-hidden />
          Add node
        </Button>
      }>
        The machines that write the replies.
      </Head>
      {error && !data && <Failed retry={() => void again()}>{error}</Failed>}
      {data && (
        <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
          {data.length === 0 ? (
            <div className="set-card flex flex-col items-center px-6 py-10 text-center">
              <h2 className="text-[15px] leading-[22px] font-semibold">No node yet</h2>
              <p className="mt-1 max-w-[400px] text-[14px] leading-5 text-pretty text-muted-foreground">Without one nobody gets a reply. A node is a computer with a graphics card that runs the node program; all you need is its address and a key.</p>
              <Button className="mt-5 h-9 rounded-full px-4" onClick={() => setAdding(true)}>
                Add node
              </Button>
            </div>
          ) : (
            <ul>
              {data.map((n) => <li key={n.id} className="not-first:mt-4"><Card node={n} onOpen={place.keep} /></li>)}
            </ul>
          )}
          <div className="mt-6"><Changes /></div>
        </div>
      )}
      <AddNode
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(id) => {
          setAdding(false);
          void again();
          void refreshBoot();
          navigate(`${NODES_PATH}/${id}`);
        }}
      />
    </div>
  );
}

function Card({ node: n, onOpen }: { node: ComputeNode; onOpen: () => void }) {
  const link = useLink(`${NODES_PATH}/${n.id}`, onOpen);
  const models = n.models.map((m) => m.name).join(", ");
  const hottest = n.machine?.hottest;
  return (
    <article className="set-card node-card" aria-label={nameOf(n)}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="flex min-w-0 items-center gap-2 text-[16px] leading-[22px] font-semibold">
            <a {...link} className="truncate">{nameOf(n)}</a>
            {n.web.on && <Tag>Web access</Tag>}
          </h2>
          <div className="mt-0.5 truncate font-mono text-[12px] leading-[18px] text-muted-foreground" title={n.address}>{n.address}</div>
        </div>
        <State node={n} />
      </div>
      <dl className="node-facts">
        <Fact name="Model" title={models || undefined}>{n.state === "web" ? "None, web access only" : models || NONE}</Fact>
        <Fact name="Replies">{n.state === "web" ? NONE : running(n)}{!!n.waiting && <small>, {n.waiting} waiting</small>}</Fact>
        <Fact name="Speed">{n.state === "web" ? NONE : speed(n)}</Fact>
        <Fact name="Memory">{usedOf(n.machine?.memory)}</Fact>
        <Fact name="Hottest" title={hottest?.part}>{hottest ? `${Math.round(hottest.c)} °C` : NONE}</Fact>
      </dl>
      {(n.why ?? n.trouble) && <p className="mt-3.5 text-[13px] leading-[18px] text-pretty text-destructive">{n.why ?? n.trouble}</p>}
    </article>
  );
}
