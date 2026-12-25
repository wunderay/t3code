import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

// Keep cloud routing metadata off the wire. Only the bridge can mark an external prompt.
export const cloudPrompts = new WeakMap<SDKMessage, string>();
export const cloudSessions = new WeakMap<SDKMessage, string>();

export function claudeProviderCard(message: SDKMessage) {
  const prompt = cloudPrompts.get(message);
  const session = cloudSessions.get(message);
  const card = (
    title: string,
    body: string,
    level: "info" | "warning" | "error" = "info",
    kind: "prompt" | "notice" | "refusal" | "activity" = "notice",
    details?: string,
  ) => ({
    title,
    message: body,
    level,
    providerCard: {
      kind,
      ...(details ? { details } : {}),
      ...(session && /^session_[a-zA-Z0-9_-]+$/.test(session) ? { claudeSessionId: session } : {}),
    },
  });
  if (prompt) return card("From Claude Code", prompt, "info", "prompt");
  if (message.type === "conversation_reset")
    return card("Conversation reset", "Claude Code started a new conversation.");
  if (message.type !== "system") return;
  switch (message.subtype) {
    case "model_refusal_no_fallback":
    case "model_refusal_fallback": {
      const stopped = message.subtype === "model_refusal_no_fallback";
      const details = [
        message.original_model,
        message.api_refusal_category,
        message.api_refusal_explanation,
      ]
        .filter(Boolean)
        .join("\n");
      return card(
        stopped ? "Message flagged" : "Model fallback",
        message.content?.trim() ||
          (stopped
            ? "Claude declined this request. Revise your message or start a new session."
            : "Claude switched models."),
        "warning",
        stopped ? "refusal" : "notice",
        details,
      );
    }
    case "informational":
      if (
        message.level === "info" ||
        !message.content ||
        (message.level === "notice" &&
          message.content.startsWith("Stop says: ") &&
          message.prevent_continuation !== true)
      )
        return;
      return card(
        message.level === "suggestion" ? "Suggestion" : "Claude Code",
        message.content,
        message.level === "warning" ? "warning" : "info",
      );
    case "notification":
      // The speed notice accounts for later Fast replies and only announces a refusal once.
      if (message.key === "fast-mode-overage-rejected") return;
      return card(
        "Claude Code",
        message.text,
        message.priority === "high" || message.priority === "immediate" ? "warning" : "info",
      );
    case "permission_denied":
      return card("Permission denied", message.tool_name, "warning");
    case "mirror_error":
      return card("Sync failed", message.error, "error");
    case "session_writes_lost":
      return card("Session data could not be saved", message.error_code, "error");
    case "plugin_install":
      return card(
        "Plugin installation",
        [message.name, message.status].filter(Boolean).join(" - "),
        message.status === "failed" ? "error" : "info",
        "activity",
        message.error,
      );
    default: {
      // Only display explicit user-facing notice fields, never raw protocol frames.
      const subtype = String(message.subtype);
      if (
        !/(notice|warning|error|alert|banner|notification)$/.test(subtype) ||
        subtype === "task_notification"
      )
        return;
      const body = ["message", "text", "content", "summary"]
        .map((key) => Reflect.get(message, key))
        .find((value) => typeof value === "string" && value.trim());
      if (body)
        return card(
          subtype.replaceAll("_", " "),
          body,
          /warning|error|alert/.test(subtype) ? "warning" : "info",
        );
    }
  }
}
