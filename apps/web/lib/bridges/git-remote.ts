/**
 * Which Git remotes LATO will talk to. The web server makes these requests,
 * so a free-form URL would let anyone make it call internal addresses
 * (server-side request forgery). Instead only HTTPS to known Git hosts is
 * allowed, plus hosts the person running LATO lists in LATO_GIT_HOSTS.
 * Pure code: the host list is passed in.
 */

export const DEFAULT_GIT_HOSTS = ["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"];

export type RemoteCheck = { ok: true; url: string; host: string; provider: string } | { ok: false; error: string };

const PROVIDER: Record<string, string> = { "github.com": "GitHub", "gitlab.com": "GitLab", "bitbucket.org": "Bitbucket", "codeberg.org": "Codeberg" };

/**
 * Accepts "https://github.com/me/paper", "github.com/me/paper.git" and the
 * browser address of a repo; returns a clean clone URL.
 * `insecureHosts` may use http (only for local testing).
 */
export function checkRemote(input: string, allowedHosts: string[] = DEFAULT_GIT_HOSTS, insecureHosts: string[] = []): RemoteCheck {
  let raw = input.trim();
  if (!raw) return { ok: false, error: "Paste the repository's address." };
  if (raw.length > 300) return { ok: false, error: "That address is too long." };
  if (/^git@|^ssh:/i.test(raw)) return { ok: false, error: "Use the repository's HTTPS address (starting https://), not the SSH one." };
  if (!/^[a-z]+:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "That isn't a web address." };
  }
  const host = u.port ? `${u.hostname.toLowerCase()}:${u.port}` : u.hostname.toLowerCase();
  if (u.username || u.password) return { ok: false, error: "Leave your name and token out of the address. Add the token separately; it's stored encrypted." };
  if (u.search || u.hash) return { ok: false, error: "Use the plain repository address, without ? or #." };
  const insecure = insecureHosts.includes(host);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && insecure)) return { ok: false, error: "Only https:// addresses are allowed." };
  if (!allowedHosts.includes(host) && !insecure) {
    return { ok: false, error: `LATO can link to ${allowedHosts.join(", ")}. Ask whoever runs this LATO to allow other Git hosts.` };
  }
  // Path: owner/repo (GitLab allows groups/subgroups/repo). Browser paths like /tree/main are trimmed.
  let path = u.pathname.replace(/\/+$/, "").replace(/\/(-\/)?(tree|blob|src|commits?)\/.*$/, "");
  if (!/^(\/[A-Za-z0-9._~-]+){2,6}$/.test(path) || path.split("/").some((s) => s === "." || s === "..")) {
    return { ok: false, error: "That doesn't look like a repository address (expected host/owner/repository)." };
  }
  if (!path.endsWith(".git")) path += ".git";
  return { ok: true, url: `${u.protocol}//${host}${path}`, host, provider: PROVIDER[host] ?? host };
}

/** The user name each host expects alongside an access token. */
export function tokenUser(host: string): string {
  if (host === "gitlab.com") return "oauth2";
  if (host === "bitbucket.org") return "x-token-auth";
  return "x-access-token";
}

export const BRANCH_PATTERN = /^(?![/.-])(?!.*\.\.)(?!.*(\/|\.lock)$)[A-Za-z0-9._/-]{1,100}$/;

/** Splits a list like "git.example.org, git.uni.edu:8443". */
export function hostList(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/.test(h));
}
