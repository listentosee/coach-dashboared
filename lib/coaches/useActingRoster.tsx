'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';

export interface ActingRosterState {
  ownerId: string | null;
  actor: 'coach' | 'assistant' | 'admin' | null;
  ownerName: string | null;
  school: string | null;
  ownerApproved: boolean;
  loading: boolean;
}

const unavailableRoster: ActingRosterState = {
  ownerId: null,
  actor: null,
  ownerName: null,
  school: null,
  ownerApproved: false,
  loading: false,
};

const loadingRoster = { ...unavailableRoster, loading: true };
const ActingRosterContext = createContext<ActingRosterState>(loadingRoster);

export function ActingRosterProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [resolved, setResolved] = useState<{ pathname: string; roster: ActingRosterState } | null>(null);

  useEffect(() => {
    let request: AbortController | undefined;

    async function refresh() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setResolved(null);

      let roster = unavailableRoster;
      try {
        const response = await fetch('/api/coaches/acting-roster', {
          cache: 'no-store',
          signal: controller.signal,
        });

        if (response.ok) {
          const { data } = await response.json() as { data: Omit<ActingRosterState, 'loading'> | null };
          if (data?.actor === 'admin' || (data?.ownerId && (data.actor === 'coach' || data.actor === 'assistant'))) {
            roster = { ...data, ownerApproved: data.ownerApproved === true, loading: false };
          }
        }
      } catch {
        // Keep the roster unavailable until the server verifies its scope.
      }

      if (!controller.signal.aborted) setResolved({ pathname, roster });
    }

    void refresh();
    window.addEventListener('admin-context-changed', refresh);
    return () => {
      request?.abort();
      window.removeEventListener('admin-context-changed', refresh);
    };
  }, [pathname]);

  return (
    <ActingRosterContext.Provider value={resolved?.pathname === pathname ? resolved.roster : loadingRoster}>
      {children}
    </ActingRosterContext.Provider>
  );
}

export function ActingRosterUnavailable() {
  return (
    <p role="status" className="rounded-md border border-meta-border bg-meta-card p-4 text-meta-light">
      Unable to load the coach roster.
    </p>
  );
}

export function useActingRoster() {
  return useContext(ActingRosterContext);
}
