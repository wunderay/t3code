# Codex

T3 Code runs OpenAI's Codex CLI on your environment and uses the CLI's own sign-in.

## Set up Codex

Click **Set up** next to Codex on the Welcome page, or select Codex in **Settings → Providers** and choose **Sign in**. T3 Code installs the Codex CLI if it is missing, then signs you in.

- **Same computer**: OpenAI's sign-in page opens in your browser. Sign in with your ChatGPT account and T3 Code updates.
- **Another device**: T3 Code shows a code. Open the link, enter the code, and sign in. The first time, turn on device code sign-in in your ChatGPT security settings.
- **API key**: Choose **Use API key** instead of **Sign in** and paste your key.
- **Your own login**: You can also run `codex login` on the environment's machine. To use a custom binary or `CODEX_HOME`, set **Command** or **Config folder** in a Codex provider's settings. See [provider setup](./install.md#providers).

## Use an existing Codex login

T3 Code can use your installed Codex and its existing login. To sign in or out from
the app, use **Sign in** in the instance's settings: T3 Code runs `codex login
--device-auth` on the environment's machine and shows its link and code. To use an
OpenAI API key beside that login, press **Add API key** in its settings, then **OpenAI
API key**; T3 Code passes the key to `codex login --with-api-key` in a folder of its own,
so threads can pick the login or the key in the model picker. A ChatGPT account connection takes no API key: add a Codex
instance with **Add Codex login** for one. [Provider setup](./install.md#providers)
covers installation and custom configuration.

If provider status checks time out on a slower machine, set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` in the server environment and restart. See [Provider check timeouts](./install.md#provider-check-timeouts).

## Use multiple accounts

Add another ChatGPT account in **Settings → Providers**, then select the account
from the thread's model picker. Compatible accounts can continue the same thread.
Connecting accounts through T3 Code leaves your CLI login unchanged.

You can also configure multiple CLI logins with a **shadow home** so work and personal accounts can continue the same threads:

### Multiple CLI logins

A shared config folder with separate account folders lets work and personal accounts continue
the same threads. The accounts share Codex sessions and configuration while keeping
their own login and available models.

In **Settings > Providers**, choose **Add provider**, select Codex, then **Add Codex
login**. On mobile, tap **Add Codex account**. T3 Code creates an **Account folder**
such as `~/.codex-personal-3f9a2c`, uses the shared **Config folder** and signs in
as above. On mobile, entering a folder when you add an account uses it as that
account's own **Config folder** instead.

To set one up by hand, keep your first account in `~/.codex`, sign the second into a
fresh directory with `CODEX_HOME=~/.codex_personal codex login`, then add a Codex
instance with **Configure manually**:

| Instance       | Config folder | Account folder      |
| -------------- | ------------- | ------------------- |
| Codex Work     | `~/.codex`    | _(leave empty)_     |
| Codex Personal | `~/.codex`    | `~/.codex_personal` |

![Settings → Providers with a Codex instance selected; its Config folder and Account folder fields are highlighted](./images/provider-instance-card.webp)

- Both instances must share the same **Config folder**. Keep the account folder fresh—don't copy your full Codex home into it.
- The second account needs file-based credential storage (`auth.json`); see [OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).
- Use a separate **Config folder** (no account folder) if you want completely isolated sessions.

To switch accounts mid-thread, pick another compatible Codex instance sharing the same **Config folder** from the model picker.

## Balance threads across accounts

Turn on **Balance Codex accounts** in **Settings → Threads → Usage limits**. The model
picker then shows your Codex accounts as one, and each message goes to the signed-in Codex account with the most usage left for its
model: the one whose tighter 5-hour or weekly window has the most left, with the
sooner reset breaking a tie. Accounts that report no limits come after those with
usage left; accounts out of usage are skipped. The readings are the ones
**Usage → Limits** shows.
Threads that agents start without naming a model follow the same setting; scheduled
tasks run on the account they were saved with. Once a thread has started, its messages
only go to accounts that continue its conversation.

Leave the picker on **Automatic** to [spread local subagents across accounts](./subagents.md#share-work-across-accounts). Pick a specific account to keep the turn and its same-provider children together.

When a thread hits a usage limit, its notice offers **Continue on** the account with
the most usage left. An account that shares the thread's Codex home continues the
same conversation. One with its own home receives the thread's messages, without
the agent's reasoning or tool state.

To skip the click, turn on **Switch accounts at usage limits** in the same settings
section. A thread that stops at a limit then continues by itself on the account with
the most usage left, and the thread shows **Resumed
thread** where it moved. When every account is out of usage, the thread waits
as before: for the reset if **Resume after usage limits** is on, otherwise for you.

## Connect a ChatGPT account

Use the Codex CLI sign-in above for a better experience. It gives you Fast and Ultrafast speeds, image generation, audio input on models that support audio, Codex subagents, and your 5-hour and weekly usage limits in T3 Code, all with your same ChatGPT subscription. A ChatGPT account connection runs T3 Code's own copy of Codex without those features. Connections you made earlier keep working.

To move a connection to the Codex CLI on web or desktop, open it in **Settings → Providers** and choose **Switch** under **Switch to Codex CLI**:

- Finish running threads first. Switching stops them, keeps thread history, and continues each thread in a new session from a summary.
- The main Codex provider uses the Codex CLI sign-in on that environment. It may be a different account or an API key, so check the account on the page before you start a turn. If the CLI is missing or signed out, install it and sign in on the same page.
- Other connections keep their own account folder and CLI sign-in.
- Choose **Switch back** on the same page to return to the ChatGPT connection.

To add a connection anyway, open **Settings → Providers → Add provider → Codex** and choose **Connect a ChatGPT account instead**. On mobile, choose **ChatGPT** in **Add provider**.

- **Usage limits**: **Manage usage** opens shared usage and credits in ChatGPT.
- **Remote sign-in**: If sign-in doesn't return automatically, paste the full `localhost` redirect URL into the sign-in panel.
- Signing out stops running threads while preserving history.

## Features and options

- Choose **Persistent** under **Reasoning** in the model picker to let Codex work longer on a task. This can use up your limits faster. Choose another level to turn it off. Only models and accounts that offer Persistent show it.
- **Default reasoning**: New threads and delegated tasks start at `model_reasoning_effort` from `config.toml` when the model offers that level. Otherwise they use the model's own default. A level you choose or save as a default in T3 Code wins.
- **Image generation**: Supported when your Codex version, model, and account allow it. If disabled in Codex config, add `-c features.image_generation=true` to the instance's **Launch arguments** (applies to new sessions).
- To generate audio, type `$sound` in a Codex thread, select **Sound**, and describe the clip. Try “Make a five-second stereo loop of rain falling on a tent.” T3 Code saves the WAV in the thread. Open it to play or download it. The Sound plugin must be installed and enabled for the Codex account on that environment.
- **Async questions**: Codex can ask a question while continuing to work; answer in the question panel (steers the active turn or starts a new one) or dismiss it without sending.
- **App access approvals**: Respond to external app access requests directly in chat (one-time, session, or permanent depending on the tool).
- **MCP OAuth sign-in**: Open **Settings → Tools**, select **Sign in** next to the server, approve in your browser, and paste the final redirect URL into **Finish sign-in** (requires provider management permission).
- **Daybreak**: Models with cyber access programs show a **Cyber Access** option (`Standard` or `Daybreak`, initialized from `daybreak = true` in `config.toml`).
- **Usage limits**: Limit stops display the exhausted window, reset time, and (on workspace plans) whether credits or spend limits need adjustment.
- **Feedback to OpenAI**: Send `/feedback <description>` in an existing Codex thread to upload conversation and Codex logs to OpenAI.

## OpenAI Chrome extension

Using your signed-in Chrome profile via [OpenAI's Chrome extension](https://learn.chatgpt.com/docs/chrome-extension) requires a browser connection for the Codex thread. For remote environments, forward the remote page's port or use a reachable URL—T3 Code's built-in preview browser uses its own separate session.
