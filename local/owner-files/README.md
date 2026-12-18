# Agent OS Owner File Manager for Linux

This standalone preview uses your signed-in Linux desktop and OS permissions. It does not run a server, save browsing history, or grant Agent OS, a browser or an App access to your host files. It needs Python 3.10 or newer, GTK 3 and the Python GObject bindings. Use a regular account in a local graphical desktop session, never `sudo` or SSH.

From the unpacked folder, open it directly:

```sh
python3 -I window.py --enable-owner-files
```

Or explicitly add **Agent OS Owner File Manager** to your own Applications menu:

```sh
python3 -I register.py --install-local-launcher
```

Keep the unpacked folder in a stable directory that you own. The registration writes one launcher under your per-user XDG applications folder and refuses to replace an existing launcher with the same ID. It does not launch the app, start a service, set file associations, add a URL handler or register an Agent OS App Package.

Before moving or removing the unpacked folder, remove that exact launcher from the same copy:

```sh
python3 -I register.py --remove-local-launcher
```

Open an absolute folder path to browse. **Back** and **Forward** remember visited folders only until you close the window. **Ctrl+L** selects the address. Large folders show sorted pages of 200 listed entries. A listing scans up to 10,000 names and says if it stops early. Refresh after a changed folder invalidates a page. Search opens the correct page for the selected result. Create UTF-8 text files, or edit existing UTF-8 and BOM-marked UTF-16 text files. Preview and replacement review show the encoding. Saving or saving a copy keeps its original encoding and byte-order mark, within a 64 KiB on-disk limit. Files can also be copied, renamed, moved or put in recoverable Trash. Select one item with **Copy** or **Cut**, browse to a different folder, then use **Paste here** to review the exact destination. Ctrl+C, Ctrl+X and Ctrl+V work in the file list; the selection stays in this window and never uses the OS clipboard. The window asks before replacement or moving an original to Trash. Canceling a replacement keeps the draft open; if the original has changed, save the draft under a new name instead. Copies publish only after they finish. Cross-filesystem moves of ordinary files and folders copy first, ask separately about moving the original to Trash, and check both sides for changed bytes. Canceling the check leaves both copies in place. Folders containing mounted, shared-writable or hidden recovery data cannot use this move flow. The preview does not follow links or write in folders other accounts can modify. Trash can restore under the original or a new name without overwriting another file. There is no permanent-delete action, Windows support, or network upload/download in this companion; the existing project Console remains separate.

**Preview** shows selected non-interlaced 8-bit grayscale, indexed-color, RGB and RGBA PNG images with zoom and supported transparency. It accepts files up to 5 MiB and 1024 × 1024 pixels. It refuses links, malformed images and unsupported PNG variants. It displays the decoded pixels only, without opening another program, using the network, saving a cache or loading color profiles.

On the tested Ubuntu 22.04 x86-64 setup, Preview can also show up to the first 20 pages of a selected PDF up to 4 MiB, with page navigation and zoom. If the page count cannot be verified, it shows the first page only. This optional feature needs working unprivileged namespaces and system Bubblewrap, Poppler utilities, util-linux, libseccomp, and DejaVu fonts. If they are unavailable the File Manager shows a PDF error and does not use an unsandboxed viewer. It never opens links or attachments, and does not send bytes or pixels to Agent OS Desktop.
