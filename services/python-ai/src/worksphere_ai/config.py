from __future__ import annotations

from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    node_env: str = "development"
    port: int = 8000
    database_url: str = "postgresql://worksphere:worksphere_dev_password@127.0.0.1:5432/worksphere"
    internal_service_token: str = "dev-internal-service-token"
    ai_enabled: bool = True
    ai_provider: str = "mock"
    ai_chat_model: str = "gpt-4o-mini"
    ai_fallback_model: str = "mock-fallback-v1"
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    ai_timeout_seconds: float = 10.0
    ai_max_concurrency: int = 8
    ai_rate_limit_per_min: int = 30
    agent_max_steps: int = 5


@lru_cache
def get_settings() -> Settings:
    return Settings()
