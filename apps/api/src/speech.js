/**
 * Convert a Markdown/URL-rich display response into clean, natural-language text for TTS.
 * Preserves product names, brand names, prices, specifications, and ordinary punctuation.
 */
export function toSpeechText(rawText) {
  if (typeof rawText !== "string") return "";
  let text = rawText.trim();
  if (!text) return "";

  // Remove fenced code blocks
  text = text.replace(/```[\s\S]*?```/g, " ");
  // Unwrap inline code backticks
  text = text.replace(/`([^`]*)`/g, "$1");
  // Remove Markdown images: ![alt](url)
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  // Convert Markdown links [label](url) -> label (if label itself is a URL, drop it)
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label) => {
    const cleanLabel = String(label || "").trim();
    if (/^(?:https?:\/\/|www\.)/i.test(cleanLabel)) return " ";
    return cleanLabel;
  });
  // Remove raw HTML tags
  text = text.replace(/<[^>]+>/g, " ");
  // Remove parenthesized URLs like (https://...) or (www....)
  text = text.replace(/\(\s*(?:https?:\/\/|www\.)[^)]*\)/gi, " ");
  // Remove bare URLs
  text = text.replace(/\b(?:https?:\/\/|www\.)[^\s<>()]+/gi, " ");
  // Convert "Title | Brand" separator to "Title by Brand"
  text = text.replace(/\s+\|\s+/g, " by ");
  // Make currency codes, ratings, and symbols sound natural when spoken
  text = text
    .replace(/\bINR\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 rupees")
    .replace(/\bUSD\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 dollars")
    .replace(/\bGBP\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 pounds")
    .replace(/\bEUR\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 euros")
    .replace(/\bNGN\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 naira")
    .replace(/(\d+(?:\.\d+)?)\s*\/\s*5\b/g, "$1 out of 5")
    .replace(/\s+&\s+/g, " and ")
    .replace(/;\s+/g, ". ");
  // Strip Markdown headings, blockquotes, list markers, bold/italic/strikethrough
  text = text
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/(\*\*|__|~~)/g, "")
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$|[.,!?;:])/g, "$1$2");

  // Clean up empty brackets/parens and excessive whitespace
  text = text
    .replace(/\(\s*\)/g, " ")
    .replace(/\[\s*\]/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/([.,!?;:])\1+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (text && !/[.!?]$/.test(text)) {
    text += ".";
  }
  return text;
}
