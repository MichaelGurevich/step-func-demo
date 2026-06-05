"""
models.py — request/response schemas shared by the API.

These mirror the shapes the React frontend expects in `src/lib/backend.ts`.
An "execution" carries both the plumbing (S3 key, ARN) and the screening
result the workflow produces (name, decision, summary, …). In real AWS the
result fields are written by the state machine (Textract + Bedrock + Lambda);
in the local demo the frontend reports them via PUT /api/executions/{id}/result.
"""

from typing import Literal, Optional

from pydantic import BaseModel, Field

Decision = Literal["accept", "maybe", "reject"]
Status = Literal["processing", "review", "deciding", "accepted", "rejected"]

# Decision → resulting execution status.
DECISION_STATUS: dict[str, Status] = {
    "accept": "accepted",
    "reject": "rejected",
    "maybe": "review",
}


class IntakeResponse(BaseModel):
    """Returned the moment a résumé is accepted and the workflow starts."""

    execution_id: str = Field(..., description="Client-facing id the UI tracks")
    execution_arn: Optional[str] = Field(
        None, description="Step Functions execution ARN, when wired to AWS"
    )
    s3_uri: Optional[str] = Field(
        None, description="Where the résumé was stored (s3://… or local path)"
    )
    s3_key: str = Field(..., description="Object key inside the bucket")
    status: Status = "processing"
    storage: Literal["s3", "local"]
    started_step_function: bool


class PresignResponse(BaseModel):
    """A presigned S3 PUT URL the browser can upload to directly."""

    upload_url: str
    s3_key: str
    execution_id: str
    expires_in: int


class ResultUpdate(BaseModel):
    """
    The workflow's verdict for an execution. In real AWS this is the output of
    the state machine; in the demo the frontend posts it after analysing the CV.
    """

    decision: Decision
    name: Optional[str] = None
    email: Optional[str] = None
    summary: Optional[str] = None
    extracted_text: Optional[str] = None


class DecisionRequest(BaseModel):
    """Human-in-the-loop callback from the employer dashboard."""

    execution_id: str
    decision: Literal["accept", "reject"]
    # In the real flow Step Functions hands the UI a task token when it pauses
    # (waitForTaskToken). Sending it back is how we resume the right execution.
    task_token: Optional[str] = None
    reviewer: Optional[str] = None


class DecisionResponse(BaseModel):
    execution_id: str
    status: Status
    resumed_step_function: bool


class ExecutionView(BaseModel):
    """A full snapshot the UI can list and poll."""

    execution_id: str
    execution_arn: Optional[str] = None
    file_name: str
    s3_key: str
    s3_uri: Optional[str] = None
    status: Status
    decision: Optional[Decision] = None
    # screening result (populated once the workflow reports back)
    name: Optional[str] = None
    email: Optional[str] = None
    role: Optional[str] = None
    summary: Optional[str] = None
    extracted_text: Optional[str] = None
    task_token: Optional[str] = None
    created_at: float
    updated_at: float


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    s3_enabled: bool
    step_functions_enabled: bool
    region: str
