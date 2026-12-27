/**
 * Runs the changeover to groups. See changeover.ts for what it does.
 *
 * Not a Cloud Function, for the reason `prune.ts` is not. It has to run before
 * the version that reads groups is deployed: until it has, that version finds
 * nobody in any group, and only admins could work anything.
 *
 *     gcloud auth application-default login
 *     GOOGLE_CLOUD_PROJECT=tally-76406 npm run groups:changeover
 *     GOOGLE_CLOUD_PROJECT=tally-76406 npm run groups:changeover -- --apply
 *
 * Without `--apply` it only reports, which is the mode to use first.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { changeOver } from './changeover.js';
import { asFirestoreLike } from './firestore.js';

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  initializeApp();
  const plan = await changeOver(asFirestoreLike(getFirestore()), { apply, now: new Date() });

  console.log(apply ? 'Changed over.' : 'This is what would change. Nothing was written.');
  console.log(`  Church-wide leaders: ${plan.leaders.length}`);
  console.log(`  Into Volunteers: ${plan.volunteers.length}`);
  console.log(`  Gatherings Volunteers goes on: ${plan.open.length}`);
  console.log(`  Gatherings that keep their own people: ${plan.limited.length}`);
  console.log(`  Unused invitations carried over: ${plan.invitations.length}`);
  console.log(`  Core members newly on a limited gathering: ${plan.gains.length}`);
  for (const { uid, chain } of plan.gains) console.log(`    - ${uid} on ${chain}`);
  if (!apply) console.log('\nRe-run with --apply to do it.');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
