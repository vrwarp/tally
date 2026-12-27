/**
 * Decides whether a merge needs the backend deployed, or only the website.
 *
 * It compares this version with the one the backend was last deployed from, not
 * with the merge before: if a backend deploy failed, or was passed over for a
 * newer merge, the next merge still carries its changes out.
 *
 * GitHub already keeps that record. The deploy job runs in the `production`
 * environment, so every run of it is a deployment with a commit and an outcome.
 * The newest one is the only one that counts: if it did not succeed, some of it
 * may be out, and no earlier version describes what is running.
 *
 * Whenever it cannot tell, the answer is to deploy.
 *
 * Plain Node with no dependencies, so the job can run it without an install.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SHARED_FILES } from './sync-functions-shared.mjs';

/** Everything the backend is made from. A trailing slash is a whole folder. */
export const BACKEND_PATHS = [
  'functions/',
  'firestore.rules',
  'firestore.indexes.json',
  'firebase.json',
  '.firebaserc',
  // Copied into the functions as they are built.
  'scripts/sync-functions-shared.mjs',
  ...SHARED_FILES.map((name) => `src/lib/${name}`),
];

export function backendFiles(changed) {
  return changed.filter((file) =>
    BACKEND_PATHS.some((path) => (path.endsWith('/') ? file.startsWith(path) : file === path)),
  );
}

/**
 * @param deployment the newest backend deploy, `{ sha, state }`, or null
 * @param changedSince the files that differ between that commit and this one
 */
export function decide(deployment, changedSince) {
  if (!deployment) return { deploy: true, why: 'There is no record of a backend deploy.' };
  const version = deployment.sha.slice(0, 7);
  if (deployment.state !== 'success') {
    return { deploy: true, why: `The last backend deploy, of ${version}, did not succeed.` };
  }
  const files = backendFiles(changedSince(deployment.sha));
  return files.length > 0
    ? { deploy: true, why: `Changed since the backend was deployed from ${version}: ${files.join(', ')}` }
    : { deploy: false, why: `Nothing in the backend has changed since it was deployed from ${version}.` };
}

async function github(path) {
  const response = await fetch(
    `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/${path}`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      },
    },
  );
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
  return response.json();
}

async function newestDeployment() {
  const [newest] = await github('deployments?environment=production&per_page=1');
  if (!newest) return null;
  const [latest] = await github(`deployments/${newest.id}/statuses?per_page=1`);
  return { sha: newest.sha, state: latest?.state };
}

function changedSince(sha) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  git('fetch', '--quiet', '--depth=1', 'origin', sha);
  // Without renames, so a file moved out of the backend is still listed there.
  return git('diff', '--name-only', '--no-renames', '-z', sha, 'HEAD').split('\0').filter(Boolean);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let answer;
  try {
    answer = decide(await newestDeployment(), changedSince);
  } catch (error) {
    answer = { deploy: true, why: `Could not tell what is deployed: ${error.message}` };
  }
  console.log(`${answer.deploy ? 'Deploying the backend.' : 'Website only.'} ${answer.why}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `backend=${answer.deploy}\n`);
  }
}
