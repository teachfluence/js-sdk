/**
 * The support widget on a site bundle, told who the visitor is (S-21).
 *
 * A bundle the platform serves carries a loader that frames the support widget
 * on the page's OWN origin (`/support-widget`). On the `'proxy'` transport the
 * frame already knows the visitor: it shares the host's session cookie. On the
 * `'direct'` transport the page holds an access token instead, and the frame
 * has no way to read it, so the page hands it over:
 *
 * - `identify({ getAccessToken })` posts the token to every support widget
 *   frame on the page, and answers each frame's own request for it (sent on
 *   every load and after the API refused the token it had) by calling
 *   `getAccessToken` again, so a token refreshed since is the one it gets.
 *   An EXPIRED token is not refused: the API answers it as an anonymous
 *   visitor, so the frame never asks. Call `identify` again when you hold a
 *   new token.
 * - `reset()` stops answering and tells the frames to drop the token.
 *
 * Origin-checked both ways. A token is posted only to a frame the loader
 * created, and only while that frame is on this page's origin (the browser
 * drops the message otherwise); a request is answered only when it comes from
 * one of those frames on this origin. The frame takes a token only from its
 * parent on its own origin, keeps it in memory, and sends it as
 * `Authorization: Bearer` on the widget's own requests only.
 *
 * Without a loader on the page (a site the platform does not serve, a server
 * render) both calls do nothing.
 *
 * The message shapes are the frame's (`src/support/support-widget-embed.ts`
 * in the web app); this package cannot import from the app, so they are
 * restated here and a web test pins the two together.
 */

/** `source` on every message between the page and the widget frame. */
export const SUPPORT_WIDGET_MESSAGE_SOURCE = 'tf-support-widget';

/** The frame asks for the visitor's token. */
export const SUPPORT_WIDGET_AUTH_REQUEST_MESSAGE = 'auth-request';

/** The page answers: `{ token: string | null }`. */
export const SUPPORT_WIDGET_AUTH_MESSAGE = 'auth';

/** The loader marks the one frame it creates with this attribute. */
export const SUPPORT_WIDGET_FRAME_SELECTOR = 'iframe[data-tf-support-widget]';

export interface SupportIdentifyOptions {
  /**
   * The signed-in visitor's access token, or null when nobody is signed in.
   * Called now and again whenever the widget frame asks, so return the
   * CURRENT token rather than capturing one. A throw sends nothing.
   */
  getAccessToken: () => Promise<string | null> | string | null;
}

type TokenSource = SupportIdentifyOptions['getAccessToken'];

function supportFrames(): HTMLIFrameElement[] {
  // `Array.from`, not a spread: the package compiles against `DOM` without
  // `DOM.Iterable`, where a NodeList is not iterable.
  return Array.from(document.querySelectorAll<HTMLIFrameElement>(SUPPORT_WIDGET_FRAME_SELECTOR));
}

function postToken(token: string | null, frames: HTMLIFrameElement[]): void {
  for (const frame of frames) {
    // The page's own origin as the target: a frame navigated anywhere else
    // never receives the token.
    frame.contentWindow?.postMessage(
      {
        source: SUPPORT_WIDGET_MESSAGE_SOURCE,
        token,
        type: SUPPORT_WIDGET_AUTH_MESSAGE,
      },
      window.location.origin,
    );
  }
}

function isAuthRequest(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;

  const message = data as { source?: unknown; type?: unknown };

  return (
    message.source === SUPPORT_WIDGET_MESSAGE_SOURCE &&
    message.type === SUPPORT_WIDGET_AUTH_REQUEST_MESSAGE
  );
}

/** One client's hand-off to the widget frames on this page. */
export class SupportWidgetIdentity {
  private readonly onMessage = (event: MessageEvent): void => {
    const source = this.tokenSource;

    if (!source || event.origin !== window.location.origin || !isAuthRequest(event.data)) {
      return;
    }

    const frame = supportFrames().find((candidate) => candidate.contentWindow === event.source);

    if (frame) void this.send(source, [frame]);
  };

  private tokenSource: TokenSource | null = null;

  private async send(source: TokenSource, frames: HTMLIFrameElement[]): Promise<void> {
    if (frames.length === 0) return;

    let token: string | null;

    try {
      const value = await source();

      token = typeof value === 'string' && value ? value : null;
    } catch {
      return;
    }

    // `reset()` or another `identify()` while the token was being fetched.
    if (this.tokenSource !== source) return;

    postToken(token, frames);
  }

  identify(options: SupportIdentifyOptions): Promise<void> {
    if (typeof options?.getAccessToken !== 'function') {
      throw new TypeError('support.identify() needs a `getAccessToken` function.');
    }
    if (typeof window === 'undefined') return Promise.resolve();
    if (!this.tokenSource) window.addEventListener('message', this.onMessage);

    this.tokenSource = options.getAccessToken;

    return this.send(options.getAccessToken, supportFrames());
  }

  reset(): void {
    if (typeof window === 'undefined') return;

    this.tokenSource = null;
    window.removeEventListener('message', this.onMessage);
    postToken(null, supportFrames());
  }
}
