// Forms about accounts: labelled fields with their error right below, a password field that can show what's typed, and
// the sending. The browser keeps the values (uncontrolled inputs), which is what password managers work best with.

import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent } from "react";

export interface FormState {
  /** By field name; "" is about the whole form. */
  errors: Record<string, string>;
  busy: boolean;
  /** For the <form>. */
  form: { ref: React.RefObject<HTMLFormElement | null>; onSubmit: (e: FormEvent) => void; onInput: (e: FormEvent) => void; noValidate: true };
}

/** `send` gets the fields by name. When it throws, the error shows at the field it's about, which gets the focus. */
export function useForm(send: (values: Record<string, string>) => Promise<unknown>): FormState {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const field = Object.keys(errors).find((k) => k);
    const el = field && ref.current?.elements.namedItem(field);
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.focus();
  }, [errors]);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !ref.current) return;
    setBusy(true);
    try {
      await send(Object.fromEntries([...new FormData(ref.current)].map(([k, v]) => [k, String(v)])));
      setErrors({});
    } catch (err) {
      const field = err instanceof ApiError ? (err.field ?? "") : "";
      setErrors({ [field]: err instanceof ApiError ? err.message : `Can't reach the server: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  };
  // Typing in a field takes its error away, and the one about the whole form.
  const onInput = (e: FormEvent) => {
    const name = (e.target as HTMLInputElement).name;
    if (errors[name] || errors[""]) setErrors({});
  };
  return { errors, busy, form: { ref, onSubmit: (e) => void onSubmit(e), onInput, noValidate: true } };
}

/** 16 px on a phone: iOS zooms into smaller fields. */
export const FIELD = "h-11 rounded-xl bg-card px-3.5 text-[16px] shadow-none md:text-[15px]";

const AREA = "block w-full resize-none rounded-xl border border-input bg-card px-3.5 py-2.5 text-[16px] leading-6 transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 md:text-[15px]";

interface FieldProps extends ComponentProps<"input"> {
  label: string;
  name: string;
  error?: string;
  hint?: string;
}

function Labelled({ id, label, error, hint, children }: { id: string; label: string; error?: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm leading-5 font-medium">
        {label}
      </label>
      {children}
      {(error || hint) && (
        <p id={`${id}-note`} role={error ? "alert" : undefined} className={cn("mt-1.5 text-[13px] leading-[18px]", error ? "text-destructive" : "text-muted-foreground")}>
          {error || hint}
        </p>
      )}
    </div>
  );
}

export function TextField({ label, error, hint, className, ...props }: FieldProps) {
  const id = useId();
  return (
    <Labelled id={id} label={label} error={error} hint={hint}>
      <Input id={id} aria-invalid={!!error} aria-describedby={error || hint ? `${id}-note` : undefined} className={cn(FIELD, className)} {...props} />
    </Labelled>
  );
}

export function TextArea({ label, error, hint, className, ...props }: Omit<ComponentProps<"textarea">, "name"> & Pick<FieldProps, "label" | "name" | "error" | "hint">) {
  const id = useId();
  return (
    <Labelled id={id} label={label} error={error} hint={hint}>
      <textarea id={id} aria-invalid={!!error} aria-describedby={error || hint ? `${id}-note` : undefined} className={cn(AREA, className)} {...props} />
    </Labelled>
  );
}

export function PasswordField({ label, error, hint, className, ...props }: FieldProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOffIcon : EyeIcon;
  return (
    <Labelled id={id} label={label} error={error} hint={hint}>
      <div className="relative">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          aria-invalid={!!error}
          aria-describedby={error || hint ? `${id}-note` : undefined}
          className={cn(FIELD, "pr-12", className)}
          {...props}
        />
        <button
          type="button"
          aria-label={shown ? "Hide password" : "Show password"}
          aria-controls={id}
          onClick={() => setShown(!shown)}
          className="absolute top-1/2 right-1.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <Icon className="size-[18px]" aria-hidden />
        </button>
      </div>
    </Labelled>
  );
}

export function FormError({ children }: { children?: string }) {
  if (!children) return null;
  return (
    <p role="alert" className="text-[13px] leading-[18px] text-destructive">
      {children}
    </p>
  );
}

/** The account's email for password managers, in forms that only ask for passwords. */
export const UsernameHint = ({ email }: { email: string }) => <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />;
