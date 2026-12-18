"""GTK dialogs used by the local owner File Manager."""


class Dialogs:
    def __init__(self, owner):
        self.g = owner.g
        self.window = owner.window

    def dialog(self, title, action=None, cancel_label="Cancel"):
        dlg = self.g.Dialog(title=title, transient_for=self.window, modal=True, destroy_with_parent=True)
        dlg.get_content_area().set_spacing(8)
        dlg.get_content_area().set_border_width(14)
        if action:
            dlg.add_button(cancel_label, self.g.ResponseType.CANCEL)
            dlg.add_button(action, self.g.ResponseType.OK)
        else:
            dlg.add_button('Close', self.g.ResponseType.CLOSE)
        return dlg

    def review_text_replacement(self, message, original, draft):
        gtk = self.g
        dlg = self.dialog('Confirm replacement', 'Replace file', 'Keep editing')
        try:
            dlg.set_default_size(820, 415)
            dlg.set_default_response(gtk.ResponseType.CANCEL)
            content = dlg.get_content_area()
            content.pack_start(gtk.Label(label=message, xalign=0, wrap=True, max_width_chars=86, selectable=True), False, False, 0)
            columns = gtk.Paned(orientation=gtk.Orientation.HORIZONTAL, wide_handle=True)
            content.pack_start(columns, True, True, 0)
            for first, label, text in ((True, 'Opened version', original), (False, 'Your draft', draft)):
                column = gtk.Box(orientation=gtk.Orientation.VERTICAL, spacing=6)
                caption = gtk.Label(label=label, xalign=0)
                column.pack_start(caption, False, False, 0)
                field = gtk.TextView(editable=False, cursor_visible=False, monospace=True, wrap_mode=gtk.WrapMode.WORD_CHAR,
                                     left_margin=8, right_margin=8, top_margin=6, bottom_margin=6)
                field.get_buffer().set_text(text)
                field.get_accessible().set_name(label)
                scroll = gtk.ScrolledWindow(shadow_type=gtk.ShadowType.IN, min_content_height=190, min_content_width=180)
                scroll.add(field)
                column.pack_start(scroll, True, True, 0)
                (columns.pack1 if first else columns.pack2)(column, True, False)
            dlg.show_all()
            columns.set_position(390)
            dlg.get_widget_for_response(gtk.ResponseType.CANCEL).grab_focus()
            return dlg.run() == gtk.ResponseType.OK
        finally:
            dlg.destroy()

    def prompt(self, title, action, message, fields=(), text=None, editable=False, *, retain_dismissed=False, cancel_label="Cancel"):
        dlg = self.dialog(title, action, cancel_label)
        try:
            content = dlg.get_content_area()
            label = self.g.Label(label=message, xalign=0, wrap=True, max_width_chars=72, selectable=True)
            content.pack_start(label, False, False, 0)
            inputs = []
            for caption, value in fields:
                box = self.g.Entry(text=value, width_chars=50)
                content.pack_start(self.g.Label(label=caption, xalign=0), False, False, 0)
                content.pack_start(box, False, False, 0)
                inputs.append(box)
            view = None
            if text is not None:
                view = self.g.TextView(monospace=True, editable=editable,
                                       wrap_mode=self.g.WrapMode.WORD_CHAR)
                view.get_buffer().set_text(text)
                scroll = self.g.ScrolledWindow(shadow_type=self.g.ShadowType.IN, min_content_height=240,
                                               min_content_width=560)
                scroll.add(view)
                content.pack_start(scroll, True, True, 0)
            dlg.show_all()
            if inputs:
                inputs[0].grab_focus()
            accepted = dlg.run() == self.g.ResponseType.OK
            if not accepted and not retain_dismissed:
                return None
            values = [box.get_text() for box in inputs]
            if view:
                buf = view.get_buffer()
                values.append(buf.get_text(buf.get_start_iter(), buf.get_end_iter(), True))
            return (accepted, values) if retain_dismissed else values
        finally:
            dlg.destroy()
