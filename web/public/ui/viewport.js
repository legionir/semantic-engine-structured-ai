/* Shared visual-viewport helper (S2-6). */
/* Keeps a composer, form sheet or terminal above the on-screen keyboard. */
/* With the keyboard open, window.innerHeight minus the visual viewport's */
/* height is the strip the keyboard covers. Published as --kb on the */
/* element (and data-kb=open while non-zero); CSS turns it into bottom */
/* padding, a real layout change. A browser without visualViewport, or one */
/* honouring interactive-widget=resizes-content, reports 0. Returns the */
/* function that removes the listeners. */
export function keyboardInset(){
  const vv = globalThis.visualViewport;
  if(!vv) return 0;
  return Math.max(0, globalThis.innerHeight - vv.height - vv.offsetTop);
}
export function hugViewport(element, onChange = null) {
    const viewport = globalThis.visualViewport;
    if (!viewport || !element) return () => {};
    let last = null;
    const apply = () => {
        const inset = Math.max(0, Math.round(globalThis.innerHeight - viewport.height - viewport.offsetTop));
        if (inset === last) return;
        last = inset;
        element.style.setProperty("--kb", `${inset}px`);
        if (inset > 0) element.setAttribute("data-kb", "open");
        else element.removeAttribute("data-kb");
        globalThis.document?.body?.classList.toggle("kb-open", inset > 0);
        if (onChange) onChange(inset);
    };
    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);
    return () => {
        viewport.removeEventListener("resize", apply);
        viewport.removeEventListener("scroll", apply);
        element.style.removeProperty("--kb");
        element.removeAttribute("data-kb");
        globalThis.document?.body?.classList.remove("kb-open");
    };
}
