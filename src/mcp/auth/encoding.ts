const BASE64URL_REGEX = /^[A-Za-z0-9_-]*$/

export function encodeBase64url(bytes: Uint8Array): string {
    return toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function toBase64(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes))
}

export function fromBase64url(text: string): Uint8Array | undefined {
    if (!BASE64URL_REGEX.test(text)) return undefined

    return fromBase64(text.replaceAll('-', '+').replaceAll('_', '/'))
}

export function fromBase64(text: string): Uint8Array | undefined {
    try {
        return Uint8Array.from(atob(text), char => char.charCodeAt(0))
    } catch {
        return undefined
    }
}

export function parseJsonBytes(bytes: ArrayBuffer | Uint8Array): unknown {
    try {
        return JSON.parse(new TextDecoder().decode(bytes))
    } catch {
        return undefined
    }
}

export function createToken(byteLength: number): string {
    return encodeBase64url(crypto.getRandomValues(new Uint8Array(byteLength)))
}
