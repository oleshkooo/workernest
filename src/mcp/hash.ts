export async function sha256Hex(text: string): Promise<string> {
    const digest = await sha256(text)
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function sha256(text: string): Promise<Uint8Array> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return new Uint8Array(digest)
}
