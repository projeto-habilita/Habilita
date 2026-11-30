"""Testes de integração da Jornada J5 — Portaria: consulta por CPF e registro de acesso (H04, H18).

Cobre:
- H04.CA1 / H18.CA1: Porteiro consulta trabalhador liberado (VERDE/AMARELO em contrato vigente)
  e registra ENTRADA (201), recusando segundo uso do mesmo consultaId (409).
- H04.CA2 / QA-15 (#67 / #90 / ADR 0008): Porteiro consulta trabalhador BLOQUEADO e recebe apenas
  resultado + orientação genérica, sem nenhum dado de documento, URL, semáforo, motivo ou contrato.
- H04.CA3: CPF inexistente ou de outro tenant retorna NAO_CADASTRADO sem campo trabalhador.
- H04.CA4 (T-RL-01, T-RL-02): Rate limit de 30 consultas/minuto por usuário (31ª -> 429 Retry-After;
  outro porteiro do mesmo tenant continua recebendo 200).
- H18.CA2: Proíbe registrar ENTRADA para consulta BLOQUEADO/NAO_CADASTRADO (422) e proíbe papel
  terceirizada nas rotas da portaria (403).
- H18.CA3: Consulta com mais de 10 minutos responde 409 em `POST /acessos`.
- H04.CA6: Toda consulta gera 1 registro de auditoria com o resultado (sem CPF).
- Isolamento: consulta de outro tenant -> 404; admin/analista em `POST /acessos` -> 403;
  CPF inválido -> 400.
"""

from __future__ import annotations

import datetime
import io
from typing import Any

import pytest
from fastapi.testclient import TestClient

from habilita.cadastros.repositorio import CadastrosRepositorio
from habilita.portaria import rotas as portaria_rotas
from habilita.portaria.rotas import resetar_rate_limit_portaria_para_testes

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


def test_h04_ca4_t_rl_01_02_rate_limit_30_consultas_por_minuto_por_usuario(
    client: TestClient,
    headers_porteiro_alfa: dict[str, str],
) -> None:
    """T-RL-01 e T-RL-02: 30ª consulta responde 200; 31ª responde 429; porteiro B recebe 200."""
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
