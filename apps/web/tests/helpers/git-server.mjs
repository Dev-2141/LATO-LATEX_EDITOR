// A small Git smart-HTTP server for tests: runs `git http-backend` (part of
// Git itself) behind Basic auth. Not for production.
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function startGitServer({ user = "x-access-token", token = "test-token", port = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "lato-git-"));
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const auth = req.headers.authorization ?? "";
    const expected = "Basic " + Buffer.from(`${user}:${token}`).toString("base64");
    if (auth !== expected) {
      res.writeHead(401, { "www-authenticate": 'Basic realm="git"' });
      return res.end("auth required");
    }
    const u = new URL(req.url, "http://x");
    const env = {
      ...process.env,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      REMOTE_USER: "tester",
      REQUEST_METHOD: req.method,
      PATH_INFO: decodeURIComponent(u.pathname),
      QUERY_STRING: u.search.slice(1),
      CONTENT_TYPE: req.headers["content-type"] ?? "",
      CONTENT_LENGTH: req.headers["content-length"] ?? "",
      HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
      GIT_PROTOCOL: req.headers["git-protocol"] ?? "",
    };
    const cgi = spawn("git", ["http-backend"], { env });
    req.pipe(cgi.stdin);
    let head = Buffer.alloc(0);
    let headerDone = false;
    cgi.stdout.on("data", (chunk) => {
      if (headerDone) return res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const i = head.indexOf("\r\n\r\n");
      if (i < 0) return;
      headerDone = true;
      let status = 200;
      const headers = {};
      for (const line of head.slice(0, i).toString().split("\r\n")) {
        const [k, ...v] = line.split(":");
        if (k.toLowerCase() === "status") status = parseInt(v.join(":"), 10);
        else headers[k] = v.join(":").trim();
      }
      res.writeHead(status, headers);
      res.write(head.slice(i + 4));
    });
    cgi.stdout.on("end", () => res.end());
    cgi.stderr.on("data", () => {});
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        root,
        host: `127.0.0.1:${addr.port}`,
        requests,
        /** A new empty bare repository; returns its URL. */
        repo(name) {
          const p = join(root, `${name}.git`);
          mkdirSync(p, { recursive: true });
          execFileSync("git", ["init", "--bare", "-q", "-b", "main", p]);
          execFileSync("git", ["-C", p, "config", "http.receivepack", "true"]);
          return `http://127.0.0.1:${addr.port}/${name}.git`;
        },
        /** Commits files straight into the bare repo, as another person would. */
        commitAs(name, files, message = "outside change", remove = []) {
          const work = mkdtempSync(join(tmpdir(), "lato-work-"));
          const g = (...a) => execFileSync("git", ["-C", work, ...a], { encoding: "utf8" });
          execFileSync("git", ["clone", "-q", join(root, `${name}.git`), work]);
          g("config", "user.email", "other@example.invalid");
          g("config", "user.name", "Other Person");
          for (const [path, content] of Object.entries(files)) {
            mkdirSync(join(work, path, ".."), { recursive: true });
            execFileSync("bash", ["-c", 'cat > "$1"', "_", join(work, path)], { input: content });
            g("add", path);
          }
          for (const path of remove) g("rm", "-q", path);
          g("commit", "-q", "-m", message);
          g("push", "-q", "origin", "HEAD:main");
          return g("rev-parse", "HEAD").trim();
        },
        show(name, ref, path) {
          return execFileSync("git", ["-C", join(root, `${name}.git`), "show", `${ref}:${path}`]);
        },
        log(name) {
          return execFileSync("git", ["-C", join(root, `${name}.git`), "log", "--format=%an|%s", "main"], { encoding: "utf8" }).trim().split("\n");
        },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}
