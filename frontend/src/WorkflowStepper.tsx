import { useState } from 'react';
import { api, type NudgeRole } from './api';
import { t, tf } from './i18n';
import { formatDateTime } from './labels';
import { useShell } from './shell';
import { ErrorText, useAction } from './ui';

export interface FlowStep {
  key: string;
  label: string;
  /** Who moves the record into this step; shown to people who can't do it themselves. */
  owner?: string;
  /** Role (or person) notified by "Send nudge" while the record waits for this step. */
  nudgeRole?: NudgeRole;
  nudgeUserId?: string | null;
  /** What has to happen before this step can be taken. */
  prerequisite?: string;
  /** Moves the record into this step. Only set when the current user may take it now. */
  advance?: () => Promise<unknown>;
  /** Asked before advancing (locks and archiving can't be undone). */
  confirm?: string;
  /** Read-only facts about a completed step. */
  done?: { by?: string | null; at?: string | null; note?: string | null };
}

/**
 * Clickable workflow: completed steps show who/when (read-only), the next step can be taken in place
 * when the user's role allows it, and steps owned by someone else explain what is needed and offer a nudge.
 * Only forward moves are ever offered, so a lock can't be rolled back from here.
 */
export function WorkflowStepper({ steps, current, stopped, record, link, onChanged, compact = false }: {
  steps: FlowStep[];
  current: string;
  /** Set when the record left the flow (rejected, cancelled): shown instead of the remaining steps. */
  stopped?: string;
  record: string;
  link: string;
  onChanged: () => void;
  compact?: boolean;
}) {
  const { notify } = useShell();
  const action = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const index = steps.findIndex((s) => s.key === current);
  const shown = stopped ? steps.slice(0, index + 1) : steps;
  const selected = steps.find((s) => s.key === open);
  const selectedIndex = selected ? steps.indexOf(selected) : -1;

  const advance = (s: FlowStep) => {
    if (!s.advance || (s.confirm && !window.confirm(s.confirm))) return;
    void action.run(s.advance).then((r) => r !== undefined && (notify(tf("Moved to {step}", { step: s.label })), setOpen(null), onChanged()));
  };
  const nudge = (s: FlowStep) =>
    void action.run(() => api.nudge({ role: s.nudgeUserId ? null : s.nudgeRole ?? null, userId: s.nudgeUserId ?? null, step: s.label, record, link }))
      .then((r) => r && notify(r.notified ? tf("Nudge sent to {n} people", { n: r.notified }) : t("Nobody to nudge for this step")));

  return (
    <div className={`workflow${compact ? ' compact' : ''}`}>
      <ol className="workflow-stepper" aria-label={t("Workflow")}>
        {shown.map((s, i) => {
          const state = i < index ? 'done' : i === index ? 'current' : i === index + 1 && !stopped ? 'next' : 'future';
          return (
            <li key={s.key}>
              {i > 0 && <span className="sep" aria-hidden>›</span>}
              <button
                type="button"
                className={`wf-step ${state}${state === 'next' && s.advance ? ' can' : ''}`}
                aria-current={state === 'current' ? 'step' : undefined}
                aria-expanded={open === s.key}
                onClick={() => setOpen(open === s.key ? null : s.key)}
              >
                {state === 'done' && '✓ '}{s.label}
              </button>
            </li>
          );
        })}
        {stopped && <li><span className="sep" aria-hidden>›</span><span className="wf-step stopped">{stopped}</span></li>}
      </ol>
      {selected && (
        <div className="wf-detail" role="region" aria-label={selected.label}>
          {selectedIndex < index && (
            <span>
              <strong>{t("Completed")}</strong>
              {selected.done?.by && <> · {selected.done.by}</>}
              {selected.done?.at && <> · {formatDateTime(selected.done.at)}</>}
              {selected.done?.note && <> · {selected.done.note}</>}
              {!selected.done?.by && <> · <a href="#/symphony/activity">{t("Who and when: see the activity log")}</a></>}
            </span>
          )}
          {selectedIndex === index && <span><strong>{t("Current step")}</strong>{stopped && <> · {stopped}</>}</span>}
          {selectedIndex > index && !stopped && (selectedIndex === index + 1 && selected.advance ? (
            <button className="primary small" disabled={action.busy} onClick={() => advance(selected)}>{tf("Move to {step}", { step: selected.label })}</button>
          ) : (
            <>
              <span>
                {selectedIndex > index + 1 ? tf("Comes after {step}.", { step: steps[selectedIndex - 1].label }) : selected.owner ? tf("Waiting for {owner}.", { owner: selected.owner }) : t("Your role can't take this step.")}
                {selected.prerequisite && <> {selected.prerequisite}</>}
              </span>
              {selectedIndex === index + 1 && (selected.nudgeRole || selected.nudgeUserId) && (
                <button className="secondary small" disabled={action.busy} onClick={() => nudge(selected)}>{t("Send nudge")}</button>
              )}
            </>
          ))}
          <ErrorText error={action.error} />
        </div>
      )}
    </div>
  );
}
