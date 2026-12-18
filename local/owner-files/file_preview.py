"""Display one local owner's selected file without launching another app."""
import codecs
import os


def preview(app, visible):
    source = app.verify()
    entry = app.selected()
    if entry.lower().endswith('.pdf'):
        return _pdf(app, source, entry, visible)
    payload, more = app.s.read(source, entry)
    try:
        if b'\x00' in payload:
            raise ValueError('Binary file')
        text = codecs.getincrementaldecoder('utf-8')().decode(payload, final=not more)
    except (UnicodeError, ValueError):
        text = 'Binary file. First bytes: ' + payload[:32].hex(' ')
    excerpt = '\n'.join(visible(line) for line in text.split('\n'))
    app.dialogs.prompt('File preview', None, visible(entry) + (' · First 8 KiB' if more else ''), text=excerpt)


def _pdf(app, source, entry, visible):
    from pdf_preview import MAX_PDF, render_pdf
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
        return render_pdf(data)

    def done(raster):
        try:
            # Do not put the image on screen if the selected path was replaced while rendering.
            app.s.check_identity(app.s.inspect(app.verify(), entry), before)
            _show_pdf(app, visible(entry), raster)
        except (OSError, ValueError) as error:
            app.failure(error)
        else:
            app.status.set_text('PDF first-page preview closed. No changes were made.')

    try:
        app.background('Rendering the first PDF page locally…', work, done)
    except RuntimeError:
        os.close(held)
        raise ValueError('The PDF preview could not start.') from None


def _show_pdf(app, filename, raster):
    from gi.repository import GdkPixbuf
    gtk = app.g
    dlg = app.dialogs.dialog('PDF preview')
    dlg.set_default_size(860, 670)
    try:
        content = dlg.get_content_area()
        heading = gtk.Label(label=f'{filename} · First page only', xalign=0, wrap=True, selectable=True)
        content.pack_start(heading, False, False, 0)
        controls = gtk.Box(spacing=8)
        content.pack_start(controls, False, False, 0)
        smaller = gtk.Button(label='−')
        larger = gtk.Button(label='+')
        smaller.set_tooltip_text('Zoom out')
        larger.set_tooltip_text('Zoom in')
        smaller.get_accessible().set_name('Zoom out')
        larger.get_accessible().set_name('Zoom in')
        caption = gtk.Label(xalign=0)
        for widget in (smaller, larger, caption):
            controls.pack_start(widget, False, False, 0)
        image = gtk.Image()
        scroll = gtk.ScrolledWindow(shadow_type=gtk.ShadowType.IN)
        scroll.add(image)
        content.pack_start(scroll, True, True, 0)
        original = GdkPixbuf.Pixbuf.new_from_bytes(app.loop.Bytes.new(raster.rgb), GdkPixbuf.Colorspace.RGB, False, 8,
                                                  raster.width, raster.height, raster.width * 3)
        zooms, index = (50, 75, 100), 1

        def show(change):
            nonlocal index
            index = max(0, min(len(zooms) - 1, index + change))
            zoom = zooms[index]
            caption.set_text(f'Zoom {zoom}%')
            smaller.set_sensitive(index > 0)
            larger.set_sensitive(index < len(zooms) - 1)
            rendered = original if zoom == 100 else original.scale_simple(max(1, raster.width * zoom // 100),
                        max(1, raster.height * zoom // 100), GdkPixbuf.InterpType.BILINEAR)
            image.set_from_pixbuf(rendered)

        smaller.connect('clicked', lambda _button: show(-1))
        larger.connect('clicked', lambda _button: show(1))
        show(0)
        dlg.show_all()
        dlg.run()
    finally:
        dlg.destroy()
