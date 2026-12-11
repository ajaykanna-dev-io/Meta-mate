import { useEffect, useState } from "react";
import { request } from "../services/api";
import CallPanel from "./CallPanel";

const DEPARTMENTS = [
  { value: "sales", label: "Sales / Account Manager" },
  { value: "product", label: "Product Manager" },
  { value: "customer_support", label: "Business Analyst / Support" },
  { value: "operations", label: "Operations" },
  { value: "human_resources", label: "People / HR" },
];

export default function CustomerPortal({ user, tab = "dashboard" }) {
  const [agents, setAgents] = useState([]),
    [bookings, setBookings] = useState([]),
    [dashboard, setDashboard] = useState(null),
    [activeCall, setActiveCall] = useState(null),
    [inCall, setInCall] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false);

  // Scheduling modal / drawer state for "Include a team member"
  const [bookingAgent, setBookingAgent] = useState(null),
    [availability, setAvailability] = useState(null),
    [department, setDepartment] = useState("sales"),
    [scheduledFor, setScheduledFor] = useState("now"),
    [company, setCompany] = useState(""),
    [goal, setGoal] = useState("");

  async function loadAll() {
    const [catalog, call, booked, dash] = await Promise.all([
      request("/catalog/agents"),
      request("/calls/active"),
      request("/bookings").catch(() => ({ bookings: [] })),
      request("/customer/dashboard"),
    ]);
    setAgents(catalog.agents);
    setActiveCall(call.conversation);
    setBookings(booked.bookings || []);
    setDashboard(dash);
  }

  async function rateSatisfaction(conversationId, satisfied) {
    setBusy(true);
    setError("");
    try {
      await request(`/calls/${conversationId}/satisfaction`, {
        method: "POST",
        body: JSON.stringify({ satisfied }),
      });
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let live = true;
    loadAll()
      .catch((err) => {
        if (live) setError(err.message);
      })
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, []);

  async function openScheduler(agent) {
    setBookingAgent(agent);
    setDepartment(agent.support_department || "sales");
    setScheduledFor("now");
    setError("");
    setNotice("");
    try {
      const avail = await request(
        `/catalog/agents/${agent.id}/availability?department=${encodeURIComponent(agent.support_department || "sales")}`,
      );
      setAvailability(avail);
    } catch (err) {
      setError(err.message);
    }
  }

  async function changeDepartment(nextDept) {
    setDepartment(nextDept);
    if (!bookingAgent) return;
    try {
      const avail = await request(
        `/catalog/agents/${bookingAgent.id}/availability?department=${encodeURIComponent(nextDept)}`,
      );
      setAvailability(avail);
    } catch (err) {
      setError(err.message);
    }
  }

  async function start(agent, options = {}) {
    setBusy(true);
    setError("");
    const key = `metamate:call-request:${user.id}:${agent.id}`;
    let clientRequestId = sessionStorage.getItem(key);
    if (!clientRequestId) {
      clientRequestId = crypto.randomUUID();
      sessionStorage.setItem(key, clientRequestId);
    }
    try {
      const result = await request("/calls/start", {
        method: "POST",
        body: JSON.stringify({
          agentId: agent.id,
          clientRequestId,
          bookingId: options.bookingId,
          company: options.company || "",
          goal: options.goal || "",
        }),
      });
      if (result.conversation.endedAt) {
        sessionStorage.removeItem(key);
        setError(
          "The previous call ended. Click Start call to begin a new conversation.",
        );
        return;
      }
      setActiveCall(result.conversation);
      setInCall(true);
      setBookingAgent(null);
      sessionStorage.removeItem(key);
    } catch (err) {
      setError(err.message);
      const call = await request("/calls/active").catch(() => ({}));
      if (call.conversation) {
        setActiveCall(call.conversation);
        setInCall(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitBooking(event) {
    event.preventDefault();
    if (!bookingAgent) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const startNow = scheduledFor === "now";
      const slotIso = startNow ? new Date().toISOString() : scheduledFor;
      const { booking } = await request("/bookings", {
        method: "POST",
        body: JSON.stringify({
          agentId: bookingAgent.id,
          mode: "assisted",
          department,
          scheduledFor: slotIso,
          company,
          goal,
        }),
      });
      if (startNow) {
        await start(bookingAgent, {
          bookingId: booking.id,
          company,
          goal,
        });
      } else {
        setNotice(
          `Demo scheduled for ${new Date(booking.scheduled_for).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}${booking.assigned_owner_name ? ` with ${booking.assigned_owner_name}` : ""}.`,
        );
        setBookingAgent(null);
        await loadAll();
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (inCall && activeCall)
    return (
      <CallPanel
        key={activeCall.id}
        initial={activeCall}
        user={user}
        onClose={() => {
          setInCall(false);
          loadAll().catch(() => {});
        }}
      />
    );

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
            Customer dashboard &amp; portal
          </p>
          <h1 className="mt-1 font-serif text-3xl font-semibold text-white!">
            Hello, {user.name}!
          </h1>
          <p className="mt-1 text-sm text-[#9cb9a7]">
            Track your attended demos, satisfaction, product URL history, or
            start a new live call.
          </p>
        </div>
        {activeCall && (
          <button
            className="rounded-full bg-[#d8f25a] px-5 py-3 text-sm font-semibold text-[#0e2216] shadow-lg hover:bg-[#c5e242]"
            onClick={() => setInCall(true)}
          >
            Resume active live call →
          </button>
        )}
      </div>
      {error && (
        <p className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-4 text-sm text-amber-200" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-2xl border border-[#d8f25a]/30 bg-[#d8f25a]/10 p-4 text-sm text-[#e8f3ec]" role="status">
          {notice}
        </p>
      )}
      {activeCall && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-[#d8f25a]/30 bg-[#1a3a27]/80 p-4 text-sm">
          <div>
            <strong className="text-white">
              You have an active live call with {activeCall.agent?.name}
            </strong>
            <p className="text-xs text-[#b7d3c2]">
              {activeCall.product?.name} · {activeCall.status.replaceAll("_", " ")}
            </p>
          </div>
          <button
            className="rounded-full bg-[#d8f25a] px-4 py-2 text-xs font-semibold text-[#0e2216]"
            onClick={() => setInCall(true)}
          >
            Enter live call
          </button>
        </div>
      )}

      {tab === "dashboard" && dashboard && (
        <section className="space-y-4" aria-label="Customer dashboard">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              {
                label: "Calls attended",
                value: dashboard.stats?.attendedCalls ?? 0,
                detail: "Total demo calls you joined",
              },
              {
                label: "Satisfied calls",
                value: dashboard.stats?.satisfiedCalls ?? 0,
                detail: "Calls marked satisfied or resolved",
              },
              {
                label: "Products explored",
                value: dashboard.stats?.productsExplored ?? 0,
                detail: "Unique product URLs visited",
              },
              {
                label: "Active calls",
                value: dashboard.stats?.activeCalls ?? 0,
                detail: "Currently in progress",
              },
            ].map((card) => (
              <article
                key={card.label}
                className="rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg"
              >
                <p className="text-xs text-[#9cb9a7]">{card.label}</p>
                <p
                  className="mt-2 font-serif text-3xl font-semibold text-[#d8f25a]"
                  data-testid={`customer-${card.label}`}
                >
                  {card.value}
                </p>
                <p className="mt-1 text-xs text-[#7ca089]">{card.detail}</p>
              </article>
            ))}
          </div>
        </section>
      )}

      {tab === "history" && dashboard && (
        <section className="rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  Session history by product URL
                </h2>
                <p className="text-xs text-[#9cb9a7]">
                  Your recorded demo calls, conversation history, and
                  satisfaction status grouped by product URL.
                </p>
              </div>
              <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-[#d0e5d7]">
                {dashboard.historyByProduct?.length || 0} product(s)
              </span>
            </div>

            {dashboard.historyByProduct?.length ? (
              <div className="mt-4 space-y-4">
                {dashboard.historyByProduct.map((group) => (
                  <article
                    key={group.productUrl}
                    className="rounded-2xl border border-white/10 bg-[#0d1f14]/80 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                      <div>
                        <h3 className="font-semibold text-white">
                          {group.productName}
                        </h3>
                        <a
                          href={group.productUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-medium text-[#d8f25a] underline"
                        >
                          {group.productUrl} ↗
                        </a>
                      </div>
                      <div className="flex gap-2 text-xs">
                        <span className="rounded-full bg-white/10 px-2.5 py-1 text-[#d0e5d7]">
                          {group.totalCalls} call(s)
                        </span>
                        <span className="rounded-full bg-[#d8f25a]/15 px-2.5 py-1 text-[#d8f25a]">
                          {group.satisfiedCalls} satisfied
                        </span>
                      </div>
                    </div>

                    <div className="mt-3 space-y-3">
                      {group.sessions.map((session) => (
                        <div
                          key={session.id}
                          className="rounded-2xl border border-white/10 bg-[#152d1f] p-3.5 text-sm"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <strong className="text-white">{session.agentName}</strong>
                              <span className="ml-2 text-xs text-[#9cb9a7]">
                                {new Date(session.createdAt).toLocaleString([], {
                                  dateStyle: "medium",
                                  timeStyle: "short",
                                })}
                                {session.durationSeconds != null
                                  ? ` · ${session.durationSeconds}s`
                                  : ""}
                                {session.teammates?.length
                                  ? ` · With ${session.teammates.join(", ")}`
                                  : " · MetaMate solo"}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                  session.satisfied
                                    ? "bg-[#d8f25a] text-[#0e2216]"
                                    : session.customerSatisfied === false
                                      ? "bg-amber-400/20 text-amber-200"
                                      : "bg-white/10 text-[#d0e5d7]"
                                }`}
                              >
                                {session.satisfied
                                  ? "Satisfied"
                                  : session.customerSatisfied === false
                                    ? "Needs follow-up"
                                    : session.endedAt
                                      ? "Ended"
                                      : "In progress"}
                              </span>
                              {session.endedAt && (
                                <>
                                  <button
                                    type="button"
                                    className="rounded-full border border-[#d8f25a]/50 px-2.5 py-0.5 text-xs text-[#d8f25a] hover:bg-[#d8f25a]/15"
                                    disabled={busy}
                                    onClick={() =>
                                      rateSatisfaction(session.id, true)
                                    }
                                  >
                                    Satisfied
                                  </button>
                                  <button
                                    type="button"
                                    className="rounded-full border border-white/20 px-2.5 py-0.5 text-xs text-[#b7d3c2] hover:bg-white/10"
                                    disabled={busy}
                                    onClick={() =>
                                      rateSatisfaction(session.id, false)
                                    }
                                  >
                                    Not satisfied
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {session.analyticsSummary && (
                            <p className="mt-1.5 text-xs text-[#9cb9a7]">
                              {session.analyticsSummary}
                            </p>
                          )}

                          <details className="mt-2 text-xs">
                            <summary className="cursor-pointer font-medium text-[#d8f25a]">
                              View stored session history (
                              {session.messages?.length || 0} messages)
                            </summary>
                            <div className="mt-2 max-h-52 space-y-1.5 overflow-y-auto rounded-xl border border-white/10 bg-[#0b1810] p-3 text-[#d0e5d7]">
                              {session.messages?.length ? (
                                session.messages.map((msg) => (
                                  <div key={msg.id}>
                                    <strong className="uppercase text-[#d8f25a]">
                                      {msg.senderType === "ai" ? "Sparky" : msg.senderType}:
                                    </strong>{" "}
                                    <span>{msg.content}</span>
                                  </div>
                                ))
                              ) : (
                                <p className="text-[#7ca089]">
                                  No messages recorded in this session.
                                </p>
                              )}
                            </div>
                          </details>
                        </div>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="mt-4 rounded-2xl border border-white/10 bg-[#0d1f14] p-6 text-center text-sm text-[#9cb9a7]">
                You have not attended any product demos yet. Start a call below
                to build your history.
              </p>
            )}
        </section>
      )}

      {tab === "dashboard" && bookings.length > 0 && (
        <section className="rounded-3xl border border-[#d8f25a]/25 bg-[#13291c]/85 p-5 shadow-lg">
          <h2 className="text-lg font-semibold text-white">
            Your scheduled &amp; active demos
          </h2>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {bookings.map((booking) => (
              <article
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#0d1f14] p-4"
                key={booking.id}
              >
                <div>
                  <strong className="block text-white">{booking.product_name}</strong>
                  <p className="text-xs text-[#9cb9a7]">
                    {booking.assigned_owner_name
                      ? `Assigned teammate: ${booking.assigned_owner_name}`
                      : "MetaMate solo"}{" "}
                    ·{" "}
                    {new Date(booking.scheduled_for).toLocaleString([], {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </p>
                  {booking.goal && (
                    <p className="mt-1 text-xs text-[#b7d3c2]">{booking.goal}</p>
                  )}
                </div>
                <button
                  className="rounded-full bg-[#d8f25a] px-4 py-2 text-xs font-semibold text-[#0e2216]"
                  disabled={busy}
                  onClick={() => {
                    if (booking.conversation_id) {
                      request(`/calls/${booking.conversation_id}`)
                        .then((d) => {
                          setActiveCall(d.conversation);
                          setInCall(true);
                        })
                        .catch((err) => setError(err.message));
                    } else {
                      start(
                        { id: booking.ai_agent_id },
                        {
                          bookingId: booking.id,
                          company: booking.company,
                          goal: booking.goal,
                        },
                      );
                    }
                  }}
                >
                  {booking.conversation_id ? "Rejoin call" : "Start booked demo"}
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      {tab === "dashboard" && bookingAgent && (
        <form
          onSubmit={submitBooking}
          className="space-y-4 rounded-3xl border border-[#d8f25a]/30 bg-[#13291c]/95 p-6 text-white shadow-xl"
          aria-label="Schedule demo with a team member"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <span className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
                MetaMate + Team Member
              </span>
              <h2 className="mt-1 text-xl font-semibold text-white">
                Include a teammate for {bookingAgent.name}
              </h2>
              <p className="text-sm text-[#9cb9a7]">
                MetaMate checks team calendars, assigns an owner, and runs the
                live product walkthrough alongside them.
              </p>
            </div>
            <button
              type="button"
              className="text-sm text-[#d8f25a] underline"
              onClick={() => setBookingAgent(null)}
            >
              Cancel
            </button>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="block text-sm">
              Who should join?
              <select
                className="mt-1 w-full rounded-lg border p-2"
                value={department}
                onChange={(e) => changeDepartment(e.target.value)}
              >
                {DEPARTMENTS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              When would you like to meet?
              <select
                className="mt-1 w-full rounded-lg border p-2"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
              >
                <option value="now">
                  Right now ·{" "}
                  {availability?.liveAvailable
                    ? `${availability.recommendedOwner?.name || "Teammate"} is online`
                    : "Start with MetaMate now & notify owner"}
                </option>
                {availability?.slots?.map((slot) => (
                  <option
                    key={slot.iso}
                    value={slot.iso}
                    disabled={!slot.available}
                  >
                    {slot.dayLabel} at {slot.label}
                    {slot.ownerName ? ` (${slot.ownerName})` : " (Unavailable)"}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {availability?.recommendedOwner && (
            <p className="rounded-xl border border-white/10 bg-[#0d1f14] p-3 text-xs text-[#d0e5d7]">
              Assigned owner:{" "}
              <strong className="text-[#d8f25a]">{availability.recommendedOwner.name}</strong> (
              {availability.recommendedOwner.department.replaceAll("_", " ")} ·{" "}
              {availability.recommendedOwner.onlineStatus})
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <label className="block text-sm">
              Company <span className="text-slate-400">(optional)</span>
              <input
                className="mt-1 w-full rounded-lg border p-2"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="Acme Corp"
                maxLength={200}
              />
            </label>
            <label className="block text-sm">
              What would you like to explore?
              <input
                className="mt-1 w-full rounded-lg border p-2"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Pricing, integrations, or workflow walkthrough"
                maxLength={2000}
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              className="rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-medium text-white"
              disabled={busy}
            >
              {busy
                ? "Booking…"
                : scheduledFor === "now"
                  ? "Assign owner & start live call"
                  : "Confirm calendar booking"}
            </button>
          </div>
        </form>
      )}

      {tab === "dashboard" && (
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {agents.map((agent) => (
          <article
            className="rounded-3xl border border-white/10 bg-[#13291c]/85 p-6 shadow-lg"
            key={agent.id}
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#d8f25a] text-xl font-bold text-[#0e2216]">
              m
            </span>
            <h2 className="mt-4 text-xl font-semibold text-white">{agent.name}</h2>
            <p className="mt-1 text-xs font-medium text-[#d8f25a]">
              {agent.organization_name}
            </p>
            <p className="mt-3 min-h-12 text-sm text-[#9cb9a7]">
              {agent.description || agent.product_name}
            </p>
            <div className="mt-5 flex flex-col gap-2">
              <button
                className="w-full rounded-full bg-[#d8f25a] px-4 py-3 text-sm font-semibold text-[#0e2216] hover:bg-[#c5e242]"
                disabled={busy}
                onClick={() => start(agent)}
              >
                {busy ? "Connecting…" : "Start call"}
              </button>
              <button
                type="button"
                className="w-full rounded-full border border-white/20 bg-white/5 px-4 py-2.5 text-sm font-medium text-[#e8f3ec] hover:border-[#d8f25a] hover:text-[#d8f25a]"
                disabled={busy}
                onClick={() => openScheduler(agent)}
              >
                Schedule / include a team member
              </button>
            </div>
          </article>
        ))}
      </div>
      )}
      {tab === "dashboard" && loaded && !agents.length && (
        <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-slate-500">
          No product agents are available yet. Please check back when the
          product team has published one.
        </div>
      )}
    </section>
  );
}
