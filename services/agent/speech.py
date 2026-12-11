"""Convert Markdown/URL-rich display text into clean natural-language speech text."""
import re


def to_speech_text(raw_text: str) -> str:
    if not isinstance(raw_text, str):
        return ""
    text = raw_text.strip()
    if not text:
        return ""

    text = re.sub(r"```[\s\S]*?```", " ", text)
    text = re.sub(r"`([^`]*)`", r"\1", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)

    def _replace_link(match: re.Match) -> str:
        label = (match.group(1) or "").strip()
        if re.match(r"^(?:https?://|www\.)", label, re.I):
            return " "
        return label

    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", _replace_link, text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\(\s*(?:https?://|www\.)[^)]*\)", " ", text, flags=re.I)
    text = re.sub(r"\b(?:https?://|www\.)[^\s<>()]+", " ", text, flags=re.I)
    text = re.sub(r"\s+\|\s+", " by ", text)
    text = re.sub(r"\bINR\s+(\d[\d,]*(?:\.\d+)?)", r"\1 rupees", text, flags=re.I)
    text = re.sub(r"\bUSD\s+(\d[\d,]*(?:\.\d+)?)", r"\1 dollars", text, flags=re.I)
    text = re.sub(r"\bGBP\s+(\d[\d,]*(?:\.\d+)?)", r"\1 pounds", text, flags=re.I)
    text = re.sub(r"\bEUR\s+(\d[\d,]*(?:\.\d+)?)", r"\1 euros", text, flags=re.I)
    text = re.sub(r"\bNGN\s+(\d[\d,]*(?:\.\d+)?)", r"\1 naira", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*/\s*5\b", r"\1 out of 5", text)
    text = re.sub(r"\s+&\s+", " and ", text)
    text = re.sub(r";\s+", ". ", text)
    text = re.sub(r"^\s{0,3}#{1,6}\s+", "", text, flags=re.M)
    text = re.sub(r"^\s*>\s?", "", text, flags=re.M)
    text = re.sub(r"^\s*[-*+]\s+", "", text, flags=re.M)
    text = re.sub(r"^\s*\d+\.\s+", "", text, flags=re.M)
    text = re.sub(r"(\*\*|__|~~)", "", text)
    text = re.sub(r"(^|\s)[*_]([^*_]+)[*_](?=\s|$|[.,!?;:])", r"\1\2", text)

    text = re.sub(r"\(\s*\)", " ", text)
    text = re.sub(r"\[\s*\]", " ", text)
    text = re.sub(r"\s+([.,!?;:])", r"\1", text)
    text = re.sub(r"([.,!?;:])\1+", r"\1", text)
    text = re.sub(r"\s+", " ", text).strip()

    if text and not re.search(r"[.!?]$", text):
        text += "."
    return text
