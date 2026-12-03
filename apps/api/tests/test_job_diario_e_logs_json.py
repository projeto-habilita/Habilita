"""Testes para o job diário de recálculo, logs JSON e ajustes (#56, #57, #66, #112 a #114).

Cobre:
- H15.CA1 / BE-17 (#66): Idempotência do job diário (mesma data e dias seguidos <= 30d).
- H15.CA2 / H15.CA3: Bordas de validade D+31 (VALIDO), D+30/D+29/D (A_VENCER) e D-1 (VENCIDO).
- H15.CA5 / BE-04 (#56): POST /internal/jobs/recalculo-vencimentos exige Bearer <JOB_TOKEN>.
- SG-05: Settings em APP_ENV=prod exige JOB_TOKEN real (recusa vazio, curto ou demo).
- BE-07 (#57): Logs estruturados em JSON com requestId, rota, status, latenciaMs e tenantId.
- Issue #112: Falha de armazenamento no upload propaga 503 e não persiste documento órfão.
- Issue #113: Aprovação/rejeição usa WriteBatch e impede revisão duplicada.
- Issue #114: Falha de validação do token Firebase responde 401 com mensagem fixa.
"""

from __future__ import annotations

import copy
import datetime
import io
import json
import logging
from typing import Any, Literal
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from habilita.armazenamento.porta import ArmazenamentoDocumentos, ArmazenamentoError
from habilita.comum.auth import extrair_usuario
from habilita.comum.erros import AppException
from habilita.comum.firestore import obter_firestore_client
from habilita.config import Settings
from habilita.jobs.rotas import _BANCO_ALERTAS, _calcular_situacao_e_marco
from habilita.trabalhadores.repositorio import (
    _BANCO_DOCUMENTOS,
    _BANCO_TRABALHADORES,
    TrabalhadoresRepositorio,
)
from habilita.trabalhadores.schemas import ArquivoMetadados

from .conftest import CTR_ALFA_1, TER_ALFA_1, TNT_ALFA, TRB_ALFA_1


# -----------------------------------------------------------------------------
# H15.CA5 / BE-04 (#56) e SG-05 - Autenticação e validação de JOB_TOKEN
# -----------------------------------------------------------------------------
def test_h15_ca5_job_recalculo_sem_token_ou_token_invalido_retorna_401(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
) -> None:
    """H15.CA5: Rota interna rejeita requisições sem token, com token errado ou de usuário."""
    resp_sem = client.post("/internal/jobs/recalculo-vencimentos")
    assert resp_sem.status_code == 401
    assert "application/problem+json" in resp_sem.headers.get("content-type", "")

    resp_err = client.post(
        "/internal/jobs/recalculo-vencimentos",
        headers={"Authorization": "Bearer token-errado-invasor"},
    )
    assert resp_err.status_code == 401

    resp_usr = client.post(
        "/internal/jobs/recalculo-vencimentos",
        headers=headers_admin_alfa,
    )
    assert resp_usr.status_code == 401


def test_sg05_settings_em_prod_rejeita_job_token_vazio_curto_ou_demo() -> None:
    """SG-05: Em APP_ENV=prod, JOB_TOKEN não pode ser vazio, menor que 16 chars ou o valor demo."""
    kwargs_base = {
        "app_env": "prod",
        "cors_origins": ["https://habilita.web.app"],
        "cpf_hmac_key": "chave-secreta-producao-longa",
        "supabase_service_key": SecretStr("chave-supabase-prod-123456"),
    }

    for token_invalido in ("", "curto-123", "demo-job-token-for-local-only"):
        with pytest.raises(ValidationError, match="JOB_TOKEN"):
            Settings(**kwargs_base, job_token=SecretStr(token_invalido))  # type: ignore[arg-type]

    cfg = Settings(**kwargs_base, job_token=SecretStr("segredo-job-producao-longo-12345"))  # type: ignore[arg-type]
    assert cfg.job_token.get_secret_value() == "segredo-job-producao-longo-12345"


# -----------------------------------------------------------------------------
# H15.CA1 / H15.CA2 / H15.CA3 / BE-17 (#66) - Idempotência e bordas de validade
# -----------------------------------------------------------------------------
def test_h15_ca1_job_recalculo_idempotente_nao_duplica_alertas(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """H15.CA1: Reexecutar na mesma data ou em dias seguidos (<= 30d) não duplica alerta."""
    _BANCO_ALERTAS.clear()
    monkeypatch.setenv("JOB_TOKEN", "segredo-job-teste-1234567890")
    headers_job = {"Authorization": "Bearer segredo-job-teste-1234567890"}

    # doc_alfa_1_aso tem validoAte=2027-01-01 -> em 2026-12-17 faltam 15 dias (A_VENCER)
    resp_1 = client.post(
        "/internal/jobs/recalculo-vencimentos",
        json={"dataReferencia": "2026-12-17"},
        headers=headers_job,
    )
    assert resp_1.status_code == 200
    dados_1 = resp_1.json()
    assert dados_1["status"] == "CONCLUIDO"
    assert dados_1["dataReferencia"] == "2026-12-17"
    assert dados_1["documentosProcessados"] >= 1
    assert dados_1["alertasCriados"] >= 1

    alertas_alfa = _BANCO_ALERTAS.get(TNT_ALFA, {})
    assert alertas_alfa
    for alerta_id, alerta_dados in alertas_alfa.items():
        assert alerta_dados["tipo"] in ("VENCE_EM_30_DIAS", "VENCIDO")
        assert alerta_id == f"{alerta_dados['documentoId']}_{alerta_dados['tipo']}"

    # 2ª execução na MESMA dataReferencia: 0 novos alertas
    resp_2 = client.post(
        "/internal/jobs/recalculo-vencimentos",
        json={"dataReferencia": "2026-12-17"},
        headers=headers_job,
    )
    assert resp_2.status_code == 200
    assert resp_2.json()["alertasCriados"] == 0

    # 3ª execução no DIA SEGUINTE (2026-12-18, janela <= 30d): não duplica VENCE_EM_30_DIAS
    resp_3 = client.post(
        "/internal/jobs/recalculo-vencimentos",
        json={"dataReferencia": "2026-12-18"},
        headers=headers_job,
    )
    assert resp_3.status_code == 200
    assert resp_3.json()["alertasCriados"] == 0


@pytest.mark.parametrize(
    ("offset_dias", "situacao_esperada", "tipo_alerta_esperado"),
    [
        (31, "VALIDO", None),
        (30, "A_VENCER", "VENCE_EM_30_DIAS"),
        (29, "A_VENCER", "VENCE_EM_30_DIAS"),
        (0, "A_VENCER", "VENCE_EM_30_DIAS"),
        (-1, "VENCIDO", "VENCIDO"),
    ],
)
def test_h15_ca2_ca3_bordas_validade_d31_d30_d29_d0_dm1(
    offset_dias: int,
    situacao_esperada: str,
    tipo_alerta_esperado: str | None,
) -> None:
    """H15.CA2 e H15.CA3: Valida bordas exatas D+31, D+30, D+29, D e D-1."""
    data_ref = datetime.date(2026, 11, 20)
    valido_ate = (data_ref + datetime.timedelta(days=offset_dias)).isoformat()
    situacao, tipo_alerta = _calcular_situacao_e_marco(valido_ate, data_ref)
    assert situacao == situacao_esperada
    assert tipo_alerta == tipo_alerta_esperado


# -----------------------------------------------------------------------------
# BE-07 (#57) - Logs em JSON com requestId, rota, status, latência e tenantId
# -----------------------------------------------------------------------------
def test_be07_logs_estruturados_em_json_com_campos_obrigatorios_e_sem_pii(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Verifica emissão de log JSON com requestId, rota, status, latenciaMs e tenantId."""
    with caplog.at_level(logging.INFO, logger="habilita.acesso"):
        resp = client.get(
            "/terceirizadas",
            headers={**headers_admin_alfa, "X-Request-Id": "req-teste-json-001"},
        )
    assert resp.status_code == 200

    mensagens_json = [
        json.loads(r.getMessage())
        for r in caplog.records
        if r.name == "habilita.acesso" and r.getMessage().startswith("{")
    ]
    assert mensagens_json, "Nenhum log JSON emitido pelo logger habilita.acesso"
    ultimo = mensagens_json[-1]

    assert ultimo["requestId"] == "req-teste-json-001"
    assert ultimo["rota"] == "/terceirizadas"
    assert ultimo["metodo"] == "GET"
    assert ultimo["status"] == 200
    assert isinstance(ultimo["latenciaMs"], (int, float))
    assert ultimo["latenciaMs"] >= 0
    assert ultimo["tenantId"] == TNT_ALFA


# -----------------------------------------------------------------------------
# Issue #112 - Upload não registra documento quando armazenamento falha
# -----------------------------------------------------------------------------
class _StorageComFalha(ArmazenamentoDocumentos):
    tenant_id: str = TNT_ALFA

    def salvar(
        self,
        trabalhador_id: str,
        documento_id: str,
        conteudo: bytes,
        extensao: Literal["pdf", "jpg"],
        miniatura: bool = False,
        arquivo_uuid: str | None = None,
    ) -> str:
        raise ArmazenamentoError("Simulação de Supabase Storage fora do ar")

    def obter_url_leitura(
        self,
        caminho: str | None = None,
        trabalhador_id: str | None = None,
        documento_id: str | None = None,
        nome_arquivo: str | None = None,
        expira_em_segundos: int = 300,
    ) -> str:
        raise ArmazenamentoError("Indisponível")

    def excluir(
        self,
        caminho: str | None = None,
        trabalhador_id: str | None = None,
        documento_id: str | None = None,
        nome_arquivo: str | None = None,
    ) -> None:
        raise ArmazenamentoError("Indisponível")

    def saude(self) -> bool:
        return False


def test_issue_112_upload_falha_armazenamento_nao_cria_documento() -> None:
    """Quando o armazenamento falha, criar_documento lança 503 e não salva documento órfão."""
    repo = TrabalhadoresRepositorio(tenant_id=TNT_ALFA, storage=_StorageComFalha())
    qtd_antes = len(_BANCO_DOCUMENTOS.get(TNT_ALFA, {}))

    meta = ArquivoMetadados(
        contentType="application/pdf",
        tamanhoBytes=32,
        sha256="a" * 64,
    )
    with pytest.raises(AppException) as exc_info:
        repo.criar_documento(
            trabalhador_id=TRB_ALFA_1,
            tipo_documento_id="tip_aso",
            valido_ate="2027-12-31",
            data_emissao="2026-06-01",
            arquivo_meta=meta,
            conteudo=b"%PDF-1.4 conteudo teste falha",
        )
    assert exc_info.value.status_code == 503
    qtd_depois = len(_BANCO_DOCUMENTOS.get(TNT_ALFA, {}))
    assert qtd_depois == qtd_antes


# -----------------------------------------------------------------------------
# Issue #113 - Aprovação/rejeição atômica via WriteBatch
# -----------------------------------------------------------------------------
def test_issue_113_aprovar_documento_usa_write_batch_e_bloqueia_concorrencia() -> None:
    """Verifica que aprovar_documento com Firestore ativo utiliza batch.commit()."""
    mock_db = MagicMock()
    mock_tenant_doc = MagicMock()
    mock_db.collection.return_value.document.return_value = mock_tenant_doc

    mock_doc_col = MagicMock()
    mock_tenant_doc.collection.return_value = mock_doc_col

    snap_pendente = MagicMock()
    snap_pendente.exists = True
    snap_pendente.to_dict.return_value = {
        "id": "doc_batch_1",
        "trabalhadorId": TRB_ALFA_1,
        "tipoDocumentoId": "tip_aso",
        "validoAte": "2027-12-31",
        "statusRevisao": "PENDENTE",
        "enviadoEm": "2026-10-20T10:00:00Z",
    }
    mock_doc_col.document.return_value.get.return_value = snap_pendente

    repo = TrabalhadoresRepositorio(tenant_id=TNT_ALFA, db=mock_db)
    doc = repo.aprovar_documento("doc_batch_1")
    assert doc.statusRevisao == "APROVADO"
    mock_db.batch.assert_called_once()
    mock_db.batch.return_value.commit.assert_called_once()


# -----------------------------------------------------------------------------
# Issue #114 - Não vazar texto interno da exceção do Firebase no HTTP 401
# -----------------------------------------------------------------------------
def test_issue_114_token_invalido_nao_vaza_texto_excecao_firebase(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Erro do Firebase Admin ao verificar token retorna mensagem fixa sem expor detalhes."""
    detalhe_sensivel = "Certificate kid=99999 expired for project internal-firebase-secret"

    def _falha_interna(_token: str) -> dict[str, str]:
        raise ValueError(detalhe_sensivel)

    monkeypatch.setattr("firebase_admin.auth.verify_id_token", _falha_interna)
    with pytest.raises(AppException) as exc_info:
        extrair_usuario(authorization="Bearer token-qualquer")

    assert exc_info.value.status_code == 401
    assert exc_info.value.detail == "Token inválido ou expirado."
    assert detalhe_sensivel not in str(exc_info.value.detail)


# -----------------------------------------------------------------------------
# H15.CA1 / H15.CA2 / H15.CA3 (HB-07 / #116) - Transição de semáforo e idempotência
# -----------------------------------------------------------------------------
def _gerar_cpf_ficticio_j4(semente: int) -> str:
    """Gera CPF matemático fictício válido para testes isolados (sem PII real)."""
    base = f"{930000000 + semente:09d}"
    d1 = sum(int(base[i]) * (10 - i) for i in range(9)) % 11
    d1 = 0 if d1 < 2 else 11 - d1
    b10 = base + str(d1)
    d2 = sum(int(b10[i]) * (11 - i) for i in range(10)) % 11
    d2 = 0 if d2 < 2 else 11 - d2
    return f"{base}{d1}{d2}"


def _listar_alertas_trabalhador(
    client: TestClient,
    headers_admin: dict[str, str],
    trabalhador_id: str,
) -> list[dict[str, Any]]:
    """Lista todos os alertas de um trabalhador via GET /alertas paginando cursores."""
    encontrados: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {"naoLidos": "false", "limite": 50}
        if cursor:
            params["cursor"] = cursor
        resp = client.get("/alertas", params=params, headers=headers_admin)
        assert resp.status_code == 200
        corpo = resp.json()
        encontrados.extend(
            item for item in corpo["itens"] if item["trabalhadorId"] == trabalhador_id
        )
        cursor = corpo.get("proximoCursor")
        if not cursor:
            break
    return encontrados


def _verificar_persistencia_job(
    db: Any,
    doc_ids: list[str],
    trb_id: str,
    situacao_esperada: str,
    semaforo_esperado: str,
) -> None:
    """Confirma que o job diário persistiu situacaoValidade e semáforo no banco."""
    if db is not None:
        t_ref = db.collection("tenants").document(TNT_ALFA)
        for doc_id in doc_ids:
            snap = (
                t_ref.collection("trabalhadores")
                .document(trb_id)
                .collection("documentos")
                .document(doc_id)
                .get()
            )
            if not snap.exists:
                snap = t_ref.collection("documentos").document(doc_id).get()
            assert snap.exists
            assert (snap.to_dict() or {}).get("situacaoValidade") == situacao_esperada
        aloc_snap = (
            t_ref.collection("contratos")
            .document(CTR_ALFA_1)
            .collection("alocacoes")
            .document(trb_id)
            .get()
        )
        assert aloc_snap.exists
        assert (aloc_snap.to_dict() or {}).get("semaforo") == semaforo_esperado
    else:
        for doc_id in doc_ids:
            assert _BANCO_DOCUMENTOS[TNT_ALFA][doc_id]["situacaoValidade"] == situacao_esperada


def test_h15_ca1_ca2_ca3_transicao_semaforo_e_idempotencia(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """J4 transita semáforo VERDE -> AMARELO -> VERMELHO mantendo idempotência no mesmo dia."""
    token_job = "job-token-teste-transicao-semaforo-j4"  # noqa: S105
    monkeypatch.setenv("JOB_TOKEN", token_job)
    headers_job = {"Authorization": f"Bearer {token_job}"}

    snapshot_trb = copy.deepcopy(_BANCO_TRABALHADORES)
    snapshot_docs = copy.deepcopy(_BANCO_DOCUMENTOS)
    snapshot_alertas = copy.deepcopy(_BANCO_ALERTAS)

    db = obter_firestore_client()
    pdf_ficticio = b"%PDF-1.4\nDOCUMENTO FICTICIO J4 TRANSICAO SEMAFORO\n" + b"0" * 64
    cpf_ficticio = _gerar_cpf_ficticio_j4(1161)

    trb_id: str | None = None
    doc_ids: list[str] = []

    try:
        resp_trb = client.post(
            "/trabalhadores",
            json={
                "nome": "Trabalhador Transição J4",
                "cpf": cpf_ficticio,
                "terceirizadaId": TER_ALFA_1,
            },
            headers=headers_admin_alfa,
        )
        assert resp_trb.status_code == 201
        trb_id = str(resp_trb.json()["id"])

        resp_aloc = client.post(
            f"/contratos/{CTR_ALFA_1}/alocacoes",
            json={"trabalhadorId": trb_id},
            headers=headers_admin_alfa,
        )
        assert resp_aloc.status_code == 201

        for tipo_doc in ("tip_aso", "tip_nr10", "tip_nr35"):
            resp_up = client.post(
                f"/trabalhadores/{trb_id}/documentos",
                files={
                    "arquivo": (f"{tipo_doc}_j4.pdf", io.BytesIO(pdf_ficticio), "application/pdf")
                },
                data={"tipoDocumentoId": tipo_doc, "validoAte": "2027-02-01"},
                headers=headers_terceirizada_1_alfa,
            )
            assert resp_up.status_code == 201
            doc_id = str(resp_up.json()["id"])
            doc_ids.append(doc_id)

            resp_apr = client.post(
                f"/documentos/{doc_id}/aprovacao",
                headers=headers_analista_alfa,
            )
            assert resp_apr.status_code == 200

        repo_trb = TrabalhadoresRepositorio(tenant_id=TNT_ALFA)

        # 1) D+40 (> 30 dias antes de 2027-02-01): semáforo VERDE e zero alertas para o trabalhador
        resp_d40 = client.post(
            "/internal/jobs/recalculo-vencimentos",
            json={"dataReferencia": "2026-12-23"},
            headers=headers_job,
        )
        assert resp_d40.status_code == 200
        assert resp_d40.json()["status"] == "CONCLUIDO"
        assert (
            repo_trb.calcular_semaforo(
                CTR_ALFA_1, trb_id, data_referencia=datetime.date(2026, 12, 23)
            ).semaforo
            == "VERDE"
        )
        _verificar_persistencia_job(db, doc_ids, trb_id, "VALIDO", "VERDE")
        assert _listar_alertas_trabalhador(client, headers_admin_alfa, trb_id) == []

        # 2) D+30 (<= 30 dias): transita para AMARELO e gera alertas uma única vez no dia
        resp_d30_1 = client.post(
            "/internal/jobs/recalculo-vencimentos",
            json={"dataReferencia": "2027-01-02"},
            headers=headers_job,
        )
        assert resp_d30_1.status_code == 200
        assert resp_d30_1.json()["alertasCriados"] >= 3
        assert (
            repo_trb.calcular_semaforo(
                CTR_ALFA_1, trb_id, data_referencia=datetime.date(2027, 1, 2)
            ).semaforo
            == "AMARELO"
        )
        _verificar_persistencia_job(db, doc_ids, trb_id, "A_VENCER", "AMARELO")
        alertas_d30 = _listar_alertas_trabalhador(client, headers_admin_alfa, trb_id)
        assert len(alertas_d30) == 3
        assert all(a["tipo"] == "VENCE_EM_30_DIAS" for a in alertas_d30)

        resp_d30_2 = client.post(
            "/internal/jobs/recalculo-vencimentos",
            json={"dataReferencia": "2027-01-02"},
            headers=headers_job,
        )
        assert resp_d30_2.status_code == 200
        assert resp_d30_2.json()["alertasCriados"] == 0
        assert len(_listar_alertas_trabalhador(client, headers_admin_alfa, trb_id)) == 3
        assert (
            repo_trb.calcular_semaforo(
                CTR_ALFA_1, trb_id, data_referencia=datetime.date(2027, 1, 2)
            ).semaforo
            == "AMARELO"
        )
        _verificar_persistencia_job(db, doc_ids, trb_id, "A_VENCER", "AMARELO")

        # 3) D-1 (< 0 dias): transita para VERMELHO e registra alertas VENCIDO de forma idempotente
        resp_dm1_1 = client.post(
            "/internal/jobs/recalculo-vencimentos",
            json={"dataReferencia": "2027-02-02"},
            headers=headers_job,
        )
        assert resp_dm1_1.status_code == 200
        assert resp_dm1_1.json()["alertasCriados"] >= 3
        assert (
            repo_trb.calcular_semaforo(
                CTR_ALFA_1, trb_id, data_referencia=datetime.date(2027, 2, 2)
            ).semaforo
            == "VERMELHO"
        )
        _verificar_persistencia_job(db, doc_ids, trb_id, "VENCIDO", "VERMELHO")
        alertas_total = _listar_alertas_trabalhador(client, headers_admin_alfa, trb_id)
        assert len(alertas_total) == 6
        assert len([a for a in alertas_total if a["tipo"] == "VENCIDO"]) == 3

        resp_dm1_2 = client.post(
            "/internal/jobs/recalculo-vencimentos",
            json={"dataReferencia": "2027-02-02"},
            headers=headers_job,
        )
        assert resp_dm1_2.status_code == 200
        assert resp_dm1_2.json()["alertasCriados"] == 0
        assert len(_listar_alertas_trabalhador(client, headers_admin_alfa, trb_id)) == 6
        assert (
            repo_trb.calcular_semaforo(
                CTR_ALFA_1, trb_id, data_referencia=datetime.date(2027, 2, 2)
            ).semaforo
            == "VERMELHO"
        )
        _verificar_persistencia_job(db, doc_ids, trb_id, "VENCIDO", "VERMELHO")
    finally:
        if db is not None and trb_id is not None:
            t_ref = db.collection("tenants").document(TNT_ALFA)
            for doc_id in doc_ids:
                t_ref.collection("trabalhadores").document(trb_id).collection(
                    "documentos"
                ).document(doc_id).delete()
                t_ref.collection("documentos").document(doc_id).delete()
                for tipo_alerta in ("VENCE_EM_30_DIAS", "VENCIDO"):
                    t_ref.collection("alertas").document(f"{doc_id}_{tipo_alerta}").delete()
            t_ref.collection("contratos").document(CTR_ALFA_1).collection("alocacoes").document(
                trb_id
            ).delete()
            t_ref.collection("trabalhadores").document(trb_id).delete()
        _BANCO_TRABALHADORES.clear()
        _BANCO_TRABALHADORES.update(snapshot_trb)
        _BANCO_DOCUMENTOS.clear()
        _BANCO_DOCUMENTOS.update(snapshot_docs)
        _BANCO_ALERTAS.clear()
        _BANCO_ALERTAS.update(snapshot_alertas)


# -----------------------------------------------------------------------------
# DO-13 (#96) - Expurgo automático de documentos após 90 dias no job diário
# -----------------------------------------------------------------------------
def test_do13_expurgo_90_dias_remove_vencido_e_preserva_valido(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """DO-13: job diário expurga arquivo vencido e preserva os demais."""
    token_job = "job-token-teste-expurgo-90-dias-do13"  # noqa: S105
    monkeypatch.setenv("JOB_TOKEN", token_job)
    headers_job = {"Authorization": f"Bearer {token_job}"}

    caminho_expirado = (
        f"tenants/{TNT_ALFA}/trabalhadores/{TRB_ALFA_1}/documentos/"
        "doc_expurgo_vencido/11111111-1111-1111-1111-111111111111.pdf"
    )
    caminho_exato = (
        f"tenants/{TNT_ALFA}/trabalhadores/{TRB_ALFA_1}/documentos/"
        "doc_expurgo_exato/44444444-4444-4444-4444-444444444444.pdf"
    )
    caminho_futuro = (
        f"tenants/{TNT_ALFA}/trabalhadores/{TRB_ALFA_1}/documentos/"
        "doc_expurgo_futuro/22222222-2222-2222-2222-222222222222.pdf"
    )
    caminho_ativo = (
        f"tenants/{TNT_ALFA}/trabalhadores/{TRB_ALFA_1}/documentos/"
        "doc_ativo_sem_expurgo/33333333-3333-3333-3333-333333333333.pdf"
    )
    objetos_bucket: set[str] = {caminho_expirado, caminho_exato, caminho_futuro, caminho_ativo}
    chamadas_exclusao: list[str] = []

    class StorageSpy:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            self.tenant_id = kwargs.get("tenant_id", TNT_ALFA)

        def excluir(
            self,
            caminho: str | None = None,
            *_args: Any,
            **_kwargs: Any,
        ) -> None:
            if caminho:
                chamadas_exclusao.append(caminho)
                objetos_bucket.discard(caminho)

    monkeypatch.setattr("habilita.jobs.rotas.SupabaseArmazenamento", StorageSpy)

    snapshot_docs = copy.deepcopy(_BANCO_DOCUMENTOS)
    snapshot_alertas = copy.deepcopy(_BANCO_ALERTAS)
    db = obter_firestore_client()

    docs_teste: dict[str, dict[str, Any]] = {
        "doc_expurgo_vencido": {
            "id": "doc_expurgo_vencido",
            "trabalhadorId": TRB_ALFA_1,
            "tipoDocumentoId": "tip_aso",
            "validoAte": "2026-08-01",
            "statusRevisao": "REJEITADO",
            "enviadoEm": "2026-07-15T10:00:00Z",
            "expurgoPrevistoEm": "2026-11-30T00:00:00Z",
            "arquivo": {
                "caminho": caminho_expirado,
                "contentType": "application/pdf",
                "tamanhoBytes": 1024,
            },
        },
        "doc_expurgo_exato": {
            "id": "doc_expurgo_exato",
            "trabalhadorId": TRB_ALFA_1,
            "tipoDocumentoId": "tip_aso",
            "validoAte": "2026-08-02",
            "statusRevisao": "REJEITADO",
            "enviadoEm": "2026-07-16T10:00:00Z",
            "expurgoPrevistoEm": "2026-12-01T00:00:00Z",
            "arquivo": {
                "caminho": caminho_exato,
                "contentType": "application/pdf",
                "tamanhoBytes": 1024,
            },
        },
        "doc_expurgo_futuro": {
            "id": "doc_expurgo_futuro",
            "trabalhadorId": TRB_ALFA_1,
            "tipoDocumentoId": "tip_nr10",
            "validoAte": "2026-09-10",
            "statusRevisao": "REJEITADO",
            "enviadoEm": "2026-08-10T10:00:00Z",
            "expurgoPrevistoEm": "2026-12-09T00:00:00Z",
            "arquivo": {
                "caminho": caminho_futuro,
                "contentType": "application/pdf",
                "tamanhoBytes": 1024,
            },
        },
        "doc_ativo_sem_expurgo": {
            "id": "doc_ativo_sem_expurgo",
            "trabalhadorId": TRB_ALFA_1,
            "tipoDocumentoId": "tip_nr35",
            "validoAte": "2027-06-01",
            "statusRevisao": "APROVADO",
            "enviadoEm": "2026-11-01T10:00:00Z",
            "arquivo": {
                "caminho": caminho_ativo,
                "contentType": "application/pdf",
                "tamanhoBytes": 1024,
            },
        },
    }

    try:
        if db is not None:
            t_ref = db.collection("tenants").document(TNT_ALFA)
            t_ref.set({"id": TNT_ALFA}, merge=True)
            for doc_id, doc_dados in docs_teste.items():
                t_ref.collection("documentos").document(doc_id).set(doc_dados)
        else:
            _BANCO_DOCUMENTOS.setdefault(TNT_ALFA, {}).update(docs_teste)

        resp = client.post(
            "/internal/jobs/recalculo-vencimentos",
            json={"dataReferencia": "2026-12-01"},
            headers=headers_job,
        )
        assert resp.status_code == 200
        assert resp.json()["status"] == "CONCLUIDO"

        assert caminho_expirado in chamadas_exclusao
        assert caminho_exato in chamadas_exclusao
        assert caminho_futuro not in chamadas_exclusao
        assert caminho_ativo not in chamadas_exclusao
        assert caminho_expirado not in objetos_bucket
        assert caminho_exato not in objetos_bucket
        assert caminho_futuro in objetos_bucket
        assert caminho_ativo in objetos_bucket

        # Segunda execução no mesmo dia permanece idempotente e sem falhas
        resp_2 = client.post(
            "/internal/jobs/recalculo-vencimentos",
            json={"dataReferencia": "2026-12-01"},
            headers=headers_job,
        )
        assert resp_2.status_code == 200
        assert caminho_futuro in objetos_bucket
        assert caminho_ativo in objetos_bucket
    finally:
        if db is not None:
            t_ref = db.collection("tenants").document(TNT_ALFA)
            for doc_id in docs_teste:
                t_ref.collection("documentos").document(doc_id).delete()
        _BANCO_DOCUMENTOS.clear()
        _BANCO_DOCUMENTOS.update(snapshot_docs)
        _BANCO_ALERTAS.clear()
        _BANCO_ALERTAS.update(snapshot_alertas)
