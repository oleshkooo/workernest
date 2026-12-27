export async function computeSha256(text: string): Promise<Uint8Array> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return new Uint8Array(digest)
}
