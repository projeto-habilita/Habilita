"""Schemas Pydantic v2 para Conformidade de Contrato, Painel e Auditoria."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from habilita.trabalhadores.schemas import Alocacao

SemaforoCor = Literal["VERDE", "AMARELO", "VERMELHO"]


class TotaisSemaforo(BaseModel):
    """Contagem de trabalhadores alocados por cor de semáforo."""

    model_config = ConfigDict(extra="forbid")

    VERDE: int = Field(default=0, ge=0)
    AMARELO: int = Field(default=0, ge=0)
    VERMELHO: int = Field(default=0, ge=0)


class ContagemContrato(BaseModel):
    """Espelho materializado de `tenants/{tenantId}/contagens/{contratoId}` (H23 / ADR 0007)."""

    model_config = ConfigDict(extra="forbid")

    contratoId: str
    identificador: str
    semaforo: SemaforoCor | None = None
    totais: TotaisSemaforo
    totalTrabalhadores: int = Field(ge=0)
    vencendoEm30Dias: int = Field(default=0, ge=0)
    atualizadoEm: str


class TrabalhadorConformidade(Alocacao):
    """Item de alocação enriquecido com identificação segura para a tela do contrato."""

    model_config = ConfigDict(extra="forbid")

    nome: str | None = None
    cpfMascarado: str | None = None


class ConformidadeContrato(BaseModel):
    """Resposta de `GET /contratos/{contratoId}/conformidade` (H16.CA4 / H23)."""

    model_config = ConfigDict(extra="forbid")

    contratoId: str
    semaforo: SemaforoCor | None = None
    totais: TotaisSemaforo
    vencendoEm30Dias: int = Field(default=0, ge=0)
    totalTrabalhadores: int = Field(default=0, ge=0)
    contagensAtualizadasEm: str
    trabalhadores: list[TrabalhadorConformidade] = Field(default_factory=list)
    proximoCursor: str | None = None


class RecursoAuditoria(BaseModel):
    """Recurso alvo de um registro da trilha de auditoria."""

    model_config = ConfigDict(extra="forbid")

    tipo: str
    id: str


class RegistroAuditoria(BaseModel):
    """Item de trilha de auditoria (`GET /auditoria`, H20 / H21)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    ator: str
    papel: str
    acao: str
    recurso: RecursoAuditoria
    detalhes: dict[str, Any] = Field(default_factory=dict)
    dataHora: str
    requestId: str
