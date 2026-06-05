# screen — the single API entry point for the demo front-end.
#
# Flow:  index.html  ->  POST /screen { filename, pdfBase64, candidate }
#          -> this Lambda: store the PDF in S3, then run the Step Functions
#             EXPRESS workflow SYNCHRONOUSLY (StartSyncExecution) and return the
#             yes/no decision in the same HTTP response.
#
# Why Express + StartSyncExecution: it returns the workflow's output in one call,
# so the browser gets the answer immediately — no polling, no callbacks.
#
# Environment variables:
#   S3_BUCKET          bucket to drop the resume into (Textract reads it)
#   STATE_MACHINE_ARN  ARN of the EXPRESS state machine
#
# IAM: this Lambda's role needs  s3:PutObject  and  states:StartSyncExecution.

import base64
import json
import os
import uuid

import boto3

s3 = boto3.client("s3")
sfn = boto3.client("stepfunctions")

S3_BUCKET = os.environ.get("S3_BUCKET")
STATE_MACHINE_ARN = os.environ.get("STATE_MACHINE_ARN")

# CORS so the static index.html (any origin) can call us during the demo.
CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
}


def _resp(status, body):
    return {"statusCode": status, "headers": {"Content-Type": "application/json", **CORS},
            "body": json.dumps(body)}


def lambda_handler(event, context):
    # API Gateway (HTTP API, proxy) puts the raw request body in event["body"];
    # it may be base64-encoded by the gateway itself.
    if event.get("requestContext", {}).get("http", {}).get("method") == "OPTIONS":
        return _resp(200, {})  # CORS preflight

    raw = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8")
    payload = json.loads(raw)

    pdf_b64 = payload.get("pdfBase64", "")
    filename = payload.get("filename", "resume.pdf")

    if not pdf_b64:
        return _resp(400, {"error": "Missing pdfBase64"})
    if not S3_BUCKET or not STATE_MACHINE_ARN:
        return _resp(500, {"error": "Lambda not configured (S3_BUCKET / STATE_MACHINE_ARN)"})

    try:
        # 1) Store the resume in S3 (Textract works off an S3 object).
        ext = ".pdf" if filename.lower().endswith(".pdf") else ".pdf"
        key = f"resumes/{uuid.uuid4().hex}{ext}"
        s3.put_object(
            Bucket=S3_BUCKET,
            Key=key,
            Body=base64.b64decode(pdf_b64),
            ContentType="application/pdf",
        )

        # 2) Run the pipeline synchronously and wait for the answer.
        run = sfn.start_sync_execution(
            stateMachineArn=STATE_MACHINE_ARN,
            input=json.dumps({"bucket": S3_BUCKET, "key": key}),
        )

        if run.get("status") != "SUCCEEDED":
            return _resp(502, {"error": f"Workflow {run.get('status')}", "cause": run.get("cause", "")})

        # 3) The workflow output (aggregate_scores) is a JSON string — return it as-is.
        result = json.loads(run["output"])
        return _resp(200, result)

    except Exception as exc:
        return _resp(500, {"error": f"Screening failed: {exc}"})
