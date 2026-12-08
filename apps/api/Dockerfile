# Imagem da API do Habilita. Dois alvos (`--target`):
#   dev  -> recarrega sozinha ao editar o código (usada no docker compose)
#   prod -> enxuta, sem ferramentas de desenvolvimento (será usada no Render e execução local)
# Versões fixadas por tag exata + digest (sha256) para o build ser reproduzível.

# uv 0.13.1 (gerenciador de dependências Python)
FROM ghcr.io/astral-sh/uv:0.13.9@sha256:d3b601f0c7b118bc1753febf7c41cc80981df678445e0254284eecf84db79a7d AS uv

# ---------------------------------------------------------------------
# base: Python 3.12.15 (Debian 13 "trixie") comum a todos os estágios
# ---------------------------------------------------------------------
# python:3.12.15-slim
FROM python:3.12.16-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b AS base

# - sem .pyc (menos lixo) e logs sem buffer (aparecem na hora no `docker logs`)
# - PORT: porta da API (Render e execução local usam PORT); padrão 8000
# - /opt/venv: ambiente virtual com as dependências, fora de /app para o volume não sobrescrevê-lo
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000 \
    PATH="/opt/venv/bin:$PATH"

# Aplica patches de segurança (libzstd1, zlib1g e OpenSSL) e cria usuário comum (UID/GID 1000).
RUN apt-get update \
    && apt-get install --only-upgrade -y --no-install-recommends \
        libzstd1 zlib1g libssl3t64 openssl openssl-provider-legacy \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 app \
    && useradd --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin app

WORKDIR /app
EXPOSE 8000

# Sem curl na imagem: o healthcheck usa o próprio Python.
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=5 \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ.get('PORT', '8000') + '/healthz', timeout=3)"]

# ---------------------------------------------------------------------
# build-prod: instala só as dependências de execução (sem grupo dev)
# ---------------------------------------------------------------------
FROM base AS build-prod
COPY --from=uv /uv /bin/uv
ENV UV_PROJECT_ENVIRONMENT=/opt/venv UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
COPY pyproject.toml uv.lock ./
# `--frozen`: usa o uv.lock exatamente como está (falha se estiver desatualizado).
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project
COPY src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-editable

# ---------------------------------------------------------------------
# build-dev: dependências de execução + ferramentas de desenvolvimento
# ---------------------------------------------------------------------
FROM base AS build-dev
COPY --from=uv /uv /bin/uv
ENV UV_PROJECT_ENVIRONMENT=/opt/venv UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
COPY pyproject.toml uv.lock ./
COPY src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen

# ---------------------------------------------------------------------
# dev: recarga automática. O código vem de um volume montado em /app/src.
# ---------------------------------------------------------------------
FROM base AS dev
COPY --from=build-dev /opt/venv /opt/venv
COPY pyproject.toml ./
COPY src ./src
# /app gravável pelo usuário comum: ruff, mypy e pytest criam pastas de cache aqui.
RUN chown 1000:1000 /app
USER 1000:1000
# `sh -c` só para expandir ${PORT}; `exec` faz o Uvicorn receber os sinais de parada.
CMD ["sh", "-c", "exec uvicorn habilita.main:app --reload --reload-dir /app/src --host 0.0.0.0 --port \"${PORT}\""]

# ---------------------------------------------------------------------
# prod: sem recarga, sem ferramentas de desenvolvimento, usuário não-root
# ---------------------------------------------------------------------
FROM base AS prod
COPY --from=build-prod /opt/venv /opt/venv
USER 1000:1000
CMD ["python", "-m", "habilita"]
