"""Repositório de Conformidade, Painel de Contratos e Auditoria (H16, H20, H21, H23)."""

from __future__ import annotations

import datetime
from typing import Any, Literal, cast

from google.cloud.firestore import Client as FirestoreClient

from habilita.cadastros.repositorio import CadastrosRepositorio
from habilita.cadastros.schemas import Contrato
from habilita.comum.firestore import obter_firestore_client
from habilita.config import get_settings
from habilita.conformidade.contagens import _BANCO_CONTAGENS
from habilita.conformidade.schemas import (
    ConformidadeContrato,
    ContagemContrato,
    RecursoAuditoria,
    RegistroAuditoria,
    SemaforoCor,
    TotaisSemaforo,
    TrabalhadorConformidade,
)
from habilita.trabalhadores.repositorio import (
    _BANCO_TRABALHADORES,
    TrabalhadoresRepositorio,
)
from habilita.trabalhadores.schemas import Pendencia

UTC = getattr(datetime, "UTC", datetime.timezone.utc)  # noqa: UP017


def _semaforo_contrato(totais: TotaisSemaforo) -> SemaforoCor | None:
    """Calcula a cor consolidada do contrato (RN-07: pior cor ou None se vazio)."""
    if totais.VERMELHO > 0:
        return "VERMELHO"
    if totais.AMARELO > 0:
        return "AMARELO"
    if totais.VERDE > 0:
        return "VERDE"
    return None


def _contar_vencendo_em_30_dias(
    alocacoes: list[dict[str, Any]],
    hoje: datetime.date,
) -> int:
    total = 0
    for aloc in alocacoes:
        prox = aloc.get("proximoVencimento")
        if isinstance(prox, str) and prox:
            try:
                dt = datetime.date.fromisoformat(prox[:10])
                dias = (dt - hoje).days
                if 0 <= dias <= 30:
                    total += 1
                    continue
            except ValueError:
                pass
        if aloc.get("semaforo") == "AMARELO":
            total += 1
    return total


def _normalizar_pendencias(pendencias_brutas: Any) -> list[Pendencia]:
    if not isinstance(pendencias_brutas, list):
        return []
    resultado: list[Pendencia] = []
    for item in pendencias_brutas:
        if isinstance(item, Pendencia):
            resultado.append(item)
        elif isinstance(item, dict):
            tipo_id = str(item.get("tipoDocumentoId", ""))
            tipo_nome = str(item.get("tipoNome") or item.get("tipoDocumentoNome") or tipo_id)
            motivo_raw = str(item.get("motivo", "AUSENTE"))
            motivo: Literal["AUSENTE", "VENCIDO"] = (
                "VENCIDO" if motivo_raw == "VENCIDO" else "AUSENTE"
            )
            resultado.append(
                Pendencia(
                    tipoDocumentoId=tipo_id,
                    tipoDocumentoNome=tipo_nome,
                    tipoNome=tipo_nome,
                    motivo=motivo,
                )
            )
    return resultado


def _inferir_recurso(evento: dict[str, Any], tenant_id: str) -> RecursoAuditoria:
    rec = evento.get("recurso")
    if isinstance(rec, dict) and "tipo" in rec and "id" in rec:
        return RecursoAuditoria(tipo=str(rec["tipo"]), id=str(rec["id"]))
    if evento.get("contratoId"):
        return RecursoAuditoria(tipo="contrato", id=str(evento["contratoId"]))
    if evento.get("documentoId"):
        return RecursoAuditoria(tipo="documento", id=str(evento["documentoId"]))
    if evento.get("consultaId"):
        return RecursoAuditoria(tipo="consulta_liberacao", id=str(evento["consultaId"]))
    if evento.get("acessoId"):
        return RecursoAuditoria(tipo="acesso", id=str(evento["acessoId"]))
    if evento.get("trabalhadorId"):
        return RecursoAuditoria(tipo="trabalhador", id=str(evento["trabalhadorId"]))
    return RecursoAuditoria(tipo="tenant", id=tenant_id)


def _normalizar_auditoria(evento: dict[str, Any], tenant_id: str) -> RegistroAuditoria:
    data_hora = str(evento.get("dataHora") or evento.get("em") or "")
    acao = str(evento.get("acao") or evento.get("tipo") or "EVENTO")
    ator = str(evento.get("ator") or evento.get("atorUid") or "sistema")
    papel = str(evento.get("papel") or "admin_contratante")
    request_id = str(evento.get("requestId") or "n/a")
    recurso = _inferir_recurso(evento, tenant_id)

    detalhes_brutos = evento.get("detalhes")
    if isinstance(detalhes_brutos, dict):
        detalhes = {str(k): v for k, v in detalhes_brutos.items() if str(k).lower() != "cpf"}
    else:
        campos_raiz = {
            "id",
            "em",
            "dataHora",
            "acao",
            "tipo",
            "ator",
            "atorUid",
            "papel",
            "recurso",
            "requestId",
        }
        detalhes = {
            str(k): v for k, v in evento.items() if k not in campos_raiz and str(k).lower() != "cpf"
        }

    return RegistroAuditoria(
        id=str(evento.get("id", "")),
        ator=ator,
        papel=papel,
        acao=acao,
        recurso=recurso,
        detalhes=detalhes,
        dataHora=data_hora,
        requestId=request_id,
    )


def _montar_contagem(dados: dict[str, Any]) -> ContagemContrato:
    totais_brutos = dados.get("totais") or {}
    totais = TotaisSemaforo(
        VERDE=int(totais_brutos.get("VERDE", 0)),
        AMARELO=int(totais_brutos.get("AMARELO", 0)),
        VERMELHO=int(totais_brutos.get("VERMELHO", 0)),
    )
    semaforo_val = dados.get("semaforo")
    semaforo: SemaforoCor | None = (
        cast(SemaforoCor, semaforo_val)
        if semaforo_val in ("VERDE", "AMARELO", "VERMELHO")
        else None
    )
    return ContagemContrato(
        contratoId=str(dados["contratoId"]),
        identificador=str(dados.get("identificador", dados["contratoId"])),
        semaforo=semaforo,
        totais=totais,
        totalTrabalhadores=int(dados.get("totalTrabalhadores", 0)),
        vencendoEm30Dias=int(dados.get("vencendoEm30Dias", 0)),
        atualizadoEm=str(dados.get("atualizadoEm", datetime.datetime.now(UTC).isoformat())),
    )


class ConformidadeRepositorio:
    """Repositório isolado por tenant para agregados `contagens`, conformidade e auditoria."""

    def __init__(self, tenant_id: str, db: FirestoreClient | None = None) -> None:
        self.tenant_id = tenant_id
        self.db = db if db is not None else obter_firestore_client()
        if self.db is None and get_settings().app_env != "local":
            raise RuntimeError("Armazenamento em memória proibido fora de ENV=local.")

    def _tenant_ref(self) -> Any:
        if self.db is None:
            return None
        return self.db.collection("tenants").document(self.tenant_id)

    def _coletar_alocacoes_contrato_local(self, contrato: Contrato) -> list[dict[str, Any]]:
        trb_repo = TrabalhadoresRepositorio(tenant_id=self.tenant_id, db=self.db)
        trb_map = _BANCO_TRABALHADORES.get(self.tenant_id, {})
        alocs: list[dict[str, Any]] = []
        for trb_id, trb in sorted(trb_map.items()):
            if contrato.id in trb.get("alocacoes", []):
                aloc = trb_repo.calcular_semaforo(contrato.id, trb_id)
                alocs.append(aloc.model_dump())
        return alocs

    def _coletar_alocacoes_contrato(self, contrato: Contrato) -> list[dict[str, Any]]:
        alocs: list[dict[str, Any]] = []
        if self.db is not None:
            col = (
                self._tenant_ref()
                .collection("contratos")
                .document(contrato.id)
                .collection("alocacoes")
            )
            alocs = [d for snap in col.stream() if (d := snap.to_dict()) is not None]

        if not alocs and get_settings().app_env == "local":
            alocs = self._coletar_alocacoes_contrato_local(contrato)
        return alocs

    def materializar_contagem_contrato(
        self,
        contrato: Contrato,
        alocacoes: list[dict[str, Any]],
        data_ref: datetime.date | None = None,
    ) -> ContagemContrato:
        """Calcula e persiste o snapshot `tenants/{tenantId}/contagens/{contratoId}`."""
        hoje = data_ref or datetime.datetime.now(UTC).date()
        verde = sum(1 for a in alocacoes if a.get("semaforo") == "VERDE")
        amarelo = sum(1 for a in alocacoes if a.get("semaforo") == "AMARELO")
        vermelho = sum(1 for a in alocacoes if a.get("semaforo") == "VERMELHO")
        totais = TotaisSemaforo(VERDE=verde, AMARELO=amarelo, VERMELHO=vermelho)
        semaforo = _semaforo_contrato(totais)
        agora = datetime.datetime.now(UTC).isoformat()

        contagem = ContagemContrato(
            contratoId=contrato.id,
            identificador=contrato.identificador,
            semaforo=semaforo,
            totais=totais,
            totalTrabalhadores=len(alocacoes),
            vencendoEm30Dias=_contar_vencendo_em_30_dias(alocacoes, hoje),
            atualizadoEm=agora,
        )
        dados = contagem.model_dump()

        if self.db is not None:
            self._tenant_ref().collection("contagens").document(contrato.id).set(dados)
        if get_settings().app_env == "local":
            _BANCO_CONTAGENS.setdefault(self.tenant_id, {})[contrato.id] = dados

        return contagem

    def obter_ou_calcular_contagem(self, contrato: Contrato) -> ContagemContrato:
        """Lê `contagens/{contratoId}` (1 leitura) ou materializa se ainda não existir."""
        if self.db is not None:
            snap = self._tenant_ref().collection("contagens").document(contrato.id).get()
            if snap.exists:
                dados = snap.to_dict()
                if dados is not None:
                    return _montar_contagem(dados)

        if get_settings().app_env == "local":
            dados_mem = _BANCO_CONTAGENS.get(self.tenant_id, {}).get(contrato.id)
            if dados_mem is not None:
                return _montar_contagem(dados_mem)

        alocacoes = self._coletar_alocacoes_contrato(contrato)
        return self.materializar_contagem_contrato(contrato, alocacoes)

    def listar_painel_contratos(
        self,
        limite: int = 20,
        cursor: str | None = None,
    ) -> tuple[list[ContagemContrato], str | None]:
        """Lê exclusivamente `contagens` quando disponível (H23), sem varrer trabalhadores."""
        if self.db is not None:
            col = self._tenant_ref().collection("contagens")
            query: Any = col.order_by("contratoId")
            usou_paginacao_nativa = False
            if callable(getattr(type(query), "start_after", None)):
                if cursor:
                    query = query.start_after({"contratoId": cursor})
                query = query.limit(limite + 1)
                usou_paginacao_nativa = True

            todos = [doc for d in query.stream() if (doc := d.to_dict()) is not None]
            if todos or cursor is not None:
                if usou_paginacao_nativa:
                    fatia = todos[:limite]
                    proximo = fatia[-1]["contratoId"] if len(todos) > limite else None
                else:
                    fatia, proximo = _fatiar_por_cursor(todos, "contratoId", limite, cursor)
                return [_montar_contagem(d) for d in fatia], proximo

        # Fallback inicial quando `contagens` ainda não foi materializada no tenant
        cad_repo = CadastrosRepositorio(tenant_id=self.tenant_id, db=self.db)
        contratos = self._listar_todos_contratos(cad_repo)
        contagens = [self.obter_ou_calcular_contagem(c).model_dump() for c in contratos]
        contagens.sort(key=lambda c: str(c["contratoId"]))
        fatia, proximo = _fatiar_por_cursor(contagens, "contratoId", limite, cursor)
        return [_montar_contagem(d) for d in fatia], proximo

    @staticmethod
    def _listar_todos_contratos(cad_repo: CadastrosRepositorio) -> list[Contrato]:
        todos: list[Contrato] = []
        cur: str | None = None
        while True:
            pagina, proximo = cad_repo.listar_contratos(limite=50, cursor=cur)
            todos.extend(pagina)
            if not proximo:
                break
            cur = proximo
        return todos

    def _buscar_resumos_trabalhadores(
        self, trabalhador_ids: list[str]
    ) -> dict[str, tuple[str, str]]:
        """Busca `nome` e `cpfMascarado` em lote apenas para os IDs da página atual."""
        resumos: dict[str, tuple[str, str]] = {}
        ids_unicos = list(dict.fromkeys(trb_id for trb_id in trabalhador_ids if trb_id))
        if not ids_unicos:
            return resumos

        if self.db is not None:
            trb_col = self._tenant_ref().collection("trabalhadores")
            refs = [trb_col.document(tid) for tid in ids_unicos]
            snaps: Any = (
                self.db.get_all(refs)
                if callable(getattr(type(self.db), "get_all", None))
                else [r.get() for r in refs]
            )
            for snap in snaps:
                if snap.exists:
                    dados = snap.to_dict()
                    if dados:
                        resumos[str(dados.get("id", snap.id))] = (
                            str(dados.get("nome", "")),
                            str(dados.get("cpfMascarado", "")),
                        )

        if len(resumos) < len(ids_unicos) and get_settings().app_env == "local":
            trb_map = _BANCO_TRABALHADORES.get(self.tenant_id, {})
            for tid in ids_unicos:
                if tid not in resumos and tid in trb_map:
                    dados_mem = trb_map[tid]
                    resumos[tid] = (
                        str(dados_mem.get("nome", "")),
                        str(dados_mem.get("cpfMascarado", "")),
                    )
        return resumos

    def obter_conformidade_contrato(
        self,
        contrato: Contrato,
        semaforo_filtro: SemaforoCor | None = None,
        limite: int = 20,
        cursor: str | None = None,
    ) -> ConformidadeContrato:
        """Retorna agregado de `contagens/{contratoId}` + página de até 50 trabalhadores."""
        contagem = self.obter_ou_calcular_contagem(contrato)
        alocs_brutas: list[dict[str, Any]] = []
        usou_paginacao_nativa = False

        if self.db is not None:
            col = (
                self._tenant_ref()
                .collection("contratos")
                .document(contrato.id)
                .collection("alocacoes")
            )
            if semaforo_filtro:
                query: Any = col.where("semaforo", "==", semaforo_filtro)
                alocs_brutas = [doc for d in query.stream() if (doc := d.to_dict()) is not None]
                alocs_brutas.sort(key=lambda a: str(a.get("trabalhadorId", "")))
            else:
                query = col.order_by("trabalhadorId")
                if callable(getattr(type(query), "start_after", None)):
                    if cursor:
                        query = query.start_after({"trabalhadorId": cursor})
                    query = query.limit(limite + 1)
                    usou_paginacao_nativa = True
                alocs_brutas = [doc for d in query.stream() if (doc := d.to_dict()) is not None]

        if self.db is None or (
            not alocs_brutas and not cursor and get_settings().app_env == "local"
        ):
            usou_paginacao_nativa = False
            alocs_brutas = self._coletar_alocacoes_contrato_local(contrato)
            if semaforo_filtro:
                alocs_brutas = [a for a in alocs_brutas if a.get("semaforo") == semaforo_filtro]
            alocs_brutas.sort(key=lambda a: str(a.get("trabalhadorId", "")))

        if usou_paginacao_nativa and alocs_brutas:
            fatia = alocs_brutas[:limite]
            proximo = str(fatia[-1]["trabalhadorId"]) if len(alocs_brutas) > limite else None
        else:
            fatia, proximo = _fatiar_por_cursor(alocs_brutas, "trabalhadorId", limite, cursor)

        resumos = self._buscar_resumos_trabalhadores(
            [str(a.get("trabalhadorId", "")) for a in fatia]
        )

        trabalhadores_pagina: list[TrabalhadorConformidade] = []
        for aloc in fatia:
            trb_id = str(aloc.get("trabalhadorId", ""))
            nome, cpf_mascarado = resumos.get(trb_id, (None, None))
            semaforo_raw = str(aloc.get("semaforo", "VERMELHO"))
            semaforo_item: SemaforoCor = (
                cast(SemaforoCor, semaforo_raw)
                if semaforo_raw in ("VERDE", "AMARELO", "VERMELHO")
                else "VERMELHO"
            )
            trabalhadores_pagina.append(
                TrabalhadorConformidade(
                    contratoId=str(aloc.get("contratoId", contrato.id)),
                    trabalhadorId=trb_id,
                    semaforo=semaforo_item,
                    pendencias=_normalizar_pendencias(aloc.get("pendencias")),
                    calculadoEm=str(aloc.get("calculadoEm", contagem.atualizadoEm)),
                    proximoVencimento=aloc.get("proximoVencimento"),
                    nome=nome,
                    cpfMascarado=cpf_mascarado,
                )
            )

        return ConformidadeContrato(
            contratoId=contrato.id,
            semaforo=contagem.semaforo,
            totais=contagem.totais,
            vencendoEm30Dias=contagem.vencendoEm30Dias,
            totalTrabalhadores=contagem.totalTrabalhadores,
            contagensAtualizadasEm=contagem.atualizadoEm,
            trabalhadores=trabalhadores_pagina,
            proximoCursor=proximo,
        )

    def listar_auditoria(
        self,
        de: datetime.date,
        ate: datetime.date,
        acao: str | None = None,
        recurso: str | None = None,
        limite: int = 20,
        cursor: str | None = None,
    ) -> tuple[list[RegistroAuditoria], str | None]:
        """Consulta a trilha de auditoria do tenant no intervalo `[de, ate]`."""
        cad_repo = CadastrosRepositorio(tenant_id=self.tenant_id, db=self.db)
        brutos = cad_repo.listar_auditoria()

        filtrados: list[RegistroAuditoria] = []
        for evento in brutos:
            reg = _normalizar_auditoria(evento, self.tenant_id)
            if not reg.dataHora:
                continue
            try:
                data_evento = datetime.date.fromisoformat(reg.dataHora[:10])
            except ValueError:
                continue
            if data_evento < de or data_evento > ate:
                continue
            if acao and reg.acao != acao:
                continue
            if recurso and reg.recurso.id != recurso and reg.recurso.tipo != recurso:
                continue
            filtrados.append(reg)

        filtrados.sort(key=lambda r: (r.dataHora, r.id), reverse=True)
        inicio = 0
        if cursor:
            for i, item in enumerate(filtrados):
                if item.id == cursor:
                    inicio = i + 1
                    break

        fatia = filtrados[inicio : inicio + limite]
        proximo = fatia[-1].id if inicio + limite < len(filtrados) else None
        return fatia, proximo


def _fatiar_por_cursor(
    itens: list[dict[str, Any]],
    campo_id: str,
    limite: int,
    cursor: str | None,
) -> tuple[list[dict[str, Any]], str | None]:
    inicio = 0
    if cursor:
        for i, item in enumerate(itens):
            if str(item.get(campo_id, "")) == cursor:
                inicio = i + 1
                break
    fatia = itens[inicio : inicio + limite]
    proximo = str(fatia[-1][campo_id]) if inicio + limite < len(itens) else None
    return fatia, proximo
