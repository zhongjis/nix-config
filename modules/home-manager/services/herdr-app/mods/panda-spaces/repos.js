// One discovery per checkout group, one PR request per GitHub repo. Failed
// remotes/gh calls wait five minutes; remote machines never use local gh auth.
import { exec, shared, setShared } from "herdr";
import { checkouts, ciRollup, githubRepo } from "./tracking.js";

export class Repositories {
  constructor() {
    this.groups = {};
    this.prs = {};
    this.logins = {};
  }

  refresh(g, cx) {
    const group = this.groups[g.repo] ??= { worktrees: [], at: 0 };
    if (group.busy || Date.now() < group.at) return;
    group.busy = true;
    cx.spawn(async cx => {
      const [on, common] = JSON.parse(g.repo);
      group.at = Date.now() + 60000;
      const seen = () => JSON.stringify([group.worktrees, group.github, this.prs[group.github]?.list]), was = seen();
      try {
        // From the git common dir: it lasts as long as the repo, where a space's folder can be a removed worktree.
        const result = await exec("git", ["-c", "core.quotePath=false", "worktree", "list", "--porcelain"], { cwd: common, on });
        if (result.code !== 0) throw new Error("worktrees unavailable");
        group.worktrees = checkouts(result.stdout);
        if (on) return;
        const cwd = group.worktrees[0]?.folder ?? common;
        if (!group.github) {
          const remote = await exec("git", ["remote", "get-url", "origin"], { cwd });
          group.github = remote.code === 0 ? githubRepo(remote.stdout) : null;
        }
        if (!group.github) { group.at = Date.now() + 300000; return; }
        const cache = this.prs[group.github] ??= { at: 0, list: [] };
        if (cache.busy || Date.now() < cache.at) return;
        cache.busy = true;
        try {
          cache.at = Date.now() + 60000;
          // Every open PR; the viewer's login per host marks which are theirs.
          const host = group.github.split("/").length === 3 ? group.github.split("/")[0] : "github.com";
          if (!this.logins[host]) {
            const who = await exec("gh", ["api", "user", "--hostname", host, "--jq", ".login"], { cwd });
            if (who.code === 0) this.logins[host] = who.stdout.trim();
          }
          const me = this.logins[host];
          const r = await exec("gh", ["pr", "list", "-R", group.github, "--state", "open", "--limit", "200", "--json", "number,headRefName,baseRefName,title,url,statusCheckRollup,reviewDecision,author,updatedAt"], { cwd });
          if (r.code !== 0) throw new Error("PRs unavailable");
          // `common`: the checkout group's git common dir, which panda-subagents matches a worker's checkout against.
          cache.list = JSON.parse(r.stdout).map(p => ({ number: p.number, branch: p.headRefName, base: p.baseRefName, title: p.title, url: p.url, ci: ciRollup(p.statusCheckRollup), review: p.reviewDecision, author: p.author?.login ?? null, mine: Boolean(me) && p.author?.login === me, bot: Boolean(p.author?.is_bot), updatedAt: p.updatedAt, folder: group.worktrees.find(w => w.branch === p.headRefName)?.folder ?? cwd, common }));
          const value = Object.fromEntries(Object.entries(this.prs).map(([repo, data]) => [repo, data.list]));
          if (JSON.stringify(value) !== JSON.stringify(shared("panda-spaces.prs"))) setShared("panda-spaces.prs", value);
        } catch { cache.at = Date.now() + 300000; }
        finally { cache.busy = false; }
      } catch { group.at = Date.now() + 300000; }
      finally { group.busy = false; if (seen() !== was) cx.notify(); }
    });
  }

  pr(g) {
    const repo = this.groups[g?.repo]?.github;
    const list = (this.prs[repo]?.list ?? []).filter(p => p.branch === g.branch);
    const pr = list.find(p => p.mine) ?? list[0];
    return pr ? { ...pr, repo } : null;
  }
}
