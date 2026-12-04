from fastapi import Request
from fastapi.responses import JSONResponse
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
            error=exc.details
        ).model_dump()
    )

async def general_exception_handler(request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content=ErrorResponse(
            message="An unexpected error occurred.",
            error=str(exc)
        ).model_dump()
    )
