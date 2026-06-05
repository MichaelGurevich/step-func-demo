# Resume Screener — Lambda Pipeline (instant yes/no)

Python Lambda functions that make up an **AI Resume Screener**, orchestrated by an
**AWS Step Functions** *Express* workflow. A candidate uploads a résumé on
`index.html`; the pipeline runs and returns a **binary yes/no** straight back to the
page. No email, no human-approval step — kept deliberately simple for a demo.

> **Demo front-end:** `index.html` (this folder) is a single-file fake-company
> careers page. **Demo mode** (default, no AWS) simulates the screen and shows a
> YES/NO verdict card; **Live mode** posts the résumé to your API and renders the
> real decision. See [Connect a frontend (`index.html`)](#connect-a-frontend-indexhtml).

```
Candidate uploads PDF (careers page) ──► POST /screen ──► API Gateway ──► screen Lambda
   └─ screen: put PDF in S3 → StartSyncExecution → return the decision
        └─ Express state machine (synchronous):
             [extract_text] ─ Textract
                  ▼  PARALLEL
             [score_skills] [check_experience] [detect_red_flags] ─ OpenAI
                  ▼
             [aggregate_scores] ─ weighted total → "accept" (yes) / "reject" (no)   ◄── END
   ◄── { "decision": "accept" | "reject", "total_score", ... } ── page shows YES / NO
```

---

## What each Lambda does

| Lambda | Purpose | OpenAI? | Env vars |
|--------|---------|:-------:|----------|
| `extract_text` | Textract `detect_document_text` on the S3 PDF → joins LINE blocks into one string | no | none |
| `score_skills` | Scores skills match 0-100 | yes | `OPENAI_API_KEY`, `OPENAI_MODEL` |
| `check_experience` | Scores years of relevant experience 0-100 | yes | `OPENAI_API_KEY`, `OPENAI_MODEL` |
| `detect_red_flags` | Inverted red-flag score (100 = clean) | yes | `OPENAI_API_KEY`, `OPENAI_MODEL` |
| `aggregate_scores` | Weighted average (40/35/25) → **binary** `accept`/`reject` (cutoff 60) | no | none |
| `screen` | API entry point: store the PDF in S3, run the workflow synchronously, return the decision | no | `S3_BUCKET`, `STATE_MACHINE_ARN` |

All functions: **Python 3.11**, handler **`lambda_function.lambda_handler`**, returning
a JSON-serializable dict. `aggregate_scores` is the **last** workflow state — its return
value is what the caller receives.

---

## Step Functions input/output contract

**`extract_text`**
```jsonc
// in
{ "bucket": "resume-screener-demo-mta", "key": "resumes/abc123.pdf" }
// out
{ "bucket": "...", "key": "...", "extracted_text": "John Doe\n5 years..." }
```

**`score_skills` / `check_experience` / `detect_red_flags`** (same shape)
```jsonc
// in  { "extracted_text": "..." }
// out { "score": 78, "reason": "Strong Python and AWS experience." }
```

**`aggregate_scores`** — input is the Parallel state's LIST (skills, experience, red flags):
```jsonc
// in   [ { "score": 78, ... }, { "score": 65, ... }, { "score": 85, ... } ]
// out
{ "decision": "accept", "total_score": 76,
  "skills_score": 78, "skills_reason": "...",
  "experience_score": 65, "experience_reason": "...",
  "red_flags_score": 85, "red_flags_reason": "..." }
```

> `decision` is exactly `accept` or `reject` (lowercase). Cutoff: `total_score >= 60 →
> accept`. Tune `ACCEPT_THRESHOLD` in `aggregate_scores/lambda_function.py`.

**`screen`** — the HTTP entry point (API Gateway proxy):
```jsonc
// in  (request body)  { "filename": "jane.pdf", "pdfBase64": "JVBERi0...", "candidate": {...} }
// out (HTTP 200)      the aggregate_scores object above
```

---

## Environment variables

Set per-Lambda in the Console under **Configuration → Environment variables**.
Nothing is hardcoded — the code reads everything via `os.environ.get()`.

| Key | Used by | Value |
|-----|---------|-------|
| `OPENAI_API_KEY` | the 3 scoring Lambdas | your OpenAI API key |
| `OPENAI_MODEL` | the 3 scoring Lambdas | `gpt-4o-mini` |
| `S3_BUCKET` | `screen` | the bucket résumés are stored in (e.g. `resume-screener-demo-mta`) |
| `STATE_MACHINE_ARN` | `screen` | ARN of the **Express** state machine |

---

## Packaging

> **Prebuilt zips are in `dist/`** — six single-file function zips, ready to upload.

`openai` comes from a **Lambda layer** you attach to the 3 scoring functions, so
**every function zip is just its single file**:

```bash
mkdir -p dist
for fn in extract_text score_skills check_experience detect_red_flags aggregate_scores screen; do
  ( cd "$fn" && zip -q "../dist/$fn.zip" lambda_function.py )
done
```

---

# AWS Console Setup Guide

Build the demo in the AWS Console, in this order.

## Step 1 — Create the S3 bucket
1. **S3 → Create bucket**. Name it `resume-screener-demo-mta` (used as `screen`'s `S3_BUCKET`).
2. Leave defaults → **Create bucket**. (The `screen` Lambda writes to `resumes/` for you.)

## Step 2 — IAM role for Lambda
> **AWS Academy / Vocareum lab:** `iam:CreateRole` is blocked. Skip this step entirely —
> use the pre-existing **`LabRole`** in every place the guide says to choose an execution
> role. It already has the permissions needed.

If you are **not** in a lab environment and can create roles:
1. **IAM → Roles → Create role** → trusted entity **AWS service → Lambda**.
2. Attach: `AWSLambdaBasicExecutionRole`, `AmazonTextractFullAccess`,
   `AmazonS3FullAccess`, `AWSStepFunctionsFullAccess`.
3. Name it `resume-screener-lambda-role` → **Create role**.

## Step 3 — Your `openai` layer
You already have an `openai` Lambda layer — just grab its **Version ARN**
(**Lambda → Layers →** your layer → copy the ARN). Make sure it's compatible with
**Python 3.11 / x86_64**. You'll attach it in Step 4.

## Step 4 — Deploy the six Lambda functions
Repeat for each (`extract_text`, `score_skills`, `check_experience`,
`detect_red_flags`, `aggregate_scores`, `screen`):
1. **Lambda → Create function → Author from scratch**.
2. Runtime **Python 3.11**, **x86_64**, Execution role → **Use existing role →
   `LabRole`** (AWS Academy) or `resume-screener-lambda-role` (personal account).
3. **Code → Upload from → .zip file** → the matching zip. Handler stays
   `lambda_function.lambda_handler`.

Attach your **`openai` layer** to the three scoring functions only
(`score_skills`, `check_experience`, `detect_red_flags`):
- Function page → **Layers → Add a layer → Custom layers** → pick your `openai` layer
  + version (or **Specify an ARN** and paste the Version ARN from Step 3) → **Add**.

Environment variables:
- `score_skills`, `check_experience`, `detect_red_flags` → `OPENAI_API_KEY`, `OPENAI_MODEL` (`gpt-4o-mini`)
- `screen` → `S3_BUCKET`, `STATE_MACHINE_ARN` (set the ARN after Step 5)

Recommended for all: **Configuration → General configuration** → **Timeout = 30s**.

## Step 5 — Create the Step Functions state machine (**Express**)
1. **Step Functions → State machines → Create state machine**.
2. **Write your workflow in code**, **Type: Express** (required for the synchronous
   call). Paste the ASL, replacing `REGION` / `ACCOUNT_ID`:

```json
{
  "Comment": "AI Resume Screener — synchronous yes/no",
  "StartAt": "ExtractText",
  "States": {
    "ExtractText": {
      "Type": "Task",
      "Resource": "arn:aws:lambda:REGION:ACCOUNT_ID:function:extract_text",
      "Next": "ScoreInParallel"
    },
    "ScoreInParallel": {
      "Type": "Parallel",
      "Branches": [
        { "StartAt": "ScoreSkills",     "States": { "ScoreSkills":     { "Type": "Task", "Resource": "arn:aws:lambda:REGION:ACCOUNT_ID:function:score_skills",     "End": true } } },
        { "StartAt": "CheckExperience", "States": { "CheckExperience": { "Type": "Task", "Resource": "arn:aws:lambda:REGION:ACCOUNT_ID:function:check_experience", "End": true } } },
        { "StartAt": "DetectRedFlags",  "States": { "DetectRedFlags":  { "Type": "Task", "Resource": "arn:aws:lambda:REGION:ACCOUNT_ID:function:detect_red_flags",  "End": true } } }
      ],
      "Next": "AggregateScores"
    },
    "AggregateScores": {
      "Type": "Task",
      "Resource": "arn:aws:lambda:REGION:ACCOUNT_ID:function:aggregate_scores",
      "End": true
    }
  }
}
```

3. Execution role → **Use existing role → `LabRole`** (AWS Academy) or let AWS
   create one automatically (personal account).
4. Name it `resume-screener-pipeline` → **Create state machine**. Copy its **ARN** and
   set it as `STATE_MACHINE_ARN` on the `screen` Lambda (Step 4).

> Express workflows are synchronous, capped at **5 minutes**, and at-least-once — fine
> for this demo. `screen` calls `StartSyncExecution`, which only works on Express.

## Step 6 — Create the API route
1. **API Gateway → Create API → HTTP API → Build**.
2. **Add integration → Lambda → `screen`**. Route: **`POST /screen`**.
3. **CORS**: Access-Control-Allow-Origin `*` (demo), methods `POST,OPTIONS`, headers
   `content-type`. (The `screen` Lambda also returns CORS headers.)
4. Deploy (auto for HTTP APIs). Copy the **Invoke URL**
   (e.g. `https://abc123.execute-api.us-east-1.amazonaws.com`).

## Step 7 — Test
- **From the page:** open `index.html`, switch to **Live**, paste the Invoke URL into
  **Settings**, fill the form, attach a PDF, **Submit** → YES/NO appears.
- **From curl:**
  ```bash
  B64=$(base64 -i resume.pdf | tr -d '\n')
  curl -s -X POST "$INVOKE_URL/screen" -H "Content-Type: application/json" \
    -d "{\"filename\":\"resume.pdf\",\"pdfBase64\":\"$B64\"}"
  # → { "decision": "accept", "total_score": 76, ... }
  ```

## Step 8 — Find your Account ID and Region
- **Account ID**: top-right of the Console → your username. **Region**: top-right selector.

---

# Connect a frontend (`index.html`)

`index.html` is a self-contained fake-company **careers page** (dark, vanilla JS — no
build step). Name + email + résumé PDF → an instant yes/no.

- **Demo mode** *(default, no AWS)* — simulates the screen and shows the YES/NO verdict
  card with the score breakdown. The **Demo scenario** dropdown forces `yes` / `no` /
  random — handy on stage.
- **Live mode** — reads the PDF as base64 and `POST`s it to **`{apiBase}/screen`**, then
  renders the real `decision`. Set the API base URL in **Settings** (gear icon).

Open it locally:
```bash
open resume-screener/index.html          # macOS — just opens the file
# or serve it if your API needs a real origin for CORS:
python3 -m http.server 8080 -d resume-screener   # → http://localhost:8080
```

### The one route Live mode needs

| Method & route | Purpose | Returns |
|----------------|---------|---------|
| `POST /screen` | Body `{ filename, pdfBase64, candidate }` → store + run workflow | `{ decision, total_score, *_score, *_reason }` |

That's the whole integration — one Lambda, one route. No S3 CORS, no presigned URLs,
no polling, no callbacks.
