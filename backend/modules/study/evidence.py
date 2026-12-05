"""Take a bounded snapshot of the learning material already available in a conversation."""
from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit

from modules.agent.run import clock, image_message, pick_frames
from modules.chapters.task import load as load_chapters
from modules.frames import FrameJob

MAX_SOURCES = 8
MAX_VIDEO_TEXT = 18000
MAX_DISCUSSION_TEXT = 5000
MAX_MATERIAL_TEXT = 36000
MAX_VIDEO_IMAGES = 8


@dataclass(frozen=True)
class Evidence:
    label: str
    text: str
    url: str = ""


def safe_url(value: str) -> str:
    try:
        url = urlsplit(value)
        if url.scheme in {"http", "https"} and url.hostname and not url.username and not url.password:
            return value
    except ValueError:
        pass
    return ""


def video_evidence(job: FrameJob, *, budget: int, picture_limit: int) -> tuple[list[Evidence], list[dict]]:
    title = (job.video.title or "视频")[:100]
    url = safe_url(job.video.canonical_url)
    rows = []
    for field, label in (("transcript", "原声"), ("screentext", "画面文字")):
        for segment in getattr(getattr(job, field, None), "segments", ()):
            if segment.text.strip():
                rows.append((segment.start, label, segment.text.strip()))
    rows.sort(key=lambda row: row[0])
    text = []
    size = 0
    for start, label, line in rows:
        if size >= budget:
            break
        line = line[:min(650, budget - size)]
        size += len(line)
        text.append(Evidence(f"{title} · {clock(start)} {label}", line, url))

    chapters = load_chapters(job.root)
    chapter_rows = chapters.get("chapters") if isinstance(chapters, dict) else None
    for chapter in chapter_rows or []:
        if not isinstance(chapter, dict):
            continue
        if size >= budget:
            break
        summary = str(chapter.get("summary") or "").strip()
        start = chapter.get("start")
        if summary and isinstance(start, (float, int)):
            summary = summary[:min(300, budget - size)]
            size += len(summary)
            text.append(Evidence(f"{title} · {clock(start)} 章节", summary, url))

    images = []
    if size >= 160:
        # A long transcript can still miss demonstrations and slides without screen text.
        picture_limit = 0 if any(label == "画面文字" for _, label, _ in rows) else min(2, picture_limit)
    if picture_limit:
        slots, _ = pick_frames(job, None, picture_limit)
        pairs = [(f"[画面 {slot.index + 1}] {title} · {clock(slot.time)}", job.frame_path(slot.index)) for slot in slots]
        for slot, (label, path) in zip(slots, pairs):
            try:
                if path.stat().st_size > 2 * 1024 * 1024:
                    continue
                parts = image_message([(label, path)])["content"]
            except OSError:  # a cached frame can disappear while a job is being refreshed
                continue
            text.append(Evidence(f"{title} · {clock(slot.time)} 画面", label, url))
            images.extend(parts)

    return text, images


def conversation_evidence(
    jobs: list[FrameJob], histories: list[tuple[str, list[dict]]], *, include_images: bool,
) -> tuple[str, list[Evidence], list[dict]]:
    text: list[Evidence] = []
    images: list[dict] = []
    per_source = MAX_VIDEO_TEXT // len(jobs)
    for index, item in enumerate(jobs):
        remaining_sources = len(jobs) - index
        available = MAX_VIDEO_IMAGES - len(images) // 2
        picture_limit = min(4, (available + remaining_sources - 1) // remaining_sources) if include_images else 0
        source, pictures = video_evidence(item, budget=per_source, picture_limit=picture_limit)
        text.extend(source)
        images.extend(pictures)

    for title, history in histories:
        remaining = MAX_DISCUSSION_TEXT // len(histories)
        label = f"{title[:100]} · 对话中的观察和回答" if len(histories) > 1 else "已有对话中的观察和回答"
        for message in reversed(history):
            if remaining <= 0:
                break
            if message.get("role") != "assistant":
                continue
            observations = [
                event.get("delta", "") for event in message.get("events", [])
                if event.get("type") == "assistant.observation.delta" and isinstance(event.get("delta"), str)
            ]
            values = [" ".join(observations), message.get("content")]
            context = "\n".join(value.strip() for value in values if isinstance(value, str) and value.strip())[:min(1600, remaining)]
            if context:
                text.append(Evidence(label, context))
                remaining -= len(context)
    title = jobs[0].video.title or "视频练习"
    if len(histories) > 1:
        title = f"{title[:140]}等 {len(histories)} 个对话"
    return title[:160], text, images


def material_evidence(title: str, text: str) -> list[Evidence]:
    text = text.strip()[:MAX_MATERIAL_TEXT]
    return [Evidence(f"{title} · 第 {index // 3000 + 1} 段", text[index:index + 3000])
            for index in range(0, len(text), 3000)]
