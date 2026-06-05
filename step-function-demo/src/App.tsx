/* App.tsx — shell: tab switch, store subscription, cross-tab toast. */
import { useEffect, useRef, useState } from 'react';
import { Candidate } from './components/Candidate';
import { Employer } from './components/Employer';
import { setTab, useStore } from './lib/backend';
import type { Status } from './lib/backend';

function CandIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path d="M12 12a4 4 0 100-8 4 4 0 000 8zM5 20c0-3.3 3.1-5 7-5s7 1.7 7 5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function EmpIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path d="M4 7h16v13H4zM8 7V4h8v3M4 12h16" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface ToastData {
  text: string;
  color: string;
}

function Toast({ data, onClose }: { data: ToastData; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, 6000);
    return () => clearTimeout(t);
  }, [data, onClose]);
  return (
    <div className="toast">
      <span className="tdot" style={{ background: data.color }}></span>
      <span>{data.text}</span>
      <button onClick={onClose}>×</button>
    </div>
  );
}

function App() {
  const state = useStore();
  const tab = state.activeTab;
  const reviewCount = state.candidates.filter((c) => c.status === 'review').length;

  // cross-tab toast: watch self-application status transitions
  const prev = useRef<Record<string, Status>>({});
  const [toast, setToast] = useState<ToastData | null>(null);
  useEffect(() => {
    const map: Record<string, Status> = {};
    state.candidates.forEach((c) => {
      map[c.id] = c.status;
      const was = prev.current[c.id];
      if (was && was !== c.status && c.isSelf) {
        if (c.status === 'review')
          setToast({ text: 'Borderline match — sent to the employer for review.', color: 'var(--clay)' });
        else if (c.status === 'accepted' && c.decidedBy === 'human')
          setToast({ text: 'An employer approved your application.', color: 'var(--moss)' });
        else if (c.status === 'rejected' && c.decidedBy === 'human')
          setToast({ text: 'An employer declined your application.', color: '#9A968C' });
      }
    });
    prev.current = map;
  }, [state.candidates]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="glyph">
            <img src="/assets/anthropic-glyph.svg" alt="" />
          </div>
          <div className="wd">
            <b>Aperture</b>
            <span>résumé screening</span>
          </div>
        </div>

        <div className="tabs">
          <button className={'tab' + (tab === 'candidate' ? ' on' : '')} onClick={() => setTab('candidate')}>
            <CandIcon /> Candidate
          </button>
          <button className={'tab' + (tab === 'employer' ? ' on' : '')} onClick={() => setTab('employer')}>
            <EmpIcon /> Employer
            {reviewCount > 0 && <span className="dot" title={reviewCount + ' awaiting review'}></span>}
          </button>
        </div>

        <div className="aws-chip">
          <img src="/assets/step-functions.jpg" alt="AWS Step Functions" />
          <span>
            powered by <b>Step Functions</b>
          </span>
        </div>
      </header>

      <div className="stage">{tab === 'candidate' ? <Candidate state={state} /> : <Employer state={state} />}</div>

      {toast && <Toast data={toast} onClose={() => setToast(null)} />}
    </div>
  );
}

export default App;
