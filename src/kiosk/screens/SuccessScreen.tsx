/**
 * The green tick. Painted optimistically — before the network — and dismissed
 * automatically after a few seconds, back to an empty search screen: the next
 * family in the queue starts from the same blank glass every time, and nobody
 * is left looking at the previous family's name.
 *
 * A pickup gets its own wording and a neutral mark rather than the green tick.
 * "Welcome!" is precisely wrong for somebody leaving, and the two screens have
 * to be distinguishable at a glance by a parent who is not reading carefully.
 *
 * A family confirmed together is one tick with every first name on it, not a
 * tick each. The names are what the parent checks against the children beside
 * them, and a sequence of screens is a sequence nobody watches to the end.
 */
import { useEffect, useRef } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { useTap } from '../components/tapGuard';
import type { KioskIntent } from '../KioskApp';
import type { KioskStudent } from '../search';

const AUTO_RETURN_MS = 4000;

/**
 * "Ada", "Ada and Marcus", "Ada, Marcus and Grace".
 *
 * `Intl.ListFormat` rather than a join, because Chinese separates a list with
 * 、 and joins the last with 和 — neither of which a comma-and-"and" can reach.
 */
function joinNames(locale: string, names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
}

export function SuccessScreen({
  students,
  intent,
  room = null,
  onDone,
}: {
  /** Everyone the one confirm covered — never empty. */
  students: readonly KioskStudent[];
  intent: KioskIntent;
  /**
   * Where the children just checked in are going, or null when the gathering
   * names no room.
   *
   * Only on an arrival. A pickup is a family leaving the building, and naming
   * the room they have just collected from would be directions to where they
   * have been.
   */
  room?: string | null;
  onDone: () => void;
}) {
  const t = useTranslations('Confirm');
  const tDoor = useTranslations('Door');
  const locale = useLocale();
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const tap = useTap();

  useEffect(() => {
    const timer = setTimeout(() => doneRef.current(), AUTO_RETURN_MS);
    return () => clearTimeout(timer);
  }, []);

  const checkedOut = intent === 'check-out';
  const many = students.length > 1;
  const names = joinNames(locale, students.map((student) => student.firstName));

  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-8 p-8 text-center"
      /* The whole screen is the dismiss, so it is also the whole screen that a
         hand can brush on its way past — which is the one place on the kiosk
         where waiting for the lift is worth naming twice. */
      {...tap(() => doneRef.current())}
    >
      <div
        className={`flex h-36 w-36 shrink-0 items-center justify-center rounded-full text-8xl text-white ${
          checkedOut ? 'bg-brand-600' : 'bg-present-600'
        }`}
      >
        {checkedOut ? (
          <svg
            aria-hidden="true"
            width="72"
            height="72"
            viewBox="0 -960 960 960"
            fill="currentColor"
            className="h-20 w-20 text-white"
          >
            <path d="m430-500 283-283q12-12 28-12t28 12q12 12 12 28t-12 28L487-444l-57-56Zm99 99 254-255q12-12 28.5-12t28.5 12q12 12 12 28.5T840-599L586-345l-57-56ZM211-211q-91-91-91-219t91-219l120-120 59 59q7 7 12 14.5t10 15.5l148-149q12-12 28.5-12t28.5 12q12 12 12 28.5T617-772L444-599l-85 84 19 19q46 46 44 110t-49 111l-57-56q23-23 25.5-54.5T321-440l-47-46q-12-12-12-28.5t12-28.5l57-56q12-12 12-28.5T331-656l-64 64q-68 68-68 162.5T267-267q68 68 163 68t163-68l239-240q12-12 28.5-12t28.5 12q12 12 12 28.5T889-450L649-211q-91 91-219 91t-219-91Zm219-219ZM680-39v-81q66 0 113-47t47-113h81q0 100-70.5 170.5T680-39ZM39-680q0-100 70.5-170.5T280-921v81q-66 0-113 47t-47 113H39Z" />
          </svg>
        ) : (
          '✓'
        )}
      </div>
      <div>
        {/* Three names need to fit; one still gets the whole 5xl to itself. */}
        <div className={`font-bold text-ink-50 ${many ? 'text-4xl' : 'text-5xl'}`}>{names}</div>
        <div className="pt-3 text-2xl text-ink-300">
          {checkedOut
            ? t('checkedOutTick', { count: students.length })
            : intent === 'done'
              ? t('alreadyTick', { count: students.length })
              : t('checkedInTick', { count: students.length })}
        </div>
      </div>
      {/* The last thing the glass says before it clears, and on a morning with
          two programmes running the only thing on it a parent can act on. The
          sticker in their hand says the same, which is the half that survives
          the four seconds this screen lasts. */}
      {room && !checkedOut && (
        <div className="text-3xl font-semibold text-ink-100">{room}</div>
      )}
      <div className="text-lg text-ink-500">{tDoor('tapToCarryOn')}</div>
    </div>
  );
}
