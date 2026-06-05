# Backend — Step Functions Résumé Screening

A small **FastAPI** service that sits behind the React demo. It does the one job
the frontend's `backend.ts` marks as "REAL VERSION": take the candidate's
résumé, put it in **Amazon S3**, and drive the **AWS Step Functions** screening
workflow — including the human-in-the-loop resume.

It is built so it **runs out of the box with no AWS account** (local mode), and
becomes a real cloud client the moment you set a couple of environment variables.
Perfect for showing the class both "the shape of the code" and "the real thing."

## The flow this backend supports

```
Candidate uploads résumé
  → POST /api/intake          ──►  S3  (PUT object)
                                    │
                                    └─ ObjectCreated event triggers ↓
  Step Functions state machine
     1. Textract     extract text
     2. Bedrock ×3   score Skills / Experience / Writing (parallel)
     3. Lambda       aggregate the scores
     4. Choice       accept · maybe · reject
     5a accept/reject → SES email → done
     5b maybe         → waitForTaskToken: PAUSE for a human
  Employer approves / rejects
  → POST /api/decision        ──►  SendTaskSuccess(taskToken) resumes execution
```

## Endpoints

| Method | Path                      | Purpose                                              |
|--------|---------------------------|------------------------------------------------------|
| GET    | `/api/health`             | Liveness + whether S3 / Step Functions are wired     |
| POST   | `/api/intake`             | Upload a résumé → S3 → start the state machine        |
| POST   | `/api/intake/presign`     | Get a presigned S3 PUT URL (browser-direct upload)   |
| GET    | `/api/executions`         | List executions (employer dashboard)                 |
| GET    | `/api/executions/{id}`    | Poll one execution's status                          |
| POST   | `/api/decision`           | Human-in-the-loop: resume a paused execution         |

Interactive docs (Swagger UI) are auto-generated at <http://127.0.0.1:8000/docs>.

## Run it

```powershell
cd server
python -m venv .venv
.\.venv\Scripts\Activate.ps1        # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python run.py                       # → http://127.0.0.1:8000
```

With nothing else configured you're in **local mode**: uploads land in
`./uploads`, executions are kept in memory. The whole demo works.

### Quick test

```powershell
# health
curl http://127.0.0.1:8000/api/health

# upload a résumé
curl -X POST http://127.0.0.1:8000/api/intake -F "file=@C:\path\to\resume.pdf"
```

## Going real (AWS)

Copy `.env.example` to `.env` and fill in:

```
S3_BUCKET=my-careers-intake-bucket
STATE_MACHINE_ARN=arn:aws:states:us-east-1:123456789012:stateMachine:ResumeScreening
```

Credentials come from the standard boto3 chain (`aws configure`, env vars, or an
instance/role). No code changes — the same endpoints now hit real S3 and Step
Functions. `GET /api/health` will report `s3_enabled` / `step_functions_enabled`
as `true`.

## Wiring the frontend to it

The React app (`../step-function-demo`) currently mocks everything inside
`src/lib/backend.ts`. To point it here, replace the three marked sections with
`fetch` calls:

```ts
// startExecution → POST /api/intake (multipart)
const fd = new FormData();
fd.append("file", file);
const res = await fetch("http://127.0.0.1:8000/api/intake", { method: "POST", body: fd });
const { execution_id } = await res.json();

// resumeWithDecision → POST /api/decision
await fetch("http://127.0.0.1:8000/api/decision", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ execution_id: id, decision }),
});
```

CORS for the Vite dev server (`http://localhost:5173`) is already enabled.

## Layout

```
server/
├─ app/
│  ├─ main.py      FastAPI app + routes
│  ├─ config.py    settings (env / .env) — all AWS values optional
│  ├─ models.py    request/response schemas
│  ├─ aws.py       S3 + Step Functions boundary (real call or local fallback)
│  └─ store.py     in-memory execution registry for the demo
├─ run.py          `python run.py` launcher
├─ requirements.txt
└─ .env.example
```
