"""Single-port cloud & desktop entry point; API routes precede the built frontend."""
import os
from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app import app

DIST = Path(os.environ.get("FRAMESEEK_FRONT_DIST") or Path(__file__).resolve().parents[1] / "front" / "dist")
if DIST.is_dir():
    assets_dir = DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    async def frontend(path: str):
        if path == "api" or path.startswith("api/"):
            raise HTTPException(404)
        dist_root = DIST.resolve()
        target = (dist_root / path).resolve()
        if not target.is_relative_to(dist_root):
            raise HTTPException(404)
        if target.is_file():
            return FileResponse(target)
        index_in_dir = target / "index.html"
        if target.is_dir() and index_in_dir.is_file():
            return FileResponse(index_in_dir)
        return FileResponse(dist_root / "index.html")
