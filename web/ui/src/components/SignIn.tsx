// The pages outside the app: creating the first admin, setup closed, signing in (also after a session ended), choosing
// one's own password after a temporary one, and the server not answering.

import { Button } from "@/components/ui/button";
import { Face, type Mood } from "./Face";
import { type Account, api, ApiError } from "@/lib/api";
import { checkSession, entered, leave } from "@/lib/session";
import { LoaderIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { FormError, PasswordField, TextField, useForm, UsernameHint } from "./fields";

/** Near the top instead of in the middle, so that nothing moves when an error appears. */
export function EntryPage({ title, text, face, children }: { title: string; text?: ReactNode; /** The app's face, for a page where one can't go on. */ face?: Mood; children?: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-[380px] animate-in px-5 pt-[max(2.5rem,15dvh)] pb-10 duration-200 fade-in-0 motion-reduce:animate-none">
      {face && <Face mood={face} className="mx-auto mb-6 size-[84px]" />}
      <h1 className="text-center text-[1.75rem] leading-tight tracking-tight text-balance">{title}</h1>
      {text && <p className="mt-3 text-center text-[15px] leading-[22px] text-pretty text-muted-foreground">{text}</p>}
      {children && <div className="mt-8">{children}</div>}
    </main>
  );
}

const FORM = "flex flex-col gap-5";
export const WIDE = "h-11 w-full rounded-full text-[15px]";

function Submit({ busy, children }: { busy: boolean; children: string }) {
  return (
    <Button type="submit" className={`${WIDE} mt-1`} aria-busy={busy}>
      {busy ? <LoaderIcon className="size-[18px] animate-spin" aria-label={children} /> : children}
    </Button>
  );
}

/** On a phone the keyboard would cover half of the page before it's read. */
const focusFirst = () => !window.matchMedia("(hover: none)").matches;

const NewPassword = ({ error }: { error?: string }) => (
  <PasswordField label="Password" name="password" autoComplete="new-password" error={error} hint="At least 10 characters. A few words work well." />
);
const NameField = ({ error }: { error?: string }) => <TextField label="Name" name="name" autoComplete="name" maxLength={80} autoFocus={focusFirst()} error={error} />;
const EMAIL = { name: "email", type: "email", inputMode: "email", autoComplete: "username", autoCapitalize: "none", spellCheck: false } as const;

/** `ended`: whose session has just ended. `title`: instead of the product's name. */
export function SignIn({ product, title, ended }: { product?: string; title?: string; ended?: Account }) {
  const { errors, busy, form } = useForm(async (v) => entered((await api.signIn(v.email!, v.password!)).user));
  return (
    <EntryPage title={title ?? (ended ? "Sign in to go on" : `Sign in to ${product}`)} text={ended && "Your session has ended. What you typed is kept."}>
      <form {...form} className={FORM}>
        <TextField label="Email" {...EMAIL} defaultValue={ended?.email} autoFocus={!ended && focusFirst()} error={errors.email} />
        <PasswordField label="Password" name="password" autoComplete="current-password" autoFocus={!!ended && focusFirst()} error={errors.password} />
        <FormError>{errors[""]}</FormError>
        <Submit busy={busy}>Sign in</Submit>
      </form>
    </EntryPage>
  );
}

/** Minutes and seconds until `until` (performance.now() time); asks the server again at the end. */
function useTimeLeft(until: number): string {
  const left = () => Math.max(0, Math.ceil((until - performance.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    const tick = () => {
      setSeconds(left());
      if (left() === 0) {
        window.clearInterval(timer);
        window.setTimeout(() => void checkSession(), 300);
      }
    };
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [until]); // eslint-disable-line react-hooks/exhaustive-deps
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function CreateAdmin({ until }: { until: number }) {
  const left = useTimeLeft(until);
  const { errors, busy, form } = useForm(async (v) => {
    try {
      entered((await api.setup({ name: v.name!, email: v.email!, password: v.password! })).user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) await checkSession(); // too late, or someone else was first
      throw err;
    }
  });
  return (
    <EntryPage title="Create the admin account" text="It's the first account here. With it you make the accounts of other people.">
      <form {...form} className={FORM}>
        <NameField error={errors.name} />
        <TextField label="Email" {...EMAIL} error={errors.email} />
        <NewPassword error={errors.password} />
        <FormError>{errors[""]}</FormError>
        <Submit busy={busy}>Create account</Submit>
      </form>
      <p className="mt-5 text-center text-[13px] leading-[18px] text-muted-foreground" role="timer" aria-live="off">
        This page closes in <span className="tabular-nums">{left}</span>
      </p>
    </EntryPage>
  );
}

/** A button that asks the server again, busy for a moment so that it's seen to do something. */
function AskAgain({ children }: { children: string }) {
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    await Promise.all([checkSession(), new Promise((r) => setTimeout(r, 400))]);
    setBusy(false);
  };
  return (
    <Button variant="outline" className={WIDE} onClick={() => !busy && void ask()} aria-busy={busy}>
      {busy ? <LoaderIcon className="size-[18px] animate-spin" aria-label={children} /> : children}
    </Button>
  );
}

export const SetupClosed = () => (
  <EntryPage face="asleep" title="Setup is closed" text="No admin account was created in the first minutes after the service started. Restart the service to open it again.">
    <AskAgain>Check again</AskAgain>
  </EntryPage>
);

export const Unreachable = ({ message }: { message: string }) => (
  <EntryPage face="asleep" title="Can't reach the server" text={message}>
    <AskAgain>Try again</AskAgain>
  </EntryPage>
);

/** After signing in with a temporary password, before anything else. */
export function ChooseOwnPassword({ user }: { user: Account }) {
  const { errors, busy, form } = useForm(async (v) => entered((await api.firstPassword(v.password!)).user));
  const [failed, setFailed] = useState<string>();
  return (
    <EntryPage title="Choose your password" text={`Hello ${user.name}. The one you got was only for the first time.`}>
      <form {...form} className={FORM}>
        <UsernameHint email={user.email} />
        <PasswordField label="Your new password" name="password" autoComplete="new-password" autoFocus={focusFirst()} error={errors.password} hint="At least 10 characters. A few words work well." />
        <FormError>{errors[""] ?? failed}</FormError>
        <Submit busy={busy}>Save and go on</Submit>
        <Button variant="ghost" className="-mt-2 h-9 self-center rounded-full px-4 text-muted-foreground" onClick={() => void leave().catch((err: Error) => setFailed(`Couldn't sign out: ${err.message}`))} type="button">
          Sign out
        </Button>
      </form>
    </EntryPage>
  );
}
