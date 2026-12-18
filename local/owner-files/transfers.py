"""Local copy/move dialog flow. It cannot move the source until separately confirmed."""
import os


class Transfers:
    def __init__(self, owner, visible):
        self.owner = owner
        self.visible = visible
        self.s = owner.s

    def choose(self, verb):
        app, visible = self.owner, self.visible
        source = app.verify()
        entry = app.selected()
        before = self.s.inspect(source, entry)
        form = app.dialogs.prompt(verb.title() + ' entry', 'Review destination…',
                                  f'From {visible(app.path)}: {visible(entry)}', fields=(
                                      ('Absolute destination folder', ''),
                                      ('Destination name', entry if entry.isprintable() else '')))
        if form is None:
            return
        path, name = form
        with self.s.folder(path) as target:
            target_id = self.s.node_id(os.fstat(target))
            crosses_volumes = verb == 'move' and before.st_dev != target_id[0]
            if crosses_volumes:
                if not self.s.is_regular(before):
                    raise ValueError('For folders on different volumes, copy and verify the folder, then move the original to Trash separately.')
                title, action = 'Move between volumes', 'Copy first'
                message = (f'Copy {visible(entry)} to {visible(path)} as {visible(name)}? The original stays in '
                           'place until you separately confirm moving it to Trash. The copy uses private permissions.')
            else:
                title, action = 'Confirm ' + verb, verb.title()
                message = (f'{action} {visible(entry)} to {visible(path)} as {visible(name)}? '
                           'Existing entries will not be replaced.')
            if app.dialogs.prompt(title, action, message) is None:
                app.status.set_text('Canceled. No change.')
                return
            app.verify()
            app.verify(target, path)
            self.start(verb, source, entry, before, target, target_id, path, name, crosses_volumes)

    def start(self, verb, source, entry, before, target, target_id, path, name, crosses_volumes):
        app = self.owner
        dest = os.dup(target)
        will_copy = verb == 'copy' or crosses_volumes
        control = self.s.CopyControl() if will_copy else None
        def work():
            with self.s.fd(dest):
                if control is not None:
                    return self.s.copy(source, entry, before, dest, name, control, receipt=crosses_volumes)
                self.s.move(source, entry, before, dest, name)
                return None
        def done(result):
            if crosses_volumes:
                self.finish_cross_volume(entry, before, target_id, path, name, result)
            else:
                app.changed('Copy complete.' if will_copy else 'Move complete.')
        app.copy_control = control
        try:
            app.background('Copy in progress…' if will_copy else 'Move in progress…', work, done)
        except RuntimeError:
            app.copy_control = None
            os.close(dest)
            raise ValueError('The background operation could not start. No changes were made.') from None
        if control is not None:
            app.cancel_copy_button.set_sensitive(True)
            app.cancel_copy_button.show()
            app.loop.timeout_add(150, self.show_progress, control)

    def finish_cross_volume(self, entry, before, target_id, path, name, published):
        app, visible = self.owner, self.visible
        app.changed('Copy complete. The original is still in place.')
        if app.dialogs.prompt('Copy complete', 'Move original to Trash',
                              f'Copied {visible(name)} to {visible(path)}. Move the original '
                              f'{visible(entry)} from {visible(app.path)} to its recoverable Trash?') is None:
            app.status.set_text('Copy kept. The original is still in place.')
            return
        try:
            source = app.verify()
            with self.s.folder(path) as destination:
                if self.s.node_id(os.fstat(destination)) != target_id:
                    raise ValueError('The destination folder changed.')
                self.s.check_identity(self.s.inspect(destination, name), published)
                self.s.check_identity(self.s.inspect(source, entry), before)
        except (OSError, ValueError) as error:
            app.status.set_text('Original kept. The copy or source could not be rechecked: ' + visible(str(error)))
            return
        try:
            self.s.trash(source, entry, before)
        except (OSError, ValueError) as error:
            app.status.set_text('Copy complete. Could not confirm the original moved to Trash: ' + visible(str(error)))
            return
        app.changed('Moved between volumes. The original can be restored from this folder’s Trash.')

    def show_progress(self, control):
        app = self.owner
        if app.copy_control is not control:
            return False
        if not control.stopping.is_set() and app.cancel_copy_button.get_sensitive():
            app.status.set_text(f'Copy in progress: {control.copied_bytes:,} bytes staged.')
        return True

    def cancel(self, *_args):
        app = self.owner
        if app.copy_control is None:
            return
        app.cancel_copy_button.set_sensitive(False)
        if app.copy_control.cancel():
            app.status.set_text('Canceling copy. Waiting for the current write or filesystem call to finish…')
        else:
            app.status.set_text('The copy is publishing. Wait for the result.')
