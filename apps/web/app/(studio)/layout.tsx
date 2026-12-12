import Link from "next/link";
import { Logo } from "@/components/logo";
import { NavLinks } from "@/components/nav-links";
import { requireUser } from "@/lib/auth";
import { isAdminAccount } from "@/lib/control";
import { signOut } from "../(auth)/actions";

export default async function StudioLayout({ children }: { children: React.ReactNode }) {
  const { supabase, user } = await requireUser();
  const { data: profile } = await supabase
    .from("profiles")
    .select("display_name")
    .eq("id", user.id)
    .maybeSingle();
  const name = profile?.display_name || user.email || "You";
  const initial = name.trim().charAt(0).toUpperCase() || "?";

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-10 border-b border-white/50 bg-paper/60 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-5">
          <Logo href="/projects" />
          <NavLinks admin={isAdminAccount(user)} />
          <div className="ml-auto flex items-center gap-3">
            <Link
              href="/settings"
              className="hidden items-center gap-2 rounded-full py-1 pl-1 pr-3 text-sm hover:bg-line/60 sm:flex"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-linear-to-br from-accent-strong to-ink-soft text-sm font-semibold text-paper">
                {initial}
              </span>
              <span className="max-w-[12rem] truncate font-medium">{name}</span>
            </Link>
            <form action={signOut}>
              <button
                type="submit"
                className="rounded-lg px-3 py-2 text-sm font-medium text-muted hover:bg-line/60 hover:text-ink"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-10">{children}</main>
      <footer className="border-t border-line py-6 text-center text-xs text-muted">
        LATO
      </footer>
    </div>
  );
}
