import { useEffect, useState } from "react";
import { request } from "../services/api";
export default function AgentPortal({ user }) {
  const [organizations, setOrganizations] = useState([]),
    [org, setOrg] = useState(""),
    [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [department, setDepartment] = useState("customer_support"),
    [supportDepartment, setSupportDepartment] = useState("customer_support"),
    [products, setProducts] = useState([]),
    [productId, setProductId] = useState(""),
    [agentName, setAgentName] = useState(""),
    [agents, setAgents] = useState([]),
    [members, setMembers] = useState([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const workspace = organizations.find((item) => item.id === org),
    owner = workspace?.role === "owner";
  async function loadOrganizations() {
    const data = await request("/organizations");
    setOrganizations(data.organizations);
    setOrg((current) => current || data.organizations[0]?.id || "");
  }
  async function refresh() {
    if (!org) return;
    const [a, m] = await Promise.all([
      request(`/organizations/${org}/agents`),
      request(`/organizations/${org}/members`),
    ]);
    setAgents(a.agents);
    setMembers(m.members);
  }
  useEffect(() => {
    loadOrganizations().catch((err) => setError(err.message));
    request("/products")
      .then((data) =>
        setProducts(data.products.filter((item) => item.status === "ready")),
      )
      .catch((err) => setError(err.message));
  }, []);
  useEffect(() => {
    refresh().catch((err) => setError(err.message));
  }, [org]);
  async function action(fn) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-[#d8f25a]">
          Agent portal
        </p>
        <h1 className="mt-1 font-serif text-3xl font-semibold text-white!">
          Your team, ready to step in.
        </h1>
        <p className="mt-1 text-sm text-[#9cb9a7]">
          Publish product agents and join the conversations where your
          experience matters.
        </p>
        {workspace && (
          <p className="mt-3 text-sm font-semibold text-[#d8f25a]">
            Signed in as {user.name} ·{" "}
            {workspace.role === "owner"
              ? "Workspace owner"
              : "Support teammate"}{" "}
            ·{" "}
            {(workspace.department || "customer_support").replaceAll("_", " ")}
          </p>
        )}
      </div>
      {error && (
        <p className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-4 text-sm text-amber-200" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg">
        <label className="mt-0! flex items-center gap-3 text-sm text-[#d0e5d7]">
          <span className="shrink-0">Workspace</span>
          <select
            className="mt-0! w-auto! min-w-[200px] rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-white"
            value={org}
            onChange={(event) => setOrg(event.target.value)}
          >
            {organizations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.role}
              </option>
            ))}
          </select>
        </label>
        <form
          className="flex flex-1 items-center justify-end gap-2 min-w-[260px]"
          onSubmit={(event) => {
            event.preventDefault();
            action(async () => {
              const data = await request("/organizations", {
                method: "POST",
                body: JSON.stringify({ name }),
              });
              await loadOrganizations();
              setOrg(data.organization.id);
              setName("");
            });
          }}
        >
          <input
            className="mt-0! min-w-0 max-w-xs flex-1 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-sm text-white"
            aria-label="New workspace name"
            placeholder="New workspace name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
            required
          />
          <button
            className="shrink-0 rounded-full border border-[#d8f25a]/40 bg-[#d8f25a]/10 px-4 py-2 text-xs font-semibold text-[#d8f25a] hover:bg-[#d8f25a]/20"
            disabled={busy}
          >
            Create workspace
          </button>
        </form>
      </div>
      {org && (
        <>
          {owner && (
            <div className="grid gap-5 lg:grid-cols-2">
              <form
                className="space-y-3 rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg"
                onSubmit={(event) => {
                  event.preventDefault();
                  action(async () => {
                    await request(`/organizations/${org}/agents`, {
                      method: "POST",
                      body: JSON.stringify({
                        productId,
                        name: agentName,
                        description:
                          "Live product walkthrough with help from our team.",
                        published: true,
                        supportDepartment,
                      }),
                    });
                    setAgentName("");
                    await refresh();
                  });
                }}
              >
                <h2 className="text-lg font-semibold text-white">
                  Publish a product agent
                </h2>
                <label className="block text-sm text-[#d0e5d7]">
                  Discovered product
                  <select
                    className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 p-2 text-white"
                    required
                    value={productId}
                    onChange={(event) => setProductId(event.target.value)}
                  >
                    <option value="">Choose a ready product</option>
                    {products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="mt-0! block text-sm text-[#d0e5d7]">
                  Agent name
                  <input
                    className="mt-1.5 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-white"
                    aria-label="Agent name"
                    placeholder="Agent name"
                    value={agentName}
                    onChange={(event) => setAgentName(event.target.value)}
                    required
                    maxLength={100}
                  />
                </label>
                <label className="block text-sm text-[#d0e5d7]">
                  Handoff department
                  <select
                    aria-label="Handoff department"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 p-2 text-white"
                    value={supportDepartment}
                    onChange={(event) =>
                      setSupportDepartment(event.target.value)
                    }
                  >
                    {[
                      "customer_support",
                      "sales",
                      "human_resources",
                      "operations",
                      "product",
                    ].map((value) => (
                      <option value={value} key={value}>
                        {value.replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="rounded-full bg-[#d8f25a] px-5 py-2.5 text-xs font-semibold text-[#0e2216] hover:bg-[#c5e242]"
                  disabled={busy}
                >
                  Publish agent
                </button>
              </form>
              <form
                className="space-y-3 rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg"
                onSubmit={(event) => {
                  event.preventDefault();
                  action(async () => {
                    await request(`/organizations/${org}/members`, {
                      method: "POST",
                      body: JSON.stringify({ email, department }),
                    });
                    setEmail("");
                    await refresh();
                  });
                }}
              >
                <h2 className="text-lg font-semibold text-white">
                  Add a support teammate
                </h2>
                <p className="text-sm text-[#9cb9a7]">
                  Use the email of an existing MetaMate account.
                </p>
                <input
                  className="w-full rounded-xl border border-white/15 bg-white/5 p-2 text-white"
                  aria-label="Teammate email"
                  type="email"
                  placeholder="teammate@company.com"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
                <label className="block text-sm text-[#d0e5d7]">
                  Teammate department
                  <select
                    aria-label="Teammate department"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 p-2 text-white"
                    value={department}
                    onChange={(event) => setDepartment(event.target.value)}
                  >
                    {[
                      "customer_support",
                      "sales",
                      "human_resources",
                      "operations",
                      "product",
                    ].map((value) => (
                      <option value={value} key={value}>
                        {value.replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="rounded-full border border-[#d8f25a]/40 bg-[#d8f25a]/10 px-5 py-2.5 text-xs font-semibold text-[#d8f25a] hover:bg-[#d8f25a]/20"
                  disabled={busy}
                >
                  Add teammate
                </button>
                <p className="text-xs text-[#9cb9a7]">
                  {members
                    .map(
                      (member) =>
                        `${member.name} (${member.role} · ${(member.department || "customer_support").replaceAll("_", " ")})`,
                    )
                    .join(", ")}
                </p>
              </form>
            </div>
          )}
          <div className="rounded-3xl border border-white/10 bg-[#13291c]/85 p-5 shadow-lg">
            <h2 className="text-lg font-semibold text-white">Published agents</h2>
            {agents.map((agent) => (
              <div
                className="mt-3 flex items-center justify-between border-t border-white/10 pt-3"
                key={agent.id}
              >
                <div>
                  <strong className="text-white">{agent.name}</strong>
                  <p className="text-xs text-[#9cb9a7]">
                    {agent.product_name} ·{" "}
                    {agent.published ? "Published" : "Draft"}
                  </p>
                </div>
                {owner && (
                  <button
                    className="text-sm text-[#d8f25a] underline"
                    disabled={busy}
                    onClick={() =>
                      action(async () => {
                        await request(`/agents/${agent.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ published: !agent.published }),
                        });
                        await refresh();
                      })
                    }
                  >
                    {agent.published ? "Unpublish" : "Publish"}
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
