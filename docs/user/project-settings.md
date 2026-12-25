# Settings and project overrides

T3 Code separates **device preferences** (saved on each browser/device, like Appearance and Confirmations, and [synced across your devices](#sync-across-devices)) from **server settings** (stored on each environment, like Threads, Worktrees, and Source control).

## Sync across devices

Device preferences such as fonts, chat width, confirmations, diffs, and voice options can follow you to your other devices. Sync is off until you choose the hosts: in **Settings → General → Sync**, turn on each host you want to sync with. Every host starts off, including ones you pair later. Each host keeps a copy, and the newest change wins. On web and desktop, themes (with your custom and imported ones), the background image with its framing, and the notification mode sync too; each device still asks for its own permission to notify. A host keeps the background image its settings name, of up to 16 MB; a new one replaces it only once settings naming the new one arrive, so a device that drops out halfway leaves the old one in place. Before a new background goes to your hosts, the device shows its size and asks; a device that receives one asks before downloading it and keeps its current background until you agree. Declining on the sending device keeps the background on that device only. Either question offers **Don't ask again on this device** (on mobile, **Always sync** or **Always download**); **Ask again** under Sync, or **Ask again before moving backgrounds** on mobile, turns the questions back on. Only changed settings travel: a device sends the ones you changed, and a host sends its devices only the entries that changed. Microphones, browser profiles, and a custom search URL stay on each device. Mobile syncs the preferences it shares with web and desktop under **Settings → General → Sync my settings with these hosts**, and the background image, which it shows behind the chat and sets in **Settings → Appearance → Background** (brightness, contrast, saturation and tiling show only on web and desktop); its own themes stay on the phone.

- **First sync:** a device takes the host's saved value for every setting it has never synced, replacing what it had. If you want to hold on to a setting, keep it on the device first.
- **Settings sync group:** a host shares these preferences and its background image only with its settings sync group, and refuses synced changes from anyone else. The group starts with the host's own desktop app, the link the host prints at startup, and T3 Connect devices of the account the host is linked to. A member adds any other client with **Include in my settings sync** in **Settings → Connections → Authorized clients** (on mobile, in that client's menu under the environment's access settings). Others who may change the host's settings still cannot see or change the group's preferences.
- **Turning sync off** stops syncing; it does not delete the copies already on the host or on your other devices.

To keep a setting different on one device, point at it in Settings on web or desktop and choose the laptop icon; for themes it sits beside the **Themes** heading. **Settings → General → Sync** lists the settings this device keeps to itself; **Use synced value** brings one back. On mobile, turn a setting off under **Settings → General → Sync with your other devices**.

## Scope and inheritance

Use the **"Applying settings for …"** selector at the top of Settings (web/desktop) or the header filter (mobile) to choose which **environment(s)** and **project** you are editing:

- **All environments**: Bulk-edits every currently connected environment (offline environments keep their values). Controls show **Mixed** where environments disagree. A model is saved only on the environments that have it.
- **Project scope**: Creates a project override for that setting without changing environment defaults. Settings that cannot be overridden appear read-only.
- **One repository on several machines** is one project here, even if the sidebar keeps all copies separate. Only a checkout you set to **Keep separate** yourself stays its own project. **Project settings** on a copy the sidebar keeps separate opens that copy alone, also when more machines get the project later.
- **Inheritance order**: `Project override` → `Environment setting` → `t3.json` in the repo → `Built-in default`. Leave a setting on **Inherit** to defer to the next tier.
- Click the **layers icon** beside a server setting to inspect its inheritance chain, jump to overriding projects, or **Reset all** back to the environment default.
- Where environments disagree, the same menu groups them by value. **Apply to all** copies a group's value to every other connected environment.
- **Per-project providers**: With a project selected in **Settings → Providers**, toggling a provider enables or disables it for that project only (in either direction). Running turns finish; no new turns start on a disabled provider.

## Pin and archive projects

- **Pin**: Pinned projects sort first in project pickers, the command palette, the sidebar filter, and mobile (`mod+shift+p` on a highlighted row, or **Settings → Projects**).
- **Archive**: Archive finished projects in **Settings → Projects** (mobile: **Settings → Projects → Organize**). Archived projects leave pickers while keeping their threads, settings, and files; unarchive anytime from Settings.
- Pinning or archiving a project that exists on multiple machines requires all of those machines to be connected.

## Project icons and multi-repo projects

- **Icons**: In **Settings → Projects**, set an icon, emoji, monogram, or image (applies across checkouts). Without one, T3 Code generates a two-character monogram (or single CJK character) from the project name.
- **Multiple repositories**: See [Projects with several repositories](./multi-repo-projects.md).

## Worktree settings

Configure worktrees in **Settings → Worktrees** (environment default or project override):

- **Projects inside another repository**: A project folder that sits inside a repository without being committed to it can't start a worktree; T3 Code names that repository's root instead of checking out the whole parent tree. Add the repository root as the project, or run `git init` in the folder and create an initial commit.

- **Branch naming**: Choose a static prefix (default `t3/`), model-selected semantic prefix (`feat/`, `fix/`), or custom instructions. With a static prefix, a thread or task that already has a title gets its branch name from that title. Falls back to the temporary branch name if generation fails or collides.
- **Submodules** (under Advanced): Defaults to recursive checkout; set to **Top level only** or **Skip** (or `"worktreeSubmodules"` in `t3.json`) for repos with heavy nested submodules.
- **Sparse checkout**: Set `"worktreeSparsePatternsPath"` in `t3.json` to a repo-relative file of Git sparse-checkout patterns (non-cone syntax; requires Git 2.35+; enables `extensions.worktreeConfig`). A project inside a larger repository (a monorepo package) can set it in its own `t3.json`, relative to its folder: the patterns then cover only that folder, and the rest of the repository is checked out as the project's checkout has it. Set Submodules to **Skip** if you don't want submodules initialized under excluded paths.
- **Worktree location** (per machine): Set an absolute path (e.g. `D:\worktrees` or `~/worktrees`) to store new worktrees elsewhere. Existing worktrees stay where they are; cleanup covers both folders.
- **Fast worktree checkout (macOS beta)**: Enable **Settings → Labs → Fast worktree checkout** (Git 2.42+) to clone new worktrees via APFS copy-on-write from a local cache. Falls back to normal checkout for cross-drive paths, sparse checkouts, or Git LFS/filter repos.

### Storage cleanup

T3 Code removes a thread's worktree one day after you settle or archive the thread, or after it settles by itself, and when you delete it. The day counts from the moment it was settled, not from the last activity. The thread's local branch goes too if every commit on it is on the remote at that moment, checked by fetching; without a remote or a connection it stays. The branch on the remote and the thread's history always stay. A reopened thread gets its worktree back, which needs a connection if its branch was deleted. Change or turn off the rules in **Settings → Worktrees → Cleanup** (they run on startup, on change, and hourly); in the mobile app (not yet in T3Nitro), **Settings → Maintenance** switches these two and **Delete everything of settled threads** off and on. After an update turns a rule on, worktrees of threads that ended before it wait one more day. Projects can set **Automatic worktree cleanup** to **Inherit**, **Off**, or **Custom**.

- **Triggers**: Inactive days, days after settling or archiving (default `1`; `0` = next cleanup), merged PRs (including GitHub squash/rebase merges into the default branch), or settled/archived threads with no commits beyond the default branch.
- **Safety**: Active sessions and shared worktrees are never removed. **Keep worktrees with local changes** defaults to **Uncommitted changes** (protects tracked edits, untracked files, and ignored local settings that differ from the project's own copy, also inside ignored folders except `node_modules`: `.env*`, `*.env`, `.dev.vars*`, `*.local`, `*.local.*`, `local.properties`, `local.settings.json`, `key.properties`, `master.key`, `*.jks`, `*.keystore`, `*.tfvars` and anything in a `*.local` folder. So does an ignored `secrets` folder. Outside ignored folders, ignored `.npmrc`, `.netrc`, `.pypirc`, `local.py`, `local_settings.py`, `*.tfstate`, `*.xcconfig` and every settings, key or certificate file such as `.json`, `.toml`, `.yaml`, `.properties` or `.pem` count too, lockfiles and anything in a `build`, `coverage`, `dist`, `out` or `target` folder aside; removes other ignored files such as build output). Choose **Any local files** (also protects ignored files except `node_modules`) or **Edited tracked files** (protects tracked edits only). Ignored files changed after settling start the wait again. A repository cloned inside a worktree keeps it, unless its remote has every commit, stash and tag in it and it holds no changes or local settings of its own; under **Any local files** it always keeps it.
- **Kept worktrees** can still free space once cleanup is due. T3 Code can remove Git-ignored `node_modules` folders and caches marked with `CACHEDIR.TAG`, such as Cargo’s `target`. With **Any local files**, only `node_modules` is eligible. The ignore rule must cover the folder itself. Folders containing a Git repository and installs that would free under 50 MB stay. Cleanup respects the wait after settling and protects local settings in tagged caches. The thread shows a notice when files are removed. Reinstall dependencies before continuing because your setup script won’t run again.
- **Delete everything of settled threads** (off by default): Deletes the worktree, task folder or scratch folder this many days after its thread is settled or archived, whatever it holds, and the thread's local branch with it, also when another rule removed the worktree before. **Unpushed commits, uncommitted files, stashes in cloned repositories and local settings and keys are lost for good.** The thread's history and the branch on the remote stay. Never deleted: a worktree with an active session, one another thread uses, one that holds a project, one outside the managed worktree folder and its branch, one whose submodule holds the only copy of commits that a branch which stays needs, the default branch, a branch checked out elsewhere, and one another branch or thread builds on. Turning the rule on or changing its days gives every thread one more day.
- **Delete with deleted threads** (on by default): Removes a worktree once its last thread is deleted. If you confirmed that it goes with everything in it, uncommitted files, local settings and keys and repositories cloned inside it are deleted too, with their unpushed commits; otherwise a worktree that holds any stays. Commits on its own branch that are not pushed always stay. So does a worktree that a scheduled task uses, whose commits are on no branch, or whose submodule has commits its remotes lack. T3 Code deletes everything only while it finishes that deletion. It waits for open sessions and tries again if a removal fails, for two hours. A worktree it had to keep for another reason, or could not delete in that time, for example because T3 Code was closed, stays from then on if it holds local changes. With **Confirm thread deletion** off, T3 Code asks only when the worktree has local changes. With this rule off, T3 Code asks each time, and shows what stops a removal before you can force it.
- **Scratch folders**: Inactive and settled rules also apply to [no-project scratch folders](./thread-sidebar.md#start-without-a-project) (skipped if they contain an enabled scheduled task or a Git repo its remote can't give back in full). Because scratch files aren't in Git, deleted files cannot be recovered.
- **Manual run**: Click **Delete now** in **Settings → Maintenance → Cleanup** to run rules immediately and inspect what was removed, kept, or orphaned (untracked folders are listed but never auto-deleted).
- **Captures and logs**: Browser captures and rotated logs have separate machine-wide retention periods.

## Keep the default branch current

Enable **Settings → Source control & issues → Automatically pull** to fast-forward clean default-branch checkouts from their configured upstream. Skips checkouts with local changes, untracked files, local commits, other branches, or no upstream.

## Scheduled tasks and webhooks

Create and manage scheduled tasks in **Settings → Scheduled tasks** (web, desktop, and mobile).

- **Schedules**: Recurring fixed-time schedules use the target environment's time zone. **Once** uses your local time zone (runs on reconnect if offline).
- **After a thread**: Starts the task when another thread stops working, settles, or needs input, after an optional wait. It runs once, right away if that already happened, unless **Run every time** is on. A thread that goes back to work during the wait cancels that run. Agents can set this up too: ask one to message a thread, or start a new one, when another thread is done. **Automations** in a thread's details also lists the tasks that wait for it.
- **Destination**: Choose **New thread each run**, **One thread (continue conversation)**, or **One thread (fresh session each run)**. Deleting a target thread deletes tasks bound to it; archiving a target thread causes runs to fail (settle it instead).
- **Delivery** applies when runs continue a conversation in one thread. **Queue** waits for the current turn to finish. This is the default. Choose **Steer or start** to reach an agent that stays in one long turn. It sends the prompt to the active turn if the agent can accept it without interrupting work. It queues the prompt during approvals, questions, compaction, or a queue pause. Both modes start a turn if the thread is idle. Web and desktop show **Queued** while the prompt waits.
- **Quiet runs**: A successful run with no reply (for example, a check that found nothing) moves its thread to Settled without a completion alert, even if the thread was active. The thread stays if, for example, it is pinned, snoozed, has auto-settle turned off for that thread, watches a pull request, or waits on you or on work. If that changes later, the earlier check does not settle it. A reply, a failure, or a question works as usual.
- **Controls**: Edit, pause, resume, run now (except webhook tasks), or delete from the list.

### Webhook automations

Choose **On webhook** as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). A public URL requires a [T3 Connect](./remote-access.md) tunnel; click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`).
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; non-matching requests are logged as **Filtered**.
- **Deduplication & coalescing**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Coalesce key** with a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Coalesced updates are rate-limited to 60/min (`HTTP 429`).
- **Offline delivery**: By default, offline environments return an error. Enable **Settings → Sharing & access → Hold webhooks while offline** to buffer T3 Connect webhooks for up to 24 hours, and optionally set **Skip requests older than** on the task.
- **Debugging**: Open **Deliveries** from a task's menu (web/desktop) to inspect recent payloads and rendered prompts.
