/**
 * What clicking an OSC 8 hyperlink in a terminal does.
 *
 * xterm's default asks with a blocking `confirm()` and then opens whatever URI
 * the program named in a new window. Claude Code links `[Image #N]` to a
 * `file://` path on the agent's machine once it believes it runs in Ghostty
 * (TASK-171); a browser will not open that from an http page, and for a task
 * on a federated peer the path is not on this machine anyway. So: web links
 * open in a new tab with no dialog (the target shows on hover instead), and
 * anything else does nothing.
 */

import type { ILinkHandler } from "@xterm/xterm";

/** Whether a hyperlink target is one this page can open. */
export function isWebLink(uri: string): boolean {
  try {
    const { protocol } = new URL(uri);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** The terminal element a link event happened over, to hang the tooltip on. */
function terminalOf(event: MouseEvent): HTMLElement | null {
  return event.target instanceof Element ? event.target.closest<HTMLElement>(".xterm") : null;
}

export const OSC8_LINK_HANDLER: ILinkHandler = {
  activate(_event, uri) {
    if (isWebLink(uri)) window.open(uri, "_blank", "noopener,noreferrer");
  },
  // An OSC 8 link's text need not be its target, so the target shows on hover
  // in place of the confirm() dialog xterm would otherwise put up on click.
  hover(event, uri) {
    const el = terminalOf(event);
    if (el) el.title = uri;
  },
  leave(event) {
    const el = terminalOf(event);
    if (el) el.removeAttribute("title");
  },
  // Left at xterm's default (false): a file:// or other link is then not
  // even underlined, rather than underlined and dead.
};
