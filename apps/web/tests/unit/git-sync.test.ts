import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startGitServer } from "../helpers/git-server.mjs";
import { checkRemote, hostList } from "@/lib/bridges/git-remote";
import { guardedHttp, gitError, openRemote, planPull, pushSnapshot, readTree, type Remote, type SnapFile } from "@/lib/bridges/git-sync";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const enc = (s: string) => new TextEncoder().encode(s);
const text = (path: string, t: string): SnapFile => ({ path, kind: "text", text: t });
const author = { name: "Asha", email: "asha@users.lato.invalid" };

type Srv = Awaited<ReturnType<typeof startGitServer>>;
let srv: Srv;
beforeAll(async () => {
  srv = await startGitServer();
});
afterAll(async () => {
  await srv.close();
});
const remoteFor = (url: string, token = "test-token"): Remote => ({
  url,
  branch: "main",
  username: "x-access-token",
  token,
  http: guardedHttp((h) => h === srv.host),
});

describe("Git remotes", () => {
  it("accepts repository addresses on allowed hosts only", () => {
    expect(checkRemote("github.com/asha/thesis")).toMatchObject({ ok: true, url: "https://github.com/asha/thesis.git", provider: "GitHub" });
    expect(checkRemote("https://gitlab.com/group/sub/paper/-/tree/main")).toMatchObject({ ok: true, url: "https://gitlab.com/group/sub/paper.git" });
    for (const bad of [
      "http://github.com/a/b",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/a/b",
      "https://evil.example/a/b",
      "https://user:tok@github.com/a/b",
      "git@github.com:a/b.git",
      "https://github.com/a",
      "https://github.com/a/../../b",
      "file:///etc/passwd",
      "https://github.com.evil.example/a/b",
    ]) {
      expect(checkRemote(bad).ok, bad).toBe(false);
    }
    expect(checkRemote("https://git.uni.edu/a/b", ["git.uni.edu"])).toMatchObject({ ok: true });
    expect(hostList("git.uni.edu, bad_host!, git.lab.org:8443")).toEqual(["git.uni.edu", "git.lab.org:8443"]);
  });

  it("the HTTP client refuses hosts outside the list, even via redirects", async () => {
    const http = guardedHttp((h) => h === "github.com");
    await expect(http.request({ url: "http://127.0.0.1:1/x", method: "GET", headers: {} })).rejects.toThrow(/Refused to contact 127\.0\.0\.1:1/);
  });
});

describe("Git push and pull (against a real Git server)", () => {
  it("pushes a project into an empty repository, then nothing to do the second time", async () => {
    const url = srv.repo("paper");
    const repo = await openRemote(remoteFor(url));
    expect(repo.head).toBeNull();
    const res = await pushSnapshot(repo, [text("main.tex", "\\documentclass{article}\n"), { path: "fig/a.png", kind: "binary", bytes: PNG, mime: "image/png" }], {
      lastCommit: null,
      author,
      message: "First push from LATO",
    });
    expect(res).toMatchObject({ ok: true, created: true, changed: 2 });
    expect(srv.show("paper", "main", "main.tex").toString()).toBe("\\documentclass{article}\n");
    expect(Buffer.compare(srv.show("paper", "main", "fig/a.png"), Buffer.from(PNG))).toBe(0);
    expect(srv.log("paper")).toEqual(["Asha|First push from LATO"]);
    const again = await pushSnapshot(await openRemote(remoteFor(url)), [text("main.tex", "\\documentclass{article}\n"), { path: "fig/a.png", kind: "binary", bytes: PNG, mime: "image/png" }], {
      lastCommit: res.ok ? res.commit : null,
      author,
      message: "x",
    });
    expect(again).toMatchObject({ ok: true, nothing: true });
  });

  it("a wrong token is refused with a clear message", async () => {
    const url = srv.repo("locked");
    await expect(openRemote(remoteFor(url, "wrong"))).rejects.toSatisfy((e: unknown) => /refused the token/.test(gitError(e)));
  });

  it("won't push over someone else's commit; pull merges it, then push works", async () => {
    const url = srv.repo("shared");
    const first = await pushSnapshot(await openRemote(remoteFor(url)), [text("main.tex", "a\nb\nc\nd\ne\n"), text("refs.bib", "@misc{x}\n"), text("old.tex", "old\n")], {
      lastCommit: null,
      author,
      message: "start",
    });
    if (!first.ok) throw new Error(first.error);
    // Someone edits line 1 and deletes old.tex directly on the Git host; adds a README and a script.
    srv.commitAs("shared", { "main.tex": "A\nb\nc\nd\ne\n", "README.md": "# Paper\n", "tools/build.py": "print(1)\n", ".gitignore": "*.aux\n" }, "outside", ["old.tex"]);
    // Meanwhile in LATO, line 5 changed.
    const project = new Map<string, SnapFile>([
      ["main.tex", text("main.tex", "a\nb\nc\nd\nE\n")],
      ["refs.bib", text("refs.bib", "@misc{x}\n")],
      ["old.tex", text("old.tex", "old\n")],
    ]);
    const blocked = await pushSnapshot(await openRemote(remoteFor(url)), [...project.values()], { lastCommit: first.commit, author, message: "mine" });
    expect(blocked).toMatchObject({ ok: false, behind: true });

    const repo = await openRemote(remoteFor(url));
    const base = await readTree(repo, first.commit);
    const plan = planPull(base, await readTree(repo, repo.head!), project);
    expect(plan.merged).toEqual(["main.tex"]);
    expect(plan.write.find((f) => f.path === "main.tex")).toMatchObject({ text: "A\nb\nc\nd\nE\n" });
    expect(plan.write.map((f) => f.path).sort()).toEqual(["README.md", "main.tex"]);
    expect(plan.bin).toEqual(["old.tex"]);
    expect(plan.ignored.map((i) => i.path)).toEqual(["tools/build.py"]);
    expect(plan.conflicts).toEqual([]);

    // Apply the plan, push again on top of the pulled commit: the script and .gitignore survive.
    project.set("main.tex", text("main.tex", "A\nb\nc\nd\nE\n"));
    project.set("README.md", text("README.md", "# Paper\n"));
    project.delete("old.tex");
    const pushed = await pushSnapshot(repo, [...project.values()], { lastCommit: repo.head, author, message: "merged" });
    expect(pushed).toMatchObject({ ok: true, changed: 1 });
    expect(srv.show("shared", "main", "main.tex").toString()).toBe("A\nb\nc\nd\nE\n");
    expect(srv.show("shared", "main", "tools/build.py").toString()).toBe("print(1)\n");
    expect(srv.show("shared", "main", ".gitignore").toString()).toBe("*.aux\n");
  });

  it("when both sides change the same line, LATO keeps its text and saves Git's beside it", () => {
    const base = new Map([["ch.tex", enc("one\n")]]);
    const remote = new Map([["ch.tex", enc("theirs\n")]]);
    const project = new Map([["ch.tex", text("ch.tex", "mine\n")]]);
    const plan = planPull(base, remote, project);
    expect(plan.conflicts).toEqual([{ path: "ch.tex", copy: "ch.from-git.tex" }]);
    expect(plan.write).toEqual([text("ch.from-git.tex", "theirs\n")]);
  });

  it("first pull with no history: identical files are left alone, different ones are kept side by side", () => {
    const remote = new Map([["a.tex", enc("same\n")], ["b.tex", enc("git\n")], ["c.tex", enc("new\n")]]);
    const project = new Map([["a.tex", text("a.tex", "same\n")], ["b.tex", text("b.tex", "lato\n")]]);
    const plan = planPull(null, remote, project);
    expect(plan.write.map((f) => f.path)).toEqual(["b.from-git.tex", "c.tex"]);
    expect(plan.bin).toEqual([]);
  });

  it("files that aren't what their name says are not brought in", () => {
    const plan = planPull(null, new Map([["fig.png", enc("<svg/>")], ["x.tex", new Uint8Array([0xff, 0xfe, 0])]]), new Map());
    expect(plan.write).toEqual([]);
    expect(plan.ignored.map((i) => i.path)).toEqual(["fig.png", "x.tex"]);
  });
});
