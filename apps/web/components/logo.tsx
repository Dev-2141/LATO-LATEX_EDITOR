import Link from "next/link";

/* eslint-disable @next/next/no-img-element -- small static logo, plain <img> keeps the strict CSP simple */

export function LogoMark({ className = "h-9 w-auto" }: { className?: string }) {
  return <img src="/logo.png" alt="" aria-hidden="true" width={474} height={327} className={className} />;
}

export function Logo({ href = "/", onDark = false }: { href?: string; onDark?: boolean }) {
  return (
    <Link href={href} className="inline-flex items-center rounded-md" aria-label="LATO home">
      <img
        src={onDark ? "/logo-cream.png" : "/logo.png"}
        alt="LATO"
        width={474}
        height={327}
        className="h-12 w-auto"
      />
    </Link>
  );
}
