"""Testes de regressão para o bloco HB-15 (OpenAPI, fila e duplicidade).

Cobre:
- BUG-011 (#120): Pendencia expõe `tipoDocumentoNome` mantendo compatibilidade com `tipoNome`.
- BUG-012 (#121): GET /documentos aceita `status` (OpenAPI) e `statusRevisao` (legado).
- BUG-014 (#123): Fila SST ordena pendentes por `enviadoEm` crescente (H12.CA1) e TTL <= 300 s.
- Issue #150: Rejeita upload repetido do mesmo sha256 quando já há documento PENDENTE (409).
"""

from __future__ import annotations

import datetime
import io
import time
import uuid

import pytest
from fastapi.testclient import TestClient

from .conftest import DOC_ALFA_1_ASO, TER_ALFA_1


def _gerar_cpf_valido(semente: int) -> str:
    base = f"{310_000_000 + semente:09d}"
    r1 = sum(int(base[i]) * (10 - i) for i in range(9)) % 11
    d1 = 0 if r1 < 2 else 11 - r1
    parcial = base + str(d1)
    r2 = sum(int(parcial[i]) * (11 - i) for i in range(10)) % 11
    d2 = 0 if r2 < 2 else 11 - r2
    return parcial + str(d2)


def _criar_trabalhador(client: TestClient, headers_admin: dict[str, str], semente: int) -> str:
    resp = client.post(
        "/trabalhadores",
        json={
            "nome": f"Trab HB15 {semente}",
            "cpf": _gerar_cpf_valido(semente),
            "terceirizadaId": TER_ALFA_1,
        },
        headers=headers_admin,
    )
    assert resp.status_code == 201
    return str(resp.json()["id"])


def test_bug_011_pendencia_expoe_tipo_documento_nome_e_mantem_compatibilidade(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
) -> None:
    """BUG-011 (#120): Pendencia traz `tipoDocumentoNome` conforme OpenAPI e mantém `tipoNome`."""
    trb_id = _criar_trabalhador(client, headers_admin_alfa, 775)
    resp_ctr = client.post(
        "/contratos",
        json={
            "identificador": "CTR-BUG011-01",
            "terceirizadaId": TER_ALFA_1,
            "dataInicio": "2026-01-01",
            "dataFim": "2027-12-31",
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
    assert (
        client.post(
            f"/contratos/{ctr_id}/alocacoes",
            json={"trabalhadorId": trb_id},
            headers=headers_admin_alfa,
        ).status_code
        == 201
    )

    resp = client.get(f"/trabalhadores/{trb_id}", headers=headers_terceirizada_1_alfa)
    assert resp.status_code == 200
    alocacoes = resp.json()["alocacoes"]
    assert alocacoes and alocacoes[0]["pendencias"]
    for pend in alocacoes[0]["pendencias"]:
        assert pend["tipoDocumentoNome"]
        assert pend["tipoNome"] == pend["tipoDocumentoNome"]


def test_bug_012_get_documentos_aceita_status_e_status_revisao(
    client: TestClient,
    headers_analista_alfa: dict[str, str],
) -> None:
    """BUG-012 (#121): GET /documentos filtra por `?status=` (OpenAPI) e `?statusRevisao=`."""
    resp_aprov = client.get("/documentos?status=APROVADO", headers=headers_analista_alfa)
    assert resp_aprov.status_code == 200
    itens_aprov = resp_aprov.json()["itens"]
    assert itens_aprov
    assert all(d["statusRevisao"] == "APROVADO" for d in itens_aprov)

    resp_legado = client.get("/documentos?statusRevisao=APROVADO", headers=headers_analista_alfa)
    assert resp_legado.status_code == 200
    assert [d["id"] for d in resp_legado.json()["itens"]] == [d["id"] for d in itens_aprov]


def test_h12_ca1_bug_014_fila_ordena_pendentes_por_enviado_em_crescente(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """H12.CA1 / BUG-014 (#123): Fila ordena por `enviadoEm` crescente e URL expira em <= 300 s."""
    trb_id = _criar_trabalhador(client, headers_admin_alfa, 776)

    uuid4_original = uuid.uuid4
    uuids_deterministicos = iter(
        [
            uuid.UUID("ffffffff-0000-4000-8000-000000000001"),
            uuid.UUID("00000000-0000-4000-8000-000000000002"),
        ]
    )
    monkeypatch.setattr(
        "habilita.trabalhadores.repositorio.uuid.uuid4",
        lambda: next(uuids_deterministicos, uuid4_original()),
    )

    resp_antigo = client.post(
        f"/trabalhadores/{trb_id}/documentos",
        files={"arquivo": ("nr10.pdf", io.BytesIO(b"%PDF-1.4 fifo-1"), "application/pdf")},
        data={"tipoDocumentoId": "tip_nr10", "validoAte": "2027-12-31"},
        headers={**headers_terceirizada_1_alfa, "X-Request-Id": "req-bug014-1"},
    )
    assert resp_antigo.status_code == 201
    doc_antigo_id = resp_antigo.json()["id"]

    time.sleep(0.05)

    resp_novo = client.post(
        f"/trabalhadores/{trb_id}/documentos",
        files={"arquivo": ("nr35.pdf", io.BytesIO(b"%PDF-1.4 fifo-2"), "application/pdf")},
        data={"tipoDocumentoId": "tip_nr35", "validoAte": "2027-12-31"},
        headers={**headers_terceirizada_1_alfa, "X-Request-Id": "req-bug014-2"},
    )
    assert resp_novo.status_code == 201
    doc_novo_id = resp_novo.json()["id"]
    assert doc_novo_id < doc_antigo_id

    ids_ordenados: list[str] = []
    cursor: str | None = None
    for _ in range(20):
        params = {"status": "PENDENTE", "limite": "50", **({"cursor": cursor} if cursor else {})}
        resp = client.get("/documentos", params=params, headers=headers_analista_alfa)
        assert resp.status_code == 200
        pagina = resp.json()
        ids_ordenados.extend(str(d["id"]) for d in pagina["itens"])
        cursor = pagina.get("proximoCursor")
        if not cursor:
            break

    assert doc_antigo_id in ids_ordenados
    assert doc_novo_id in ids_ordenados
    assert ids_ordenados.index(doc_antigo_id) < ids_ordenados.index(doc_novo_id)

    # H12.CA3: TTL da URL assinada deve respeitar <= 300 segundos
    agora = datetime.datetime.now(datetime.UTC)
    resp_url = client.post(
        f"/documentos/{DOC_ALFA_1_ASO}/url-download",
        headers=headers_analista_alfa,
    )
    assert resp_url.status_code == 200
    expira_em = datetime.datetime.fromisoformat(resp_url.json()["expiraEm"])
    assert 0 < (expira_em - agora).total_seconds() <= 305


def test_issue_150_upload_duplicado_pendente_mesmo_sha256_retorna_409(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
) -> None:
    """Issue #150: Mesmo arquivo (sha256), trabalhador e tipo já PENDENTE retorna 409."""
    trb_id = _criar_trabalhador(client, headers_admin_alfa, 777)
    outro_trb_id = _criar_trabalhador(client, headers_admin_alfa, 778)
    pdf_unico = b"%PDF-1.4 arquivo-unico-hb15-150"

    # 1. Primeiro upload -> 201 PENDENTE
    resp_1 = client.post(
        f"/trabalhadores/{trb_id}/documentos",
        files={"arquivo": ("aso.pdf", io.BytesIO(pdf_unico), "application/pdf")},
        data={"tipoDocumentoId": "tip_aso", "validoAte": "2027-12-31"},
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_1.status_code == 201
    doc_1_id = resp_1.json()["id"]

    # 2. Repetição do mesmo arquivo/trabalhador/tipo enquanto PENDENTE -> 409 Conflict
    resp_dup = client.post(
        f"/trabalhadores/{trb_id}/documentos",
        files={"arquivo": ("aso_copia.pdf", io.BytesIO(pdf_unico), "application/pdf")},
        data={"tipoDocumentoId": "tip_aso", "validoAte": "2027-12-31"},
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_dup.status_code == 409
    assert "application/problem+json" in resp_dup.headers.get("content-type", "")

    # 3. Mesmo arquivo para OUTRO tipo ou OUTRO trabalhador continua permitido -> 201
    resp_outro_tipo = client.post(
        f"/trabalhadores/{trb_id}/documentos",
        files={"arquivo": ("nr10.pdf", io.BytesIO(pdf_unico), "application/pdf")},
        data={"tipoDocumentoId": "tip_nr10", "validoAte": "2027-12-31"},
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_outro_tipo.status_code == 201

    resp_outro_trb = client.post(
        f"/trabalhadores/{outro_trb_id}/documentos",
        files={"arquivo": ("aso.pdf", io.BytesIO(pdf_unico), "application/pdf")},
        data={"tipoDocumentoId": "tip_aso", "validoAte": "2027-12-31"},
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_outro_trb.status_code == 201

    # 4. Após rejeitar/aprovar o pendente original, novo envio do mesmo arquivo volta a ser aceito
    resp_rej = client.post(
        f"/documentos/{doc_1_id}/rejeicao",
        json={"motivo": "Documento enviado sem assinatura visível no rodapé."},
        headers=headers_analista_alfa,
    )
    assert resp_rej.status_code == 200

    resp_reenvio = client.post(
        f"/trabalhadores/{trb_id}/documentos",
        files={"arquivo": ("aso_reenvio.pdf", io.BytesIO(pdf_unico), "application/pdf")},
        data={"tipoDocumentoId": "tip_aso", "validoAte": "2027-12-31"},
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_reenvio.status_code == 201
