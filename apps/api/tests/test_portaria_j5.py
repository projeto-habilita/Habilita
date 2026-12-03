"""Testes de integração da Jornada J5 — Portaria: consulta por CPF e registro de acesso (H04, H18).

Cobre:
- H04.CA1 / H18.CA1: Porteiro consulta trabalhador liberado (VERDE e AMARELO/A_VENCER em contrato
  vigente) e registra ENTRADA (201), recusando segundo uso do mesmo consultaId (409).
- H04.CA2 / QA-15 (#67 / #90 / ADR 0008): Porteiro consulta trabalhador BLOQUEADO e recebe apenas
  resultado + orientação genérica, sem nenhum dado de documento, URL, semáforo, motivo ou contrato.
- H04.CA3: CPF inexistente ou de outro tenant retorna NAO_CADASTRADO sem campo trabalhador.
- H04.CA4 (ADR 0008): CPF é enviado exclusivamente no corpo do POST, nunca aceito na URL/query e
  nunca registrado em logs (nem 11 dígitos seguidos) ou eventos de auditoria.
- ADR 0008 (T-RL-01, T-RL-02): Rate limit de 30 consultas/minuto por usuário (31ª -> 429
  Retry-After; outro porteiro do mesmo tenant continua recebendo 200).
- H18.CA2: Proíbe registrar ENTRADA para consulta BLOQUEADO ou NAO_CADASTRADO (422), aceitando
  apenas BARRADO (201), e proíbe papel terceirizada nas rotas da portaria (403).
- H18.CA3: Consulta com mais de 10 minutos responde 409 em `POST /acessos`.
- H18.CA4: Reuso sequencial e concorrente do mesmo consultaId permite apenas 1 registro (201) e
  responde 409 Conflict para todas as tentativas adicionais.
- H04.CA6: Toda consulta gera 1 registro de auditoria com o resultado (sem CPF).
- Isolamento: consulta de outro tenant -> 404; admin/analista em `POST /acessos` -> 403;
  CPF inválido -> 400.
"""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import hmac
import io
import logging
import re
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from habilita.cadastros.repositorio import (
    _BANCO_AUDITORIA,
    _BANCO_CONTRATOS,
    CadastrosRepositorio,
)
from habilita.comum.firestore import obter_firestore_client
from habilita.config import get_settings
from habilita.conformidade.contagens import invalidar_contagem_contrato
from habilita.main import app
from habilita.portaria import rotas as portaria_rotas
from habilita.portaria.rotas import (
    _BANCO_ACESSOS,
    _BANCO_CONSULTAS,
    resetar_rate_limit_portaria_para_testes,
)
from habilita.trabalhadores.repositorio import _BANCO_DOCUMENTOS, _BANCO_TRABALHADORES

from .conftest import (
    CPF_TRB_BETA_1,
    CTR_ALFA_1,
    TER_ALFA_1,
    TNT_ALFA,
    criar_headers_autenticados,
)

UTC = getattr(datetime, "UTC", datetime.timezone.utc)  # noqa: UP017
PDF_FICTICIO = b"%PDF-1.4\nDOCUMENTO FICTICIO PORTARIA J5\n" + b"0" * 64


@pytest.fixture(autouse=True)
def _limpar_rate_limit() -> None:
    resetar_rate_limit_portaria_para_testes()


def _gerar_cpf_valido(semente: int) -> str:
    base = f"{930000000 + semente:09d}"
    d1 = sum(int(base[i]) * (10 - i) for i in range(9)) % 11
    d1 = 0 if d1 < 2 else 11 - d1
    b10 = base + str(d1)
    d2 = sum(int(b10[i]) * (11 - i) for i in range(10)) % 11
    d2 = 0 if d2 < 2 else 11 - d2
    return f"{base}{d1}{d2}"


def _limpar_registros_teste_portaria(
    *,
    tenant_id: str,
    cpf: str | None = None,
    trb_id: str | None = None,
    ctr_id: str | None = None,
    doc_id: str | None = None,
    consulta_id: str | None = None,
    acesso_ids: list[str] | None = None,
) -> None:
    """Limpa registros criados em Firestore Emulator e memória para evitar acoplamento local."""
    cpf_hash: str | None = None
    if cpf:
        chave_hmac = get_settings().cpf_hmac_key.encode("utf-8")
        cpf_hash = hmac.new(chave_hmac, cpf.encode("utf-8"), hashlib.sha256).hexdigest()

    db = obter_firestore_client()
    if db is not None:
        t_ref = db.collection("tenants").document(tenant_id)
        for acesso_id in acesso_ids or []:
            t_ref.collection("acessos").document(acesso_id).delete()
        if consulta_id:
            for snap in t_ref.collection("acessos").stream():
                if (snap.to_dict() or {}).get("consultaId") == consulta_id:
                    snap.reference.delete()
            t_ref.collection("consultasLiberacao").document(consulta_id).delete()
            for snap in t_ref.collection("auditoria").stream():
                if (snap.to_dict() or {}).get("consultaId") == consulta_id:
                    snap.reference.delete()
        if trb_id and doc_id:
            (
                t_ref.collection("trabalhadores")
                .document(trb_id)
                .collection("documentos")
                .document(doc_id)
                .delete()
            )
        if doc_id:
            t_ref.collection("documentos").document(doc_id).delete()
        if ctr_id and trb_id:
            (
                t_ref.collection("contratos")
                .document(ctr_id)
                .collection("alocacoes")
                .document(trb_id)
                .delete()
            )
        if ctr_id:
            t_ref.collection("contratos").document(ctr_id).delete()
        if trb_id:
            t_ref.collection("trabalhadores").document(trb_id).delete()
        if cpf_hash:
            t_ref.collection("indiceCpf").document(cpf_hash).delete()

    for acesso_id in acesso_ids or []:
        _BANCO_ACESSOS.get(tenant_id, {}).pop(acesso_id, None)
    if consulta_id:
        acessos_tenant = _BANCO_ACESSOS.get(tenant_id, {})
        for aid in [k for k, v in acessos_tenant.items() if v.get("consultaId") == consulta_id]:
            acessos_tenant.pop(aid, None)
        _BANCO_CONSULTAS.get(tenant_id, {}).pop(consulta_id, None)
        auditoria_tenant = _BANCO_AUDITORIA.get(tenant_id)
        if auditoria_tenant is not None:
            auditoria_tenant[:] = [
                e for e in auditoria_tenant if e.get("consultaId") != consulta_id
            ]
    if doc_id:
        _BANCO_DOCUMENTOS.get(tenant_id, {}).pop(doc_id, None)
    if ctr_id:
        _BANCO_CONTRATOS.get(tenant_id, {}).pop(ctr_id, None)
        invalidar_contagem_contrato(tenant_id, ctr_id, db)
    if trb_id:
        _BANCO_TRABALHADORES.get(tenant_id, {}).pop(trb_id, None)


def test_h04_ca1_h18_ca1_porteiro_consulta_liberado_e_registra_entrada(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """Trabalhador ativo em contrato vigente com exigências aprovadas retorna LIBERADO."""
    hoje = datetime.datetime.now(UTC).date()
    valido_ate = (hoje + datetime.timedelta(days=90)).isoformat()
    cpf = _gerar_cpf_valido(1)

    resp_trb = client.post(
        "/trabalhadores",
        json={"nome": "Trabalhador Liberado J5", "cpf": cpf, "terceirizadaId": TER_ALFA_1},
        headers=headers_admin_alfa,
    )
    assert resp_trb.status_code == 201
    trb_id = resp_trb.json()["id"]

    resp_ctr = client.post(
        "/contratos",
        json={
            "identificador": "CTR-J5-LIBERADO",
            "terceirizadaId": TER_ALFA_1,
            "dataInicio": (hoje - datetime.timedelta(days=10)).isoformat(),
            "dataFim": (hoje + datetime.timedelta(days=180)).isoformat(),
        },
        headers=headers_admin_alfa,
    )
    assert resp_ctr.status_code == 201
    ctr_id = resp_ctr.json()["id"]

    client.put(
        f"/contratos/{ctr_id}/exigencias",
        json={"tipoDocumentoIds": ["tip_aso"]},
        headers=headers_admin_alfa,
    )

    resp_up = client.post(
        f"/trabalhadores/{trb_id}/documentos",
        files={"arquivo": ("aso.pdf", io.BytesIO(PDF_FICTICIO), "application/pdf")},
        data={"tipoDocumentoId": "tip_aso", "validoAte": valido_ate},
        headers=headers_terceirizada_1_alfa,
    )
    doc_id = resp_up.json()["id"]
    client.post(f"/documentos/{doc_id}/aprovacao", headers=headers_analista_alfa)
    client.post(
        f"/contratos/{ctr_id}/alocacoes",
        json={"trabalhadorId": trb_id},
        headers=headers_admin_alfa,
    )

    resp_cons = client.post(
        "/liberacoes/consultas",
        json={"cpf": cpf},
        headers=headers_porteiro_alfa,
    )
    assert resp_cons.status_code == 200
    dados = resp_cons.json()
    assert dados["resultado"] == "LIBERADO"
    assert dados["trabalhador"]["id"] == trb_id
    assert dados["orientacao"] == "Acesso liberado. Registre a entrada."
    consulta_id = dados["consultaId"]

    # Registra ENTRADA vinculada ao consultaId -> 201
    resp_acesso = client.post(
        "/acessos",
        json={"consultaId": consulta_id, "decisao": "ENTRADA"},
        headers=headers_porteiro_alfa,
    )
    assert resp_acesso.status_code == 201
    acesso = resp_acesso.json()
    assert acesso["consultaId"] == consulta_id
    assert acesso["decisao"] == "ENTRADA"

    # Reutilizar o mesmo consultaId retorna 409 Conflict
    resp_dup = client.post(
        "/acessos",
        json={"consultaId": consulta_id, "decisao": "ENTRADA"},
        headers=headers_porteiro_alfa,
    )
    assert resp_dup.status_code == 409


def test_h04_ca1_porteiro_consulta_trabalhador_amarelo_a_vencer_retorna_liberado(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """H04.CA1: Trabalhador com semáforo AMARELO (documento A_VENCER <= 30d) retorna LIBERADO."""
    hoje = datetime.datetime.now(UTC).date()
    valido_em_20_dias = (hoje + datetime.timedelta(days=20)).isoformat()
    cpf = _gerar_cpf_valido(101)
    trb_id: str | None = None
    ctr_id: str | None = None
    doc_id: str | None = None
    consulta_id: str | None = None
    acesso_ids: list[str] = []

    try:
        resp_trb = client.post(
            "/trabalhadores",
            json={"nome": "Trabalhador Amarelo J5", "cpf": cpf, "terceirizadaId": TER_ALFA_1},
            headers=headers_admin_alfa,
        )
        assert resp_trb.status_code == 201
        trb_id = resp_trb.json()["id"]

        resp_ctr = client.post(
            "/contratos",
            json={
                "identificador": "CTR-J5-AMARELO",
                "terceirizadaId": TER_ALFA_1,
                "dataInicio": (hoje - datetime.timedelta(days=10)).isoformat(),
                "dataFim": (hoje + datetime.timedelta(days=180)).isoformat(),
            },
            headers=headers_admin_alfa,
        )
        assert resp_ctr.status_code == 201
        ctr_id = resp_ctr.json()["id"]

        resp_exig = client.put(
            f"/contratos/{ctr_id}/exigencias",
            json={"tipoDocumentoIds": ["tip_aso"]},
            headers=headers_admin_alfa,
        )
        assert resp_exig.status_code == 200

        resp_up = client.post(
            f"/trabalhadores/{trb_id}/documentos",
            files={"arquivo": ("aso_amarelo.pdf", io.BytesIO(PDF_FICTICIO), "application/pdf")},
            data={"tipoDocumentoId": "tip_aso", "validoAte": valido_em_20_dias},
            headers=headers_terceirizada_1_alfa,
        )
        assert resp_up.status_code == 201
        doc_id = resp_up.json()["id"]

        resp_aprov = client.post(f"/documentos/{doc_id}/aprovacao", headers=headers_analista_alfa)
        assert resp_aprov.status_code == 200

        resp_aloc = client.post(
            f"/contratos/{ctr_id}/alocacoes",
            json={"trabalhadorId": trb_id},
            headers=headers_admin_alfa,
        )
        assert resp_aloc.status_code == 201
        assert resp_aloc.json()["semaforo"] == "AMARELO"

        resp_cons = client.post(
            "/liberacoes/consultas",
            json={"cpf": cpf},
            headers=headers_porteiro_alfa,
        )
        assert resp_cons.status_code == 200
        dados: dict[str, Any] = resp_cons.json()
        consulta_id = dados["consultaId"]
        assert set(dados.keys()) == {
            "consultaId",
            "resultado",
            "trabalhador",
            "orientacao",
            "expiraEm",
        }
        assert dados["resultado"] == "LIBERADO"
        assert dados["orientacao"] == "Acesso liberado. Registre a entrada."
        assert set(dados["trabalhador"].keys()) == {"id", "nome", "cpfMascarado"}
        assert dados["trabalhador"]["id"] == trb_id
        assert dados["trabalhador"]["nome"] == "Trabalhador Amarelo J5"
        for campo_proibido in ("semaforo", "contratos", "foto", "documentos", "pendencias"):
            assert campo_proibido not in dados
            assert campo_proibido not in dados["trabalhador"]

        # Trabalhador amarelo liberado também pode registrar ENTRADA (201)
        resp_acesso = client.post(
            "/acessos",
            json={"consultaId": consulta_id, "decisao": "ENTRADA"},
            headers=headers_porteiro_alfa,
        )
        assert resp_acesso.status_code == 201
        acesso_dados = resp_acesso.json()
        acesso_ids.append(acesso_dados["id"])
        assert acesso_dados["decisao"] == "ENTRADA"
    finally:
        _limpar_registros_teste_portaria(
            tenant_id=TNT_ALFA,
            cpf=cpf,
            trb_id=trb_id,
            ctr_id=ctr_id,
            doc_id=doc_id,
            consulta_id=consulta_id,
            acesso_ids=acesso_ids,
        )


def test_h04_ca2_qa15_porteiro_consulta_bloqueado_sem_vazar_documentos_e_registra_barrado(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """QA-15 (ADR 0008): BLOQUEADO não vaza documentos, URLs, motivos, semáforo nem contratos."""
    cpf_ficticio = _gerar_cpf_valido(2)
    motivo_sentinela = "MOTIVO_CONFIDENCIAL_ASO_RASURADO_TESTE_QA15"

    resp_trb = client.post(
        "/trabalhadores",
        json={
            "nome": "Trabalhador Bloqueado QA15",
            "cpf": cpf_ficticio,
            "terceirizadaId": TER_ALFA_1,
        },
        headers=headers_admin_alfa,
    )
    assert resp_trb.status_code == 201
    trb_id = resp_trb.json()["id"]

    client.post(
        f"/contratos/{CTR_ALFA_1}/alocacoes",
        json={"trabalhadorId": trb_id},
        headers=headers_admin_alfa,
    )

    resp_up = client.post(
        f"/trabalhadores/{trb_id}/documentos",
        files={"arquivo": ("aso_qa15.pdf", io.BytesIO(PDF_FICTICIO), "application/pdf")},
        data={"tipoDocumentoId": "tip_aso", "validoAte": "2027-12-31"},
        headers=headers_terceirizada_1_alfa,
    )
    doc_id = resp_up.json()["id"]
    client.post(
        f"/documentos/{doc_id}/rejeicao",
        json={"motivo": motivo_sentinela},
        headers=headers_analista_alfa,
    )

    resp_consulta = client.post(
        "/liberacoes/consultas",
        json={"cpf": cpf_ficticio},
        headers=headers_porteiro_alfa,
    )
    assert resp_consulta.status_code == 200
    dados: dict[str, Any] = resp_consulta.json()

    assert set(dados.keys()) <= {
        "consultaId",
        "resultado",
        "trabalhador",
        "orientacao",
        "expiraEm",
    }
    assert {"consultaId", "resultado", "orientacao", "expiraEm"}.issubset(dados.keys())
    assert dados["resultado"] == "BLOQUEADO"
    assert set(dados["trabalhador"].keys()) == {"id", "nome", "cpfMascarado"}

    texto_bruto = resp_consulta.text
    for segredo in (
        motivo_sentinela,
        cpf_ficticio,
        "http://",
        "https://",
        "tip_aso",
        doc_id,
    ):
        assert segredo not in texto_bruto

    # Tentar registrar ENTRADA para trabalhador BLOQUEADO -> 422
    consulta_id = dados["consultaId"]
    resp_entrada_proibida = client.post(
        "/acessos",
        json={"consultaId": consulta_id, "decisao": "ENTRADA"},
        headers=headers_porteiro_alfa,
    )
    assert resp_entrada_proibida.status_code == 422

    # Registrar BARRADO -> 201
    resp_barrado = client.post(
        "/acessos",
        json={"consultaId": consulta_id, "decisao": "BARRADO"},
        headers=headers_porteiro_alfa,
    )
    assert resp_barrado.status_code == 201
    assert resp_barrado.json()["decisao"] == "BARRADO"


def test_h04_ca3_porteiro_consulta_cpf_nao_cadastrado_ou_outro_tenant(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """CPF inexistente ou pertencente a outro tenant retorna NAO_CADASTRADO sem trabalhador."""
    for cpf in (_gerar_cpf_valido(99), CPF_TRB_BETA_1):
        resp = client.post(
            "/liberacoes/consultas",
            json={"cpf": cpf},
            headers=headers_porteiro_alfa,
        )
        assert resp.status_code == 200
        dados = resp.json()
        assert dados["resultado"] == "NAO_CADASTRADO"
        assert "trabalhador" not in dados
        assert cpf not in resp.text
        assert "Alexandre Pires Barbosa" not in resp.text


def test_h04_ca4_cpf_enviado_no_corpo_nunca_na_url_ou_logs(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """H04.CA4 / ADR 0008: CPF aceito apenas no corpo do POST; nunca em URL, logs ou auditoria."""
    cpf_digitos = _gerar_cpf_valido(44)
    cpf_formatado = f"{cpf_digitos[:3]}.{cpf_digitos[3:6]}.{cpf_digitos[6:9]}-{cpf_digitos[9:]}"
    cpf_invalido = "12345678900"

    # 1. Contrato OpenAPI: /liberacoes/consultas só aceita POST com cpf no corpo (sem query/path)
    resp_openapi = client.get("/openapi.json")
    assert resp_openapi.status_code == 200
    spec = resp_openapi.json()
    path_item = spec["paths"]["/liberacoes/consultas"]
    assert "post" in path_item
    assert "get" not in path_item
    parametros = path_item["post"].get("parameters", [])
    assert all(p.get("name", "").lower() != "cpf" for p in parametros)
    assert "requestBody" in path_item["post"]

    # 2. Tentativas de passar CPF via URL/query ou path são rejeitadas
    resp_get_query = client.get(
        f"/liberacoes/consultas?cpf={cpf_digitos}",
        headers=headers_porteiro_alfa,
    )
    assert resp_get_query.status_code == 405

    resp_get_path = client.get(
        f"/liberacoes/consultas/{cpf_digitos}",
        headers=headers_porteiro_alfa,
    )
    assert resp_get_path.status_code in (404, 405)

    # 3. POST com CPF no corpo (sem máscara, com máscara e inválido) não vaza CPF em logs/respostas
    with caplog.at_level(logging.DEBUG):
        resp_ok_digitos = client.post(
            "/liberacoes/consultas",
            json={"cpf": cpf_digitos},
            headers={**headers_porteiro_alfa, "X-Request-Id": "req-h04-ca4-digitos"},
        )
        resp_ok_formatado = client.post(
            "/liberacoes/consultas",
            json={"cpf": cpf_formatado},
            headers={**headers_porteiro_alfa, "X-Request-Id": "req-h04-ca4-formatado"},
        )
        resp_invalido = client.post(
            "/liberacoes/consultas",
            json={"cpf": cpf_invalido},
            headers={**headers_porteiro_alfa, "X-Request-Id": "req-h04-ca4-invalido"},
        )

    assert resp_ok_digitos.status_code == 200
    assert resp_ok_formatado.status_code == 200
    assert resp_invalido.status_code == 400

    # Confirma que logs foram realmente emitidos pelo middleware de acesso
    logs_acesso = [r.getMessage() for r in caplog.records if r.name == "habilita.acesso"]
    assert len(logs_acesso) >= 3

    texto_logs = "\n".join(r.getMessage() for r in caplog.records)
    for segredo in (cpf_digitos, cpf_formatado, cpf_invalido):
        assert segredo not in texto_logs
        assert segredo not in resp_ok_digitos.text
        assert segredo not in resp_ok_formatado.text
        assert segredo not in resp_invalido.text

    # ADR 0008 §6: nenhuma sequência de 11 dígitos consecutivos nos logs da consulta
    assert re.search(r"(?<!\d)\d{11}(?!\d)", texto_logs) is None

    # Auditoria também não contém CPF
    consultas_ids = {
        resp_ok_digitos.json()["consultaId"],
        resp_ok_formatado.json()["consultaId"],
    }
    eventos = [
        e
        for e in CadastrosRepositorio(tenant_id=TNT_ALFA).listar_auditoria()
        if e.get("consultaId") in consultas_ids
    ]
    assert len(eventos) == 2
    texto_auditoria = str(eventos)
    assert cpf_digitos not in texto_auditoria
    assert cpf_formatado not in texto_auditoria
    assert re.search(r"(?<!\d)\d{11}(?!\d)", texto_auditoria) is None


def test_adr0008_t_rl_01_02_rate_limit_30_consultas_por_minuto_por_usuario(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """ADR 0008 (T-RL-01 e T-RL-02): 30ª consulta -> 200; 31ª -> 429; porteiro B -> 200."""
    cpf = _gerar_cpf_valido(50)
    for _ in range(30):
        resp_ok = client.post(
            "/liberacoes/consultas",
            json={"cpf": cpf},
            headers=headers_porteiro_alfa,
        )
        assert resp_ok.status_code == 200

    # 31ª consulta do mesmo porteiro no mesmo minuto -> 429 com Retry-After
    resp_429 = client.post(
        "/liberacoes/consultas",
        json={"cpf": cpf},
        headers=headers_porteiro_alfa,
    )
    assert resp_429.status_code == 429
    assert "Retry-After" in resp_429.headers
    assert "application/problem+json" in resp_429.headers.get("content-type", "")

    # Porteiro B do mesmo tenant consulta em seguida -> 200 (limite é por usuário)
    headers_porteiro_b = criar_headers_autenticados(
        tenant_id=TNT_ALFA,
        papel="porteiro",
        uid="uid_porteiro_alfa_2",
    )
    resp_b = client.post(
        "/liberacoes/consultas",
        json={"cpf": cpf},
        headers=headers_porteiro_b,
    )
    assert resp_b.status_code == 200


def test_h18_ca2_entrada_para_nao_cadastrado_retorna_422_e_aceita_barrado(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """H18.CA2: ENTRADA para consulta NAO_CADASTRADO responde 422; apenas BARRADO retorna 201."""
    cpf_inexistente = _gerar_cpf_valido(182)
    resp_cons = client.post(
        "/liberacoes/consultas",
        json={"cpf": cpf_inexistente},
        headers=headers_porteiro_alfa,
    )
    assert resp_cons.status_code == 200
    dados = resp_cons.json()
    assert dados["resultado"] == "NAO_CADASTRADO"
    assert "trabalhador" not in dados
    consulta_id = dados["consultaId"]

    # Tentar registrar ENTRADA para NAO_CADASTRADO -> 422 Problem Details
    resp_entrada = client.post(
        "/acessos",
        json={"consultaId": consulta_id, "decisao": "ENTRADA"},
        headers=headers_porteiro_alfa,
    )
    assert resp_entrada.status_code == 422
    assert "application/problem+json" in resp_entrada.headers.get("content-type", "")
    assert resp_entrada.json().get("status") == 422

    # A recusa 422 não consome a consulta: BARRADO em seguida retorna 201
    resp_barrado = client.post(
        "/acessos",
        json={"consultaId": consulta_id, "decisao": "BARRADO"},
        headers=headers_porteiro_alfa,
    )
    assert resp_barrado.status_code == 201
    assert resp_barrado.json()["consultaId"] == consulta_id
    assert resp_barrado.json()["decisao"] == "BARRADO"


def test_h18_ca2_terceirizada_proibida_nas_rotas_da_portaria_retorna_403(
    client: TestClient,
    headers_terceirizada_1_alfa: dict[str, str],
) -> None:
    """Papel terceirizada recebe 403 tanto na consulta de liberação quanto no registro de acesso."""
    resp_c = client.post(
        "/liberacoes/consultas",
        json={"cpf": _gerar_cpf_valido(77)},
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_c.status_code == 403

    resp_a = client.post(
        "/acessos",
        json={"consultaId": "cns_12345", "decisao": "BARRADO"},
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_a.status_code == 403


def test_h18_ca3_consulta_com_mais_de_10_minutos_retorna_409(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Consulta expirada (> 10 min) não pode ser usada: API responde 409 e exige nova consulta."""
    resp_cons = client.post(
        "/liberacoes/consultas",
        json={"cpf": _gerar_cpf_valido(31)},
        headers=headers_porteiro_alfa,
    )
    assert resp_cons.status_code == 200
    consulta_id = resp_cons.json()["consultaId"]

    daqui_11_min = datetime.datetime.now(UTC) + datetime.timedelta(minutes=11)
    monkeypatch.setattr(portaria_rotas, "_agora", lambda: daqui_11_min)

    resp = client.post(
        "/acessos",
        json={"consultaId": consulta_id, "decisao": "BARRADO"},
        headers=headers_porteiro_alfa,
    )
    assert resp.status_code == 409
    assert "application/problem+json" in resp.headers.get("content-type", "")


def test_h18_ca4_concorrencia_reuso_consulta_permite_apenas_um_registro(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """H18.CA4: 10 registros concorrentes com o mesmo consultaId -> 1x 201 e 9x 409."""
    hoje = datetime.datetime.now(UTC).date()
    valido_ate = (hoje + datetime.timedelta(days=120)).isoformat()
    cpf = _gerar_cpf_valido(184)
    trb_id: str | None = None
    ctr_id: str | None = None
    doc_id: str | None = None
    consulta_id: str | None = None
    acesso_ids: list[str] = []

    try:
        resp_trb = client.post(
            "/trabalhadores",
            json={"nome": "Trabalhador Concorrencia H18", "cpf": cpf, "terceirizadaId": TER_ALFA_1},
            headers=headers_admin_alfa,
        )
        assert resp_trb.status_code == 201
        trb_id = resp_trb.json()["id"]

        resp_ctr = client.post(
            "/contratos",
            json={
                "identificador": "CTR-J5-CONCORRENCIA",
                "terceirizadaId": TER_ALFA_1,
                "dataInicio": (hoje - datetime.timedelta(days=5)).isoformat(),
                "dataFim": (hoje + datetime.timedelta(days=180)).isoformat(),
            },
            headers=headers_admin_alfa,
        )
        assert resp_ctr.status_code == 201
        ctr_id = resp_ctr.json()["id"]

        assert (
            client.put(
                f"/contratos/{ctr_id}/exigencias",
                json={"tipoDocumentoIds": ["tip_aso"]},
                headers=headers_admin_alfa,
            ).status_code
            == 200
        )

        resp_up = client.post(
            f"/trabalhadores/{trb_id}/documentos",
            files={"arquivo": ("aso_conc.pdf", io.BytesIO(PDF_FICTICIO), "application/pdf")},
            data={"tipoDocumentoId": "tip_aso", "validoAte": valido_ate},
            headers=headers_terceirizada_1_alfa,
        )
        assert resp_up.status_code == 201
        doc_id = resp_up.json()["id"]
        resp_aprov = client.post(f"/documentos/{doc_id}/aprovacao", headers=headers_analista_alfa)
        assert resp_aprov.status_code == 200
        assert (
            client.post(
                f"/contratos/{ctr_id}/alocacoes",
                json={"trabalhadorId": trb_id},
                headers=headers_admin_alfa,
            ).status_code
            == 201
        )

        resp_cons = client.post(
            "/liberacoes/consultas",
            json={"cpf": cpf},
            headers=headers_porteiro_alfa,
        )
        assert resp_cons.status_code == 200
        assert resp_cons.json()["resultado"] == "LIBERADO"
        consulta_id = resp_cons.json()["consultaId"]

        total_concorrentes = 10

        async def _disparar_concorrentes() -> list[httpx.Response]:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
                tarefas = [
                    ac.post(
                        "/acessos",
                        json={"consultaId": consulta_id, "decisao": "ENTRADA"},
                        headers=headers_porteiro_alfa,
                    )
                    for _ in range(total_concorrentes)
                ]
                return list(await asyncio.gather(*tarefas))

        respostas = asyncio.run(_disparar_concorrentes())
        for r in respostas:
            if r.status_code == 201:
                acesso_id = r.json().get("id")
                if isinstance(acesso_id, str):
                    acesso_ids.append(acesso_id)

        codigos = [r.status_code for r in respostas]

        assert codigos.count(201) == 1, f"Esperado exatamente 1 HTTP 201, obtido: {codigos}"
        assert codigos.count(409) == total_concorrentes - 1, (
            f"Esperado {total_concorrentes - 1} HTTP 409, obtido: {codigos}"
        )
        for r in respostas:
            if r.status_code == 409:
                assert "application/problem+json" in r.headers.get("content-type", "")

        db = obter_firestore_client()
        if db is not None:
            t_ref = db.collection("tenants").document(TNT_ALFA)
            registros_acesso = [
                dados
                for snap in t_ref.collection("acessos").stream()
                if (dados := snap.to_dict() or {}).get("consultaId") == consulta_id
            ]
            assert len(registros_acesso) == 1
            snap_consulta = t_ref.collection("consultasLiberacao").document(consulta_id).get()
            assert snap_consulta.exists
            assert (snap_consulta.to_dict() or {}).get("acessoRegistrado") is True
        else:
            registros_acesso = [
                a
                for a in _BANCO_ACESSOS.get(TNT_ALFA, {}).values()
                if a.get("consultaId") == consulta_id
            ]
            assert len(registros_acesso) == 1
    finally:
        _limpar_registros_teste_portaria(
            tenant_id=TNT_ALFA,
            cpf=cpf,
            trb_id=trb_id,
            ctr_id=ctr_id,
            doc_id=doc_id,
            consulta_id=consulta_id,
            acesso_ids=acesso_ids,
        )


def test_h04_ca6_toda_consulta_gera_registro_de_auditoria_com_resultado(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """Cada consulta gera 1 evento CONSULTA_LIBERACAO na auditoria do tenant, sem o CPF."""
    cpf = _gerar_cpf_valido(32)
    resp = client.post(
        "/liberacoes/consultas",
        json={"cpf": cpf},
        headers=headers_porteiro_alfa,
    )
    assert resp.status_code == 200
    consulta_id = resp.json()["consultaId"]

    eventos = [
        e
        for e in CadastrosRepositorio(tenant_id=TNT_ALFA).listar_auditoria()
        if e.get("tipo") == "CONSULTA_LIBERACAO" and e.get("consultaId") == consulta_id
    ]
    assert len(eventos) == 1
    assert eventos[0]["resultado"] == "NAO_CADASTRADO"
    assert cpf not in str(eventos[0])


def test_h18_isolamento_consulta_de_outro_tenant_retorna_404(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
    headers_porteiro_beta: dict[str, str],
) -> None:
    """Porteiro de outro tenant não enxerga a consulta: 404 (nunca 403)."""
    resp_cons = client.post(
        "/liberacoes/consultas",
        json={"cpf": _gerar_cpf_valido(33)},
        headers=headers_porteiro_alfa,
    )
    consulta_id = resp_cons.json()["consultaId"]

    resp = client.post(
        "/acessos",
        json={"consultaId": consulta_id, "decisao": "BARRADO"},
        headers=headers_porteiro_beta,
    )
    assert resp.status_code == 404


def test_h18_admin_e_analista_proibidos_em_registrar_acesso_retorna_403(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
) -> None:
    """Só porteiro registra acesso; admin_contratante e analista_sst recebem 403."""
    for headers in (headers_admin_alfa, headers_analista_alfa):
        resp = client.post(
            "/acessos",
            json={"consultaId": "cns_12345", "decisao": "BARRADO"},
            headers=headers,
        )
        assert resp.status_code == 403


def test_h04_cpf_invalido_retorna_400(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """CPF com dígito verificador errado ou formato inválido responde 400 (Problem Details)."""
    for cpf in ("12345678900", "111.111.111-11", "abc"):
        resp = client.post(
            "/liberacoes/consultas",
            json={"cpf": cpf},
            headers=headers_porteiro_alfa,
        )
        assert resp.status_code == 400
        assert "application/problem+json" in resp.headers.get("content-type", "")
