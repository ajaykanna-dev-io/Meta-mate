import { randomUUID } from "node:crypto";
import { buildChatSources, validateChatAnswer } from "./chat.context.js";
import {
  classifyCustomerIntent,
  extractLoginCredentials,
  buildActionPlan,
  buildOrchestratorEnvelope,
} from "./orchestrator.js";
import { toSpeechText } from "./speech.js";
export function createCallService({
  store,
  agentUrl,
  token,
  fetchImpl = fetch,
}) {
  let broadcast = () => {};
  let notify = () => {};
  const pending = new Set();
  const introductionGreeting =
    "Welcome! I'm MetaMate, your product guide. Let's explore the actual website together. I'll explain what appears, and you can ask questions at any time.";
  async function handoff(
    userId,
    id,
    reason,
    reasonCode = "customer_request",
    expectedEpoch,
  ) {
    const context = await store.conversationContext(userId, id);
    const summary = [
      `Product: ${context.product?.name || "Product"}`,
      `Reason: ${reason}`,
      "Recent conversation:",
      ...context.history
        .slice(-16)
        .map((item) => `${item.senderType}: ${item.content.slice(0, 650)}`),
      "Verified browser observations:",
      ...context.observations
        .slice(-4)
        .map((item) => `${item.label}: ${item.observation?.url || ""}`),
    ]
      .join("\n")
      .slice(0, 16000);
    const result = await store.requestHandoff(userId, id, {
      reason,
      reasonCode,
      summary,
      expectedEpoch,
    });
    if (result.created) {
      broadcast(id, "ai:paused", {});
      if (result.message) broadcast(id, "conversation:message", result.message);
      broadcast(id, "handoff:waiting", { request: result.request });
      broadcast(
        id,
        "agent:handoff",
        buildOrchestratorEnvelope({
          conversationId: id,
          browserSessionId: context.conversation?.browser_session_id || id,
          status: "handoff_requested",
          reason,
          reasonCode,
          request: result.request,
        }),
      );
      broadcast(id, "human:escalation:requested", {
        sessionId: id,
        requestId: result.request?.id || null,
        reason,
        reasonCode,
        status: "WAITING_FOR_HUMAN",
      });
      broadcast(id, "agent:status", {
        sessionId: id,
        status: "WAITING_FOR_HUMAN",
      });
      for (const user of result.notifications)
        notify(user, "handoff:incoming", {
          conversationId: id,
          request: result.request,
        });
    }
    return {
      conversation: await store.callSnapshot(userId, id),
      request: result.request,
    };
  }
  let fallbackSources = [];
  const conversationQueues = new Map();
  const inFlightRequests = new Set();

  function enqueueConversation(id, fn) {
    const prev = conversationQueues.get(id) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    conversationQueues.set(id, next);
    next.finally(() => {
      if (conversationQueues.get(id) === next) conversationQueues.delete(id);
    });
    return next;
  }

  async function executeBrowserNavigation({
    userId,
    id,
    requestId,
    context,
    sharedState,
    intent,
    targetSection,
    customerQuestion,
    actionPlan = null,
  }) {
    if (!context.product?.url || !token) return { success: false, skipped: true };
    const browserSessionId = sharedState.browser_session_id || id;
    const currentUrl = sharedState.current_page_url || context.product.url;
    const actionId = actionPlan?.actionId || `ACT-${randomUUID().slice(0, 8)}`;

    console.info(JSON.stringify({ event: "browser_action_started", sessionId: id, requestId, actionId, intent, targetSection }));
    broadcast(id, "agent:status", { sessionId: id, requestId, actionId, status: "BROWSER_EXECUTING" });
    broadcast(id, "browser:status", { sessionId: id, requestId, actionId, status: "running", currentUrl });
    broadcast(id, "browser:action:started", { sessionId: id, requestId, actionId, actionPlan });
    broadcast(
      id,
      "browser:navigating",
      buildOrchestratorEnvelope({
        conversationId: id,
        browserSessionId,
        requestId,
        action_id: actionId,
        status: "navigating",
        intent,
        target_section: targetSection,
        current_url: currentUrl,
      }),
    );

    const ephemeralCreds =
      intent === "LOGIN_ACTION" ? extractLoginCredentials(customerQuestion) : null;
    const storedCreds = context.product?.login_config || null;
    const discoveredLoginUrl = context.product?.knowledge?.loginProfile?.loginUrl || "";
    const loginCredentials =
      ephemeralCreds && (ephemeralCreds.username || ephemeralCreds.password)
        ? {
            login_url: storedCreds?.loginUrl || discoveredLoginUrl,
            username: ephemeralCreds.username || storedCreds?.username || "",
            password: ephemeralCreds.password || storedCreds?.password || "",
          }
        : intent === "LOGIN_ACTION" && storedCreds?.username && storedCreds?.password
          ? {
              login_url: storedCreds.loginUrl || discoveredLoginUrl,
              username: storedCreds.username,
              password: storedCreds.password,
            }
          : intent === "LOGIN_ACTION" && discoveredLoginUrl
            ? { login_url: discoveredLoginUrl, username: "", password: "" }
            : null;

    const payload = {
      conversation_id: id,
      browser_session_id: browserSessionId,
      intent,
      current_url: currentUrl,
      product_url: context.product.url,
      target_section: targetSection,
      customer_question: customerQuestion.slice(0, 2000),
      navigation: context.product.knowledge?.navigation || [],
      ...(actionPlan ? { action_plan: actionPlan } : {}),
      ...(loginCredentials ? { login_credentials: loginCredentials } : {}),
    };

    try {
      let execRes = await fetchImpl(`${agentUrl}/browser/execute`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000),
      });

      let resultData = null;
      if (execRes.status === 404) {
        // Fallback for legacy /explore-page mocks
        const expRes = await fetchImpl(`${agentUrl}/explore-page`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            url: context.product.url,
            query: customerQuestion.slice(0, 2000),
            navigation: context.product.knowledge?.navigation || [],
            currentUrl,
          }),
          signal: AbortSignal.timeout(35000),
        });
        if (expRes.ok) {
          const explored = await expRes.json();
          if (explored?.url && explored?.text) {
            resultData = {
              success: true,
              current_url: explored.url,
              page_title: explored.title || "",
              visible_section: targetSection || "overview",
              extracted_content: String(explored.text).slice(0, 4000),
              headings: explored.headings || [],
              screenshot: explored.screenshot || null,
              screenshot_available: Boolean(explored.screenshot),
              action_completed: true,
            };
          }
        }
      } else if (execRes.ok) {
        resultData = await execRes.json();
      } else {
        let reason = "Browser navigation failed.";
        try {
          const errBody = await execRes.json();
          if (typeof errBody?.detail === "string") reason = errBody.detail;
        } catch {}
        resultData = { success: false, action_completed: false, error: reason };
      }

      const latestAccess = await store.callAccess(userId, id).catch(() => null);
      if (
        !latestAccess ||
        latestAccess.ended_at ||
        latestAccess.current_handler_type !== "ai" ||
        (context.conversation?.control_epoch !== undefined &&
          latestAccess.control_epoch !== context.conversation.control_epoch)
      ) {
        return { success: false, interrupted: true, error: "Navigation cancelled due to handoff or interruption." };
      }

      if (!resultData || resultData.success !== true || resultData.action_completed !== true) {
        const errorMsg = resultData?.error || "Could not verify the target section in the browser.";
        const failStatus = resultData?.status === "cancelled" ? "cancelled" : "failed";
        await store.updateBrowserState(userId, id, {
          last_customer_question: customerQuestion.slice(0, 2000),
          last_browser_action: `navigate_to_${targetSection}`,
          last_action_status: failStatus,
          last_action_id: actionId,
        });
        broadcast(id, "browser:status", { sessionId: id, requestId, actionId, status: failStatus, currentUrl, error: errorMsg });
        broadcast(id, "browser:action:failed", { sessionId: id, requestId, actionId, status: failStatus, error: errorMsg });
        broadcast(
          id,
          "browser:action_failed",
          buildOrchestratorEnvelope({
            conversationId: id,
            browserSessionId,
            requestId,
            action_id: actionId,
            status: failStatus,
            intent,
            target_section: targetSection,
            current_url: currentUrl,
            error: errorMsg,
          }),
        );
        return { success: false, status: failStatus, error: errorMsg };
      }

      const updatedState = await store.updateBrowserState(userId, id, {
        current_product_url: context.product.url,
        current_page_url: resultData.current_url || currentUrl,
        current_page_title: resultData.page_title || context.product.name,
        current_section: resultData.visible_section || targetSection,
        last_customer_question: customerQuestion.slice(0, 2000),
        last_browser_action: `navigate_to_${resultData.visible_section || targetSection}`,
        last_action_status: "success",
        last_action_id: actionId,
        last_extracted_content: String(resultData.extracted_content || "").slice(0, 4000),
        last_screenshot: resultData.screenshot || null,
      });

      broadcast(id, "browser:status", {
        sessionId: id,
        requestId,
        actionId,
        status: "completed",
        currentUrl: updatedState.current_page_url,
        pageTitle: updatedState.current_page_title,
      });
      broadcast(id, "browser:action:completed", {
        sessionId: id,
        requestId,
        actionId,
        status: "completed",
        currentUrl: updatedState.current_page_url,
        pageTitle: updatedState.current_page_title,
        screenshotAvailable: Boolean(resultData.screenshot_available || resultData.screenshot),
      });

      broadcast(
        id,
        "browser:page_updated",
        buildOrchestratorEnvelope({
          conversationId: id,
          browserSessionId,
          requestId,
          status: "page_updated",
          current_url: updatedState.current_page_url,
          page_title: updatedState.current_page_title,
          visible_section: updatedState.current_section,
          screenshot: resultData.screenshot || null,
          screenshot_available: Boolean(resultData.screenshot_available || resultData.screenshot),
          shared_state: updatedState,
        }),
      );

      broadcast(
        id,
        "browser:section_visible",
        buildOrchestratorEnvelope({
          conversationId: id,
          browserSessionId,
          requestId,
          status: "section_visible",
          current_url: updatedState.current_page_url,
          page_title: updatedState.current_page_title,
          visible_section: updatedState.current_section,
          extracted_content: String(resultData.extracted_content || "").slice(0, 1000),
        }),
      );

      if (resultData.screenshot) {
        broadcast(id, "browser:explored", {
          url: updatedState.current_page_url,
          title: updatedState.current_page_title,
          section: updatedState.current_section,
          screenshot: resultData.screenshot,
        });
      }

      return { success: true, result: resultData, sharedState: updatedState };
    } catch (err) {
      const errorMsg = err?.name === "TimeoutError" ? "Browser execution timed out." : "Browser navigation failed.";
      await store.updateBrowserState(userId, id, {
        last_customer_question: customerQuestion.slice(0, 2000),
        last_browser_action: `navigate_to_${targetSection}`,
        last_action_status: "failed",
      }).catch(() => {});
      broadcast(
        id,
        "browser:action_failed",
        buildOrchestratorEnvelope({
          conversationId: id,
          browserSessionId,
          requestId,
          status: "failed",
          intent,
          target_section: targetSection,
          current_url: currentUrl,
          error: errorMsg,
        }),
      );
      return { success: false, error: errorMsg };
    }
  }

  async function answer(userId, id, result) {
    return enqueueConversation(id, async () => {
    const { message, conversation } = result;
    const requestId = message.clientMessageId || message.id || randomUUID();
    const browserSessionId = conversation.browser_session_id || id;
    fallbackSources = [];
    broadcast(id, "ai:thinking", { thinking: true });
    broadcast(
      id,
      "agent:thinking",
      buildOrchestratorEnvelope({
        conversationId: id,
        browserSessionId,
        requestId,
        status: "thinking",
        stage: "understanding_question",
        thinking: true,
      }),
    );
    broadcast(id, "agent:status", { sessionId: id, requestId, status: "THINKING" });
    console.info(JSON.stringify({ event: "agent_thinking", sessionId: id, requestId }));
    try {
      const context = await store.conversationContext(userId, id);
      const sharedState = context.sharedState || {};
      const decision = classifyCustomerIntent(
        message.content,
        sharedState,
        context.product,
        context.history,
      );

      if (decision.intent === "HUMAN_HANDOFF") {
        await handoff(
          userId,
          id,
          message.content.slice(0, 2000),
          "needs_confirmation",
          conversation.control_epoch,
        );
        return;
      }

      const sources = buildChatSources(context);
      fallbackSources = sources;
      const history = context.history
        .filter((item) => ["customer", "human", "ai"].includes(item.senderType))
        .slice(-6)
        .map((item) => ({
          question:
            item.senderType === "customer"
              ? item.content.slice(0, 2000)
              : `Previous ${item.senderType} message`,
          answer:
            item.senderType === "customer" ? "" : item.content.slice(0, 4000),
        }));
      if (!token) throw new Error("Missing internal credentials");

      const appendObservedSource = (obsUrl, obsTitle, obsSection, obsText, obsHeadings = []) => {
        if (!obsUrl || !obsText) return;
        const existingIdx = sources.findIndex((s) => s.id === "live-explore-1");
        const entry = {
          id: "live-explore-1",
          kind: "browser_observation",
          label: String(obsTitle || `Live section: ${obsSection || "overview"}`).slice(0, 250),
          url: obsUrl,
          capturedAt: new Date().toISOString(),
          text: `Live website page visited: ${obsUrl}\nPage title: ${obsTitle || ""}\nVisible section: ${obsSection || "overview"}\nHeadings: ${obsHeadings.join(" · ")}\nObserved page text:\n${String(obsText).slice(0, 4500)}`,
        };
        if (existingIdx >= 0) sources[existingIdx] = entry;
        else sources.push(entry);
      };

      // If we already have extracted content for the current browser view, make it available as evidence
      if (sharedState.last_extracted_content && sharedState.current_page_url) {
        appendObservedSource(
          sharedState.current_page_url,
          sharedState.current_page_title || context.product?.name,
          sharedState.current_section,
          sharedState.last_extracted_content,
        );
      }

      let navigated = false;
      const actionPlan = buildActionPlan({
        sessionId: id,
        decision,
        question: message.content,
      });

      if (message.metadata?.kind === "introduction" && context.product?.url && !sharedState.last_extracted_content) {
        const introNav = await executeBrowserNavigation({
          userId,
          id,
          requestId,
          context,
          sharedState,
          intent: "PRODUCT_OVERVIEW",
          targetSection: "overview",
          customerQuestion: "Open the product page and summarize the visible sections and items.",
          actionPlan,
        }).catch(() => ({ success: false }));
        if (introNav?.success && introNav.result) {
          navigated = true;
          appendObservedSource(
            introNav.result.current_url,
            introNav.result.page_title,
            introNav.result.visible_section,
            introNav.result.extracted_content,
            introNav.result.headings || [],
          );
        }
      } else if (message.metadata?.kind !== "introduction" && decision.needsNavigation) {
        if (actionPlan.requiresConfirmation) {
          const confirmMsg = "This looks like a sensitive action (checkout, payment, or account change). Please confirm explicitly if you would like me to proceed, or ask me to keep exploring.";
          const confirmPayload = {
            schemaVersion: 1,
            status: "clarification",
            claims: [],
            requiresHuman: false,
            displayText: confirmMsg,
            speechText: confirmMsg,
            message: confirmMsg,
          };
          const savedConfirm = await store.appendAIReply(id, conversation.control_epoch, message.id, confirmPayload);
          if (savedConfirm) {
            broadcast(id, "conversation:message", savedConfirm);
            broadcast(id, "ai:response", savedConfirm);
            broadcast(id, "agent:response", buildOrchestratorEnvelope({ conversationId: id, browserSessionId, requestId, status: "clarification", intent: decision.intent, displayText: confirmMsg, speechText: confirmMsg, message: savedConfirm }));
          }
          return;
        }
        const navOutcome = await executeBrowserNavigation({
          userId,
          id,
          requestId,
          context,
          sharedState,
          intent: decision.intent,
          targetSection: decision.targetSection,
          customerQuestion: message.content,
          actionPlan,
        });
        if (navOutcome.success && navOutcome.result) {
          navigated = true;
          appendObservedSource(
            navOutcome.result.current_url,
            navOutcome.result.page_title,
            navOutcome.result.visible_section,
            navOutcome.result.extracted_content,
            navOutcome.result.headings || [],
          );
        } else if (
          !navOutcome.interrupted &&
          (decision.intent === "FILTER_ACTION" || decision.targetSection.startsWith("product:"))
        ) {
          const notFoundMsg =
            decision.intent === "FILTER_ACTION"
              ? navOutcome.error || "I couldn't find or apply that filter on this page. Only the currently displayed products are available here."
              : `I couldn't find that specific product on this page. Only the currently shown items are available here—please try another product name or ask about what's on screen.`;
          const notFoundPayload = {
            schemaVersion: 1,
            status: "clarification",
            claims: [],
            requiresHuman: false,
            displayText: notFoundMsg,
            speechText: toSpeechText(notFoundMsg),
            message: notFoundMsg,
          };
          const savedNotFound = await store.appendAIReply(id, conversation.control_epoch, message.id, notFoundPayload);
          if (savedNotFound) {
            broadcast(id, "conversation:message", savedNotFound);
            broadcast(id, "ai:response", savedNotFound);
            broadcast(id, "agent:response", buildOrchestratorEnvelope({ conversationId: id, browserSessionId, requestId, status: "completed", intent: decision.intent, displayText: notFoundMsg, speechText: notFoundPayload.speechText, message: savedNotFound }));
          }
          return;
        }
      } else if (message.metadata?.kind !== "introduction") {
        await store.updateBrowserState(userId, id, {
          last_customer_question: message.content.slice(0, 2000),
        }).catch(() => {});
      }

      broadcast(id, "agent:status", { sessionId: id, requestId, status: "GENERATING_RESPONSE" });
      broadcast(
        id,
        "agent:explaining",
        buildOrchestratorEnvelope({
          conversationId: id,
          browserSessionId,
          requestId,
          status: "explaining",
          intent: decision.intent,
          target_section: decision.targetSection,
        }),
      );

      const askAgent = async () => {
        const hasLiveObservation = sources.some((s) => s.id === "live-explore-1");
        const activeSources = hasLiveObservation
          ? sources.filter((s) => s.id === "live-explore-1" || s.kind === "human_statement")
          : sources;
        const freshFilterOrProduct =
          navigated &&
          (decision.intent === "FILTER_ACTION" || decision.targetSection.startsWith("product:"));
        const questionForAgent =
          message.metadata?.kind === "introduction" && hasLiveObservation
            ? "Introduce this website and clearly explain the main sections, products, or offerings visible on the opened page in friendly, natural conversational language."
            : message.content.slice(0, 2000);
        const res = await fetchImpl(`${agentUrl}/chat`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            question: questionForAgent,
            productName: context.product.name,
            sources: activeSources,
            history: freshFilterOrProduct ? [] : history,
            limitations: hasLiveObservation ? [] : (context.product.knowledge?.limitations || []),
          }),
          signal: AbortSignal.timeout(125000),
        });
        if (res.status === 429) {
          throw Object.assign(new Error("AI rate limit reached. Please wait a few seconds and try again."), { rateLimited: true });
        }
        if (!res.ok) throw new Error("Agent unavailable");
        return validateChatAnswer(await res.json(), activeSources);
      };

      let answer;
      try {
        answer = await askAgent();
      } catch (firstErr) {
        if (firstErr?.rateLimited) {
          broadcast(id, "session:error", {
            sessionId: id,
            requestId,
            code: "rate_limited",
            message: firstErr.message,
          });
          throw firstErr;
        }
        // Retry once with only the live scraped browser observation (compact payload) so the AI still explains it conversationally
        const liveOnly = sources.filter((s) => s.id === "live-explore-1");
        if (liveOnly.length && token) {
          const compactRes = await fetchImpl(`${agentUrl}/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              question: message.content.slice(0, 2000),
              productName: context.product.name,
              sources: liveOnly,
              history: history.slice(-2),
              limitations: [],
            }),
            signal: AbortSignal.timeout(45000),
          });
          if (compactRes.status === 429) {
            const rlErr = Object.assign(new Error("AI rate limit reached. Please wait a few seconds and try again."), { rateLimited: true });
            broadcast(id, "session:error", { sessionId: id, requestId, code: "rate_limited", message: rlErr.message });
            throw rlErr;
          }
          if (compactRes.ok) {
            answer = validateChatAnswer(await compactRes.json(), liveOnly);
          } else {
            throw firstErr;
          }
        } else {
          throw firstErr;
        }
      }
      if (
        answer.status === "unsupported" &&
        !navigated &&
        message.metadata?.kind !== "introduction" &&
        answer.intent !== "off_topic"
      ) {
        const navOutcome = await executeBrowserNavigation({
          userId,
          id,
          requestId,
          context,
          sharedState,
          intent: decision.intent,
          targetSection: decision.targetSection,
          customerQuestion: message.content,
        });
        if (navOutcome.success && navOutcome.result) {
          appendObservedSource(
            navOutcome.result.current_url,
            navOutcome.result.page_title,
            navOutcome.result.visible_section,
            navOutcome.result.extracted_content,
            navOutcome.result.headings || [],
          );
          answer = await askAgent();
        }
      }
      if (message.metadata?.kind === "introduction") {
        answer = answer.claims.length
          ? {
              ...answer,
              message: `Welcome! I'm MetaMate, your product guide. ${answer.message}`,
              requiresHuman: false,
            }
          : { ...answer, message: introductionGreeting, requiresHuman: false };
      }
      const displayText = answer.message;
      const speechText = toSpeechText(displayText);
      answer = { ...answer, displayText, speechText };
      const saved = await store.appendAIReply(
        id,
        conversation.control_epoch,
        message.id,
        answer,
      );
      if (saved) {
        broadcast(id, "conversation:message", saved);
        broadcast(id, "ai:response", saved);
        broadcast(
          id,
          "agent:response",
          buildOrchestratorEnvelope({
            conversationId: id,
            browserSessionId,
            requestId,
            status: "completed",
            intent: decision.intent,
            displayText,
            speechText,
            message: saved,
          }),
        );
      }
      if (
        saved &&
        answer.requiresHuman &&
        ["custom_pricing", "human_request"].includes(answer.intent) &&
        answer.intent !== "off_topic" &&
        message.metadata?.kind !== "introduction"
      )
        await handoff(
          userId,
          id,
          "Customer requested human assistance or custom pricing details.",
          "needs_confirmation",
          conversation.control_epoch,
        );
    } catch (err) {
      let fallbackPayload = null;
      if (
        !err?.rateLimited &&
        message.metadata?.kind !== "introduction" &&
        fallbackSources.length > 0
      ) {
        const live = fallbackSources.find((s) => s.id === "live-explore-1");
        const words = message.content
          .toLowerCase()
          .split(/\W+/)
          .filter((w) => w.length >= 3);
        const best =
          live ||
          [...fallbackSources]
            .map((s) => ({
              s,
              score: words.reduce(
                (acc, w) => acc + (s.text.toLowerCase().includes(w) ? 1 : 0),
                0,
              ),
            }))
            .sort((a, b) => b.score - a.score)[0]?.s;
        if (best) {
          const lines = best.text
            .split(/\n+/)
            .map((l) => l.trim())
            .filter(
              (l) =>
                l.length >= 20 &&
                !/^(Live website page visited:|Page title:|Visible section:|Headings:|Observed page text:|Structured products extracted|Verified browser action:|Workflow:|Workflow status:|Run status:)/i.test(
                  l,
                ),
            );
          const productLines = lines.filter((l) => l.startsWith("- "));
          let humanSummary = "";
          if (productLines.length > 0) {
            const formattedItems = productLines.slice(0, 3).map((l) => {
              const parts = l
                .slice(2)
                .split("|")
                .map((p) => p.trim())
                .filter(Boolean);
              const name = parts[0] || "";
              const pricePart = parts.find((p) => /^Price:/i.test(p));
              return pricePart ? `${name} (${pricePart.replace(/^Price:\s*/i, "")})` : name;
            });
            humanSummary = `I'm looking at ${best.label} right now. Some of the featured items include ${formattedItems.join(", ")}. Let me know which one you'd like me to open or explain in detail.`;
          } else {
            humanSummary = (lines.slice(0, 3).join(" ") || best.text)
              .replace(/\s*\|\s*/g, ", ")
              .slice(0, 600);
          }
          const quote = (lines[0] || best.text).slice(0, 250);
          if (quote.trim().length >= 10) {
            const cleanDisplay = humanSummary.slice(0, 800);
            fallbackPayload = {
              schemaVersion: 1,
              status: "supported",
              claims: [
                {
                  text: cleanDisplay,
                  citations: [
                    {
                      sourceId: best.id,
                      label: best.label,
                      url: best.url,
                      kind: best.kind,
                      capturedAt: best.capturedAt,
                      quote,
                    },
                  ],
                },
              ],
              requiresHuman: false,
              displayText: cleanDisplay,
              speechText: toSpeechText(cleanDisplay),
              message: cleanDisplay,
            };
          }
        }
      }
      const saved = await store.appendAIReply(
        id,
        conversation.control_epoch,
        message.id,
        fallbackPayload || {
          schemaVersion: 1,
          status: "unsupported",
          claims: [],
          requiresHuman: message.metadata?.kind !== "introduction",
          message:
            message.metadata?.kind === "introduction"
              ? introductionGreeting
              : "I could not verify an answer right now. Please retry or request a teammate.",
        },
      );
      if (saved) {
        broadcast(id, "conversation:message", saved);
        broadcast(
          id,
          "agent:response",
          buildOrchestratorEnvelope({
            conversationId: id,
            browserSessionId,
            requestId,
            status: fallbackPayload ? "fallback" : "error",
            message: saved,
          }),
        );
      }
      if (!fallbackPayload) {
        const errorText = err?.rateLimited
          ? err.message
          : "Unable to verify an answer right now.";
        broadcast(id, "agent:status", { sessionId: id, requestId, status: "ERROR", error: errorText });
        broadcast(
          id,
          "agent:error",
          buildOrchestratorEnvelope({
            conversationId: id,
            browserSessionId,
            requestId,
            status: "error",
            code: err?.rateLimited ? "rate_limited" : "agent_error",
            error: errorText,
          }),
        );
      }
    } finally {
      broadcast(id, "ai:thinking", { thinking: false });
      broadcast(id, "agent:status", { sessionId: id, requestId, status: "IDLE" });
      broadcast(
        id,
        "agent:thinking",
        buildOrchestratorEnvelope({
          conversationId: id,
          browserSessionId,
          requestId,
          status: "idle",
          thinking: false,
        }),
      );
    }
    });
  }
  return {
    async begin(userId, id) {
      const reserved = await store.reserveCallIntroduction(userId, id);
      if (reserved) {
        await store.queueBrowserDemo(
          userId,
          reserved.conversation.demo_session_id,
          { paused: true },
        );
        const task = answer(userId, id, reserved);
        pending.add(task);
        task.finally(() => pending.delete(task));
      }
      return { started: !!reserved };
    },
    setBroadcast(fn) {
      broadcast = fn;
    },
    setNotify(fn) {
      notify = fn;
    },
    handoff,
    async cancelBrowserAction(userId, id, actionId) {
      const access = await store.callAccess(userId, id);
      if (token && agentUrl) {
        await fetchImpl(`${agentUrl}/browser/cancel`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            conversation_id: id,
            browser_session_id: access.browser_session_id || id,
            action_id: String(actionId || ""),
          }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => {});
      }
      broadcast(id, "browser:status", {
        sessionId: id,
        actionId,
        status: "cancelled",
      });
      return { cancelled: true, actionId };
    },
    async navigateBrowser(userId, id, { targetSection = "overview", customerQuestion = "", intent = "NAVIGATE_TO_SECTION", requestId = randomUUID() } = {}) {
      return enqueueConversation(id, async () => {
        const context = await store.conversationContext(userId, id);
        if (context.conversation.current_handler_type !== "ai" || context.conversation.ended_at) {
          throw new Error("Browser automation is paused during human handoff.");
        }
        return executeBrowserNavigation({
          userId,
          id,
          requestId,
          context,
          sharedState: context.sharedState || {},
          intent,
          targetSection,
          customerQuestion: customerQuestion || `Navigate to ${targetSection}`,
        });
      });
    },
    async assist(userId, id, question) {
      const access = await store.callAccess(userId, id);
      if (access.participantRole !== "human")
        throw new Error("Human control is required.");
      const context = await store.conversationContext(userId, id),
        sources = buildChatSources(context);
      fallbackSources = sources;
      const response = await fetchImpl(`${agentUrl}/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          question,
          productName: context.product.name,
          sources,
          history: [],
          limitations: context.product.knowledge?.limitations || [],
        }),
        signal: AbortSignal.timeout(125000),
      });
      if (!response.ok) throw new Error("AI assistance is unavailable.");
      const answer = validateChatAnswer(await response.json(), sources),
        message = await store.privateAssistance(userId, id, answer);
      notify(userId, "ai:assist", message);
      return { message };
    },
    async accept(userId, id) {
      const result = await store.acceptHandoff(userId, id);
      if (result.ready) {
        if (result.message)
          broadcast(id, "conversation:message", result.message);
        broadcast(id, "human:joined", { userId });
      }
      return {
        ...result,
        conversation: await store.callSnapshot(userId, id, true),
      };
    },
    async resume(userId, id, cancel = false) {
      const access = await store.callAccess(userId, id);
      const result = await store.resumeAI(userId, id, { cancel });
      broadcast(id, "conversation:message", result.message);
      broadcast(id, "ai:resumed", {});
      return {
        conversation: {
          ...(await store.callSnapshot(access.customer_id, id)),
          participantRole:
            access.participantRole === "human" ? "former_human" : "customer",
        },
      };
    },
    emit(id, event, data) {
      broadcast(id, event, data);
    },
    async start(userId, input) {
      const result = await store.startCall(userId, input);
      await store.readyCall(result.id);
      if (input.bookingId) {
        await store.linkBookingToConversation(
          userId,
          input.bookingId,
          result.id,
        );
        const bookings = await store.listCustomerBookings(userId);
        const linked = bookings.find((b) => b.id === input.bookingId);
        if (linked?.assigned_owner_id) {
          notify(linked.assigned_owner_id, "booking:started", {
            conversationId: result.id,
            booking: linked,
          });
        }
      }
      return { conversation: await store.callSnapshot(userId, result.id) };
    },
    async book(userId, input) {
      const result = await store.createBooking(userId, input);
      if (result.assignedOwnerId) {
        notify(result.assignedOwnerId, "booking:assigned", {
          booking: result.booking,
        });
      }
      return { booking: result.booking };
    },
    async join(userId, id) {
      const result = await store.joinScheduledDemo(userId, id);
      if (result.delegateToAccept) {
        return this.accept(userId, id);
      }
      if (result.ready) {
        if (result.message)
          broadcast(id, "conversation:message", result.message);
        broadcast(id, "human:joined", { userId, proactive: true });
      }
      return {
        ...result,
        conversation: await store.callSnapshot(userId, id, true),
      };
    },
    async message(userId, id, input) {
      const result = await store.appendParticipantMessage(userId, id, input);
      if (result.created) {
        broadcast(id, "conversation:message", result.message);
        if (
          result.message.senderType === "customer" &&
          result.conversation.current_handler_type === "ai" &&
          agentUrl
        ) {
          const task = answer(userId, id, result);
          pending.add(task);
          task.finally(() => pending.delete(task));
        }
      }
      return {
        message: result.message,
        created: result.created,
        controlEpoch: result.conversation.control_epoch,
      };
    },
    async drain() {
      await Promise.allSettled([...pending]);
    },
    async end(userId, id,resolutionNote=null) {
      const access = await store.callAccess(userId, id);
      await store.endCall(userId, id,'Call ended',resolutionNote);
      if (token && agentUrl) {
        fetchImpl(`${agentUrl}/browser/session/close`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            conversation_id: id,
            browser_session_id: access.browser_session_id || id,
          }),
          signal: AbortSignal.timeout(3000),
        }).catch(() => {});
      }
      const analytics = await store.generateCallAnalytics(id).catch(() => null);
      const conversation = {
        ...(await store.callSnapshot(access.customer_id, id)),
        participantRole: access.participantRole,
      };
      broadcast(id, "call:ended", { conversation, analytics });
      return { conversation, analytics };
    },
  };
}
