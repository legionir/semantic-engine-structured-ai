"""Display one local owner's selected file without launching another app."""
import os
from threading import Thread

from text_encoding import decode_text


def preview(app, visible):
    source = app.verify()
    entry = app.selected()
    if entry.lower().endswith('.png'):
        return _image(app, source, entry, visible)
    if entry.lower().endswith('.pdf'):
        return _pdf(app, source, entry, visible)
    payload, more = app.s.read(source, entry)
    caption = visible(entry)
    try:
        text, encoding = decode_text(payload, complete=not more)
        caption += ' · ' + encoding.label
    except ValueError:
        text = 'Binary file or unsupported text encoding. First bytes: ' + payload[:32].hex(' ')
    excerpt = '\n'.join(visible(line) for line in text.replace('\r\n', '\n').split('\n'))
    app.dialogs.prompt('File preview', None, caption + (' · First 8 KiB' if more else ''), text=excerpt)


def _image(app, source, entry, visible):
    from image_preview import MAX_FILE, decode_png
    before = app.s.inspect(source, entry)
    path = app.path
    if not app.s.is_regular(before):
        raise ValueError('Only an ordinary image file can be previewed. Links and special files are not opened.')
    if before.st_size > MAX_FILE:
        raise ValueError('PNG preview supports files up to 5 MiB.')
    held = os.dup(source)

    def work():
        with app.s.fd(held):
            app.verify(held, path)
            with app.s.file_for_read(held, entry, before) as stream:
                data = stream.read(MAX_FILE + 1)
                app.s.check_identity(os.fstat(stream.fileno()), before)
            app.verify(held, path)
            app.s.check_identity(app.s.inspect(held, entry), before)
        return decode_png(data)

    def done(image):
        try:
            if app.path != path:
                raise ValueError('The selected folder changed.')
            app.s.check_identity(app.s.inspect(app.verify(), entry), before)
        except (OSError, ValueError):
            app.failure(ValueError('The selected image changed or is unavailable. Choose it again.'))
            return
        _show_image(app, visible(entry), image)
        app.status.set_text('Image preview closed. No changes were made.')

    try:
        app.background('Decoding the PNG preview locally…', work, done)
    except RuntimeError:
        os.close(held)
        raise ValueError('The image preview could not start.') from None


def _show_image(app, filename, record):
    from gi.repository import GdkPixbuf
    gtk = app.g
    dlg = app.dialogs.dialog('Image preview')
    dlg.set_default_size(780, 580)
    try:
        content = dlg.get_content_area()
        content.pack_start(gtk.Label(label=filename, xalign=0, wrap=True, selectable=True), False, False, 0)
        controls = gtk.Box(spacing=8)
        content.pack_start(controls, False, False, 0)
        smaller, larger = gtk.Button(label='Zoom out'), gtk.Button(label='Zoom in')
        for widget, title in ((smaller, 'Zoom out'), (larger, 'Zoom in')):
            widget.set_tooltip_text(title)
            widget.get_accessible().set_name(title)
            controls.pack_start(widget, False, False, 0)
        caption = gtk.Label(xalign=0)
        controls.pack_start(caption, False, False, 0)
        image = gtk.Image()
        viewport = gtk.ScrolledWindow(shadow_type=gtk.ShadowType.IN)
        viewport.add(image)
        content.pack_start(viewport, True, True, 0)
        pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(app.loop.Bytes.new(record.pixels), GdkPixbuf.Colorspace.RGB,
                record.channels == 4, 8, record.width, record.height, record.width * record.channels)
        steps = (25, 50, 75, 100)
        index = 1 if max(record.width, record.height) > 700 else 3

        def show(delta):
            nonlocal index
            index = max(0, min(index + delta, len(steps) - 1))
            zoom = steps[index]
            smaller.set_sensitive(index > 0)
            larger.set_sensitive(index < len(steps) - 1)
            caption.set_text(f'{record.width} × {record.height} pixels · Zoom {zoom}%')
            image.set_from_pixbuf(pixbuf if zoom == 100 else pixbuf.scale_simple(max(1, record.width * zoom // 100),
                    max(1, record.height * zoom // 100), GdkPixbuf.InterpType.BILINEAR))

        smaller.connect('clicked', lambda _button: show(-1))
        larger.connect('clicked', lambda _button: show(1))
        show(0)
        dlg.show_all()
        dlg.run()
    finally:
        dlg.destroy()


def _pdf(app, source, entry, visible):
    from pdf_preview import MAX_PDF, page_count, render_pdf
    before = app.s.inspect(source, entry)
    path = app.path
    if not app.s.is_regular(before):
        raise ValueError('Only an ordinary PDF file can be previewed. Links and special files are not opened.')
    if before.st_size > MAX_PDF:
        raise ValueError('PDF preview supports files up to 4 MiB.')
    held = os.dup(source)

    def work():
        with app.s.fd(held):
            app.verify(held, path)
            with app.s.file_for_read(held, entry, before) as stream:
                data = stream.read(MAX_PDF + 1)
                app.s.check_identity(os.fstat(stream.fileno()), before)
            app.verify(held, path)
            app.s.check_identity(app.s.inspect(held, entry), before)
        return data, render_pdf(data), page_count(data)

    def recheck():
        if app.path != path:
            raise ValueError('The selected folder changed.')
        app.s.check_identity(app.s.inspect(app.verify(), entry), before)

    def done(session):
        try:
            recheck()
            _show_pdf(app, visible(entry), *session, recheck)
        except (OSError, ValueError) as error:
            app.failure(error)
        else:
            app.status.set_text('PDF preview closed. No changes were made.')

    try:
        app.background('Rendering the PDF preview locally…', work, done)
    except RuntimeError:
        os.close(held)
        raise ValueError('The PDF preview could not start.') from None


def _show_pdf(app, filename, data, raster, page_total, recheck):
    from gi.repository import GdkPixbuf
    from pdf_preview import MAX_PAGE, render_pdf
    gtk = app.g
    dlg = app.dialogs.dialog('PDF preview')
    dlg.set_default_size(860, 690)
    try:
        content = dlg.get_content_area()
        shown_limit = min(MAX_PAGE, page_total) if page_total else 1
        heading = gtk.Label(label=filename, xalign=0, wrap=True, selectable=True)
        content.pack_start(heading, False, False, 0)
        controls = gtk.Box(spacing=8)
        content.pack_start(controls, False, False, 0)
        previous = gtk.Button(label='Previous page')
        following = gtk.Button(label='Next page')
        page_text = gtk.Label(xalign=0)
        smaller = gtk.Button(label='−')
        larger = gtk.Button(label='+')
        smaller.set_tooltip_text('Zoom out')
        larger.set_tooltip_text('Zoom in')
        smaller.get_accessible().set_name('Zoom out')
        larger.get_accessible().set_name('Zoom in')
        caption = gtk.Label(xalign=0)
        for widget in (previous, following, page_text, smaller, larger, caption):
            controls.pack_start(widget, False, False, 0)
        notice = gtk.Label(xalign=0, wrap=True)
        content.pack_start(notice, False, False, 0)
        image = gtk.Image()
        scroll = gtk.ScrolledWindow(shadow_type=gtk.ShadowType.IN)
        scroll.add(image)
        content.pack_start(scroll, True, True, 0)

        def pixels(record):
            return GdkPixbuf.Pixbuf.new_from_bytes(app.loop.Bytes.new(record.rgb), GdkPixbuf.Colorspace.RGB,
                                                   False, 8, record.width, record.height, record.width * 3)
        page, current = 1, pixels(raster)
        zooms, index = (50, 75, 100), 1
        busy, stale, closed = False, False, False
        limit_note = ('Page count unavailable. Showing the first page only.' if not page_total else
                      f'Only the first {MAX_PAGE} pages can be previewed.' if page_total > MAX_PAGE else ' ')

        def actions():
            previous.set_sensitive(not busy and not stale and page > 1)
            following.set_sensitive(not busy and not stale and page < shown_limit)
            dlg.set_response_sensitive(gtk.ResponseType.CLOSE, not busy)
            count_text = f' of {page_total}' if page_total else ''
            page_text.set_text(f'Page {page}{count_text}')

        def show(change):
            nonlocal index
            index = max(0, min(len(zooms) - 1, index + change))
            zoom = zooms[index]
            caption.set_text(f'Zoom {zoom}%')
            smaller.set_sensitive(index > 0)
            larger.set_sensitive(index < len(zooms) - 1)
            rendered = current if zoom == 100 else current.scale_simple(max(1, current.get_width() * zoom // 100),
                        max(1, current.get_height() * zoom // 100), GdkPixbuf.InterpType.BILINEAR)
            image.set_from_pixbuf(rendered)

        def go(delta):
            nonlocal busy, stale
            target = page + delta
            if busy or stale or not 1 <= target <= shown_limit:
                return
            try:
                recheck()
            except (OSError, ValueError):
                stale = True
                notice.set_text('The selected PDF changed or is unavailable. Close and reopen it to continue.')
                actions()
                return
            busy = True
            app.busy = True
            actions()
            notice.set_text(f'Rendering page {target} locally…')

            def finish(result):
                nonlocal busy, stale, page, current
                busy = False
                app.busy = False
                if closed:
                    return False
                try:
                    recheck()
                except (OSError, ValueError):
                    stale = True
                    notice.set_text('The selected PDF changed or is unavailable. Close and reopen it to continue.')
                else:
                    if result is None:
                        notice.set_text(f'Page {target} could not be rendered. Page {page} is still shown.')
                    else:
                        page, current = target, pixels(result)
                        notice.set_text(limit_note)
                        scroll.get_vadjustment().set_value(0)
                        scroll.get_hadjustment().set_value(0)
                        show(0)
                actions()
                return False

            def work():
                result = None
                try:
                    result = render_pdf(data, target)
                except (OSError, ValueError):
                    # The last valid page remains on screen, with a short error.
                    return
                finally:
                    app.loop.idle_add(finish, result)

            try:
                Thread(target=work, name='owner-pdf-page').start()
            except RuntimeError:
                finish(None)

        smaller.connect('clicked', lambda _button: show(-1))
        larger.connect('clicked', lambda _button: show(1))
        previous.connect('clicked', lambda _button: go(-1))
        following.connect('clicked', lambda _button: go(1))
        dlg.connect('delete-event', lambda *_args: busy)

        def closed_dialog(*_args):
            nonlocal closed
            closed = True

        dlg.connect('destroy', closed_dialog)
        notice.set_text(limit_note)
        actions()
        show(0)
        dlg.show_all()
        while True:
            dlg.run()
            if not busy or closed:
                break
    finally:
        dlg.destroy()
