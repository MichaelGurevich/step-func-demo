"""
store.py — a tiny in-memory record of executions.

In production the source of truth is Step Functions itself (GetExecutionHistory)
plus maybe a DynamoDB table. For the class demo we keep a thread-safe dict so
the employer dashboard has something to list and poll. Restarting the server
clears it — which is exactly what you want in a classroom.
"""

from __future__ import annotations

import threading
import time
from typing import Optional

from .models import Decision, ExecutionView, Status


class ExecutionStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, ExecutionView] = {}

    def create(
        self,
        execution_id: str,
        file_name: str,
        s3_key: str,
        s3_uri: Optional[str],
        execution_arn: Optional[str],
        name: Optional[str] = None,
        email: Optional[str] = None,
        role: Optional[str] = None,
    ) -> ExecutionView:
        now = time.time()
        view = ExecutionView(
            execution_id=execution_id,
            execution_arn=execution_arn,
            file_name=file_name,
            s3_key=s3_key,
            s3_uri=s3_uri,
            status="processing",
            name=name or None,
            email=email or None,
            role=role or None,
            created_at=now,
            updated_at=now,
        )
        with self._lock:
            self._items[execution_id] = view
        return view

    def get(self, execution_id: str) -> Optional[ExecutionView]:
        with self._lock:
            return self._items.get(execution_id)

    def list(self) -> list[ExecutionView]:
        with self._lock:
            # newest first, like the dashboard shows
            return sorted(self._items.values(), key=lambda v: v.created_at, reverse=True)

    def update(
        self,
        execution_id: str,
        *,
        status: Optional[Status] = None,
        decision: Optional[Decision] = None,
        task_token: Optional[str] = None,
        name: Optional[str] = None,
        email: Optional[str] = None,
        summary: Optional[str] = None,
        extracted_text: Optional[str] = None,
    ) -> Optional[ExecutionView]:
        with self._lock:
            view = self._items.get(execution_id)
            if not view:
                return None
            if status is not None:
                view.status = status
            if decision is not None:
                view.decision = decision
            if task_token is not None:
                view.task_token = task_token
            if name:
                view.name = name
            if email:
                view.email = email
            if summary:
                view.summary = summary
            if extracted_text is not None:
                view.extracted_text = extracted_text
            view.updated_at = time.time()
            return view


# Module-level singleton shared across requests.
store = ExecutionStore()
