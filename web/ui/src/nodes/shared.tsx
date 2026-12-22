// What the list of nodes and a node's own page share.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { api, type ComputeNode, type NodeChange } from "@/lib/api";
import { dateTimeLabel } from "@/lib/time";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { FormError } from "@/components/fields";
import { STATES } from "./text";
import "./nodes.css";

export function State({ node: n }: { node: ComputeNode }) {
  const { text, tone } = STATES[n.state];
  return (
    <span className="node-state">
      <i className="node-dot" data-tone={tone} aria-hidden />
      {text}
    </span>
  );
}

export const Fact = ({ name, title, children }: { name: string; title?: string; children: ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd className="truncate" title={title}>{children}</dd>
  </div>
);

/** Something to know, with what can be done about it at the right. */
export function Note({ tone, actions, children }: { tone?: "bad"; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="node-note" data-tone={tone}>
      <div className="min-w-0">{children}</div>
      {actions && <div>{actions}</div>}
    </div>
  );
}

/** What admins did, folded away. `node`: only to this one. */
export function Changes({ node }: { node?: string }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<NodeChange[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (open) void api.nodeChanges(node).then((r) => setList(r.changes), (err: Error) => setError(err.message));
  }, [open, node]);
  return (
    // Opens once there is something to show, so that it slides to its full height.
    <Collapsible open={open && (list !== null || !!error)} onOpenChange={setOpen} className="border-t">
      <CollapsibleTrigger onClick={() => open && list === null && setOpen(false)} className="group/changes flex h-11 w-full items-center gap-1.5 rounded-lg text-left text-[13px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        Recent changes
        <ChevronDownIcon className="fold-chevron size-4 group-data-[state=open]/changes:rotate-180" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="fold">
        <FormError>{error}</FormError>
        {list?.length === 0 && <p className="set-note pb-4">Nothing yet.</p>}
        <ul className="node-changes pb-2">
          {list?.map((c) => (
            <li key={c.id}>
              <span>{dateTimeLabel(c.at)}</span>
              <span>
                {!node && <span className="font-medium">{c.node}: </span>}
                {c.what}
                {c.who && <span className="text-muted-foreground"> ({c.who})</span>}
              </span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
