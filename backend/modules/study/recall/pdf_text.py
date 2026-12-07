from __future__ import annotations

from typing import Any

from .ocr_core import OcrLine, normalize_box

MIN_TEXT_LAYER_CHARS = 80


def _horizontal_underline_segments(page: Any) -> list[tuple[float, float, float]]:
    """Collect thin horizontal vector lines/rects that commonly represent fill-in-the-blank underlines in PDFs."""
    segments: list[tuple[float, float, float]] = []
    try:
        drawings = page.get_drawings() or []
    except Exception:
        return segments
    for drawing in drawings:
        rect = drawing.get("rect")
        if rect is None:
            continue
        try:
            x0, y0, x1, y1 = float(rect.x0), float(rect.y0), float(rect.x1), float(rect.y1)
        except Exception:
            continue
        width = x1 - x0
        height = abs(y1 - y0)
        if width >= 12.0 and height <= 3.5:
            segments.append((x0, x1, (y0 + y1) / 2.0))
    return segments


def _has_underline_in_gap(
    underlines: list[tuple[float, float, float]],
    gap_start: float,
    gap_end: float,
    line_y0: float,
    line_y1: float,
    font_size: float,
) -> bool:
    if not underlines or gap_end <= gap_start:
        return False
    y_min = line_y0 + font_size * 0.35
    y_max = line_y1 + max(4.0, font_size * 0.45)
    for ux0, ux1, uy in underlines:
        if not (y_min <= uy <= y_max):
            continue
        overlap = min(gap_end, ux1) - max(gap_start, ux0)
        if overlap >= max(10.0, (gap_end - gap_start) * 0.45):
            return True
    return False


def join_pdf_line_spans(spans: list[dict[str, Any]], underlines: list[tuple[float, float, float]] | None = None) -> str:
    """Join PDF text spans while preserving wide horizontal gaps and vector-drawn fill-in-the-blank underlines."""
    parts: list[str] = []
    prev_bbox: tuple[float, float, float, float] | None = None
    prev_size = 11.0
    for span in spans:
        raw_text = str(span.get("text", ""))
        if not raw_text:
            continue
        bbox = span.get("bbox")
        size = float(span.get("size") or prev_size or 11.0)
        if prev_bbox is not None and bbox and len(bbox) >= 4:
            gap = float(bbox[0]) - prev_bbox[2]
            if gap > max(size * 1.25, 12.0):
                line_y0 = min(prev_bbox[1], float(bbox[1]))
                line_y1 = max(prev_bbox[3], float(bbox[3]))
                if _has_underline_in_gap(underlines or [], prev_bbox[2], float(bbox[0]), line_y0, line_y1, size):
                    parts.append(" ______ ")
                else:
                    parts.append("    ")
        parts.append(raw_text)
        if bbox and len(bbox) >= 4:
            prev_bbox = (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))
        prev_size = size
    return "".join(parts).strip()


def extract_pdf_page_text(page: Any) -> str:
    """Extract text from a PyMuPDF page while preserving horizontal span gaps and vector underlines."""
    try:
        payload = page.get_text("dict")
    except Exception:
        return page.get_text()
    underlines = _horizontal_underline_segments(page)
    lines: list[tuple[float, float, str]] = []
    for block in payload.get("blocks", []):
        if block.get("type") != 0:
            continue
        for text_line in block.get("lines", []):
            spans = text_line.get("spans", [])
            text = join_pdf_line_spans(spans, underlines)
            if not text:
                continue
            bbox = text_line.get("bbox") or block.get("bbox") or [0, 0, 0, 0]
            lines.append((round(float(bbox[1]), 1), float(bbox[0]), text))
    if not lines:
        return page.get_text()
    lines.sort(key=lambda item: (item[0], item[1]))
    return "\n".join(text for _, _, text in lines)


def extract_pdf_text_lines(page: Any, page_number: int) -> list[OcrLine]:
    try:
        payload = page.get_text("dict")
    except Exception:
        return []

    page_width = float(page.rect.width)
    page_height = float(page.rect.height)
    underlines = _horizontal_underline_segments(page)
    items: list[tuple[float, float, OcrLine]] = []
    line_index = 1

    for block in payload.get("blocks", []):
        if block.get("type") != 0:
            continue
        for text_line in block.get("lines", []):
            spans = text_line.get("spans", [])
            text = join_pdf_line_spans(spans, underlines)
            if not text:
                continue
            bbox = text_line.get("bbox") or block.get("bbox") or [0, 0, page_width, page_height]
            points = [
                [bbox[0], bbox[1]],
                [bbox[2], bbox[1]],
                [bbox[2], bbox[3]],
                [bbox[0], bbox[3]],
            ]
            box = normalize_box(points, int(page_width), int(page_height))
            items.append((
                box.y,
                box.x,
                OcrLine(
                    id=f"p{page_number}_l{line_index}",
                    text=text,
                    confidence=1.0,
                    box=box,
                ),
            ))
            line_index += 1

    return [line for _, _, line in sorted(items, key=lambda item: (item[0], item[1]))]


def is_good_text_layer(lines: list[OcrLine]) -> bool:
    text = "\n".join(line.text for line in lines)
    if len(text) < MIN_TEXT_LAYER_CHARS:
        return False
    replacement_count = text.count("\ufffd") + text.count("?")
    meaningful_count = sum(1 for char in text if char.isalnum() or "\u4e00" <= char <= "\u9fff")
    if meaningful_count < MIN_TEXT_LAYER_CHARS * 0.45:
        return False
    if replacement_count / max(1, len(text)) > 0.08:
        return False
    return True
