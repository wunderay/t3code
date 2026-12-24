# Change T3 Code while it runs

Run your own build of T3 Code in place of the running one. Agents keep working. You, or an agent with full access, can do it from a terminal on the machine T3 Code runs on.

1. In a checkout of the version you run, change the source, then type-check and build it:

   ```sh
   vp install
   vp run build:live
   ```

2. Apply it to the running T3 Code:

   ```sh
   t3 live apply apps/server/dist
   ```

3. T3 Code asks in the app, on every device that may use this machine's terminal. The question and the command name the same build. **Allow** it once; nothing of it runs before. Only allow a build you trust: it can do anything your account can. If you closed the question, apply the build again.

T3 Code first tries the build apart from your work, then hands over. A reply that is being written finishes on the old code. The thread's next message uses the new code, unless something from before still runs in the thread, such as a command in the background. A push or an install you started is finished too; an app waits up to 10 minutes for it before it uses the new code. If T3 Code takes the build back, one you started on it gets 10 seconds. A running code step of a [workflow](./workflows.md) (Labs) is stopped when a build is applied or undone, and runs again from its start. Terminals go on: a running shell keeps its output, history and what it is doing, and the new code shows it. If you are signing in to a provider, start that again.

T3 Code checks, at the change and a minute later, that the build answers a request from an app. If it does not, or if its background work stops in that minute, T3 Code goes back by itself. It checks nothing else: if you find something broken, roll back.

A build that freezes or crashes T3 Code stops your agents too, and T3 Code cannot go back while it is frozen. Force it to quit, then start it again: if this happened in the first minute, it starts with what ran before. If it happened later, run `t3 live rollback` before you start it.

Once the first minute is over, an open browser tab reloads once by itself. It keeps your draft, your open thread and where you were in it, and waits while you type, record, upload, have a file you did not save, push or do something else with source control, or have typed something that is not kept. The desktop app reloads its window then too, [as soon as that loses nothing](./custom-frontends.md#apply-a-finished-build-while-agents-work). At the same moment the desktop app itself changes, without a restart: its menus, and what its window can do on your computer. Your click on **Allow** covers both. If you allowed the build on another device, the desktop app asks again, once for itself and once for its window.

If a tab stays on “T3 Code was changed” or empty, or shows an error after that, its build's page does not start. Run `t3 live rollback` in a terminal: the tab then loads the page from before within about 10 seconds.

While your build runs, **Settings > Maintenance** (on the phone: **Settings > Environments**, then the machine) shows which one it is, what it replaced and which threads still use the previous code. **Roll back** is there too. In the desktop app the same place lists the files of your build that [need an install](#what-needs-a-restart), and says why if the app itself did not change.

From a terminal:

```sh
t3 live status    # what runs, and what became of the last build
t3 live rollback  # the build before, or the installed version; also works while T3 Code is closed
```

Good to know:

- An agent in a sandbox and a guest cannot apply a build. An agent with full access can ask for one. The command cannot answer for you, but such an agent runs as you and could sign in to T3 Code itself to allow its own build. Give full access only to agents you trust.
- The build stays after a restart, until you roll back or update T3 Code.
- A build that changes the database, or raises the version number of how apps talk to the server, is refused. Install it as an update instead. T3 Code does not notice a request that you changed without raising that number (`ORCHESTRATION_PROTOCOL_VERSION`). A phone app keeps its own code and can then fail until you roll back.
- Apps reconnect when T3 Code changes over. A field you are typing in on a settings page can then empty; a message draft stays.
- If the desktop app stops while your build changes it, it starts with its installed menus and actions, and says so in **Settings > Maintenance**. If it fails to start later, run `t3 live rollback` first.
- Rolling back restores code, not data. Whatever a build saved, changed or deleted stays that way.
- Being able to do this costs T3 Code 2 to 4 MB of memory, about 1% of what it uses, even if you never apply a build.
- The first build you apply takes about 130 MB of memory. Each apply or rollback after that takes up to about 30 MB more. If it changes the desktop app itself, that takes about 70 MB more. A restart of T3 Code frees it.
- The desktop app keeps up to three copies of the interface on disk, about 160 MB each. When you go back to its own, one or two stay until you apply another build, or, after an update of T3 Code, until you next go back.

## What needs a restart

These parts keep running the code T3 Code started with, because work in progress depends on them. To change one, install your version and start T3 Code again. A live build does not change the phone app either.

| Part                                                                                                        | Why it stays                                                                                                          |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The code that starts T3 Code, applies builds and passes on connections                                      | It is what puts a new build in place.                                                                                 |
| In the desktop app: Electron, windows and their bridge, tray icon, screenshots, updates, WSL and SSH links  | They hold the server, open windows and running programs.                                                              |
| The database connection                                                                                     | Both builds write during a change, and must do so in one order.                                                       |
| Settings, saved secrets and your organization's policy                                                      | One copy reads and saves them, and the other parts in this table use that copy.                                       |
| Agents' sandboxes and memory limits, how programs are started and cleaned up, a shell that already runs     | They hold running programs. A different build could lose track of them. New shells use the new code.                  |
| The OpenCode and Ollama servers, simulators and emulators, the T3 Connect tunnel and sharing over Tailscale | Each is a running program or connection that would stop.                                                              |
| The built-in browser, its download, the list of local web servers, and how agents control the browser       | They hold the open pages. The code for tabs, and the tools agents see, do change.                                     |
| Signing in to MCP servers                                                                                   | It holds sign-ins in progress and renewed ones it has yet to save. Which servers and tools an agent gets does change. |
| Logs, traces, and readings of the machine's load, battery and T3 Code's own delays                          | One copy writes each file or takes each reading; two would count twice.                                               |
| The lists of replies waiting to continue and of the tools each session was given                            | They are only lists. The code that uses them does change.                                                             |

What the changed parts remember while T3 Code runs, such as open tabs and connected devices, also stays. A build that remembers it in another form is refused. If your build uses another version of the Effect library than the installed app, the desktop app's menus and actions stay too. They also stay if they need something of the desktop app that your build adds or changes and only an install brings; **Settings > Maintenance** names it.
