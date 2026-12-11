import type { ComponentProps, ReactNode } from "react";

export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

const buttonBase =
  "inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60";

export const buttonStyles = {
  primary: cx(buttonBase, "bg-ink text-paper hover:bg-ink-soft"),
  accent: cx(buttonBase, "bg-accent text-white hover:bg-accent-strong"),
  ghost: cx(buttonBase, "border border-line-strong bg-surface text-ink hover:bg-paper"),
  danger: cx(buttonBase, "border border-danger/30 bg-surface text-danger hover:bg-danger-wash"),
  link: "font-semibold text-accent underline-offset-4 hover:underline",
};

export function Field({
  label,
  hint,
  error,
  id,
  className,
  ...input
}: ComponentProps<"input"> & { label: string; hint?: ReactNode; error?: string; id: string }) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={cx(
          "block w-full rounded-lg border bg-surface px-3.5 py-2.5 text-[15px] text-ink shadow-sm placeholder:text-muted/70",
          "focus:border-ink focus:outline-none focus:ring-2 focus:ring-ink/15",
          error ? "border-danger" : "border-line-strong",
          className,
        )}
        {...input}
      />
      {hint && !error ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Alert({
  tone = "info",
  children,
}: {
  tone?: "info" | "error" | "success";
  children: ReactNode;
}) {
  const styles = {
    info: "border-line-strong bg-paper text-ink",
    error: "border-danger/30 bg-danger-wash text-danger",
    success: "border-ok/30 bg-ok-wash text-ok",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cx("rounded-lg border px-3.5 py-3 text-sm", styles)}>
      {children}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-2xl border border-line bg-surface p-6 shadow-sm sm:p-8", className)}>
      {children}
    </section>
  );
}
