/**
 * Follow-up actions for a dashboard row (Journey 5, step 3).
 *
 * Journey 5 ends with "assign a counselor to follow up". Tally stores no
 * assignment: an ownership schema is one more thing that goes stale, and what
 * leaders actually do is phone one or two families and paste the rest into the
 * team group chat. So a row offers the two things a phone can do — dial and
 * text — and the list offers a clipboard copy for the chat.
 */
import { useState, type ReactNode } from 'react';
import { Button, MailIcon, MessageIcon, Modal, PhoneIcon, Spinner } from '@/components/ui';
import { useReadOnly } from '@/context/authContext';
import { useToast } from '@/context/toastContext';
import { usePersonDetails } from '@/hooks/usePersonDetails';
import { formatPhone } from '@/lib/utils';
import { cn } from '@/lib/cn';
import { AddParentContactButton } from '@/features/dashboard/AddParentContactButton';
import { buildContactList } from '@/features/dashboard/contactList';
import { useGrades } from '@/hooks/usePureStrings';
import { backendLabelOf, studentFullName, type Student } from '@/types';
import { useTranslations } from 'use-intl';

/** `tel:`/`sms:` want a dialable string, not "(555) 010-0100". */
function dialable(phone: string): string {
  return phone.replace(/[^\d+]/g, '');
}

function ActionLink({
  href,
  label,
  icon,
  children,
}: {
  href: string;
  label: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      aria-label={label}
      className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-ink-800 px-3 text-sm font-semibold text-ink-100 ring-1 ring-ink-700 hover:bg-ink-700"
    >
      <span aria-hidden="true" className="inline-flex items-center">
        {icon}
      </span>
      {children}
    </a>
  );
}

/**
 * "Contact adult", and the dialog behind it.
 *
 * The button is the row's; everything about *how* to reach the family is the
 * dialog's. That split is what lets a call list stay a list: the row carries a
 * name, a streak and one control, and the details — whose number this is, the
 * digits themselves, whether there is an email as well — arrive only for the
 * row somebody actually chose.
 *
 * `tel:` and `sms:` are protocols a desktop services unreliably, which is why
 * the number is printed inside the dialog in full and selectable rather than
 * hidden behind the links: on a laptop, reading the digits *is* how a leader
 * places the call.
 *
 * They are printed *there* and not on the row, which reverses a previous pass
 * that hung them under the button as a caption for wide screens. The geometry
 * refused it. A 38px button that has to sit on the row's optical line — where
 * the avatar, the streak badge and Resolve all sit — leaves 36px below that
 * line, and a 16px caption plus the row's own padding does not fit in it: the
 * button rode 10px high on every row of the list, and the block reserved 56px
 * of height and 208px of width to hold a 152px control. The row cannot have
 * all three of a centred button, a caption beneath it and its current height.
 *
 * The caption is the one to give up, because the dialog does its job better:
 * the number is `text-xl` and centred there, with the whole of `Copy number`
 * under it, against 12px of grey on the row. What is lost is comparing two
 * families' numbers without opening anything, which is not a thing a call list
 * is for — a leader rings one family, then the next.
 */
function ContactAdultButton({
  student,
  details,
  quiet,
}: {
  student: Student;
  quiet: boolean;
  details: { contactName?: string | null; contactPhone?: string | null; contactEmail?: string | null };
}) {
  const t = useTranslations('FollowUp');
  const tCommon = useTranslations('Common');
  const [open, setOpen] = useState(false);
  const { show } = useToast();

  const name = studentFullName(student);
  const phone = details.contactPhone?.trim() ?? '';
  const email = details.contactEmail?.trim() ?? '';
  const contactName = details.contactName?.trim() ?? '';
  /*
   * Two forms of the same person, because one string cannot be both: `heading`
   * stands alone at the top of a dialog, `inSentence` goes inside one.
   *
   * Both fall back rather than asserting. The old fallback was
   * `${name}'s parent`, which invented a relationship Tally has never known —
   * the adult on a child's record is as often a grandmother, an aunt or the
   * neighbour who drives on Fridays, and the upstream read that finds them
   * accepts any family relation flagged as an emergency contact.
   */
  const heading = contactName || t('contactFor', { name });
  const inSentence = contactName || t('theContactOnFile');

  /** The same guard `CopyContactsButton` uses: absent on http and in some
      in-app browsers, and saying so beats silently doing nothing. */
  const copyNumber = async () => {
    if (!navigator.clipboard) {
      show(t('copyBlocked'), { tone: 'error' });
      return;
    }
    try {
      await navigator.clipboard.writeText(formatPhone(phone));
      show(contactName ? t('copiedNamedNumber', { contact: contactName }) : t('copiedNumber'));
    } catch {
      show(t('copyNumberFailed'), { tone: 'error' });
    }
  };

  return (
    <>
      <Button
        variant={quiet ? 'ghost' : 'secondary'}
        className={quiet ? 'px-3 text-brand-300 hover:text-brand-300' : undefined}
        /*
         * `md`, not `sm`. This is one of the two things a leader taps on this
         * screen, ten rows deep, and `sm` is `min-h-9` — 36px, below the 44 the
         * brief calls marginal, on a phone held in one hand. `md` is
         * `min-h-11 pointer-fine:min-h-9`, so it is 44 under a thumb and stays
         * exactly the 36 it already renders under a mouse.
         */
        size="md"
        /*
         * No leading glyph. 📞 measured 1.46:1 on the `ink-800` fill — the
         * darkest thing on the button, reading as a smudge — and it is pure
         * grey among blue-slate neutrals, so it belongs to no token and would
         * become the loudest object in the row when the ramp flips for the
         * light theme. It also over-promised: it says "dial", and this opens a
         * chooser. The label is two clear words.
         */
        onClick={() => setOpen(true)}
        /* The row says which child this is; the button's own label must too, or
           a screen reader on a call list hears a run of identical controls. */
        aria-label={t('contactAdultAria', { name })}
      >
        {t('contactAdult')}
      </Button>

      {/*
        Mounted only while it is open, which is about the list rather than the
        dialog. A closed `Modal` still builds its whole subtree — the digits,
        Copy number, an `ActionLink` per way of reaching the adult, and the
        nine translation lookups behind them, four of which interpolate — and a
        call list is ten of these rows at once, so ten leaders' worth of hidden
        dialog was being rendered on a phone to produce one that somebody
        eventually opened.

        `open` as a bare literal, the way `ReleaseDialog` and the students page
        write it, rather than `open={open}` inside the branch: there is then no
        state in which a mounted `Modal` is told it is closed, and the two ways
        out become one. `Modal`'s layout-effect cleanup closes the `<dialog>`
        and arms the trailing-click guard while the element is still in the
        document — the case `Modal` documents for `ReleaseDialog` — so
        unmounting dismisses exactly as `open={false}` did.
      */}
      {open ? (
        <Modal
          open
          onClose={() => setOpen(false)}
          title={heading}
          description={t('about', { name })}
          size="sm"
          /*
            The way out is the quietest thing here, not the loudest.

            `Modal`'s footer gives its last child double width, so a lone
            `secondary` Close became the widest, lowest, most thumb-reachable
            object in the sheet — on a dialog whose whole job is producing a phone
            call, with Call and Text as two half-width pills above it. Ghost, and
            the header's × offers the same escape.
          */
          footer={
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {tCommon('close')}
            </Button>
          }
        >
          <div className="flex flex-col gap-4">
            {phone ? (
              <div className="flex flex-col gap-3">
                {/* Selectable, and the largest thing in the dialog: on a laptop
                    this is the answer, not a fallback for one — which is also why
                    it can be taken in one press rather than triple-clicked into a
                    softphone. */}
                <p className="text-center text-xl font-semibold tabular-nums text-ink-50">
                  {formatPhone(phone)}
                </p>
                <Button variant="ghost" size="sm" onClick={copyNumber}>
                  {t('copyNumber')}
                </Button>
                <div className="flex gap-2 [&>*]:flex-1">
                  <ActionLink
                    href={`tel:${dialable(phone)}`}
                    label={t('callAria', { contact: inSentence, name, phone: formatPhone(phone) })}
                    icon={<PhoneIcon />}
                  >
                    {tCommon('call')}
                  </ActionLink>
                  <ActionLink
                    href={`sms:${dialable(phone)}`}
                    label={t('textAria', { contact: inSentence, name, phone: formatPhone(phone) })}
                    icon={<MessageIcon />}
                  >
                    {tCommon('text')}
                  </ActionLink>
                </div>
              </div>
            ) : null}

            {email ? (
              <div className="flex flex-col gap-3">
                <p className="break-all text-center text-sm text-ink-200">{email}</p>
                <ActionLink
                  href={`mailto:${email}`}
                  label={t('emailAria', { contact: inSentence, name, email })}
                  icon={<MailIcon />}
                >
                  {tCommon('email')}
                </ActionLink>
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export interface FollowUpActionsProps {
  student: Student;
  /**
   * Text rather than a pill, for a list where the names are what is read and
   * this is the only thing on the row to press.
   */
  quiet?: boolean;
  className?: string;
  /**
   * Called when this row has just put a contact into Planning Center, so
   * a list holding its own "who can we reach" answer can ask again. The row
   * itself re-reads without being told.
   */
  onContactAdded?: () => void;
}

/**
 * Contact affordances for one student.
 *
 * Tally does not hold contact details; Planning Center does, and they are
 * read one person at a time. That used to be spent as a feature: the row named
 * who to chase and offered to look up *how*, so a list of twenty students never
 * put twenty adults' phone numbers on a leader's phone at once. The reads are
 * cheap now — a cache in front of Planning Center absorbs them — and what is
 * left of the old design is a tap between a leader and the only thing the row
 * is for. So the row fetches on sight.
 *
 * The tap is gone; the honesty is not. Every state this can land in says which
 * one it is, because a row that resolves to nothing is a row somebody has to
 * work out by hand: no record upstream, no contact on the record, a Planning
 * Center that could not be reached. Each is a different thing to go and fix.
 *
 * A leader chasing a 9th grader on a Tuesday morning usually texts first and
 * calls if that goes nowhere, so a phone number gets both.
 *
 * ## The row's label says who is on the other end
 *
 * None of these numbers belong to the student. Tally holds no contact details
 * for a 12-year-old and never will; what Planning Center hands back is an adult
 * in their household. A row that reads "Aaron Sun … Call" invites exactly the
 * wrong reading of that, and the row above it on the same card is a 6th grader.
 * So the row's button names who is on the other end. On the button rather than
 * beside it: this component sits in a row that folds onto one line on a
 * laptop, and every pixel spent there is taken from the student's name.
 *
 * "Adult" and not "parent", which is what it said until the terminology pass.
 * The word had to carry two jobs — rule out the student, and name the person —
 * and it was only ever right about the first. The adult on a child's record is
 * as often a grandmother, an aunt or a family friend; the Attendees read that
 * finds them accepts any family relation flagged as an emergency contact, so a
 * grandparent qualifies and was then called a parent all the way down. "Adult"
 * rules out the 12-year-old just as flatly and claims nothing else.
 *
 * Inside the dialog the verbs stand alone — Call, Text, Email — because the
 * heading above them is already the person's name and the description under it
 * is already the child's. Repeating either there would be the same words twice
 * in a sheet four lines tall.
 */
export function FollowUpActions({
  student,
  className,
  onContactAdded,
  quiet = false,
}: FollowUpActionsProps) {
  const t = useTranslations('FollowUp');
  const tErrors = useTranslations('Errors');
  /*
   * Nothing for a viewer, and no read behind the nothing. What this column
   * shows is an adult's phone number and email — the same reason Review and the
   * student page's contact card are closed to a viewer — and the read that
   * fetches it is refused for one, which drew a red error and a Try again on
   * every row of the call list.
   */
  const readOnly = useReadOnly();
  const { details, error, loaded, unavailable, retry, refresh } = usePersonDetails(
    readOnly ? null : student,
  );

  const name = studentFullName(student);
  const label = backendLabelOf(student);
  const phone = details?.contactPhone?.trim() ?? '';
  const email = details?.contactEmail?.trim() ?? '';

  if (readOnly) return null;

  let body: ReactNode;

  if (unavailable) {
    body = (
      <p className="text-xs text-warn-400">
        {t('notInBackend', { backend: label })}
      </p>
    );
  } else if (error) {
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-danger-400">{error}</p>
        <Button variant="ghost" size="sm" onClick={retry}>
          {tErrors('tryAgain')}
        </Button>
      </div>
    );
  } else if (!loaded) {
    // Also the frame before the fetch starts, which is why this asks `loaded`
    // rather than `loading` — otherwise every row blinks through an empty state
    // on its way to the spinner.
    /*
     * Short, because this transient line is what the row's action column has to
     * be wide enough for. The old "Looking up parent contact…" measured ~198px, so the
     * column reserved 13rem to hold a 152px button — 56px of unpaintable width
     * in every row, taken from the student's name, to caption a state that
     * lasts a few hundred milliseconds. Three words fit inside the button's own
     * width, and the name column gets the rest back.
     */
    body = (
      <p className="flex items-center gap-2 text-xs text-ink-500">
        <Spinner /> {t('lookingUp')}
      </p>
    );
  } else if (!details) {
    // Read, and Planning Center returned nobody: the person behind this student
    // was deleted or merged upstream. Distinct from "no contact on file", and
    // fixed in a different place.
    body = (
      <p className="text-xs text-warn-400">
        {t('recordGone', { backend: label, name })}
      </p>
    );
  } else if (!phone && !email) {
    /*
     * The one state that is a job rather than a dead end, and the job is now
     * doable from here. It used to be a sentence pointing at Planning Center —
     * true, and a new tab away from a call list — but the read this row already
     * made is the same read the form needs, so the row can simply offer the
     * form. What opens is decided inside `ParentContactModal`: a number on the
     * adult on file, an adult and a household where there is neither, or the
     * pointer at Planning Center on an install that will not let Tally write.
     *
     * The pill alone, on the one line every other answer here fits on.
     *
     * It used to be a sentence with the pill under it, which made this the one
     * state taller than the rest — so a call list a leader had started reading
     * grew, row by row, as each row's lookup landed. Putting the sentence
     * beside the pill was not enough either: at the width this column has on a
     * laptop the two together wrap, which is the same extra line by another
     * route. The pill is not a poorer statement than the sentence was — it is
     * amber, it says "Add a contact", and its label names the student —
     * and the incomplete-profiles card on the same screen has always offered
     * exactly this and nothing else.
     */
    body = (
      <AddParentContactButton
        quiet={quiet}
        student={student}
        onAdded={() => {
          // The row is looking at an answer its own write just made wrong.
          refresh();
          onContactAdded?.();
        }}
      />
    );
  } else {
    /*
     * One button, and the ways to reach the adult behind it.
     *
     * This used to be the affordances themselves — Call and Text side by side,
     * with the number printed beside them on a wide screen. Three things went
     * wrong with that, and all three are about the list rather than the row.
     * At 390px the two pills do not fit on one line, so every row wore them
     * stacked and stood about 200px tall: a call list showed three names, and
     * the whole job of this screen is scanning a dozen. On a laptop the pair
     * plus the digits claimed 378px of the row, which is why the student's own
     * name had to be capped to survive at 1280. And a third control had
     * nowhere to go — see the Resolve button in `MiaList`, which is what
     * forced the question.
     *
     * Collapsed, the row is one line at every width and the dialog says more
     * than the strip could: whose number it is, in full, with Call and Text as
     * targets the size of a thumb rather than pills squeezed into a column.
     * The cost is one tap before a call — paid once per call actually made,
     * where the old layout charged every row on the screen for the two people
     * a leader eventually rang.
     */
    body = <ContactAdultButton student={student} details={details} quiet={quiet} />;
  }

  /*
   * Named and grouped, which matters more now than it did behind a button. The
   * button carried the student's name in its own label; a list that reveals
   * everything at once would otherwise read to a screen reader as a run of
   * loose phone numbers with nothing tying each to the student above it. Whose
   * number it is belongs in that name too — "contact details for Aaron Sun"
   * read as Aaron's own.
   */
  /*
   * `min-h-12 items-center`: the strip is one action-pill line tall from its
   * first frame, whatever it currently holds.
   *
   * Twelve rather than eleven because that is what the pills actually come to:
   * they are `inline-flex` at `min-h-11`, and an inline box carries its
   * line-height's leading on top of its own height.
   *
   * This row lands in stages — a spinner line, then whichever answer Planning
   * Center gives — and the answers are mostly 44px pills while the waiting
   * states are a line of small text. Sized by content, every row on a call
   * list grew ~24px as its lookup landed, one row at a time, under a leader
   * who had already started reading. Reserving the pill's height makes the
   * swap invisible: text states centre in the space the buttons will take.
   */
  return (
    <div
      role="group"
      aria-label={t('contactFor', { name })}
      className={cn('flex min-h-12 min-w-0 items-center', className)}
    >
      {body}
    </div>
  );
}

export interface CopyContactsButtonProps {
  students: readonly Student[];
  /** Heading pasted above the names, so the message explains itself. */
  title: string;
}

export function CopyContactsButton({ students, title }: CopyContactsButtonProps) {
  const t = useTranslations('FollowUp');
  const grades = useGrades();
  const { show } = useToast();

  const copy = async () => {
    // Absent on http origins and in a few in-app browsers; say so rather than
    // silently doing nothing.
    if (!navigator.clipboard) {
      show(t('copyBlocked'), { tone: 'error' });
      return;
    }

    try {
      // Names and grades only. Pulling contact details for everybody would mean
      // one Planning Center read per student to build a list that mostly gets
      // skimmed — and would put a screenful of adults' numbers on a clipboard.
      await navigator.clipboard.writeText(buildContactList(t, grades, title, students));
      show(t('copiedNames', { count: students.length }), {
        tone: 'success',
      });
    } catch {
      show(t('copyListFailed'), { tone: 'error' });
    }
  };

  /*
   * Ghost, and small, to match `ExportCsvButton`.
   *
   * The two sit together in a card header, above a column of `Call`/`Text`
   * pills that act on one student. At secondary weight they were the same
   * object as those, so a list-level act and a student-level act wore one
   * uniform and only position told them apart. Both step down together: the
   * pair stays parallel, and the header reads as subordinate to its heading.
   */
  return (
    <Button
      variant="ghost"
      size="md"
      onClick={() => void copy()}
      disabled={students.length === 0}
      // The ring is the touch affordance `ghost` gives up; see `ExportCsvButton`.
      className="shrink-0 whitespace-nowrap ring-1 ring-ink-800"
    >
      {t('copyList')}
    </Button>
  );
}
