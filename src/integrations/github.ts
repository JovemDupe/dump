// GitHub stats poller: fetches /user (repo counts) and paginates /user/repos to sum stars,
// then pulls the contribution calendar through Rust (GraphQL).

import { Bridge } from "../core/bridge";
import { State } from "../core/state";
import { readActivity, sampleActivity } from "../core/github";

const GITHUB_INTERVAL_MS = 5 * 60_000;
const FIRST_POLL_DELAY_MS = 7_000;
const MAX_PAGES = 50;

export class GitHubPoller {
  private timer: number | null = null;
  private firstTimer: number | null = null;
  private running = false;

  start() {
    if (this.running) return;
    this.running = true;
    this.firstTimer = window.setTimeout(() => this.poll(), FIRST_POLL_DELAY_MS);
    this.timer = window.setInterval(() => this.poll(), GITHUB_INTERVAL_MS);
  }

  stop() {
    this.running = false;
    if (this.timer != null) { window.clearInterval(this.timer); this.timer = null; }
    if (this.firstTimer != null) { window.clearTimeout(this.firstTimer); this.firstTimer = null; }
  }

  private async poll() {
    if (State.demoPaused) return;
    if (!State.activeIntegrations.includes("integration_github")) return;
    const token = await Bridge.getSecret("github-token");
    if (!token) return;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    try {
      const userRes = await fetch("https://api.github.com/user", { headers });
      if (!userRes.ok) {
        State.githubError = `HTTP ${userRes.status}`;
        State.notify();
        return;
      }
      const user = (await userRes.json()) as Record<string, unknown>;
      const publicRepos = Number(user.public_repos ?? 0);
      const privateRepos = Number(user.owned_private_repos ?? user.total_private_repos ?? 0);
      const totalRepos = publicRepos + privateRepos;

      let stars = 0;
      const maxPages = totalRepos > 0 ? Math.min(MAX_PAGES, Math.ceil(totalRepos / 100)) : 1;
      for (let page = 1; page <= maxPages; page++) {
        const url = `https://api.github.com/user/repos?per_page=100&affiliation=owner&sort=pushed&page=${page}`;
        const res = await fetch(url, { headers });
        if (!res.ok) break;
        const list = (await res.json()) as Array<Record<string, unknown>>;
        if (!Array.isArray(list)) break;
        for (const r of list) stars += Number(r.stargazers_count ?? 0);
        if (list.length < 100) break;
      }

      State.githubStats = { totalRepos, totalStars: stars };
      State.githubLoaded = true;
      State.githubError = null;

      // Contribution calendar: GraphQL through Rust (api.github.com/graphql has no CORS).
      const raw = await Bridge.githubActivity();
      const activity = readActivity(raw);
      if (activity) {
        State.githubActivity = activity;
        const login = (raw as Record<string, unknown>).login;
        if (typeof login === "string") State.githubLogin = login;
      } else if (!Bridge.available) {
        State.githubActivity = sampleActivity();
      }
      State.notify();
    } catch (err) {
      State.githubError = String(err);
      State.notify();
    }
  }
}

export const githubPoller = new GitHubPoller();
