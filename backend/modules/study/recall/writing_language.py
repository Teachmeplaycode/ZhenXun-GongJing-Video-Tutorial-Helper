"""Shared language cues for generating and reviewing writing exercises."""
from __future__ import annotations

import re
from typing import Literal, Optional

WritingLanguage = Literal["en", "zh"]
WRITING_LANGUAGE_NAMES = {"en": "英语", "zh": "中文"}


def _writing_directions(chinese_names: str, english_names: str) -> re.Pattern:
    mandatory = r"(?<!不)(?<!勿)(?<!别)(?<!可)(?<!无需)(?<!不必)(?<!不要)(?<!不要求)"
    length = r"(?:(?:约|至少|不少于|不超过)?\s*\d+(?:\s*[-–~～到至]\s*\d+)?\s*(?:词|字)\s*(?:左右|以上|以内)?\s*的?\s*)?"
    english_task = r"(?<!not )(?<!don't )(?<!can )(?<!may )\b(?:write|compose|draft|answer|respond|reply)\b"
    patterns = (
        rf"{mandatory}(?:使用|(?<!使)用|以)\s*(?:{chinese_names})(?=\s*(?:作答|回答|撰写|写|完成|写作|作文|[。！!：:]|$))",
        rf"{mandatory}(?:写|撰写|完成)\s*(?:一篇|一封)?\s*{length}(?:{chinese_names})(?:作文|短文|文章|信件|邮件|报道)",
        rf"{english_task}[^.!?\n]{{0,160}}\bin\s+(?:{english_names})\b(?!\s+or\b)",
        rf"{english_task}\s+(?:(?:a|an)\s+)?(?:\d+[- ]word\s+)?(?:{english_names})\s+(?:essay|article|composition|(?:e-?)?mail|letter|report|paragraph|story)\b",
    )
    return re.compile("|".join(patterns), re.IGNORECASE)


_EXPLICIT_WRITING = {
    "en": _writing_directions("英文|英语", "English"),
    "zh": _writing_directions("中文|汉语|汉字", "Chinese|Mandarin"),
}


def required_writing_language(stem: str) -> Optional[WritingLanguage]:
    """Recognize a specified answer language, regardless of the prompt's script."""
    instructions = re.sub(r"“[^”]+”|「[^」]+」|\"[^\"]+\"", "", stem)
    matches = [language for language, pattern in _EXPLICIT_WRITING.items() if pattern.search(instructions)]
    return matches[0] if len(matches) == 1 else None


def dominant_prose_language(text: str) -> Optional[WritingLanguage]:
    """Recognize substantial English or Chinese prose, abstaining for mixed text."""
    chinese_characters = len(re.findall(r"[\u3400-\u9fff]", text))
    latin_words = re.findall(r"[A-Za-z]+", text)
    latin_characters = sum(map(len, latin_words))
    if len(latin_words) >= 2 and latin_characters >= 6 and latin_characters > chinese_characters * 3:
        return "en"
    if chinese_characters >= 4 and chinese_characters * 2 >= latin_characters:
        return "zh"
    return None
