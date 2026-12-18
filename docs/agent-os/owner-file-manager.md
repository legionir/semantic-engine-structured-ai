# Local owner File Manager (Linux preview)

The local owner window manages ordinary Linux files and folders. It is separate from Agent OS Desktop and Console. It does not grant a web client, Agent, Worker or installed App access to host files. In the web Desktop, the separate built-in **File Manager** requires explicit selection of an existing project; it offers scoped project listing, filtering, preview, bounded download, and an exact-folder handoff to the Console for changes. It uses existing Console admin gates. The separate App Storage section can read only the fixed saved Notes document when Notes is enabled; it cannot select an arbitrary app or host root. Nothing launches on install or boot.

## Open it

From the private source checkout, in your local Linux graphical desktop session, run:

```sh
python3 -I local/owner-files/window.py --enable-owner-files
```

Requires Python 3.10+, system GTK 3 with Python GObject bindings, and an ordinary unprivileged OS account. The preview refuses root, changed effective user/group, SSH environments and nonlocal X displays. It supports the local GTK X11 or Wayland backends, not GTK Broadway. It uses the already signed-in OS identity rather than a Console token. This program does not prove physical presence or isolate other programs running as the same user. Do not start it inside a remotely shared desktop session if others should not see these files.

To add an optional per-user Applications menu entry from a stable owner-controlled copy, run `python3 -I local/owner-files/register.py --install-local-launcher`. Use `--remove-local-launcher` from that same copy before moving or deleting it. Registration refuses an occupied entry, does not launch anything, and adds no URL handler or file association. A standalone private archive can contain just the files in `local/owner-files`, with no Node Core or repository required.

The app does not start a server, accept a remote request, execute programs or send file contents anywhere. Folder paths still have the behavior of the OS mount they point to. Select a folder by absolute path. The window starts without opening your home, system files or any project. **Back** and **Forward** visit the last 40 folders only in this window’s memory and never persist them. A changed folder at the same path is refused until you explicitly open that path again. Use **Ctrl+L** to select the address. The app writes no browsing history or app configuration.

## Available operations

- Browse a selected folder, go up, and activate a folder to enter it. Search filenames in that folder and its subfolders, with a notice for limits or unreadable folders. Select a result and activate it to open its containing folder.
- Preview plain text or the first bytes of a binary file, up to 8 KiB. The preview does not run file content or open it in another program. Create folders and UTF-8 text files; edit up to 64 KiB of UTF-8 text after reviewing the destination and accepting a separate replacement dialog. Canceling a replacement keeps the draft in the editor. A stale or failed replacement keeps it available to save as a new file, without overwriting a newer original. Closing an edited draft asks whether to discard it. Drafts stay in memory only.
- Copy in or out of a directory using **Copy to** and a destination absolute folder. Those are local filesystem operations, not network upload or download; use the existing project Console for authorized project transfers. File contents stream in bounded memory, and the copy becomes visible only when complete. The progress row shows staged bytes. Cancel stops publication if the copy has not entered its atomic commit and removes partial staging; a filesystem call already in progress must return first. Directory copy allows up to 10,000 ordinary entries and 32 folder levels. It excludes its own staging and recovery directories. It does not preserve original ownership, extended metadata or sparse layout; copied files are private to the OS user.
- **Move to** and **Rename** refuse to overwrite an existing name. Within a filesystem, moves are atomic. Between different filesystems, an ordinary file or folder is copied first and the original stays in place. A separate confirmation starts a cancellable check of both sides using bounded file reads and exact content checksums. The original moves to recoverable Trash only after the checks pass. If an entry or its bytes changed during review, or you cancel, the original remains in place and the published copy is kept. There is no cross-filesystem atomic rename or lock against same-account writers; the original in Trash remains the recovery copy. Moves refuse mounted or shared-writable entries and folders containing hidden staging or recovery data. For these, use a separate Copy without changing the original. The copy uses private permissions and does not retain extended metadata.
- **Move to Trash** requires a confirmation. It moves the entry to a private recovery directory on the same filesystem, inside the folder the entry came from. **Open Trash** restores to the original folder without replacing anything. Leave the name blank to use the original name, or enter a different name to keep both versions. There is no silent cleanup, permanent-delete button or system-wide Trash integration. Interrupted recovery slots are not restored as valid entries. This is not a backup or a tested power-loss recovery guarantee.

Permissions are those of the OS account, and the preview can be more conservative: it does not follow symbolic links or open devices and special nodes. Writes need an owner- or root-owned parent without set-ID bits or group/public write access; the OS must also permit the operation. Editing needs an ordinary writable file the account owns; files with extended metadata or ACLs are not edited. Filesystems without Linux `renameat2` support for the required atomic operation fail closed. This does not promise access to every object or mount an administrator can name.

## Verification and open acceptance

From a disposable Linux development session as an ordinary user, run:

```sh
python3 -B test/local-owner-files/storage_test.py
xvfb-run -a -s '-screen 0 1150x800x24 -nolisten tcp' \
  python3 -B test/local-owner-files/window_smoke.py --enable-owner-files
```

The optional native launcher check `xvfb-run -a python3 -B test/local-owner-files/launcher_smoke.py` requires GIO, xdotool and desktop-file-validate; it uses an empty synthetic per-user data directory and launches the real native window. The storage test uses temporary folders only. The window smoke drives actual GTK widgets with synthetic fixtures; optional `OWNER_FILES_SMOKE_SHOTS` points to an existing directory for native screenshot evidence. Set `OWNER_FILES_SMOKE_OTHER_VOLUME` to a disposable test parent on a different filesystem (for example `/dev/shm` when `/tmp` is not on the same mount) to exercise the additional move and recovery scenario. No program installs, real account data or remote calls are needed.

SYS-501 remains partial. This is a source-run local app, not the standard installable Agent OS File Manager Package, and it is intentionally absent from the private npm release allowlist. The built-in project File Manager does not launch the native window or pass its project, folder, credentials or bytes to it. Neither launcher gives packages authority. The shared backend for explicitly authorized Project and App Storage scopes, the native owner bridge (without transferring host authority to packages or remote sessions), and platform and release review for Windows still need implementation and evidence. Linux checks do not establish Windows ACLs, file sharing modes, junction handling, cross-volume moves or Recycle Bin behavior.
