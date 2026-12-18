"""Run the real GTK widgets on a disposable local display and synthetic files."""
import os
from pathlib import Path
from threading import Event
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'local' / 'owner-files'))
import window


def require(value, detail):
    if not value:
        raise AssertionError(detail)


def tree(widget):
    yield widget
    if isinstance(widget, Gtk.Container):
        for child in widget.get_children():
            yield from tree(child)


def settle(predicate, seconds=4):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        while Gtk.events_pending():
            Gtk.main_iteration_do(False)
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError('Window state did not settle')


def choose(app, row):
    app.tree.set_cursor(Gtk.TreePath.new_from_indices([app.names.index(row)]))


def button(app, title):
    return next(item for item in tree(app.window) if isinstance(item, Gtk.Button) and item.get_label() == title)


def session():
    def snap(widget, key):
        if not shots or (shot_filter and key != shot_filter):
            return
        native = widget.get_window()
        x, y = native.get_root_origin()
        snapshot = """
import sys
import gi
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk
root = Gdk.get_default_root_window()
pix = Gdk.pixbuf_get_from_window(root, *map(int, sys.argv[2:]))
if pix is None: raise RuntimeError('Native window has no visible pixels')
pix.savev(sys.argv[1], 'png', [], [])
"""
        # Capture through a separate X client, not the app's Cairo UI drawing context.
        subprocess.run([sys.executable, '-c', snapshot, str(shots / (key + '.png')),
                        *map(str, (x, y, native.get_width(), native.get_height()))], check=True, timeout=6)


    def respond(title, confirmation, fields=(), body=None, validation=None, shot=None):
        deadline = time.monotonic() + 4
        def action():
            try:
                dlg = next((item for item in Gtk.Window.list_toplevels()
                            if isinstance(item, Gtk.Dialog) and item.get_visible() and item.get_title() == title), None)
                if dlg is None:
                    if time.monotonic() < deadline:
                        return True
                    raise AssertionError('Expected dialog did not open: ' + title)
                all_widgets = list(tree(dlg))
                for entry, text in zip((widget for widget in all_widgets if isinstance(widget, Gtk.Entry)), fields, strict=True):
                    entry.set_text(text)
                if body is not None:
                    view = next(widget for widget in all_widgets if isinstance(widget, Gtk.TextView))
                    view.get_buffer().set_text(body)
                if validation:
                    validation(all_widgets)
                if shot and shots and (not shot_filter or shot_filter == shot):
                    def capture_and_reply():
                        try:
                            snap(dlg, shot)
                        except (RuntimeError, subprocess.SubprocessError) as error:
                            captured.append(error)
                        finally:
                            dlg.response(confirmation)
                        return False
                    GLib.timeout_add(100, capture_and_reply)
                else:
                    dlg.response(confirmation)
            except (AssertionError, RuntimeError, StopIteration, TypeError, ValueError) as error:
                captured.append(error)
                for item in Gtk.Window.list_toplevels():
                    if isinstance(item, Gtk.Dialog) and item.get_visible():
                        item.response(Gtk.ResponseType.CANCEL)
            return False
        GLib.timeout_add(150, action)

    def ready(app, expected):
        require(not captured, f'Dialog checks failed: {captured}')
        settle(lambda: not app.busy and expected in app.status.get_text())

    with tempfile.TemporaryDirectory(prefix='file-manager-demo-') as home:
        base = Path(home)
        source, destination = base / 'Notes', base / 'Backup'
        source.mkdir(mode=0o700)
        destination.mkdir(mode=0o700)
        (source / 'Archive α').mkdir()
        (source / 'Archive α' / '2026 sample.txt').write_text('synthetic archive\n', encoding='utf-8')
        original = b'Synthetic meeting notes.\nFollow up on the sample proposal.\n'
        (source / 'Meeting notes.txt').write_bytes(original)
        app = window.Window(Gtk, GLib, storage, Dialogs, Transfers)
        captured = []
        app.window.show_all()
        settle(lambda: app.window.get_window() is not None)
        require(app.path is None and 'No folders have been read' in app.status.get_text(), 'Opens without a folder')
        app.address.set_text(str(source))
        app.address.emit('activate')
        ready(app, '2 entries')
        previous = list(app.names)
        started, release = Event(), Event()

        def delayed_search(_folder, _term, cancel):
            started.set()
            if not release.wait(3):
                raise ValueError('The fixture did not release its search.')
            require(cancel.is_set(), 'GTK sets the cancellation flag')
            return ['obsolete fixture result'], False

        with patch.object(storage, 'search', delayed_search):
            app.query.set_text('fixture to cancel')
            app.query.emit('activate')
            try:
                settle(started.is_set)
                require(app.cancel_search_button.get_visible() and app.cancel_search_button.get_sensitive(), 'Cancellation is available while searching')
                app.cancel_search_button.clicked()
                require('Waiting for the current filesystem read' in app.status.get_text(), 'The cancellation has an honest wait state')
                framed = []
                def capture_cancel():
                    snap(app.window, 'native-search-cancel')
                    framed.append(True)
                    return False
                GLib.timeout_add(100, capture_cancel)
                settle(lambda: bool(framed))
            finally:
                release.set()
            ready(app, 'Search canceled. The previous view is unchanged.')
        require(app.names == previous and app.path == str(source) and not app.search_mode, 'Canceled or late results did not replace the prior listing')
        require(not app.cancel_search_button.get_visible() and app.query.has_focus(), 'Cancel returns keyboard focus to search')
        app.query.set_text('2026 SAMPLE')
        app.query.emit('activate')
        ready(app, '1 match.')
        require(app.names == ['Archive α/2026 sample.txt'], 'Nested Unicode search result')
        # A benign replacement after search is not selected from the old result.
        match = source / 'Archive α' / '2026 sample.txt'
        newer_match = source / 'Archive α' / '2026 new fixture.txt'
        newer_match.write_bytes(match.read_bytes())
        newer_match.replace(match)
        choose(app, app.names[0])
        app.tree.emit('row-activated', Gtk.TreePath.new_from_indices([0]), app.tree.get_column(0))
        require(app.search_mode and app.path == str(source) and 'This search result changed' in app.status.get_text(),
                'A changed result does not activate or replace the search view')
        framed_stale = []
        def capture_stale():
            snap(app.window, 'native-search-stale')
            framed_stale.append(True)
            return False
        GLib.timeout_add(100, capture_stale)
        settle(lambda: bool(framed_stale))
        app.query.emit('activate')
        ready(app, '1 match.')
        choose(app, app.names[0])
        app.tree.emit('row-activated', Gtk.TreePath.new_from_indices([0]), app.tree.get_column(0))
        require(app.path.endswith('/Archive α'), 'Search result opened the exact folder')
        app.back_button.clicked()
        require(app.path == str(source) and app.forward_button.get_sensitive(), 'Back opens the same folder and retains Forward')
        app.forward_button.clicked()
        require(app.path.endswith('/Archive α'), 'Forward returns to the exact Unicode folder')
        app.up_button.clicked()
        (source / 'Archive α').rename(source / 'Original archive position')
        (source / 'Archive α').mkdir()
        app.back_button.clicked()
        require(app.path == str(source) and 'folder in history changed' in app.status.get_text(), 'History did not silently open a replacement folder')
        (source / 'Archive α').rmdir()
        (source / 'Original archive position').rename(source / 'Archive α')
        app.back_button.clicked()
        require(app.path.endswith('/Archive α'), 'Rechecking permits the restored original directory')
        app.address.set_text(str(destination))
        app.address.emit('activate')
        ready(app, '0 entries')
        require(not app.forward_button.get_sensitive(), 'New navigation drops branch of forward history')
        app.address.set_text(str(source))
        app.address.emit('activate')
        ready(app, '2 entries')
        from gi.repository import Gdk
        app.tree.grab_focus()
        shortcut = Gdk.Event.new(Gdk.EventType.KEY_PRESS)
        shortcut.keyval = Gdk.KEY_l
        shortcut.state = Gdk.ModifierType.CONTROL_MASK
        require(app.window.emit('key-press-event', shortcut), 'Ctrl+L handled by the actual window')
        require(app.address.is_focus() and app.address.get_selection_bounds() == (0, len(str(source))), 'Ctrl+L selects the current address')
        choose(app, 'Meeting notes.txt')
        def verify_preview(widgets):
            text = next(widget for widget in widgets if isinstance(widget, Gtk.TextView)).get_buffer()
            require('Synthetic meeting notes.' in text.get_text(text.get_start_iter(), text.get_end_iter(), True), 'Real preview shows the file')
        respond('File preview', Gtk.ResponseType.CLOSE, validation=verify_preview)
        button(app, 'Preview').clicked()
        require(not captured, str(captured))
        from image_fixtures import indexed_sample, sample_png
        import image_preview
        image_path = source / 'Orbit study.PNG'
        image_original = sample_png(bits=16)
        image_path.write_bytes(image_original)
        app.refresh()
        choose(app, image_path.name)

        def inspect_image(widgets):
            image = next(widget for widget in widgets if isinstance(widget, Gtk.Image) and widget.get_pixbuf())
            labels = [widget for widget in widgets if isinstance(widget, Gtk.Label)]
            buttons = {widget.get_tooltip_text(): widget for widget in widgets if isinstance(widget, Gtk.Button)}
            require(any(widget.get_text() == image_path.name for widget in labels), 'Image preview names the exact file')
            require(any(widget.get_text() == '640 × 416 pixels · Zoom 100%' for widget in labels), 'Dimensions and zoom are readable')
            original = image.get_pixbuf()
            require((original.get_width(), original.get_height()) == (640, 416), 'PNG drew exact-size pixels')
            require(bytes(original.get_pixels()[:3]) == bytes((21, 39, 49)), 'GTK received the validated RGB pixels')
            require(not buttons['Zoom in'].get_sensitive(), 'Zoom is bounded at 100%')
            buttons['Zoom out'].clicked()
            require(image.get_pixbuf().get_width() == 480, 'Zoom out resizes the in-memory pixels')
            buttons['Zoom in'].clicked()
            require(image.get_pixbuf().get_width() == 640, 'Zoom in returns to 100%')

        respond('Image preview', Gtk.ResponseType.CLOSE, validation=inspect_image, shot='native-rgb16-preview')
        button(app, 'Preview').clicked()
        ready(app, 'Image preview closed')
        require(not captured, str(captured))
        require(image_path.read_bytes() == image_original, 'Preview leaves the source bytes unchanged')
        palette_path = source / 'Palette study café.png'
        palette_original = indexed_sample(bits=4, interlace=1)
        palette_path.write_bytes(palette_original)
        app.refresh()
        choose(app, palette_path.name)

        def inspect_palette(widgets):
            image = next(widget for widget in widgets if isinstance(widget, Gtk.Image) and widget.get_pixbuf())
            labels = [widget.get_text() for widget in widgets if isinstance(widget, Gtk.Label)]
            require(palette_path.name in labels and '480 × 320 pixels · Zoom 100%' in labels, 'Indexed PNG has the exact name and dimensions')
            bitmap = image.get_pixbuf()
            require(bitmap.get_has_alpha() and bitmap.get_n_channels() == 4, 'GTK receives indexed transparency as RGBA pixels')
            data = bitmap.get_pixels()
            stride = bitmap.get_rowstride()
            for (x, y), color in [((0, 0), (0, 0, 0, 0)), ((40, 40), (70, 104, 112, 128)),
                                  ((170, 162), (88, 202, 185, 255)), ((290, 120), (246, 212, 136, 255))]:
                at = y * stride + x * 4
                require(bytes(data[at:at + 4]) == bytes(color), 'Indexed PNG maps the exact palette and alpha value')

        respond('Image preview', Gtk.ResponseType.CLOSE, validation=inspect_palette, shot='native-adam7-preview')
        button(app, 'Preview').clicked()
        ready(app, 'Image preview closed')
        require(not captured, str(captured))
        require(palette_path.read_bytes() == palette_original, 'Indexed preview leaves its original unchanged')
        palette_path.unlink()
        app.refresh()
        choose(app, image_path.name)
        decode = image_preview.decode_png
        def replace_before_display(data):
            pixels = decode(data)
            image_path.rename(source / 'Original fixture')
            image_path.write_bytes(b'new local file')
            return pixels
        with patch.object(image_preview, 'decode_png', replace_before_display):
            button(app, 'Preview').clicked()
            ready(app, 'selected image changed or is unavailable')
        require(not any(item.get_visible() and item.get_title() == 'Image preview' for item in Gtk.Window.list_toplevels()),
                'A replaced file is not shown as the selected image')
        (source / 'Original fixture').unlink()
        app.refresh()
        choose(app, image_path.name)
        button(app, 'Preview').clicked()
        ready(app, 'not a readable PNG image')
        image_path.unlink()
        (source / 'not-an-image.txt').write_text('Synthetic neighbouring bytes')
        image_path.symlink_to('not-an-image.txt')
        app.refresh()
        choose(app, image_path.name)
        button(app, 'Preview').clicked()
        require(not any(item.get_visible() and item.get_title() == 'Image preview' for item in Gtk.Window.list_toplevels()),
                'A link never opens an image preview')
        image_path.unlink()
        (source / 'not-an-image.txt').unlink()
        app.refresh()
        choose(app, 'Meeting notes.txt')
        print('PASS: native 16-bit RGB and interlaced 4-bit indexed PNG pixels, transparency, zoom, unchanged bytes, replaced/corrupt/linked input refusal')
        if os.environ.get('OWNER_FILES_SMOKE_PDF') == '1':
            from pdf_fixtures import sample_pdf
            sample = source / 'Static document.PDF'
            sample.write_bytes(sample_pdf())
            sample_original = sample.read_bytes()
            app.refresh()
            choose(app, sample.name)

            import pdf_preview
            actual_render = pdf_preview.render_pdf
            requests = []

            def trace_pdf(data, page=1):
                requests.append(page)
                return actual_render(data, page)

            def interact_pdf(widgets):
                captions = [item for item in widgets if isinstance(item, Gtk.Label)]
                require(any('Static document.PDF' == item.get_text() for item in captions), 'PDF window identifies the exact file')
                image = next(item for item in widgets if isinstance(item, Gtk.Image) and item.get_pixbuf() is not None)
                require(image.get_pixbuf().get_width() == 768, 'A real static raster is visible at 75%')
                buttons = {item.get_label(): item for item in widgets if isinstance(item, Gtk.Button)}
                require('Page 1 of 2' in [item.get_text() for item in captions] and requests == [1], 'Page 2 is not rendered before selection')
                require(not buttons['Previous page'].get_sensitive(), 'Previous is unavailable at the first page')
                buttons['+'].clicked()
                require(image.get_pixbuf().get_width() == 1024 and not buttons['+'].get_sensitive(), 'Zoom preserves the raster bound')
                buttons['−'].clicked()
                require(image.get_pixbuf().get_width() == 768, 'Zoom out works without re-reading the PDF')
                buttons['Next page'].clicked()
                settle(lambda: 'Page 2 of 2' in [item.get_text() for item in captions])
                require(requests == [1, 2] and not buttons['Next page'].get_sensitive(), 'Only the requested page is rendered and end-of-document disables Next')
                require(image.get_pixbuf().get_height() == 768, 'Showing the second page’s own raster')
                buttons['Previous page'].clicked()
                settle(lambda: 'Page 1 of 2' in [item.get_text() for item in captions])
                require(requests == [1, 2, 1] and not buttons['Previous page'].get_sensitive(), 'Previous returns to exact page 1')
                buttons['Next page'].clicked()
                settle(lambda: 'Page 2 of 2' in [item.get_text() for item in captions])
                buttons['−'].clicked()
                require(image.get_pixbuf().get_height() == 512, '50% zoom fits the square second page in the preview')

            with patch.object(pdf_preview, 'render_pdf', trace_pdf):
                respond('PDF preview', Gtk.ResponseType.CLOSE, validation=interact_pdf, shot='native-pdf-preview-pages')
                button(app, 'Preview').clicked()
                ready(app, 'PDF preview closed')
            require(sample.read_bytes() == sample_original, 'Preview does not modify PDF bytes')

            def failed_pdf(data, page=1):
                if page == 2:
                    raise pdf_preview.UnsupportedPDF('Synthetic render failure')
                return actual_render(data, page)

            def failed_and_changed(widgets):
                captions = [item for item in widgets if isinstance(item, Gtk.Label)]
                buttons = {item.get_label(): item for item in widgets if isinstance(item, Gtk.Button)}
                buttons['Next page'].clicked()
                settle(lambda: any('could not be rendered' in item.get_text() for item in captions))
                require('Page 1 of 2' in [item.get_text() for item in captions], 'On failure the last good page stays visible')
                sample.write_bytes(sample_original + b'\n% Changed during reading\n')
                buttons['Next page'].clicked()
                require(any('changed or is unavailable' in item.get_text() for item in captions), 'Stale file asks to reopen')
                require(not buttons['Next page'].get_sensitive(), 'No stale navigation after replacement or edit')

            with patch.object(pdf_preview, 'render_pdf', failed_pdf):
                respond('PDF preview', Gtk.ResponseType.CLOSE, validation=failed_and_changed)
                button(app, 'Preview').clicked()
                ready(app, 'PDF preview closed')
            sample.write_bytes(sample_original)
            app.refresh()
            choose(app, sample.name)

            def replace_while_rendering(data, page=1):
                raster = actual_render(data, page)
                if page == 2:
                    sample.write_bytes(sample_original + b'\n% Changed during rendering\n')
                return raster

            def reject_delayed_page(widgets):
                captions = [item for item in widgets if isinstance(item, Gtk.Label)]
                buttons = {item.get_label(): item for item in widgets if isinstance(item, Gtk.Button)}
                buttons['Next page'].clicked()
                settle(lambda: any('changed or is unavailable' in item.get_text() for item in captions))
                require('Page 1 of 2' in [item.get_text() for item in captions], 'A newly rendered page is never displayed after the source changes')

            with patch.object(pdf_preview, 'render_pdf', replace_while_rendering):
                respond('PDF preview', Gtk.ResponseType.CLOSE, validation=reject_delayed_page)
                button(app, 'Preview').clicked()
                ready(app, 'PDF preview closed')
            sample.write_bytes(b'%PDF-1.4\nSynthetic broken file')
            app.refresh()
            choose(app, sample.name)
            button(app, 'Preview').clicked()
            ready(app, 'PDF preview could not complete')
            sample.unlink()
            app.refresh()
            choose(app, 'Meeting notes.txt')
            print('PASS: bounded native PDF page navigation, on-demand rendering, zoom, stale/failing page behavior, and corrupt-file error')
        from codecs import BOM_UTF16_LE
        marked = source / 'Encoding study café.txt'
        marked_text = 'Summary café · αβ\r\nSynthetic text 𝔸 in UTF-16.\r\n'
        marked_original = BOM_UTF16_LE + marked_text.encode('utf-16-le')
        marked.write_bytes(marked_original)
        app.refresh()
        choose(app, marked.name)

        def assert_bom_preview(widgets):
            labels = [item.get_text() for item in widgets if isinstance(item, Gtk.Label)]
            require(any(marked.name in text and 'UTF-16 LE (BOM)' in text for text in labels), 'Preview identifies the exact file and its BOM')
            buffer = next(widget for widget in widgets if isinstance(widget, Gtk.TextView)).get_buffer()
            require('Summary café · αβ' in buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), True), 'Preview decodes exact Unicode text')

        respond('File preview', Gtk.ResponseType.CLOSE, validation=assert_bom_preview, shot='native-utf16-preview')
        button(app, 'Preview').clicked()

        def assert_bom_editor(widgets):
            labels = [item.get_text() for item in widgets if isinstance(item, Gtk.Label)]
            require(any('UTF-16 LE (BOM), up to 64 KiB on disk' in text for text in labels), 'Editor shows the encoding and disk byte limit')
            buffer = next(widget for widget in widgets if isinstance(widget, Gtk.TextView)).get_buffer()
            require(buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), True) == marked_text, 'Editor retains CRLF and Unicode exactly')

        respond('Edit text file', Gtk.ResponseType.OK, validation=assert_bom_editor, shot='native-utf16-editor')
        button(app, 'Edit text…').clicked()
        ready(app, 'No changes to save')
        require(marked.read_bytes() == marked_original and storage.list_trash(app.folder) == ([], False), 'Unchanged edit writes nothing')
        edit_text = marked_text + 'Added line café.\r\n'
        respond('Edit text file', Gtk.ResponseType.OK, body=edit_text)

        def assert_bom_review(widgets):
            labels = [item.get_text() for item in widgets if isinstance(item, Gtk.Label)]
            require(any(marked.name in text and 'UTF-16 LE (BOM)' in text and 'Trash' in text for text in labels), 'Review names the exact encoding and recovery')
            require('Opened version' in labels and 'Your draft' in labels, 'Comparison labels distinguish the source and draft')
            views = [item for item in widgets if isinstance(item, Gtk.TextView)]
            require(len(views) == 2 and all(not view.get_editable() for view in views), 'Both comparison views are read-only')
            texts = [view.get_buffer().get_text(*view.get_buffer().get_bounds(), True) for view in views]
            require(texts == [marked_text, edit_text], 'Review shows exact opened and draft text, including CRLF')
            keep_editing = next(item for item in widgets if isinstance(item, Gtk.Button) and item.get_label() == 'Keep editing')
            require(keep_editing.has_default(), 'Keep editing is the default review action')
            require(marked.read_bytes() == marked_original, 'No bytes changed before approval')

        GLib.timeout_add(420, lambda: (respond('Confirm replacement', Gtk.ResponseType.OK, validation=assert_bom_review, shot='native-utf16-review'), False)[1])
        button(app, 'Edit text…').clicked()
        ready(app, 'The previous file is in this folder’s Trash')
        require(marked.read_bytes() == BOM_UTF16_LE + edit_text.encode('utf-16-le'), 'Reviewed replacement preserves UTF-16 LE, BOM and CRLF')
        rows, truncated = storage.list_trash(app.folder)
        require(not truncated and len(rows) == 1 and rows[0][1] == marked.name, 'The exact prior version is recoverable')
        storage.restore(app.folder, rows[0][0], 'Original encoding study.txt')
        restored_text = source / 'Original encoding study.txt'
        require(restored_text.read_bytes() == marked_original, 'Recovery keeps exact original bytes')
        marked.unlink()
        restored_text.unlink()
        app.refresh()
        choose(app, 'Meeting notes.txt')
        print('PASS: native BOM preview, exact Unicode and CRLF edit, encoding confirmation, reviewed write and byte-exact recovery')
        edited_text = 'Revised fixture text.\n'
        respond('Edit text file', Gtk.ResponseType.OK, body=edited_text)
        # The follow-up editor and discard dialog each open only after their predecessor closes.
        GLib.timeout_add(300, lambda: (respond('Confirm replacement', Gtk.ResponseType.CANCEL, shot='replacement-confirmation'), False)[1])
        def keep_draft(widgets):
            buff = next(widget for widget in widgets if isinstance(widget, Gtk.TextView)).get_buffer()
            require(buff.get_text(buff.get_start_iter(), buff.get_end_iter(), True) == edited_text, 'Cancel retains the exact draft')
        GLib.timeout_add(580, lambda: (respond('Edit text file', Gtk.ResponseType.CANCEL, validation=keep_draft, shot='retained-edit-draft'), False)[1])
        GLib.timeout_add(860, lambda: (respond('Discard unsaved text?', Gtk.ResponseType.OK), False)[1])
        button(app, 'Edit text…').clicked()
        ready(app, 'No draft was saved')
        require((source / 'Meeting notes.txt').read_bytes() == original, 'Canceled replacement changed no bytes')
        choose(app, 'Meeting notes.txt')
        respond('Edit text file', Gtk.ResponseType.OK, body=edited_text)
        def alter_source(_widgets):
            (source / 'Meeting notes.txt').write_bytes(b'External update in the fixture.\n')
        GLib.timeout_add(300, lambda: (respond('Confirm replacement', Gtk.ResponseType.OK, validation=alter_source), False)[1])
        GLib.timeout_add(580, lambda: (respond('Edit text file', Gtk.ResponseType.OK, validation=keep_draft), False)[1])
        occupied = source / 'Occupied recovery.txt'
        occupied.write_bytes(b'Keep this separately saved file.')

        def check_copy_review(widgets):
            views = [item for item in widgets if isinstance(item, Gtk.TextView)]
            require(len(views) == 1 and not views[0].get_editable(), 'Copy review shows a read-only draft')
            buffer = views[0].get_buffer()
            require(buffer.get_text(*buffer.get_bounds(), True) == edited_text, 'Copy review shows exactly what will be saved')

        GLib.timeout_add(860, lambda: (respond('Save draft as new file', Gtk.ResponseType.CANCEL,
                                              fields=(occupied.name,), validation=check_copy_review), False)[1])
        GLib.timeout_add(1140, lambda: (respond('Edit text file', Gtk.ResponseType.OK, validation=keep_draft), False)[1])
        GLib.timeout_add(1420, lambda: (respond('Save draft as new file', Gtk.ResponseType.OK,
                                               fields=(occupied.name,), validation=check_copy_review), False)[1])
        GLib.timeout_add(1700, lambda: (respond('Edit text file', Gtk.ResponseType.OK, validation=keep_draft), False)[1])
        GLib.timeout_add(1980, lambda: (respond('Save draft as new file', Gtk.ResponseType.OK,
                                               fields=('Recovered edit.txt',), validation=check_copy_review, shot='saved-draft-copy-review'), False)[1])
        button(app, 'Edit text…').clicked()
        ready(app, 'Draft saved as a new file')
        require((source / 'Recovered edit.txt').read_text(encoding='utf-8') == edited_text, 'Draft saved exactly under new name')
        require((source / 'Meeting notes.txt').read_bytes() == b'External update in the fixture.\n', 'Newer file was not overwritten')
        require(storage.list_trash(app.folder) == ([], False), 'An already stale edit creates no incomplete Trash item')
        require(occupied.read_bytes() == b'Keep this separately saved file.', 'The occupied copy destination was never overwritten')
        occupied.unlink()
        (source / 'Recovered edit.txt').unlink()
        (source / 'Meeting notes.txt').write_bytes(original)
        app.refresh()
        choose(app, 'Meeting notes.txt')
        respond('Copy entry', Gtk.ResponseType.OK, fields=(str(destination), 'Local copy.txt'))
        GLib.timeout_add(300, lambda: (respond('Confirm copy', Gtk.ResponseType.OK), False)[1])
        button(app, 'Copy to…').clicked()
        ready(app, 'Copy complete')
        require((destination / 'Local copy.txt').read_bytes() == original, 'Copy matches selected source')
        # Hold a synthetic copy at its first staged write, then use the actual Cancel Copy button.
        cancel_source = source / 'Cancelable.bin'
        cancel_source.write_bytes(b'C' * (2 * storage.BUFFER))
        app.refresh()
        choose(app, cancel_source.name)
        original_advance = storage.CopyControl.advance
        def hold_for_click(control, count):
            original_advance(control, count)
            if not control.stopping.wait(4):
                raise ValueError('Copy cancel was not observed by the worker')
            control.check()
        with patch.object(storage.CopyControl, 'advance', hold_for_click):
            respond('Copy entry', Gtk.ResponseType.OK, fields=(str(destination), 'Canceled copy.bin'))
            GLib.timeout_add(300, lambda: (respond('Confirm copy', Gtk.ResponseType.OK), False)[1])
            button(app, 'Copy to…').clicked()
            settle(lambda: '1,048,576 bytes staged' in app.status.get_text())
            presented = time.monotonic() + 0.12
            settle(lambda: time.monotonic() >= presented)
            snap(app.window, 'copy-progress')
            app.cancel_copy_button.clicked()
            ready(app, 'Copy canceled')
        require(not (destination / 'Canceled copy.bin').exists(), 'No file published by canceled copy')
        require(not any(item.name.startswith('.agent-os-stage-') for item in destination.iterdir()), 'No partial staging residue')
        require(cancel_source.stat().st_size == 2 * storage.BUFFER, 'Source unchanged after cancellation')
        cancel_source.unlink()
        app.refresh()
        def press_file_key(key):
            app.tree.grab_focus()
            shortcut = Gdk.Event.new(Gdk.EventType.KEY_PRESS)
            shortcut.keyval = key
            shortcut.state = Gdk.ModifierType.CONTROL_MASK
            require(app.window.emit('key-press-event', shortcut), 'File-list transfer shortcut handled')

        clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        clipboard.set_text('Synthetic clipboard sentinel', -1)
        choose(app, 'Archive α')
        press_file_key(Gdk.KEY_c)
        ready(app, 'Nothing has moved or been copied')
        require(clipboard.wait_for_text() == 'Synthetic clipboard sentinel', 'Copy does not touch the OS clipboard')
        button(app, 'Paste here…').clicked()
        ready(app, 'different destination')
        app.open(str(destination))
        require(app.transfers.paste_button.get_sensitive(), 'Browsing keeps the internal transfer ready')
        require('Archive α' in app.transfers.status.get_text(), 'The exact pending item remains listed')
        if shots and (not shot_filter or shot_filter == 'pending-transfer'):
            n = time.monotonic() + 0.14
            settle(lambda: time.monotonic() >= n)
            snap(app.window, 'pending-transfer')
        respond('Confirm copy', Gtk.ResponseType.CANCEL, shot='paste-review')
        press_file_key(Gdk.KEY_v)
        ready(app, 'Canceled. No change.')
        require(not (destination / 'Archive α').exists(), 'Cancel did not publish a destination')
        respond('Confirm copy', Gtk.ResponseType.OK)
        button(app, 'Paste here…').clicked()
        ready(app, 'Copy complete')
        require((destination / 'Archive α' / '2026 sample.txt').read_bytes() == b'synthetic archive\n', 'Exact Unicode folder copy')
        require((source / 'Archive α').exists() and app.transfers.pending.verb == 'copy', 'Copy keeps source and reusable transfer')
        button(app, 'Clear transfer').clicked()
        require(not app.transfers.paste_button.get_sensitive() and app.transfers.pending is None, 'Clear drops only the pending transfer')
        app.open(str(source))
        transfer_item = source / 'Transfer check.txt'
        transfer_item.write_bytes(b'original selection')
        app.refresh()
        choose(app, transfer_item.name)
        press_file_key(Gdk.KEY_x)
        app.open(str(destination))
        transfer_item.write_bytes(b'changed after Cut')
        button(app, 'Paste here…').clicked()
        ready(app, 'selected entry changed')
        require(not (destination / transfer_item.name).exists(), 'A queued stale file cannot be moved')
        require(transfer_item.read_bytes() == b'changed after Cut', 'Stale selection left original unchanged')
        app.open(str(source))
        choose(app, transfer_item.name)
        press_file_key(Gdk.KEY_x)
        app.open(str(destination))
        old_target = destination / transfer_item.name
        old_target.write_bytes(b'keep the existing destination')
        respond('Confirm move', Gtk.ResponseType.OK)
        button(app, 'Paste here…').clicked()
        ready(app, 'destination exists')
        require(old_target.read_bytes() == b'keep the existing destination' and transfer_item.exists(), 'No copy or move overwrote the occupied name')
        old_target.unlink()
        def change_during_review(_widgets):
            transfer_item.write_bytes(b'another edit during confirmation')
        respond('Confirm move', Gtk.ResponseType.OK, validation=change_during_review)
        button(app, 'Paste here…').clicked()
        ready(app, 'selected entry changed')
        require(not old_target.exists() and transfer_item.exists(), 'Source changes during review stop the move')
        app.open(str(source))
        choose(app, transfer_item.name)
        press_file_key(Gdk.KEY_x)
        app.open(str(destination))
        respond('Confirm move', Gtk.ResponseType.OK)
        button(app, 'Paste here…').clicked()
        ready(app, 'Move complete')
        require(not transfer_item.exists() and old_target.read_bytes() == b'another edit during confirmation', 'Cut moved the exact reviewed bytes')
        require(app.transfers.pending is None and not app.transfers.paste_button.get_sensitive(), 'Successful cut is consumed')
        require(clipboard.wait_for_text() == 'Synthetic clipboard sentinel', 'Cut and Paste leave the OS clipboard unchanged')
        app.open(str(source))
        choose(app, 'Archive α')
        press_file_key(Gdk.KEY_c)
        app.open(str(destination))
        alternate_parent = base / 'Notes holding'
        source.rename(alternate_parent)
        source.mkdir(mode=0o700)
        try:
            button(app, 'Paste here…').clicked()
            ready(app, 'source folder changed')
            require((destination / 'Archive α' / '2026 sample.txt').read_bytes() == b'synthetic archive\n', 'A swapped source parent did not touch existing bytes')
        finally:
            source.rmdir()
            alternate_parent.rename(source)
        new_destination = base / 'Paste target'
        new_destination.mkdir(mode=0o700)
        app.open(str(new_destination))
        held_destination = base / 'Paste target holding'
        def change_destination_during_review(_widgets):
            new_destination.rename(held_destination)
            new_destination.mkdir(mode=0o700)
        respond('Confirm copy', Gtk.ResponseType.OK, validation=change_destination_during_review)
        button(app, 'Paste here…').clicked()
        ready(app, 'That folder changed')
        require(not list(new_destination.iterdir()) and not list(held_destination.iterdir()), 'Neither destination was written after replacement')
        button(app, 'Clear transfer').clicked()
        app.open(str(source))
        choose(app, 'Meeting notes.txt')
        respond('Confirm Move to Trash', Gtk.ResponseType.OK)
        button(app, 'Move to Trash…').clicked()
        ready(app, 'Moved to Trash')
        require(not (source / 'Meeting notes.txt').exists(), 'Trash removed the entry from its original folder')
        respond('Folder Trash', Gtk.ResponseType.OK, fields=('',))
        button(app, 'Open Trash…').clicked()
        ready(app, 'Restored from Trash')
        require((source / 'Meeting notes.txt').read_bytes() == original, 'Restore recovered original bytes')
        choose(app, 'Meeting notes.txt')
        respond('Confirm Move to Trash', Gtk.ResponseType.OK)
        button(app, 'Move to Trash…').clicked()
        ready(app, 'Moved to Trash')
        (source / 'Meeting notes.txt').write_bytes(b'Newer fixture after Trash.\n')
        app.refresh()
        respond('Folder Trash', Gtk.ResponseType.OK, fields=('Recovered original.txt',), shot='trash-restore-alternate')
        button(app, 'Open Trash…').clicked()
        ready(app, 'Restored from Trash')
        require((source / 'Recovered original.txt').read_bytes() == original, 'Alternate restore retained previous bytes')
        require((source / 'Meeting notes.txt').read_bytes() == b'Newer fixture after Trash.\n', 'Alternate restore did not overwrite')
        (source / 'Recovered original.txt').unlink()
        (source / 'Meeting notes.txt').write_bytes(original)
        app.refresh()
        if other_volume:
            with tempfile.TemporaryDirectory(prefix='owner-file-move-', dir=other_volume) as external:
                target = Path(external)
                require(target.stat().st_dev != source.stat().st_dev, 'Fixture must use two real filesystems')

                def cross_move(entry, name, result, change=None, shot=None, child=None, cancel_check=False):
                    choose(app, entry)
                    respond('Move entry', Gtk.ResponseType.OK, fields=(str(target), name))
                    GLib.timeout_add(280, lambda: (respond('Move between volumes', Gtk.ResponseType.OK), False)[1])
                    def check_review(widgets):
                        require((source / entry).exists(), 'Original stays until the separate confirmation')
                        source_entry, copy_entry = source / entry, target / name
                        if child:
                            source_entry, copy_entry = source_entry / child, copy_entry / child
                        require(copy_entry.read_bytes() == source_entry.read_bytes(), 'Copy landed before review')
                        if change:
                            change(copy_entry)
                        if cancel_check:
                            def cancel_when_running():
                                control = app.copy_control
                                if control is None or not app.transfers.checking or not control.copied_bytes:
                                    return True
                                require(app.cancel_copy_button.get_label() == 'Cancel check', 'Verification has a separate cancel action')
                                app.cancel_copy_button.clicked()
                                return False
                            GLib.timeout_add(100, cancel_when_running)
                    GLib.timeout_add(550, lambda: (respond('Copy complete', result, validation=check_review, shot=shot), False)[1])
                    button(app, 'Move to…').clicked()
                    settle(lambda: not app.busy and not any(isinstance(item, Gtk.Dialog) and item.get_visible()
                                                         for item in Gtk.Window.list_toplevels()))

                cross_move('Meeting notes.txt', 'Canceled move.txt', Gtk.ResponseType.CANCEL)
                ready(app, 'Copy kept')
                require((source / 'Meeting notes.txt').read_bytes() == original, 'Canceled cleanup keeps the original')
                cross_move('Meeting notes.txt', 'Updated copy.txt', Gtk.ResponseType.OK,
                           change=lambda item: item.write_bytes(b'fixture edit after copy'))
                ready(app, 'Original kept')
                require((source / 'Meeting notes.txt').read_bytes() == original, 'Edited destination preserves the original')
                cross_move('Meeting notes.txt', 'Confirmed move.txt', Gtk.ResponseType.OK, shot='cross-volume-review')
                ready(app, 'Moved between volumes')
                require(not (source / 'Meeting notes.txt').exists(), 'Confirmed move trashes the original')
                require((target / 'Confirmed move.txt').read_bytes() == original, 'Confirmed move left exact destination bytes')
                app.verify()
                recovery = storage.list_trash(app.folder)[0]
                require(len(recovery) == 1 and recovery[0][1] == 'Meeting notes.txt', 'Original has a recovery record')
                respond('Folder Trash', Gtk.ResponseType.OK, fields=('',))
                button(app, 'Open Trash…').clicked()
                ready(app, 'Restored from Trash')
                require((source / 'Meeting notes.txt').read_bytes() == original, 'Cross-volume original can be restored')
                directory, leaf = 'Archive α', '2026 sample.txt'
                folder_original = (source / directory / leaf).read_bytes()
                cross_move(directory, 'Edited folder copy', Gtk.ResponseType.OK,
                           change=lambda item: item.write_bytes(b'changed child'), child=leaf)
                ready(app, 'Original kept')
                require((source / directory / leaf).read_bytes() == folder_original, 'A changed child of the copy leaves the original folder intact')
                cross_move(directory, 'Canceled folder move', Gtk.ResponseType.CANCEL, child=leaf)
                ready(app, 'Copy kept')
                require((source / directory / leaf).read_bytes() == folder_original, 'Canceled confirmation leaves the original folder intact')
                original_verify = storage.verify_copied_tree
                def delay_check(src, entry, dest, copy, receipt, control):
                    next_chunk = control.advance
                    def hold(count):
                        next_chunk(count)
                        if not control.stopping.wait(4):
                            raise ValueError('Cancellation did not reach the check')
                        control.check()
                    control.advance = hold
                    return original_verify(src, entry, dest, copy, receipt, control)
                with patch.object(storage, 'verify_copied_tree', delay_check):
                    cross_move(directory, 'Canceled check copy', Gtk.ResponseType.OK, child=leaf, cancel_check=True)
                    ready(app, 'Check canceled')
                require((source / directory / leaf).read_bytes() == folder_original, 'Canceled content check preserves original')
                require((target / 'Canceled check copy' / leaf).read_bytes() == folder_original, 'Canceled content check keeps published copy')
                cross_move(directory, 'Confirmed folder copy', Gtk.ResponseType.OK, shot='cross-volume-folder-review', child=leaf)
                ready(app, 'Moved between volumes')
                require(not (source / directory).exists(), 'Confirmed original folder went to Trash')
                require((target / 'Confirmed folder copy' / leaf).read_bytes() == folder_original, 'Confirmed copy contains exact child bytes')
                respond('Folder Trash', Gtk.ResponseType.OK, fields=('',))
                button(app, 'Open Trash…').clicked()
                ready(app, 'Restored from Trash')
                require((source / directory / leaf).read_bytes() == folder_original, 'Recovery restored the original folder and child bytes')
                new_cross = source / 'Cross volume queued.txt'
                new_cross.write_bytes(b'copy before Trash')
                app.refresh()
                choose(app, new_cross.name)
                press_file_key(Gdk.KEY_x)
                app.open(str(target))
                respond('Move between volumes', Gtk.ResponseType.OK)
                def review_pasted_copy(widgets):
                    require(new_cross.exists(), 'Pending cross-volume Cut still has its original at review')
                    require((target / new_cross.name).read_bytes() == new_cross.read_bytes(), 'Cross-volume Paste kept exact bytes')
                    text = ' '.join(item.get_text() for item in widgets if isinstance(item, Gtk.Label))
                    require(str(source) in text and str(target) in text, 'The review names both folders, not the current folder twice')
                GLib.timeout_add(300, lambda: (respond('Copy complete', Gtk.ResponseType.OK, validation=review_pasted_copy, shot='paste-cross-volume'), False)[1])
                button(app, 'Paste here…').clicked()
                ready(app, 'Moved between volumes')
                require(not new_cross.exists() and (target / new_cross.name).read_bytes() == b'copy before Trash', 'Original moved to its own Trash only after review')
                require(app.transfers.pending is None, 'Completed cross-volume Cut is consumed')
                app.open(str(source))
                require(storage.list_trash(app.folder)[0][0][1] == new_cross.name, 'The true source folder retains the recovery entry')
                print('PASS: real-volume file and folder copies, originals kept after cancellation or later copy edit, confirmed Trash, exact restore')
        many = base / 'Archive listing'
        many.mkdir()
        for index in reversed(range(520)):
            (many / f'Archive item {index + 1:03}.txt').write_text('Fixture file\n', encoding='utf-8')
        final = many / 'Résumé final.txt'
        final.write_text('Exact last-page file.\n', encoding='utf-8')
        app.open(str(many))
        require(app.pager.get_visible() and not app.previous_page.get_sensitive(), 'Paging opens at the first of three pages')
        require(len(app.names) == 200 and app.names[0] == 'Archive item 001.txt', 'Only the first sorted page is rendered')
        app.next_page.grab_focus()
        app.next_page.emit('clicked')
        require(app.page_label.get_text() == 'Page 2 of 3 · Showing 201–400 of 521 listed entries', 'Exact second-page range')
        require(app.names[0] == 'Archive item 201.txt' and app.tree.is_focus(), 'Page navigation moves focus to the new file list')
        app.next_page.clicked()
        require(len(app.names) == 121 and app.names[-1] == final.name and not app.next_page.get_sensitive(), 'Last page includes entries after 500')
        app.previous_page.clicked()
        require(app.names[-1] == 'Archive item 400.txt', 'Previous page has the original boundary')
        (many / 'An added file.txt').touch()
        app.next_page.clicked()
        require(not app.names and not app.pager.get_visible() and 'folder listing changed' in app.status.get_text(),
                'A folder mutation invalidates stale page boundaries before selecting another row')
        require(not button(app, 'Preview').get_sensitive(), 'A stale page leaves no operable selection')
        button(app, 'Refresh').clicked()
        require(app.page == 0 and app.names[0] == 'An added file.txt', 'Refresh starts from the newly sorted first page')
        app.query.set_text('RÉSUMÉ FINAL')
        app.query.emit('activate')
        ready(app, '1 match.')
        require(app.names == [final.name] and not app.pager.get_visible(), 'Search results remain separate from listing pages')
        choose(app, final.name)
        app.tree.emit('row-activated', Gtk.TreePath.new_from_indices([0]), app.tree.get_column(0))
        require(app.page == 2 and app.selected() == final.name, 'Activating the search result selects its exact row on page three')
        def result_is_in_view():
            cursor, column = app.tree.get_cursor()
            if cursor is None:
                return False
            area = app.tree.get_background_area(cursor, column)
            return area.y >= 0 and area.y + area.height <= app.tree.get_visible_rect().height
        settle(result_is_in_view)
        settled_page = []
        def capture_page():
            snap(app.window, 'native-owner-folder-page')
            settled_page.append(True)
            return False
        GLib.timeout_add(100, capture_page)
        settle(lambda: bool(settled_page))
        def check_last_page_preview(widgets):
            view = next(node for node in widgets if isinstance(node, Gtk.TextView))
            text = view.get_buffer()
            require(text.get_text(text.get_start_iter(), text.get_end_iter(), True) == final.read_text(), 'Last-page selection opens only the intended file')
        respond('File preview', Gtk.ResponseType.CLOSE, validation=check_last_page_preview)
        button(app, 'Preview').clicked()
        require(not captured, str(captured))
        print('PASS: native bounded folder paging, stale-list refusal, exact search result and preview past 500 entries')
        app.open(str(source))
        choose(app, 'Meeting notes.txt')
        captured_window = []
        def capture_window():
            snap(app.window, 'owner-file-manager')
            captured_window.append(True)
            return False
        GLib.timeout_add(100, capture_window)
        settle(lambda: bool(captured_window))
        app.selection.close()
        return True


if __name__ == '__main__':
    shot_filter = os.environ.get('OWNER_FILES_SMOKE_SHOT_FILTER')
    shots_arg = os.environ.get('OWNER_FILES_SMOKE_SHOTS')
    other_volume = os.environ.get('OWNER_FILES_SMOKE_OTHER_VOLUME')
    shots = Path(shots_arg) if shots_arg else None
    Gtk, GLib, storage, Dialogs, Transfers = window.set_up()
    require(session(), 'GTK fixture ran')
    print('PASS: native GTK browse with folder history and Ctrl+L, nested Unicode search, preview, retained drafts, internal Copy/Cut/Paste, no clipboard change, exact copy, cancellation, Trash and restore')
