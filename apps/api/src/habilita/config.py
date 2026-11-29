"""Configuração da aplicação, lida de variáveis de ambiente.

Os valores padrão servem para o ambiente local. Se algum valor for inválido
(por exemplo PORT=abc), a aplicação falha ao iniciar, em vez de rodar errada.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import AliasChoices, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

# Chave pública demo padrão do Supabase local (iss "supabase-demo")
CHAVE_DEMO_SUPABASE: str = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyAgCiAgICAicm9sZSI6ICJzZXJ2aWNlX3JvbGUiLAogICAgImlzcyI6ICJzdXBhYmFzZS1kZW1vIiwK"
    "ICAgICJpYXQiOiAxNjQxNzY5MjAwLAogICAgImV4cCI6IDE3OTk1MzU2MDAKfQ."
    "DaYlNEoUrrEn2Ig7tqibS-PHK5vgusbcbo7X36XVt4Q"
)
TOKEN_DEMO_JOB: str = "demo-job-token-for-local-only"  # noqa: S105


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        extra="forbid",
        frozen=True,
        populate_by_name=True,
    )

    # Ambiente em que a API roda (APP_ENV ou ENV).
    app_env: Literal["local", "ci", "prod"] = Field(
        default="local",
        validation_alias=AliasChoices("APP_ENV", "ENV"),
    )
    # Nível de detalhe dos logs (LOG_LEVEL). Logs nunca devem ter dados pessoais.
    log_level: Literal["debug", "info", "warning", "error"] = "info"
    # Porta em que a API escuta (PORT). O Render e a execução local definem PORT.
    port: int = Field(default=8000, ge=1, le=65535)
    # ID do projeto Firebase (FIREBASE_PROJECT_ID). `demo-` roda só nos emuladores.
    firebase_project_id: str = Field(default="demo-habilita", min_length=1, max_length=64)
    # Chave HMAC para anonimização/hashing de CPF (CPF_HMAC_KEY).
    cpf_hmac_key: str = Field(
        default="demo-cpf-hmac-key-for-emulator-only",
        min_length=16,
    )

    # Origens permitidas para CORS (CORS_ORIGINS).
    # NoDecode impede que o pydantic-settings tente fazer json.loads antes do validador.
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:5173", "http://127.0.0.1:5173"]
    )

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: object) -> list[str]:
        origens: list[str] = []
        if isinstance(v, str):
            v = v.strip()
            if not v:
                return []
            if v.startswith("["):
                import json

                origens = [str(item).strip() for item in json.loads(v)]
            else:
                origens = [origem.strip() for origem in v.split(",") if origem.strip()]
        elif isinstance(v, (list, tuple, set)):
            origens = [str(item).strip() for item in v if str(item).strip()]

        if "*" in origens or any(origem == "*" for origem in origens):
            raise ValueError("A origem '*' não é permitida por segurança (RFC 6454 / ADR 0010).")

        return origens

    @model_validator(mode="after")
    def validar_seguranca(self) -> Settings:
        """Garante requisitos estritos de segurança por ambiente (BE-01, BE-03, ADR 0010)."""
        if self.app_env != "local" and (
            not self.cpf_hmac_key or self.cpf_hmac_key == "demo-cpf-hmac-key-for-emulator-only"
        ):
            raise ValueError(
                "CPF_HMAC_KEY deve ser configurada obrigatoriamente fora do ambiente local."
            )

        if self.app_env == "prod":
            if not self.cors_origins:
                raise ValueError("Em produção (APP_ENV=prod), CORS_ORIGINS não pode ser vazia.")
            for origem in self.cors_origins:
                if not origem.startswith("https://"):
                    raise ValueError(
                        f"Em produção (APP_ENV=prod), todas as origens devem usar HTTPS: {origem!r}"
                    )
        return self

    # Supabase Storage (Plano Custo Zero - ADR 0006 e ADR 0010)
    # URL interna da API de Storage (no Compose é http://storage:5000, em prod é a URL do Supabase)
    storage_url: str = Field(default="http://storage:5000", min_length=1)
    # URL pública usada pelos clientes/navegador (no Compose é http://127.0.0.1:5000)
    storage_public_url: str = Field(default="http://127.0.0.1:5000", min_length=1)
    # Nome do bucket privado de documentos
    storage_bucket: str = Field(default="documentos", min_length=1)
    # Chave service_role (SecretStr). Em prod, deve ser fornecida via ambiente e nunca ser a demo.
    supabase_service_key: SecretStr = Field(default=SecretStr(""))

    # Job diário de recálculo e expurgo (ADR 0007 e ADR 0010)
    # Token compartilhado com o GitHub Actions (mínimo de 16 caracteres quando configurado).
    job_token: SecretStr = Field(default=SecretStr(TOKEN_DEMO_JOB))
    # Prazo de retenção para expurgo de arquivos em dias (ADR 0006 §3.4 / DO-13).
    expurgo_retencao_dias: int = Field(default=90, ge=1, le=3650)
    # Credencial opcional da conta de serviço do Firebase Admin em JSON ou Base64 (SG-05).
    firebase_service_account_json: SecretStr = Field(default=SecretStr(""))

    @model_validator(mode="after")
    def validar_segredos_em_prod(self) -> Settings:
        """Garante que segredos obrigatórios não estejam vazios ou com chaves demo em produção."""
        if self.app_env == "prod":
            chave = self.supabase_service_key.get_secret_value().strip()
            if not chave or chave == CHAVE_DEMO_SUPABASE:
                raise ValueError(
                    "Em produção (APP_ENV=prod), SUPABASE_SERVICE_KEY é obrigatória "
                    "e não pode usar a chave demo."
                )
            token_job = self.job_token.get_secret_value().strip()
            if not token_job or len(token_job) < 16 or token_job == TOKEN_DEMO_JOB:
                raise ValueError(
                    "Em produção (APP_ENV=prod), JOB_TOKEN é obrigatório (mínimo 16 caracteres) "
                    "e não pode usar o valor demo."
                )
        return self


def get_settings() -> Settings:
    return Settings()
