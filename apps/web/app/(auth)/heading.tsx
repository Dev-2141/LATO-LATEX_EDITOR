export function AuthHeading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <header className="mb-7 space-y-2">
      <h1 className="font-display text-3xl font-semibold tracking-tight text-ink">{title}</h1>
      {children ? <p className="text-[15px] text-muted">{children}</p> : null}
    </header>
  );
}
