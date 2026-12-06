"""Read DOCX text and retain embedded raster figures without opening external links."""

import base64
import io
import posixpath
import re
import unicodedata
import uuid
import zipfile
from collections import Counter
from dataclasses import dataclass
from urllib.parse import unquote
from xml.etree import ElementTree

WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PARAGRAPHS = f".//{{{WORD_NS}}}body//{{{WORD_NS}}}p"
MAX_DOCUMENT_BYTES = 16 * 1024 * 1024
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024
MAX_IMAGE_PIXELS = 20_000_000
RASTER_FORMATS = {"PNG": "image/png", "JPEG": "image/jpeg", "GIF": "image/gif", "WEBP": "image/webp", "BMP": "image/bmp"}
FIGURE_MARKER = re.compile(r"〔DOCX (?:题图|参考图) (F\d+)〕")
FIGURE_OPTION = re.compile(r"见题图\s+(F\d+)\b")
REFERENCE_HEADING = re.compile(r"^\s*(?:[【\[]\s*)?(?:参考答案(?:与解析)?|标准答案|答案与解析|答案|解析|解答|答)\s*(?:[】\]]|[:：]|$)")
FIGURE_INSTRUCTION = (
    "原文图像在其原位置标成「〔DOCX 题图 F001〕」等。若图是本题题干或选项的一部分，"
    "在该题 figureRefs 写对应的 ID，例如 [\"F001\",\"F002\"]。同一原文标记只能对应一道题。"
    "参考答案、解析和来源不明的图不加入 figureRefs。标为「参考图」的图不属于题面。"
    "不要分析占位符中看不见的图形内容。纯图的选项可以写「见题图 F001」，不要编造图中的文字。"
)


@dataclass
class DocxFigures:
    text: str
    assets: list[dict]
    question_refs: dict[str, str]
    missing: int


def _document(archive):
    info = archive.getinfo("word/document.xml")
    if info.file_size > MAX_DOCUMENT_BYTES:
        raise ValueError("Word 解压后内容过大，请拆分文件")
    return ElementTree.fromstring(archive.read(info))


def _paragraph_text(paragraph):
    return "".join(node.text or "" for node in paragraph.iter() if node.tag.endswith("}t"))


def extract_docx_text(content):
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            return "\n".join(_paragraph_text(paragraph) for paragraph in _document(archive).findall(PARAGRAPHS))
    except (zipfile.BadZipFile, KeyError, ElementTree.ParseError) as error:
        raise ValueError("无法读取 Word 文件，请确认文件为有效的 docx") from error


def _image_relationships(archive):
    try:
        info = archive.getinfo("word/_rels/document.xml.rels")
        if info.file_size > 1024 * 1024:
            return {}
        rels = ElementTree.fromstring(archive.read(info))
    except (KeyError, ElementTree.ParseError):
        return {}
    paths = {}
    for rel in rels:
        if not rel.get("Type", "").endswith("/image") or rel.get("TargetMode", "").lower() == "external":
            continue
        target = unquote(rel.get("Target", ""))
        path = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join("word", target))
        if path.startswith("word/media/"):
            paths[rel.get("Id")] = path
    return paths


def _read_asset(archive, path, remaining):
    if not path:
        return None, 0
    try:
        from PIL import Image
    except ImportError:
        return None, 0
    try:
        info = archive.getinfo(path)
        if not 0 < info.file_size <= min(remaining, MAX_IMAGE_BYTES):
            return None, 0
        data = archive.read(info)
        with Image.open(io.BytesIO(data)) as image:
            mime = RASTER_FORMATS.get(image.format)
            width, height = image.size
            if not mime or width * height > MAX_IMAGE_PIXELS:
                return None, 0
            image.verify()
    except (KeyError, OSError, ValueError, Image.DecompressionBombError):
        return None, 0
    encoded = base64.b64encode(data).decode("ascii")
    return {
        "id": f"docx_{uuid.uuid4().hex}",
        "dataUrl": f"data:{mime};base64,{encoded}",
        "mimeType": mime,
        "width": width,
        "height": height,
    }, len(data)


def extract_docx_figures(content):
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            paragraphs = _document(archive).findall(PARAGRAPHS)
            relationships = _image_relationships(archive)
            assets_by_path, question_refs = {}, {}
            lines = []
            reference_paragraph = False
            missing = seen = total_bytes = 0
            for paragraph in paragraphs:
                text = _paragraph_text(paragraph)
                is_reference = bool(REFERENCE_HEADING.match(text))
                reference_only = is_reference or (not text.strip() and reference_paragraph)
                if text.strip():
                    reference_paragraph = is_reference
                fragments = []
                for node in paragraph.iter():
                    if node.tag.endswith("}t"):
                        fragments.append(node.text or "")
                        continue
                    if node.tag.endswith("}blip"):
                        rel = node.get(f"{{{REL_NS}}}embed") or node.get(f"{{{REL_NS}}}link")
                    elif node.tag.endswith("}imagedata"):
                        rel = node.get(f"{{{REL_NS}}}id")
                    else:
                        continue
                    path = relationships.get(rel)
                    if path not in assets_by_path:
                        asset, size = _read_asset(archive, path, MAX_TOTAL_IMAGE_BYTES - total_bytes)
                        assets_by_path[path] = asset
                        total_bytes += size
                    asset = assets_by_path[path]
                    if not asset:
                        missing += 1
                        continue
                    seen += 1
                    ref = f"F{seen:03}"
                    if reference_only:
                        fragments.append(f"〔DOCX 参考图 {ref}〕")
                    else:
                        fragments.append(f"〔DOCX 题图 {ref}〕")
                        question_refs[ref] = asset["id"]
                lines.append("".join(fragments))
    except (zipfile.BadZipFile, KeyError, ElementTree.ParseError) as error:
        raise ValueError("无法读取 Word 文件，请确认文件为有效的 docx") from error
    assets = [asset for asset in assets_by_path.values() if asset]
    return DocxFigures("\n".join(lines), assets, question_refs, missing)


def _stem_anchor(text):
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"^\s*\d{1,4}[.、)]\s*", "", text)
    return re.sub(r"\s+", "", text).rstrip("。.!?;；:：")


def bind_docx_figures(questions, text, question_refs):
    refs_in_batch = set(FIGURE_MARKER.findall(text)) & question_refs.keys()
    claimed = {}
    stems = {}
    for index, question in enumerate(questions):
        refs = set(question.pop("figureRefs", []))
        for target, field in [(question, "stem"), (question, "raw"), *[(option, "text") for option in question["options"]]]:
            field_text = target[field]
            field_refs = FIGURE_MARKER.findall(field_text)
            refs.update(field_refs)
            cleaned = FIGURE_MARKER.sub("", field_text).strip()
            target[field] = cleaned or " / ".join(f"见题图 {ref}" for ref in field_refs if ref in refs_in_batch) or "题目文字待核对"
        for ref in refs & refs_in_batch:
            claimed.setdefault(ref, []).append(index)
        anchor = _stem_anchor(question["stem"])
        if len(anchor) >= 6:
            stems.setdefault(anchor, []).append(index)
    lines = [(line, FIGURE_MARKER.sub("", line).strip()) for line in text.splitlines()]
    source_anchors = Counter(_stem_anchor(clean) for _, clean in lines if clean)
    previous = ""
    for line, clean in lines:
        line_refs = FIGURE_MARKER.findall(line)
        anchor = _stem_anchor(clean) if clean else previous
        indices = stems.get(anchor, [])
        if len(indices) == 1 and source_anchors[anchor] == 1:
            for ref in line_refs:
                if ref in refs_in_batch:
                    if ref not in claimed:
                        claimed[ref] = indices
                    elif claimed[ref] != indices:
                        claimed[ref] = []
        if clean:
            previous = anchor
    for ref, indices in claimed.items():
        if len(indices) == 1:
            figures = questions[indices[0]].setdefault("figureAssetIds", [])
            figures.append((ref, question_refs[ref]))
    for question in questions:
        if question.get("figureAssetIds"):
            figures = sorted(question["figureAssetIds"], key=lambda pair: int(pair[0][1:]))
            asset_ids = list(dict.fromkeys(asset_id for _, asset_id in figures))
            question["figureAssetIds"] = asset_ids
            positions = {ref: asset_ids.index(asset_id) + 1 for ref, asset_id in figures}
            for option in question["options"]:
                option["text"] = FIGURE_OPTION.sub(
                    lambda match: f"见题图 {positions[match[1]]}" if match[1] in positions else match[0],
                    option["text"],
                )
