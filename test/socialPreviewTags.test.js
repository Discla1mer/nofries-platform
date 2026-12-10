'use strict';

// #793: the homepage, Managed IT and every ad landing carry their own social preview.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const pages = ['index.html', 'managed-it.html', 'board.html', 'insurance.html', 'invoice-scams.html', 'supplier-questionnaire.html', 'law-firms.html', 'accountants.html', 'health.html'];

function meta(html, attribute, name) {
    const match = html.match(new RegExp('<meta ' + attribute + '="' + name.replace(/[:]/g, '\\:') + '" content="([^"]*)">'));
    return match ? match[1] : null;
}

function jpegSize(buffer) {
    let offset = 2;
    while (offset < buffer.length) {
        const marker = buffer.readUInt16BE(offset);
        const length = buffer.readUInt16BE(offset + 2);
        if (marker >= 0xffc0 && marker <= 0xffc3) return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
        offset += 2 + length;
    }
    return null;
}

describe.each(pages)('%s social preview', page => {
    const html = fs.readFileSync(path.join(root, page), 'utf8');

    test('has the required Open Graph and Twitter tags', () => {
        for (const name of ['og:type', 'og:url', 'og:title', 'og:description', 'og:image', 'og:image:width', 'og:image:height', 'og:site_name']) {
            expect([name, Boolean(meta(html, 'property', name))]).toEqual([name, true]);
        }
        expect(meta(html, 'name', 'twitter:card')).toBe('summary_large_image');
        expect(meta(html, 'name', 'twitter:image')).toBe(meta(html, 'property', 'og:image'));
        expect(meta(html, 'property', 'og:title')).not.toMatch(/^No Fries \|\s*$/);
    });

    test('og:url matches the canonical link', () => {
        const canonical = html.match(/<link rel="canonical" href="([^"]+)">/)[1];
        expect(meta(html, 'property', 'og:url')).toBe(canonical);
    });

    test('the image is a 1200x630 JPEG served from images/social on nofries.nz', () => {
        const url = meta(html, 'property', 'og:image');
        expect(url).toMatch(/^https:\/\/nofries\.nz\/images\/social\/[a-z-]+\.jpg$/);
        const file = path.join(root, new URL(url).pathname);
        const buffer = fs.readFileSync(file);
        expect(buffer.length).toBeLessThan(400 * 1024);
        expect(jpegSize(buffer)).toEqual({ width: 1200, height: 630 });
    });
});

// #871: every page's preview image is its own picture, not a copy of another page's.
test('each social preview image is distinct', () => {
    const crypto = require('crypto');
    const images = pages.map(page => meta(fs.readFileSync(path.join(root, page), 'utf8'), 'property', 'og:image'));
    expect(new Set(images).size).toBe(images.length);
    const hashes = images.map(url => crypto.createHash('md5').update(fs.readFileSync(path.join(root, new URL(url).pathname))).digest('hex'));
    expect(new Set(hashes).size).toBe(hashes.length);
});
