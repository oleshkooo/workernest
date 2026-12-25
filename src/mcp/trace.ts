export interface RequestTrace {
    readonly requestId: string
    readonly isolate: string
    readonly n: number
}

const traces = new WeakMap<Request, RequestTrace>()
const isolate: { id?: string; served: number } = { served: 0 }

export function traceRequest(request: Request): RequestTrace {
    const known = traces.get(request)
    if (known) return known

    isolate.id ??= crypto.randomUUID()
    isolate.served++
    const requestId = request.headers.get('cf-ray') ?? crypto.randomUUID()
    const trace = { requestId, isolate: isolate.id, n: isolate.served }
    traces.set(request, trace)
    return trace
}
