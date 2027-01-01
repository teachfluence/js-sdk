import type {
  SdkCartQuery,
  SdkCreateOrderMutation,
  SdkViewerCourseAccessQuery,
} from './__generated__/types.js';
import type { TeachfluenceClient } from './client.js';

import {
  SdkAddCartOrderable,
  SdkAddCouponCode,
  SdkCart,
  SdkCreateOrder,
  SdkRemoveCartOrderable,
  SdkViewerCourseAccess,
  SdkViewerSession,
} from './__generated__/operations.js';
import { TeachfluenceOperationError, TeachfluenceTransportError } from './errors.js';

export type SiteCart = NonNullable<
  NonNullable<SdkCartQuery['organization']>['viewerCart']
>;

export interface SiteCartState {
  readonly cart: SiteCart | null;
  readonly error: unknown;
  readonly status: 'error' | 'idle' | 'loading' | 'ready';
}

export interface SiteEnrollment {
  readonly accessExpiresAt: StudentCourseAccess['accessExpiresAt'];
  readonly accessSource: StudentCourseAccess['accessSource'];
  readonly course: EnrolledTerm['course'];
  readonly courseTerm: Omit<EnrolledTerm, 'course'>;
  readonly progress: StudentCourseAccess['progress'];
}

export interface SiteOptions {
  readonly checkoutBaseUrl: string | undefined;
  readonly defaultCheckoutBaseUrl: string;
  readonly organizationSlug: string;
}

export type SiteOrder = NonNullable<SdkCreateOrderMutation['createOrder']['order']> & {
  readonly checkoutUrl: string;
};

export type SiteViewer =
  | {
      readonly avatarUrl: string | null;
      readonly displayName: string | null;
      readonly isSignedIn: true;
      readonly studentIdHash: string | null;
    }
  | { readonly isSignedIn: false };

type EnrolledTerm = NonNullable<StudentCourseAccess['courseAcademicTerm']>;

type StudentCourseAccess = Extract<
  NonNullable<SdkViewerCourseAccessQuery['viewer']>,
  { __typename: 'OrganizationStudent' }
>['enrollments'][number];

const CART_ID_SHAPE = /^[\w+/=:.-]{1,256}$/;
const CHECKOUT_PATH = '/siparis';
const SIGN_IN_NEXT_MAX_LENGTH = 512;
const SIGN_IN_SEGMENTS: ReadonlySet<string> = new Set(['giris', 'hizli-giris', 'yonetim-girisi']);
const INTERNAL_SEGMENT_PREFIXES = ['_org', '_tf-sites'];
const LOCALE_SHAPED_SEGMENT = /^[a-z]{2}$/;
const IDLE_CART: SiteCartState = { cart: null, error: null, status: 'idle' };

function pageLocation(): Location | null {
  if (typeof window === 'undefined' || !window.location) return null;

  return /^https?:$/.test(window.location.protocol) ? window.location : null;
}

function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function containsUnsafeUrlCharacters(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0;

    return character === '\\' || code <= 0x1F || code === 0x7F;
  });
}

function pathSegments(path: string): string[] | null {
  try {
    return new URL(path, 'https://sign-in-next.invalid').pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment).toLowerCase());
  } catch {
    return null;
  }
}

function isInternalSegment(segment: string | undefined): boolean {
  return (
    segment !== undefined &&
    INTERNAL_SEGMENT_PREFIXES.some((prefix) => segment.startsWith(prefix))
  );
}

function sameSitePath(value: string, here: Location | null): string | null {
  if (value.length > SIGN_IN_NEXT_MAX_LENGTH || containsUnsafeUrlCharacters(value)) return null;
  if (value.startsWith('/')) return value.startsWith('//') ? null : value;

  try {
    const url = new URL(value);

    return here && url.origin === here.origin ? `${url.pathname}${url.search}${url.hash}` : null;
  } catch {
    return null;
  }
}

function signInReturnPath(
  value: string,
  organizationSlug: string,
  here: Location | null,
): string | null {
  const path = sameSitePath(value, here);
  const segments = path === null ? null : pathSegments(path);

  if (path === null || segments === null || isInternalSegment(segments[0])) return null;
  if (segments[0] === organizationSlug.toLowerCase()) segments.shift();
  if (LOCALE_SHAPED_SEGMENT.test(segments[0] ?? '')) segments.shift();

  const first = segments[0] ?? '';

  return SIGN_IN_SEGMENTS.has(first) || isInternalSegment(first) ? null : path;
}

function readStored(storage: Storage, key: string): unknown {
  try {
    const raw = storage.getItem(key);

    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function writeStored(storage: Storage, key: string, value: unknown): void {
  try {
    if (value === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(value));
    }
  } catch {
    return;
  }
}

class AnonymousCartStorage {
  private readonly unpersisted = new Map<string, string>();

  read(organizationId: string): string | null {
    const storage = browserStorage();
    const stored = storage ? readStored(storage, `cartId:${organizationId}`) : this.unpersisted.get(organizationId);

    return typeof stored === 'string' && CART_ID_SHAPE.test(stored) ? stored : null;
  }

  writeContents(organizationId: string, cart: SiteCart | null): void {
    const storage = browserStorage();

    if (!storage) return;

    const orderableIds = (cart?.orderables ?? []).flatMap(({ orderable }) =>
      'id' in orderable && typeof orderable.id === 'string' ? [orderable.id] : [],
    );

    writeStored(storage, `cartItemCount:${organizationId}`, orderableIds.length > 0 ? orderableIds.length : null);
    writeStored(
      storage,
      `cartOrderableIds:${organizationId}`,
      orderableIds.length > 0 ? orderableIds : null,
    );
  }

  writeId(organizationId: string, cartId: string): void {
    const storage = browserStorage();

    if (!CART_ID_SHAPE.test(cartId)) return;
    if (storage) {
      writeStored(storage, `cartId:${organizationId}`, cartId);
    } else {
      this.unpersisted.set(organizationId, cartId);
    }
  }
}

export class TeachfluenceSite {
  private readonly anonymousCart = new AnonymousCartStorage();
  private readonly cartListeners = new Set<() => void>();
  private cartQueue: Promise<unknown> = Promise.resolve();
  private cartState: SiteCartState = IDLE_CART;

  readonly cart = {
    add: (orderableId: string): Promise<SiteCart | null> =>
      this.cartTask(async (organizationId) => {
        const { addCartOrderable } = await this.client.execute(SdkAddCartOrderable, {
          input: {
            cartId: this.anonymousCart.read(organizationId),
            orderableId,
            organizationId,
          },
        });

        if (addCartOrderable.cart) {
          this.anonymousCart.writeId(organizationId, addCartOrderable.cart.id);
        }
      }),
    applyCoupon: (code: string): Promise<SiteCart | null> =>
      this.cartTask(async (organizationId) => {
        await this.client.execute(SdkAddCouponCode, {
          input: {
            cartId: this.anonymousCart.read(organizationId),
            couponCode: code,
            organizationId,
          },
        });
      }),
    get: (): Promise<SiteCart | null> => this.cartTask(async () => {}),
    getSnapshot: (): SiteCartState => this.cartState,
    remove: (orderableId: string): Promise<SiteCart | null> =>
      this.cartTask(async (organizationId) => {
        await this.client.execute(SdkRemoveCartOrderable, {
          input: {
            cartId: this.anonymousCart.read(organizationId),
            orderableId,
            organizationId,
          },
        });
      }),
    subscribe: (listener: () => void): (() => void) => {
      this.cartListeners.add(listener);

      return () => {
        this.cartListeners.delete(listener);
      };
    },
  };

  constructor(
    private readonly client: TeachfluenceClient,
    private readonly options: SiteOptions,
  ) {}

  private cartTask(change: (organizationId: string) => Promise<void>): Promise<SiteCart | null> {
    this.setCartState({ ...this.cartState, status: 'loading' });

    const run = async () => {
      const organizationId = await this.client.organizationId();

      await change(organizationId);

      const { organization } = await this.client.execute(SdkCart, {
        cartId: this.anonymousCart.read(organizationId),
        organizationSlug: this.options.organizationSlug,
      });
      const cart = organization?.viewerCart ?? null;

      this.anonymousCart.writeContents(organizationId, cart);

      return cart;
    };
    const task = this.cartQueue.then(run, run);

    this.cartQueue = task.catch(() => {});

    return task.then(
      (cart) => {
        this.setCartState({ cart, error: null, status: 'ready' });

        return cart;
      },
      (error: unknown) => {
        this.setCartState({ ...this.cartState, error, status: 'error' });

        throw error;
      },
    );
  }

  private platformUrl(path: string): string {
    const slug = encodeURIComponent(this.options.organizationSlug);
    const configured = this.options.checkoutBaseUrl?.replace(/\/+$/, '');

    if (configured) return `${configured}/${slug}${path}`;

    const here = pageLocation();

    if (!here) return `${this.options.defaultCheckoutBaseUrl}/${slug}${path}`;

    const [firstSegment] = pathSegments(here.pathname) ?? [];
    const servedUnderOrgPrefix = firstSegment === this.options.organizationSlug.toLowerCase();

    return `${here.origin}${servedUnderOrgPrefix ? `/${slug}` : ''}${path}`;
  }

  private setCartState(next: SiteCartState): void {
    this.cartState = next;

    for (const listener of this.cartListeners) listener();
  }

  checkoutUrl(orderSlug: string): string {
    return this.platformUrl(`${CHECKOUT_PATH}/${encodeURIComponent(orderSlug)}`);
  }

  async createOrder(options: { orderableId?: string } = {}): Promise<SiteOrder> {
    const placed = this.cartQueue.then(async () => {
      const organizationId = await this.client.organizationId();
      const cartId = options.orderableId ? null : this.anonymousCart.read(organizationId);

      return this.client.execute(SdkCreateOrder, {
        input: {
          organizationId,
          ...(options.orderableId ? { orderableId: options.orderableId } : {}),
          ...(cartId ? { cartId } : {}),
        },
      });
    });

    this.cartQueue = placed.catch(() => {});

    const { order } = (await placed).createOrder;

    if (!order) {
      throw new TeachfluenceOperationError('createOrder returned no order.', {
        errors: [],
        operationId: SdkCreateOrder.id,
      });
    }

    return { ...order, checkoutUrl: this.checkoutUrl(order.slug) };
  }

  async enrollments(): Promise<SiteEnrollment[]> {
    const { viewer } = await this.client.execute(SdkViewerCourseAccess, {});

    if (viewer?.__typename !== 'OrganizationStudent') return [];

    return viewer.enrollments.flatMap(
      ({ accessExpiresAt, accessSource, courseAcademicTerm, progress }) => {
        if (!courseAcademicTerm) return [];

        const { course, ...courseTerm } = courseAcademicTerm;

        return [{ accessExpiresAt, accessSource, course, courseTerm, progress }];
      },
    );
  }

  redirectToCheckout(target: { readonly checkoutUrl: string } | string): void {
    const here = pageLocation();
    const address = typeof target === 'string' ? target : target.checkoutUrl;
    let url: URL;

    try {
      url = new URL(address, here?.href);
    } catch {
      throw new TeachfluenceTransportError(`Not a checkout address: ${JSON.stringify(address)}.`);
    }

    if (!/^https?:$/.test(url.protocol)) {
      throw new TeachfluenceTransportError(
        `redirectToCheckout only navigates to an http(s) address (got ${url.protocol}).`,
      );
    }
    if (typeof window === 'undefined') {
      throw new TeachfluenceTransportError(
        'redirectToCheckout needs a browser page. On a server, redirect to `checkoutUrl` yourself.',
      );
    }

    const page = window.top && window.top !== window ? window.top : window;

    page.location.href = url.href;
  }

  signInUrl(returnTo?: string): string {
    const here = pageLocation();
    const requested = returnTo ?? (here ? `${here.pathname}${here.search}` : null);
    const next =
      requested === null ? null : signInReturnPath(requested, this.options.organizationSlug, here);
    const signIn = this.platformUrl('/giris');

    return next ? `${signIn}?next=${encodeURIComponent(next)}` : signIn;
  }

  async viewer(): Promise<SiteViewer> {
    const { viewerSession } = await this.client.execute(SdkViewerSession, {});

    if (!viewerSession.isSignedIn) return { isSignedIn: false };

    return {
      avatarUrl: viewerSession.avatarUrl,
      displayName: viewerSession.displayName,
      isSignedIn: true,
      studentIdHash: viewerSession.studentIdHash,
    };
  }
}
