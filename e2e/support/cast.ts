/**
 * The people in `e2e/cujs.spec.ts`: one for every role in every place.
 *
 * Two events are on today, and the pair is what makes a role in one place
 * visible as a role in *that* place. **Nursery** (the `sunday-school` chain)
 * has the Nursery team on it. **Friday Fellowship** has Volunteers. So
 * everybody below but the Church-wide three is on one and locked out of the
 * other.
 *
 * Everybody is put where they are through `setMembership`, as Dana, rather than
 * by writing `memberOf`: it is the only thing that writes one in the app.
 */
import { E2E } from '../../playwright.config';
import { TEAM } from './auth';
import {
  callFunction,
  deleteDocument,
  patchDocument,
  readCollection,
  writeDocument,
} from './emulator';

export type PlaceRole = 'viewer' | 'counselor' | 'core';

export const CHURCH_WIDE = 'church-wide';
export const NURSERY_TEAM = 'nursery-team';
export const VOLUNTEERS = 'volunteers';
export const NURSERY_CHAIN = 'sunday-school';
export const FRIDAY_CHAIN = 'friday-fellowship';
export const BY_NAME = `event:${NURSERY_CHAIN}`;

interface Person {
  name: string;
  email: string;
  at: Partial<Record<string, PlaceRole>>;
}

const person = (name: string, at: Person['at'] = {}): Person => ({
  name,
  email: `${name.toLowerCase().replace(' ', '.')}@example.org`,
  at,
});

export const CAST = {
  dana: { name: 'Dana Ruiz', email: TEAM.admin, at: {} } as Person,
  miriam: { name: 'Miriam Achebe', email: TEAM.core, at: { [CHURCH_WIDE]: 'core' } } as Person,
  ruth: person('Ruth Lindqvist', { [CHURCH_WIDE]: 'counselor' }),
  ken: person('Ken Abara', { [CHURCH_WIDE]: 'viewer' }),
  nadia: person('Nadia Farouk', { [NURSERY_TEAM]: 'core' }),
  noah: person('Noah Park', { [NURSERY_TEAM]: 'counselor' }),
  vera: person('Vera Santos', { [NURSERY_TEAM]: 'viewer' }),
  lena: person('Lena Brooks', { [BY_NAME]: 'core' }),
  omar: person('Omar Haddad', { [BY_NAME]: 'counselor' }),
  bea: person('Bea Collins', { [BY_NAME]: 'viewer' }),
  sam: {
    name: 'Sam Whitfield',
    email: TEAM.counselor,
    at: { [VOLUNTEERS]: 'counselor' },
  } as Person,
  /** Signed in, and in nothing. */
  tess: person('Tess Moran'),
} satisfies Record<string, Person>;

export type CastName = keyof typeof CAST;

const uids = new Map<CastName, string>();

export function uidOfCast(who: CastName): string {
  const uid = uids.get(who);
  if (!uid) throw new Error(`${who} has not been set up; call setUpCast() first.`);
  return uid;
}

const as = (who: CastName) => ({ uid: uidOfCast(who), email: CAST[who].email });

const emailKey = (email: string) => email.replaceAll('.', ',');

/** Signs somebody in without a browser, so their profile exists. */
async function provision(who: CastName): Promise<void> {
  const { name, email } = CAST[who];
  if (who !== 'dana' && who !== 'miriam' && who !== 'sam') {
    await writeDocument(`invitations/${emailKey(email)}`, {
      email,
      role: 'counselor',
      groups: [],
      gatherings: [],
      invitedBy: uidOfCast('miriam'),
      invitedAt: new Date(),
    });
  }
  const response = await fetch(
    `http://127.0.0.1:${E2E.auth}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        postBody: `providerId=google.com&id_token=${encodeURIComponent(
          JSON.stringify({ sub: `google-${email}`, email, email_verified: true, name }),
        )}`,
        requestUri: 'http://localhost',
        returnSecureToken: true,
        returnIdpCredential: true,
      }),
    },
  );
  if (!response.ok) throw new Error(`Could not sign ${name} in: ${await response.text()}`);
  const { localId } = (await response.json()) as { localId: string };
  uids.set(who, localId);
  await callFunction('provisionAccess', {}, { uid: localId, email });
  await patchDocument(`users/${localId}`, { displayName: name });
}

/** Everybody signed in once, so that they are on the team and can be put in places. */
export async function setUpCast(): Promise<void> {
  // These two first: they are who invited the others.
  await provision('dana');
  await provision('miriam');
  for (const who of Object.keys(CAST) as CastName[]) {
    if (who !== 'dana' && who !== 'miriam') await provision(who);
  }
}

/** Puts somebody somewhere, or takes them out of it for null. */
export async function put(
  who: CastName,
  place: string,
  role: PlaceRole | null,
  by: CastName = 'dana',
): Promise<void> {
  await callFunction('setMembership', { uid: uidOfCast(who), place, role }, as(by));
}

export async function putGroupsOn(chain: string, groups: string[]): Promise<void> {
  await writeDocument(`eventAccess/${chain}`, {
    chainKey: chain,
    groups,
    updatedAt: new Date(),
    updatedBy: uidOfCast('dana'),
  });
}

/** Everybody and everything back to how the file comment has them. */
export async function resetCast(): Promise<void> {
  await putGroupsOn(NURSERY_CHAIN, [NURSERY_TEAM]);
  await putGroupsOn(FRIDAY_CHAIN, [VOLUNTEERS]);
  for (const request of await readCollection('accessRequests')) {
    await deleteDocument(`accessRequests/${request.id}`);
  }
  const profiles = new Map((await readCollection('users')).map(({ id, data }) => [id, data]));
  for (const who of Object.keys(CAST) as CastName[]) {
    const profile = profiles.get(uidOfCast(who));
    if (profile?.active !== true) await patchDocument(`users/${uidOfCast(who)}`, { active: true });
    const held = (profile?.memberOf ?? {}) as Partial<Record<PlaceRole, string[]>>;
    const now = new Map(
      (['viewer', 'counselor', 'core'] as const).flatMap((role) =>
        (held[role] ?? []).map((place) => [place, role] as const),
      ),
    );
    const { at } = CAST[who];
    for (const place of now.keys()) if (!at[place]) await put(who, place, null);
    for (const [place, role] of Object.entries(at)) {
      if (role && now.get(place) !== role) await put(who, place, role);
    }
  }
}

/** Leaves the seeded church as the other specs expect to find it. */
export async function putChurchBack(): Promise<void> {
  await resetCast();
  await putGroupsOn(NURSERY_CHAIN, [VOLUNTEERS, NURSERY_TEAM]);
  for (const who of Object.keys(CAST) as CastName[]) {
    if (who === 'dana' || who === 'miriam' || who === 'sam') continue;
    await deleteDocument(`users/${uidOfCast(who)}`);
    await deleteDocument(`invitations/${emailKey(CAST[who].email)}`);
  }
}

/** The two events on today, by id. */
export async function todaysEvents(): Promise<{ nursery: string; friday: string }> {
  const events = await readCollection('events');
  const now = new Date().toISOString();
  const open = (title: string) => {
    const found = events.find(
      ({ data }) =>
        data.title === title &&
        String(data.checkInOpensAt) <= now &&
        String(data.checkInClosesAt) >= now,
    );
    if (!found) throw new Error(`No ${title} is open right now; see scripts/seed.ts.`);
    return found.id;
  };
  return { nursery: open('Nursery'), friday: open('Friday Fellowship') };
}
