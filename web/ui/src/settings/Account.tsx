// Settings, "Account": one's name, email and password, and signing out on all devices.

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { entered, googleSignIn, leave } from "@/lib/session";
import { timeZone, zones } from "@/lib/time-zone";
import { withDevice } from "@/notifications/new-login";
import { useApp } from "@/state";
import { useId, useState } from "react";
import { FormError, PasswordField, useForm, UsernameHint } from "@/components/fields";
import { PILL, Row } from "./Row";

export function AccountSettings() {
  const { user } = useApp();
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <NameRow />
      <Row id={`${id}-email`} title="Email" description={googleSignIn() ? "Your Google account, which you sign in with" : "What you sign in with"}>
        <span className="min-w-0 truncate text-sm text-muted-foreground" title={user.email}>
          {user.email}
        </span>
      </Row>
      <TimeZoneRow />
      {!googleSignIn() && <PasswordRow />}
      <Row id={`${id}-out`} title="Sign out everywhere" description={error ?? "On all your devices, this one too"}>
        <Button variant="outline" className={PILL} aria-describedby={`${id}-out`} onClick={() => void leave(true).catch((err: Error) => setError(`Couldn't sign out: ${err.message}`))}>
          Sign out
        </Button>
      </Row>
    </>
  );
}

function NameRow() {
  const { user } = useApp();
  const id = useId();
  const [value, setValue] = useState(user.name);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (value.trim() === user.name) return setValue(user.name);
    try {
      const { user: u } = await api.rename(value);
      entered(u);
      setValue(u.name);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Row id={`${id}-name`} title="Name" description={error ? <span className="text-destructive" role="alert">{error}</span> : "How you're shown here"}>
      <Input
        value={value}
        maxLength={80}
        aria-labelledby={`${id}-name`}
        aria-invalid={!!error}
        autoComplete="name"
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="h-9 w-[220px] shrink-0 rounded-xl px-3 text-[16px] shadow-none max-sm:w-[180px] md:text-sm"
      />
    </Row>
  );
}

function TimeZoneRow() {
  const { user } = useApp();
  const id = useId();
  const [value, setValue] = useState(user.timeZone ?? "");
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (value.trim() === (user.timeZone ?? "")) return setValue(user.timeZone ?? "");
    try {
      const { user: u } = await api.setTimeZone(value.trim() || null);
      entered(u);
      setValue(u.timeZone ?? "");
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Row id={`${id}-zone`} title="Time zone" description={error ? <span className="text-destructive" role="alert">{error}</span> : "So the model knows your date and time in chats. Empty: the same as your device."}>
      <Input
        value={value}
        maxLength={64}
        list={`${id}-zones`}
        placeholder={timeZone()}
        aria-labelledby={`${id}-zone`}
        aria-invalid={!!error}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="h-9 w-[220px] shrink-0 rounded-xl px-3 text-[16px] shadow-none max-sm:w-[180px] md:text-sm"
      />
      <datalist id={`${id}-zones`}>{zones().map((z) => <option key={z} value={z} />)}</datalist>
    </Row>
  );
}

function PasswordRow() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [changed, setChanged] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Row id={`${id}-password`} title="Password" description={changed ? <span role="status">Changed. Your other devices are signed out.</span> : "At least 10 characters"}>
        <Button
          variant="outline"
          className={PILL}
          aria-expanded={open}
          aria-describedby={`${id}-password`}
          onClick={() => {
            setChanged(false);
            setOpen(!open);
          }}
        >
          {open ? "Cancel" : "Change"}
        </Button>
      </Row>
      {/* Wider than the row by the focus rings, which would be cut off while it slides open. */}
      <CollapsibleContent className="fold -mx-1">
        <PasswordForm
          onDone={() => {
            setOpen(false);
            setChanged(true);
          }}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}

function PasswordForm({ onDone }: { onDone: () => void }) {
  const { user } = useApp();
  const { errors, busy, form } = useForm(async (v) => {
    entered((await withDevice(() => api.changePassword(v.current!, v.password!))).user);
    onDone();
  });
  return (
    <form {...form} className="flex max-w-[340px] flex-col gap-4 px-1 pt-1 pb-5 max-sm:max-w-none">
      <UsernameHint email={user.email} />
      <PasswordField label="Current password" name="current" autoComplete="current-password" autoFocus error={errors.current} className="h-10" />
      <PasswordField label="New password" name="password" autoComplete="new-password" error={errors.password} className="h-10" />
      <FormError>{errors[""]}</FormError>
      <Button type="submit" className="h-9 self-start rounded-full px-4" disabled={busy}>
        Change password
      </Button>
    </form>
  );
}
