export function toSpeechText(rawText) {
  if (typeof rawText !== "string") return "";
  let text = rawText.trim();
  if (!text) return "";

  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/`([^`]*)`/g, "$1");
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label) => {
    const cleanLabel = String(label || "").trim();
    return /^(?:https?:\/\/|www\.)/i.test(cleanLabel) ? " " : cleanLabel;
  });
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(/\(\s*(?:https?:\/\/|www\.)[^)]*\)/gi, " ");
  text = text.replace(/\b(?:https?:\/\/|www\.)[^\s<>()]+/gi, " ");
  text = text.replace(/\s+\|\s+/g, " by ");
  text = text
    .replace(/\bINR\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 rupees")
    .replace(/\bUSD\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 dollars")
    .replace(/\bGBP\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 pounds")
    .replace(/\bEUR\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 euros")
    .replace(/\bNGN\s+(\d[\d,]*(?:\.\d+)?)/gi, "$1 naira")
    .replace(/(\d+(?:\.\d+)?)\s*\/\s*5\b/g, "$1 out of 5")
    .replace(/\s+&\s+/g, " and ")
    .replace(/;\s+/g, ". ");
  text = text
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/(\*\*|__|~~)/g, "")
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$|[.,!?;:])/g, "$1$2");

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
