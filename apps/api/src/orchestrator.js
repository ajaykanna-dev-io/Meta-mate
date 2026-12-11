import { randomUUID } from "node:crypto";

export const SUPPORTED_INTENTS = [
  "PRODUCT_OVERVIEW",
  "SHOW_PRICING",
  "SHOW_SPECIFICATIONS",
  "SHOW_REVIEWS",
  "SHOW_IMAGES",
  "PRODUCT_COMPARISON",
  "NAVIGATE_TO_SECTION",
  "FILTER_ACTION",
  "GENERAL_PRODUCT_QUESTION",
  "PURCHASE_ACTION",
  "LOGIN_ACTION",
  "HUMAN_HANDOFF",
];

const SECTION_MAP = {
  PRODUCT_OVERVIEW: "overview",
  SHOW_PRICING: "pricing",
  SHOW_SPECIFICATIONS: "specifications",
  SHOW_REVIEWS: "reviews",
  SHOW_IMAGES: "images",
  PRODUCT_COMPARISON: "comparison",
  PURCHASE_ACTION: "checkout",
  LOGIN_ACTION: "login",
  FILTER_ACTION: "filter",
  NAVIGATE_TO_SECTION: "section",
  GENERAL_PRODUCT_QUESTION: "overview",
};

const EXPLICIT_HANDOFF_RE =
  /(?:speak|talk|connect|transfer).{0,35}(?:human|person|sales|representative|teammate)|(?:human|real person).{0,25}(?:please|help)|(?:custom|negotiate|discount|enterprise).{0,25}(?:pric|contract)|(?:complex|custom).{0,25}(?:integration|implementation)/i;

const FOLLOWUP_THIS_RE =
  /\b(explain\s+this|what\s+does\s+this\s+mean|tell\s+me\s+more\s+about\s+this|summarize\s+this|what\s+is\s+shown|what\s+about\s+the\s+negative|what\s+about\s+those|is\s+it\s+worth\s+buying|why\s+is\s+that)\b/i;

function resolveProductFromContext(sharedState = {}, history = []) {
  const extracted = String(sharedState?.last_extracted_content || "");
  const productLines = extracted
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).split("|")[0].trim())
    .filter(Boolean);

  const recentAi = [...(history || [])]
    .reverse()
    .find((h) => h.senderType === "ai" && h.content)?.content || "";

  // Check if the recent AI message mentions one of the extracted products
  const aiLower = recentAi.toLowerCase();
  for (const prod of productLines) {
    const tokens = prod.toLowerCase().split(/\s+/).filter((t) => t.length >= 3).slice(0, 3);
    if (tokens.length >= 2 && tokens.every((t) => aiLower.includes(t))) {
      return prod;
    }
  }
  // Fallback: extract capitalized product name from recent AI message (e.g. "The Redmi A7 Pro 5G is available...")
  const m = recentAi.match(/\b(?:The\s+)?([A-Z][a-zA-Z0-9]+(?:\s+[A-Z0-9][a-zA-Z0-9+-]*){1,4})\b/);
  if (m && !/^(Amazon|MetaMate|Visible|From|Structured|Customer|Please)/i.test(m[1])) {
    return m[1].trim();
  }
  return productLines[0] || "";
}

/**
 * Classify customer intent and decide whether Playwright navigation is required
 * based on the question, conversation history, and current shared browser state.
 */
export function classifyCustomerIntent(question, sharedState = {}, product = null, history = []) {
  const q = String(question || "").trim();
  const qLower = q.toLowerCase();
  const currentSection = String(sharedState?.current_section || "overview").toLowerCase();
  const hasExtracted = Boolean(sharedState?.last_extracted_content && String(sharedState.last_extracted_content).trim().length >= 30);

  if (EXPLICIT_HANDOFF_RE.test(q)) {
    return {
      intent: "HUMAN_HANDOFF",
      targetSection: currentSection,
      needsNavigation: false,
      reason: "Customer requested human assistance or custom commercial terms.",
    };
  }

  let intent = "GENERAL_PRODUCT_QUESTION";
  let targetSection = currentSection;
  let explicitNavVerb = /\b(go\s*to|go\s+into|get\s+into|switch\s+to|head\s+to|jump\s+to|navigate|open|visit|scroll\s+to|show\s+me|click(?:\s+on)?|select|search(?:\s+for)?|find|walk\s*through|explore)\b/i.test(q);

  if (/\b(highest|most\s+expensive|costliest|priciest|top\s+price|maximum\s+price|max\s+price)\b/i.test(q)) {
    intent = "NAVIGATE_TO_SECTION";
    targetSection = "price:highest";
  } else if (
    /\b(lowest\s+pric(?:e|ed|ing)|cheapest|least\s+expensive|minimum\s+price|min\s+price)\b/i.test(q) ||
    (/\b(lowest|budget|affordable)\b/i.test(q) && /\b(pric(?:e|ed|ing)|mobile|phone|product|item|laptop|one)\b/i.test(q))
  ) {
    intent = "NAVIGATE_TO_SECTION";
    targetSection = "price:lowest";
  } else if (/\b(pric(?:e|ing)|cost|how\s+much|plan|plans|subscription|tier|billing|fee)\b/i.test(q)) {
    intent = "SHOW_PRICING";
    targetSection = "pricing";
  } else if (/\b(spec|specs|specification|specifications|technical|dimension|dimensions|processor|cpu|ram|memory|storage|battery|weight|compatibility|requirements|architecture|api)\b/i.test(q)) {
    intent = "SHOW_SPECIFICATIONS";
    targetSection = "specifications";
  } else if (/\b(review|reviews|rating|ratings|testimonial|testimonials|feedback|what\s+do\s+customers\s+say)\b/i.test(q)) {
    intent = "SHOW_REVIEWS";
    targetSection = "reviews";
  } else if (/\b(image|images|photo|photos|picture|pictures|gallery|screenshot|screenshots|look\s+like)\b/i.test(q)) {
    intent = "SHOW_IMAGES";
    targetSection = "images";
  } else if (/\b(compare|comparison|versus|\bvs\b|difference\s+between|alternative)\b/i.test(q)) {
    intent = "PRODUCT_COMPARISON";
    targetSection = "comparison";
  } else if (/\b(log\s*in|sign\s*in|signin|login)\b/i.test(q)) {
    intent = "LOGIN_ACTION";
    targetSection = "login";
  } else if (/\b(filter|sort\s+by|narrow\s+down|select\s+filter|apply\s+filter|stars?\s*(?:&|and)\s*up|under\s+[₹$£€]?\d+)\b/i.test(q)) {
    intent = "FILTER_ACTION";
    const fm = qLower.match(/(?:filter(?:\s+by)?|sort\s+by|select(?:\s+filter)?|apply(?:\s+filter)?)\s+(?:the\s+)?([a-z0-9₹$£€.,\s&-]{2,40}?)(?=\s+(?:filter|on|in|and\s+tell|and\s+explain)\b|[.,?!]|$)/i);
    targetSection = fm ? fm[1].trim().replace(/\s+/g, "_") : "filter";
  } else if (/\b(buy|purchase|checkout|add\s+to\s+cart|order\s+now|get\s+started|sign\s+up|free\s+trial)\b/i.test(q)) {
    intent = "PURCHASE_ACTION";
    targetSection = "checkout";
  } else if (/\b(go\s+back|previous\s+page|back\s+page)\b/i.test(q)) {
    intent = "NAVIGATE_TO_SECTION";
    targetSection = "history:back";
  } else if (/\b(go\s+forward|forward\s+page)\b/i.test(q)) {
    intent = "NAVIGATE_TO_SECTION";
    targetSection = "history:forward";
  } else if (/\b(scroll\s+(?:down|up|to\s+bottom|to\s+top|more|further)|page\s+(?:down|up)|move\s+down)\b/i.test(q)) {
    intent = "NAVIGATE_TO_SECTION";
    if (/\b(up|top)\b/i.test(qLower)) {
      targetSection = /\btop\b/i.test(qLower) ? "scroll:top" : "scroll:up";
    } else if (/\bbottom\b/i.test(qLower)) {
      targetSection = "scroll:bottom";
    } else {
      targetSection = "scroll:down";
    }
  } else if (/\b(home\s*page|home|main\s*page|landing\s*page|start\s*page)\b/i.test(q) && explicitNavVerb) {
    intent = "NAVIGATE_TO_SECTION";
    targetSection = "home";
  } else if (/\b(overview|introduce|what\s+is\s+this|summary|tell\s+me\s+about\s+(?:the\s+|this\s+)?(?:project|product|website|site|page)|explain\s+(?:the\s+|this\s+)?(?:project|product|website|site|page))\b/i.test(q)) {
    intent = "PRODUCT_OVERVIEW";
    targetSection = "overview";
  } else if (
    /\b(?:that\s+(?:particular\s+)?(?:mobile|phone|product|item|one|laptop|device)|open\s+it|click\s+(?:on\s+)?it|go\s+into\s+(?:that|it))\b/i.test(q) &&
    explicitNavVerb
  ) {
    const resolved = resolveProductFromContext(sharedState, history);
    if (resolved) {
      intent = "NAVIGATE_TO_SECTION";
      targetSection = `product:${resolved.toLowerCase().replace(/\s+/g, "_")}`;
    } else {
      intent = "NAVIGATE_TO_SECTION";
      targetSection = currentSection;
    }
  } else if (explicitNavVerb) {
    intent = "NAVIGATE_TO_SECTION";
    const navLabels = (product?.knowledge?.navigation || [])
      .map((n) => String(n?.label || "").trim())
      .filter((l) => l.length >= 3);
    const matchedLabel = navLabels.find((l) => qLower.includes(l.toLowerCase()));
    if (matchedLabel) {
      targetSection = matchedLabel.toLowerCase().replace(/\s+/g, "_");
    } else {
      const m = qLower.match(
        /(?:go\s*to|go\s+into|get\s+into|switch\s+to|head\s+to|jump\s+to|navigate\s+to|open|show\s+me|visit|scroll\s+to|click(?:\s+on)?|select|search(?:\s+for)?|find)\s+(?:the\s+)?(?:(?:mobile\s+number|mobile|phone|product|item|model)\s+(?:of|called|named)\s+)?([a-z0-9-]+(?:\s+[a-z0-9-]+){0,9}?)(?=\s+(?:page|section|tab|on\s+top|at\s+the\s+top|and|then|to|for|with|on|in|about|features?)\b|[.,?!]|$)/,
      );
      const rawTarget = m ? m[1].trim() : "section";
      targetSection = rawTarget.replace(/\s+/g, "_");
      if (
        m &&
        /\b(?:open|click|select|search(?:\s+for)?|find)\b/i.test(qLower) &&
        !/^(?:home|homepage|main|products?|store|shop|deals|cart|account|orders|help|section|page)$/i.test(rawTarget)
      ) {
        targetSection = `product:${targetSection}`;
      }
    }
  } else if (
    /(?:explain|tell\s+me\s+about|details?\s+(?:of|for|about)|features?\s+(?:of|for))\s+(?:the\s+)?([a-z0-9₹$£€().,+\s-]{3,60})/i.test(q)
  ) {
    const pm = q.match(/(?:explain|tell\s+me\s+about|details?\s+(?:of|for|about)|features?\s+(?:of|for))\s+(?:the\s+)?([a-z0-9₹$£€().,+\s-]{3,60}?)(?=\s+(?:features?|details?|specs?|price|reviews?|and\s+explain|and\s+tell|on\s+this|from\s+this)\b|[.,?!]|$)/i);
    const candidateName = pm ? pm[1].trim() : "";
    if (candidateName && !/^(this|that|it|project|website|site|page|items?|products?|all|everything|more)$/i.test(candidateName)) {
      intent = "NAVIGATE_TO_SECTION";
      targetSection = `product:${candidateName.toLowerCase().replace(/\s+/g, "_")}`;
    }
  } else {
    // Check if a navigation label is mentioned directly
    const navLabels = (product?.knowledge?.navigation || [])
      .map((n) => String(n?.label || "").trim())
      .filter((l) => l.length >= 3);
    const matchedLabel = navLabels.find((l) => qLower.includes(l.toLowerCase()));
    if (matchedLabel) {
      intent = "NAVIGATE_TO_SECTION";
      targetSection = matchedLabel.toLowerCase();
    } else if (/\b(warranty|guarantee|refund|return\s+policy|support|shipping|delivery|security|compliance)\b/i.test(q)) {
      const topic = qLower.match(/\b(warranty|guarantee|refund|return\s+policy|support|shipping|delivery|security|compliance)\b/i)?.[1] || "details";
      intent = "GENERAL_PRODUCT_QUESTION";
      targetSection = topic.replace(/\s+/g, "_");
    } else {
      // Extract key topic/category noun from general questions like "what about laptops?" or "can you explain prime?"
      const topicMatch = qLower.match(/(?:what\s+about|how\s+about|explain\s+about|tell\s+me\s+about|show\s+me|find|search(?:\s+for)?)\s+(?:the\s+|a\s+|an\s+)?([a-z0-9][a-z0-9\s-]{2,35}?)(?=[.,?!]|$)/i);
      const rawTopic = topicMatch ? topicMatch[1].trim() : "";
      if (rawTopic && !/^(this|that|it|them|those|anything|everything|more|details?)$/i.test(rawTopic)) {
        intent = "GENERAL_PRODUCT_QUESTION";
        targetSection = rawTopic.replace(/\s+/g, "_");
      }
    }
  }

  // Decide whether Playwright navigation is actually needed
  let needsNavigation = false;
  if (FOLLOWUP_THIS_RE.test(q) && hasExtracted) {
    // Follow-up about the currently visible section ("Can you explain this?", "What about the negative reviews?")
    needsNavigation = false;
  } else if (intent === "GENERAL_PRODUCT_QUESTION") {
    // Only navigate if question asks about a specific topic (e.g., warranty) not already in extracted content
    const topicInContent =
      hasExtracted &&
      targetSection !== currentSection &&
      sharedState.last_extracted_content.toLowerCase().includes(targetSection.replace(/_/g, " "));
    const hasSpecificTopic = targetSection !== currentSection && targetSection !== "overview";
    needsNavigation = Boolean(product?.url && hasSpecificTopic && !topicInContent);
  } else if (
    ["SHOW_PRICING", "SHOW_SPECIFICATIONS", "SHOW_REVIEWS", "SHOW_IMAGES", "PRODUCT_COMPARISON", "NAVIGATE_TO_SECTION", "FILTER_ACTION", "PURCHASE_ACTION", "LOGIN_ACTION", "PRODUCT_OVERVIEW"].includes(intent)
  ) {
    // Do not navigate when the existing page already displays the requested section with extracted content
    const alreadyShowing = !["LOGIN_ACTION", "FILTER_ACTION"].includes(intent) && currentSection === targetSection && hasExtracted && !explicitNavVerb;
    needsNavigation = Boolean(product?.url && !alreadyShowing);
  }

  return {
    intent,
    targetSection: targetSection || SECTION_MAP[intent] || "overview",
    needsNavigation,
    reason: needsNavigation
      ? `Navigate to ${targetSection} for intent ${intent}.`
      : `Use current ${currentSection} context for intent ${intent}.`,
  };
}

/**
 * Build a validated structured ActionPlan for Playwright execution.
 */
export function buildActionPlan({ sessionId, actionId = `ACT-${randomUUID().slice(0, 8)}`, decision, question = "" }) {
  const targetSection = String(decision?.targetSection || "overview");
  let action = "navigate";
  let target = { type: "section", value: targetSection };

  if (targetSection === "history:back") {
    action = "go_back";
    target = { type: "history", value: "back" };
  } else if (targetSection === "history:forward") {
    action = "go_forward";
    target = { type: "history", value: "forward" };
  } else if (targetSection.startsWith("scroll:")) {
    action = "scroll";
    target = { type: "viewport", value: targetSection.split(":")[1] || "down" };
  } else if (decision?.intent === "FILTER_ACTION") {
    action = "select";
    target = { type: "filter", value: targetSection.replace(/_/g, " ") };
  } else if (targetSection.startsWith("product:")) {
    action = "click";
    target = { type: "text", value: targetSection.slice("product:".length).replace(/_/g, " ") };
  } else if (decision?.intent === "LOGIN_ACTION") {
    action = "fill";
    target = { type: "form", value: "login" };
  } else if (!decision?.needsNavigation) {
    action = "inspect_page";
    target = { type: "page", value: targetSection };
  }

  const sensitive = /\b(checkout|place\s+order|pay\s+now|payment|credit\s+card|debit\s+card|delete\s+account|remove\s+account)\b/i.test(
    String(question || ""),
  );

  return {
    sessionId,
    actionId,
    intent: decision?.intent || "NAVIGATE_TO_SECTION",
    action,
    target,
    expectedOutcome: `Section or action '${target.value}' is verified on the page`,
    requiresConfirmation: sensitive,
    confirmed: false,
  };
}

/**
 * Extract ephemeral email/username and password from a customer login command (never persisted).
 */
export function extractLoginCredentials(question) {
  const text = String(question || "");
  const emailMatch = text.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
  const passMatch = text.match(/(?:password|pass|pwd)\s*(?:is|:|=)?\s*["']?([^\s"',;]{4,128})["']?/i);
  if (!emailMatch && !passMatch) return null;
  return {
    username: emailMatch ? emailMatch[1] : "",
    password: passMatch ? passMatch[1] : "",
  };
}

/**
 * Build a standardized Socket.IO event envelope with correlation IDs and timestamps.
 */
export function buildOrchestratorEnvelope({
  conversationId,
  browserSessionId = null,
  requestId = randomUUID(),
  status = "ok",
  ...payload
}) {
  return {
    conversation_id: conversationId,
    browser_session_id: browserSessionId,
    request_id: requestId,
    timestamp: new Date().toISOString(),
    status,
    ...payload,
  };
}
