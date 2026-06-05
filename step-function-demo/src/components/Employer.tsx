/* Employer.tsx — live dashboard. Starts empty; fills from candidate submissions.
   Backend returns only Accept / Reject / Maybe. Maybe → human Approve/Reject. */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { StateMachine } from './StateMachine';
import { refreshExecutions, resumeWithDecision } from '../lib/backend';
import type { Candidate, State, Status } from '../lib/backend';

const AVA: Partial<Record<Status, string>> = {
  review: 'var(--clay)',
  accepted: 'var(--moss)',
  rejected: '#9A968C',
  processing: 'var(--sky)',
  deciding: 'var(--sky)',
};

function initialsOf(name: string): string {
  return (name || '?')
    .split(' ')
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

function VIcon({ status }: { status: Status }): ReactNode {
  const p: Partial<Record<Status, ReactNode>> = {
    accepted: <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />,
    rejected: <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" strokeLinejoin="round" />,
    review: (
      <path
        d="M9 8V6a3 3 0 016 0v2M9 8h6M9 8H8v8a3 3 0 003 3h2a3 3 0 003-3V8h-1M10 11v4M14 11v4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
    deciding: <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />,
  };
  return <svg viewBox="0 0 24 24">{p[status] || <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />}</svg>;
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path d="M20 11A8 8 0 105.3 6.3M20 4v4h-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function syncLabel(ts: number | null): string {
  if (!ts) return 'not pulled yet';
  const secs = Math.round((Date.now() - ts) / 1000);
  if (secs < 5) return 'just now';
  if (secs < 60) return secs + 's ago';
  return Math.round(secs / 60) + 'm ago';
}

/* Toolbar with the Refresh button that pulls Step Functions state from the
   backend. The dashboard shows only records confirmed by a pull (synced). */
function EmpBar({ count, refreshing, lastSync, syncError }: {
  count: number;
  refreshing: boolean;
  lastSync: number | null;
  syncError: string | null;
}) {
  return (
    <div className="emp-bar">
      <div className="emp-bar-l">
        <b>Applications</b>
        <span className="emp-count">{count}</span>
        <span className="emp-sync">
          {syncError ? (
            <span className="emp-sync-err">⚠ {syncError}</span>
          ) : (
            <>Synced from Step Functions · {syncLabel(lastSync)}</>
          )}
        </span>
      </div>
      <button className="btn ghost refresh" disabled={refreshing} onClick={() => void refreshExecutions()}>
        <span className={refreshing ? 'spin' : ''}>
          <RefreshIcon />
        </span>
        {refreshing ? 'Pulling…' : 'Refresh'}
      </button>
    </div>
  );
}

export function Employer({ state }: { state: State }) {
  // Only show executions that have been pulled from the backend.
  const cands = state.candidates.filter((c) => c.synced);
  // User's explicit pick (null until they click). The visible candidate is
  // derived below so a fresh "needs review" application is selected by default
  // without an effect.
  const [picked, setPicked] = useState<string | null>(null);

  // Pull once when the dashboard first opens; the button re-pulls on demand.
  useEffect(() => {
    void refreshExecutions();
  }, []);

  const current =
    cands.find((c) => c.id === picked) ?? cands.find((c) => c.status === 'review') ?? cands[0];
  const sel = current?.id ?? null;

  /* empty state — centered, like the candidate tab */
  if (cands.length === 0) {
    return (
      <div className="emp">
        <EmpBar count={0} refreshing={state.refreshing} lastSync={state.lastSync} syncError={state.syncError} />
        <div className="emp-empty">
          <div className="ic">
            <svg viewBox="0 0 24 24">
              <path d="M4 7h16v13H4zM8 7V4h8v3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <h3>No applications pulled yet</h3>
          <p>
            Upload a résumé from the Candidate tab, then press <b>Refresh</b> to pull the current Step Functions state
            from the backend.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="emp">
      <EmpBar count={cands.length} refreshing={state.refreshing} lastSync={state.lastSync} syncError={state.syncError} />
      <div className="emp-col">
        {/* compact selector — only when more than one application exists */}
        {cands.length > 1 && (
          <div className="emp-switch">
            {cands.map((c) => (
              <button
                key={c.id}
                className={'eswitch' + (c.id === sel ? ' on' : '') + (c.status === 'review' ? ' needs' : '')}
                onClick={() => setPicked(c.id)}
              >
                <span className="dotav" style={{ background: AVA[c.status] || 'var(--fg3)' }}>
                  {initialsOf(c.name)}
                </span>
                <span className="nm">
                  {c.name}
                  {c.isSelf ? ' · you' : ''}
                </span>
                {c.status === 'review' && <span className="rd" title="Needs review"></span>}
              </button>
            ))}
          </div>
        )}
        {current && <Detail key={current.id} c={current} />}
      </div>
    </div>
  );
}

function Detail({ c }: { c: Candidate }) {
  // Local to Detail so it resets to "text" whenever the selection changes
  // (Detail is remounted via key={current.id} in Employer).
  const [cvMode, setCvMode] = useState<'text' | 'pdf'>('text');
  const color = AVA[c.status] || 'var(--fg3)';
  const isProc = c.status === 'processing';
  const human = c.decidedBy === 'human';
  const verdictCopy: Partial<Record<Status, [string, string, string]>> = {
    review: [
      'Maybe — needs your decision',
      'The workflow paused for a human',
      c.summary || 'This one is borderline, so Step Functions handed it to you. Read the CV below, then approve or reject.',
    ],
    accepted: [
      'Accepted',
      human ? 'You approved this candidate' : 'Auto-accepted by the workflow',
      'An acceptance email is on its way to the candidate.',
    ],
    rejected: [
      'Rejected',
      human ? 'You declined this candidate' : 'Auto-rejected by the workflow',
      'A rejection email is on its way to the candidate.',
    ],
    deciding: [
      'Resuming',
      'Sending your decision back to Step Functions…',
      'Releasing the held task token so the execution can finish.',
    ],
  };
  const vc = verdictCopy[c.status] || verdictCopy.review!;

  return (
    <div className="detail-inner">
      <div className="d-hd">
        <div className="avatar" style={{ background: color }}>
          {initialsOf(c.name)}
        </div>
        <div className="who">
          <h1>
            {c.name}
            {c.isSelf && <span className="self">your application</span>}
          </h1>
          <div className="meta">
            <span>{c.role}</span>
            <span className="fn">{c.fileName}</span>
          </div>
        </div>
      </div>

      {!isProc && (
        <div className={'verdict ' + c.status}>
          <div className="v-ic" style={{ background: 'var(--bg2)' }}>
            <span style={{ color }}>
              <VIcon status={c.status} />
            </span>
          </div>
          <div className="vtext">
            <p className="lab">{vc[0]}</p>
            <h3>{vc[1]}</h3>
            <p>{vc[2]}</p>
            {(c.status === 'accepted' || c.status === 'rejected') && c.email && (
              <div className="email-line">
                <svg viewBox="0 0 24 24">
                  <path d="M4 6h16v12H4zM4 7l8 6 8-6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>
                  SES → <b>{c.email}</b>
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {c.status === 'review' && (
        <>
          <div className="decide">
            <button className="btn moss" onClick={() => resumeWithDecision(c.id, 'accept')}>
              <svg viewBox="0 0 24 24">
                <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Approve &amp; advance
            </button>
            <button className="btn danger" onClick={() => resumeWithDecision(c.id, 'reject')}>
              <svg viewBox="0 0 24 24">
                <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Reject
            </button>
          </div>
          <div className="decide-note">
            <span
              className="blink"
              style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--clay)', display: 'inline-block' }}
            ></span>
            Either choice resumes the paused execution via SendTaskSuccess
          </div>
        </>
      )}

      {/* workflow graph */}
      <div className="block">
        <p className="hd">Step Functions execution</p>
        <StateMachine machine={c.machine} caption={false} token={true} />
      </div>

      {/* full CV */}
      <div className="block">
        <p className="hd">The résumé</p>
        <div className="cv-tools">
          <div className="seg">
            <button className={cvMode === 'text' ? 'on' : ''} onClick={() => setCvMode('text')}>
              Extracted text
            </button>
            <button
              className={cvMode === 'pdf' ? 'on' : ''}
              onClick={() => setCvMode('pdf')}
              disabled={!c.fileURL}
              style={!c.fileURL ? { opacity: 0.45, cursor: 'default' } : undefined}
            >
              Original PDF
            </button>
          </div>
        </div>
        <div className="cv-doc">
          {cvMode === 'pdf' && c.fileURL ? (
            <iframe src={c.fileURL} title="résumé"></iframe>
          ) : c.extractedText ? (
            <pre>{c.extractedText}</pre>
          ) : (
            <div className="cv-empty">No text was extracted from this file.</div>
          )}
        </div>
      </div>
    </div>
  );
}
