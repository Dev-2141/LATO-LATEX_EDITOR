import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { allowAttempt } from "@/lib/security/rate-limit";
import { logActivity } from "@/lib/activity";

/**
 * "Download my data": everything LATO stores about the signed-in user, as
 * JSON. Every query runs under the user's own session, so RLS limits it to
 * their rows.
 */
export async function GET() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  const user = auth.user;
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
    return NextResponse.json({ error: "2-step sign-in required" }, { status: 403 });
  }

  if (!(await allowAttempt([{ key: `export:user:${user.id}`, max: 10, windowSeconds: 60 * 60 }]))) {
    return NextResponse.json({ error: "Too many downloads. Try again later." }, { status: 429 });
  }

  const [profile, projects, memberships, activity, words, gitTokens, gitLinks] = await Promise.all([
    supabase.from("profiles").select("display_name, created_at, updated_at").eq("id", user.id).maybeSingle(),
    supabase.from("projects").select("id, name, owner_id, created_at, updated_at, deleted_at").order("created_at"),
    supabase.from("project_members").select("project_id, role, created_at").eq("user_id", user.id),
    supabase.from("activity_log").select("action, detail, ip, user_agent, created_at").order("created_at", { ascending: false }).limit(1000),
    supabase.from("user_words").select("word, created_at").order("word").limit(5000),
    // Which hosts you have tokens for; the tokens themselves stay out of the file.
    supabase.from("git_tokens").select("host, hint, created_at").order("host"),
    supabase.from("git_links").select("project_id, remote_url, branch, last_commit, last_synced_at"),
  ]);

  await logActivity(supabase, "data_exported");

  const body = {
    format: "lato-export",
    version: 1,
    exported_at: new Date().toISOString(),
    account: { id: user.id, email: user.email, created_at: user.created_at },
    profile: profile.data,
    projects: projects.data ?? [],
    memberships: memberships.data ?? [],
    activity: activity.data ?? [],
    dictionary: words.data ?? [],
    git_tokens: gitTokens.data ?? [],
    git_links: gitLinks.data ?? [],
  };

  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(JSON.stringify(body, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="lato-export-${stamp}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
