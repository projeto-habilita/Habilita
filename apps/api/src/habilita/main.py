"""Cria a aplicação FastAPI e registra as rotas e middlewares."""

import uuid
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException

from habilita.cadastros.rotas import router as cadastros_router
from habilita.comum.erros import (
    AppException,
    app_exception_handler,
    http_exception_handler,
    validation_exception_handler,
)
from habilita.config import get_settings
from habilita.portaria.rotas import router as portaria_router
from habilita.saude.rotas import router as saude_router
from habilita.sessao.rotas import router as sessao_router
from habilita.trabalhadores.rotas import router as trabalhadores_router


def create_app() -> FastAPI:
    # Lê e valida a configuração já na inicialização: se for inválida, a API não sobe.
    settings = get_settings()
    app = FastAPI(
        title="Habilita API",
        version="0.2.0",
        description="API de conformidade documental de SST multi-tenant",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "If-Match"],
    )

    # Middleware global para X-Request-Id (RFC e rastreabilidade)
    @app.middleware("http")
    async def request_id_middleware(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        req_id = request.headers.get("X-Request-Id") or str(uuid.uuid4())
        request.state.request_id = req_id
        response = await call_next(request)
        response.headers["X-Request-Id"] = req_id
        return response

    # Registro padronizado de erros Problem Details (RFC 9457)
    app.add_exception_handler(AppException, app_exception_handler)  # type: ignore[arg-type]
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]
    app.add_exception_handler(RequestValidationError, validation_exception_handler)  # type: ignore[arg-type]

    # Registro de rotas
    app.include_router(saude_router)
    app.include_router(sessao_router)
    app.include_router(cadastros_router)
    app.include_router(trabalhadores_router)
    app.include_router(portaria_router)

    return app


app = create_app()
