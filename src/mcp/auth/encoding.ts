type Base64Alphabet = NonNullable<Parameters<typeof Uint8Array.fromBase64>[1]>['alphabet']

export function encodeBase64url(bytes: Uint8Array): string {
    return bytes.toBase64({ alphabet: 'base64url', omitPadding: true })
}

export function decodeBase64(text: string, alphabet: Base64Alphabet): Uint8Array | undefined {
    try {
        return Uint8Array.fromBase64(text, { alphabet })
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
