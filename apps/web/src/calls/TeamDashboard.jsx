import { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { API_BASE_URL, request } from "../services/api";
import CallPanel from "./CallPanel";

export default function TeamDashboard({ user, onManage }) {
  const [workspaces, setWorkspaces] = useState(user.workspaces || []),
    [org, setOrg] = useState(user.workspaces?.[0]?.id || ""),
    [data, setData] = useState(null),
    [availability, setAvailability] = useState("available"),
    [active, setActive] = useState(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);

  const activeRef = useRef(active);
  const availabilityRef = useRef(availability);
  const autoAcceptedRef = useRef(new Set());
  activeRef.current = active;
  availabilityRef.current = availability;

  const workspace = workspaces.find((item) => item.id === org);

  useEffect(() => {
    request("/organizations")
      .then((result) => {
        setWorkspaces(result.organizations);
        setOrg((current) => current || result.organizations[0]?.id || "");
      })
      .catch((err) => setError(err.message));
  }, []);

  useEffect(
    () => () => {
      if (org)
        request(`/organizations/${org}/presence`, {
          method: "POST",
          body: JSON.stringify({ status: "offline" }),
        }).catch(() => {});
    },
    [org],
  );

  async function refresh() {
    if (!org) return;
    const result = await request(`/organizations/${org}/dashboard`);
    setData(result);
  }

  useEffect(() => {
    if (!org) return;
    let live = true;
    let pending = false;
    async function sync() {
      if (pending) return;
      pending = true;
      try {
        await request(`/organizations/${org}/presence`, {
          method: "POST",
          body: JSON.stringify({ status: availability }),
        });
        const result = await request(`/organizations/${org}/dashboard`);
        if (live) setData(result);
      } catch (err) {
        if (live) setError(err.message);
      } finally {
        pending = false;
      }
    }
    sync();
    const heartbeat = setInterval(sync, 15000),
      poll = setInterval(() => refresh().catch(() => {}), 4000),
      socket = io(API_BASE_URL, { withCredentials: true });
    const incoming = (payload) => {
      if (
        availabilityRef.current === "available" &&
        !activeRef.current &&
        payload?.conversationId &&
        (!payload?.request?.assigned_to || payload.request.assigned_to === user.id) &&
        !autoAcceptedRef.current.has(payload.conversationId)
      ) {
        autoAcceptedRef.current.add(payload.conversationId);
        accept({ conversation_id: payload.conversationId });
        return;
      }
      setNotice("A customer needs a teammate. An incoming call is ready below.");
      refresh().catch(() => {});
    };
    const booked = () => {
      setNotice("A prospect booked or started an assisted demo assigned to your team.");
      refresh().catch(() => {});
    };
    socket.on("handoff:incoming", incoming);
    socket.on("booking:assigned", booked);
    socket.on("booking:started", booked);
    socket.on("connect", () => refresh().catch(() => {}));
    return () => {
      live = false;
      clearInterval(heartbeat);
      clearInterval(poll);
      socket.disconnect();
    };
  }, [org, availability]);

  useEffect(() => {
    if (availability !== "available" || active || busy || !Array.isArray(data?.queue)) return;
    const match =
      data.queue.find(
        (item) =>
          !item.call_ended_at &&
          item.status === "assigned" &&
          item.assigned_to === user.id &&
          !autoAcceptedRef.current.has(item.conversation_id),
      ) ||
      data.queue.find(
        (item) =>
          !item.call_ended_at &&
          item.status === "waiting" &&
          !autoAcceptedRef.current.has(item.conversation_id),
      );
    if (match) {
      autoAcceptedRef.current.add(match.conversation_id);
      accept(match);
    }
  }, [data?.queue, availability, active, busy, user.id]);

  async function accept(item, retries = 4) {
    setBusy(true);
    setError("");
    try {
      const result = await request(`/calls/${item.conversation_id}/accept`, {
        method: "POST",
        body: "{}",
      });
      if (result.ready) {
        setActive(result.conversation);
        setNotice("");
      } else if (retries > 0) {
        setNotice("Pausing the live browser at a safe checkpoint…");
        await new Promise((r) => setTimeout(r, 1200));
        return accept(item, retries - 1);
      } else {
        setNotice("The browser is stopping at a safe point. Accept again in a moment.");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function joinBooking(booking) {
    if (!booking.conversation_id) return;
    setBusy(true);
    setError("");
    try {
      const result = await request(`/calls/${booking.conversation_id}/join`, {
        method: "POST",
        body: "{}",
      });
      if (result.ready) {
        setActive(result.conversation);
        setNotice("");
      } else {
        setNotice("Waiting for the browser walkthrough to pause…");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (active)
    return (
      <CallPanel
        key={active.id}
        initial={active}
        user={user}
        onClose={() => {
          setActive(null);
          refresh().catch(() => {});
        }}
      />
    );

  const stats = data?.stats,
    presence = data?.presence?.status || "offline";

  return (
    <section className="space-y-6" aria-label="Team support dashboard">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
            TEAM SUPPORT &amp; DEMOS
          </p>
          <h1 className="mt-1 font-serif text-3xl font-semibold text-white!">
            Hello, {user.name}!
          </h1>
          <p className="mt-1 text-sm text-[#9cb9a7]">
            Join scheduled demos, step into live calls, and review product
            analytics.
          </p>
        </div>
        {workspace && (
          <label className="text-sm text-[#d0e5d7]">
            Workspace
            <select
              aria-label="Support workspace"
              className="ml-2 rounded-xl border border-white/15 bg-white/5 p-2 text-white"
              value={org}
              onChange={(event) => {
                setOrg(event.target.value);
                setData(null);
                setNotice("");
              }}
            >
              {workspaces.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>

      {error && (
        <p role="alert" className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-4 text-sm text-amber-200">
          {error}
        </p>
      )}

      {!org ? (
        <div className="rounded-3xl border border-dashed border-white/20 bg-[#13291c]/80 p-8">
          <h2 className="text-xl font-semibold text-white">
            Your team workspace is not connected yet.
          </h2>
          <p className="mt-3 text-sm text-[#9cb9a7]">
            Ask your workspace owner to add {user.email} as a teammate and
            choose your department. If you own the product, create your
            workspace to get started.
          </p>
          <button
            className="mt-5 rounded-full bg-[#d8f25a] px-5 py-3 text-sm font-semibold text-[#0e2216]"
            onClick={onManage}
          >
            Set up a product workspace
          </button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-white/10 bg-[#0d1f14]/90 p-6 text-white shadow-lg">
            <div>
              <div className="flex items-center gap-2">
                <span
                  className={`h-3 w-3 rounded-full ${presence === "available" ? "bg-[#d8f25a]" : presence === "busy" ? "bg-amber-400" : "bg-slate-400"}`}
                />
                <strong className="capitalize">
                  {presence === "available"
                    ? "Active · Available for calls"
                    : presence === "busy"
                      ? "Active · In a call"
                      : presence === "away"
                        ? "Away · Not accepting calls"
                        : "Offline"}
                </strong>
              </div>
              <p className="mt-2 text-sm text-[#b7d3c2]">
                {(workspace.department || "customer_support").replaceAll("_", " ")}{" "}
                · {workspace.role === "owner" ? "Workspace owner" : "Team member"}
              </p>
              <p className="mt-1 text-xs text-[#7ca089]">
                Keep this dashboard open to receive scheduled demos and live handoffs.
              </p>
            </div>
            <label className="text-sm text-[#d0e5d7]">
              Your status
              <select
                aria-label="Your availability"
                className="ml-3 rounded-xl border border-white/15 bg-white/5 p-2 text-white"
                value={availability}
                onChange={(event) => setAvailability(event.target.value)}
                disabled={presence === "busy"}
              >
                <option value="available">Active / Available</option>
                <option value="away">Away</option>
                <option value="offline">Offline</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              {
                label: "Total calls handled",
                value: stats?.totalCalls,
                detail: "Calls you joined",
              },
              {
                label: "Fully resolved",
                value: stats?.resolvedCalls,
                detail: "Explicitly marked resolved",
              },
              {
                label: "Active calls",
                value: stats?.activeCalls,
                detail: "Currently assigned to you",
              },
              {
                label: "Resolution rate",
                value: stats ? `${stats.resolutionRate}%` : null,
                detail: "Resolved / total handled",
              },
            ].map((card) => (
              <article
                key={card.label}
                className="rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg"
              >
                <p className="text-xs text-[#9cb9a7]">{card.label}</p>
                <p
                  className="mt-3 font-serif text-3xl font-semibold text-[#d8f25a]"
                  data-testid={card.label}
                >
                  {card.value ?? "—"}
                </p>
                <p className="mt-2 text-xs text-[#7ca089]">{card.detail}</p>
              </article>
            ))}
          </div>

          {notice && (
            <p
              className="rounded-2xl border border-[#d8f25a]/30 bg-[#d8f25a]/10 p-4 text-sm text-[#e8f3ec]"
              role="status"
            >
              {notice}
            </p>
          )}

          {data?.bookings?.length > 0 && (
            <section className="rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg">
              <div className="flex justify-between gap-3">
                <h2 className="text-lg font-semibold text-white">
                  Scheduled &amp; live assisted demos
                </h2>
                <span className="rounded-full bg-[#d8f25a]/15 px-3 py-1 text-xs text-[#d8f25a]">
                  {data.bookings.length} booked
                </span>
              </div>
              <p className="mt-2 text-sm text-[#9cb9a7]">
                Prospects who requested a team member in their demo. Join their
                live call as soon as they start.
              </p>
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                {data.bookings.map((b) => (
                  <article
                    className="rounded-2xl border border-white/10 bg-[#0d1f14]/85 p-4"
                    key={b.id}
                  >
                    <div className="flex justify-between gap-3">
                      <strong className="text-white">{b.customer_name}</strong>
                      <span className="text-xs text-[#9cb9a7]">
                        {new Date(b.scheduled_for).toLocaleString([], {
                          dateStyle: "short",
                          timeStyle: "short",
                        })}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#7ca089]">
                      {b.product_name} · {b.company || "Prospect"} · Owner:{" "}
                      {b.assigned_owner_name || "Team"}
                    </p>
                    {b.goal && <p className="mt-2 text-sm text-[#e8f3ec]">{b.goal}</p>}
                    {b.conversation_id ? (
                      <button
                        className="mt-4 rounded-full bg-[#d8f25a] px-4 py-2 text-xs font-semibold text-[#0e2216]"
                        disabled={busy}
                        onClick={() => joinBooking(b)}
                      >
                        Join live call
                      </button>
                    ) : (
                      <p className="mt-3 text-xs text-amber-700">
                        Scheduled · waiting for prospect to start the call
                      </p>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}

          <section className="rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg">
            <div className="flex justify-between gap-3">
              <h2 className="text-lg font-semibold text-white">Incoming customer calls</h2>
              <span className="rounded-full bg-[#d8f25a]/15 px-3 py-1 text-xs text-[#d8f25a]">
                {stats?.waitingCalls ?? 0} waiting
              </span>
            </div>
            <p className="mt-2 text-sm text-[#9cb9a7]">
              Customers reach your team when they need product confirmation or
              ask for a person.
            </p>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              {data?.requests.map((item) => (
                <article
                  className="rounded-2xl border border-white/10 bg-[#0d1f14]/85 p-4"
                  key={item.id}
                >
                  <div className="flex justify-between gap-3">
                    <strong className="text-white">{item.customer_name}</strong>
                    <span className="text-xs text-[#9cb9a7]">
                      {item.status} ·{" "}
                      {Math.max(
                        0,
                        Math.floor(
                          (Date.now() - new Date(item.requested_at)) / 60000,
                        ),
                      )}{" "}
                      min
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[#7ca089]">
                    {item.product_name} · {item.company || "Prospect"}
                  </p>
                  <p className="mt-3 text-sm text-[#e8f3ec]">{item.reason}</p>
                  <details className="mt-3 text-sm text-[#d0e5d7]">
                    <summary className="cursor-pointer text-[#d8f25a]">Previous conversation and context</summary>
                    <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap font-sans text-xs text-[#b7d3c2]">
                      {item.summary}
                    </pre>
                  </details>
                  {item.contact_request && (
                    <p className="mt-3 text-sm text-[#e8f3ec]">
                      Callback: {item.contact_request.contact}
                      <button
                        className="ml-2 text-[#d8f25a] underline"
                        onClick={() =>
                          request(
                            `/organizations/${org}/callbacks/${item.id}/complete`,
                            { method: "POST", body: "{}" },
                          )
                            .then(refresh)
                            .catch((err) => setError(err.message))
                        }
                      >
                        Mark contacted
                      </button>
                    </p>
                  )}
                  {!item.call_ended_at && (
                    <button
                      className="mt-4 rounded-full bg-[#d8f25a] px-4 py-2 text-xs font-semibold text-[#0e2216]"
                      disabled={busy}
                      onClick={() => accept(item)}
                    >
                      {item.status === "accepted"
                        ? "Rejoin active call"
                        : "Accept customer call"}
                    </button>
                  )}
                </article>
              ))}
            </div>
            {data && !data.requests.length && (
              <p className="mt-5 rounded-2xl border border-white/10 bg-[#0d1f14] p-6 text-center text-sm text-[#9cb9a7]">
                No incoming calls. Your availability is shown above.
              </p>
            )}
          </section>

          <section className="overflow-hidden rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg">
            <h2 className="text-lg font-semibold text-white">
              Demo analytics &amp; product insights
            </h2>
            <p className="mt-2 text-xs text-[#9cb9a7]">
              After each call, MetaMate records what prospects asked, where they
              got confused, and when a teammate stepped in.
            </p>
            {data?.analytics?.length ? (
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                {data.analytics.slice(0, 6).map((report) => (
                  <article
                    key={report.id}
                    className="rounded-2xl border border-white/10 bg-[#0d1f14]/85 p-4 text-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-white">
                        {report.customer_name} · {report.product_name}
                      </strong>
                      <span className="rounded-full bg-[#d8f25a]/15 px-2.5 py-0.5 text-xs text-[#d8f25a]">
                        {report.outcome}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#9cb9a7]">
                      {report.summary}
                    </p>
                    {report.confusion_points?.length > 0 && (
                      <div className="mt-2 rounded-xl border border-amber-400/20 bg-amber-500/10 p-2.5 text-xs text-amber-200">
                        <strong>Confusion / escalation points:</strong>
                        <ul className="mt-1 list-disc pl-4">
                          {report.confusion_points.map((pt, idx) => (
                            <li key={idx}>{pt.question}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {report.product_insights?.length > 0 && (
                      <ul className="mt-2 list-disc pl-4 text-xs text-[#b7d3c2]">
                        {report.product_insights.map((ins, idx) => (
                          <li key={idx}>{ins}</li>
                        ))}
                      </ul>
                    )}
                  </article>
                ))}
              </div>
            ) : (
              <p className="mt-4 text-sm text-[#9cb9a7]">
                Completed demo analytics reports will appear here for your
                product team.
              </p>
            )}
          </section>

          <section className="overflow-hidden rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg">
            <h2 className="text-lg font-semibold text-white">Your recent calls</h2>
            <p className="mt-2 text-xs text-[#9cb9a7]">
              Returning a call to AI or ending it does not count as fully
              resolved. Use Resolve &amp; end call after confirming the issue is
              solved.
            </p>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm text-[#e8f3ec]">
                <thead className="border-b border-white/10 text-xs text-[#9cb9a7]">
                  <tr>
                    {["Customer", "Product", "Joined", "Outcome"].map(
                      (label) => (
                        <th className="p-3 font-medium" key={label}>
                          {label}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {data?.recent.map((call) => (
                    <tr className="border-b border-white/5" key={call.id}>
                      <td className="p-3">{call.customer_name}</td>
                      <td className="p-3">{call.product_name}</td>
                      <td className="p-3 whitespace-nowrap text-[#9cb9a7]">
                        {new Date(call.joined_at).toLocaleString()}
                      </td>
                      <td className="p-3">
                        <span
                          className={`rounded-full px-2.5 py-1 text-xs font-medium ${call.resolution_status === "resolved" ? "bg-[#d8f25a] text-[#0e2216]" : "bg-white/10 text-[#d0e5d7]"}`}
                        >
                          {call.resolution_status === "resolved"
                            ? "Fully resolved"
                            : call.ended_at
                              ? "Ended · Unresolved"
                              : call.status === "human_active"
                                ? "In progress"
                                : "Returned / waiting"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data && !data.recent.length && (
              <p className="mt-4 text-sm text-[#9cb9a7]">
                Calls you accept will appear here.
              </p>
            )}
          </section>
        </>
      )}
    </section>
  );
}
