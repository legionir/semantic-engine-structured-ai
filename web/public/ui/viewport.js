/* Shared visual-viewport helper (S2-6). */
/* Keeps a composer / form / terminal above the on-screen keyboard. */
export function keyboardInset(){
  const vv = globalThis.visualViewport;
  if(!vv) return 0;
  return Math.max(0, globalThis.innerHeight - vv.height - vv.offsetTop);
}
export function hugViewport(el){
  const vv = globalThis.visualViewport;
  if(!vv || !el) return ()=>{};
  const update=()=>{ el.style.setProperty('--kb-inset', keyboardInset()+'px'); };
  update();
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  return ()=>{ vv.removeEventListener('resize', update); vv.removeEventListener('scroll', update); };
}
