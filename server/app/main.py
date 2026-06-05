"""
main.py — the FastAPI application.

Endpoints (these match the "REAL VERSION" hooks in the frontend's backend.ts):

    GET  /api/health              — is the server up, and is AWS wired?
    POST /api/intake             — upload a résumé → S3 → start Step Functions
    POST /api/intake/presign     — get a presigned S3 PUT URL (browser-direct)
    GET  /api/executions         — list executions (employer dashboard)
    GET  /api/executions/{id}    — poll one execution's status
    POST /api/decision           — human-in-the-loop: resume a paused execution

Run it with:   uvicorn app.main:app --reload --port 8000
"""

from __future__ import annotations

import logging
import uuid

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from . import aws
from .config import get_settings
from .models import (
    DECISION_STATUS,
    DecisionRequest,
    DecisionResponse,
    ExecutionView,
    HealthResponse,
    IntakeResponse,
    PresignResponse,
    ResultUpdate,
)
from .store import store

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
log = logging.getLogger("api")

settings = get_settings()

app = FastAPI(
    title="Step Functions Résumé Screening — Backend",
    description="FastAPI service that ingests résumés into S3 and drives an "
    "AWS Step Functions screening workflow.",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    # Also accept any localhost / 127.0.0.1 port, so the demo works no matter
    # which port the Vite dev server happens to grab.
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1):\d+",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _new_execution_id() -> str:
    return "exec-" + uuid.uuid4().hex[:10]


def _object_key(execution_id: str, file_name: str) -> str:
    ext = ".pdf"
    if "." in file_name:
        ext = "." + file_name.rsplit(".", 1)[-1].lower()
    return f"{settings.s3_prefix}/{execution_id}{ext}"


# --------------------------------------------------------------------------- #
#  Health / config introspection
# --------------------------------------------------------------------------- #
@app.get("/api/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(
        s3_enabled=settings.s3_enabled,
        step_functions_enabled=settings.step_functions_enabled,
        region=settings.aws_region,
    )


# --------------------------------------------------------------------------- #
#  ① INTAKE — the candidate presses "apply": upload → S3 → start the machine
# --------------------------------------------------------------------------- #
@app.post("/api/intake", response_model=IntakeResponse)
async def intake(
    file: UploadFile = File(...),
    name: str = Form(""),
    email: str = Form(""),
    role: str = Form(""),
) -> IntakeResponse:
    """
    Receive the résumé, store it in S3 (or locally if AWS isn't configured),
    and kick off the Step Functions execution. The S3 write is, in the real
    architecture, the event that triggers the workflow — starting the execution
    here as well keeps the demo deterministic and lets an API-driven flow work
    even without the S3 event wired up.
    """
    if not file.filename:
        raise HTTPException(status_code=400, detail="No file provided")

    execution_id = _new_execution_id()
    key = _object_key(execution_id, file.filename)
    content_type = file.content_type or "application/octet-stream"

    try:
        storage, location = aws.upload_resume(key, file.file, content_type)
    except Exception as exc:  # surface AWS errors as a clean 502
        log.exception("upload failed")
        raise HTTPException(status_code=502, detail=f"Upload failed: {exc}") from exc

    s3_uri = location if storage == "s3" else None

    arn = None
    try:
        arn = aws.start_execution(
            name=execution_id,
            payload={
                "executionId": execution_id,
                "bucket": settings.s3_bucket,
                "key": key,
                "candidate": {"name": name, "email": email, "role": role},
            },
        )
    except Exception:
        # Don't fail intake if starting the machine hiccups — the S3 event
        # would still trigger it in the real setup.
        log.exception("start_execution failed (continuing)")

    store.create(
        execution_id=execution_id,
        file_name=file.filename,
        s3_key=key,
        s3_uri=s3_uri,
        execution_arn=arn,
        name=name,
        email=email,
        role=role,
    )

    return IntakeResponse(
        execution_id=execution_id,
        execution_arn=arn,
        s3_uri=s3_uri,
        s3_key=key,
        storage=storage,
        started_step_function=arn is not None,
    )


@app.post("/api/intake/presign", response_model=PresignResponse)
def intake_presign(file_name: str = Form(...), content_type: str = Form("application/pdf")) -> PresignResponse:
    """
    Alternative intake: hand the browser a presigned S3 PUT URL so the file
    uploads straight to S3 (bytes never pass through this server — the pattern
    you'd use at scale). The S3 ObjectCreated event then triggers the workflow.
    """
    if not settings.s3_enabled:
        raise HTTPException(
            status_code=409,
            detail="S3 is not configured — set S3_BUCKET to use presigned uploads.",
        )
    execution_id = _new_execution_id()
    key = _object_key(execution_id, file_name)
    url = aws.presign_put(key, content_type)
    assert url is not None  # s3_enabled guaranteed above
    return PresignResponse(
        upload_url=url, s3_key=key, execution_id=execution_id, expires_in=900
    )


@app.put("/api/executions/{execution_id}/result", response_model=ExecutionView)
def report_result(execution_id: str, result: ResultUpdate) -> ExecutionView:
    """
    Record the workflow's verdict for an execution.

    In real AWS this state is produced *inside* the state machine (Textract →
    Bedrock → Lambda → Choice). The local demo has no Bedrock, so the frontend
    runs the analysis client-side and reports it here — which is also exactly
    what a callback Lambda would POST back in a more decoupled architecture.

    decision → status:  accept→accepted · reject→rejected · maybe→review
    """
    if not store.get(execution_id):
        raise HTTPException(status_code=404, detail="Unknown execution")
    status = DECISION_STATUS[result.decision]
    view = store.update(
        execution_id,
        status=status,
        decision=result.decision,
        name=result.name,
        email=result.email,
        summary=result.summary,
        extracted_text=result.extracted_text,
    )
    assert view is not None
    return view


# --------------------------------------------------------------------------- #
#  ② STATUS — the dashboard lists & polls executions
# --------------------------------------------------------------------------- #
@app.get("/api/executions", response_model=list[ExecutionView])
def list_executions() -> list[ExecutionView]:
    return store.list()


@app.get("/api/executions/{execution_id}", response_model=ExecutionView)
def get_execution(execution_id: str) -> ExecutionView:
    view = store.get(execution_id)
    if not view:
        raise HTTPException(status_code=404, detail="Unknown execution")
    return view


# --------------------------------------------------------------------------- #
#  ③ DECISION — human-in-the-loop: resume the paused execution
# --------------------------------------------------------------------------- #
@app.post("/api/decision", response_model=DecisionResponse)
def decision(req: DecisionRequest) -> DecisionResponse:
    """
    The employer approves/rejects a 'maybe'. We resume the paused Step Functions
    execution by sending the held task token back via SendTaskSuccess.
    """
    view = store.get(req.execution_id)
    if not view:
        raise HTTPException(status_code=404, detail="Unknown execution")

    token = req.task_token or view.task_token
    resumed = False
    try:
        resumed = aws.send_task_success(
            token or "",
            output={"decision": req.decision, "reviewer": req.reviewer or "employer"},
        )
    except Exception as exc:
        log.exception("SendTaskSuccess failed")
        raise HTTPException(status_code=502, detail=f"Resume failed: {exc}") from exc

    final = "accepted" if req.decision == "accept" else "rejected"
    store.update(req.execution_id, status=final, decision=req.decision)

    return DecisionResponse(
        execution_id=req.execution_id,
        status=final,
        resumed_step_function=resumed,
    )
