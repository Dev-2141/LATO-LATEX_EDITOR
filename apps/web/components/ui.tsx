import type { ComponentProps, ReactNode } from "react";

export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

const buttonBase =
  "inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-60";

export const buttonStyles = {
  primary: cx(buttonBase, "bg-linear-to-b from-ink-soft to-ink text-paper shadow-md shadow-ink/20 hover:brightness-125"),
  accent: cx(buttonBase, "bg-linear-to-b from-accent-strong to-accent text-paper shadow-md shadow-accent/25 hover:brightness-125"),
  ghost: cx(buttonBase, "border border-line-strong bg-surface/70 text-ink hover:bg-surface"),
  danger: cx(buttonBase, "border border-accent/25 bg-surface/70 text-accent hover:bg-accent-wash"),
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
          "block w-full rounded-xl border bg-surface/90 px-3.5 py-2.5 text-[15px] text-ink shadow-inner shadow-ink/[0.03] placeholder:text-muted/70 transition-colors",
          "focus:border-ink-soft focus:outline-none focus:ring-4 focus:ring-ink-soft/10",
          error ? "border-accent/60" : "border-line-strong",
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
        <p id={`${id}-error`} className="text-xs font-medium text-accent">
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
    info: "border-line-strong bg-paper/70 text-ink",
    error: "border-accent/20 bg-accent-wash/70 text-accent",
    success: "border-ok/30 bg-ok-wash text-ok",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cx("rounded-xl border px-3.5 py-3 text-sm", styles)}>
      {children}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cx("glass rounded-3xl border border-white/60 p-6 shadow-xl shadow-ink-soft/[0.07] ring-1 ring-line/60 sm:p-8", className)}>
      {children}
    </section>
  );
}
