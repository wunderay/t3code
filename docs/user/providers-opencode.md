# OpenCode

Run OpenCode **1.14.19+** or **OpenCode 2.0.18+** in T3 Code. Install and authenticate OpenCode on the server machine, then enable it in **Settings → Providers** (see [provider setup](./install.md#providers)).

## OpenCode 1.x vs. 2.x

T3 Code detects your installed version automatically. OpenCode 1.x has **Limited support**.

- OpenCode 2 ships as a separate package (`@opencode/cli`, e.g. `npm install -g @opencode/cli`). T3 Code's update button upgrades your installed package without switching 1.x to 2.x.
- Do not run 1.x and 2.x side by side on the same machine—OpenCode 2 converts the shared database on first run. Existing 1.x threads continue on 2.x.

## Local or external server

- **Managed local server** (default): Leave **Server URL** empty. Uses your configured password, `OPENCODE_SERVER_PASSWORD`, or a generated password.
- **External server**: Set **Server URL** and password in provider settings (does not forward local `OPENCODE_SERVER_PASSWORD`).
- **Updating a local service**: When **Server URL** points to a local OpenCode background service (using its exact host/port—`127.0.0.1` for `0.0.0.0`, `[::1]` for `[::]`, not `localhost`), T3 Code upgrades the CLI and restarts the service (interrupting active turns; configure service env vars with `opencode service set env <name> <value>`). Other external servers must be restarted manually.

## Compaction, approvals, and catalog refresh

- **Compaction**: Send `/compact` manually, or configure `compaction` (`auto`, `buffer`, `keep.tokens`) in `opencode.json` on OpenCode 2.
- **Approvals**: Follows [permission modes](./permission-modes.md); **Auto** behaves like **Supervised**. Reading `.env` / `.env.local` asks for approval in restricted modes (`.env.example` is allowed). **Allow for workspace** applies across all OpenCode sessions sharing that workspace—use **Allow once** on shared servers.
- **Refreshing config**: Click **Refresh provider status** (web/desktop) or **Refresh models** (mobile) after auth/config changes. Local helper caches clear after 30 seconds of inactivity; external servers may need a restart. Project-specific models in `opencode.json` load when opening that project's model picker.

## Local Ollama models

When the selected model comes from an Ollama provider in your OpenCode config whose base URL is on the server machine (for example `http://127.0.0.1:11434/v1`), T3 Code starts `ollama serve` if Ollama is not running and loads the model before sending your message. Set **Ollama binary path** if `ollama` is not on `PATH`.

While the model is live, a power button beside the composer's model picker (web and desktop) and a row on the OpenCode provider card in **Settings → Providers** unload it; Ollama keeps running. If T3 Code started Ollama, both places also offer **Stop Ollama**, which stops that server, ending any other app's use of it. T3 Code never stops an Ollama it did not start. Ollama also unloads an idle model on its own after its keep-alive time.

## Other local model servers

For a model from any other provider in your OpenCode config whose base URL is on the server machine (for example llama-swap at `http://127.0.0.1:8080/v1`), set **Local model server command** to the command that starts that server, with any path that has spaces in double quotes. When the address does not answer, T3 Code runs the command, waits for the address to answer, then sends your message; the server loads the model itself. Leave the command blank to start nothing.

**Unload local models after** is the number of minutes after the last turn (default 10, 0 for never) before T3 Code asks the server to unload its models through llama-swap's `POST /api/models/unload`. A server without that API is stopped instead, if T3 Code started it. The power button and the Settings row work as they do for Ollama; unloading frees every model on that server.
