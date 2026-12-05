"""Hardware estimates and curated Ollama models for the local setup screen."""
from __future__ import annotations

import ctypes
import os
import platform
import shutil
from dataclasses import dataclass
from pathlib import Path

GIB = 1024 ** 3
TEXT_ROLES = ("generator", "codeReviewer", "assistProvider", "typeReviewProvider")
VISION_ROLE = ("visionReviewer",)
COMPLETION_ROLE = ("completionProvider",)


@dataclass(frozen=True)
class Model:
    tag: str
    label: str
    size: int
    memory_gib: int
    roles: tuple[str, ...]


# Size is the sum of the Ollama registry manifest's layers. RAM includes room for inference
# and other apps. Pick a shared text and vision model first so one download covers both roles.
MODELS = (
    Model("qwen3.5:9b", "Qwen3.5 9B", 6_550_825_373, 20, TEXT_ROLES + VISION_ROLE),
    Model("qwen3.5:4b", "Qwen3.5 4B", 3_324_173_757, 12, TEXT_ROLES + VISION_ROLE),
    Model("qwen3.5:2b", "Qwen3.5 2B", 2_683_396_637, 8, TEXT_ROLES + VISION_ROLE),
    Model("qwen3.5:27b", "Qwen3.5 27B", 17_478_556_413, 48, TEXT_ROLES + VISION_ROLE),
    Model("qwen2.5-coder:1.5b-base", "Qwen2.5-Coder 1.5B", 986_059_972, 8, COMPLETION_ROLE),
    Model("qwen2.5-coder:0.5b-base", "Qwen2.5-Coder 0.5B", 531_079_588, 6, COMPLETION_ROLE),
    Model("qwen3-vl:8b-instruct", "Qwen3-VL 8B Instruct", 6_190_971_589, 16, VISION_ROLE),
    Model("qwen3-vl:4b-instruct", "Qwen3-VL 4B Instruct", 3_337_225_445, 12, VISION_ROLE),
    Model("qwen3-vl:2b-instruct", "Qwen3-VL 2B Instruct", 1_930_568_325, 8, VISION_ROLE),
)


def _windows_memory() -> int | None:
    class MemoryStatus(ctypes.Structure):
        _fields_ = [
            ("length", ctypes.c_uint32),
            ("load", ctypes.c_uint32),
            ("total_physical", ctypes.c_uint64),
            ("available_physical", ctypes.c_uint64),
            ("total_page_file", ctypes.c_uint64),
            ("available_page_file", ctypes.c_uint64),
            ("total_virtual", ctypes.c_uint64),
            ("available_virtual", ctypes.c_uint64),
            ("available_extended_virtual", ctypes.c_uint64),
        ]

    try:
        status = MemoryStatus(length=ctypes.sizeof(MemoryStatus))
        query = ctypes.WinDLL("kernel32", use_last_error=True).GlobalMemoryStatusEx
        query.argtypes = [ctypes.POINTER(MemoryStatus)]
        query.restype = ctypes.c_int
        return (status.total_physical or None) if query(ctypes.byref(status)) else None
    except (AttributeError, OSError):
        return None


def _physical_memory(system: str) -> int | None:
    if system == "Windows":
        return _windows_memory()
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
        if pages > 0 and page_size > 0:
            return pages * page_size
    except (AttributeError, OSError, ValueError):
        pass
    return None


def _model_disk_space() -> int | None:
    location = Path(os.environ.get("OLLAMA_MODELS") or Path.home() / ".ollama" / "models").expanduser().absolute()
    for directory in (location, *location.parents):
        try:
            return shutil.disk_usage(directory).free
        except OSError:
            continue
    return None


def _memory_profile(memory: int | None) -> str:
    if memory is None:
        return "unknown"
    if memory >= 48 * GIB:
        return "large"
    if memory >= 16 * GIB:
        return "balanced"
    return "light"


def local_machine() -> dict:
    system = platform.system()
    arch = platform.machine().lower()
    memory = _physical_memory(system)
    return {
        "platform": {"Darwin": "macos", "Linux": "linux", "Windows": "windows"}.get(system, "other"),
        "arch": {"aarch64": "arm64", "amd64": "x86_64"}.get(arch, arch),
        "memoryBytes": memory,
        "freeDiskBytes": _model_disk_space(),
        "profile": _memory_profile(memory),
    }


def _fits(model: Model, memory: int | None, free_disk: int | None) -> bool | None:
    if memory is not None and memory < model.memory_gib * GIB:
        return False
    if free_disk is not None and free_disk < model.size + GIB:
        return False
    return True if memory is not None and free_disk is not None else None


def recommended_models(machine: dict) -> list[dict]:
    recommended = set()
    rows = []
    for model in MODELS:
        fits = _fits(model, machine.get("memoryBytes"), machine.get("freeDiskBytes"))
        roles = [role for role in model.roles if fits and role not in recommended]
        recommended.update(roles)
        rows.append({
            "model": model.tag,
            "label": model.label,
            "sizeBytes": model.size,
            "roles": list(model.roles),
            "minMemoryBytes": model.memory_gib * GIB,
            "fits": fits,
            "recommendedFor": roles,
        })
    return rows
