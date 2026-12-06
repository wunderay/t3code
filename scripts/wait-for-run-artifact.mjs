#!/usr/bin/env node
// Waits for an artifact another job of this workflow run uploads partway through, and fails
// early once that job has ended without it. Usage: wait-for-run-artifact.mjs <artifact> <job>
const [artifact, job] = process.argv.slice(2);
const env = process.env;
const run = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
const get = async (url) => {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
};
const ready = async () => (await get(`${run}/artifacts?name=${artifact}`)).total_count > 0;
let missingSince;
for (;;) {
  try {
    if (await ready()) break;
    const { jobs } = await get(`${run}/attempts/${env.GITHUB_RUN_ATTEMPT}/jobs?per_page=100`);
    const producer = jobs.find((candidate) => candidate.name.endsWith(job));
    if (!producer) {
      // Both jobs start together, so a producer still missing after minutes was renamed or skipped.
      missingSince ??= Date.now();
      if (Date.now() - missingSince > 5 * 60_000) {
        console.log(`::error::No job named '${job}' in this run, so ${artifact} will not arrive.`);
        process.exit(1);
      }
    } else if (producer.conclusion) {
      // The upload may have landed between the two requests above.
      if (await ready()) break;
      console.log(`::error::${job} ended (${producer.conclusion}) without uploading ${artifact}.`);
      process.exit(1);
    }
  } catch (error) {
    console.log(`::warning::Could not read this run's artifacts or jobs: ${error.message}`);
  }
  console.log(`Waiting for ${artifact}...`);
  await new Promise((resolve) => setTimeout(resolve, 10_000));
}
console.log(`${artifact} is ready.`);
