'use strict';

const { charts } = require('../api/shared/protectedAssets/organisationPicture');
const { createDom } = require('./fixtures/dashboardDom');

const find = (spec, predicate) => predicate(spec) ? spec : (spec.children || []).filter(child => typeof child === 'object').map(child => find(child, predicate)).find(Boolean);

describe('Overview chart kit', () => {
    test('the gauge draws the reported figure solid and the "up to" band hatched, with a plain label', () => {
        const spec = charts.gaugeSpec(28.6, 42.9, '28.6 percent in place, up to 42.9 percent');
        expect(spec.attrs).toMatchObject({ role: 'img', 'aria-label': '28.6 percent in place, up to 42.9 percent' });
        expect(find(spec, node => node.attrs['data-band'] === 'lower').attrs['stroke-dasharray']).toBe('28.6 100');
        const upper = find(spec, node => node.attrs['data-band'] === 'upper').attrs;
        expect(Number(upper['stroke-dasharray'].split(' ')[0])).toBeCloseTo(14.3, 5);
        expect(upper['stroke-dashoffset']).toBe('-28.6');
        expect(JSON.stringify(spec)).not.toMatch(/style/);
    });

    test('the gauge clamps bad input and never shows an upper figure below the lower one', () => {
        const spec = charts.gaugeSpec(150, 10, 'x');
        expect(find(spec, node => node.attrs['data-band'] === 'lower').attrs['stroke-dasharray']).toBe('100 100');
        expect(find(spec, node => node.attrs['data-band'] === 'upper').attrs['stroke-dasharray']).toBe('0 100');
        expect(find(charts.gaugeSpec('n/a', null, 'x'), node => node.attrs['data-band'] === 'lower').attrs['stroke-dasharray']).toBe('0 100');
    });

    test('mockup match: with centre text the gauge shows the number inside the arc and drops the needle', () => {
        const spec = charts.gaugeSpec(32, 41, '32% in place', { value: '32%', note: 'in place' });
        expect(find(spec, node => node.attrs['data-centre'] === 'value').children).toEqual(['32%']);
        expect(find(spec, node => node.tag === 'circle')).toBeUndefined();
        expect(find(charts.gaugeSpec(32, 41, 'x'), node => node.tag === 'circle')).toBeTruthy();
        expect(JSON.stringify(spec)).not.toMatch(/style/);
    });

    test('the hatch pattern id is stable so repeated renders compare equal', () => {
        expect(find(charts.gaugeSpec(1, 2, 'a'), node => node.tag === 'pattern').attrs.id).toBe('nf-chart-hatch');
    });

    test('the donut splits answers in order and leaves out empty segments', () => {
        const spec = charts.donutSpec([{ value: 3, tone: 'solid' }, { value: 0, tone: 'partial' }, { value: 1, tone: 'no' }], 4, 'Answers');
        const rings = spec.children.filter(child => child.attrs && child.attrs['data-tone']);
        expect(rings.map(ring => [ring.attrs['data-tone'], ring.attrs['stroke-dasharray'], ring.attrs['stroke-dashoffset']]))
            .toEqual([['solid', '75 100', '0'], ['no', '25 100', '-75']]);
        expect(charts.donutSpec([], 0, 'None').children.filter(child => child.attrs && child.attrs['data-tone'])).toHaveLength(0);
    });

    test('spacing pass: the centre figure keeps clear space inside the arc and its tick mark', () => {
        // The band's inner edge is radius 82 and the tick reaches radius 79 around (120, 120). A digit is about 0.62em wide.
        for (const value of ['39%', '100%']) {
            const text = find(charts.gaugeSpec(39, 51, 'x', { value, note: 'in place' }), node => node.attrs['data-centre'] === 'value').attrs;
            const half = value.length * text['font-size'] * 0.62 / 2, top = text.y - text['font-size'] * 0.72;
            expect(Math.hypot(half, 120 - top)).toBeLessThan(60);
        }
    });

    test('a "14 of 16" donut centre is split so it fits inside the ring', () => {
        const text = charts.donutSpec([{ value: 1, tone: 'solid' }], '14 of 16', 'Answers').children.find(child => child.tag === 'text');
        expect(text.children.map(span => [span.tag, span.attrs['font-size'], span.children[0]])).toEqual([['tspan', 34, '14'], ['tspan', 15, ' of 16']]);
        expect(charts.donutSpec([], 4, 'Four').children.find(child => child.tag === 'text').children).toEqual(['4']);
    });

    test('draw builds DOM nodes and marks charts as images that do not take focus', () => {
        const dom = createDom();
        const svg = charts.draw(dom.document, charts.donutSpec([{ value: 1, tone: 'solid' }], 1, 'One answer'));
        expect(svg.getAttribute('role')).toBe('img');
        expect(svg.getAttribute('focusable')).toBe('false');
        expect(svg.textContent).toContain('1');
    });

    test('percent displays parse only well-formed percentages', () => {
        expect(charts.percentNumber('28.6%')).toBe(28.6);
        expect(charts.percentNumber('100%')).toBe(100);
        expect(charts.percentNumber('about 20%')).toBeNull();
        expect(charts.percentNumber(null)).toBeNull();
    });
});

describe('NCSC function ring', () => {
    const find = (spec, predicate) => predicate(spec) ? spec : (spec.children || []).filter(child => typeof child === 'object').map(child => find(child, predicate)).find(Boolean);
    test('draws the reported figure over the "up to" figure with a plain label', () => {
        const spec = charts.ringSpec(35.7, 64.3, 'Prevent and Protect: 35.7%–64.3% reported as in place', '36–64');
        expect(spec.attrs).toMatchObject({ role: 'img', 'aria-label': 'Prevent and Protect: 35.7%–64.3% reported as in place' });
        expect(find(spec, node => node.attrs['data-band'] === 'lower').attrs['stroke-dasharray']).toBe('35.7 100');
        expect(find(spec, node => node.attrs['data-band'] === 'upper').attrs['stroke-dasharray']).toBe('64.3 100');
        expect(JSON.stringify(spec)).not.toMatch(/style/);
    });
    test('clamps bad input and leaves the track unrotated', () => {
        const spec = charts.ringSpec(-5, 'x', 'x', '0%');
        expect(find(spec, node => node.attrs['data-band'] === 'lower').attrs['stroke-dasharray']).toBe('0 100');
        expect(find(spec, node => node.attrs['data-band'] === 'upper').attrs['stroke-dasharray']).toBe('0 100');
        const dom = createDom(), svg = charts.draw(dom.document, spec);
        expect(svg.children[0].getAttribute('transform')).toBeNull();
    });
});
