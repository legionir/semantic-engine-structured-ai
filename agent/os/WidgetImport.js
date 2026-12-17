"use strict";

const WidgetStore = require("../dashboard/WidgetStore");
const { ContractError, validate } = require("./Contracts");

function unsupported() {
    return new ContractError("OS_WIDGET_IMPORT_UNSUPPORTED", "Only source-free text block widgets with no link can be imported into the package catalog.");
}

function manifestForWidget(input, idHint, version = "1.0.0") {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.hasOwn(input, "source") ||
        (input.link !== undefined && input.link !== null && input.link !== "")) throw unsupported();
    const widget = WidgetStore.validate(input, idHint);
    if (widget.display !== "block" || !widget.text || widget.fields.length !== 0) throw unsupported();
    const id = `imported.widget.${Buffer.from(widget.id, "utf8").toString("hex")}`;
    return validate("manifest", {
        schemaVersion: 1, id, name: widget.title, version, type: "widget", scope: { kind: "system" }, sdkVersion: 1,
        runtime: { kind: "declarative", entry: "text-widget" }, capabilities: [], dependencies: [],
        view: { kind: "text-widget", body: widget.text, sourceId: widget.id, section: widget.section, order: widget.order }
    });
}

module.exports = { manifestForWidget };
