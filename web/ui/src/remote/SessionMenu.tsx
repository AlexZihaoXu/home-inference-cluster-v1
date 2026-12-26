// What can be done with a session besides opening it: the menu of its row in the list, and the dialogs that this leads to.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { MENU_ITEM } from "@/components/ChatMenu";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { copyText } from "@/lib/clipboard";
import { useApp } from "@/state";
import { LinkIcon, PencilIcon, UnplugIcon, XIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { remote } from "./calls";
import type { Row } from "./types";

/** Around a row: a right click or a long press on it opens the menu. `onRemove`: only for one that is offline. */
export function SessionMenu({ row, onRemove, children }: { row: Row; onRemove?: () => void; children: ReactNode }) {
  const { notify } = useApp();
  const [dialog, setDialog] = useState<"rename" | "off" | null>(null);
  /** A dialog takes the focus itself. */
  const leads = useRef(false);
  const to = (d: "rename" | "off") => () => {
    leads.current = true;
    setDialog(d);
  };
  const close = (open: boolean) => !open && setDialog(null);
  const copy = async () => {
    if (!(await copyText(`${location.origin}/code/${row.id}`))) notify("The link couldn't be copied.");
  };
  return (
    <>
      <ContextMenu onOpenChange={(open) => open && (leads.current = false)}>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={(e) => leads.current && e.preventDefault()}>
          {row.live ? (
            <>
              <ContextMenuItem className={MENU_ITEM} onSelect={to("rename")}>
                <PencilIcon />
                Rename
              </ContextMenuItem>
              <ContextMenuItem className={MENU_ITEM} onSelect={() => void copy()}>
                <LinkIcon />
                Copy link
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem className={MENU_ITEM} onSelect={to("off")}>
                <UnplugIcon />
                Turn off remote control
              </ContextMenuItem>
            </>
          ) : (
            <ContextMenuItem className={MENU_ITEM} onSelect={onRemove}>
              <XIcon />
              Remove from the list
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
      {dialog === "rename" && <RenameSession row={row} onOpenChange={close} />}
      <RemoteOff row={row} open={dialog === "off"} onOpenChange={close} />
    </>
  );
}

function RenameSession({ row, onOpenChange }: { row: Row; onOpenChange: (open: boolean) => void }) {
  const { notify } = useApp();
  const [value, setValue] = useState(row.name);
  const name = value.trim();
  const save = () => {
    if (!name) return;
    onOpenChange(false);
    // The list follows once pi calls it that.
    if (name !== row.name) remote.rename(row.id, name).catch((err: Error) => notify(err.message));
  };
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rename session</DialogTitle>
          <DialogDescription className="sr-only">Give this session a new name, also in pi.</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          aria-label="Name"
          value={value}
          maxLength={100}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) save();
          }}
          className="h-10 text-[15px] md:text-[15px]"
        />
        <DialogFooter>
          <Button variant="outline" className="rounded-full" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button className="rounded-full" disabled={!name} onClick={save}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Asks first: it can only be turned on again on the computer. */
export function RemoteOff({ row, open, onOpenChange }: { row: Row; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { path, navigate, notify } = useApp();
  const off = () => {
    remote.off(row.id).then(() => path === `/code/${row.id}` && navigate("/code"), (err: Error) => notify(err.message));
  };
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>Turn off remote control?</AlertDialogTitle>
          <AlertDialogDescription>The session goes on in pi on {row.device.name}, but can't be seen here any more. Type /remote-control there to turn it on again.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction className="rounded-full" onClick={off}>Turn off</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
