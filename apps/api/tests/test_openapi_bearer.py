"""Achado A6 da homologação (#151): o Swagger precisa declarar o esquema Bearer."""

from fastapi.testclient import TestClient

from habilita.main import app


def test_a6_openapi_declara_bearer_nas_rotas_autenticadas() -> None:
    esquema = app.openapi()

    bearer = esquema["components"]["securitySchemes"]["bearerAuth"]
    assert (bearer["type"], bearer["scheme"]) == ("http", "bearer")
    assert {"bearerAuth": []} in esquema["paths"]["/contratos"]["get"]["security"]
    assert "security" not in esquema["paths"]["/healthz"]["get"]


def test_a6_sem_token_continua_401_problem_details() -> None:
    resposta = TestClient(app).get("/contratos")

    assert resposta.status_code == 401
    assert resposta.headers["content-type"].startswith("application/problem+json")
