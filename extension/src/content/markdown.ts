/** Popup text: Markdown (marked) → sanitised HTML (DOMPurify). */
import DOMPurify from "dompurify";
import { marked } from "marked";

export function renderMarkdown(text: string, window: Window & typeof globalThis): DocumentFragment {
  const purify = DOMPurify(window);
  const fragment = window.document.createDocumentFragment();
  // Without a working sanitizer the text is shown as text, never as HTML.
  if (!purify.isSupported) {
    fragment.append(text);
    return fragment;
  }
  const html = marked.parse(text, { async: false, gfm: true, breaks: true });
  return purify.sanitize(html, { RETURN_DOM_FRAGMENT: true }) ?? fragment;
}
