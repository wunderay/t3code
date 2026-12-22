# Development

## First checkout

Install [Vite+](https://viteplus.dev/guide/) (`vp` provides the pinned Node version from `package.json`):

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

On Windows, clone with long paths enabled so `.repos/` checks out cleanly:

```powershell
git clone -c core.longpaths=true https://github.com/pingdotgg/t3code.git
```

From the repository root:

```sh
vp i
vp run dev
```

Open the pairing URL printed by the dev runner (the bare origin does not authenticate a new browser). Prefer a container? See [Dev container](./01_devcontainer.md).

## Forge mirror (optional)

GitHub is the source of truth; [source.tanstack.com/@pingdotgg/t3code](https://source.tanstack.com/@pingdotgg/t3code) is a two-way mirror for parallel agent work:

```sh
git remote set-url origin https://source.tanstack.com/@pingdotgg/t3code.git
git remote add github https://github.com/pingdotgg/t3code.git
src auth login --web && src auth setup-git
```

With `origin` on the mirror, use `src` instead of `gh`. PRs into `main` still merge on GitHub, and numbers can differ between forges—use the GitHub number in text that reaches GitHub.

## Running dev servers

- `vp run dev` (server + web), `vp run dev:desktop` (Electron), `vp run dev:server`, `vp run dev:web`. See [apps/mobile/README.md](../../apps/mobile/README.md) for mobile.
- To hot reload a trusted worktree in the desktop app you already have open, run `vp run dev:web` in that worktree and paste its **Local** URL into **View → Use Custom Frontend…**. This starts only Vite. The checkout needs the desktop frontend plugin in its Vite config and a compatible desktop bridge and server API. Leave T3 Connect settings unset to inherit the desktop build’s public configuration. See [custom frontends](../user/custom-frontends.md) for LAN and Tailscale setup, verification and recovery.
- Pass flags directly after the task name (e.g. `vp run dev --home-dir /tmp/t3code-dev`, `--browser`).
- **State and ports:** Linked worktrees default to `<worktree>/.t3/userdata` (outranking `T3CODE_HOME`) and seed on first start from a read-only snapshot of `~/.t3/userdata/statev2.sqlite` when it is at most 500 MiB (`--no-seed` or `T3CODE_DEV_SEED=0` skips; `vp run migrate-dev-db` refreshes manually). Plain clones and the main checkout default to `~/.t3/dev`. Never point a dev server at `~/.t3/userdata`. Read actual ports from `[dev-runner]` output (`T3CODE_PORT_OFFSET` / `T3CODE_DEV_INSTANCE` override).
- **Resource monitor:** First start builds `native/resource-monitor` via Cargo when missing; without Rust, dev starts without process telemetry.
- **Sharing:** `vp run dev --share` exposes the web port over Tailscale and prints a pairing URL. Add `--built` to serve `apps/web/dist` via `vp build --watch` (no HMR, faster over slow links). Never set `VITE_HTTP_URL` or `VITE_WS_URL` in dev—Vite proxies `/api` and `/ws` single-origin.
- **Startup profiling:** `vp run profile:startup` captures the first 20 s of Node processes under `.t3/startup-profiles/<timestamp>`.

### Measure history reads locally

Set `T3CODE_DEBUG_HISTORY_READS=1` in the **server process** environment and restart that server. For a managed service, put the line in `service.env` under its T3 home. Only the exact value `1` enables the probe. Unset it and restart to stop. Existing files remain on disk.

Each minute and on clean shutdown, the server appends one aggregate to `debug/history-reads.ndjson` next to the database, with up to three numbered backups at 4 MiB per file. The probe has no upload path. It keeps source thread IDs in memory for a batched read-only lookup. It writes no IDs, titles, search terms, commands, tool names or content.

- `requests` counts calls by route. `open` counts accepted client open signals and skips receipt replays and plain read marks. Windows, snapshots, history and work pages can load automatically.
- `groups` counts rows by route, item kind, source thread (root, fork or subagent), item age and thread inactivity. Both ages use last update time. Inherited rows count against their source. Tasks delegated from a linked environment count as subagents. If the thread changed after the first read in a group, inactivity is unknown.
- `outputs` counts command and tool rows with output present on detail requests, completed command subscriptions and exports. Completed command subscriptions include guest reads and count the text returned. Results can be clipped. Keep exports separate. Agent rows count after response limits, task result lookups count internal reads, and handoffs count selected rows before delivery.
- Check `droppedRows`, `lostIntervals`, missing time ranges and unknown groups before using a low count. The probe limits each batch to 4,096 distinct counter keys. It cannot see local cache hits, prove a person read an output, or establish that deletion is safe.

### Replay provider

`vp run dev` registers `Replay (dev)` ([dev-replay-agent.ts](../../apps/server/scripts/dev-replay-agent.ts)), a local ACP agent that streams recorded transcripts without calling a paid model. Add scenarios under `SCENARIOS` pointing at a generic ACP fixture (`registry_transcript.ndjson`) or a file in `apps/server/scripts/dev-replay`.

Subagents and background shells only exist on ACP v2. To see them, add another local ACP agent in Settings → Providers with command `node` and arguments `apps/server/scripts/dev-replay-agent.ts --acp-v2` (absolute path), then pick its `Subagents` or `Background shell` model.

### Reusable dev credential

Only use this on a hostname where you trust every service (browsers share cookies across ports on the same hostname). Generate one secret once and put it in the main checkout's gitignored `.env` (which `t3.json` links into worktrees):

```sh
openssl rand -hex 32
# Add to .env: T3CODE_DEV_AUTH_TOKEN=<value>
```

Restart `vp run dev --share` and open its printed pairing URL once per browser profile. Never commit or publish the token or startup URLs. Desktop and non-dev servers ignore it; see [environment auth](../internals/04_environment-auth.md#reusable-dev-credential).

## Checks

- `vp run check:changed` — CI's fast checks for your branch (format, lint, knip, i18n catalogs, lint and type check of the affected packages, nearby tests, and React Compiler coverage).
- Focused iteration: `vp test run <files>`, `vp run check <paths>`, `vp run knip:check`, `vp run lint:mobile`.
- `apps/web` uses real Chromium (`*.browser.test.{ts,tsx}`) for DOM/React tests (no jsdom) and Node for `*.test.ts`.
- `vp run check` is the one static check: format, lint, type errors and the Effect rules in Oxlint's type-aware pass, plus `astro check` for `apps/marketing`. Pass paths to check part of the workspace. It runs `effect-tsgo vp check`, the Effect build of Oxlint; stock `vp lint` and `vp check` reject the config's `effecttsgo` plugin. On Windows, open the workspace through WSL for VS Code's `.vscode/tsdk/tsgo`.

## Desktop artifacts

Unsigned local builds write to `release/`:

```sh
vp run dist:desktop:dmg
vp run dist:desktop:linux
vp run dist:desktop:win
# Linux ARM64: vp run dist:desktop:artifact --platform linux --target AppImage --arch arm64
```

Run `vp run dist:desktop:artifact --help` for `--arch`, `--signed`, and `--keep-stage`.

### Linux AppImage prerequisites

Build on Linux (the browser-secret helper links against `libsecret`). Install Rust stable (`rustup`), C/C++ build tools, `libsecret` dev headers, `pkg-config`, ImageMagick, and Electron runtime libs (`gtk3`, `nss`, `alsa`, `gbm`):

```sh
# Ubuntu 24.04 / Debian 13 (on 22.04/Debian 12 use libgtk-3-0 and libasound2)
sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1

# Fedora
sudo dnf install gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm

# Arch
sudo pacman -S base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

### macOS DMG prerequisites

Install Xcode Command Line Tools (`xcode-select --install`) and Rust. For cross-arch/universal builds:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

### Windows installer prerequisites

The installer builds on Linux too, as release CI does, which needs no Python, Visual Studio or Windows Rust toolchain. From WSL, the Avalon dev container or any Linux machine with this repository set up, install [cargo-xwin](https://github.com/rust-cross/cargo-xwin), clang, lld, llvm (for `llvm-lib`), the libsecret headers and the Rust target, then run `vp run dist:desktop:win:x64`:

```sh
sudo apt-get install clang lld llvm libsecret-1-dev pkg-config
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
```

cargo-xwin downloads the MSVC runtime and Windows SDK itself. A Linux build skips the native-load checks that need a Windows host. For WSL support, build the Linux CLI archive in the same shell first (`patchelf` is also needed; `<version>` is `apps/desktop/package.json`'s) and pass it in:

```sh
sudo apt-get install patchelf
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml
cargo build --locked --release --manifest-path native/coordinator/Cargo.toml
mkdir -p release/cli/resource-monitor release/cli/coordinator
cp native/resource-monitor/target/release/t3-resource-monitor release/cli/resource-monitor/
cp native/coordinator/target/release/t3-coordinator release/cli/coordinator/
node apps/server/scripts/cli.ts build-exe
node scripts/build-cli-archive.ts --platform linux --arch x64 --version <version> \
  --resource-monitor-dir release/cli/resource-monitor \
  --coordinator-dir release/cli/coordinator --output-dir release/cli
vp run dist:desktop:win:x64 --wsl-runtime release/cli/t3-<version>-linux-x64.tar.gz
```

To build on Windows itself, install Rust, Python 3, and Visual Studio Build Tools (**Desktop development with C++**, Windows SDK, MSVC build tools, Spectre-mitigated libraries), then add the Rust target:

```powershell
rustup target add x86_64-pc-windows-msvc   # or aarch64-pc-windows-msvc
```

WSL support also requires passing the Linux CLI archive via `--wsl-runtime`; see [release runbook](./03_release.md#windows-payload-topology-and-update-validation). For signing and macOS passkeys, see [release](./03_release.md) and [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Updating a local Windows install

For an unattended update, enable **Restart when idle** in Settings → Maintenance and leave a single window unfocused. `scripts/update-desktop.ps1` waits for the app to confirm an idle shutdown. If it cannot confirm one within `-StopTimeoutSec` (default one hour), the script records `deferred` in `result.json` and leaves the install alone. The same safeguard applies to rollback (`rollback_deferred`). A closed app needs no handshake.

After shutdown, the script backs up the build and database, installs a `server.asar` (including its adjacent `.unpacked` folder if present) or a full installer, then restarts the app. If the new server does not answer, it tries to restore the backup. The script never sends a prompt to resume a thread. It lists interrupted threads as `stalled` in `result.json`. Use `-Detach` when running from inside the app so the update outlives the calling thread.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/update-desktop.ps1 -ServerAsar <path>\server.asar -Detach
powershell -ExecutionPolicy Bypass -File scripts/update-desktop.ps1 -Installer release\T3-Code-<version>-x64.exe -Detach
```

To leave the install untouched, stage the matching `server.asar.unpacked` and then rename the finished archive to `server.asar.next` in `~/.t3/userdata/patches/<installed version>/`. Close the window and choose **Restart when idle** to minimize and wait for the tools to finish once, or **Quit and stop all** to end local work immediately. An idle restart requires one unfocused window and a quiet minute. The original server stays up until then. The next launch promotes the patch to `server.asar` and uses its server and web client. Remove the patch folder to go back. A different installed version ignores it. Desktop shell changes require a desktop build.

Settings → Maintenance has a maintenance agent that does this on its own. When a turn, a session or the server itself fails, the desktop shell starts Codex CLI or Claude Code (outside the server, so it still runs when the server cannot start) in a new `t3code/maintenance-*` worktree of the Avalon checkout; its prompt is `agentPrompt` in `apps/desktop/src/window/maintenanceAgent.ts`. When it reports a fix and has built `apps/server/dist`, the shell writes that build into the installed `server.asar` as `patches/<version>/server.asar.next`, moved into place at the next start, and restarts: at once if the server was down, otherwise when idle. Each run's prompt and output are in the app's `repairs/reports` folder. `apps/desktop/scripts/maintenance-drill.ps1` sends a harmless task down the same path. Remove a patch folder's `server.asar.unpacked` with Explorer or `rmdir`: it is a junction to the install.

Each run writes `update.log` and `result.json` under `~/.t3/updates/<time>`; the two newest keep their backups. The thread check needs a `t3` with `thread list --all`; with an older one the script still updates and leaves continuing to the server. A full installer replaces `srt-win.exe`, so thread isolation may need **Set up** again.
