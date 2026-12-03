/** Styles inside the overlays' closed shadow roots; isolated from the page in both directions. */
export const POPUP_CSS = `
:host { all: initial; position: fixed; inset: 0; z-index: 2147483647; display: block;
  font: 14px/1.5 system-ui, sans-serif; color-scheme: light dark; }
.backdrop { position: absolute; inset: 0; background: rgb(0 0 0 / 45%); display: flex;
  align-items: center; justify-content: center; }
.dialog { background: Canvas; color: CanvasText; border-radius: 12px; box-shadow: 0 8px 32px rgb(0 0 0 / 35%);
  width: min(480px, calc(100vw - 32px)); max-height: calc(100vh - 32px); display: flex; flex-direction: column;
  overflow: hidden; }
.dialog.wide { width: min(90vw, 1200px); }
.dialog.fullscreen { width: 100vw; height: 100vh; max-height: 100vh; border-radius: 0; }
header { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-bottom: 1px solid rgb(127 127 127 / 25%); }
h2 { flex: 1; margin: 0; font-size: 18px; font-weight: 600; }
.content { padding: 12px 16px; overflow: auto; flex: 1; }
.content img { max-width: 100%; }
footer { display: flex; justify-content: space-between; gap: 8px; padding: 8px 16px 12px; }
footer:empty { display: none; }
button { font: inherit; padding: 6px 14px; border-radius: 8px; border: 1px solid rgb(127 127 127 / 40%);
  background: ButtonFace; color: ButtonText; cursor: pointer; }
button:focus-visible { outline: 2px solid #03a9f4; outline-offset: 2px; }
button.close { border: none; background: transparent; font-size: 20px; line-height: 1; padding: 4px 8px; }
.right { margin-left: auto; }
.note { opacity: 0.75; }
`;

export const TOAST_CSS = `
:host { all: initial; position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
  z-index: 2147483647; font: 14px/1.4 system-ui, sans-serif; }
.toast { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-radius: 8px;
  background: #323232; color: #fff; box-shadow: 0 4px 16px rgb(0 0 0 / 35%); max-width: min(560px, calc(100vw - 32px)); }
button { font: inherit; background: transparent; color: #03a9f4; border: none; cursor: pointer; padding: 4px 8px;
  text-transform: uppercase; font-weight: 600; }
button:focus-visible { outline: 2px solid #03a9f4; }
`;
