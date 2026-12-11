import Link from "next/link";

export function LogoMark({ className = "h-8 w-8", onDark = false }: { className?: string; onDark?: boolean }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={className}>
      <rect width="64" height="64" rx="14" className={onDark ? "fill-paper" : "fill-ink"} />
      <path
        d="M20 14v30h24"
        fill="none"
        className={onDark ? "stroke-ink" : "stroke-paper"}
        strokeWidth="6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="44" cy="20" r="6" className="fill-accent" />
    </svg>
  );
}

export function Logo({ href = "/", onDark = false }: { href?: string; onDark?: boolean }) {
  return (
    <Link href={href} className="inline-flex items-center gap-2.5 rounded-md" aria-label="LATO home">
      <LogoMark onDark={onDark} />
      <span className={`font-display text-2xl font-semibold tracking-tight ${onDark ? "text-paper" : "text-ink"}`}>LATO</span>
    </Link>
  );
}
