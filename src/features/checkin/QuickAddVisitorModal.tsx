/**
 * Journey 3: a student nobody has ever seen walks in.
 *
 * Three fields, one button, done. That is still the whole of the fast path, and
 * the ordering below is deliberate: nothing about an adult is on screen until
 * somebody asks for it, because a door volunteer with six people behind them is
 * answering "who is this?" and nothing else.
 *
 * ## Why there is a fourth thing at all
 *
 * Because the counselor is very often standing next to the adult who brought
 * the child, and until now the only thing Tally could do with "I'm Dara's mum,
 * it's 555-0134" was nothing. The number went on the back of a hand and the
 * profile sat in the incomplete list until somebody rang round on Tuesday —
 * which is the list this app exists to shorten. Asking *once*, optionally,
 * behind a disclosure, costs the queue nothing and is the difference between a
 * reachable family and a follow-up call nobody makes.
 *
 * What it is not is a decision. Tally holds no contact details on a student —
 * `noMirroredPersonalData` in `firestore.rules` forbids it, permanently — so
 * what is typed here goes onto a review record and a core-team member decides
 * which David Kim it is on a Tuesday, on the Review screen, with the church's
 * database in front of them. See functions/src/kiosk/visitorParent.ts.
 *
 * Everything else about this person — allergies, an email, a second adult — is
 * still the core team's problem later, and the incomplete profile is still the
 * handoff signal.
 *
 * ## Gender and birthday
 *
 * Both optional, both on one row under the grade, and both left blank by
 * default: a counselor who does not know skips them and nothing is invented.
 * Gender is stored on the visitor's document like the grade. The birthday is
 * only staged there — the push hands it to the backend and removes it, because
 * Tally keeps no dates of birth (docs/minors-data.md).
 */
import { useId, useState, type FormEvent } from 'react';
import { BirthdayField } from '@/features/students/BirthdayField';
import { useBirthdayStrings } from '@/hooks/useBirthdayStrings';
import { BLANK_BIRTHDAY_FIELD, readBirthdayField } from '@/lib/birthdayField';
import { Button, Modal, PhoneField, SelectField, TextField } from '@/components/ui';
import { useToast } from '@/context/toastContext';
import { haptic } from '@/lib/utils';
import { gradeDescription } from '@/lib/grades';
import type { PastChange } from '@/features/checkin/PastChangeDialog';
import { quickAddAndCheckIn } from '@/services/attendance';
import { recordVisitorParent } from '@/services/functions';
import { GRADES, type Gender, type Grade, type TallyEvent } from '@/types';
import { useTranslations } from 'use-intl';
import { useGrades } from '@/hooks/usePureStrings';

/**
 * The id this press submits the adult under, reused if it has to be retried.
 *
 * The server claims the record with `create()`, so a call whose answer was lost
 * cannot leave a second copy of one family's number behind. `randomUUID` needs
 * a secure context; the fallback is for a test renderer and an http LAN
 * address, where uniqueness within one device is all it has to buy.
 */
function newRegistrationId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** What the search box held, split into the two name fields. One word is a first name. */
function seedName(initialName: string | undefined): { first: string; last: string } {
  const parts = (initialName ?? '').trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? '', last: parts.slice(1).join(' ') };
}

/** Ten digits, however they were punctuated. Mirrors the server's rule. */
function phoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

export interface QuickAddVisitorModalProps {
  /**
   * The fields are seeded on mount, so a caller opens this by mounting it
   * rather than by flipping this from false — see `CheckInPage`.
   */
  open: boolean;
  onClose: () => void;
  event: TallyEvent;
  uid: string;
  /** Seeds the name fields from whatever the counselor already typed in search. */
  initialName?: string;
  /**
   * What the grade field opens on: the middle of the grades this gathering
   * really has (see `usualGrade`), or null for "No grade". It used to be 9th
   * wherever children are not checked out, which was right for a youth group
   * and filed a new second grader as a ninth grader anywhere else.
   */
  suggestedGrade?: Grade | null;
  /** Lets the page announce the add in its aria-live region. */
  onAdded?: (name: string) => void;
  /**
   * What became of the write `onAdded` ran ahead of: landed, or the cause it
   * failed with. The page's own bookkeeping waits for this one.
   */
  onSettled?: (failure?: { cause: unknown }) => void;
  /**
   * Asked before anything is closed or written, handed the save to run once
   * the answer is yes. The page passes its past-gathering question: every
   * write on a register from an earlier day stops there first, and a visitor
   * added to last Friday's is no exception. Absent, the save runs at once.
   */
  confirm?: (change: PastChange, run: () => Promise<void>) => Promise<void>;
}

export function QuickAddVisitorModal({
  open,
  onClose,
  event,
  uid,
  initialName,
  suggestedGrade = null,
  onAdded,
  onSettled,
  confirm,
}: QuickAddVisitorModalProps) {
  const grades = useGrades();
  const t = useTranslations('QuickAdd');
  const tCommon = useTranslations('Common');
  // The editor's labels, so the two forms cannot name the same choice twice.
  const tEditor = useTranslations('StudentEditor');
  const birthdayStrings = useBirthdayStrings();
  const { show } = useToast();
  const formId = useId();

  /*
   * Seeded once, on mount, and never from the props again. The page mounts
   * this form only while it is open, so a mount is an open and a fresh form.
   * An effect keyed on `initialName` and `event` instead emptied a half-typed
   * visitor whenever the events listener handed down a new object for the
   * same night, or a searched check-in landing cleared the search box behind
   * the sheet.
   */
  const [firstName, setFirstName] = useState(() => seedName(initialName).first);
  const [lastName, setLastName] = useState(() => seedName(initialName).last);
  const [grade, setGrade] = useState<Grade | null>(suggestedGrade);
  const [gender, setGender] = useState<Gender | null>(null);
  const [birthday, setBirthday] = useState(BLANK_BIRTHDAY_FIELD);
  /** Whether the adult questions exist on screen at all. Never open by default. */
  const [askingAdult, setAskingAdult] = useState(false);
  const [adultFirst, setAdultFirst] = useState('');
  const [adultLast, setAdultLast] = useState('');
  const [adultPhone, setAdultPhone] = useState('');
  const [errors, setErrors] = useState<{
    firstName?: string;
    lastName?: string;
    birthday?: string;
    adultFirst?: string;
    adultLast?: string;
    adultPhone?: string;
  }>({});

  /*
   * Whether anybody has actually answered the adult questions.
   *
   * Opening the section is not answering it: a counselor who taps "Add a
   * contact", is handed the child instead and taps Save must not be stopped by
   * a required field they never asked for. A name or a number in the boxes is
   * what turns it into an answer — and once it is one, all of it is required,
   * because half an adult is a record nobody can ring.
   */
  const adultAnswered =
    askingAdult && (adultFirst.trim() !== '' || phoneDigits(adultPhone) !== '');

  const openAdult = () => {
    setAskingAdult(true);
    // Right far more often than it is wrong, and one edit away when it is not.
    if (adultLast.trim() === '') setAdultLast(lastName.trim());
  };

  const handleSubmit = (submitted: FormEvent<HTMLFormElement>) => {
    submitted.preventDefault();

    const first = firstName.trim();
    const last = lastName.trim();
    const adultFirstName = adultFirst.trim();
    const adultLastName = adultLast.trim();
    const digits = phoneDigits(adultPhone);
    // Nothing on file to keep or compare with: a visitor has no birthday yet.
    const birthdayRead = readBirthdayField(birthdayStrings, birthday, { onFile: null });

    const found = {
      firstName: first ? undefined : tCommon('required'),
      lastName: last ? undefined : tCommon('required'),
      birthday: birthdayRead.ok ? undefined : birthdayRead.error,
      adultFirst: !adultAnswered || adultFirstName ? undefined : tCommon('required'),
      adultLast: !adultAnswered || adultLastName ? undefined : tCommon('required'),
      /*
       * Ten digits or nothing. A name with no number leaves the family exactly
       * as unreachable as they were, which is the one thing this section exists
       * to change — and the four digits at the end of it are what the family
       * will type at the lobby kiosk next Sunday.
       */
      adultPhone: !adultAnswered
        ? undefined
        : digits.length === 10
          ? undefined
          : t('phoneInvalid'),
    };
    if (Object.values(found).some(Boolean)) {
      setErrors(found);
      return;
    }

    const name = t('fullName', { first, last });
    const guardian = adultAnswered
      ? { firstName: adultFirstName, lastName: adultLastName, phone: digits }
      : null;
    const registrationId = newRegistrationId();

    const save = async () => {
      // Close and confirm before the write resolves: Firestore caches the batch
      // locally and the roster listener echoes it back within a frame, so
      // waiting here would only hold the counselor at a spinner.
      onClose();
      haptic();
      show(t('added', { name }), { tone: 'success' });
      onAdded?.(name);

      let studentId: string;
      try {
        studentId = await quickAddAndCheckIn({
          draft: {
            firstName: first,
            lastName: last,
            grade,
            gender,
            birthday: birthdayRead.ok ? (birthdayRead.value ?? null) : null,
          },
          event,
          uid,
        });
      } catch (cause) {
        show(t('saveFailed', { name }), { tone: 'error' });
        onSettled?.({ cause });
        return;
      }
      onSettled?.();

      if (guardian === null) return;

      /*
       * Its own failure, reported as its own sentence. The child is on the
       * roster and checked in by this point whatever happens next, and a toast
       * that said "could not save Maya" because a phone number did not land
       * would send a counselor back to add a student who is already there.
       */
      try {
        await recordVisitorParent({
          studentId,
          registrationId,
          guardian,
          eventId: event.id,
        });
      } catch {
        show(t('contactFailed', { name: first }), { tone: 'error' });
      }
    };

    // The question, if there is one, comes before the sheet closes and the
    // toast says "added": the form waits behind it with the name still typed,
    // so a "no" costs nothing.
    void (confirm ? confirm({ kind: 'checkIn', name }, save) : save());
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('title')}
      description={t('description')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="lg" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button type="submit" form={formId} size="lg">
            {t('save')}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-4">
        <TextField
          label={tCommon('firstName')}
          value={firstName}
          onChange={(changed) => setFirstName(changed.target.value)}
          error={errors.firstName ?? null}
          autoCapitalize="words"
          autoComplete="off"
          enterKeyHint="next"
          required
        />
        <TextField
          label={tCommon('lastName')}
          value={lastName}
          onChange={(changed) => setLastName(changed.target.value)}
          error={errors.lastName ?? null}
          autoCapitalize="words"
          autoComplete="off"
          enterKeyHint="done"
          required
        />
        <SelectField
          label={tCommon('grade')}
          value={grade ?? ''}
          onChange={(changed) =>
            setGrade(changed.target.value === '' ? null : (Number(changed.target.value) as Grade))
          }
        >
          {/* A real answer, not a blank one to be filled in later: a child too
              young for a grade has none, and the document simply omits it. */}
          <option value="">{tCommon('noGrade')}</option>
          {GRADES.map((value) => (
            <option key={value} value={value}>
              {gradeDescription(grades, value)}
            </option>
          ))}
        </SelectField>

        {/*
          Optional, and side by side so the fast path grows by one row rather
          than two. Blank means "nobody said", for both.
        */}
        <div className="grid grid-cols-2 items-start gap-3">
          <SelectField
            label={tEditor('gender')}
            value={gender ?? ''}
            onChange={(changed) =>
              setGender(changed.target.value === '' ? null : (changed.target.value as Gender))
            }
          >
            <option value="">{tEditor('genderNotSet')}</option>
            <option value="male">{tEditor('genderMale')}</option>
            <option value="female">{tEditor('genderFemale')}</option>
          </SelectField>
          <BirthdayField
            value={birthday}
            onChange={(changed) => {
              setBirthday(changed);
              setErrors((held) => ({ ...held, birthday: undefined }));
            }}
            onFile={null}
            error={errors.birthday ?? null}
          />
        </div>

        {/*
          Below the button, always. The three fields above are the job; this is
          the thing a counselor does when the adult happens to be standing
          there, and it must never be between a thumb and Save.
        */}
        {askingAdult ? (
          /*
            A nested panel on the modal's own ground, on the same rung the
            review card's notices use: enough separation to read as "a second
            thing", not enough to read as a second dialog.
          */
          <fieldset className="flex flex-col gap-4 rounded-xl bg-ink-800/40 p-3 ring-1 ring-ink-700">
            <legend className="sr-only">{t('contactLegend')}</legend>

            {/*
              The boxes first, the reason underneath. The reason is read once
              and never again; the boxes are why the section was opened, and
              three lines of explanation above them pushed the phone field down
              toward the keyboard on a 390px screen.
            */}
            <div className="grid grid-cols-2 gap-3">
              <TextField
                label={t('adultFirst')}
                value={adultFirst}
                onChange={(changed) => setAdultFirst(changed.target.value)}
                error={errors.adultFirst ?? null}
                autoCapitalize="words"
                autoComplete="off"
                enterKeyHint="next"
              />
              <TextField
                label={t('adultLast')}
                value={adultLast}
                onChange={(changed) => setAdultLast(changed.target.value)}
                error={errors.adultLast ?? null}
                autoCapitalize="words"
                autoComplete="off"
                enterKeyHint="next"
              />
            </div>
            <PhoneField
              label={t('adultPhone')}
              value={adultPhone}
              onValueChange={setAdultPhone}
              error={errors.adultPhone ?? null}
              autoComplete="tel"
              enterKeyHint="done"
            />

            <div className="flex items-end justify-between gap-3">
              <p className="text-xs text-ink-500">
                {t('contactHint')}
              </p>
              {/*
                A way back out, because the section is optional and a counselor
                who opened it by mistake should not have to empty three boxes to
                get past it. Clearing on the way is the point: what is on screen
                is what will be sent.
              */}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-mb-1 -mr-2 shrink-0"
                onClick={() => {
                  setAskingAdult(false);
                  setAdultFirst('');
                  setAdultLast('');
                  setAdultPhone('');
                  setErrors((held) => ({
                    ...held,
                    adultFirst: undefined,
                    adultLast: undefined,
                    adultPhone: undefined,
                  }));
                }}
              >
                {tCommon('remove')}
              </Button>
            </div>
          </fieldset>
        ) : (
          <Button type="button" variant="secondary" size="sm" className="self-start" onClick={openAdult}>
            {t('addContact')}
          </Button>
        )}
      </form>
    </Modal>
  );
}
