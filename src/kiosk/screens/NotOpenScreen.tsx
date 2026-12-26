/**
 * The one thing the kiosk refuses outright — and, at the foot of this file, the
 * one thing it cannot do without the internet.
 *
 * Everywhere else this app fails towards writing something down: an offline
 * check-in waits on the tablet, a closed window still records, a refusal leaves
 * the row green because the child is standing there whatever the database
 * thinks. This screen is the exception, and it is the exception because the
 * mistake it catches is not recoverable by being generous — attendance written
 * against a gathering that has not happened is wrong on a register somebody
 * will trust next week, and nothing on the front door would ever have shown it.
 *
 * Shaped like SuccessScreen deliberately: same geometry, same tap-anywhere
 * dismissal, same auto-return to blank glass. A parent who gets here has done
 * nothing wrong and is about to hand the tablet to the next family, so the
 * screen must clear itself exactly as a tick would. What differs is the mark
 * and the colour — a neutral clock rather than the green tick, because the one
 * thing a parent must not take away from this is that they are checked in.
 *
 * The date is on it, and that is the half aimed at staff rather than at the
 * family: a lobby screen set one row off shows plausible clock times all
 * evening, and "opens Wednesday, Aug 19" is the sentence that gets a volunteer
 * to the chooser.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { useTap } from '../components/tapGuard';

const AUTO_RETURN_MS = 6000;

const CLOCK_PATH =
  'm612-292 56-56-148-148v-184h-80v216l172 172ZM480-80q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-400Zm0 320q133 0 226.5-93.5T800-480q0-133-93.5-226.5T480-800q-133 0-226.5 93.5T160-480q0 133 93.5 226.5T480-160Z';

const WAVING_HAND_PATH =
  'm430-500 283-283q12-12 28-12t28 12q12 12 12 28t-12 28L487-444l-57-56Zm99 99 254-255q12-12 28.5-12t28.5 12q12 12 12 28.5T840-599L586-345l-57-56ZM211-211q-91-91-91-219t91-219l120-120 59 59q7 7 12 14.5t10 15.5l148-149q12-12 28.5-12t28.5 12q12 12 12 28.5T617-772L444-599l-85 84 19 19q46 46 44 110t-49 111l-57-56q23-23 25.5-54.5T321-440l-47-46q-12-12-12-28.5t12-28.5l57-56q12-12 12-28.5T331-656l-64 64q-68 68-68 162.5T267-267q68 68 163 68t163-68l239-240q12-12 28.5-12t28.5 12q12 12 12 28.5T889-450L649-211q-91 91-219 91t-219-91Zm219-219ZM680-39v-81q66 0 113-47t47-113h81q0 100-70.5 170.5T680-39ZM39-680q0-100 70.5-170.5T280-921v81q-66 0-113 47t-47 113H39Z';

function NoticeGlyph({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 -960 960 960"
      fill="currentColor"
      className="size-[72px] text-ink-100"
    >
      <path d={d} />
    </svg>
  );
}

/**
 * The shape both refusals share: a neutral mark, what happened, what to do,
 * and the glass handing itself back — tap anywhere, or wait.
 */
function DoorNotice({
  mark,
  title,
  lines,
  onDone,
}: {
  mark: ReactNode;
  title: string;
  /** The first line is the answer; the second, when there is one, the aside. */
  lines: readonly string[];
  onDone: () => void;
}) {
  const t = useTranslations('Door');
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const tap = useTap();

  /*
   * Longer than the tick's four seconds. A green tick is confirming something
   * the parent already believes and needs only to glance at; this is telling
   * them something they did not expect and will read twice.
   */
  useEffect(() => {
    const timer = setTimeout(() => doneRef.current(), AUTO_RETURN_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-8 p-8 text-center"
      {...tap(() => doneRef.current())}
    >
      <div className="flex h-36 w-36 shrink-0 items-center justify-center rounded-full bg-ink-700 text-8xl">
        {mark}
      </div>
      <div>
        <div className="text-4xl font-bold text-ink-50">{title}</div>
        {lines[0] && <div className="pt-3 text-2xl text-ink-300">{lines[0]}</div>}
        {lines[1] && <div className="pt-3 text-xl text-ink-500">{lines[1]}</div>}
      </div>
      <div className="text-lg text-ink-500">{t('tapToCarryOn')}</div>
    </div>
  );
}

export function NotOpenScreen({ opensAt, onDone }: { opensAt: string; onDone: () => void }) {
  const t = useTranslations('Door');
  return (
    <DoorNotice
      mark={<NoticeGlyph d={CLOCK_PATH} />}
      title={t('notOpenTitle')}
      lines={[t('notOpenWhen', { when: opensAt }), t('notThisGathering')]}
      onDone={onDone}
    />
  );
}

/**
 * *First time here?* on a kiosk that cannot reach Tally.
 *
 * A registration is one call to the server — it cannot wait on the tablet the
 * way a check-in can, because the family's number may live only inside that
 * call and a kiosk may not write a student itself — so the wizard would ask a
 * parent six screens of questions and then fail, or print name tags for a
 * family that was never saved. This says so before the first question instead:
 * a leader adds them on a phone (docs/kiosk-offline-recovery.md §8).
 */
export function SeeALeaderScreen({ onDone }: { onDone: () => void }) {
  const t = useTranslations('Door');
  return (
    <DoorNotice
      mark={<NoticeGlyph d={WAVING_HAND_PATH} />}
      title={t('leaderTitle')}
      lines={[t('leaderWhy')]}
      onDone={onDone}
    />
  );
}
