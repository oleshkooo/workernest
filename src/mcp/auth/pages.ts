import type { ConsentDescription } from '@cloudflare/workers-oauth-provider'

import { computeSha256 } from '../hash'
import type { McpApp } from '../options'
import { AUTHORIZE_PATH } from './context'
import { toBase64 } from './encoding'

export interface PageMessage {
    readonly title: string
    readonly message: string
}

interface SafeHtml {
    readonly kind: 'html'
    readonly html: string
}

type HtmlValue = string | SafeHtml

const ESCAPES: Readonly<Record<string, string>> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
}

const ESCAPED_CHARACTERS_REGEX = /[&<>"']/g
const PAGE_STYLE = [
    ':root{color-scheme:light dark;--bg:#f5f4ee;--card:#fff;--line:#dedcd1;--text:#141413;--muted:#5e5d59;--surface:#f0eee6;--accent:#ab4f2d;--button:#ab4f2d;--button-text:#fff;--button-hover:#944224;--focus:#1a6dc4;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;font-size:100%;line-height:1.5;-webkit-text-size-adjust:100%;text-size-adjust:100%}',
    '@media (prefers-color-scheme:dark){:root{--bg:#1a1a19;--card:#262624;--line:#3d3d3a;--text:#faf9f5;--muted:#b0aea5;--surface:#30302e;--accent:#e08a6c;--button:#d97757;--button-text:#1a1a19;--button-hover:#e08a6c;--focus:#5aa9f0}}',
    '*,*::before,*::after{box-sizing:border-box}',
    'body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:2rem 1rem;background:var(--bg);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}',
    'main{width:100%;max-width:33.75rem;padding:2.5rem 2rem;border:1px solid var(--line);border-radius:1.5rem;background:var(--card);text-align:center;overflow-wrap:anywhere}',
    'h1{margin:0 0 1rem;font-size:1.75rem;font-weight:400;line-height:1.25;letter-spacing:-.01em;text-wrap:balance}',
    'p{margin:0;font-size:1rem;line-height:1.5;color:var(--muted);text-wrap:pretty}',
    'strong{font-weight:500;color:var(--text)}',
    '.name{color:var(--accent)}',
    'details{margin-top:1rem}',
    'summary{display:inline-block;min-height:2.75rem;padding:.625rem .75rem;border-radius:.5rem;color:var(--muted);cursor:pointer;list-style:none;-webkit-user-select:none;user-select:none}',
    'summary::-webkit-details-marker{display:none}',
    "summary::before{content:'';display:inline-block;width:.4375rem;height:.4375rem;margin:0 .625rem .1875rem 0;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);transition:transform .15s ease}",
    'details[open]>summary::before{margin-bottom:.3125rem;transform:rotate(45deg)}',
    'summary:hover{color:var(--text)}',
    '.destination{width:fit-content;max-width:100%;margin:.25rem auto 0;padding:.5rem .875rem;border-radius:.75rem;background:var(--surface);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.875rem;line-height:1.5}',
    '.destination strong{font-weight:400}',
    'form{display:flex;flex-direction:column;align-items:center;gap:.5rem;margin-top:1.75rem}',
    'button{min-height:2.75rem;margin:0;font:inherit;line-height:1.5;cursor:pointer}',
    '.primary{min-width:9rem;padding:.625rem 1.75rem;border:0;border-radius:999px;background:var(--button);color:var(--button-text);font-weight:500;transition:background-color .15s ease}',
    '.primary:hover{background:var(--button-hover)}',
    '.link{padding:.625rem .75rem;border:0;border-radius:.5rem;background:none;color:var(--muted);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:.2em}',
    '.link:hover{color:var(--text)}',
    ':focus-visible{outline:2px solid var(--focus);outline-offset:2px}',
    '@media (prefers-reduced-motion:reduce){summary::before,.primary{transition:none}}',
].join('')

let styleSource: Promise<string> | undefined

export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
    const rendered = values.map((value, index) => renderValue(value) + (strings[index + 1] ?? ''))
    return { kind: 'html', html: (strings[0] ?? '') + rendered.join('') }
}

export function buildConsentPage(input: { app: McpApp; details: ConsentDescription; handle: string }): string {
    const { details } = input
    const destination = splitDestination(details.redirectUri)
    return buildDocument(
        'Allow access',
        html`<h1>Allow access to <span class="name">${input.app.title}</span>?</h1>
            <p>${describeRequester(details)} Next, you will sign in with Google. ${describeCaution(details)}</p>
            <details>
                <summary>Show where you will return</summary>
                <p class="destination"><strong>${destination.host}</strong>${destination.path}</p>
            </details>
            <form method="post" action="${AUTHORIZE_PATH}">
                <input type="hidden" name="handle" value="${input.handle}" />
                <button class="primary" type="submit" name="decision" value="approve">Allow</button>
                <button class="link" type="submit" name="decision" value="deny">Deny</button>
            </form>`,
    )
}

function buildMessagePage(input: PageMessage): string {
    return buildDocument(
        input.title,
        html`<h1>${input.title}</h1>
            <p>${input.message}</p>`,
    )
}

export async function buildHtmlResponse(
    body: string,
    init: { status: number; headers?: Headers; formTargets?: readonly string[] },
): Promise<Response> {
    const headers = new Headers(init.headers)
    const formTargets = init.formTargets ?? []
    headers.set('Content-Type', 'text/html; charset=utf-8')
    headers.set('Cache-Control', 'no-store')
    headers.set('X-Frame-Options', 'DENY')
    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set(
        'Content-Security-Policy',
        [
            "default-src 'none'",
            `style-src '${await hashPageStyle()}'`,
            "base-uri 'none'",
            "frame-ancestors 'none'",
            `form-action ${formTargets.length > 0 ? formTargets.join(' ') : "'none'"}`,
        ].join('; '),
    )
    return new Response(body, { status: init.status, headers })
}

export function buildMessageResponse(message: PageMessage, status: number, headers?: Headers): Promise<Response> {
    const page = buildMessagePage(message)
    return buildHtmlResponse(page, { status, headers })
}

function describeRequester(details: ConsentDescription): SafeHtml {
    if (details.clientDomain === undefined) {
        return html`<strong>${details.clientName}</strong> is asking for access. This name is not verified.`
    }
    return html`<strong>${details.clientName}</strong> from <strong>${details.clientDomain}</strong> is asking for access.`
}

function describeCaution(details: ConsentDescription): SafeHtml {
    if (details.redirectIsLoopback) {
        return html`An app on this computer will get the access. Continue only if you just started connecting from it yourself.`
    }
    return html`Continue only if you just started connecting this yourself.`
}

function splitDestination(redirectUri: string): { host: string; path: string } {
    const url = new URL(redirectUri)
    return url.host === '' ? { host: redirectUri, path: '' } : { host: url.host, path: url.pathname }
}

function buildDocument(title: string, body: SafeHtml): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
${body.html}
</main>
</body>
</html>
`
}

function renderValue(value: HtmlValue): string {
    return typeof value === 'string' ? escapeHtml(value) : value.html
}

function escapeHtml(text: string): string {
    return text.replace(ESCAPED_CHARACTERS_REGEX, char => ESCAPES[char] ?? char)
}

function hashPageStyle(): Promise<string> {
    styleSource ??= buildStyleSource()
    return styleSource
}

async function buildStyleSource(): Promise<string> {
    const digest = await computeSha256(PAGE_STYLE)
    return `sha256-${toBase64(digest)}`
}
