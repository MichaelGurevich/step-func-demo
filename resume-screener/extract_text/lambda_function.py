"""
extract_text — Step 1 of the Resume Screener pipeline.

Called by Step Functions with the S3 location of an uploaded resume PDF.
Runs AWS Textract synchronously to pull the text out of the document and
hands the plain text on to the parallel scoring branches.

No external dependencies — boto3 is built into the Lambda runtime.
No environment variables — Textract/S3 access comes from the Lambda IAM role.
"""

import boto3

# Textract client is created once per warm container (reused across invokes).
textract = boto3.client("textract")


def lambda_handler(event, context):
    """
    Input (from Step Functions):
        { "bucket": "resume-bucket", "key": "resumes/john_doe.pdf" }

    Output (passed to the parallel scoring state):
        {
          "bucket": "...",
          "key": "...",
          "extracted_text": "John Doe\\n5 years of experience..."
        }
    """
    bucket = event["bucket"]
    key = event["key"]

    try:
        # detect_document_text is the SYNCHRONOUS Textract API. Good for a demo:
        # one call, immediate result. (start_document_text_detection is async and
        # would require polling — overkill here.)
        response = textract.detect_document_text(
            Document={"S3Object": {"Bucket": bucket, "Name": key}}
        )

        # Textract returns a flat list of "Blocks". We only want the LINE blocks,
        # joined top-to-bottom into a single string.
        lines = [
            block["Text"]
            for block in response.get("Blocks", [])
            if block.get("BlockType") == "LINE"
        ]
        extracted_text = "\n".join(lines)

        return {
            "bucket": bucket,
            "key": key,
            "extracted_text": extracted_text,
        }

    except Exception as exc:
        # Return a clean, serializable error instead of crashing the state.
        # Step Functions can branch on this (or a Catch can route it) for the demo.
        return {
            "bucket": bucket,
            "key": key,
            "extracted_text": "",
            "error": f"Textract failed: {exc}",
        }
