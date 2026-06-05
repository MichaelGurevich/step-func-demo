# AWS Step Functions — Résumé Screening Demo

An end-to-end demo of an AI-powered résumé screening pipeline built with AWS Step Functions, showing both the "shape of the code" (local mode, no AWS account needed) and a real cloud deployment.

## Architecture

```
Candidate uploads résumé
  → FastAPI (POST /api/intake)  →  S3
                                    └─ triggers ↓
  Step Functions state machine
     1. Textract      — extract text
     2. Bedrock ×3    — score Skills / Experience / Writing (parallel)
     3. Lambda        — aggregate scores
     4. Choice        — accept · maybe · reject
     5a accept/reject → SES email → done
     5b maybe         → waitForTaskToken → pause for human review
  Employer approves/rejects
  → FastAPI (POST /api/decision)  →  SendTaskSuccess  →  resumes execution
```

## Repo layout

```
step-function-demo/   React + TypeScript (Vite) — interactive UI
server/               FastAPI — S3 intake, Step Functions orchestration
```

## Quick start

**Frontend**
```bash
cd step-function-demo
npm install
npm run dev          # → http://localhost:5173
```

**Backend**
```powershell
cd server
python -m venv .venv
.\.venv\Scripts\Activate.ps1   # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python run.py                  # → http://127.0.0.1:8000
```

With no environment variables set, everything runs in **local mode** (uploads stored in `./uploads`, executions in memory). The full UI flow works without an AWS account.

## Going real (AWS)

Copy `server/.env.example` → `server/.env` and fill in:

```
S3_BUCKET=<your-bucket>
STATE_MACHINE_ARN=arn:aws:states:<region>:<account>:stateMachine:<name>
```

Credentials are picked up from the standard boto3 chain (`aws configure`, env vars, or an IAM role). No code changes required.

See [`server/README.md`](server/README.md) for full API docs and endpoint reference.
