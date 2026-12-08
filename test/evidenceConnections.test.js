'use strict';
const { projectDashboard } = require('../api/shared/appLifecycle/dashboardProjection');
const { mount } = require('../api/shared/protectedAssets/dashboardShell');
const { fixture } = require('./fixtures/dashboardFixture');
const { createDom } = require('./fixtures/dashboardDom');

test.each([
    ['unavailable host capability', false, 'managed_endpoint', true, false, false],
    ['paid dashboard only', true, undefined, true, true, false],
    ['service disabled', true, 'managed_endpoint', false, true, false],
    ['managed endpoint included', true, 'managed_endpoint', true, true, true]
])('%s has only the applicable disconnected sources', (_, available, service, enabled, graph, datto) => {
    const input = fixture({ service });
    if (service) input.flags.enabled['service:managed_endpoint'] = enabled;
    const model = JSON.parse(JSON.stringify(projectDashboard(input)));
    model.modules.find(m => m.key === 'evidence').state = 'ready';
    const { root } = createDom();
    const controller = mount(root, model, { initialRoute: 'evidence', showEvidenceConnections: available,
        mountEvidence: () => ({ destroy() {} }) });
    expect(root.textContent.includes('Microsoft Graph')).toBe(graph);
    expect(root.textContent.includes('Datto RMM')).toBe(datto);
    if (graph) {
        expect(root.textContent).toMatch(/Not connected/);
        expect(root.textContent).toMatch(/Last read\s*Never\s*Current result\s*Unknown/);
        expect(root.textContent).toMatch(/Fictional example only/);
    }
    controller.destroy();
});
