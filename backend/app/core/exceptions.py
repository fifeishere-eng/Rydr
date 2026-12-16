from fastapi import Request
from fastapi.responses import JSONResponse
from app.core.logging import logger
from app.schemas.response import ErrorResponse


class BusRideException(Exception):
    def __init__(self, message: str, status_code: int = 400, details: dict = None):
        self.message = message
        self.status_code = status_code
        self.details = details


async def busride_exception_handler(request: Request, exc: BusRideException):
    return JSONResponse(
        status_code=exc.status_code,
        content=ErrorResponse(
            message=exc.message,
            error=exc.details,
        ).model_dump(),
    )


def build_redacted_internal_error_response(method: str, path: str, exc: Exception) -> JSONResponse:
    """
    Logs full exception details server-side and returns a redacted HTTP 500 response.
    Never leaks raw database driver messages, SQL statements, schema identifiers, or tracebacks
    to clients in any environment.
    """
    logger.exception("Unhandled error on %s %s (%s)", method, path, exc.__class__.__name__)
    return JSONResponse(
        status_code=500,
        content=ErrorResponse(
            message="An unexpected server error occurred. Please try again later.",
            error="internal_server_error",
        ).model_dump(),
    )


async def general_exception_handler(request: Request, exc: Exception):
    return build_redacted_internal_error_response(request.method, request.url.path, exc)
