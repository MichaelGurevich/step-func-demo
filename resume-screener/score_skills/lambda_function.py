"""
score_skills — one of three PARALLEL scoring branches.

Sends the resume text to the OpenAI Responses API and asks for a skills-match
score (0-100) plus a one-sentence reason.

Dependencies: the `openai` package is NOT in the Lambda runtime by default.
Package it with the function (pip install openai -t .) or attach it as a layer.

Environment variables:
    OPENAI_API_KEY — your OpenAI API key
    OPENAI_MODEL   — model name, e.g. "gpt-4o-mini"
"""

import json
import os

from openai import OpenAI

# Read config from the environment — never hardcode secrets.
OPENAI_MODEL = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")

# Build the client once per warm container so it is reused across invokes.
client = OpenAI(api_key=os.environ.get("OPENAI_API_KEY"))

# The instruction we send the model. {extracted_text} is filled in at runtime.
PROMPT_TEMPLATE = """You are a technical recruiter. Given the following resume text, score the candidate's skills match for a software engineering role out of 100.
Return ONLY a JSON object with two fields: "score" (integer 0-100) and "reason" (one sentence explanation).
Resume:
{extracted_text}"""


def _parse_model_json(text):
    """
    The model is asked to return raw JSON, but models sometimes wrap it in
    ```json ... ``` fences. Strip those, then json.loads. On any failure we
    return a safe default so the pipeline keeps moving.
    """
    cleaned = text.strip()
    if cleaned.startswith("```"):
        # drop the first fence line and any trailing fence
        cleaned = cleaned.split("```", 2)[1]
        if cleaned.startswith("json"):
            cleaned = cleaned[len("json"):]
        cleaned = cleaned.strip("`").strip()
    return json.loads(cleaned)


def lambda_handler(event, context):
    """
    Input:  { "extracted_text": "..." }
    Output: { "score": 78, "reason": "..." }
    """
    extracted_text = event.get("extracted_text", "")

    try:
        # Responses API (not Chat Completions). max_output_tokens is kept small —
        # we only need a short JSON object back.
        response = client.responses.create(
            model=OPENAI_MODEL,
            input=PROMPT_TEMPLATE.format(extracted_text=extracted_text),
            max_output_tokens=200,
        )

        # output_text is the convenience accessor for the model's text reply.
        result = _parse_model_json(response.output_text)

        return {
            "score": int(result["score"]),
            "reason": str(result["reason"]),
        }

    except Exception as exc:
        # Malformed output or API error — return a neutral, serializable result.
        return {
            "score": 0,
            "reason": f"Could not score skills: {exc}",
        }
