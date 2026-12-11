import { useState } from "react";
import { API_BASE_URL } from "./services/api";

function BotAvatar({ className = "h-12 w-12" }) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      fill="none"
      aria-hidden="true"
    >
      <rect x="10" y="16" width="44" height="36" rx="14" fill="#1E5F47" />
      <rect x="29" y="6" width="6" height="10" rx="3" fill="#34D399" />
      <circle cx="32" cy="6" r="4" fill="#6EE7B7" />
      <rect x="17" y="24" width="30" height="16" rx="8" fill="#0F172A" />
      <circle cx="25" cy="32" r="3.5" fill="#34D399" />
      <circle cx="39" cy="32" r="3.5" fill="#34D399" />
      <path
        d="M25 45h14"
        stroke="#A7F3D0"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <rect x="4" y="27" width="6" height="14" rx="3" fill="#10B981" />
      <rect x="54" y="27" width="6" height="14" rx="3" fill="#10B981" />
    </svg>
  );
}

const STARTER_QUESTIONS = [
  "What is MetaMate?",
  "How does team handoff work?",
  "How is it different?",
  "Zero-setup & analytics",
];

const CORE_FEATURES = [
  {
    num: "01",
    title: "Start a live video call straight away",
    text: "Prospects launch an interactive video & voice demo anytime—no waiting days for a calendar slot.",
  },
  {
    num: "02",
    title: "Share screen & navigate live",
    text: "MetaMate drives a real isolated browser, clicks through pages, and verifies every workflow.",
  },
  {
    num: "03",
    title: "Walk through real software",
    text: "Demonstrate the actual live product instead of static slide decks or pre-recorded videos.",
  },
  {
    num: "04",
    title: "Log in securely to the product",
    text: "Server-side demo credentials let MetaMate sign in safely without exposing secrets to the browser.",
  },
  {
    num: "05",
    title: "Check calendars & assign an owner",
    text: "When a human is needed, MetaMate checks availability, assigns the right role, and books the call.",
  },
  {
    num: "06",
    title: "Interactive conversational demos",
    text: "Prospects ask questions by voice or text mid-walkthrough and get grounded, cited answers.",
  },
];

export default function LandingPage({ onEnterAuth }) {
  const [chatOpen, setChatOpen] = useState(false);
  const [messages, setMessages] = useState([
    {
      role: "assistant",
      content:
        "Hi! I’m the MetaMate guide bot. Ask me anything about how MetaMate runs live demos, brings in teammates, or generates product analytics.",
    },
  ]);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);

  async function askRag(rawText) {
    const q = (rawText ?? question).trim();
    if (!q || asking) return;
    setQuestion("");
    const nextHistory = messages
      .filter((m) => m.role === "user")
      .slice(-3)
      .map((m, i) => ({
        question: m.content,
        answer: messages[i * 2 + 1]?.content || "",
      }));
    setMessages((prev) => [...prev, { role: "user", content: q }]);
    setAsking(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/public/assistant`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, history: nextHistory }),
      });
      const data = await res.json();
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content:
            data.message ||
            "MetaMate is your AI product demo teammate—ready to walk prospects through live software and bring in your team when needed.",
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content:
            "I couldn’t reach the assistant right now, but you can sign in to explore MetaMate’s live customer and team portals.",
        },
      ]);
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_20%_15%,#1b3e29_0%,#0e2216_50%,#08140d_100%)] text-[#e8f3ec]">
      {/* Sticky Top Navbar */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0d2015]/85 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-[1680px] items-center justify-between gap-4 px-6 py-3.5 lg:px-12">
          <a href="#top" className="brand">
            <span className="brand-mark">m</span>MetaMate
            <span className="beta">BETA</span>
          </a>
          <nav
            aria-label="Landing navigation"
            className="hidden items-center gap-7 text-sm text-[#9cb9a7] md:flex"
          >
            {[
              ["#overview", "Overview"],
              ["#how-it-works", "How it works"],
              ["#features", "Features"],
              ["#compare", "Compare"],
              ["#demo-plan", "Demo plan"],
            ].map(([href, label]) => (
              <a
                key={href}
                href={href}
                className="relative py-1 transition-colors duration-200 hover:text-white after:absolute after:bottom-0 after:left-0 after:h-[2px] after:w-0 after:rounded-full after:bg-gradient-to-r after:from-[#d8f25a] after:to-[#34d399] after:transition-all after:duration-300 hover:after:w-full"
              >
                {label}
              </a>
            ))}
          </nav>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onEnterAuth("customer", "login")}
              className="rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-[#e8f3ec] hover:border-[#d8f25a] hover:text-[#d8f25a]"
            >
              Customer login
            </button>
            <button
              type="button"
              onClick={() => onEnterAuth("team", "login")}
              className="rounded-full border border-[#d8f25a]/40 bg-[#d8f25a]/10 px-4 py-2 text-xs font-medium text-[#d8f25a] hover:bg-[#d8f25a]/20"
            >
              Team login
            </button>
            <button
              type="button"
              onClick={() => onEnterAuth("customer", "register")}
              className="rounded-full bg-[#d8f25a] px-4 py-2 text-xs font-semibold text-[#0e2216] hover:bg-[#c5e242]"
            >
              Get started
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section
        id="top"
        className="mx-auto grid w-full max-w-[1680px] items-center gap-12 px-6 py-14 lg:grid-cols-[1.15fr_0.85fr] lg:px-12"
      >
        <div>
          <span className="inline-flex items-center gap-2 rounded-full border border-[#d8f25a]/30 bg-[#d8f25a]/10 px-3.5 py-1 text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
            Your demo’s best teammate
          </span>
          <h1 className="mt-4 font-serif text-4xl font-bold tracking-tight text-white! sm:text-5xl">
            Live AI product demos, with your team{" "}
            <span className="bg-gradient-to-r from-[#d8f25a] to-[#6ee7b7] bg-clip-text text-transparent">
              right beside you.
            </span>
          </h1>
          <p className="mt-5 text-base leading-relaxed text-[#9cb9a7]">
            MetaMate joins a live video call with a prospect, shares its screen,
            logs in to the real product, and walks them through it 24/7. When a
            question needs judgment, pricing clarity, or custom setup, MetaMate
            brings your teammate straight into the same call.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => onEnterAuth("customer", "login")}
              className="rounded-full bg-[#d8f25a] px-6 py-3.5 text-sm font-semibold text-[#0e2216] shadow-lg hover:bg-[#c5e242]"
            >
              Try a live customer demo →
            </button>
            <button
              type="button"
              onClick={() => onEnterAuth("team", "login")}
              className="rounded-full border border-white/15 bg-white/5 px-6 py-3.5 text-sm font-semibold text-white hover:border-[#d8f25a]"
            >
              Open team workspace
            </button>
          </div>
        </div>

        {/* Bot & Teammate Collaboration Card */}
        <div className="rounded-3xl bg-gradient-to-br from-[#d8f25a]/35 via-emerald-400/20 to-white/10 p-[1px] shadow-2xl transition-all duration-300 hover:from-[#d8f25a]/70 hover:via-emerald-400/50 hover:to-[#d8f25a]/50 hover:shadow-[0_12px_36px_rgba(216,242,90,0.14)]">
        <div className="rounded-[23px] bg-[#13291c]/95 p-6 backdrop-blur">
          <div className="flex items-center justify-between border-b border-white/10 pb-4">
            <div className="flex items-center gap-3">
              <BotAvatar className="h-12 w-12" />
              <div>
                <strong className="block text-sm text-white">
                  MetaMate Demo Bot
                </strong>
                <span className="text-xs text-[#9cb9a7]">
                  Live screen share · Browser verified
                </span>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-1 text-xs font-medium text-white">
              Live <span className="h-2 w-2 rounded-full bg-red-500" />
            </span>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-white/10 bg-[#0b1a11] p-4 text-white">
              <BotAvatar className="h-10 w-10" />
              <p className="mt-2 text-xs font-semibold">AI Product Guide</p>
              <p className="mt-1 text-[11px] text-[#9cb9a7]">
                Walks through real URLs &amp; answers grounded questions.
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#1a3826] p-4 text-white">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#d8f25a] text-sm font-bold text-[#0e2216]">
                SA
              </div>
              <p className="mt-2 text-xs font-semibold">Team Specialist</p>
              <p className="mt-1 text-[11px] text-[#b7d3c2]">
                Sales, BA, PM, or Ops steps into the same call when needed.
              </p>
            </div>
          </div>
          <div className="mt-4 rounded-2xl border border-white/10 bg-[#2b4d36]/70 p-3.5 text-xs text-[#e8f3ec]">
            “Can we get custom pricing for 500 seats?” →{" "}
            <strong className="text-[#d8f25a]">
              MetaMate pauses &amp; brings in Sales Rep automatically.
            </strong>
          </div>
        </div>
        </div>
      </section>

      {/* Problem & Overview */}
      <section id="overview" className="mx-auto w-full max-w-[1680px] px-6 py-8 lg:px-12">
        <div className="grid gap-6 md:grid-cols-2">
          <div className="rounded-3xl bg-gradient-to-br from-white/15 via-emerald-500/20 to-white/5 p-[1px] transition-all duration-300 hover:-translate-y-0.5 hover:from-[#d8f25a]/55 hover:via-emerald-400/40 hover:to-[#d8f25a]/40 hover:shadow-[0_12px_30px_rgba(216,242,90,0.1)]">
          <article className="h-full rounded-[23px] bg-[#13291c]/95 p-7">
            <span className="text-xs font-semibold uppercase tracking-widest text-amber-300">
              The Problem
            </span>
            <h2 className="mt-2 font-serif text-2xl font-semibold text-white">
              Waiting kills momentum. Solo bots hit a wall.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#9cb9a7]">
              Prospects usually have to book a demo and wait days for someone to
              be available. AI-only demo agents solve the waiting problem, but
              they work alone—so harder questions about pricing, custom setups,
              or unusual cases still wait for a follow-up, and demo feedback
              rarely reaches the product team.
            </p>
          </article>
          </div>
          <div className="rounded-3xl bg-gradient-to-br from-[#d8f25a]/40 via-emerald-400/25 to-white/10 p-[1px] transition-all duration-300 hover:-translate-y-0.5 hover:from-[#d8f25a]/80 hover:via-emerald-400/50 hover:to-[#d8f25a]/60 hover:shadow-[0_12px_30px_rgba(216,242,90,0.14)]">
          <article className="h-full rounded-[23px] bg-[#1b3a27]/95 p-7 text-white">
            <span className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
              The MetaMate Way
            </span>
            <h2 className="mt-2 font-serif text-2xl font-semibold text-white!">
              Instant AI walkthroughs + human judgment on demand.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#c6dfd0]">
              MetaMate runs the live product walkthrough right away and invites
              a business analyst, sales rep, account manager, product manager,
              or operations lead into the exact same call whenever their
              expertise matters.
            </p>
          </article>
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="mx-auto w-full max-w-[1680px] px-6 py-10 lg:px-12">
        <div className="mb-8">
          <span className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
            How It Works
          </span>
          <h2 className="mt-2 font-serif text-3xl font-bold text-white">
            Two ways to schedule. One seamless live call.
          </h2>
        </div>
        <div className="grid gap-5 md:grid-cols-3">
          <article className="rounded-3xl border border-white/10 bg-[#13291c]/80 p-6 shadow-lg">
            <span className="inline-block rounded-full bg-[#d8f25a]/15 px-3 py-1 text-xs font-semibold text-[#d8f25a]">
              Mode 01 · Solo AI
            </span>
            <h3 className="mt-3 text-lg font-semibold text-white">
              Start an AI demo straight away
            </h3>
            <p className="mt-2 text-sm text-[#9cb9a7]">
              Prospects jump into a live call immediately. MetaMate navigates
              the live software, shares its screen, and answers questions from
              verified product knowledge.
            </p>
          </article>
          <article className="rounded-3xl border border-white/10 bg-[#13291c]/80 p-6 shadow-lg">
            <span className="inline-block rounded-full bg-[#d8f25a]/15 px-3 py-1 text-xs font-semibold text-[#d8f25a]">
              Mode 02 · Assisted
            </span>
            <h3 className="mt-3 text-lg font-semibold text-white">
              Check calendars &amp; assign an owner
            </h3>
            <p className="mt-2 text-sm text-[#9cb9a7]">
              If a team member is requested, MetaMate checks team availability,
              assigns an owner from the right department, and books the shared
              call.
            </p>
          </article>
          <article className="rounded-3xl border border-white/10 bg-[#13291c]/80 p-6 shadow-lg">
            <span className="inline-block rounded-full bg-amber-400/15 px-3 py-1 text-xs font-semibold text-amber-300">
              Live Handoff
            </span>
            <h3 className="mt-3 text-lg font-semibold text-white">
              Human steps in without losing context
            </h3>
            <p className="mt-2 text-sm text-[#9cb9a7]">
              When a complex or pricing question arises, MetaMate pauses, briefs
              the teammate with conversation history &amp; browser state, and
              lets them step right in.
            </p>
          </article>
        </div>
      </section>

      {/* Features & Stretch Goals */}
      <section id="features" className="mx-auto w-full max-w-[1680px] px-6 py-10 lg:px-12">
        <div className="mb-8">
          <span className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
            Capabilities
          </span>
          <h2 className="mt-2 font-serif text-3xl font-bold text-white">
            Built for real software demos &amp; product teams
          </h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CORE_FEATURES.map((f) => (
            <div
              key={f.num}
              className="rounded-3xl bg-gradient-to-br from-white/15 via-emerald-500/15 to-white/5 p-[1px] transition-all duration-300 hover:-translate-y-0.5 hover:from-[#d8f25a]/60 hover:via-emerald-400/40 hover:to-[#d8f25a]/40 hover:shadow-[0_10px_28px_rgba(216,242,90,0.1)]"
            >
              <article className="h-full rounded-[23px] bg-[#13291c]/95 p-6">
                <span className="text-xs font-bold text-[#d8f25a]">{f.num}</span>
                <h3 className="mt-2 text-base font-semibold text-white">
                  {f.title}
                </h3>
                <p className="mt-2 text-sm text-[#9cb9a7]">{f.text}</p>
              </article>
            </div>
          ))}
        </div>
        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <article className="rounded-3xl border border-[#d8f25a]/30 bg-[#1a3a27]/85 p-6">
            <span className="rounded-full bg-[#d8f25a] px-3 py-1 text-[11px] font-semibold text-[#0e2216]">
              ZERO-SETUP DEMOS
            </span>
            <h3 className="mt-3 text-lg font-semibold text-white">
              Give MetaMate a URL—no training videos needed
            </h3>
            <p className="mt-2 text-sm text-[#b7d3c2]">
              Paste your product URL and MetaMate explores pages, headings, and
              main workflows by itself to prepare a live, grounded walkthrough.
            </p>
          </article>
          <article className="rounded-3xl border border-[#d8f25a]/30 bg-[#1a3a27]/85 p-6">
            <span className="rounded-full bg-[#d8f25a] px-3 py-1 text-[11px] font-semibold text-[#0e2216]">
              DEMO ANALYTICS
            </span>
            <h3 className="mt-3 text-lg font-semibold text-white">
              Every question &amp; confusion point shared with Product
            </h3>
            <p className="mt-2 text-sm text-[#b7d3c2]">
              After each call, MetaMate records what the prospect asked, where
              they got stuck, and when a person stepped in—feeding insights back
              to the product team.
            </p>
          </article>
        </div>
      </section>

      {/* Compare & Who It Helps */}
      <section id="compare" className="mx-auto w-full max-w-[1680px] px-6 py-10 lg:px-12">
        <div className="grid gap-6 lg:grid-cols-2">
          <article className="rounded-3xl border border-white/10 bg-[#13291c]/80 p-7 shadow-lg">
            <span className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
              How It Compares
            </span>
            <h2 className="mt-2 font-serif text-2xl font-semibold text-white">
              Designed to team up, not replace
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#9cb9a7]">
              Tools like Karumi, Supersonik, Rep, Demu, and Naoma run AI demos
              to replace the human presenter. MetaMate works alongside your team
              so prospects get an instant walkthrough while still reaching a real
              person for nuanced questions.
            </p>
          </article>
          <article className="rounded-3xl border border-white/10 bg-[#13291c]/80 p-7 shadow-lg">
            <span className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
              Who It Helps
            </span>
            <ul className="mt-3 space-y-2.5 text-sm text-[#b7d3c2]">
              <li>
                <strong className="text-white">Prospects:</strong> Get an
                interactive live demo the moment they want one.
              </li>
              <li>
                <strong className="text-white">Sales &amp; Account Teams:</strong>{" "}
                Join only the calls and moments where human expertise matters.
              </li>
              <li>
                <strong className="text-white">Product Teams:</strong> Receive
                regular analytics on what customers ask and where they get
                confused.
              </li>
            </ul>
          </article>
        </div>
      </section>

      {/* Demo Plan */}
      <section id="demo-plan" className="mx-auto w-full max-w-[1680px] px-6 pb-24 pt-6 lg:px-12">
        <div className="rounded-3xl border border-white/10 bg-[#13291c]/80 p-7 shadow-lg">
          <span className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
            End-to-End Flow
          </span>
          <h2 className="mt-2 font-serif text-2xl font-semibold text-white">
            Four steps from URL to analytics
          </h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              "1. Give MetaMate a product URL and let it learn the product.",
              "2. Start a live call and have MetaMate demo the product & answer questions.",
              "3. Ask a question it should not answer alone and bring a team member in.",
              "4. End the call and inspect the Demo Analytics Report.",
            ].map((step) => (
              <div
                key={step}
                className="rounded-2xl border border-white/10 bg-[#0d1f14] p-4 text-sm font-medium text-[#d0e5d7]"
              >
                {step}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Bottom-Right Corner RAG Chatbot */}
      <div className="fixed bottom-5 right-5 z-50">
        {chatOpen ? (
          <section
            aria-label="MetaMate RAG Assistant"
            className="flex h-[460px] w-[360px] max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#0f2317] shadow-2xl"
          >
            <header className="flex items-center justify-between border-b border-white/10 bg-[#0b1910] px-4 py-3 text-white">
              <div className="flex items-center gap-2.5">
                <BotAvatar className="h-8 w-8" />
                <div>
                  <strong className="block text-xs font-semibold">
                    MetaMate Assistant
                  </strong>
                  <span className="text-[10px] text-[#d8f25a]">
                    RAG Q&amp;A · Ask about MetaMate
                  </span>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close assistant"
                onClick={() => setChatOpen(false)}
                className="rounded-full border border-white/20 px-2.5 py-1 text-xs text-[#d0e5d7] hover:border-[#d8f25a] hover:text-[#d8f25a]"
              >
                Close
              </button>
            </header>

            {messages.length === 1 && (
              <div className="flex flex-wrap gap-1.5 border-b border-white/10 bg-[#13291c] px-3 py-2">
                {STARTER_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={asking}
                    onClick={() => askRag(q)}
                    className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-left text-[10px] text-[#d0e5d7] hover:border-[#d8f25a] hover:text-[#d8f25a]"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 space-y-2.5 overflow-y-auto p-3 text-xs">
              {messages.map((msg, idx) => (
                <div
                  key={idx}
                  className={`rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                    msg.role === "user"
                      ? "ml-8 bg-[#09140d] text-[#f1f8f3] border border-white/10"
                      : "mr-6 bg-[#2b4d36] text-white"
                  }`}
                >
                  {msg.content}
                </div>
              ))}
              {asking && (
                <p className="text-[11px] text-[#9cb9a7]">
                  Thinking from MetaMate docs…
                </p>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                askRag();
              }}
              className="flex items-center gap-2 border-t border-white/10 p-2.5"
            >
              <input
                type="text"
                aria-label="Ask MetaMate assistant"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Type your message…"
                maxLength={1000}
                className="mt-0! min-w-0 flex-1 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs text-white"
              />
              <button
                type="submit"
                disabled={asking || !question.trim()}
                className="shrink-0 rounded-full bg-[#d8f25a] px-4 py-2 text-xs font-semibold text-[#0e2216] disabled:opacity-50"
              >
                Ask
              </button>
            </form>
          </section>
        ) : (
          <button
            type="button"
            onClick={() => setChatOpen(true)}
            className="flex items-center gap-2.5 rounded-full border border-[#d8f25a]/40 bg-[#0f2317]/95 py-2 pl-2 pr-4 shadow-xl transition hover:border-[#d8f25a]"
          >
            <BotAvatar className="h-9 w-9" />
            <span className="text-left">
              <strong className="block text-xs font-semibold text-white">
                Ask MetaMate
              </strong>
              <span className="block text-[10px] text-[#d8f25a]">
                RAG Chatbot
              </span>
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
