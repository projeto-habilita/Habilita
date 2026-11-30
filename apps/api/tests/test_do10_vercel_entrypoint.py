"""Testes do ponto de entrada serverless da API para a Vercel (DO-10 / Habilita#94)."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient


def test_do10_vercel_app_expoe_instancia_fastapi() -> None:
    """Confirma que apps/api/app.py expõe a instância FastAPI com rotas essenciais."""
    candidatos = [
        Path(__file__).resolve().parents[1] / "app.py",
    ]
    caminho = next((item for item in candidatos if item.exists()), None)
    assert caminho is not None, f"app.py não encontrado em {candidatos}"

    nome_modulo = "habilita_vercel_entrypoint"
    spec = importlib.util.spec_from_file_location(nome_modulo, caminho)
    assert spec is not None and spec.loader is not None
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[nome_modulo] = modulo
    try:
        spec.loader.exec_module(modulo)

        assert isinstance(modulo.app, FastAPI)
        paths = modulo.app.openapi()["paths"]
        assert "/healthz" in paths
        assert "/readyz" in paths
        assert "/internal/jobs/recalculo-vencimentos" in paths

        client = TestClient(modulo.app)
        resp = client.get("/healthz")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok"}
    finally:
        sys.modules.pop(nome_modulo, None)
