let inMemoryOwnerToken: string | null = null;
let unauthorizedListener: ((setupRequired?: boolean) => void) | null = null;

export function getOwnerToken(): string | null {
  return inMemoryOwnerToken;
}

export function setOwnerToken(token: string | null): void {
  inMemoryOwnerToken = token ? token.trim() : null;
}

export function setUnauthorizedListener(
  listener: ((setupRequired?: boolean) => void) | null
): void {
  unauthorizedListener = listener;
}

export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (inMemoryOwnerToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryOwnerToken}`);
  }

  const res = await fetch(input, {
    ...init,
    headers,
  });

  if (res.status === 401) {
    inMemoryOwnerToken = null;
    try {
      const cloned = res.clone();
      const body = (await cloned.json()) as { setupRequired?: boolean };
      unauthorizedListener?.(Boolean(body?.setupRequired));
    } catch {
      unauthorizedListener?.(false);
    }
  }

  return res;
}
