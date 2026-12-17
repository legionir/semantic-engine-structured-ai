let loader = async () => {
    const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("../vendor/xterm.module.js"),
        import("../vendor/xterm-addon-fit.module.js")
    ]);
    return { Terminal, FitAddon };
};

export function setTerminalLoader(next) {
    loader = next;
}

export function loadTerminal() {
    return loader();
}
