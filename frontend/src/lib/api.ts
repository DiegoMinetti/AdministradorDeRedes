/**
 * Tiny fetch wrapper. We don't need axios for a self-hosted project of this
 * size; TanStack Query handles retries, caching, and error normalization.
 */
export interface ApiError extends Error {
  status: number;
  body?: unknown;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
    credentials: 'include',
  });

  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    const err: ApiError = Object.assign(new Error(`API ${response.status} on ${path}`), {
      status: response.status,
      body,
    });
    throw err;
  }

  // Some endpoints (e.g. /ready) return JSON; 204 has none.
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
