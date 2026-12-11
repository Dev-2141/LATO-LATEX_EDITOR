import Link from "next/link";
import { Logo } from "@/components/logo";
import { buttonStyles } from "@/components/ui";

export default function NotFound() {
  return (
    <main className="ruled flex min-h-screen flex-col items-center justify-center gap-8 px-5 text-center">
      <Logo />
      <div>
        <p className="font-mono text-sm text-accent">! Undefined control sequence.</p>
        <h1 className="mt-3 font-display text-4xl font-semibold">Page not found</h1>
        <p className="mt-2 text-muted">The page you asked for doesn&apos;t exist.</p>
      </div>
      <Link href="/" className={buttonStyles.primary}>
        Go home
      </Link>
    </main>
  );
}
