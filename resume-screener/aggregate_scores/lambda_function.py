"""
aggregate_scores — final state: combine the three parallel scores into a yes/no.

Step Functions hands us the output of the Parallel state as a LIST, in branch
order:
    event[0] -> score_skills      result
    event[1] -> check_experience  result
    event[2] -> detect_red_flags  result

We compute a weighted average and turn it into a BINARY decision. This is the
last state in the (Express) workflow, so this return value is exactly what the
caller receives synchronously.

No external dependencies, no environment variables.
"""

# Single cutoff for the yes/no call — tune to taste for the demo.
ACCEPT_THRESHOLD = 60


def lambda_handler(event, context):
    """
    Input (Parallel state output):
        [
          { "score": 78, "reason": "..." },   # skills
          { "score": 65, "reason": "..." },   # experience
          { "score": 85, "reason": "..." }    # red flags (100 = clean)
        ]

    Output:
        {
          "decision": "accept",   # "accept" (yes) or "reject" (no)
          "total_score": 76,
          "skills_score": 78,     "skills_reason": "...",
          "experience_score": 65, "experience_reason": "...",
          "red_flags_score": 85,  "red_flags_reason": "..."
        }
    """
    try:
        skills = event[0]
        experience = event[1]
        red_flags = event[2]

        skills_score = int(skills.get("score", 0))
        experience_score = int(experience.get("score", 0))
        red_flags_score = int(red_flags.get("score", 0))

        # Weighting rationale:
        #   Skills (40%)      — most important for a software engineering role.
        #   Experience (35%)  — strong signal, but slightly below raw skill.
        #   Red flags (25%)   — a sanity check; already inverted (100 = clean),
        #                       so a higher value safely pushes the total up.
        total_score = round(
            skills_score * 0.40
            + experience_score * 0.35
            + red_flags_score * 0.25
        )

        # Binary decision: yes ("accept") or no ("reject"). Lowercase exactly.
        decision = "accept" if total_score >= ACCEPT_THRESHOLD else "reject"

        return {
            "decision": decision,
            "total_score": total_score,
            "skills_score": skills_score,
            "skills_reason": skills.get("reason", ""),
            "experience_score": experience_score,
            "experience_reason": experience.get("reason", ""),
            "red_flags_score": red_flags_score,
            "red_flags_reason": red_flags.get("reason", ""),
        }

    except Exception as exc:
        # Fail safe: anything unexpected becomes a "reject" with an explanation,
        # so the pipeline still produces a valid, serializable decision.
        return {
            "decision": "reject",
            "total_score": 0,
            "error": f"Aggregation failed: {exc}",
        }
