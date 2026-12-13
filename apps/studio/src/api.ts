import { QueryClient } from '@tanstack/react-query'

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
type Result = { ok: boolean; status: number; data: Record<string, unknown> }
export const queries = new QueryClient({
  defaultOptions: { queries: { retry: false, networkMode: 'always', gcTime: 60_000 } }
})

async function request(method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<Result> {
  try {
    const response = await fetch(path, {
      method, signal, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await response.json().catch(() => null)
    return { ok: response.ok, status: response.status, data: data || {} }
  } catch {
    return { ok: false, status: 0, data: {} }
  }
}

// Keep account reads fresh (including checkout polling). Coalesce concurrent
// reads and briefly reuse the daily response between badge and dialog.
export async function api(method: Method, path: string, body?: unknown): Promise<Result> {
  if (method !== 'GET') {
    const result = await request(method, path, body)
    if (path.startsWith('/api/auth/') || path.startsWith('/api/me/')) queries.clear()
    else await queries.invalidateQueries({ queryKey: [path.split('/').slice(0, 3).join('/')] })
    return result
  }
  return queries.fetchQuery<Result>({
    queryKey: [path],
    staleTime: query => path === '/api/daily' && query.state.data?.ok ? 5_000 : 0,
    queryFn: ({ signal }) => request('GET', path, undefined, signal)
  }).catch(() => ({ ok: false, status: 0, data: {} }))
}
