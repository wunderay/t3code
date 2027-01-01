# Linked files

Link a file that explains your own names and terms, such as a team list or a glossary, and use those words in any thread. Agents of every provider are told where the file is and read it when a message uses a name or term it may define.

1. Go to **Settings → Threads → Linked files** and choose **Add file**.
2. Give it a name that says what it holds, such as "Team names", and its full path on that environment, such as `/home/user/team/names.txt`. Listing the same path again replaces its previous entry.

The list belongs to the environment and applies to all its projects. Changing it takes permission to change settings and to manage providers. Agents read the file itself, so an edit counts from the next time they look. A thread that is already open learns of a new file with its next message.

[Sandboxed threads](./permission-modes.md) can read a linked file, but nothing else in its folder. A path you block for the sandbox stays blocked even when it is linked. If a file is missing, threads start without it and Settings says so.

## Cloud threads

A cloud thread cannot open files on your machine. Turn on **Share with cloud threads** to send a file's text to the provider's cloud with the first message, and again with the next message after the text changes. The switch is off for each new file, and while it is off cloud threads get neither the text nor the path. Turning it off later does not take back text a cloud thread already has.

Use UTF-8 text. A file containing a NUL byte, including many UTF-16 files, is skipped even if Settings can open it. All shared files together can hold 16 KB. Settings marks a file that does not fit, and the cloud thread is told that it was left out.

On Windows, if adding the text would make the Claude launch command too long, the original prompt goes through alone. The next ordinary message in the thread tries again.
