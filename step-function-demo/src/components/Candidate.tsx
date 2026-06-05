/* Candidate.tsx — drag-drop upload → live processing → result. */
import { useRef, useState } from 'react';
import { StateMachine } from './StateMachine';
import { clearSubmission, startExecution } from '../lib/backend';
import type { Candidate as CandidateType, Machine, State, StepKey } from '../lib/backend';

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path d="M12 16V4M7 9l5-5 5 5M5 20h14" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const PROC_LABEL: Record<StepKey, string> = {
  upload: 'Uploading your résumé to Amazon S3…',
  extract: 'Extracting the text with Textract…',
  analyze: 'Scoring skills, experience & writing…',
  score: 'Aggregating the result…',
  decision: 'Making a decision…',
  outcome: 'Finishing up…',
};

function activeKey(machine: Machine): StepKey | undefined {
  const order: StepKey[] = ['upload', 'extract', 'analyze', 'score', 'decision', 'outcome'];
  return order.find((k) => machine.statuses[k] === 'active');
}

interface Staged {
  file: File;
  url: string | null;
}

export function Candidate({ state }: { state: State }) {
  const [over, setOver] = useState(false);
  const [staged, setStaged] = useState<Staged | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const job = state.job;
  const currentId = state.currentSubmission;
  const mine = currentId ? state.candidates.find((c) => c.id === currentId) : null;

  function handleFiles(files: FileList | null) {
    const file = files && files[0];
    if (!file) return;
    let url: string | null = null;
    try {
      url = URL.createObjectURL(file);
    } catch {
      /* ignore */
    }
    // Stage the file — the candidate must press "Send" to actually apply.
    setStaged({ file, url });
  }

  function send() {
    if (!staged) return;
    startExecution(staged.file, staged.url); // → POST /api/intake on the backend
    setStaged(null);
  }

  function clearStaged() {
    if (staged?.url) {
      try {
        URL.revokeObjectURL(staged.url);
      } catch {
        /* ignore */
      }
    }
    setStaged(null);
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setOver(false);
    handleFiles(e.dataTransfer.files);
  }

  function reset() {
    clearSubmission();
  }

  /* ---------- IDLE: job posting + dropzone ---------- */
  if (!mine) {
    return (
      <div className="cand">
        <div className="cand-job">
          <p className="eyebrow">Now hiring · we’re reviewing applications</p>
          <h1>{job.title}</h1>
          <div className="job-meta">
            <span className="chip">{job.team}</span>
            <span className="chip">{job.location}</span>
            <span className="chip">Full-time</span>
          </div>
          <p className="lead">{job.blurb}</p>
          <div className="must">
            {job.must.map((m) => (
              <span key={m}>{m}</span>
            ))}
          </div>
        </div>

        {staged ? (
          /* ---- file chosen: confirm + press Send ---- */
          <div className="drop staged">
            <div className="staged-file">
              <div className="file-ic">PDF</div>
              <div className="staged-meta">
                <div className="fn">{staged.file.name}</div>
                <div className="sub">{(staged.file.size / 1024).toFixed(0)} KB · ready to submit</div>
              </div>
            </div>
            <h3>Send your application?</h3>
            <p>We’ll upload it to Amazon S3 and run the screening workflow.</p>
            <div className="staged-actions">
              <button className="btn clay" onClick={send}>
                <svg viewBox="0 0 24 24">
                  <path d="M4 12l16-8-6 16-3-7-7-1z" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                Send application
              </button>
              <button className="btn ghost" onClick={clearStaged}>
                Choose a different file
              </button>
            </div>
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.txt,.doc,.docx"
              hidden
              onChange={(e) => handleFiles(e.target.files)}
            />
          </div>
        ) : (
          /* ---- empty dropzone ---- */
          <div
            className={'drop' + (over ? ' over' : '')}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
            onClick={() => inputRef.current && inputRef.current.click()}
          >
            <div className="ic">
              <UploadIcon />
            </div>
            <h3>Drop your résumé to apply</h3>
            <p>PDF preferred · we read it automatically — no forms to fill</p>
            <button
              className="btn clay"
              onClick={(e) => {
                e.stopPropagation();
                inputRef.current?.click();
              }}
            >
              <svg viewBox="0 0 24 24">
                <path d="M12 16V4M7 9l5-5 5 5M5 20h14" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Choose a file
            </button>
            <p className="or">or drag it anywhere in this box</p>
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.txt,.doc,.docx"
              hidden
              onChange={(e) => handleFiles(e.target.files)}
            />
          </div>
        )}
        <p className="foot-note">
          <img src="/assets/step-functions.jpg" alt="" />
          Screened by an automated AWS Step Functions workflow
        </p>
      </div>
    );
  }

  /* ---------- ACTIVE: processing or result ---------- */
  const m = mine.machine;
  const ak = activeKey(m);
  const isProc = mine.status === 'processing';

  return (
    <div className="cand">
      <div className="panel">
        <div className="panel-hd">
          <div className="file-ic">PDF</div>
          <div>
            <div className="fn">{mine.fileName}</div>
            <div className="sub">s3://careers-intake/{mine.id}.pdf</div>
          </div>
          <div className="spacer"></div>
          {isProc && <div className="proc-status">{(ak && PROC_LABEL[ak]) || 'Working…'}</div>}
        </div>

        {/* result hero (once terminal or under review) */}
        {!isProc && <ResultHero c={mine} />}

        <div className="panel-bd">
          <StateMachine machine={m} />
        </div>
      </div>

      {!isProc && mine.status !== 'review' && (
        <div style={{ textAlign: 'center', marginTop: 22 }}>
          <button className="btn ghost" onClick={reset}>
            Screen another résumé
          </button>
        </div>
      )}
    </div>
  );
}

function ResultHero({ c }: { c: CandidateType }) {
  const s = c.status;
  if (s === 'accepted') {
    return (
      <div className="result">
        <div className="seal ok">
          <svg viewBox="0 0 24 24">
            <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2>You’re moving forward 🎉</h2>
        <p>
          Your application for <b>{c.role}</b> cleared the automated screen. We’ll be in touch about next steps shortly.
        </p>
        <div className="nextbox">
          <div className="nx-ic" style={{ background: 'var(--moss-tint)' }}>
            <svg viewBox="0 0 24 24" style={{ stroke: 'var(--moss-ink)' }}>
              <path d="M4 6h16v12H4zM4 7l8 6 8-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div>
            <b>Check your inbox</b>
            <p>An acceptance email is on its way{c.decidedBy === 'human' ? ' after a reviewer confirmed your application.' : '.'}</p>
          </div>
        </div>
      </div>
    );
  }
  if (s === 'rejected') {
    return (
      <div className="result">
        <div className="seal no">
          <svg viewBox="0 0 24 24">
            <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2>Not moving forward this time</h2>
        <p>
          Thank you for applying for <b>{c.role}</b>. After review, we won’t be advancing your application — but we’re
          grateful you took the time.
        </p>
      </div>
    );
  }
  if (s === 'deciding') {
    return (
      <div className="result">
        <div className="seal wait">
          <svg viewBox="0 0 24 24">
            <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2>A reviewer is finalizing your application</h2>
        <p>Hang tight — your decision is being confirmed right now.</p>
      </div>
    );
  }
  // review
  return (
    <div className="result">
      <div className="seal wait">
        <svg viewBox="0 0 24 24">
          <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      <h2>Your application is under review</h2>
      <p>
        You’re a borderline match, so a human reviewer is taking a closer look. The workflow is paused, holding your
        place until they decide.
      </p>
    </div>
  );
}
