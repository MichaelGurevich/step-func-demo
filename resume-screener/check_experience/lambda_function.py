"""
check_experience — one of three PARALLEL scoring branches.

Sends the resume text to the OpenAI Responses API and asks the model to rate
the candidate's years of relevant experience (0-100) plus a one-sentence reason.

Dependencies: the `openai` package is NOT in the Lambda runtime by default.
Package it with the function (pip install openai -t .) or attach it as a layer.

Environment variables:
    OPENAI_API_KEY — your OpenAI API key
    OPENAI_MODEL   — model name, e.g. "gpt-4o-mini"
"""

import json
import os

from openai import OpenAI

OPENAI_MODEL = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
client = OpenAI(api_key=os.environ.get("OPENAI_API_KEY"))

PROMPT_TEMPLATE = """You are a technical recruiter. Given the following resume text, evaluate the candidate's years of relevant experience for a software engineering role. Score them out of 100 (0 = no experience, 100 = 10+ years of highly relevant experience).
Return ONLY a JSON object with two fields: "score" (integer 0-100) and "reason" (one sentence explanation).
Resume:
{extracted_text}"""


def _parse_model_json(text):
    """Strip optional ```json fences and parse. Raises on bad input (caught below)."""
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("```", 2)[1]
        if cleaned.startswith("json"):
            cleaned = cleaned[len("json"):]
        cleaned = cleaned.strip("`").strip()
    return json.loads(cleaned)


def lambda_handler(event, context):
    """
    Input:  { "extracted_text": "..." }
    Output: { "score": 65, "reason": "..." }
    """
    extracted_text = event.get("extracted_text", "")

    try:
        response = client.responses.create(
            model=OPENAI_MODEL,
            input=PROMPT_TEMPLATE.format(extracted_text=extracted_text),
            max_output_tokens=200,
        )
        result = _parse_model_json(response.output_text)

        return {
            "score": int(result["score"]),
            "reason": str(result["reason"]),
        }

    except Exception as exc:
        return {
            "score": 0,
            "reason": f"Could not evaluate experience: {exc}",
        }
