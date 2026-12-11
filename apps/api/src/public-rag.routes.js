import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { validateChatAnswer } from "./chat.context.js";

const METAMATE_SOURCES = [
  {
    id: "mm-overview",
    kind: "product_page",
    label: "MetaMate Overview",
    url: "https://metamate.app/#overview",
    capturedAt: "2026-12-10T00:00:00Z",
    text: "MetaMate is a product demo agent. Slogan: Your demo's best teammate. MetaMate joins a live video call with a prospect and gives a personalised demo of the product. It shares its screen, logs in to the real product and walks the prospect through it. It is available at any time of day. MetaMate can also bring a person from the team into the same call, such as a business analyst, sales rep, account manager, product manager, or someone from operations, to answer questions that need judgement, go deeper into details, or handle cases the agent cannot.",
  },
  {
    id: "mm-how-it-works",
    kind: "product_page",
    label: "How MetaMate Works & Scheduling",
    url: "https://metamate.app/#how-it-works",
    capturedAt: "2026-12-10T00:00:00Z",
    text: "When a demo is requested, MetaMate can schedule it in one of two ways: it can run the demo on its own (solo), or ask the requester whether a team member should join. If a team member is needed, MetaMate checks calendars, assigns an owner, and books the call. During the call, MetaMate runs the product walkthrough and the team member steps in when needed. Core features include starting a live video call straight away, sharing its screen and navigating the real software rather than slides, logging in securely to the actual product, calendar sync with owner assignment, and interactive conversational demos.",
  },
  {
    id: "mm-stretch-goals",
    kind: "product_page",
    label: "Zero-Setup Demos & Demo Analytics",
    url: "https://metamate.app/#features",
    capturedAt: "2026-12-10T00:00:00Z",
    text: "Zero-setup demos: The user gives MetaMate a product URL and it works out the product by itself by exploring the pages and main workflows without any training video or documents needed. Demo analytics: After each call, MetaMate records what the prospect asked, where they seemed confused, and when a person had to step in. This report is shared with the product team.",
  },
  {
    id: "mm-compare",
    kind: "product_page",
    label: "Comparison & Who It Helps",
    url: "https://metamate.app/#compare",
    capturedAt: "2026-12-10T00:00:00Z",
    text: "Products such as Karumi, Supersonik, Rep, Demu, and Naoma already run AI demos over video calls, but they are designed to replace the person giving the demo. MetaMate is designed to work alongside that person, so the prospect gets a quick demo and can still reach someone who can answer difficult questions about pricing, custom setups, or unusual cases. Prospects get a demo when they want one, sales and account teams only join calls where they are useful, and product teams get regular feedback on what customers ask and where they get stuck.",
  },
];

function localRagFallback(question) {
  const q = question.toLowerCase();
  if (/compar|karumi|supersonik|rep|demu|naoma|differ/i.test(q)) {
    return "Unlike tools such as Karumi, Supersonik, Rep, Demu, and Naoma that aim to replace the human presenter, MetaMate is designed to work alongside your team. Prospects get an instant live demo anytime, and a human teammate (sales rep, business analyst, PM, or operations) can join the same call for pricing, custom setups, or judgment calls.";
  }
  if (/team|human|handoff|calendar|owner|schedule|book/i.test(q)) {
    return "When a demo is requested, MetaMate can run solo or include a team member. If a teammate is needed, MetaMate checks team availability/calendars, assigns an owner, and books the call. During the live call, MetaMate runs the product walkthrough and brings the teammate in seamlessly whenever a question requires human judgment.";
  }
  if (/zero|url|analytic|report|stretch|learn/i.test(q)) {
    return "With zero-setup demos, you simply give MetaMate a product URL and it explores pages and workflows automatically without training videos or docs. After every call, MetaMate generates a Demo Analytics Report recording what the prospect asked, confusion points, and human step-ins for your product team.";
  }
  return "MetaMate ('Your demo's best teammate') is an AI product demo agent that joins live video calls, shares its screen, logs into the real product, and walks prospects through live software—while collaborating with your human team whenever deeper judgment or custom answers are needed.";
}

export function publicRagRoutes({
  agentUrl = process.env.AGENT_BASE_URL || "http://127.0.0.1:8000",
  agentToken = process.env.AGENT_INTERNAL_TOKEN,
  fetchImpl = fetch,
} = {}) {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 60000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { message: "Too many questions. Please wait a moment." },
  });

  router.post("/assistant", limiter, async (req, res) => {
    const rawQuestion =
      typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (!rawQuestion || rawQuestion.length > 1000) {
      return res
        .status(400)
        .json({ message: "Please enter a question under 1,000 characters." });
    }
    const history = Array.isArray(req.body?.history)
      ? req.body.history
          .slice(-4)
          .filter(
            (h) =>
              h &&
              typeof h.question === "string" &&
              typeof h.answer === "string",
          )
          .map((h) => ({
            question: h.question.slice(0, 500),
            answer: h.answer.slice(0, 1000),
          }))
      : [];

    if (!agentToken) {
      return res.json({
        message: localRagFallback(rawQuestion),
        claims: [],
        mode: "fallback",
      });
    }

    try {
      const response = await fetchImpl(`${agentUrl}/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${agentToken}`,
        },
        body: JSON.stringify({
          question: rawQuestion,
          productName: "MetaMate",
          sources: METAMATE_SOURCES,
          history,
          limitations: [],
        }),
        signal: AbortSignal.timeout(25000),
      });
      if (!response.ok) throw new Error("Agent unavailable");
      const validated = validateChatAnswer(
        await response.json(),
        METAMATE_SOURCES,
      );
      if (validated.status === "unsupported" || !validated.message) {
        return res.json({
          message: localRagFallback(rawQuestion),
          claims: [],
          mode: "fallback",
        });
      }
      return res.json({
        message: validated.message,
        claims: validated.claims,
        mode: "rag",
      });
    } catch {
      return res.json({
        message: localRagFallback(rawQuestion),
        claims: [],
        mode: "fallback",
      });
    }
  });

  return router;
}
