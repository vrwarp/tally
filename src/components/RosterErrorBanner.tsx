/**
 * "Planning Center could not be reached" — said out loud, on the screens that
 * would otherwise not say it.
 *
 * The roster is the one read whose failure is invisible. Every other call in
 * Tally is something a person pressed, so a failure lands under their thumb;
 * the roster is fetched by the provider, and when it fails the screens simply
 * draw the students that came back — none — behind the cheerful empty state
 * they use for a church that has not added anybody yet.
 *
 * That is what happened when Planning Center's paginated `links.next` stopped
 * being followed: several hundred students were on the roster, `getRoster`
 * failed on every call, and the Students screen said "No students on the roster
 * yet." The person reading it had no reason to look at a console.
 *
 * So the banner states the failure, offers the one action that might fix it,
 * and carries the request and response for whoever it gets forwarded to.
 */
import { PlanningCenterErrorDetails } from '@/components/PlanningCenterErrorDetails';
import { Button, ErrorBanner } from '@/components/ui';
import { useData } from '@/context/dataContext';
import { useTranslations } from 'use-intl';
import { useRosterProblem } from '@/hooks/useRosterProblem';
import { cn } from '@/lib/cn';

export interface RosterErrorBannerProps {
  className?: string;
}

export function RosterErrorBanner({ className }: RosterErrorBannerProps) {
  const { students, rosterError, rosterLoading, refreshRoster } = useData();
  const problem = useRosterProblem();
  const t = useTranslations();

  if (!rosterError) {
    // Not the red banner: the rest of the roster is fresh.
    if (!problem) return null;
    return (
      <div
        role="status"
        className={cn(
          'flex flex-col gap-2 rounded-xl bg-warn-500/10 px-4 py-3 text-sm text-warn-400 ring-1 ring-warn-500/25',
          className,
        )}
      >
        <p>{problem.text}</p>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            loading={rosterLoading}
            onClick={() => void refreshRoster(true)}
          >
            {t('Errors.tryAgain')}
          </Button>
        </div>
      </div>
    );
  }

  // Whether anything is on screen changes what this banner *is*: a warning that
  // the names being tapped may be out of date, or the explanation for a screen
  // with nothing on it. Saying the wrong one is worse than saying neither.
  const showingSomething = students.length > 0;

  return (
    <ErrorBanner
      className={cn('flex flex-col gap-2', className)}
      message={rosterError.message}
      details={
        <>
          <p className="text-ink-400">
            {showingSomething ? t('Roster.staleShowing') : t('Roster.staleEmpty')}
          </p>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              loading={rosterLoading}
              onClick={() => void refreshRoster(true)}
            >
              {t('Errors.tryAgain')}
            </Button>
          </div>
          <PlanningCenterErrorDetails report={rosterError} />
        </>
      }
    />
  );
}
