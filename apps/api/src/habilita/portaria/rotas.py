"""Rotas da Jornada J5 — Portaria: consulta de liberação por CPF e registro de acesso.

Conforme o contrato OpenAPI (`POST /liberacoes/consultas` e `POST /acessos`), H04, H18,
RN-10, RN-11 e ADR 0008:
- O CPF é recebido exclusivamente no corpo do POST (nunca em URL) e buscado via hash HMAC.
- A resposta de `/liberacoes/consultas` NUNCA expõe dados de documentos (tipos, validades,
  pendências, motivos de rejeição, URLs de storage, semáforo ou contratos).
- Rate limit de 30 consultas por minuto por usuário autenticado (HTTP 429 com `Retry-After`).
- Toda consulta gera 1 registro em `tenants/{tenantId}/auditoria` com o resultado (H04.CA6).
- O registro em `/acessos` valida a existência da consulta no tenant (404), unicidade (409),
  janela máxima de 10 minutos (409, H18.CA3) e proíbe `ENTRADA` quando a consulta não foi
  `LIBERADO` (422).
"""

from __future__ import annotations

import datetime
import hashlib
import hmac
import re
import threading
import time
import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from habilita.cadastros.repositorio import CadastrosRepositorio
from habilita.comum.auth import UsuarioAutenticado, exigir_papeis
from habilita.comum.erros import AppException, Problema, conflito, recurso_nao_encontrado
from habilita.comum.firestore import obter_firestore_client
from habilita.config import get_settings
from habilita.trabalhadores.repositorio import (
    _BANCO_TRABALHADORES,
    TrabalhadoresRepositorio,
)

router = APIRouter(tags=["Portaria"])

UTC = getattr(datetime, "UTC", datetime.timezone.utc)  # noqa: UP017

LIMITE_CONSULTAS_POR_MINUTO = 30
JANELA_RATE_LIMIT_SEGUNDOS = 60.0
PRAZO_EXPIRACAO_CONSULTA_MINUTOS = 10

_HISTORICO_RATE_LIMIT: dict[str, list[float]] = {}
_BANCO_CONSULTAS: dict[str, dict[str, dict[str, Any]]] = {}
_BANCO_ACESSOS: dict[str, dict[str, dict[str, Any]]] = {}
# TODO(#168): follow-up pós-demo — migrar a proteção de concorrência de `registrar_acesso`
# para `@firestore.transactional` quando `db is not None`. Um `threading.Lock` global só
# serializa threads no mesmo processo (não sincroniza múltiplas instâncias serverless na
# Vercel Hobby, ADR 0013) e segura o lock durante I/O de rede ao Firestore. Antes de citar
# H18.CA4 como garantido em produção, concluir a migração rastreada na issue #168.
_LOCK_REGISTRO_ACESSO = threading.Lock()


class ConsultaLiberacaoPayload(BaseModel):
    """Payload de consulta de liberação na portaria (CPF no corpo, nunca na URL)."""

    model_config = ConfigDict(extra="forbid")

    cpf: str = Field(description="CPF do trabalhador com ou sem máscara (11 dígitos válidos)")

    @field_validator("cpf")
    @classmethod
    def validar_cpf(cls, v: str) -> str:
        if not re.fullmatch(r"^(\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2})$", v.strip()):
            raise ValueError("CPF deve ter 11 dígitos numéricos ou formato 000.000.000-00.")
        digitos = re.sub(r"\D", "", v)
        if digitos == digitos[0] * 11:
            raise ValueError("CPF inválido.")
        soma1 = sum(int(digitos[i]) * (10 - i) for i in range(9))
        r1 = soma1 % 11
        d1 = 0 if r1 < 2 else 11 - r1
        if int(digitos[9]) != d1:
            raise ValueError("CPF inválido (primeiro dígito verificador incorreto).")
        soma2 = sum(int(digitos[i]) * (11 - i) for i in range(10))
        r2 = soma2 % 11
        d2 = 0 if r2 < 2 else 11 - r2
        if int(digitos[10]) != d2:
            raise ValueError("CPF inválido (segundo dígito verificador incorreto).")
        return digitos


class TrabalhadorPortariaResumo(BaseModel):
    """Resumo mínimo do trabalhador exibido à portaria (ADR 0008)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    nome: str
    cpfMascarado: str


class ResultadoLiberacaoResponse(BaseModel):
    """Resposta mínima para a portaria (ADR 0008 — sem dados de documentos ou contratos)."""

    model_config = ConfigDict(extra="forbid")

    consultaId: str
    resultado: Literal["LIBERADO", "BLOQUEADO", "NAO_CADASTRADO"]
    trabalhador: TrabalhadorPortariaResumo | None = None
    orientacao: str
    expiraEm: str


class RegistrarAcessoPayload(BaseModel):
    """Payload para registrar decisão de entrada ou barramento na portaria (H18 / RN-11)."""

    model_config = ConfigDict(extra="forbid")

    consultaId: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    decisao: Literal["ENTRADA", "BARRADO"]


class AcessoResponse(BaseModel):
    """Registro de acesso na portaria (schema Acesso do OpenAPI)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    consultaId: str
    decisao: Literal["ENTRADA", "BARRADO"]
    registradoEm: str


def _agora() -> datetime.datetime:
    """Instante atual em UTC (isolado para os testes simularem a passagem do tempo)."""
    return datetime.datetime.now(UTC)


def resetar_rate_limit_portaria_para_testes() -> None:
    """Limpa o histórico de rate limit entre testes."""
    _HISTORICO_RATE_LIMIT.clear()


def _verificar_rate_limit_usuario(uid: str) -> int | None:
    """Verifica limite de 30 consultas/minuto por usuário. Retorna Retry-After se excedido."""
    agora = time.monotonic()
    timestamps = _HISTORICO_RATE_LIMIT.setdefault(uid, [])
    timestamps[:] = [t for t in timestamps if agora - t < JANELA_RATE_LIMIT_SEGUNDOS]
    if len(timestamps) >= LIMITE_CONSULTAS_POR_MINUTO:
        mais_antigo = timestamps[0]
        restante = max(1, int(JANELA_RATE_LIMIT_SEGUNDOS - (agora - mais_antigo)) + 1)
        return restante
    timestamps.append(agora)
    return None


def _buscar_trabalhador_id_por_cpf_hash(tenant_id: str, cpf_hash: str) -> str | None:
    """Localiza trabalhadorId no índice HMAC do tenant sem vazar dados entre tenants."""
    db = obter_firestore_client()
    if db is not None:
        idx_ref = (
            db.collection("tenants").document(tenant_id).collection("indiceCpf").document(cpf_hash)
        )
        snap = idx_ref.get()
        if snap.exists:
            dados = snap.to_dict() or {}
            trb_id = dados.get("trabalhadorId")
            if isinstance(trb_id, str) and trb_id:
                return trb_id

    if get_settings().app_env == "local":
        tenant_map = _BANCO_TRABALHADORES.get(tenant_id, {})
        for trb_id, dados_trb in tenant_map.items():
            if dados_trb.get("cpfHash") == cpf_hash:
                return trb_id
    return None


def _avaliar_liberacao_trabalhador(
    tenant_id: str, trabalhador_id: str
) -> tuple[
    Literal["LIBERADO", "BLOQUEADO", "NAO_CADASTRADO"],
    TrabalhadorPortariaResumo | None,
]:
    """Avalia se o trabalhador está LIBERADO ou BLOQUEADO conforme RN-10 e ADR 0008."""
    repo_trb = TrabalhadoresRepositorio(tenant_id=tenant_id)
    trb = repo_trb.obter_trabalhador(trabalhador_id)
    if not trb:
        return "NAO_CADASTRADO", None

    resumo = TrabalhadorPortariaResumo(
        id=trb.id,
        nome=trb.nome,
        cpfMascarado=trb.cpfMascarado,
    )

    if not trb.ativo or not trb.alocacoes:
        return "BLOQUEADO", resumo

    repo_cad = CadastrosRepositorio(tenant_id=tenant_id)
    hoje_iso = _agora().date().isoformat()

    for aloc in trb.alocacoes:
        contrato = repo_cad.obter_contrato(aloc.contratoId)
        if not contrato:
            continue
        contrato_vigente = contrato.vigente and contrato.dataInicio <= hoje_iso <= contrato.dataFim
        if contrato_vigente and aloc.semaforo in ("VERDE", "AMARELO"):
            return "LIBERADO", resumo

    return "BLOQUEADO", resumo


@router.post(
    "/liberacoes/consultas",
    response_model=ResultadoLiberacaoResponse,
    response_model_exclude_none=True,
    operation_id="consultarLiberacao",
    summary="Consultar liberação por CPF",
)
def consultar_liberacao(
    payload: ConsultaLiberacaoPayload,
    usuario: Annotated[
        UsuarioAutenticado,
        Depends(exigir_papeis("porteiro", "admin_contratante", "analista_sst")),
    ],
) -> ResultadoLiberacaoResponse | JSONResponse:
    """Consulta se o trabalhador está liberado na portaria sem expor dados de documentos."""
    retry_after = _verificar_rate_limit_usuario(usuario.uid)
    if retry_after is not None:
        problema = Problema(
            type="about:blank",
            title="Limite de requisições excedido",
            status=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Limite de 30 consultas por minuto atingido. Aguarde antes de tentar novamente.",
            instance="/liberacoes/consultas",
        )
        return JSONResponse(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            content=problema.model_dump(exclude_none=True),
            media_type="application/problem+json",
            headers={"Retry-After": str(retry_after)},
        )

    chave_hmac = get_settings().cpf_hmac_key.encode("utf-8")
    cpf_hash = hmac.new(chave_hmac, payload.cpf.encode("utf-8"), hashlib.sha256).hexdigest()

    trb_id = _buscar_trabalhador_id_por_cpf_hash(usuario.tenant_id, cpf_hash)
    if not trb_id:
        resultado: Literal["LIBERADO", "BLOQUEADO", "NAO_CADASTRADO"] = "NAO_CADASTRADO"
        resumo_trb = None
    else:
        resultado, resumo_trb = _avaliar_liberacao_trabalhador(usuario.tenant_id, trb_id)

    orientacoes: dict[str, str] = {
        "LIBERADO": "Acesso liberado. Registre a entrada.",
        "BLOQUEADO": "Acesso não liberado. Oriente o trabalhador a procurar o SST da contratante.",
        "NAO_CADASTRADO": (
            "CPF não cadastrado nesta empresa. "
            "Oriente o trabalhador a procurar o SST da contratante."
        ),
    }

    agora = _agora()
    expira_em = (agora + datetime.timedelta(minutes=PRAZO_EXPIRACAO_CONSULTA_MINUTOS)).isoformat()
    consulta_id = f"cns_{uuid.uuid4().hex[:10]}"

    registro_consulta: dict[str, Any] = {
        "id": consulta_id,
        "resultado": resultado,
        "trabalhadorId": resumo_trb.id if resumo_trb else None,
        "consultadoPor": usuario.uid,
        "consultadoEm": agora.isoformat(),
        "expiraEm": expira_em,
        "acessoRegistrado": False,
    }

    db = obter_firestore_client()
    if db is not None:
        (
            db.collection("tenants")
            .document(usuario.tenant_id)
            .collection("consultasLiberacao")
            .document(consulta_id)
            .set(registro_consulta)
        )
    if get_settings().app_env == "local":
        _BANCO_CONSULTAS.setdefault(usuario.tenant_id, {})[consulta_id] = registro_consulta

    # H04.CA6: toda consulta gera 1 registro de auditoria com o resultado (sem CPF).
    CadastrosRepositorio(tenant_id=usuario.tenant_id).registrar_evento_auditoria(
        {
            "tipo": "CONSULTA_LIBERACAO",
            "consultaId": consulta_id,
            "resultado": resultado,
            "trabalhadorId": resumo_trb.id if resumo_trb else None,
            "atorUid": usuario.uid,
        }
    )

    return ResultadoLiberacaoResponse(
        consultaId=consulta_id,
        resultado=resultado,
        trabalhador=resumo_trb,
        orientacao=orientacoes[resultado],
        expiraEm=expira_em,
    )


@router.post(
    "/acessos",
    response_model=AcessoResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="registrarAcesso",
    summary="Registrar entrada ou barramento",
)
def registrar_acesso(
    payload: RegistrarAcessoPayload,
    usuario: Annotated[
        UsuarioAutenticado,
        Depends(exigir_papeis("porteiro")),
    ],
) -> AcessoResponse:
    """Registra a decisão de entrada ou barramento vinculada a uma consulta (H18 / RN-11)."""
    # TODO(#168): pós-demo — migrar para `@firestore.transactional` quando `db is not None`.
    with _LOCK_REGISTRO_ACESSO:
        db = obter_firestore_client()
        consulta_dados: dict[str, Any] | None = None

        if db is not None:
            ref = (
                db.collection("tenants")
                .document(usuario.tenant_id)
                .collection("consultasLiberacao")
                .document(payload.consultaId)
            )
            snap = ref.get()
            if snap.exists:
                consulta_dados = snap.to_dict()

        if not consulta_dados and get_settings().app_env == "local":
            consulta_dados = _BANCO_CONSULTAS.get(usuario.tenant_id, {}).get(payload.consultaId)

        if not consulta_dados:
            raise recurso_nao_encontrado(
                f"Consulta de liberação '{payload.consultaId}' não encontrada no tenant."
            )

        if consulta_dados.get("acessoRegistrado"):
            raise conflito("Já existe um registro de acesso vinculado a esta consulta.")

        agora = _agora()
        expira_str = str(consulta_dados.get("expiraEm", ""))
        dt_expira: datetime.datetime | None
        try:
            dt_expira = datetime.datetime.fromisoformat(expira_str)
        except ValueError:
            # Data inválida ou ausente: trata como expirada para não liberar acesso indevido.
            dt_expira = None
        if dt_expira is None or agora > dt_expira:
            # H18.CA3: consulta com mais de 10 minutos responde 409 e exige nova consulta.
            raise conflito(
                "Consulta de liberação expirada (prazo de 10 minutos). Faça nova consulta."
            )

        if payload.decisao == "ENTRADA" and consulta_dados.get("resultado") != "LIBERADO":
            raise AppException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                title="Regra de negócio violada",
                detail="Não é permitido registrar ENTRADA quando o resultado não é LIBERADO.",
            )

        acesso_id = f"acs_{uuid.uuid4().hex[:10]}"
        registrado_em = agora.isoformat()
        registro_acesso: dict[str, Any] = {
            "id": acesso_id,
            "consultaId": payload.consultaId,
            "decisao": payload.decisao,
            "registradoEm": registrado_em,
            "registradoPor": usuario.uid,
        }

        if db is not None:
            t_ref = db.collection("tenants").document(usuario.tenant_id)
            batch = db.batch()
            c_ref = t_ref.collection("consultasLiberacao").document(payload.consultaId)
            a_ref = t_ref.collection("acessos").document(acesso_id)
            if c_ref.get().exists:
                batch.update(c_ref, {"acessoRegistrado": True})
            batch.set(a_ref, registro_acesso)
            batch.commit()

        if get_settings().app_env == "local":
            if payload.consultaId in _BANCO_CONSULTAS.get(usuario.tenant_id, {}):
                _BANCO_CONSULTAS[usuario.tenant_id][payload.consultaId]["acessoRegistrado"] = True
            _BANCO_ACESSOS.setdefault(usuario.tenant_id, {})[acesso_id] = registro_acesso

    return AcessoResponse(
        id=acesso_id,
        consultaId=payload.consultaId,
        decisao=payload.decisao,
        registradoEm=registrado_em,
    )
