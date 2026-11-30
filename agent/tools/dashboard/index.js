"use strict";

/*
|--------------------------------------------------------------------------
| Dashboard tools
|--------------------------------------------------------------------------
|
| The agent manages the home page's widgets through the same store the
| console uses (agent/dashboard/WidgetStore), so a widget it saves is
| validated the same way and shows in open browsers at once. A widget is
| data, not code: the worst a bad one can do is show an error card.
*/

const WidgetStore = require("../../dashboard/WidgetStore");


async function dashboard_widgets() {

    const { dir, widgets, errors } = await WidgetStore.list();

    return {
        dir,
        sections: WidgetStore.sections(widgets),
        errors
    };
}


async function dashboard_widget_save(args = {}) {

    const widget = await WidgetStore.save(args.widget);

    return {
        saved: true,
        widget,
        note: "The home page shows it now; open / in the console to see it."
    };
}


async function dashboard_widget_remove(args = {}) {

    const removed = await WidgetStore.remove(args.id);

    if (!removed) {
        throw new Error(`no widget "${args.id}"; dashboard_widgets lists them`);
    }

    return { removed: true, id: args.id };
}


module.exports = {
    dashboard_widgets,
    dashboard_widget_save,
    dashboard_widget_remove
};
