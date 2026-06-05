/* ============================================================================
 *  backend.ts  —  STORE + ORCHESTRATION (now wired to the FastAPI backend)
 * ----------------------------------------------------------------------------
 *  The real data flow, end to end:
 *
 *    Candidate stages a PDF and presses "Send"
 *      →  POST /api/intake            — file is uploaded to S3, the Step
 *                                       Functions execution starts (status:
 *                                       processing). We adopt the backend's
 *                                       executionId as this candidate's id.
 *      →  (client-side "Textract")    — extract the PDF text in the browser
 *      →  (client-side "Bedrock")     — score / classify the CV
 *      →  PUT /api/executions/{id}/result  — report the verdict to the backend
 *                                       (this is what the state machine writes
 *                                       in real AWS). accept / maybe / reject.
 *
 *    Employer presses "Refresh"
 *      →  GET /api/executions         — pull the durable state of every
 *                                       execution and render it. The workflow
 *                                       graph is reconstructed from the status.
 *
 *    Employer approves / rejects a "maybe"
 *      →  POST /api/decision          — SendTaskSuccess resumes the execution,
 *                                       then we re-pull to confirm.
 *
 *  Everything degrades gracefully: if the backend is unreachable the demo still
 *  runs locally so a class can see the UI even without the server up.
 * ========================================================================== */

import { useSyncExternalStore } from 'react';
import { extractPdfText } from './pdfExtract';
import { api } from './api';
import type { ApiExecution } from './api';

/* ---- Types --------------------------------------------------------------- */
export type Decision = 'accept' | 'maybe' | 'reject';
export type Status = 'processing' | 'review' | 'deciding' | 'accepted' | 'rejected';
export type Tab = 'candidate' | 'employer';
export type StepKey = 'upload' | 'extract' | 'analyze' | 'score' | 'decision' | 'outcome';
export type StepStatus = 'pending' | 'active' | 'done';
export type Branch = 'accept' | 'review' | 'reject' | null;

export interface Machine {
  statuses: Record<StepKey, StepStatus>;
  branch: Branch;
  paused: boolean;
}

export interface Candidate {
  id: string;
  name: string;
  email: string;
  role: string;
  fileName: string;
  fileURL: string | null;
  extractedText: string;
  status: Status;
  decision: Decision | null;
  summary: string;
  isSelf: boolean;
  createdAt: number;
  machine: Machine;
  /** true once this record has been confirmed by a backend pull. The employer
   *  dashboard shows only synced records — so it stays empty until you Refresh. */
  synced: boolean;
  decidedBy?: 'human';
  decidedAt?: number;
}

export interface Job {
  title: string;
  team: string;
  location: string;
  blurb: string;
  must: string[];
}

export interface FlowStep {
  key: StepKey;
  label: string;
  sub: string;
  icon: string | null;
  parallel?: string[];
}

export interface State {
  activeTab: Tab;
  job: Job;
  currentSubmission: string | null;
  candidates: Candidate[];
  /** employer-dashboard sync bookkeeping */
  refreshing: boolean;
  lastSync: number | null;
  syncError: string | null;
}

interface AnalysisResult {
  name: string;
  email: string;
  decision: Decision;
  summary: string;
}

/* ---- The job every CV is screened against -------------------------------- */
export const JOB: Job = {
  title: 'Senior Backend Engineer',
  team: 'Platform · Serverless',
  location: 'Remote — US / EU',
  blurb:
    'Design and operate event-driven services on AWS. You will own ' +
    'distributed workflows, Lambda fleets, and the data plane behind them.',
  must: [
    '5+ yrs backend',
    'AWS (Lambda, Step Functions, DynamoDB)',
    'Distributed systems',
    'Strong written communication',
  ],
};

/* ---- The state-machine definition, used by the live graph ---------------- */
export const FLOW: FlowStep[] = [
  { key: 'upload', label: 'Upload', sub: 'Amazon S3', icon: '/assets/s3.svg' },
  { key: 'extract', label: 'Extract', sub: 'Textract', icon: '/assets/textract.jpg' },
  {
    key: 'analyze',
    label: 'Analyze',
    sub: 'Bedrock',
    icon: null,
    parallel: ['Skills', 'Experience', 'Writing'],
  },
  { key: 'score', label: 'Aggregate', sub: 'Lambda', icon: '/assets/lambda.png' },
  { key: 'decision', label: 'Decision', sub: 'Choice', icon: null },
  { key: 'outcome', label: 'Notify', sub: 'SES email', icon: '/assets/gmail.webp' },
];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const uid = () => 'local-' + Math.random().toString(36).slice(2, 9);
const now = () => Date.now();

/* ======================================================================== *
 *  STORE  —  single source of truth shared by both tabs
 * ======================================================================== */
const listeners = new Set<() => void>();
let state: State = {
  activeTab: 'candidate',
  job: JOB,
  currentSubmission: null, // id of the résumé uploaded in the live candidate session
  candidates: [],
  refreshing: false,
  lastSync: null,
  syncError: null,
};

function emit() {
  listeners.forEach((l) => l());
  persist();
}
export function getState(): State {
  return state;
}
export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function setTab(tab: Tab) {
  state = { ...state, activeTab: tab };
  emit();
}
export function clearSubmission() {
  state = { ...state, currentSubmission: null };
  emit();
}

type Patch = Partial<Candidate> | ((c: Candidate) => Partial<Candidate>);
function patchCandidate(id: string, patch: Patch) {
  state = {
    ...state,
    candidates: state.candidates.map((c) =>
      c.id === id ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c,
    ),
  };
  emit();
}
export function getCandidate(id: string): Candidate | undefined {
  return state.candidates.find((c) => c.id === id);
}

/* React binding — components re-render on any store change. */
export function useStore(): State {
  return useSyncExternalStore(subscribe, getState, getState);
}

/* localStorage persistence (metadata + extracted text survive reload; live PDF
   object URLs and the synced flag do not — the employer must Refresh again). */
const LS_KEY = 'cvflow.v3';
function persist() {
  try {
    const slim = {
      activeTab: state.activeTab,
      currentSubmission: state.currentSubmission,
      candidates: state.candidates.map((c) => ({ ...c, fileURL: null })),
    };
    localStorage.setItem(LS_KEY, JSON.stringify(slim));
  } catch {
    /* ignore quota / private mode */
  }
}
function hydrate() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Partial<State>;
    if (saved && Array.isArray(saved.candidates) && saved.candidates.length) {
      // never restore a candidate stuck mid-processing; force a fresh Refresh by
      // clearing the synced flag so the employer dashboard starts empty.
      const cleaned = saved.candidates
        .filter((c) => c.status !== 'processing')
        .map((c) => ({ ...c, synced: false }));
      const subId = cleaned.some((c) => c.id === saved.currentSubmission)
        ? saved.currentSubmission ?? null
        : null;
      state = {
        ...state,
        activeTab: saved.activeTab || 'candidate',
        currentSubmission: subId,
        candidates: cleaned,
      };
    }
  } catch {
    /* ignore */
  }
}
hydrate();

/* ======================================================================== *
 *  helpers — per-candidate state-machine progress object
 * ======================================================================== */
function freshMachine(): Machine {
  return {
    statuses: {
      upload: 'pending',
      extract: 'pending',
      analyze: 'pending',
      score: 'pending',
      decision: 'pending',
      outcome: 'pending',
    },
    branch: null,
    paused: false,
  };
}
function setMachine(id: string, mutate: (m: Machine) => void) {
  patchCandidate(id, (c) => {
    const m: Machine = { ...c.machine, statuses: { ...c.machine.statuses } };
    mutate(m);
    return { machine: m };
  });
}

/** Reconstruct the workflow graph from a pulled status — the employer never saw
 *  the live animation, so we infer where the execution stands from its state. */
function machineFromStatus(status: Status, decision: Decision | null): Machine {
  const all = (s: StepStatus): Record<StepKey, StepStatus> => ({
    upload: s,
    extract: s,
    analyze: s,
    score: s,
    decision: s,
    outcome: s,
  });
  if (status === 'processing') {
    return {
      statuses: {
        upload: 'done',
        extract: 'done',
        analyze: 'done',
        score: 'active',
        decision: 'pending',
        outcome: 'pending',
      },
      branch: null,
      paused: false,
    };
  }
  if (status === 'review') {
    return {
      statuses: { ...all('done'), outcome: 'pending' },
      branch: 'review',
      paused: true,
    };
  }
  if (status === 'deciding') {
    return {
      statuses: { ...all('done'), outcome: 'active' },
      branch: decision === 'reject' ? 'reject' : 'accept',
      paused: false,
    };
  }
  // accepted | rejected — terminal
  return {
    statuses: all('done'),
    branch: status === 'accepted' ? 'accept' : 'reject',
    paused: false,
  };
}

/* ======================================================================== *
 *  ①  START EXECUTION  —  the candidate pressed "Send"
 * ======================================================================== */
export function startExecution(file: File | null, fileURL: string | null): string {
  const tempId = uid();
  const candidate: Candidate = {
    id: tempId,
    name: 'Your application',
    email: '',
    role: JOB.title,
    fileName: file ? file.name : 'resume.pdf',
    fileURL: fileURL || null,
    extractedText: '',
    status: 'processing',
    decision: null,
    summary: '',
    isSelf: true,
    createdAt: now(),
    machine: freshMachine(),
    synced: false,
  };
  state = { ...state, currentSubmission: tempId, candidates: [candidate, ...state.candidates] };
  emit();
  void runExecution(tempId, file); // fire-and-forget; UI follows the store
  return tempId;
}

/** Swap a candidate's temporary local id for the backend's executionId. */
function adoptBackendId(tempId: string, realId: string) {
  state = {
    ...state,
    currentSubmission: state.currentSubmission === tempId ? realId : state.currentSubmission,
    candidates: state.candidates.map((c) => (c.id === tempId ? { ...c, id: realId } : c)),
  };
  emit();
}

async function runExecution(tempId: string, file: File | null) {
  /* 1 ─ S3 upload + start the state machine (the real backend call) */
  setMachine(tempId, (m) => {
    m.statuses.upload = 'active';
  });

  let id = tempId;
  try {
    if (file) {
      const res = await api.intake(file, { role: JOB.title });
      adoptBackendId(tempId, res.execution_id);
      id = res.execution_id;
    } else {
      await sleep(600);
    }
  } catch (err) {
    // Backend down — keep going locally so the class still sees the flow.
    console.warn('[intake] backend unreachable, running locally:', err);
    await sleep(600);
  }
  setMachine(id, (m) => {
    m.statuses.upload = 'done';
    m.statuses.extract = 'active';
  });

  /* 2 ─ Textract: pull text out of the PDF (genuinely real, in the browser) */
  let text = '';
  try {
    if (file) text = await extractPdfText(file);
  } catch {
    /* leave text empty — the analyzer falls back to a heuristic */
  }
  patchCandidate(id, { extractedText: text });
  await sleep(450);
  setMachine(id, (m) => {
    m.statuses.extract = 'done';
    m.statuses.analyze = 'active';
  });

  /* 3 ─ Bedrock ×3 in parallel → real LLM scoring (client-side stand-in) */
  const result = await analyzeCV(text, file ? file.name : '');
  await sleep(400);
  setMachine(id, (m) => {
    m.statuses.analyze = 'done';
    m.statuses.score = 'active';
  });

  /* 4 ─ Lambda aggregate + report the verdict back to the backend */
  patchCandidate(id, {
    name: result.name || 'Unknown candidate',
    email: result.email || '',
    summary: result.summary,
    decision: result.decision,
  });
  try {
    if (id !== tempId) {
      await api.reportResult(id, {
        decision: result.decision,
        name: result.name,
        email: result.email,
        summary: result.summary,
        extracted_text: text,
      });
    }
  } catch (err) {
    console.warn('[reportResult] backend unreachable:', err);
  }
  await sleep(550);
  setMachine(id, (m) => {
    m.statuses.score = 'done';
    m.statuses.decision = 'active';
  });

  /* 5 ─ Choice state → route */
  await sleep(650);
  if (result.decision === 'accept') {
    setMachine(id, (m) => {
      m.statuses.decision = 'done';
      m.branch = 'accept';
      m.statuses.outcome = 'active';
    });
    await sleep(600);
    setMachine(id, (m) => {
      m.statuses.outcome = 'done';
    });
    patchCandidate(id, { status: 'accepted' });
  } else if (result.decision === 'reject') {
    setMachine(id, (m) => {
      m.statuses.decision = 'done';
      m.branch = 'reject';
      m.statuses.outcome = 'active';
    });
    await sleep(600);
    setMachine(id, (m) => {
      m.statuses.outcome = 'done';
    });
    patchCandidate(id, { status: 'rejected' });
  } else {
    /* maybe → waitForTaskToken: pause for a human, surface in employer inbox */
    setMachine(id, (m) => {
      m.statuses.decision = 'done';
      m.branch = 'review';
      m.paused = true;
    });
    patchCandidate(id, { status: 'review' });
  }
}

/* ======================================================================== *
 *  ②  REFRESH  —  pull the durable execution state from the backend.
 *  This is what the employer "Refresh" button calls.
 * ======================================================================== */
export async function refreshExecutions(): Promise<void> {
  state = { ...state, refreshing: true };
  emit();
  try {
    const records = await api.listExecutions();
    mergeFromBackend(records);
    state = { ...state, refreshing: false, lastSync: now(), syncError: null };
    emit();
  } catch (err) {
    console.warn('[refresh] backend unreachable:', err);
    state = {
      ...state,
      refreshing: false,
      lastSync: now(),
      syncError: 'Could not reach the backend at ' + api.baseUrl,
    };
    emit();
  }
}

function fromRecord(r: ApiExecution, local?: Candidate): Candidate {
  return {
    id: r.execution_id,
    name: r.name || local?.name || 'Your application',
    email: r.email || local?.email || '',
    role: r.role || JOB.title,
    fileName: r.file_name || local?.fileName || 'resume.pdf',
    fileURL: local?.fileURL ?? null, // blob URLs only exist in the tab that uploaded
    extractedText: r.extracted_text || local?.extractedText || '',
    status: r.status,
    decision: r.decision,
    summary: r.summary || local?.summary || '',
    isSelf: local?.isSelf ?? r.execution_id === state.currentSubmission,
    createdAt: r.created_at ? r.created_at * 1000 : local?.createdAt ?? now(),
    machine: machineFromStatus(r.status, r.decision),
    synced: true,
    decidedBy: local?.decidedBy,
    decidedAt: local?.decidedAt,
  };
}

function mergeFromBackend(records: ApiExecution[]) {
  const localById = new Map(state.candidates.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const merged: Candidate[] = [];

  for (const r of records) {
    seen.add(r.execution_id);
    const local = localById.get(r.execution_id);
    // Don't clobber a candidate that is still animating in this tab — just mark
    // it as synced so it shows up in the employer dashboard.
    if (local && local.status === 'processing') {
      merged.push({ ...local, synced: true });
    } else {
      merged.push(fromRecord(r, local));
    }
  }
  // Keep local-only candidates (e.g. created pre-intake, or while offline).
  for (const c of state.candidates) {
    if (!seen.has(c.id)) merged.push(c);
  }
  merged.sort((a, b) => b.createdAt - a.createdAt);
  state = { ...state, candidates: merged };
  emit();
}

/* ======================================================================== *
 *  ③  RESUME WITH DECISION  —  the human-in-the-loop callback
 * ======================================================================== */
export async function resumeWithDecision(id: string, decision: 'accept' | 'reject') {
  const c = getCandidate(id);
  if (!c || c.status !== 'review') return;
  setMachine(id, (m) => {
    m.paused = false;
    m.branch = decision;
    m.statuses.outcome = 'active';
  });
  patchCandidate(id, { status: 'deciding', decidedBy: 'human', decidedAt: now() });

  try {
    await api.decide(id, decision); // → SendTaskSuccess(taskToken)
  } catch (err) {
    console.warn('[decision] backend unreachable:', err);
  }

  await sleep(650);
  setMachine(id, (m) => {
    m.statuses.outcome = 'done';
  });
  patchCandidate(id, { status: decision === 'accept' ? 'accepted' : 'rejected' });
}

/* ======================================================================== *
 *  CV ANALYSIS  —  Bedrock stand-in. Uses the built-in Claude helper when
 *  available; falls back to a deterministic heuristic so the demo still works
 *  fully offline / outside the host.
 * ======================================================================== */
interface ClaudeHelper {
  complete: (opts: { messages: { role: string; content: string }[] }) => Promise<string>;
}
function getClaude(): ClaudeHelper | undefined {
  return (window as unknown as { claude?: ClaudeHelper }).claude;
}

async function analyzeCV(text: string, fileName: string): Promise<AnalysisResult> {
  const clipped = (text || '').replace(/\s+/g, ' ').trim().slice(0, 6000);
  const claude = getClaude();
  if (claude && clipped.length > 40) {
    try {
      return await analyzeWithClaude(claude, clipped);
    } catch {
      /* fall through to heuristic */
    }
  }
  return heuristicAnalyze(clipped, fileName);
}

async function analyzeWithClaude(claude: ClaudeHelper, text: string): Promise<AnalysisResult> {
  const prompt = `You are an automated résumé screener for this role:
TITLE: ${JOB.title}
MUST-HAVES: ${JOB.must.join('; ')}
CONTEXT: ${JOB.blurb}

Decide whether to ACCEPT, REJECT, or flag as MAYBE (borderline — needs a human).
Reply with ONLY a JSON object, no prose, no markdown fences, in exactly this shape:
{
  "name": "candidate full name, or 'Unknown candidate'",
  "email": "email if present else ''",
  "decision": "accept" | "maybe" | "reject",
  "summary": "one short sentence explaining the call, <=20 words"
}
Decision rubric — lean on MAYBE for anything in between:
- "accept": clearly meets the must-haves with relevant depth (e.g. 5+ yrs, real
  AWS Step Functions / Lambda ownership, distributed-systems work).
- "reject": clearly the wrong fit — a different discipline (e.g. pure frontend,
  design, non-engineering), or almost no overlap with the must-haves.
- "maybe": a relevant engineer who is close but not clear-cut — one or two gaps a
  human should weigh, such as slightly under the years bar, only partial/AWS-side-
  project experience, unclear seniority, or strong in some must-haves and thin in
  others. When you are torn between accept and reject, choose "maybe".

RÉSUMÉ:
"""${text}"""`;
  const raw = await claude.complete({ messages: [{ role: 'user', content: prompt }] });
  const json = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as {
    name?: string;
    email?: string;
    decision?: string;
    summary?: string;
  };
  let decision = (json.decision || '').toLowerCase() as Decision;
  if (!['accept', 'maybe', 'reject'].includes(decision)) decision = 'maybe';
  return {
    name: json.name && !/unknown/i.test(json.name) ? json.name : 'Unknown candidate',
    email: json.email || '',
    decision,
    summary: json.summary || '',
  };
}

/* Deterministic fallback — keyword density vs. the must-haves */
function heuristicAnalyze(text: string, fileName: string): AnalysisResult {
  const t = (text || '').toLowerCase();
  const hit = (words: string[]) => words.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
  const skills = bounded(
    38 +
      hit([
        'aws',
        'lambda',
        'step functions',
        'dynamodb',
        'kubernetes',
        'python',
        'go',
        'java',
        'serverless',
        'terraform',
      ]) *
        8,
  );
  const experience = bounded(
    40 +
      hit(['senior', 'lead', 'architect', 'years', 'scaled', 'production', 'distributed', 'on-call']) *
        8,
  );
  const writing = bounded(
    50 + Math.min(30, Math.round((text.length / 1400) * 10)) + hit(['led', 'wrote', 'designed', 'mentored']) * 3,
  );
  const overall = Math.round((skills + experience + writing) / 3);
  const decision: Decision = overall >= 80 ? 'accept' : overall >= 50 ? 'maybe' : 'reject';
  const nameGuess =
    guessName(text) || (fileName ? fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') : 'Unknown candidate');
  return {
    name: titleCase(nameGuess),
    email: (text.match(/[\w.+-]+@[\w.-]+\.\w+/) || [''])[0],
    decision,
    summary:
      decision === 'accept'
        ? 'Strong, relevant background — clear advance.'
        : decision === 'maybe'
          ? 'Promising but borderline against the must-haves.'
          : 'Limited overlap with the core requirements.',
  };
}
function bounded(n: number) {
  return Math.max(5, Math.min(98, Math.round(n)));
}
function guessName(text: string): string {
  const first = (text || '').split('\n').map((l) => l.trim()).filter(Boolean)[0] || '';
  if (/^[A-Za-z][A-Za-z.'-]+(?:\s+[A-Za-z][A-Za-z.'-]+){1,2}$/.test(first) && first.length < 40) return first;
  return '';
}
function titleCase(s: string): string {
  return (s || '').replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}
