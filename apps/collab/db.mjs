// The collab service's only database access: three functions, called through
// the Supabase REST API with the publishable key and the service's own secret.
// The secret's SHA-256 is stored in private.app_secrets (name 'collab').
export function makeDb({ url, key, secret, fetchImpl = fetch }) {
  const base = url.replace(/\/+$/, "");
  const headers = { apikey: key, "content-type": "application/json", accept: "application/json" };
  // Legacy JWT-style keys also go in Authorization; the new sb_publishable_ keys must not.
  if (key.split(".").length === 3) headers.authorization = `Bearer ${key}`;

  async function rpc(name, args) {
    const res = await fetchImpl(`${base}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ p_secret: secret, ...args }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`${name} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  }

  return {
    async load(file) {
      const rows = await rpc("collab_load", { p_file: file });
      return rows?.[0] ?? null;
    },
    async store({ file, gen, user, state, content, baseVersion }) {
      const rows = await rpc("collab_store", {
        p_file: file,
        p_gen: gen,
        p_user: user,
        p_state: state,
        p_content: content,
        p_base_version: baseVersion,
      });
      return rows?.[0] ?? { status: "error" };
    },
    async roles(project, users) {
      const rows = await rpc("collab_roles", { p_project: project, p_users: users });
      return new Map((rows ?? []).map((r) => [r.user_id, r.role]));
    },
  };
}
