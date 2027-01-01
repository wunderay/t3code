# Offload work when your machine is busy

Your thread can send independent parts of a job to Codex cloud or Claude Code on the web, follow each worker in T3 Code and bring the results back. This uses your provider quota. Leave it off for projects that must stay on your machine.

## Get started

1. Sign in to [Codex](./providers-codex.md) or [Claude Code](./providers-claude.md) on the machine running T3 Code. Give the provider's cloud access to the GitHub repository. Check that the project's `origin` points to that repository for both fetching and pushing.
2. Go to **Settings → Threads → Cloud sessions** and turn on **Offload work when this machine is busy**. It starts off. This setting applies to the selected environment.
3. Start a **Full access** thread with the orchestrator tools enabled. Give it a task, the branch to use and any files it needs. For example, “Run the release checks on main. Split the test suites by package if the machine runs low on resources. Bring the failures back here.”

A local model can lead the work through a supported coding agent that can call the T3 tools. The workers run on signed-in Codex or Claude accounts. The thread can use several eligible accounts or stick to an account you name.

## What runs where

The parent identifies work that can run using a published branch, a prompt and selected attachments. T3 checks available CPU, memory and storage before it starts each such child. A thread can also request a specific cloud explicitly. A child that requires a sandbox on your machine stays local. Running local processes stay where they started.

For a large job, the parent measures each worker’s CPU, memory and usable storage. It can reuse idle sessions, start more for independent pieces and work in batches. A single build process must fit on one machine.

**Editing and building need different permissions.** A Codex cloud worker may be able to edit source with its native editor even when its terminal is read-only. T3 asks workers to read back their changes and report editor and terminal access separately. The parent can use that session for edits, collect a patch and give builds to a worker that verified terminal writes. Workers with neither permission can still use authorized reads and return files in chat. A provider can deny an individual operation.

Open **Cloud sessions** and select a title to read the conversation, follow activity or send another message. T3 shows the messages and tool activity the provider shares with it. The parent can steer an active Claude worker with a text message. File attachments and Codex follow-ups wait for the current turn to finish. The original thread can respond to a worker's questions and decide individual approval requests within your instructions. Claude starts in **Auto-accept edits**. Codex cloud controls its own filesystem and permissions. Provider restrictions and sign-in requirements still apply.

## Exchange files

The worker starts from a GitHub commit. It cannot see your local edits unless you send them. Attach a patch or input to the parent and identify which worker needs it, or attach it directly to an existing worker. Leave credentials and unrelated files out.

Small files can travel in the prompt. Larger files need the GitHub CLI signed in on the host and a **private** GitHub repository. T3 publishes just the selected files on a content-addressed `t3/offload-input/` branch, which workers receiving the same files can share. Anyone with read access to that repository can read them. The branch remains on GitHub after the turn ends. The limit is 50 MiB per file.

A worker can return a branch, a patch, or a file with a checksum. T3 checks the file size and SHA-256 before offering the download in chat. The parent can read it too. Ask it to check the base commit, changes and tests before integrating the result.

To stop sending new jobs, turn the setting off. Existing cloud sessions keep their history. Finish or stop any running work separately. If T3 temporarily loses the connection to an offloaded Claude session, it resumes reading from the last event. The job can keep running in the cloud. Check the provider's session before repeating a task.
