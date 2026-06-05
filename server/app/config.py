"""
config.py — 12-factor settings for the backend.

Everything that points at AWS is OPTIONAL. With nothing configured the server
runs in "local mode": uploads land in ./uploads and executions live in memory,
so the class demo works on any laptop with zero AWS setup. Fill in the AWS_*
values (env vars or a .env file) and the same endpoints start talking to real
S3 + Step Functions — no code change required.
"""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # --- AWS plumbing (all optional) -------------------------------------
    aws_region: str = "us-east-1"
    # The S3 bucket résumés are PUT into. The S3 ObjectCreated event is what
    # triggers the Step Functions state machine in the real architecture.
    s3_bucket: str | None = None
    # Key prefix inside the bucket, e.g. uploads land at  intake/<exec-id>.pdf
    s3_prefix: str = "intake"
    # ARN of the state machine to start. If unset we just record the execution
    # locally so the UI still has something to poll.
    state_machine_arn: str | None = None

    # AWS credentials are picked up by boto3 the usual way (env vars, shared
    # ~/.aws/credentials, instance role, …). You normally do NOT set these here;
    # they are exposed only so a quick demo can drop them in the .env file.
    aws_access_key_id: str | None = None
    aws_secret_access_key: str | None = None
    aws_session_token: str | None = None

    # --- Server -----------------------------------------------------------
    # Where to store uploads when running without S3.
    local_upload_dir: str = "uploads"
    # The Vite dev server origin(s) allowed to call this API (CORS).
    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]

    @property
    def s3_enabled(self) -> bool:
        return bool(self.s3_bucket)

    @property
    def step_functions_enabled(self) -> bool:
        return bool(self.state_machine_arn)


@lru_cache
def get_settings() -> Settings:
    """Cached singleton so the .env is read once per process."""
    return Settings()
