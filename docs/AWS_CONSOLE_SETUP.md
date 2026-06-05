# AWS Console Setup — Friend's Architecture (Bedrock-native)

A step-by-step guide to build, **in the AWS Management Console**, the resume-screening
pipeline described in this repo's `server/` backend: S3 → Step Functions
(Textract → **Bedrock ×3** → aggregate Lambda → Choice → SES / human review).

> **This guide is written to not go stale.** AWS changes console screens, model IDs,
> and access flows often. So for every moving part below there is a
> **🔎 Find the current value** box telling you how to look it up yourself, plus the
> value that was correct as of **June 2026**. If a screen looks different, trust the
> "find it yourself" step over the literal value.

---

## 0. The architecture you're building

```
Candidate uploads résumé
  → (FastAPI POST /api/intake)  →  S3 PUT
        │
        └─ triggers ↓  (EventBridge rule  OR  backend StartExecution)
  Step Functions state machine
     1. ExtractText     — Textract  detectDocumentText   (SDK integration)
     2. Score (Parallel)— Bedrock InvokeModel ×3: Skills / Experience / Writing
     3. Aggregate       — Lambda: parse 3 scores → weighted total → decision
     4. Choice          — accept · reject · maybe
        ├─ accept/reject → SES sendEmail → Done
        └─ maybe         → waitForTaskToken: PAUSE for a human
  Employer approves/rejects
  → (FastAPI POST /api/decision) → SendTaskSuccess(taskToken) → resumes
```

Two helper Lambdas are needed: **`aggregate_scores`** and **`request_review`**
(code is in §6 and §8). Everything else is native service integrations.

---

## 1. Prerequisites — gather these first

| Thing | Why | 🔎 How to find it |
|-------|-----|-------------------|
| **AWS Region** | Everything must live in ONE region | Console top-right region selector. Use one where Bedrock + your Claude model exist (e.g. `us-east-1`). |
| **Account ID** | Goes into ARNs | Console top-right → click your username → **Account ID** (12 digits). |
| **A region that has the model** | Bedrock model availability is per-region | Bedrock console → **Model catalog** → filter by your region. Or CLI: `aws bedrock list-foundation-models --region us-east-1`. |

Pick the region **once** and use it everywhere. Mixing regions is the #1 cause of
"it silently doesn't trigger."

---

## 2. Create the S3 bucket (and turn on EventBridge)

1. **S3 → Create bucket**. Name e.g. `resume-screening-demo-<your-initials>` (globally unique).
2. Region = your chosen region. Leave defaults → **Create bucket**.
3. Open the bucket → **Properties** → scroll to **Amazon EventBridge** → **Edit** →
   set **"Send notifications to Amazon EventBridge for all events in this bucket"** to **On** → **Save**.
   *(This is what lets an S3 upload start the state machine. It takes ~5 min to become active.)*
4. (Optional) create a folder `intake/` to match the backend's `S3_PREFIX`.

> 🔎 **Find the current value** — S3 EventBridge toggle:
> AWS Knowledge Center, *"Use an EventBridge rule to trigger a Step Functions state machine"*
> (search that phrase). It documents the exact toggle + rule steps.

---

## 3. Enable the Bedrock model (this changed in 2025/2026!)

**What's true now:** in commercial regions, Bedrock foundation models are **enabled by
default** — the old "request access to each model" page is mostly gone. Bedrock
auto-subscribes you on first invoke. **BUT:**

- **Anthropic (Claude) models require a one-time "First Time Use" (FTU) form** before
  the very first invocation in your account/org. Until you submit it, calls return
  `AccessDeniedException`.
- Your IAM identity needs Marketplace permissions for the auto-subscribe to work —
  the managed policy **`AmazonBedrockFullAccess`** covers this.

### Steps
1. **Bedrock console** → left nav → **Model catalog**.
2. Pick an Anthropic Claude model (e.g. *Claude 3.5 Haiku* — cheap & fast, good for scoring).
3. Open it → if prompted, **Submit use case details** (the FTU form: company/website/use
   case — a GitHub or project URL is fine for a student). Access is granted immediately.
4. Open the model in the **Playground** and send a test prompt to confirm it works.

> 🔎 **Find the current value** — model access flow:
> AWS docs *"Request access to models - Amazon Bedrock"* (`bedrock/latest/userguide/model-access.html`).
> If you're in GovCloud, the old **Model access → Modify model access** page still applies.

### ⚠️ The model-ID gotcha (will break a copy-pasted ASL)
Newer Claude models **cannot be invoked on-demand by their raw ID**. Using
`anthropic.claude-3-5-haiku-20241022-v1:0` returns:

> *"Invocation … with on-demand throughput isn't supported. Retry … with the ID or ARN
> of an inference profile that contains this model."*

**Fix:** use the **regional inference profile ID** — same ID with a region prefix:

| Region | Use this `ModelId` |
|--------|--------------------|
| US regions | `us.anthropic.claude-3-5-haiku-20241022-v1:0` |
| EU regions | `eu.anthropic.claude-3-5-haiku-20241022-v1:0` |
| APAC | `apac.anthropic.claude-3-5-haiku-20241022-v1:0` |

> 🔎 **Find the current value** — model & inference-profile IDs:
> - `aws bedrock list-foundation-models --region <r> --by-provider anthropic` → model IDs
> - `aws bedrock list-inference-profiles --region <r>` → the `us./eu./apac.` profile IDs
> - Or Bedrock console → Model catalog → the model's **API request** sample shows the exact ID.
> Docs: *"Supported Regions and models for inference profiles - Amazon Bedrock."*

---

## 4. Verify a sender email in SES (for the accept/reject email)

SES starts in **sandbox mode**: you can only send **to and from verified addresses**.

1. **SES console** → **Identities** → **Create identity** → **Email address** → enter
   your address → **Create**. Click the verification link in your inbox.
2. For the demo, send emails **to that same verified address** (the candidate's real
   address won't be verified in the sandbox).
3. *(Only if you need to email arbitrary candidates)* request **production access**
   (SES → **Account dashboard** → **Request production access**) — can take ~24h, skip for a class demo.

> 🔎 **Find the current value** — SES sending:
> SES console → **Account dashboard** shows sandbox vs production + your daily quota.
> Note your region — SES identities are per-region and must match the state machine's region.

---

## 5. Deploy the `aggregate_scores` Lambda

1. **Lambda → Create function → Author from scratch**.
   - Name `aggregate_scores`, Runtime **Python 3.13** (or 3.11+), Architecture x86_64.
   - Execution role: create a new basic role (CloudWatch logs is enough — no AWS calls inside).
2. Paste the code below → **Deploy**. Handler stays `lambda_function.lambda_handler`.

```python
# aggregate_scores — parse the 3 Bedrock outputs, weight them, decide.
# Each Bedrock branch returns the model's raw text, which we asked to be JSON
# like {"score": 0-100, "reason": "..."}. We parse defensively.
import json

def _parse(raw):
    s = (raw or "").strip()
    if s.startswith("```"):
        s = s.split("```", 2)[1]
        if s.startswith("json"):
            s = s[4:]
        s = s.strip("`").strip()
    try:
        d = json.loads(s)
        return int(d["score"]), str(d.get("reason", ""))
    except Exception:
        return 0, "unparseable model output"

def lambda_handler(event, context):
    # event["scores"] is the Parallel output: a list of 3 branch results,
    # each shaped {"raw": "<model text>"} (see the state machine in §6).
    branches = event["scores"]
    skills_s,     skills_r     = _parse(branches[0]["raw"])
    experience_s, experience_r = _parse(branches[1]["raw"])
    writing_s,    writing_r    = _parse(branches[2]["raw"])

    # Weighting: skills 40% / experience 35% / writing 25%.
    total = round(skills_s * 0.40 + experience_s * 0.35 + writing_s * 0.25)
    decision = "accept" if total >= 75 else "maybe" if total >= 50 else "reject"

    return {
        "decision": decision,            # exact lowercase — the Choice state matches on it
        "total_score": total,
        "skills_score": skills_s,         "skills_reason": skills_r,
        "experience_score": experience_s, "experience_reason": experience_r,
        "writing_score": writing_s,       "writing_reason": writing_r,
    }
```

---

## 6. Create the Step Functions state machine

1. **Step Functions → State machines → Create state machine**.
2. Choose **"Write your workflow in code"**, Type **Standard**.
3. Paste the ASL below. **Replace** `REGION`, `ACCOUNT_ID`, the `ModelId`s (use the
   `us./eu./apac.` inference-profile form from §3), the `aggregate_scores` ARN, and the
   `FromEmailAddress` (your SES-verified address).

> This ASL uses the classic **JSONPath** query language (`Parameters` / `ResultPath`) —
> the most stable, copy-paste-friendly form. The newer console default is **JSONata**
> (`Arguments` / `{% … %}`); both work. If the console wizard preselects JSONata, switch
> the top-level **Query language** to **JSONPath**, or keep JSONata and adapt.

```json
{
  "Comment": "Resume screening — Textract + Bedrock x3 + aggregate + human review",
  "QueryLanguage": "JSONPath",
  "StartAt": "ExtractText",
  "States": {
    "ExtractText": {
      "Type": "Task",
      "Resource": "arn:aws:states:::aws-sdk:textract:detectDocumentText",
      "Parameters": {
        "Document": {
          "S3Object": { "Bucket.$": "$.bucket", "Name.$": "$.key" }
        }
      },
      "ResultSelector": { "blocksJson.$": "States.JsonToString($.Blocks)" },
      "ResultPath": "$.textract",
      "Next": "Score"
    },

    "Score": {
      "Type": "Parallel",
      "ResultPath": "$.scores",
      "Next": "Aggregate",
      "Branches": [
        {
          "StartAt": "ScoreSkills",
          "States": {
            "ScoreSkills": {
              "Type": "Task",
              "Resource": "arn:aws:states:::bedrock:invokeModel",
              "Parameters": {
                "ModelId": "us.anthropic.claude-3-5-haiku-20241022-v1:0",
                "Body": {
                  "anthropic_version": "bedrock-2023-05-31",
                  "max_tokens": 200,
                  "messages": [
                    {
                      "role": "user",
                      "content.$": "States.Format('You are a technical recruiter. Score the candidate SKILLS match for a software engineering role out of 100. Return ONLY JSON: {{\"score\": int, \"reason\": one sentence}}. Resume blocks JSON:\n{}', $.textract.blocksJson)"
                    }
                  ]
                }
              },
              "ResultSelector": { "raw.$": "$.Body.content[0].text" },
              "End": true
            }
          }
        },
        {
          "StartAt": "ScoreExperience",
          "States": {
            "ScoreExperience": {
              "Type": "Task",
              "Resource": "arn:aws:states:::bedrock:invokeModel",
              "Parameters": {
                "ModelId": "us.anthropic.claude-3-5-haiku-20241022-v1:0",
                "Body": {
                  "anthropic_version": "bedrock-2023-05-31",
                  "max_tokens": 200,
                  "messages": [
                    {
                      "role": "user",
                      "content.$": "States.Format('You are a technical recruiter. Score the candidate years of relevant EXPERIENCE out of 100 (0=none, 100=10+ highly relevant). Return ONLY JSON: {{\"score\": int, \"reason\": one sentence}}. Resume blocks JSON:\n{}', $.textract.blocksJson)"
                    }
                  ]
                }
              },
              "ResultSelector": { "raw.$": "$.Body.content[0].text" },
              "End": true
            }
          }
        },
        {
          "StartAt": "ScoreWriting",
          "States": {
            "ScoreWriting": {
              "Type": "Task",
              "Resource": "arn:aws:states:::bedrock:invokeModel",
              "Parameters": {
                "ModelId": "us.anthropic.claude-3-5-haiku-20241022-v1:0",
                "Body": {
                  "anthropic_version": "bedrock-2023-05-31",
                  "max_tokens": 200,
                  "messages": [
                    {
                      "role": "user",
                      "content.$": "States.Format('You are a technical recruiter. Score the WRITING quality / communication of this resume out of 100. Return ONLY JSON: {{\"score\": int, \"reason\": one sentence}}. Resume blocks JSON:\n{}', $.textract.blocksJson)"
                    }
                  ]
                }
              },
              "ResultSelector": { "raw.$": "$.Body.content[0].text" },
              "End": true
            }
          }
        }
      ]
    },

    "Aggregate": {
      "Type": "Task",
      "Resource": "arn:aws:states:::lambda:invoke",
      "Parameters": {
        "FunctionName": "arn:aws:lambda:REGION:ACCOUNT_ID:function:aggregate_scores",
        "Payload": { "scores.$": "$.scores" }
      },
      "ResultSelector": {
        "decision.$": "$.Payload.decision",
        "total_score.$": "$.Payload.total_score"
      },
      "ResultPath": "$.result",
      "Next": "DecisionBranch"
    },

    "DecisionBranch": {
      "Type": "Choice",
      "Choices": [
        { "Variable": "$.result.decision", "StringEquals": "maybe", "Next": "WaitForReview" }
      ],
      "Default": "NotifyOutcome"
    },

    "WaitForReview": {
      "Type": "Task",
      "Resource": "arn:aws:states:::lambda:invoke.waitForTaskToken",
      "Parameters": {
        "FunctionName": "arn:aws:lambda:REGION:ACCOUNT_ID:function:request_review",
        "Payload": {
          "taskToken.$": "$$.Task.Token",
          "executionId.$": "$.executionId",
          "candidate.$": "$.candidate",
          "result.$": "$.result"
        }
      },
      "ResultPath": "$.review",
      "Next": "NotifyOutcome"
    },

    "NotifyOutcome": {
      "Type": "Task",
      "Resource": "arn:aws:states:::aws-sdk:sesv2:sendEmail",
      "Parameters": {
        "FromEmailAddress": "you@verified-domain.com",
        "Destination": { "ToAddresses": ["you@verified-domain.com"] },
        "Content": {
          "Simple": {
            "Subject": { "Data.$": "States.Format('Application decision: {}', $.result.decision)" },
            "Body": {
              "Text": {
                "Data.$": "States.Format('Candidate: {}\nDecision: {}\nTotal score: {}', $.candidate.name, $.result.decision, $.result.total_score)"
              }
            }
          }
        }
      },
      "End": true
    }
  }
}
```

4. **IAM role for the state machine** — the console auto-creates a role, but it can only
   auto-generate policies for the **optimized** integrations (Bedrock, Lambda). For the
   **SDK integrations** (Textract, SES) and the inference profile, **add these manually**
   after creation (state machine → **IAM role ARN** → opens the role → **Add permissions →
   Create inline policy**):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["textract:DetectDocumentText"], "Resource": "*" },
    { "Effect": "Allow", "Action": ["s3:GetObject"], "Resource": "arn:aws:s3:::YOUR_BUCKET/*" },
    { "Effect": "Allow", "Action": ["ses:SendEmail"], "Resource": "*" },
    {
      "Effect": "Allow",
      "Action": ["bedrock:InvokeModel"],
      "Resource": [
        "arn:aws:bedrock:REGION::foundation-model/anthropic.claude-3-5-haiku-20241022-v1:0",
        "arn:aws:bedrock:REGION:ACCOUNT_ID:inference-profile/us.anthropic.claude-3-5-haiku-20241022-v1:0",
        "arn:aws:bedrock:*::foundation-model/anthropic.claude-3-5-haiku-20241022-v1:0"
      ]
    }
  ]
}
```
*(When using an inference profile, IAM must allow BOTH the profile ARN and the underlying
foundation-model ARN in every region the profile routes to — the wildcard line covers that.)*

5. Name it `resume-screening` → **Create state machine**. Copy its **ARN** (you'll need it
   for the backend).

> 🔎 **Find the current value** — integration ARNs & syntax:
> - Bedrock: docs *"Invoke and customize Amazon Bedrock models with Step Functions"* (`connect-bedrock.html`). Resource = `arn:aws:states:::bedrock:invokeModel`.
> - Any other AWS API: docs *"Learning to use AWS service SDK integrations"* (`supported-services-awssdk.html`). Pattern = `arn:aws:states:::aws-sdk:<service>:<apiAction>` (camelCase action, PascalCase params).

---

## 7. Triggering the workflow — two options

**Option A — EventBridge (S3 upload starts it automatically):**
1. **EventBridge → Rules → Create rule** in your region.
2. Event pattern: **AWS service = S3**, **Event type = Amazon S3 Event Notification**,
   **Specific event(s) = Object created**, **Specific bucket by name = your bucket**.
3. Target = **Step Functions state machine** → your `resume-screening` machine. Let
   EventBridge create the invoke role. **Create**.
   *(Note: the S3 event payload is shaped `detail.bucket.name` / `detail.object.key`, not
   `bucket`/`key`. Add an EventBridge **Input transformer** to map them to
   `{ "bucket": ..., "key": ..., "executionId": ..., "candidate": {} }`, or start from the
   backend instead.)*

**Option B — backend `StartExecution` (what `server/` already does, simplest for the demo):**
The FastAPI backend already calls `StartExecution` with exactly the right input shape
(`server/app/aws.py → start_execution`). Just point it at your state machine (next step).
For a class demo this is the more predictable path — skip EventBridge.

---

## 8. Human-in-the-loop — the `request_review` Lambda + resume

The `maybe` branch pauses on `waitForTaskToken`. Something must (a) **capture the token**
so the employer UI can act on it later, and (b) call **`SendTaskSuccess`** to resume.

Deploy a tiny **`request_review`** Lambda (same way as §5; give its role
`dynamodb:PutItem` on the table below):

```python
# request_review — store the task token so the employer dashboard can resume later.
# Create a DynamoDB table "resume-reviews" with primary key executionId (String).
import boto3, os
ddb = boto3.client("dynamodb")
TABLE = os.environ.get("REVIEW_TABLE", "resume-reviews")

def lambda_handler(event, context):
    ddb.put_item(TableName=TABLE, Item={
        "executionId": {"S": event["executionId"]},
        "taskToken":   {"S": event["taskToken"]},
        "decision":    {"S": event.get("result", {}).get("decision", "maybe")},
    })
    # Returning normally does NOT resume the execution — waitForTaskToken keeps it
    # paused until SendTaskSuccess is called with this token.
    return {"stored": True}
```

**Resuming:** the backend's `POST /api/decision` calls `SendTaskSuccess(taskToken, output)`
(`server/app/aws.py → send_task_success`). Wire it so it first reads the token from the
`resume-reviews` table by `executionId`, then sends success. *(The repo's backend currently
expects the token to already be on the execution record — reading it from DynamoDB here is
the small piece you add for the real AWS path.)*

> **Quick demo shortcut (no DynamoDB):** for a live talk you can skip the table and resume
> manually from your laptop while the execution is paused:
> ```bash
> # grab the token from the running execution's events in the Step Functions console, then:
> aws stepfunctions send-task-success --task-token "<TOKEN>" \
>   --task-output '{"decision":"accept"}' --region <REGION>
> ```

---

## 9. Point the backend (and frontend) at real AWS

1. `cd server`, copy `.env.example` → `.env`, fill in:
   ```
   AWS_REGION=us-east-1
   S3_BUCKET=resume-screening-demo-xyz
   STATE_MACHINE_ARN=arn:aws:states:us-east-1:ACCOUNT_ID:stateMachine:resume-screening
   ```
2. Credentials come from the standard boto3 chain — run `aws configure` (or use an IAM
   role). The backend's IAM identity needs: `s3:PutObject`, `states:StartExecution`,
   `states:SendTaskSuccess`, and (for §8) `dynamodb:GetItem`.
3. `pip install -r requirements.txt && python run.py` → check `GET /api/health` shows
   `s3_enabled: true`, `step_functions_enabled: true`.
4. Frontend: `cd step-function-demo && npm install && npm run dev`. It already calls this
   backend (`src/lib/api.ts`). Set `VITE_API_URL` if the backend isn't on `127.0.0.1:8000`.

---

## 10. End-to-end test

1. Upload a real PDF résumé through the frontend (or `curl -F "file=@resume.pdf"
   http://127.0.0.1:8000/api/intake`).
2. **Step Functions console → your state machine → Executions** → open the running one and
   watch the graph animate: ExtractText → Score (3 parallel Bedrock calls) → Aggregate →
   Choice.
3. **accept/reject** → check your verified inbox for the SES email.
4. **maybe** → the graph pauses at **WaitForReview**. Approve from the employer dashboard
   (or the CLI shortcut in §8) → it resumes and finishes.

---

## Version-sensitive gotchas (check these first when something breaks)

| Symptom | Likely cause | Fix |
|--------|--------------|-----|
| `AccessDeniedException` on first Bedrock call | Anthropic **FTU form** not submitted, or no Marketplace perms | Submit use-case form (§3); attach `AmazonBedrockFullAccess` to the caller |
| `on-demand throughput isn't supported` | Used raw `anthropic.claude-…` ID | Use the `us./eu./apac.` **inference-profile** ID (§3) |
| Textract / SES step fails with AccessDenied | SDK integrations **don't auto-generate IAM** | Add the inline policy in §6.4 by hand |
| SES `MessageRejected` / email not arriving | SES **sandbox** — unverified recipient | Send to a **verified** address, or request production access (§4) |
| S3 upload doesn't start the machine | EventBridge toggle off / wrong region / input shape | Turn on bucket EventBridge (§2), keep one region, or use backend StartExecution (§7B) |
| Console forces unfamiliar `{% %}` syntax | New **JSONata** default | Set top-level **Query language → JSONPath**, or adapt to JSONata |

---

## Sources (verify currency here)

- [Request access to models — Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html)
- [Simplified Amazon Bedrock model access (AWS blog)](https://aws.amazon.com/blogs/security/simplified-amazon-bedrock-model-access/)
- [Supported Regions and models for inference profiles — Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-support.html)
- [Bedrock on-demand throughput / inference profile error (re:Post)](https://repost.aws/questions/QUEU82wbYVQk2oU4eNwyiong/bedrock-api-invocation-error-on-demand-throughput-isn-s-supported)
- [Invoke Amazon Bedrock models with Step Functions](https://docs.aws.amazon.com/step-functions/latest/dg/connect-bedrock.html)
- [Learning to use AWS service SDK integrations in Step Functions](https://docs.aws.amazon.com/step-functions/latest/dg/supported-services-awssdk.html)
- [Use an EventBridge rule to trigger a Step Functions state machine (Knowledge Center)](https://repost.aws/knowledge-center/eventbridge-rule-triggers-state-machine-s3)
- [Starting a Step Functions workflow in response to S3 events](https://docs.aws.amazon.com/step-functions/latest/dg/tutorial-cloudwatch-events-s3.html)
