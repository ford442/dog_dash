// Decodes an HTML response the way a browser picks the encoding: a byte-order
// mark wins, then the Content-Type charset, then UTF-8 (the page's own <meta>).
export function pageText(body, contentType) {
    let charset = /charset=\s*"?([\w-]+)/i.exec(contentType ?? '')?.[1] ?? 'utf-8';
    if (body[0] === 0xff && body[1] === 0xfe) charset = 'utf-16le';
    else if (body[0] === 0xfe && body[1] === 0xff) charset = 'utf-16be';
    else if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) charset = 'utf-8';
    return new TextDecoder(charset).decode(body);
}
