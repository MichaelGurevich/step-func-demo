/* StateMachine.tsx — compact live workflow graph (the AWS Step Functions view).
   Reads a per-candidate `machine` object: { statuses, branch, paused }. */
import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { FLOW } from '../lib/backend';
import type { Branch, FlowStep, Machine } from '../lib/backend';

function SMArrow() {
  return (
    <div className="sm-arrow">
      <svg viewBox="0 0 24 24">
        <path d="M5 12h13M13 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function CheckBadge() {
  return (
    <div className="check">
      <svg viewBox="0 0 24 24">
        <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function nodeIcon(step: FlowStep): ReactNode {
  if (step.icon) return <img src={step.icon} alt="" />;
  if (step.key === 'decision') {
    return (
      <svg viewBox="0 0 24 24">
        <path d="M12 3l9 9-9 9-9-9 9-9z" strokeLinejoin="round" />
      </svg>
    );
  }
  if (step.key === 'analyze') {
    return (
      <svg viewBox="0 0 24 24">
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" strokeLinecap="round" />
      </svg>
    );
  }
  return null;
}

interface OutcomeView {
  label: string;
  sub: string;
  icon: string | null;
  cls: string;
}

/* the outcome node mutates with the branch the choice state took */
function outcomeView(branch: Branch): OutcomeView {
  if (branch === 'accept') return { label: 'Accept email', sub: 'SES', icon: '/assets/gmail.webp', cls: 'branch-accept' };
  if (branch === 'reject') return { label: 'Reject email', sub: 'SES', icon: '/assets/gmail.webp', cls: 'branch-reject' };
  if (branch === 'review') return { label: 'Human review', sub: 'waitForToken', icon: null, cls: 'human' };
  return { label: 'Notify', sub: 'SES email', icon: '/assets/gmail.webp', cls: '' };
}

function PersonIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path d="M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SMNode({ step, machine }: { step: FlowStep; machine: Machine }) {
  const status = machine.statuses[step.key] || 'pending';
  const isOutcome = step.key === 'outcome';
  let cls = 'sm-node ' + status;
  let label = step.label;
  let sub = step.sub;
  let icon = nodeIcon(step);
  let paused = false;

  if (isOutcome) {
    const ov = outcomeView(machine.branch);
    label = ov.label;
    sub = ov.sub;
    icon = ov.icon ? <img src={ov.icon} alt="" /> : <PersonIcon />;
    if (machine.branch === 'review') {
      paused = machine.paused;
      cls = 'sm-node ' + (paused ? 'paused' : status);
      if (!paused && status === 'pending') cls = 'sm-node pending';
    } else {
      cls = 'sm-node ' + status + ' ' + ov.cls;
    }
  }

  return (
    <div className={cls}>
      {status === 'done' && !paused && machine.branch !== 'review' && <CheckBadge />}
      {status === 'done' && machine.branch === 'review' && step.key !== 'outcome' && <CheckBadge />}
      {paused && (
        <div className="wait-b">
          <svg viewBox="0 0 24 24">
            <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      )}
      <div className="ni">{icon}</div>
      <div className="nl">{label}</div>
      {step.parallel ? (
        <div className="par">
          {step.parallel.map((p) => (
            <div key={p} className="pp">
              {p}
            </div>
          ))}
        </div>
      ) : (
        <div className="ns">{sub}</div>
      )}
    </div>
  );
}

export function StateMachine({
  machine,
  caption = true,
  token = true,
}: {
  machine: Machine;
  caption?: boolean;
  token?: boolean;
}) {
  const showToken = token && machine.paused;
  return (
    <div className="sm">
      {caption && (
        <div className="sm-cap">
          <span className="t">Step Functions execution</span>
          <span className="ln"></span>
          <img src="/assets/step-functions.jpg" alt="AWS Step Functions" title="AWS Step Functions" />
        </div>
      )}
      <div className="sm-row">
        {FLOW.map((step, i) => (
          <Fragment key={step.key}>
            <SMNode step={step} machine={machine} />
            {i < FLOW.length - 1 && <SMArrow />}
          </Fragment>
        ))}
      </div>
      {showToken && (
        <div className="sm-token">
          <span className="blink"></span>
          <span>
            <b>Execution paused</b> — waiting for a human decision (task token held open). Switch to the Employer tab to
            resolve it.
          </span>
        </div>
      )}
    </div>
  );
}
