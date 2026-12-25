import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Tag } from "./parts";

/** Things one has (devices, keys, people, links), in a frame of their own so that they don't look like settings. `empty`: what
 * stands there when there are none. */
export function List({ empty, children }: { empty?: string; children: ReactNode[] }) {
  return children.length || !empty ? <ul className="set-list">{children}</ul> : <p className="set-list set-list-empty">{empty}</p>;
}

/** The round sign in front of an item: an icon, or someone's initials. */
export const Sign = ({ Icon, text }: { Icon?: LucideIcon; text?: string }) => (
  <span className="set-list-sign" aria-hidden>{Icon ? <Icon className="size-4" /> : text}</span>
);

/** `hint`: more, for when the pointer rests on the line under the name. `children`: what can be done with it. */
export function Item({ sign, name, tag, faded, about, hint, children }: { sign: ReactNode; name: string; tag?: string; faded?: boolean; about: string; hint?: string; children?: ReactNode }) {
  return (
    <li>
      {sign}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2 text-sm leading-5">
          <span className={cn("truncate", faded && "text-muted-foreground")} title={name}>{name}</span>
          {tag && <Tag>{tag}</Tag>}
        </div>
        <div className="set-list-about" title={hint ? `${about}\n${hint}` : undefined}>{about}</div>
      </div>
      {children}
    </li>
  );
}
