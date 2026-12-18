"""Local copy/move dialog flow. It cannot move the source until separately confirmed."""
import os
from contextlib import ExitStack
from dataclasses import dataclass


@dataclass(frozen=True)
class TransferSource:
    verb: str
    path: str
    parent_id: tuple
    entry: str
    before: os.stat_result


class Transfers:
    def __init__(self, owner, visible):
        self.owner = owner
        self.visible = visible
        self.s = owner.s
        self.checking = False
        self.pending = None

    def add_controls(self, pad):
        from gi.repository import Pango
        app = self.owner
        bar = app.g.Box(spacing=8)
        pad.pack_start(bar, False, False, 0)
        self.copy_button = app.button(bar, 'Copy', lambda: self.queue('copy'))
        self.cut_button = app.button(bar, 'Cut', lambda: self.queue('move'))
        self.paste_button = app.button(bar, 'Paste here…', self.paste)
        self.clear_button = app.button(bar, 'Clear transfer', self.clear_pending)
        self.copy_button.set_tooltip_text('Select one item to copy within this window (Ctrl+C in file list)')
        self.cut_button.set_tooltip_text('Select one item to move (Ctrl+X in file list). It stays in place until confirmed.')
        self.paste_button.set_tooltip_text('Review pasting into the folder open here (Ctrl+V in file list)')
        self.status = app.g.Label(xalign=0, width_chars=12, max_width_chars=60)
        self.status.set_ellipsize(Pango.EllipsizeMode.END)
        bar.pack_start(self.status, True, True, 0)

    def update_controls(self, can_transfer, selected):
        self.copy_button.set_sensitive(can_transfer and selected)
        self.cut_button.set_sensitive(can_transfer and selected)
        pending = self.pending
        self.paste_button.set_sensitive(can_transfer and pending is not None)
        self.clear_button.set_sensitive(pending is not None and not self.owner.busy)
        if pending is not None:
            verb = 'Copy' if pending.verb == 'copy' else 'Cut'
            label = f'{verb}: {self.visible(pending.entry)} from {self.visible(pending.path)}'
            self.status.set_text(label)
            self.status.set_tooltip_text(label)
        else:
            self.status.set_text('Nothing selected to paste')
            self.status.set_tooltip_text(None)

    def on_key(self, event):
        from gi.repository import Gdk
        if self.owner.busy or not self.owner.tree.is_focus() or not event.state & Gdk.ModifierType.CONTROL_MASK:
            return False
        keys = {Gdk.KEY_c: self.copy_button, Gdk.KEY_x: self.cut_button, Gdk.KEY_v: self.paste_button}
        button = keys.get(event.keyval)
        if button is None or not button.get_sensitive():
            return False
        button.clicked()
        return True

    def selected_source(self, verb):
        app = self.owner
        if app.search_mode:
            raise ValueError('Open the containing folder before choosing a transfer.')
        source = app.verify()
        entry = app.selected()
        before = self.s.inspect(source, entry)
        if not (self.s.is_regular(before) or self.s.is_directory(before)):
            raise ValueError('Only ordinary files and folders can be copied or moved.')
        return TransferSource(verb, app.path, self.s.node_id(os.fstat(source)), entry, before)

    def choose(self, verb):
        app, visible = self.owner, self.visible
        selection = self.selected_source(verb)
        form = app.dialogs.prompt(verb.title() + ' entry', 'Review destination…',
                                  f'From {visible(selection.path)}: {visible(selection.entry)}', fields=(
                                      ('Absolute destination folder', ''),
                                      ('Destination name', selection.entry if selection.entry.isprintable() else '')))
        if form is None:
            return
        path, name = form
        with self.s.folder(selection.path) as source, self.s.folder(path) as target:
            self.review(selection, source, target, path, name)

    def queue(self, verb):
        app = self.owner
        self.pending = self.selected_source(verb)
        app.update_actions()
        app.status.set_text('Nothing has moved or been copied. Open a destination folder, then choose Paste here.')

    def clear_pending(self, selection=None):
        app = self.owner
        if selection is None or self.pending is selection:
            self.pending = None
            app.update_actions()
            if selection is None:
                app.status.set_text('Pending transfer cleared. No files were changed.')

    def paste(self):
        app = self.owner
        selection = self.pending
        if selection is None or app.search_mode:
            raise ValueError('Choose an entry to copy or cut, then open the destination folder itself.')
        target = app.verify()
        path = app.path
        if self.s.node_id(os.fstat(target)) == selection.parent_id:
            raise ValueError('Open a different destination folder, or use Copy to… or Rename… to choose a new name.')
        try:
            with self.s.folder(selection.path) as source:
                self.review(selection, source, target, path, selection.entry, self.clear_pending)
        except FileNotFoundError:
            raise ValueError('The pending source or destination is no longer available. Review both folders before retrying.') from None

    def verify_source(self, selection, source):
        if self.s.node_id(os.fstat(source)) != selection.parent_id:
            raise ValueError('The source folder changed. Open it and choose the entry again.')
        self.owner.verify(source, selection.path)
        self.s.check_identity(self.s.inspect(source, selection.entry), selection.before)

    def review(self, selection, source, target, path, name, on_move=None):
        app, visible = self.owner, self.visible
        verb, entry, before = selection.verb, selection.entry, selection.before
        self.s.name(name)
        self.verify_source(selection, source)
        app.verify(target, path)
        target_id = self.s.node_id(os.fstat(target))
        crosses_volumes = verb == 'move' and before.st_dev != target_id[0]
        if crosses_volumes:
            title, action = 'Move between volumes', 'Copy first'
            message = (f'Copy {visible(entry)} from {visible(selection.path)} to {visible(path)} as {visible(name)}? '
                       'The original stays in place until you separately confirm moving it to Trash. '
                       'The copy uses private permissions and existing entries will not be replaced.')
        else:
            title, action = 'Confirm ' + verb, verb.title()
            message = (f'{action} {visible(entry)} from {visible(selection.path)} to {visible(path)} as {visible(name)}? '
                       'Existing entries will not be replaced.')
        if app.dialogs.prompt(title, action, message) is None:
            app.status.set_text('Canceled. No change.')
            return
        self.verify_source(selection, source)
        app.verify(target, path)
        self.start(selection, source, target, target_id, path, name, crosses_volumes, on_move)

    def start(self, selection, source, target, target_id, path, name, crosses_volumes, on_move):
        app = self.owner
        verb, entry, before = selection.verb, selection.entry, selection.before
        will_copy = verb == 'copy' or crosses_volumes
        control = self.s.CopyControl() if will_copy else None
        handles = ExitStack()
        def work():
            with handles:
                self.verify_source(selection, src)
                app.verify(dest, path)
                if control is not None:
                    return self.s.copy(src, entry, before, dest, name, control, receipt=crosses_volumes)
                self.s.move(src, entry, before, dest, name)
                return None
        def done(result):
            if crosses_volumes:
                self.finish_cross_volume(selection, target_id, path, name, result, on_move)
            else:
                if not will_copy and on_move:
                    on_move(selection)
                app.changed('Copy complete.' if will_copy else 'Move complete.')
        self.checking = False
        app.copy_control = control
        app.cancel_copy_button.set_label('Cancel copy')
        try:
            src = handles.enter_context(self.s.fd(os.dup(source)))
            dest = handles.enter_context(self.s.fd(os.dup(target)))
            app.background('Copy in progress…' if will_copy else 'Move in progress…', work, done)
        except (OSError, RuntimeError) as error:
            app.copy_control = None
            handles.close()
            if isinstance(error, OSError):
                raise
            raise ValueError('The background operation could not start. No changes were made.') from None
        if control is not None:
            app.cancel_copy_button.set_sensitive(True)
            app.cancel_copy_button.show()
            app.loop.timeout_add(150, self.show_progress, control)

    def finish_cross_volume(self, selection, target_id, path, name, published, on_move):
        app, visible = self.owner, self.visible
        source_path, source_id = selection.path, selection.parent_id
        entry, before = selection.entry, selection.before
        app.changed('Copy complete. The original is still in place.')
        item = 'folder' if self.s.is_directory(before) else 'file'
        if app.dialogs.prompt('Copy complete', 'Move original to Trash',
                              f'Copied {item} {visible(name)} to {visible(path)}. Move the original '
                              f'{visible(entry)} from {visible(source_path)} to its recoverable Trash?') is None:
            app.status.set_text('Copy kept. The original is still in place.')
            return

        control = self.s.CopyControl()

        def work():
            try:
                with self.s.folder(source_path) as source, self.s.folder(path) as destination:
                    if self.s.node_id(os.fstat(source)) != source_id or self.s.node_id(os.fstat(destination)) != target_id:
                        raise ValueError('The source or destination folder changed.')
                    self.s.verify_copied_tree(source, entry, destination, name, published, control)
                    app.verify(source, source_path)
                    app.verify(destination, path)
                    try:
                        control.publish(lambda: self.s.trash(source, entry, before))
                    except (OSError, ValueError) as error:
                        return False, 'Copy complete. Could not confirm the original moved to Trash: ' + visible(str(error))
            except self.s.CopyCancelled:
                return False, 'Check canceled. The copy and original are both still in place.'
            except (OSError, ValueError) as error:
                return False, 'Original kept. The copy or source could not be rechecked: ' + visible(str(error))
            return True, 'Moved between volumes. The original can be restored from this folder’s Trash.'

        def done(result):
            moved, message = result
            if moved and on_move:
                on_move(selection)
            app.changed(message)

        self.checking = True
        app.copy_control = control
        try:
            app.background('Checking both trees before moving the original to Trash…', work, done)
        except RuntimeError:
            app.copy_control = None
            app.status.set_text('Copy complete. The original is still in place because the recheck could not start.')
            return
        app.cancel_copy_button.set_label('Cancel check')
        app.cancel_copy_button.set_sensitive(True)
        app.cancel_copy_button.show()
        app.loop.timeout_add(150, self.show_progress, control, True)

    def show_progress(self, control, checking=False):
        app = self.owner
        if app.copy_control is not control:
            return False
        if not control.stopping.is_set() and app.cancel_copy_button.get_sensitive():
            text = (f'Checking source and copy: {control.copied_bytes:,} bytes checked.' if checking else
                    f'Copy in progress: {control.copied_bytes:,} bytes staged.')
            app.status.set_text(text)
        return True

    def cancel(self, *_args):
        app = self.owner
        if app.copy_control is None:
            return
        app.cancel_copy_button.set_sensitive(False)
        if app.copy_control.cancel():
            app.status.set_text('Canceling check. Waiting for the current filesystem call…' if self.checking else
                                'Canceling copy. Waiting for the current write or filesystem call to finish…')
        else:
            app.status.set_text('The original move is finishing. Wait for the result.' if self.checking else
                                'The copy is publishing. Wait for the result.')
