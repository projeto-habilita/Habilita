"""Rotas FastAPI para Conformidade de Contratos, Painel e Auditoria."""

from __future__ import annotations

import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query

from habilita.cadastros.repositorio import CadastrosRepositorio
from habilita.cadastros.schemas import Pagina
from habilita.comum.auth import UsuarioAutenticado, exigir_papeis, extrair_usuario
from habilita.comum.erros import recurso_nao_encontrado, requisicao_invalida
from habilita.conformidade.repositorio import ConformidadeRepositorio
from habilita.conformidade.schemas import (
    ConformidadeContrato,
    ContagemContrato,
    RegistroAuditoria,
    SemaforoCor,
)

UTC = getattr(datetime, "UTC", datetime.timezone.utc)  # noqa: UP017

router = APIRouter()


def obter_repositorio(
    usuario: Annotated[UsuarioAutenticado, Depends(extrair_usuario)],
) -> ConformidadeRepositorio:
    """Injeta o repositório isolado pelo tenantId da claim."""
    return ConformidadeRepositorio(tenant_id=usuario.tenant_id)


@router.get(
    "/contratos/{contrato_id}/conformidade",
    response_model=ConformidadeContrato,
    tags=["Conformidade"],
    operation_id="obterConformidadeContrato",
    summary="Semáforo do contrato e de cada trabalhador",
)
def obter_conformidade_contrato(
    contrato_id: str,
    repo: Annotated[ConformidadeRepositorio, Depends(obter_repositorio)],
    usuario: Annotated[
        UsuarioAutenticado,
        Depends(exigir_papeis("admin_contratante", "analista_sst", "terceirizada")),
    ],
    semaforo: Annotated[SemaforoCor | None, Query()] = None,
    limite: Annotated[int, Query(ge=1, le=50)] = 20,
    cursor: Annotated[str | None, Query(max_length=500)] = None,
) -> ConformidadeContrato:
    """Retorna o agregado do contrato (`contagens`) e lista paginada de alocações (H16.CA4/H23)."""
    cad_repo = CadastrosRepositorio(tenant_id=usuario.tenant_id, db=repo.db)
    filtro_terceirizada = usuario.terceirizada_id if usuario.papel == "terceirizada" else None
    contrato = cad_repo.obter_contrato(
        contrato_id=contrato_id,
        terceirizada_id_filtro=filtro_terceirizada,
    )
    if not contrato:
        raise recurso_nao_encontrado(
            f"Contrato '{contrato_id}' não encontrado ou fora do escopo do usuário."
        )
    return repo.obter_conformidade_contrato(
        contrato=contrato,
        semaforo_filtro=semaforo,
        limite=limite,
        cursor=cursor,
    )


@router.get(
    "/painel/contratos",
    response_model=Pagina[ContagemContrato],
    tags=["Conformidade"],
    operation_id="listarPainelContratos",
    summary="Dashboard de conformidade (todos os contratos do tenant)",
)
def listar_painel_contratos(
    repo: Annotated[ConformidadeRepositorio, Depends(obter_repositorio)],
    usuario: Annotated[
        UsuarioAutenticado,
        Depends(exigir_papeis("admin_contratante", "analista_sst")),
    ],
    limite: Annotated[int, Query(ge=1, le=50)] = 20,
    cursor: Annotated[str | None, Query(max_length=500)] = None,
) -> Pagina[ContagemContrato]:
    """Lê os agregados `contagens/{contratoId}` de forma paginada (H23)."""
    itens, proximo = repo.listar_painel_contratos(limite=limite, cursor=cursor)
    return Pagina(itens=itens, proximoCursor=proximo)


@router.get(
    "/auditoria",
    response_model=Pagina[RegistroAuditoria],
    tags=["Auditoria"],
    operation_id="listarAuditoria",
    summary="Consultar trilha de auditoria",
)
def listar_auditoria(
    repo: Annotated[ConformidadeRepositorio, Depends(obter_repositorio)],
    usuario: Annotated[
        UsuarioAutenticado,
        Depends(exigir_papeis("admin_contratante")),
    ],
    de: Annotated[str | None, Query()] = None,
    ate: Annotated[str | None, Query()] = None,
    acao: Annotated[str | None, Query()] = None,
    recurso: Annotated[str | None, Query()] = None,
    limite: Annotated[int, Query(ge=1, le=50)] = 20,
    cursor: Annotated[str | None, Query(max_length=500)] = None,
) -> Pagina[RegistroAuditoria]:
    """Consulta eventos de auditoria do tenant (máximo de 31 dias por consulta, H20/H21)."""
    if de is None and ate is None:
        ate_dt = datetime.datetime.now(UTC).date()
        de_dt = ate_dt - datetime.timedelta(days=30)
    elif de is None or ate is None:
        raise requisicao_invalida("Informe ambas as datas 'de' e 'ate' no formato AAAA-MM-DD.")
    else:
        try:
            de_dt = datetime.date.fromisoformat(de)
            ate_dt = datetime.date.fromisoformat(ate)
        except ValueError:
            raise requisicao_invalida(
                "Parâmetros 'de' e 'ate' devem estar no formato AAAA-MM-DD."
            ) from None

    if ate_dt < de_dt:
        raise requisicao_invalida("A data 'ate' não pode ser anterior à data 'de'.")

    if (ate_dt - de_dt).days > 31:
        raise requisicao_invalida("Período máximo de consulta da auditoria é de 31 dias.")

    itens, proximo = repo.listar_auditoria(
        de=de_dt,
        ate=ate_dt,
        acao=acao,
        recurso=recurso,
        limite=limite,
        cursor=cursor,
    )
    return Pagina(itens=itens, proximoCursor=proximo)
