"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "../ui";

const TABS = [
  { href: "/control", label: "Overview" },
  { href: "/control/people", label: "People" },
  { href: "/control/audit", label: "Audit log" },
];

export function ControlTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Control room" className="mt-6 flex gap-1 border-b border-line">
      {TABS.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cx(
              "-mb-px border-b-2 px-4 py-2.5 text-sm font-medium",
              active ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink",
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
