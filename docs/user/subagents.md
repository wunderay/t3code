# Subagents and delegation

T3 Code supports running parallel agents—either spawned natively by a provider or delegated through T3 Code's orchestration tools—so a parent thread can split up research, implementation, or reviews across models, worktrees, or machines.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                        | Interactive?                                | Where approvals go                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| **T3-delegated subagent**    | Agent calls `delegate_task` (supports choosing another provider/model, an isolated git worktree, or a [linked machine](./remote-access.md#link-another-environment)) | Yes—has its own composer                    | In the child thread (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, Grok Build, GitHub Copilot, Antigravity, fx, or Pi                                                                              | Read-only—message the parent thread instead | Bubbles up to the parent thread with the subagent's name |

> Tip: Type `@` and part of a model name (such as `@opus` or `@opus:opencode`) in your prompt to tell the agent which model to delegate to without changing the current thread's model.

## Share work across accounts

Turn on **Balance Codex accounts** or **Balance Claude accounts** in **Settings → Threads → Usage limits**. Select **Automatic** in the model picker. On a phone, open the selected model’s options and turn on **Automatic**. The switch appears when a second login can run the model.

When another login can run the same model, T3 uses delegated subagents for local work. It spreads them across compatible accounts, starting with the least busy. With three idle accounts, for example, the first two children can use the other two logins. An account with no usage left for that model is skipped.

Pick an account to keep that turn's same-provider children on it, or name an account for a specific child. The CLI also keeps a login you name with `t3 thread start --provider` and `--model` for that first turn. Choose **Automatic** again to resume sharing. Running children keep their original accounts.

When you edit a queued message, choosing a login or **Automatic** applies to that message and its children. A text-only edit keeps the previous choice. The live turn keeps its own account.

**Send now** keeps the queued choice when it restarts a turn on another login. If you change between a named account and **Automatic** on the same login, the message runs next in its own turn. This keeps the current turn’s subagents running.

## Sandbox a local child

With **Thread isolation** enabled on the host, ask for a sandboxed child even if the parent has opted out. The agent can pass `sandbox: true` to `delegate_task`. The child keeps the parent's folder and network choices and starts only if T3 can sandbox it. Without that option, the child inherits the parent's choice.

Use `isolation: "worktree"` for a separate Git checkout. You can combine it with `sandbox: true` or run a sandboxed child in the shared checkout.

## Follow and manage subagents

- Expand the work duration, open the card that counts the subagents, and select one to see its timeline. On mobile, you can also tap the agent count beside the collapsed duration to open **Agents**.
- **Side panel vs. main view**: On web and desktop, subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Fewer status updates**: Turn on **Settings → Labs → Fold background updates** on each device to fold short subagent and pull request updates once a newer reply replaces them. Answers to your messages and longer updates stay in view.
- **Stopping & archiving**: Pressing **Stop** on a parent thread also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent thread.
- **Deleting**: On web and desktop, open the subagent in the main view and choose **Delete** from its title menu. On mobile, touch and hold a finished subagent in **Agents** and choose **Delete**.
- **Permissions**: A delegated subagent can never exceed its parent thread's [permission mode](./permission-modes.md).
- **Speed**: `service_tier` in Codex's `config.toml` does not turn on Fast or Ultrafast for a task on a different model than its parent. Those speeds need the agent to pick them, or you to save them with your default or fallback model.
- **PR watching**: Subagents cannot watch pull requests—the parent thread watches PRs instead.
- **Linked machines**: Delegating to a linked machine runs a regular thread on that host and wakes the parent when done; you can watch it live (read-only) without pairing directly ([Read a linked machine's threads](./remote-access.md#read-a-linked-machines-threads)).
