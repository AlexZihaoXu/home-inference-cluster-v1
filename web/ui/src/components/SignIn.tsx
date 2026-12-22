// The pages outside the app: creating the first admin, setup closed, signing in (also after a session ended), accepting
// an invite, and the server not answering.

import { Button } from "@/components/ui/button";
import { type Account, api, ApiError } from "@/lib/api";
import { checkSession, entered, leave } from "@/lib/session";
import { LoaderIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FormError, PasswordField, TextField, useForm } from "./fields";

/** Near the top instead of in the middle, so that nothing moves when an error appears. */
function Page({ title, text, children }: { title: string; text?: ReactNode; children?: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-[380px] animate-in px-5 pt-[max(2.5rem,15dvh)] pb-10 duration-200 fade-in-0 motion-reduce:animate-none">
      <h1 className="text-center text-[1.75rem] leading-tight tracking-tight text-balance">{title}</h1>
      {text && <p className="mt-3 text-center text-[15px] leading-[22px] text-pretty text-muted-foreground">{text}</p>}
      {children && <div className="mt-8">{children}</div>}
    </main>
  );
}

const FORM = "flex flex-col gap-5";
const WIDE = "h-11 w-full rounded-full text-[15px]";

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

/** `ended`: whose session has just ended. */
export function SignIn({ product, ended }: { product: string; ended?: Account }) {
  const { errors, busy, form } = useForm(async (v) => entered((await api.signIn(v.email!, v.password!)).user));
  return (
    <Page title={ended ? "Sign in to go on" : `Sign in to ${product}`} text={ended && "Your session has ended. What you typed is kept."}>
      <form {...form} className={FORM}>
        <TextField label="Email" {...EMAIL} defaultValue={ended?.email} autoFocus={!ended && focusFirst()} error={errors.email} />
        <PasswordField label="Password" name="password" autoComplete="current-password" autoFocus={!!ended && focusFirst()} error={errors.password} />
        <FormError>{errors[""]}</FormError>
        <Submit busy={busy}>Sign in</Submit>
      </form>
    </Page>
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
    <Page title="Create the admin account" text="It's the first account here. With it you can invite other people.">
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
    </Page>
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
  <Page title="Setup is closed" text="No admin account was created in the first minutes after the service started. Restart the service to open it again.">
    <AskAgain>Check again</AskAgain>
  </Page>
);

export const Unreachable = ({ message }: { message: string }) => (
  <Page title="Can't reach the server" text={message}>
    <AskAgain>Try again</AskAgain>
  </Page>
);

/** The link's secret is in the fragment ("#…"), which browsers don't send anywhere. */
const inviteToken = () => window.location.hash.slice(1);

export function AcceptInvite({ product, user }: { product: string; user: Account | null }) {
  const [token, setToken] = useState(inviteToken);
  const [invite, setInvite] = useState<{ email: string | null } | { error: string } | null>(null);
  useEffect(() => {
    const on = () => setToken(inviteToken());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const asked = useRef("");
  useEffect(() => {
    asked.current = token;
    setInvite(null);
    api.checkInvite(token).then(
      (i) => asked.current === token && setInvite(i),
      (err: Error) => asked.current === token && setInvite({ error: err.message }),
    );
  }, [token]);
  const go = (to: string) => window.history.replaceState(null, "", to);
  const { errors, busy, form } = useForm(async (v) => {
    const { user } = await api.acceptInvite({ token, name: v.name!, email: v.email!, password: v.password! });
    go("/");
    entered(user);
  });

  if (user) {
    return (
      <Page title="You're signed in" text={<>As {user.name} ({user.email}). The invite makes a new account, so sign out first, then open the link again.</>}>
        <div className="flex flex-col gap-3">
          <Button className={WIDE} onClick={() => window.location.replace("/")}>
            Go to {product}
          </Button>
          <Button variant="outline" className={WIDE} onClick={() => void leave()}>
            Sign out
          </Button>
        </div>
      </Page>
    );
  }
  if (!invite) return null;
  if ("error" in invite) {
    return (
      <Page title="This link doesn't work" text={invite.error}>
        <Button variant="outline" className={WIDE} onClick={() => window.location.replace("/")}>
          Sign in
        </Button>
      </Page>
    );
  }
  return (
    <Page title={`Join ${product}`} text="You've been invited. Create your account.">
      <form {...form} className={FORM}>
        <NameField error={errors.name} />
        <TextField label="Email" {...EMAIL} defaultValue={invite.email ?? ""} readOnly={!!invite.email} className={invite.email ? "text-muted-foreground" : undefined} error={errors.email} hint={invite.email ? "The invite is for this address." : undefined} />
        <NewPassword error={errors.password} />
        <FormError>{errors[""]}</FormError>
        <Submit busy={busy}>Create account</Submit>
      </form>
    </Page>
  );
}
