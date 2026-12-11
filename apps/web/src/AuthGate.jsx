import { useEffect, useState } from "react";
import { getCurrentUser, login, logout, register } from "./services/api";
import App from "./App";
import LandingPage from "./LandingPage";

export default function AuthGate() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [showAuth, setShowAuth] = useState(false);
  const [mode, setMode] = useState("login");
  const [portal, setPortal] = useState(
    new URLSearchParams(window.location.search).get("portal") === "team"
      ? "team"
      : "customer",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState({ name: "", email: "", password: "" });
  function choosePortal(value) {
    setPortal(value);
    const url = new URL(window.location.href);
    url.searchParams.set("portal", value);
    window.history.replaceState(null, "", url);
  }

  useEffect(() => {
    let active = true;
    getCurrentUser()
      .then((data) => {
        if (active) setUser(data.user);
      })
      .catch((err) => {
        if (active && err.status !== 401)
          setError(
            "Unable to connect. Check the API and PostgreSQL configuration, then reload.",
          );
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    const expired = () => {
      setUser(null);
      setFields((current) => ({ ...current, password: "" }));
      setError("Your session expired. Please sign in again.");
    };
    window.addEventListener("metamate:auth-expired", expired);
    return () => {
      active = false;
      window.removeEventListener("metamate:auth-expired", expired);
    };
  }, []);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await (mode === "register"
        ? register(fields)
        : login({ email: fields.email, password: fields.password }));
      setFields({ name: "", email: "", password: "" });
      setUser(result.user);
    } catch (err) {
      setError(err.message || "Unable to sign in. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  async function signOut() {
    await logout();
    setUser(null);
    setFields({ name: "", email: "", password: "" });
    setError("");
  }

  if (checking)
    return (
      <div className="auth-page">
        <p role="status">Opening your workspace…</p>
      </div>
    );
  if (user)
    return (
      <App
        key={user.id}
        user={user}
        onSignOut={signOut}
        initialPortal={portal}
      />
    );
  if (!showAuth)
    return (
      <LandingPage
        onEnterAuth={(targetPortal, targetMode) => {
          choosePortal(targetPortal);
          setMode(targetMode);
          setShowAuth(true);
        }}
      />
    );
  const change = (event) =>
    setFields((current) => ({
      ...current,
      [event.target.name]: event.target.value,
    }));
  return (
    <div className="flex min-h-screen w-full flex-col justify-center bg-[radial-gradient(circle_at_20%_20%,#193b27_0%,#0d2115_50%,#08150d_100%)] px-6 py-8 text-[#e8f3ec] lg:px-14">
      <div className="mx-auto w-full max-w-6xl">
        <div className="mb-5">
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 py-2 text-xs font-medium text-[#e8f3ec] shadow-sm transition hover:border-[#d8f25a] hover:text-[#d8f25a]"
            onClick={() => setShowAuth(false)}
          >
            ← Back to home
          </button>
        </div>
        <div className="grid items-center gap-10 rounded-3xl border border-white/10 bg-[#13291c]/70 p-8 shadow-2xl backdrop-blur md:grid-cols-2 lg:p-12">
          <div className="auth-intro">
            <a href="#" className="brand">
              <span className="brand-mark">m</span>MetaMate
            </a>
            <p className="eyebrow mt-8">YOUR DEMO’S BEST TEAMMATE</p>
            <h1>
              Every great demo
              <br />
              starts with a connection.
            </h1>
            <p>One workspace for your prospects, walkthroughs, and demo history.</p>
            <div className="auth-points">
              <p>
                01 <span>Prepare a personal walkthrough</span>
              </p>
              <p>
                02 <span>Bring your team into the plan</span>
              </p>
              <p>
                03 <span>Pick up where you left off</span>
              </p>
            </div>
          </div>
          <section className="auth-card card w-full">
        <span className="pill">YOUR WORKSPACE</span>
        <h2>
          {mode === "register" ? "Create your account." : "Welcome back."}
        </h2>
        <p>
          {mode === "register"
            ? "Keep your demos and history in one place."
            : "Sign in to prepare your next great demo."}
        </p>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="mt-4 flex gap-2" aria-label="Choose sign-in portal">
          <button
            type="button"
            className={portal === "customer" ? "primary" : "secondary"}
            onClick={() => choosePortal("customer")}
          >
            Customer login
          </button>
          <button
            type="button"
            className={portal === "team" ? "primary" : "secondary"}
            onClick={() => choosePortal("team")}
          >
            Team login
          </button>
        </div>
        <p className="field-note">
          {portal === "team"
            ? "Sign in with the account your workspace owner added as a teammate. Your role and department come from the workspace."
            : "Sign in to meet a product agent and start your demo."}
        </p>
        <form onSubmit={submit}>
          {mode === "register" && (
            <label>
              Full name
              <input
                autoComplete="name"
                name="name"
                value={fields.name}
                onChange={change}
                required
                maxLength={120}
              />
            </label>
          )}
          <label>
            Email
            <input
              type="email"
              autoComplete="email"
              name="email"
              value={fields.email}
              onChange={change}
              required
              maxLength={254}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={
                mode === "register" ? "new-password" : "current-password"
              }
              name="password"
              value={fields.password}
              onChange={change}
              minLength={mode === "register" ? 15 : 1}
              maxLength={128}
              required
              aria-describedby={
                mode === "register" ? "password-hint" : undefined
              }
            />
          </label>
          {mode === "register" && (
            <p id="password-hint" className="field-note">
              Use 15–128 characters. A memorable passphrase works well.
            </p>
          )}
          <button className="primary auth-submit" disabled={busy}>
            {busy
              ? "Please wait…"
              : mode === "register"
                ? "Create account →"
                : "Sign in →"}
          </button>
        </form>
        <p className="auth-switch">
          {mode === "register"
            ? "Already have an account?"
            : "New to MetaMate?"}{" "}
          <button
            disabled={busy}
            className="text-button"
            onClick={() => {
              setMode(mode === "register" ? "login" : "register");
              setError("");
              setFields((current) => ({ ...current, password: "" }));
            }}
          >
            {mode === "register" ? "Sign in" : "Create an account"}
          </button>
        </p>
      </section>
        </div>
      </div>
    </div>
  );
}
