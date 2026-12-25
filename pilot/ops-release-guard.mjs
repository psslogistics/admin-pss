import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// These are exactly the paths that trigger the Worker release workflow.
// Use the entire worker tree, not a file list that can be silently truncated.
export const releasePaths = Object.freeze([
  "worker",
  "lib/auth/workspace-host-policy.ts",
  "package-lock.json",
  "package.json",
  ".github/workflows/deploy-worker.yml",
]);
const validSha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const validRepo = (value) => typeof value === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);

export function fingerprint(tree) {
  if (tree?.truncated !== false || !Array.isArray(tree.tree)) {
    throw new Error("Git tree response incomplete; release verification denied");
  }
  return releasePaths.map(path => {
    const items = tree.tree.filter(entry => entry?.path === path);
    const expectedType = path === "worker" ? "tree" : "blob";
    if (items.length !== 1 || items[0].type !== expectedType || !validSha(items[0].sha)) {
      throw new Error("Release path identity incomplete; release verification denied");
    }
    return items[0].sha;
  }).join(":");
}

export async function releaseGuard({ repository, releaseSha, token, fetchImpl = fetch }) {
  if (!validRepo(repository) || !validSha(releaseSha) || typeof token !== "string" || !token.trim()) {
    throw new Error("Release verification requires CI repository, exact commit and token");
  }
  const origin = "https://api.github.com";
  async function read(path) {
    const response = await fetchImpl(`${origin}/repos/${repository}/${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("GitHub read failed; release verification denied");
    return await response.json();
  }
  const ref = await read("git/ref/heads/master");
  const head = ref?.object?.sha;
  if (ref?.ref !== "refs/heads/master" || ref?.object?.type !== "commit" || !validSha(head)) {
    throw new Error("Branch identity could not be confirmed");
  }
  if (head === releaseSha) return { eligible: true, reason: "exact_head" };

  // A newer frontend-only commit must not suppress an outstanding Worker deployment.
  // Verify the Git object identity of every deployment-trigger path rather than
  // trusting the size-limited list of changed files from the compare endpoint.
  async function getFingerprint(commit) {
    const object = await read(`git/commits/${commit}`);
    if (object?.sha !== commit || !validSha(object?.tree?.sha)) {
      throw new Error("Commit identity could not be confirmed");
    }
    const tree = await read(`git/trees/${object.tree.sha}?recursive=1`);
    if (tree?.sha !== object.tree.sha) throw new Error("Tree identity could not be confirmed");
    return fingerprint(tree);
  }
  const [release, latest] = await Promise.all([getFingerprint(releaseSha), getFingerprint(head)]);
  // Check the ref again after the comparison window; never accept stale evidence.
  const confirmed = await read("git/ref/heads/master");
  if (confirmed?.ref !== "refs/heads/master" || confirmed?.object?.type !== "commit" || confirmed?.object?.sha !== head) {
    throw new Error("Master changed during release verification; rerun the latest applicable workflow");
  }
  return release === latest
    ? { eligible: true, reason: "equivalent_worker_paths" }
    : { eligible: false, reason: "superseded_worker_paths" };
}

async function main() {
  try {
    if (process.env.GITHUB_REF !== "refs/heads/master" || !process.env.GITHUB_OUTPUT) {
      throw new Error("Release verification must run in a master CI workflow");
    }
    const result = await releaseGuard({
      repository: process.env.GITHUB_REPOSITORY,
      releaseSha: process.env.GITHUB_SHA,
      token: process.env.GITHUB_TOKEN,
    });
    appendFileSync(process.env.GITHUB_OUTPUT, `eligible=${result.eligible}\n`);
    console.log(`Release guard: ${result.reason}`);
    // Once any database step may have occurred, a superseded deployment needs
    // explicit operator attention rather than a green skipped release.
    if (!result.eligible && process.argv.includes("--after-remote-step")) process.exitCode = 1;
  } catch {
    console.error("Release identity could not be verified. No automatic rollback. Review workflow and latest master.");
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
