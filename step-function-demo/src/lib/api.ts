/* ============================================================================
 *  api.ts  —  the HTTP client for the FastAPI backend (../../server).
 * ----------------------------------------------------------------------------
 *  Thin fetch wrappers, one per endpoint. The base URL defaults to the local
 *  FastAPI server and can be overridden with a Vite env var:
 *      VITE_API_URL=https://my-api.example.com   (put it in a .env file)
 *  Every call returns parsed JSON or throws — callers in backend.ts decide how
 *  to degrade if the server is unreachable.
 * ========================================================================== */

const BASE: string =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ||
  'http://127.0.0.1:8000';

/* ---- wire types (snake_case, mirror the FastAPI models) ------------------ */
export interface ApiExecution {
  execution_id: string;
  execution_arn: string | null;
  file_name: string;
  s3_key: string;
  s3_uri: string | null;
  status: 'processing' | 'review' | 'deciding' | 'accepted' | 'rejected';
  decision: 'accept' | 'maybe' | 'reject' | null;
  name: string | null;
  email: string | null;
  role: string | null;
  summary: string | null;
  extracted_text: string | null;
  created_at: number;
  updated_at: number;
}

export interface ApiIntake {
  execution_id: string;
  execution_arn: string | null;
  s3_uri: string | null;
  s3_key: string;
  status: string;
  storage: 's3' | 'local';
  started_step_function: boolean;
}

export interface ApiHealth {
  status: 'ok';
  s3_enabled: boolean;
  step_functions_enabled: boolean;
  region: string;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${res.status} ${res.statusText} — ${body}`);
  }
  return (await res.json()) as T;
}

export const api = {
  baseUrl: BASE,

  /** Is the backend up, and is AWS wired? */
  health(): Promise<ApiHealth> {
    return fetch(`${BASE}/api/health`).then((r) => json<ApiHealth>(r));
  },

  /** ① Upload the résumé → S3 → start the Step Functions execution. */
  intake(file: File, meta: { name?: string; email?: string; role?: string }): Promise<ApiIntake> {
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('name', meta.name ?? '');
    fd.append('email', meta.email ?? '');
    fd.append('role', meta.role ?? '');
    return fetch(`${BASE}/api/intake`, { method: 'POST', body: fd }).then((r) => json<ApiIntake>(r));
  },

  /** ② Report the workflow's verdict for an execution (the state machine's output). */
  reportResult(
    executionId: string,
    result: {
      decision: 'accept' | 'maybe' | 'reject';
      name?: string;
      email?: string;
      summary?: string;
      extracted_text?: string;
    },
  ): Promise<ApiExecution> {
    return fetch(`${BASE}/api/executions/${executionId}/result`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(result),
    }).then((r) => json<ApiExecution>(r));
  },

  /** ③ Pull every execution (what the employer "Refresh" button calls). */
  listExecutions(): Promise<ApiExecution[]> {
    return fetch(`${BASE}/api/executions`).then((r) => json<ApiExecution[]>(r));
  },

  /** Poll a single execution. */
  getExecution(id: string): Promise<ApiExecution> {
    return fetch(`${BASE}/api/executions/${id}`).then((r) => json<ApiExecution>(r));
  },

  /** ④ Human-in-the-loop: resume a paused execution (SendTaskSuccess). */
  decide(executionId: string, decision: 'accept' | 'reject'): Promise<unknown> {
    return fetch(`${BASE}/api/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ execution_id: executionId, decision }),
    }).then((r) => json<unknown>(r));
  },
};
