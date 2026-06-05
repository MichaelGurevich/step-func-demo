"""
aws.py — the thin boundary between FastAPI and AWS.

This is where the real infrastructure lives. Each function tries the real AWS
call when it is configured, and otherwise does the local-mode equivalent so the
demo never breaks. Everything boto3 is imported and constructed lazily, so the
server starts instantly and you don't even need boto3 credentials to run it.

Real architecture this stands in for:

    PUT résumé to S3
      → S3 ObjectCreated event triggers a Step Functions state machine
          1. Textract     — extract text
          2. Bedrock ×3   — score Skills / Experience / Writing in parallel
          3. Lambda       — aggregate
          4. Choice       — accept · maybe · reject
          5a accept/reject → SES email, done
          5b maybe         → waitForTaskToken: PAUSE for a human
      → employer decision  → SendTaskSuccess(token) resumes the execution
"""

from __future__ import annotations

import json
import logging
from functools import lru_cache
from pathlib import Path
from typing import Any, BinaryIO

from .config import get_settings

log = logging.getLogger("aws")


# --------------------------------------------------------------------------- #
#  Lazy boto3 clients — built once, only if/when AWS is configured.
# --------------------------------------------------------------------------- #
def _client_kwargs() -> dict[str, Any]:
    s = get_settings()
    kwargs: dict[str, Any] = {"region_name": s.aws_region}
    # Only pass explicit creds if the user put them in .env; otherwise let boto3
    # use its default credential chain (env, ~/.aws, instance role, …).
    if s.aws_access_key_id and s.aws_secret_access_key:
        kwargs["aws_access_key_id"] = s.aws_access_key_id
        kwargs["aws_secret_access_key"] = s.aws_secret_access_key
        if s.aws_session_token:
            kwargs["aws_session_token"] = s.aws_session_token
    return kwargs


@lru_cache
def _s3():
    import boto3  # imported lazily so the server runs without boto3 installed

    return boto3.client("s3", **_client_kwargs())


@lru_cache
def _sfn():
    import boto3

    return boto3.client("stepfunctions", **_client_kwargs())


# --------------------------------------------------------------------------- #
#  S3 — store the résumé (this is the event source for Step Functions).
# --------------------------------------------------------------------------- #
def upload_resume(key: str, fileobj: BinaryIO, content_type: str) -> tuple[str, str]:
    """
    Store an uploaded résumé and return (storage, location).

    storage  = "s3"    → location is an s3://bucket/key URI
    storage  = "local" → location is the on-disk path (AWS not configured)
    """
    s = get_settings()
    if s.s3_enabled:
        _s3().upload_fileobj(
            fileobj,
            s.s3_bucket,
            key,
            ExtraArgs={"ContentType": content_type},
        )
        uri = f"s3://{s.s3_bucket}/{key}"
        log.info("uploaded résumé to %s", uri)
        return "s3", uri

    # ---- local fallback -------------------------------------------------
    dest = Path(s.local_upload_dir) / key
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open("wb") as f:
        f.write(fileobj.read())
    log.info("stored résumé locally at %s", dest)
    return "local", str(dest)


def presign_put(key: str, content_type: str, expires_in: int = 900) -> str | None:
    """
    Generate a presigned S3 PUT URL so the browser can upload straight to S3
    (the scalable pattern — bytes never touch this server). Returns None when
    S3 isn't configured.
    """
    s = get_settings()
    if not s.s3_enabled:
        return None
    return _s3().generate_presigned_url(
        "put_object",
        Params={"Bucket": s.s3_bucket, "Key": key, "ContentType": content_type},
        ExpiresIn=expires_in,
    )


# --------------------------------------------------------------------------- #
#  Step Functions — start an execution / resume a paused one.
# --------------------------------------------------------------------------- #
def start_execution(name: str, payload: dict[str, Any]) -> str | None:
    """
    Start a state-machine execution. In the real setup the S3 event triggers
    this automatically, but starting it explicitly is handy for an API-driven
    flow (and for the demo). Returns the executionArn, or None in local mode.
    """
    s = get_settings()
    if not s.step_functions_enabled:
        log.info("step functions not configured — skipping start (%s)", name)
        return None
    resp = _sfn().start_execution(
        stateMachineArn=s.state_machine_arn,
        name=name,
        input=json.dumps(payload),
    )
    arn = resp["executionArn"]
    log.info("started execution %s", arn)
    return arn


def send_task_success(task_token: str, output: dict[str, Any]) -> bool:
    """
    Resume a paused (waitForTaskToken) execution with the human's decision.
    Returns True if the call was actually made.
    """
    s = get_settings()
    if not s.step_functions_enabled or not task_token:
        log.info("no step functions / token — skipping SendTaskSuccess")
        return False
    _sfn().send_task_success(taskToken=task_token, output=json.dumps(output))
    log.info("sent task success for token %s…", task_token[:12])
    return True


def send_task_failure(task_token: str, error: str, cause: str = "") -> bool:
    """Fail a paused execution (e.g. reviewer rejects with a hard stop)."""
    s = get_settings()
    if not s.step_functions_enabled or not task_token:
        return False
    _sfn().send_task_failure(taskToken=task_token, error=error, cause=cause)
    return True
