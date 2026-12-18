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
