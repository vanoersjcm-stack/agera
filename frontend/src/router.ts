import { useEffect, useState } from 'react';

/** Hash routes such as `#/retailpower/work-orders/<id>?status=PENDING`. */
export interface Route {
  path: string;
  /** Path split on `/`, e.g. `['retailpower', 'work-orders', '<id>']`. */
  segments: string[];
  params: URLSearchParams;
}

function current(): Route {
  const [path, query = ''] = window.location.hash.replace(/^#/, '').split('?');
  const clean = path || '/';
  return { path: clean, segments: clean.split('/').filter(Boolean), params: new URLSearchParams(query) };
}

/** Changing only the query (tab, filter, open record panel) replaces the history entry, so Back leaves the page. */
export function navigate(to: string): void {
  if (to.split('?')[0] === current().path) window.location.replace(`#${to}`);
  else window.location.hash = to;
}

/** Same path with some query parameters changed (empty values are removed). */
export function withParams(route: Route, changes: Record<string, string | null>): string {
  const params = new URLSearchParams(route.params);
  for (const [key, value] of Object.entries(changes)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return `${route.path}${params.size ? `?${params}` : ''}`;
}

/** Suite a page shared by Symphony and Nexus (plans, price lists, pipeline) is open in, for its links and breadcrumbs. */
export function suiteBase(): '/symphony' | '/nexus' | '/retailpower' {
  const p = current().path;
  return p.startsWith('/symphony') ? '/symphony' : p.startsWith('/retailpower') ? '/retailpower' : '/nexus';
}

export function useRoute(): Route {
  const [route, setRoute] = useState(current);
  useEffect(() => {
    const onChange = () => setRoute(current());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
