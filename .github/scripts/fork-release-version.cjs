// The next stable version of a fork published from Avalon: upstream's desktop
// patch times 100 plus a counter, so upstream 0.1.10 ships as 0.1.1000,
// 0.1.1001, ... and 0.1.11 as 0.1.1100 (the owner's scheme, 2026-11-20). The
// version says which upstream release it carries, and always rises.
const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/**
 * @param {string} upstreamVersion apps/desktop/package.json's version, x.y.z
 * @param {ReadonlyArray<{ name: string, commit: { sha: string } }>} tags the repository's tags
 * @param {string} sha the commit to release
 * @returns {string | null} the version, or null when `sha` is already released
 */
function nextForkVersion(upstreamVersion, tags, sha) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(upstreamVersion);
  if (!match) throw new Error(`Unsupported upstream version: ${upstreamVersion}`);
  const [x, y, z] = match.slice(1).map(Number);
  const base = z * 100;
  let next = base;
  for (const tag of tags) {
    const t = STABLE_TAG.exec(tag.name);
    if (!t) continue;
    if (tag.commit.sha === sha) return null;
    const [tx, ty, tz] = t.slice(1).map(Number);
    if (tx === x && ty === y && tz >= base && tz < base + 100) next = Math.max(next, tz + 1);
  }
  if (next >= base + 100) throw new Error(`No fork version left for upstream ${upstreamVersion}`);
  return `${x}.${y}.${next}`;
}

/**
 * Whether fork-release.yml releases `sha`, and as which version. CI runs per commit in parallel
 * and can be re-run, so a success may arrive for a commit main has moved past; releasing it then
 * would ship older code under the newest version.
 * @returns {{ version: string } | { skip: string }}
 */
function forkRelease({ upstreamVersion, tags, sha, mainTip }) {
  if (sha !== mainTip) return { skip: `${sha} is no longer the tip of main (${mainTip}).` };
  const version = nextForkVersion(upstreamVersion, tags, sha);
  return version ? { version } : { skip: `${sha} is already released.` };
}

/**
 * The Android versionCode of fork version x.y.z: it must rise for a phone to update, and stay
 * below Android's limit of 2100000000.
 * @returns {number}
 */
function androidVersionCode(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`Unsupported fork version: ${version}`);
  const [x, y, z] = match.slice(1).map(Number);
  if (x > 20 || y > 999 || z > 99999) throw new Error(`No Android versionCode for ${version}`);
  return Math.max(1, x * 100000000 + y * 100000 + z);
}

// A newer version may be the owner's own hand-started release; only older ones are superseded.
const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] < y[i];
};

const RELEASE_RUN = /^Release v(\d+\.\d+\.\d+)$/;
const APK_RUN = /^Fork Android APK v(\d+\.\d+\.\d+)$/;

/**
 * Cancels older unfinished release.yml runs whose publish job ended unpublished (they hold the
 * stable queue), then their APK runs. One that may still publish is left: a check would race it.
 * @returns {Promise<{ cancelled: number[], failed: number[] }>} run ids
 */
async function cancelSupersededRuns({ github, owner, repo, version }) {
  const unfinished = async (workflow_id, title) => {
    const { data } = await github.rest.actions.listWorkflowRuns({
      owner,
      repo,
      workflow_id,
      event: "workflow_dispatch",
      per_page: 100,
    });
    return data.workflow_runs.flatMap((run) => {
      const v = title.exec(run.display_title)?.[1];
      return run.status !== "completed" && v && older(v, version)
        ? [{ id: run.id, version: v }]
        : [];
    });
  };
  const cancelled = [];
  const failed = [];
  // One run that ended meanwhile (409) must not keep the rest running.
  const cancel = (run_id) =>
    github.rest.actions.cancelWorkflowRun({ owner, repo, run_id }).then(
      () => (cancelled.push(run_id), true),
      () => (failed.push(run_id), false),
    );
  const versions = new Set();
  for (const run of await unfinished("release.yml", RELEASE_RUN)) {
    const { data } = await github.rest.actions.listJobsForWorkflowRun({
      owner,
      repo,
      run_id: run.id,
      per_page: 100,
    });
    const publish = data.jobs.find((job) => job.name === "Publish GitHub Release");
    const wontPublish = publish?.status === "completed" && publish.conclusion !== "success";
    if (wontPublish && (await cancel(run.id))) versions.add(run.version);
  }
  for (const run of await unfinished("fork-android-apk.yml", APK_RUN)) {
    if (versions.has(run.version)) await cancel(run.id);
  }
  return { cancelled, failed };
}

module.exports = { androidVersionCode, cancelSupersededRuns, forkRelease, nextForkVersion };
