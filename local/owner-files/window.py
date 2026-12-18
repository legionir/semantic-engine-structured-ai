#!/usr/bin/env python3
"""Local Linux desktop window for the owner-only File Manager preview."""
import os
import re
import sys
from contextlib import ExitStack
from threading import Event, Thread

PAGE_SIZE = 200


def visible(text):
    return ''.join(char if char.isprintable() else char.encode('unicode_escape').decode('ascii') for char in text)


def set_up():
    sys.dont_write_bytecode = True
    sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
    from session import require_owner_session
    reason = require_owner_session()
    if reason:
        raise ValueError(reason)
    x_display = os.environ.get('DISPLAY', '')
    wayland = os.environ.get('WAYLAND_DISPLAY', '')
    if (x_display and not re.fullmatch(r':\d+(?:\.\d+)?', x_display)) or '/' in wayland or not (x_display or wayland):
        raise ValueError('A local graphical desktop session is required.')
    try:
        os.environ['GIO_USE_VFS'] = 'local'
        import gi
        gi.require_version('Gdk', '3.0')
        gi.require_version('Gtk', '3.0')
        from gi.repository import Gdk, GLib
        Gdk.set_allowed_backends('wayland,x11')
        from gi.repository import Gtk
    except (ImportError, ValueError) as error:
        raise ValueError('The graphical preview requires system GTK 3 and Python GObject bindings.') from error
    try:
        import storage
        from dialogs import Dialogs
        from transfers import Transfers
    except ImportError:
        raise ValueError('The File Manager files are incomplete. Unpack a complete copy and try again.') from None
    if not Gtk.init_check()[0]:
        raise ValueError('Could not connect to the local graphical desktop.')
    return Gtk, GLib, storage, Dialogs, Transfers


class Window:
    def __init__(self, gtk, glib, storage, dialogs, transfers):
        self.g, self.loop, self.s = gtk, glib, storage
        self.copy_control = None
        self.search_cancel = None
        self.folder = None
        self.path = None
        self.search_mode = False
        self.search_hits = {}
        self.listing = ()
        self.listing_limit = False
        self.listing_identity = None
        self.page = 0
        self.history = []
        self.cursor = -1
        self.busy = False
        self.selection = ExitStack()
        self.window = gtk.Window(title='Agent OS | Owner File Manager')
        self.dialogs = dialogs(self)
        self.transfers = transfers(self, visible)
        self.window.set_default_size(980, 645)
        self.window.connect('delete-event', self.close)
        self.window.connect('key-press-event', self.on_key)
        self.window.connect('destroy', lambda _window: gtk.main_quit())
        pad = gtk.Box(orientation=gtk.Orientation.VERTICAL, spacing=10, margin=16)
        self.window.add(pad)

        heading = gtk.Label(label='Owner File Manager', xalign=0)
        heading.set_markup('<span size="large" weight="bold">Owner File Manager</span>')
        pad.pack_start(heading, False, False, 0)
        subtitle = gtk.Label(label='Local Linux preview · Uses your OS permissions · No network service', xalign=0)
        subtitle.get_style_context().add_class('dim-label')
        pad.pack_start(subtitle, False, False, 0)
        self.bar = gtk.Box(spacing=8)
        pad.pack_start(self.bar, False, False, 0)
        self.back_button = self.button(self.bar, 'Back', lambda: self.history_step(-1))
        self.forward_button = self.button(self.bar, 'Forward', lambda: self.history_step(1))
        self.back_button.set_tooltip_text('Open the previous folder from this window')
        self.forward_button.set_tooltip_text('Open the next folder from this window')
        self.address = gtk.Entry(placeholder_text='Enter an absolute folder path')
        self.address.connect('activate', self.guard(lambda: self.open(self.address.get_text())))
        self.bar.pack_start(self.address, True, True, 0)
        self.button(self.bar, 'Open folder', lambda: self.open(self.address.get_text()))
        self.up_button = self.button(self.bar, 'Up', lambda: self.open(os.path.dirname(self.path)))
        self.button(self.bar, 'Refresh', self.refresh)

        self.search_bar = gtk.Box(spacing=8)
        pad.pack_start(self.search_bar, False, False, 0)
        self.query = gtk.Entry(placeholder_text='Find a name in this folder and its subfolders')
        self.query.connect('activate', self.guard(self.search))
        self.search_bar.pack_start(self.query, True, True, 0)
        self.button(self.search_bar, 'Search', self.search)
        self.button(self.search_bar, 'Clear search', self.refresh)

        self.transfers.add_controls(pad)

        self.pager = gtk.Box(spacing=8)
        self.pager.set_no_show_all(True)
        pad.pack_start(self.pager, False, False, 0)
        self.previous_page = self.button(self.pager, 'Previous page', lambda: self.page_step(-1))
        self.next_page = self.button(self.pager, 'Next page', lambda: self.page_step(1))
        self.page_label = gtk.Label(xalign=0, selectable=True)
        self.pager.pack_start(self.page_label, True, True, 0)

        body = gtk.Box(spacing=14)
        pad.pack_start(body, True, True, 0)
        scroll = gtk.ScrolledWindow(shadow_type=gtk.ShadowType.IN)
        body.pack_start(scroll, True, True, 0)
        self.rows = gtk.ListStore(str, str, str)
        self.tree = gtk.TreeView(model=self.rows, enable_search=False)
        self.names = []  # Raw entry names never go through the display string model.
        for index, label in enumerate(('Name', 'Type', 'Size')):
            column = gtk.TreeViewColumn(label, gtk.CellRendererText(), text=index)
            column.set_resizable(True)
            column.set_expand(index == 0)
            self.tree.append_column(column)
        self.tree.connect('row-activated', self.guard(self.activate))
        self.tree.get_selection().connect('changed', lambda _select: self.update_actions())
        scroll.add(self.tree)
        self.actions = gtk.Box(orientation=gtk.Orientation.VERTICAL, spacing=6)
        body.pack_start(self.actions, False, False, 0)
        selection_label = gtk.Label(label='Selected entry', xalign=0)
        selection_label.get_style_context().add_class('dim-label')
        self.actions.pack_start(selection_label, False, False, 0)
        self.selected_buttons = [self.button(self.actions, label, callback) for label, callback in (
            ('Preview', self.preview), ('Edit text…', self.edit), ('Copy to…', lambda: self.transfers.choose('copy')),
            ('Move to…', lambda: self.transfers.choose('move')), ('Rename…', self.rename), ('Move to Trash…', self.trash),
        )]
        folder_label = gtk.Label(label='This folder', xalign=0, margin_top=6)
        folder_label.get_style_context().add_class('dim-label')
        self.actions.pack_start(folder_label, False, False, 0)
        self.folder_buttons = [self.button(self.actions, label, callback) for label, callback in (
            ('New text file…', self.new_file), ('New folder…', self.mkdir), ('Open Trash…', self.recovery),
        )]
        feedback = gtk.Box(spacing=8)
        self.status = gtk.Label(label='Open a folder to begin. No folders have been read.', xalign=0, wrap=True, selectable=True)
        feedback.pack_start(self.status, True, True, 0)
        self.cancel_copy_button = gtk.Button(label='Cancel copy')
        self.cancel_copy_button.set_no_show_all(True)
        self.cancel_copy_button.connect('clicked', self.transfers.cancel)
        feedback.pack_start(self.cancel_copy_button, False, False, 0)
        self.cancel_search_button = gtk.Button(label='Cancel search')
        self.cancel_search_button.set_no_show_all(True)
        self.cancel_search_button.connect('clicked', self.cancel_search)
        feedback.pack_start(self.cancel_search_button, False, False, 0)
        pad.pack_end(feedback, False, False, 0)
        self.update_actions()

    def button(self, box, label, callback):
        button = self.g.Button(label=label)
        button.connect('clicked', self.guard(callback))
        box.pack_start(button, False, False, 0)
        return button

    def guard(self, callback):
        def run(*_args):
            if self.busy:
                return
            try:
                callback()
            except (OSError, ValueError) as error:
                self.failure(error)
        return run

    def failure(self, error):
        if isinstance(error, FileExistsError):
            self.status.set_text('Not changed: the destination exists. Choose another name.')
        else:
            self.status.set_text('Could not complete: ' + visible(str(error)))

    def close(self, *_args):
        if self.busy:
            self.status.set_text('A filesystem operation is in progress. The window can close when it finishes.')
            return True
        self.selection.close()
        return False

    def update_actions(self):
        if not hasattr(self, 'folder_buttons'):
            return
        selected = self.tree.get_selection().get_selected()[1] is not None
        can_transfer = self.folder is not None and not self.search_mode and not self.busy
        for button in self.selected_buttons:
            button.set_sensitive(can_transfer and selected)
        self.transfers.update_controls(can_transfer, selected)
        for button in self.folder_buttons:
            button.set_sensitive(self.folder is not None and not self.busy)
        self.search_bar.set_sensitive(self.folder is not None and not self.busy)
        self.bar.set_sensitive(not self.busy)
        self.up_button.set_sensitive(self.path not in (None, '/') and not self.busy)
        self.back_button.set_sensitive(self.cursor > 0 and not self.busy)
        self.forward_button.set_sensitive(0 <= self.cursor < len(self.history) - 1 and not self.busy)
        self.tree.set_sensitive(not self.busy)
        self.pager.set_sensitive(not self.busy)

    def verify(self, parent=None, path=None):
        opened = self.folder if parent is None else parent
        path = self.path if path is None else path
        if opened is None:
            raise ValueError('Open a folder first.')
        with self.s.folder(path) as check:
            if self.s.node_id(os.fstat(opened)) != self.s.node_id(os.fstat(check)):
                raise ValueError('That folder changed. Open it again before continuing.')
        return opened

    def on_key(self, _window, event):
        from gi.repository import Gdk
        if self.search_cancel is not None and event.keyval == Gdk.KEY_Escape:
            self.cancel_search()
            return True
        if not self.busy and event.keyval in (Gdk.KEY_l, Gdk.KEY_L) and event.state & Gdk.ModifierType.CONTROL_MASK:
            self.address.grab_focus()
            self.address.select_region(0, -1)
            return True
        return self.transfers.on_key(event)

    def open(self, path, history_cursor=None, *, search_hit=None):
        with ExitStack() as pending:
            folder = pending.enter_context(self.s.folder(path))
            identity = self.s.node_id(os.fstat(folder))
            if history_cursor is not None and self.history[history_cursor][1] != identity:
                raise ValueError('The folder in history changed. Enter its path explicitly to open the new folder.')
            if search_hit is not None:
                self.s.check_search_hit(folder, search_hit)
            snapshot = self.capture_listing(folder)
            if search_hit is not None:
                self.s.check_search_hit(folder, search_hit)
            self.selection.close()
            self.selection = pending.pop_all()
            self.folder = folder
            self.path = '/' + '/'.join(part for part in path.split('/') if part)
        if history_cursor is None:
            visit = (self.path, identity)
            if self.cursor < 0 or self.history[self.cursor] != visit:
                self.history = (self.history[:self.cursor + 1] + [visit])[-40:]
                self.cursor = len(self.history) - 1
        else:
            self.cursor = history_cursor
        self.address.set_text(visible(self.path))
        self.start_listing(snapshot)

    def history_step(self, delta):
        target = self.cursor + delta
        if 0 <= target < len(self.history):
            try:
                self.open(self.history[target][0], target)
            except FileNotFoundError:
                raise ValueError('That folder is no longer available. The current folder is unchanged.') from None

    def capture_listing(self, folder):
        before = os.fstat(folder)
        names, extra = self.s.entries(folder)
        self.s.check_identity(os.fstat(folder), before)
        return tuple(names), extra, before

    def start_listing(self, snapshot):
        self.listing, self.listing_limit, self.listing_identity = snapshot
        self.search_mode = False
        self.search_hits = {}
        self.query.set_text('')
        self.show_page(0)

    def page_step(self, delta):
        if not self.search_mode and self.listing_identity is not None:
            target = self.page + delta
            if 0 <= target and target * PAGE_SIZE < len(self.listing):
                self.show_page(target)
                if self.listing_identity is not None:
                    self.tree.grab_focus()

    def invalidate_listing(self, message):
        self.listing_identity = None
        self.listing = ()
        self.rows.clear()
        self.names = []
        self.pager.hide()
        self.status.set_text(message)
        self.update_actions()

    def show_page(self, page):
        first = page * PAGE_SIZE
        entries = self.listing[first:first + PAGE_SIZE]
        data = []
        try:
            folder = self.verify()
            self.s.check_identity(os.fstat(folder), self.listing_identity)
            for entry in entries:
                info = self.s.inspect(folder, entry)
                if self.s.is_directory(info):
                    kind, size = 'Folder', ''
                elif self.s.is_regular(info):
                    kind, size = 'File', f'{info.st_size:,} bytes'
                else:
                    kind, size = 'Link or special entry', ''
                data.append((entry, kind, size))
            self.verify()
            self.s.check_identity(os.fstat(folder), self.listing_identity)
        except (FileNotFoundError, ValueError):
            self.invalidate_listing('The folder listing changed. Refresh or reopen the folder to see current entries.')
            return
        except OSError:
            self.invalidate_listing('The folder listing could not be read. Refresh or reopen the folder when it is accessible.')
            return
        self.page = page
        self.rows.clear()
        self.names = [entry for entry, _kind, _size in data]
        for entry, kind, size in data:
            self.rows.append([visible(entry), kind, size])
        total = len(self.listing)
        pages = max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE)
        self.previous_page.set_sensitive(page > 0)
        self.next_page.set_sensitive(page + 1 < pages)
        self.page_label.set_text(f'Page {page + 1} of {pages} · Showing {first + 1:,}–{first + len(data):,} of {total:,} listed entries')
        if pages > 1:
            for widget in self.pager.get_children():
                widget.show()
            self.pager.show()
        else:
            self.pager.hide()
        suffix = (f' Listing stopped after {self.s.MAX_LISTING_ENTRIES:,} names; unlisted entries were not checked. Use Search.'
                  if self.listing_limit else '')
        summary = f'{total:,} entries shown.' if pages == 1 else 'Showing a page of this folder.'
        self.status.set_text(summary + suffix)
        self.update_actions()

    def refresh(self):
        self.start_listing(self.capture_listing(self.verify()))

    def cancel_search(self, *_args):
        if self.search_cancel is not None:
            self.search_cancel.set()
            self.cancel_search_button.set_sensitive(False)
            self.status.set_text('Canceling search… Waiting for the current filesystem read.')

    def search(self):
        folder = self.verify()
        query = self.query.get_text()
        cancel = Event()
        self.search_cancel = cancel
        self.cancel_search_button.set_sensitive(True)
        self.cancel_search_button.show()
        self.cancel_search_button.grab_focus()

        def done(result):
            try:
                self.verify()
            except (OSError, ValueError) as error:
                self.failure(error)
                return
            hits, partial = result
            self.search_mode = True
            self.pager.hide()
            self.rows.clear()
            self.search_hits = {hit.path: hit for hit in hits}
            self.names = list(self.search_hits)
            for entry in self.names:
                self.rows.append([visible(entry), 'Search match', ''])
            count = len(hits)
            summary = f'{count} ' + ('match' if count == 1 else 'matches')
            self.status.set_text(summary + '. Activate a result to open its folder.' +
                                 (' Search incomplete: a limit or unreadable folder was reached.' if partial else ''))
        self.background('Searching names…', lambda: self.s.search(folder, query, cancel=cancel), done)

    def selected(self):
        model, current = self.tree.get_selection().get_selected()
        if current is None:
            raise ValueError('Select an entry first.')
        return self.names[model.get_path(current).get_indices()[0]]

    def activate(self):
        self.verify()
        entry = self.selected()
        if self.search_mode:
            parent, row = os.path.split(entry)
            location = self.path.rstrip('/') + '/' + parent if parent else self.path
            try:
                self.open(location, search_hit=self.search_hits[entry])
            except (OSError, ValueError):
                self.status.set_text('This search result changed or is not available. Search again before selecting it.')
                return
            if self.listing_identity is None or row not in self.listing:
                self.status.set_text('The matching entry is absent from the current folder listing. Refresh or search again.')
                return
            desired_page = self.listing.index(row) // PAGE_SIZE
            if desired_page != self.page:
                self.show_page(desired_page)
            if row in self.names:
                row_path = self.g.TreePath.new_from_indices([self.names.index(row)])
                self.tree.set_cursor(row_path)
                self.tree.grab_focus()
                shown_path, listing = self.path, self.listing

                def reveal():
                    # GTK needs to lay out the new page before computing its scroll range.
                    current, column = self.tree.get_cursor()
                    if (self.path == shown_path and self.listing is listing and not self.search_mode and
                            current is not None and current.compare(row_path) == 0):
                        cell = self.tree.get_background_area(row_path, column)
                        _x, top = self.tree.convert_bin_window_to_tree_coords(0, cell.y)
                        self.tree.get_vadjustment().clamp_page(top, top + cell.height)
                    return False

                self.loop.idle_add(reveal)
        elif self.s.is_directory(self.s.inspect(self.folder, entry)):
            self.open(self.path.rstrip('/') + '/' + entry)
        else:
            self.preview()

    def preview(self):
        from file_preview import preview
        preview(self, visible)

    def edit(self):
        from text_encoding import encode_text
        self.verify()
        entry = self.selected()
        before = self.s.inspect(self.folder, entry)
        original, encoding, original_bytes = self.s.read_edit_text(self.folder, entry, before)
        draft, feedback, copy_only = original, '', False
        while True:
            action = 'Save a copy…' if copy_only else 'Review replacement…'
            prompt = f'{visible(entry)} · {encoding.label}, up to 64 KiB on disk'
            if feedback:
                prompt += '\n' + feedback
            accepted, form = self.dialogs.prompt('Edit text file', action, prompt, text=draft, editable=True,
                                                 retain_dismissed=True, cancel_label='Close editor')
            draft = form[0]
            if not accepted:
                if draft != original and self.dialogs.prompt('Discard unsaved text?', 'Discard draft',
                                                              'This draft is not saved. Discard the draft without changing the file?',
                                                              cancel_label='Keep editing') is None:
                    continue
                self.status.set_text('Editor closed. No draft was saved.')
                return
            if draft == original and not copy_only:
                self.status.set_text('No changes to save.')
                return
            try:
                text = encode_text(draft, encoding)
            except ValueError as error:
                feedback = 'Draft kept. ' + str(error)
                continue
            if len(text) > self.s.EDIT:
                feedback = 'Draft kept. Shorten the encoded text to 64 KiB before saving.'
                continue
            if copy_only:
                target = self.dialogs.prompt('Save draft as new file', 'Create copy',
                                             f'Save a new {encoding.label} file in {visible(self.path)}. Nothing existing will be replaced.',
                                             fields=(('New name', ''),), text=draft, cancel_label='Keep editing')
                if target is None:
                    continue
                try:
                    self.verify()
                    self.s.create(self.folder, target[0], text)
                except (OSError, ValueError) as error:
                    feedback = 'Draft kept. The copy could not be created: ' + visible(str(error))
                    continue
                self.changed('Draft saved as a new file. The original was not replaced.')
                return
            if not self.dialogs.review_text_replacement(
                    f'Replace {visible(entry)} in {visible(self.path)} using {encoding.label}? The previous version will stay in Trash.',
                    original, draft):
                feedback = 'Replacement canceled. Your draft is still here.'
                continue
            try:
                self.verify()
                self.s.replace_text(self.folder, entry, before, text, original=original_bytes)
            except (OSError, ValueError) as error:
                feedback = 'Replacement not confirmed. Your draft is kept and can be saved under a new name. ' + visible(str(error))
                copy_only = True
                continue
            self.changed('Replaced. The previous file is in this folder’s Trash.')
            return

    def changed(self, text):
        try:
            self.refresh()
        except (OSError, ValueError):
            self.rows.clear()
            text += ' The folder view could not refresh; reopen it to review the result.'
        self.status.set_text(text)

    def new_file(self):
        self.verify()
        form = self.dialogs.prompt('New text file', 'Create file', f'Target folder: {visible(self.path)}',
                           fields=(('Name', ''),), text='', editable=True)
        if form is not None:
            name, text = form
            content = text.encode('utf-8')
            if len(content) > self.s.EDIT:
                raise ValueError('New text files are limited to 64 KiB.')
            self.verify()
            self.s.create(self.folder, name, content)
            self.changed('File created.')

    def mkdir(self):
        self.verify()
        form = self.dialogs.prompt('New folder', 'Create folder', f'Target folder: {visible(self.path)}', fields=(('Name', ''),))
        if form is not None:
            self.verify()
            self.s.create(self.folder, form[0])
            self.changed('Folder created.')

    def rename(self):
        self.verify()
        entry = self.selected()
        before = self.s.inspect(self.folder, entry)
        form = self.dialogs.prompt('Rename entry', 'Rename', f'{visible(entry)} in {visible(self.path)}. Nothing existing will be replaced.',
                           fields=(('New name', entry if entry.isprintable() else ''),))
        if form is not None:
            self.verify()
            self.s.move(self.folder, entry, before, self.folder, form[0])
            self.changed('Entry renamed.')

    def trash(self):
        self.verify()
        entry = self.selected()
        before = self.s.inspect(self.folder, entry)
        if self.dialogs.prompt('Confirm Move to Trash', 'Move to Trash',
                       f'Move {visible(entry)} in {visible(self.path)} to this folder’s recoverable Trash?') is not None:
            self.verify()
            self.s.trash(self.folder, entry, before)
            self.changed('Moved to Trash. Use Open Trash to restore it.')
        else:
            self.status.set_text('Canceled. No change.')

    def recovery(self):
        self.verify()
        items, extra = self.s.list_trash(self.folder)
        if not items and not extra:
            self.status.set_text('This folder has nothing in Trash.')
            return
        dlg = self.dialogs.dialog('Folder Trash', 'Restore selected item')
        try:
            content = dlg.get_content_area()
            content.pack_start(self.g.Label(label='Restores to this folder. Existing entries will not be replaced.', xalign=0), False, False, 0)
            if extra:
                content.pack_start(self.g.Label(label='Listing incomplete: limit reached or an interrupted item was skipped.', xalign=0), False, False, 0)
            listing = self.g.ComboBoxText()
            for token, entry in items:
                listing.append(token, visible(entry) + ' · ' + token[:8])
            if items:
                listing.set_active(0)
            else:
                dlg.set_response_sensitive(self.g.ResponseType.OK, False)
            content.pack_start(listing, False, False, 0)
            content.pack_start(self.g.Label(label='Restore under a different name (optional)', xalign=0), False, False, 0)
            alternate = self.g.Entry(placeholder_text='Use the original name', width_chars=52)
            content.pack_start(alternate, False, False, 0)
            dlg.show_all()
            if dlg.run() == self.g.ResponseType.OK:
                self.verify()
                restored = self.s.restore(self.folder, listing.get_active_id(), alternate.get_text() or None)
                self.changed(f'Restored from Trash: {visible(restored)}.')
        finally:
            dlg.destroy()

    def background(self, message, operation, done):
        self.busy = True
        self.update_actions()
        self.status.set_text(message)
        def finish(result, error):
            self.busy = False
            self.copy_control = None
            self.cancel_copy_button.hide()
            canceled_search = isinstance(error, self.s.SearchCancelled) or (self.search_cancel is not None and self.search_cancel.is_set())
            self.search_cancel = None
            self.cancel_search_button.hide()
            try:
                if canceled_search:
                    self.status.set_text('Search canceled. The previous view is unchanged.')
                elif isinstance(error, self.s.CopyCancelled):
                    self.status.set_text('Copy canceled. No destination entry was created.')
                elif error is not None:
                    self.failure(error)
                else:
                    done(result)
            finally:
                self.update_actions()
                if canceled_search:
                    self.query.grab_focus()
            return False
        def worker():
            try:
                result = operation()
            except (OSError, ValueError, self.s.CopyCancelled, self.s.SearchCancelled) as error:
                self.loop.idle_add(finish, None, error)
            else:
                self.loop.idle_add(finish, result, None)
        try:
            Thread(target=worker, name='owner-files-local-io').start()
        except RuntimeError:
            self.busy = False
            self.search_cancel = None
            self.cancel_search_button.hide()
            self.update_actions()
            raise


def main():
    try:
        gtk, glib, storage, dialogs, transfers = set_up()
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2
    app = Window(gtk, glib, storage, dialogs, transfers)
    app.window.show_all()
    gtk.main()
    return 0


if __name__ == '__main__':
    sys.exit(main())
