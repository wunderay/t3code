export function classify(message: string, failureClass = "") {
  if (
    /^(?:operation |request |turn )?cancel(?:led|ed) by (?:the )?user[.!]?$/iu.test(message.trim())
  )
    return "user-cancelled";
  if (/Codex app-server was retired and accepts no new work/i.test(message)) return "codex-retired";
  if (/per-exec deny: .*could not be stamped/i.test(message)) return "sandbox-deny";
  if (failureClass === "usage_limit" || /quota|usage limit|rate.?limit/i.test(message))
    return "usage-limit";
  const status = message.match(
    /\b(400|401|402|403|404|408|409|413|422|429|500|502|503|504)\b/u,
  )?.[1];
  if (status) return status;
  if (/auth|sign[ -]?in|log[ -]?in|api[ _-]?key|invalid password/i.test(message))
    return "authentication";
  if (/permission denied|access denied/i.test(message)) return "permissions";
  if (
    /network|offline|time[ds]? ?out|disconnected|failed to fetch|ECONNRESET|ECONNREFUSED/i.test(
      message,
    )
  )
    return "connection";
  if (
    /TypeError|ReferenceError|RangeError|SyntaxError|cannot read propert|is not a function/i.test(
      message,
    )
  )
    return "runtime";
  if (
    /invariant|internal error|unexpected (token|error)|crash|unhandled|exception|malformed|invalid (response|payload)|decode|corrupt/i.test(
      message,
    )
  )
    return "internal";
  return "unknown";
}
