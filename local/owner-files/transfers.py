"""Local copy/move dialog flow. It cannot move the source until separately confirmed."""
import os


class Transfers:
    def __init__(self, owner, visible):
        self.owner = owner
        self.visible = visible
        self.s = owner.s
        self.checking = False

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
        self.checking = False
        app.copy_control = control
        app.cancel_copy_button.set_label('Cancel copy')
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
        source_path = app.path
        source_id = self.s.node_id(os.fstat(app.folder))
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
                        return 'Copy complete. Could not confirm the original moved to Trash: ' + visible(str(error))
            except self.s.CopyCancelled:
                return 'Check canceled. The copy and original are both still in place.'
            except (OSError, ValueError) as error:
                return 'Original kept. The copy or source could not be rechecked: ' + visible(str(error))
            return 'Moved between volumes. The original can be restored from this folder’s Trash.'

        self.checking = True
        app.copy_control = control
        try:
            app.background('Checking both trees before moving the original to Trash…', work, app.changed)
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
