import { useEffect, useState, useSyncExternalStore } from 'react';

import type { TeachfluenceClient } from './client.js';
import type { SiteCart, SiteEnrollment, SiteViewer, TeachfluenceSite } from './site.js';

export type { SiteCart, SiteCartState, SiteEnrollment, SiteOrder, SiteViewer } from './site.js';

interface SiteRead<T> {
  readonly error: unknown;
  readonly source: TeachfluenceClient;
  readonly value: T | null;
}

const readViewer = (site: TeachfluenceSite) => site.viewer();
const readEnrollments = (site: TeachfluenceSite) => site.enrollments();

function useSiteRead<T>(
  client: TeachfluenceClient,
  read: (site: TeachfluenceSite) => Promise<T>,
): { error: unknown; isLoading: boolean; value: T | null } {
  const [result, setResult] = useState<SiteRead<T> | null>(null);

  useEffect(() => {
    let live = true;

    read(client.site).then(
      (value) => {
        if (live) setResult({ error: null, source: client, value });
      },
      (error: unknown) => {
        if (live) setResult({ error, source: client, value: null });
      },
    );

    return () => {
      live = false;
    };
  }, [client, read]);

  const current = result?.source === client ? result : null;

  return {
    error: current?.error ?? null,
    isLoading: current === null,
    value: current?.value ?? null,
  };
}

export function useViewer(client: TeachfluenceClient): {
  error: unknown;
  isLoading: boolean;
  viewer: SiteViewer | null;
} {
  const { error, isLoading, value } = useSiteRead(client, readViewer);

  return { error, isLoading, viewer: value };
}

export function useEnrollments(client: TeachfluenceClient): {
  enrollments: SiteEnrollment[] | null;
  error: unknown;
  isLoading: boolean;
} {
  const { error, isLoading, value } = useSiteRead(client, readEnrollments);

  return { enrollments: value, error, isLoading };
}

export function useCart(client: TeachfluenceClient): {
  cart: SiteCart | null;
  error: unknown;
  isLoading: boolean;
  add: (orderableId: string) => Promise<SiteCart | null>;
  applyCoupon: (code: string) => Promise<SiteCart | null>;
  refresh: () => Promise<SiteCart | null>;
  remove: (orderableId: string) => Promise<SiteCart | null>;
} {
  const { cart } = client.site;
  const state = useSyncExternalStore(cart.subscribe, cart.getSnapshot, cart.getSnapshot);

  useEffect(() => {
    if (cart.getSnapshot().status === 'idle') cart.get().catch(() => {});
  }, [cart]);

  return {
    add: cart.add,
    applyCoupon: cart.applyCoupon,
    cart: state.cart,
    error: state.error,
    isLoading: state.status === 'idle' || state.status === 'loading',
    refresh: cart.get,
    remove: cart.remove,
  };
}
