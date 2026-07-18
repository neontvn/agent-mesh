// ===================== State =====================

// agent_id -> { id, capabilities, health, lastSeen, endpoint }
const agents = new Map();

// task_id -> { taskId, agent, capability, state, lastSeen }
const tasks = new Map();

let meshSynced = false;
let activeNamespace = 'all';
let selectedTopology = null;
let topologyZoom = 1;
let demoDefaultsProfile = 'incident';

const topologyZoomMin = 0.7;
const topologyZoomMax = 1.5;
const topologyZoomStep = 0.1;

// ===================== WebSocket =====================

let ws;
let reconnectDelay = 1000;

function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    setConnectionState('connecting', 'Connecting', 'Opening event stream');
    ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.onopen = () => {
        reconnectDelay = 1000;
        setConnectionState('live', 'Live', 'Event stream connected');
    };

    ws.onclose = () => {
        setConnectionState('offline', 'Reconnecting', `Retrying in ${Math.round(reconnectDelay / 1000)}s`);
        setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, 10000);
    };

    ws.onmessage = (msg) => {
        try {
            const event = JSON.parse(msg.data);
            handleEvent(event);
        } catch (err) {
            console.error('bad event', err, msg.data);
        }
    };
}

function handleEvent(event) {
    const ts = eventTime(event);
    const d = event.data || {};
    let topologyChanged = false;

    switch (event.type) {
        case 'agent_registered': {
            meshSynced = true;
            const existing = agents.get(d.agent_id) || {};
            agents.set(d.agent_id, {
                id: d.agent_id,
                capabilities: d.capabilities || [],
                endpoint: d.endpoint || '',
                namespace: d.namespace || existing.namespace || 'default',
                metadata: d.metadata || existing.metadata || {},
                version: d.version || existing.version || '',
                health: existing.health || 'healthy',
                lastSeen: ts,
            });
            addLiveEvent(event);
            topologyChanged = true;
            break;
        }
        case 'agent_unregistered':
            agents.delete(d.agent_id);
            addLiveEvent(event);
            topologyChanged = true;
            break;

        case 'agent_heartbeat': {
            meshSynced = true;
            // Auto-bootstrap from heartbeats so clients that connect after
            // the register event still pick up existing agents.
            let a = agents.get(d.agent_id);
            if (!a) {
                a = {
                    id: d.agent_id,
                    capabilities: d.capabilities || [],
                    endpoint: d.endpoint || '',
                    namespace: d.namespace || 'default',
                    metadata: d.metadata || {},
                    version: d.version || '',
                    health: d.health || 'healthy',
                    lastSeen: ts,
                };
                agents.set(d.agent_id, a);
            } else {
                a.lastSeen = ts;
                if (d.health) a.health = d.health;
                if (d.capabilities && d.capabilities.length) a.capabilities = d.capabilities;
                if (d.endpoint) a.endpoint = d.endpoint;
                if (d.namespace) a.namespace = d.namespace;
                if (d.metadata) a.metadata = d.metadata;
                if (d.version) a.version = d.version;
            }
            topologyChanged = true;
            break;
        }

        case 'agent_health_changed': {
            const a = agents.get(d.agent_id);
            if (a) {
                a.health = d.health || a.health;
            }
            addLiveEvent(event);
            topologyChanged = true;
            break;
        }

        case 'invoke_started': {
            if (d.caller_id && d.callee_id) {
                topologyChanged = ensureAgent(d.caller_id) || topologyChanged;
                topologyChanged = ensureAgent(d.callee_id) || topologyChanged;
                markActiveEdge(d.caller_id, d.callee_id, 'request', d.invocation_id || event.invocation_id);
            }
            addLiveEvent(event);
            break;
        }

        case 'invoke_completed': {
            if (d.caller_id && d.callee_id) {
                // Auto-create callers/callees the UI hasn't seen registered
                // yet, such as external CLI clients.
                topologyChanged = ensureAgent(d.caller_id) || topologyChanged;
                topologyChanged = ensureAgent(d.callee_id) || topologyChanged;
                markActiveEdge(d.callee_id, d.caller_id, d.ok !== false ? 'response' : 'failed', d.invocation_id || event.invocation_id);
            }
            addLiveEvent(event);
            break;
        }

        case 'task_updated': {
            const id = d.task_id;
            if (id) {
                const existing = tasks.get(id) || {};
                tasks.set(id, {
                    taskId: id,
                    agent: d.agent_id || existing.agent || '',
                    capability: d.capability || existing.capability || '',
                    state: d.state || existing.state || 'submitted',
                    lastSeen: ts,
                });
            }
            addLiveEvent(event);
            break;
        }

        default:
            break;
    }

    renderSidebar();
    renderAgentsPage();
    syncDemoRequestDefaults();
    renderTasks();
    updateDashboardMetrics();
    if (topologyChanged) {
        renderRequestFlow();
    } else {
        updateTopologyActivity();
    }
    updateEmptyState();
}

// ===================== UI rendering =====================

function renderSidebar() {
    setText('nav-agent-count', String(visibleRegisteredAgents().length));
}

// Render the most-recently-updated tasks with a state badge.
function renderTasks() {
    const list = document.getElementById('task-list');
    if (!list) return;
    const sorted = Array.from(tasks.values())
        .sort((a, b) => b.lastSeen - a.lastSeen)
        .slice(0, 12);

    list.innerHTML = '';
    for (const t of sorted) {
        const li = document.createElement('li');
        li.className = 'task-item';
        li.innerHTML = `
            <div class="task-row">
                <span class="task-cap">${escapeHTML(t.capability || '—')}</span>
                <span class="badge ${escapeHTML(t.state)}">${escapeHTML(t.state)}</span>
            </div>
            <div class="task-meta">
                <span class="task-agent">${escapeHTML(t.agent || '')}</span>
                <span class="task-time">${formatRelative(t.lastSeen)}</span>
            </div>
        `;
        list.appendChild(li);
    }
}

function renderAgentsPage() {
    const tbody = document.getElementById('agents-page-body');
    const empty = document.getElementById('agents-page-empty');
    if (!tbody || !empty) return;

    const registered = visibleRegisteredAgents();

    tbody.innerHTML = registered.map((a) => {
        const caps = (a.capabilities || []).length
            ? a.capabilities.map((c) => `<span class="cap-pill">${escapeHTML(c)}</span>`).join('')
            : '—';
        const health = a.health || 'unknown';
        const displayHealth = health === 'unhealthy' ? 'unavailable' : health;
        const sidecar = health === 'unknown' ? 'Lease unknown' : 'Lease active';
        return `<tr>
            <td><div class="agent-cell"><span class="agent-avatar">${escapeHTML(agentGlyph(a))}</span><div><span class="agent-name">${escapeHTML(agentDisplayName(a))}</span><span class="agent-id-subtitle">${escapeHTML(a.id)}</span></div></div></td>
            <td><span class="role-label">${escapeHTML(agentRole(a))}</span></td>
            <td><span class="namespace-chip">${escapeHTML(normalizedNamespace(a))}</span></td>
            <td><span class="health-label ${escapeHTML(displayHealth)}"><i></i>${escapeHTML(displayHealth)}</span></td>
            <td><div class="cap-pills">${caps}</div></td>
            <td><code class="endpoint" title="${escapeHTML(a.endpoint || '')}">${escapeHTML(a.endpoint || '—')}</code></td>
            <td class="es-time">${formatRelative(a.lastSeen)}</td>
            <td><span class="sidecar-state"><i></i>${sidecar}</span></td>
        </tr>`;
    }).join('');

    empty.classList.toggle('active', registered.length === 0);
    if (registered.length === 0) {
        empty.classList.toggle('error-state', meshSynced);
        empty.innerHTML = meshSynced
            ? '<strong>No agents in this namespace</strong><small>Choose another namespace or start a sidecar.</small>'
            : '<span class="state-spinner"></span><strong>Syncing agent inventory</strong><small>Waiting for sidecar heartbeats.</small>';
    }
    setText('agents-count', `${registered.length} agent${registered.length === 1 ? '' : 's'}`);
}

function normalizedNamespace(agent) {
    return agent.namespace || 'default';
}

function visibleRegisteredAgents() {
    return Array.from(agents.values())
        .filter((agent) => !isExternalCaller(agent))
        .filter((agent) => activeNamespace === 'all' || normalizedNamespace(agent) === activeNamespace)
        .sort((a, b) => a.id.localeCompare(b.id));
}

function formatRelative(date) {
    if (!date) return '—';
    const sec = Math.max(0, (Date.now() - date.getTime()) / 1000);
    if (sec < 60) return `${Math.floor(sec)}s ago`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    return `${Math.floor(sec / 3600)}h ago`;
}

function escapeHTML(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// ensureAgent ensures an entry exists in the agents map for the given id.
// Used when we learn about an agent through invoke events (caller side)
// rather than the register/heartbeat stream.
function ensureAgent(id) {
    if (agents.has(id)) return false;
    agents.set(id, {
        id,
        capabilities: [],
        endpoint: '',
        namespace: '',
        metadata: {},
        version: '',
        health: 'unknown',
        lastSeen: new Date(),
    });
    return true;
}

function formatMetadata(agent) {
    if (agent.version) return agent.version;
    const metadata = agent.metadata || {};
    const entries = Object.entries(metadata);
    if (!entries.length) return '—';
    return entries.map(([k, v]) => `${k}=${v}`).join(', ');
}

function showPage(page) {
    const selected = ['agents', 'invocations', 'events'].includes(page) ? page : 'overview';
    document.querySelectorAll('.page-view').forEach((el) => {
        el.classList.toggle('active', el.id === `${selected}-page`);
    });
    document.querySelectorAll('.nav-item').forEach((el) => {
        const isActive = el.getAttribute('href') === `#${selected}`;
        el.classList.toggle('active', isActive);
        if (isActive) {
            el.setAttribute('aria-current', 'page');
        } else {
            el.removeAttribute('aria-current');
        }
    });

    const title = document.getElementById('page-title');
    const subtitle = document.getElementById('page-subtitle');
    const section = document.getElementById('page-section');
    if (section) section.textContent = selected === 'overview' ? 'Topology' : selected[0].toUpperCase() + selected.slice(1);
    if (selected === 'agents') {
        if (title) title.textContent = 'Agent inventory';
        if (subtitle) subtitle.textContent = 'Registered runtimes, capabilities, health, and sidecar lease state.';
    } else if (selected === 'invocations') {
        if (title) title.textContent = 'Invocations';
        if (subtitle) subtitle.textContent = 'Trace capability routing from caller to selected target.';
        fetchInvocations();
    } else if (selected === 'events') {
        if (title) title.textContent = 'Event stream';
        if (subtitle) subtitle.textContent = 'Inspect lifecycle changes recorded by the control plane.';
        fetchEvents();
    } else {
        if (title) title.textContent = 'Live topology';
        if (subtitle) subtitle.textContent = 'Understand agent health, capabilities, sidecars, and request paths.';
    }
}

function wireNavigation() {
    const sync = () => showPage((window.location.hash || '#overview').slice(1));
    window.addEventListener('hashchange', sync);
    sync();
}

function wireSidebarCollapse() {
    const app = document.getElementById('app');
    const button = document.getElementById('sidebar-toggle');
    if (!app || !button) return;

    const storageKey = 'agentmesh.sidebar.collapsed';
    let collapsed = false;
    try {
        collapsed = window.localStorage.getItem(storageKey) === 'true';
    } catch (_) {
        // Storage can be unavailable in privacy-restricted browser contexts.
    }

    const apply = (next, persist = true) => {
        collapsed = next;
        app.classList.toggle('sidebar-collapsed', collapsed);
        button.setAttribute('aria-expanded', String(!collapsed));
        button.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
        button.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
        if (persist) {
            try {
                window.localStorage.setItem(storageKey, String(collapsed));
            } catch (_) {
                // The control still works for the current session.
            }
        }
    };

    apply(collapsed, false);
    button.addEventListener('click', () => {
        apply(!collapsed);
        window.setTimeout(() => window.dispatchEvent(new Event('resize')), 190);
    });
}

const activeEdges = new Map();
const minimumRequestDisplayMs = 700;

function scheduleTopologyRefresh(at) {
    const delay = Math.max(0, at - Date.now());
    window.setTimeout(updateTopologyActivity, delay);
}

function markActiveEdge(source, dest, phase, invocationID) {
    const now = Date.now();
    const key = invocationID || `${source}:${dest}:${phase}:${now}`;
    if (phase === 'request') {
        clearCompletedEarlierStages(dest);
        activeEdges.set(key, {
            source,
            dest,
            phase: 'request',
            visibleAt: now,
            expiresAt: now + 30000,
        });
        scheduleTopologyRefresh(now);
    } else {
        const request = activeEdges.get(key);
        const visibleAt = Math.max(now, (request?.visibleAt || now) + minimumRequestDisplayMs);
        if (request) request.expiresAt = visibleAt;
        activeEdges.set(`${key}:response`, {
            source,
            dest,
            phase: phase === 'failed' ? 'failed' : 'response',
            visibleAt,
            expiresAt: visibleAt + 1600,
        });
        scheduleTopologyRefresh(visibleAt);
        scheduleTopologyRefresh(visibleAt + 1600);
    }
}

function currentActiveEdges() {
    const now = Date.now();
    for (const [key, edge] of activeEdges) {
        if (edge.expiresAt <= now) activeEdges.delete(key);
    }
    return Array.from(activeEdges.values()).filter((edge) => edge.visibleAt <= now);
}

function renderRequestFlow() {
    const root = document.getElementById('request-flow');
    if (!root) return;
    renderRuntimeFlow(root);
}

function renderRuntimeFlow(root) {
    const { caller, planner, workers } = flowParticipants();
    const stagedWorkflow = Boolean(planner) && hasStagedWorkflow(workers);
    const incidentWorkflow = Boolean(planner) && isIncidentWorkflow(planner, workers);
    const denseLayout = !stagedWorkflow && workers.length >= 10;
    const workerPoints = runtimeWorkerPoints(workers, planner);
    const links = [];
    const controlLinks = [];

    if (planner) {
        links.push(topologyLink(runtimeCallerPoint(), runtimePlannerPoint(), caller.id, planner.id));
        runtimeWorkflowLinks(workers, workerPoints, planner.id).forEach((link) => links.push(link));
        controlLinks.push(controlPlaneLink());
    }

    root.innerHTML = `
        <div class="topology-flow runtime-flow ${denseLayout ? 'is-dense' : ''}">
            <div class="topology-scene" style="--topology-zoom:${topologyZoom};">
            ${meshControlStrip()}
            <div class="control-plane-caption">configures sidecars</div>
            ${meshBoundary(planner, workers)}
            <svg class="topology-links" viewBox="0 0 1000 620" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                    <marker id="topology-arrow-request" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                        <path d="M0,0 L8,4 L0,8 Z" fill="#df4c58"></path>
                    </marker>
                    <marker id="topology-arrow-response" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto-start-reverse">
                        <path d="M0,0 L8,4 L0,8 Z" fill="#23a55a"></path>
                    </marker>
                </defs>
                ${controlLinks.join('')}
                ${links.join('')}
            </svg>
            ${topologyNode(caller, 'caller', runtimeCallerPoint(), 'External Caller', 'Outside mesh')}
            ${planner
                ? topologyNode(planner, 'planner', runtimePlannerPoint(), agentDisplayName(planner), 'Orchestrator')
                : topologyPlaceholder(runtimePlannerPoint(), 'Planner / Orchestrator', 'Waiting for registration')}
            ${workers.map((worker, index) => topologyNode(worker, 'worker', workerPoints[index], agentDisplayName(worker), capabilitySummary(worker))).join('')}
            ${stagedWorkflow ? runtimeStageLabel({ x: 25, y: 39 }, '01 · ORCHESTRATE') : ''}
            ${stagedWorkflow ? runtimeStageLabel({ x: 52, y: 22 }, '02 · WRITE') : ''}
            ${stagedWorkflow ? runtimeStageLabel({ x: 68, y: 39 }, '03 · REVIEW') : ''}
            ${stagedWorkflow ? runtimeStageLabel({ x: 84, y: 39 }, '04 · COMPILE') : ''}
            ${incidentWorkflow ? runtimeStageLabel({ x: 39, y: 27 }, '01 · TRIAGE') : ''}
            ${incidentWorkflow ? runtimeStageLabel({ x: 65, y: 27 }, '02 · INVESTIGATE') : ''}
            ${incidentWorkflow ? runtimeStageLabel({ x: 91, y: 27 }, '03 · SYNTHESIZE') : ''}
            </div>
            ${topologyZoomControls()}
            <div class="flow-guide"><span class="flow-guide-arrow">→</span> Sidecar-to-sidecar data path <span class="flow-guide-separator">·</span> capability-selected destination</div>
            <div class="flow-telemetry-hud" hidden></div>
        </div>
    `;
    bindFlowInteractions(root);
    applyTopologySelection(root);
}

function flowParticipants() {
    const all = Array.from(agents.values()).sort((a, b) => a.id.localeCompare(b.id));
    const external = all.filter(isExternalCaller);
    const registered = all
        .filter((a) => !isExternalCaller(a))
        .filter((a) => activeNamespace === 'all' || normalizedNamespace(a) === activeNamespace);
    const orchestrators = registered.filter(isOrchestrator);
    return {
        caller: external[0] || { id: 'external-client', health: 'unknown', capabilities: [] },
        planner: orchestrators[0],
        workers: registered.filter((a) => !isOrchestrator(a)),
    };
}

function isExternalCaller(agent) {
    return (!agent.capabilities || agent.capabilities.length === 0) && (agent.health || 'unknown') === 'unknown';
}

function isOrchestrator(agent) {
    const text = `${agent.id} ${(agent.capabilities || []).join(' ')}`.toLowerCase();
    return /(planner|orchestrator|coordinator|coordinate|workflow|kit|plan)/.test(text);
}

function runtimeCallerPoint() { return { x: 8, y: 57 }; }

function runtimePlannerPoint() { return { x: 25, y: 57 }; }

function runtimeWorkerPoints(workers, planner) {
    if (planner && hasStagedWorkflow(workers)) {
        const points = new Map();
        const writers = workers.filter((agent) => agentStage(agent) === 'writer');
        const critics = workers.filter((agent) => agentStage(agent) === 'critic');
        const compilers = workers.filter((agent) => agentStage(agent) === 'compiler');
        const others = workers.filter((agent) => agentStage(agent) === 'other');

        placeStage(points, writers, 52, 34, 80);
        placeStage(points, critics, 68, 57, 57);
        placeStage(points, compilers, 84, 57, 57);
        others.forEach((agent, index) => points.set(agent.id, { x: 68 + (index % 2) * 18, y: 80 + Math.floor(index / 2) * 12 }));
        return workers.map((agent) => points.get(agent.id));
    }

    if (planner && isIncidentWorkflow(planner, workers)) {
        return runtimeIncidentWorkerPoints(workers);
    }

    if (planner) {
        return workers.map((_, index) => runtimeGridPoint(index, workers.length, 42, 91));
    }

    return workers.map((_, index) => runtimeGridPoint(index, workers.length, 22, 84));
}

function hasStagedWorkflow(workers) {
    return workers.length > 0 && workers.every((agent) => agentStage(agent) !== 'other');
}

function isIncidentWorkflow(planner, workers) {
    const participants = [planner, ...workers];
    return participants.some((agent) => (agent.capabilities || []).includes('coordinate-incident'));
}

function runtimeIncidentWorkerPoints(workers) {
    const points = new Map();
    const triage = workers.filter((agent) => workflowStageRank(agent) === 10);
    const investigations = workers.filter((agent) => workflowStageRank(agent) === 20);
    const synthesis = workers.filter((agent) => (workflowStageRank(agent) || 0) >= 30);
    const unclassified = workers.filter((agent) => workflowStageRank(agent) === null);

    placeStage(points, triage, 39, 47, 67);
    [...investigations, ...unclassified].forEach((agent, index, group) => {
        points.set(agent.id, runtimeGridPoint(index, group.length, 52, 78));
    });
    placeStage(points, synthesis, 91, 37, 77);
    return workers.map((agent) => points.get(agent.id));
}

function runtimeWorkflowLinks(workers, workerPoints, plannerID) {
    const pointsByID = new Map(workers.map((worker, index) => [worker.id, workerPoints[index]]));
    const staged = hasStagedWorkflow(workers);
    const incident = isIncidentWorkflow(agents.get(plannerID) || { id: plannerID, capabilities: [] }, workers);
    // A route in this view means an invocation, not a workflow dependency.
    // Workers never call each other in the interview-guide workflow: the
    // planner invokes writers, the critic, and the compiler itself. Drawing
    // stage-to-stage arrows here falsely represented the critic as calling
    // the compiler and made idle routes indistinguishable from real traffic.
    return workers.map((worker, index) => {
        const stage = agentStage(worker);
        return topologyLink(
            runtimePlannerPoint(),
            pointsByID.get(worker.id),
            plannerID,
            worker.id,
            incident ? 'incident' : staged ? (stage === 'writer' ? `writer-${index}` : stage) : 'direct',
        );
    });
}

function placeStage(points, agentsInStage, x, minY, maxY) {
    const count = agentsInStage.length;
    agentsInStage.forEach((agent, index) => {
        const y = count === 1 ? (minY + maxY) / 2 : minY + ((maxY - minY) * index) / (count - 1);
        points.set(agent.id, { x, y });
    });
}

function runtimeGridPoint(index, total, minX, maxX) {
    // The runtime cards are roughly 90px tall in a 584px canvas. Keeping at
    // most three rows leaves enough vertical room between card centers. The
    // old three-column cap produced five tightly packed rows for 13 agents,
    // causing the cards to overlap almost completely.
    const maxRows = 3;
    const columns = Math.max(1, Math.ceil(total / maxRows));
    const rows = Math.ceil(total / columns);
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = columns === 1 ? (minX + maxX) / 2 : minX + ((maxX - minX) * column) / (columns - 1);
    const y = rows === 1 ? 57 : 37 + (40 * row) / (rows - 1);
    return { x, y };
}

function topologyLink(from, to, sourceID, destinationID, route = 'direct') {
    const active = currentActiveEdges();
    const request = active.some((edge) => edge.phase === 'request' && edge.source === sourceID && edge.dest === destinationID);
    const response = active.some((edge) => edge.phase === 'response' && edge.source === destinationID && edge.dest === sourceID);
    const failed = active.some((edge) => edge.phase === 'failed' && edge.source === destinationID && edge.dest === sourceID);
    const forwardPath = topologyPath(from, to, route);
    const state = failed ? 'failed' : response ? 'response' : request ? 'request' : '';
    return `<path class="topology-link runtime-link ${state ? `is-active is-${state}` : ''}" data-source="${escapeHTML(sourceID)}" data-destination="${escapeHTML(destinationID)}" d="${forwardPath}" role="button" tabindex="0" aria-label="Inspect route from ${escapeHTML(agentDisplayName(sourceID))} to ${escapeHTML(agentDisplayName(destinationID))}" ${topologyMarkerAttributes(state)}></path>`;
}

function topologyMarkerAttributes(state) {
    if (state === 'response') return 'marker-start="url(#topology-arrow-response)"';
    if (state === 'request' || state === 'failed') return `marker-end="url(#topology-arrow-request)"`;
    return '';
}

function topologyPath(start, end, route = 'direct') {
    const startX = start.x * 10;
    const startY = start.y * 6.2;
    const endX = end.x * 10;
    const endY = end.y * 6.2;
    const canvas = typeof document === 'undefined' ? null : document.getElementById('request-flow');
    const canvasWidth = canvas?.clientWidth || 1000;
    const canvasHeight = canvas?.clientHeight || 584;
    // Convert the fixed-size card edges from CSS pixels into the SVG viewBox.
    // A hard-coded SVG trim made short routes reverse direction as the canvas resized.
    const trimX = 60 * 1000 / canvasWidth;
    const trimY = 48 * 620 / canvasHeight;
    if (route === 'critic' || route === 'compiler') {
        const laneY = route === 'critic' ? 505 : 545;
        return `M ${startX} ${startY + trimY} V ${laneY} H ${endX} V ${endY + trimY}`;
    }

    const originX = startX + trimX;
    const finishX = endX - trimX;
    if (route === 'incident' && end.x - start.x >= 18) {
        const busX = originX + 14;
        const branchX = finishX - 14;
        const laneY = end.y > start.y + 5 ? 550 : 150;
        return `M ${originX} ${startY} H ${busX} V ${laneY} H ${branchX} V ${endY} H ${finishX}`;
    }
    if (Math.abs(endY - startY) < 2) return `M ${originX} ${startY} H ${finishX}`;

    const elbowX = (originX + finishX) / 2;
    return `M ${originX} ${startY} H ${elbowX} V ${endY} H ${finishX}`;
}

function topologyNode(agent, role, point, title, subtitle) {
    const active = currentActiveEdges().some((edge) => edge.source === agent.id || edge.dest === agent.id);
    const health = agent.health || 'unknown';
    const glyph = role === 'caller' ? '◎' : role === 'planner' ? '☷' : agentGlyph(agent);
    const tone = agentTone(agent, role);
    const status = `<span class="topology-status ${escapeHTML(health)}" title="${escapeHTML(health)}"></span>`;
    const identity = `<div class="topology-identity"><strong>${escapeHTML(title)}</strong><span>${escapeHTML(subtitle)}</span></div>`;
    const runtime = role === 'caller'
        ? `<div class="topology-runtime-card topology-client-card">
                <div class="topology-runtime-kicker">CLIENT ${status}</div>
                <div class="topology-agent-row"><span class="topology-glyph">${glyph}</span>${identity}</div>
           </div>`
        : `<div class="topology-runtime-card">
                <div class="topology-runtime-kicker">AGENT ${status}</div>
                <div class="topology-agent-row"><span class="topology-glyph">${glyph}</span>${identity}</div>
                <div class="topology-sidecar"><i></i><span>MESH SIDECAR</span><b>${escapeHTML(health)}</b></div>
           </div>`;
    return `
        <div class="topology-node topology-${role} topology-tone-${tone} topology-${escapeHTML(health)} ${active ? 'is-active' : ''}" data-agent-id="${escapeHTML(agent.id)}" role="button" tabindex="0" aria-label="Inspect ${escapeHTML(title)}" style="--node-x:${point.x}%; --node-y:${point.y}%;">
            ${runtime}
        </div>
    `;
}

function topologyPlaceholder(point, title, subtitle) {
    return `
        <div class="topology-node topology-placeholder" style="--node-x:${point.x}%; --node-y:${point.y}%;">
            <div class="topology-runtime-card">
                <div class="topology-runtime-kicker">AGENT <span class="topology-status unknown"></span></div>
                <div class="topology-agent-row"><span class="topology-glyph">?</span><div class="topology-identity"><strong>${escapeHTML(title)}</strong><span>${escapeHTML(subtitle)}</span></div></div>
                <div class="topology-sidecar"><i></i><span>MESH SIDECAR</span><b>waiting</b></div>
            </div>
        </div>
    `;
}

function capabilitySummary(agent) {
    const capabilities = agent.capabilities || [];
    return capabilities.length ? capabilities.join(' · ') : 'No capability advertised';
}

function agentDisplayName(agentOrID) {
    const id = typeof agentOrID === 'string' ? agentOrID : agentOrID.id;
    const demoNames = {
        'planner-1': 'Planner',
        'writer-1': 'Writer A',
        'writer-2': 'Writer B',
        'writer-3': 'Writer C',
        'critic-1': 'Critic',
        'compiler-1': 'Compiler',
    };
    if (demoNames[id]) return demoNames[id];
    return id.split(/[-_]/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(' ');
}

function agentStage(agent) {
    const text = `${agent.id} ${(agent.capabilities || []).join(' ')}`.toLowerCase();
    if (/write|question|summar/.test(text)) return 'writer';
    if (/critic|critique|review/.test(text)) return 'critic';
    if (/compile|report|document/.test(text)) return 'compiler';
    return 'other';
}

function agentRole(agent) {
    if (isOrchestrator(agent)) return 'Orchestrator';
    const stage = agentStage(agent);
    if (stage === 'writer') return 'Writer';
    if (stage === 'critic') return 'Reviewer';
    if (stage === 'compiler') return 'Compiler';
    return 'Worker';
}

function workflowStageRank(agent) {
    const text = `${agent.id} ${(agent.capabilities || []).join(' ')}`.toLowerCase();
    if (/triage-alert|triage/.test(text)) return 10;
    if (/investigate-|enrich-indicators|threat-intel/.test(text)) return 20;
    if (/assess-blast-radius|blast-radius/.test(text)) return 30;
    if (/recommend-containment|containment/.test(text)) return 40;
    if (/generate-incident-report|evidence-report/.test(text)) return 50;
    if (/write|question|summar/.test(text)) return 10;
    if (/critic|critique|review/.test(text)) return 20;
    if (/compile|report|document/.test(text)) return 30;
    return null;
}

function clearCompletedEarlierStages(destinationID) {
    const destinationRank = workflowStageRank(agents.get(destinationID) || { id: destinationID, capabilities: [] });
    if (destinationRank === null) return;
    for (const [key, edge] of activeEdges) {
        const destinationEdgeRank = workflowStageRank(agents.get(edge.dest) || { id: edge.dest, capabilities: [] });
        const sourceEdgeRank = workflowStageRank(agents.get(edge.source) || { id: edge.source, capabilities: [] });
        const edgeRank = destinationEdgeRank ?? sourceEdgeRank;
        if (edgeRank !== null && edgeRank < destinationRank) activeEdges.delete(key);
    }
}

function meshControlStrip() {
    return `<div class="mesh-control-strip" aria-label="Control plane">
        <span class="mesh-control-title">Control Plane</span>
        <span>Registry</span><span>Capability Index</span><span>Health Store</span><span>Routing Policy</span>
    </div>`;
}

function meshBoundary(planner, workers) {
    const registered = workers.length + (planner ? 1 : 0);
    const health = Array.from(agents.values()).filter((agent) => !isExternalCaller(agent) && (agent.health || 'unknown') === 'healthy').length;
    return `<div class="mesh-boundary" aria-label="Agent Mesh data plane">
        <div class="mesh-boundary-title">Agent Mesh</div>
        <div class="mesh-boundary-meta">Sidecar data plane · ${health}/${registered} agents healthy</div>
    </div>`;
}

function controlPlaneLink() {
    // One management-plane handoff is clearer than decorative cables to every agent.
    return `<path class="control-plane-link" d="M 500 54 V 118"></path><circle class="control-plane-terminal" cx="500" cy="118" r="3"></circle>`;
}

function runtimeStageLabel(point, label) {
    return `<div class="runtime-stage-label" style="--stage-x:${point.x}%; --stage-y:${point.y}%;">${escapeHTML(label)}</div>`;
}

function topologyZoomControls() {
    const percent = Math.round(topologyZoom * 100);
    return `<div class="topology-zoom-controls" aria-label="Topology zoom controls">
        <button type="button" data-zoom="out" aria-label="Zoom out" ${topologyZoom <= topologyZoomMin ? 'disabled' : ''}>−</button>
        <button type="button" class="topology-zoom-value" data-zoom="reset" aria-label="Reset zoom to 100 percent">${percent}%</button>
        <button type="button" data-zoom="in" aria-label="Zoom in" ${topologyZoom >= topologyZoomMax ? 'disabled' : ''}>+</button>
    </div>`;
}

function setTopologyZoom(root, nextZoom) {
    topologyZoom = Math.min(topologyZoomMax, Math.max(topologyZoomMin, Math.round(nextZoom * 10) / 10));
    const scene = root.querySelector('.topology-scene');
    if (scene) scene.style.setProperty('--topology-zoom', topologyZoom);
    const controls = root.querySelector('.topology-zoom-controls');
    if (controls) controls.outerHTML = topologyZoomControls();
    bindTopologyZoomControls(root);
}

function bindTopologyZoomControls(root) {
    root.querySelectorAll('.topology-zoom-controls button').forEach((button) => {
        button.addEventListener('click', () => {
            if (button.dataset.zoom === 'in') setTopologyZoom(root, topologyZoom + topologyZoomStep);
            if (button.dataset.zoom === 'out') setTopologyZoom(root, topologyZoom - topologyZoomStep);
            if (button.dataset.zoom === 'reset') setTopologyZoom(root, 1);
        });
    });
}

function bindFlowInteractions(root) {
    bindTopologyZoomControls(root);
    const hud = root.querySelector('.flow-telemetry-hud');
    const clear = () => {
        root.classList.remove('isolation-active');
        root.querySelectorAll('.is-related').forEach((element) => element.classList.remove('is-related'));
        if (hud) hud.hidden = true;
    };
    root.querySelectorAll('.topology-link').forEach((link) => {
        link.addEventListener('mouseenter', (event) => {
            const source = link.dataset.source;
            const destination = link.dataset.destination;
            root.classList.add('isolation-active');
            root.querySelectorAll(`.topology-node[data-agent-id="${CSS.escape(source)}"], .topology-node[data-agent-id="${CSS.escape(destination)}"]`).forEach((node) => node.classList.add('is-related'));
            root.querySelectorAll('.topology-link').forEach((edge) => {
                if (edge.dataset.source === source || edge.dataset.destination === source || edge.dataset.source === destination || edge.dataset.destination === destination) edge.classList.add('is-related');
            });
            root.querySelector('.mesh-control-strip')?.classList.add('is-related');
            showFlowTelemetry(hud, root, event, source, destination);
        });
        link.addEventListener('mouseleave', clear);
        link.addEventListener('click', (event) => {
            event.stopPropagation();
            selectedTopology = { type: 'route', source: link.dataset.source, destination: link.dataset.destination };
            applyTopologySelection(root);
            renderRouteInspector(link.dataset.source, link.dataset.destination);
        });
        link.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                link.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            }
        });
    });
    root.querySelectorAll('.topology-node[data-agent-id]').forEach((node) => {
        const select = () => {
            selectedTopology = { type: 'agent', id: node.dataset.agentId };
            applyTopologySelection(root);
            renderAgentInspector(node.dataset.agentId);
        };
        node.addEventListener('click', select);
        node.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                select();
            }
        });
    });
}

function applyTopologySelection(root) {
    root.querySelectorAll('.is-selected').forEach((element) => element.classList.remove('is-selected'));
    if (!selectedTopology) return;
    if (selectedTopology.type === 'agent') {
        const node = root.querySelector(`.topology-node[data-agent-id="${CSS.escape(selectedTopology.id)}"]`);
        if (node) node.classList.add('is-selected');
    } else {
        const route = root.querySelector(`.topology-link[data-source="${CSS.escape(selectedTopology.source)}"][data-destination="${CSS.escape(selectedTopology.destination)}"]`);
        if (route) route.classList.add('is-selected');
    }
}

function renderAgentInspector(agentID) {
    const inspector = document.getElementById('mesh-inspector');
    if (!inspector) return;
    const agent = agents.get(agentID) || { id: agentID, capabilities: [], health: 'unknown' };
    const external = isExternalCaller(agent);
    const rawHealth = agent.health || 'unknown';
    const health = rawHealth === 'unhealthy' ? 'unavailable' : rawHealth;
    const capabilities = (agent.capabilities || []).length
        ? agent.capabilities.map((capability) => `<span class="cap-pill">${escapeHTML(capability)}</span>`).join('')
        : '<span class="cap-pill">None advertised</span>';
    inspector.innerHTML = `<div class="inspector-detail">
        <div>
            <span class="section-label">${external ? 'External client' : 'Agent details'}</span>
            <div class="inspector-title-row"><div><h3>${escapeHTML(agentDisplayName(agent))}</h3><code>${escapeHTML(agent.id)}</code></div><span class="health-label ${escapeHTML(health)}"><i></i>${escapeHTML(health)}</span></div>
        </div>
        <dl class="inspector-grid">
            <div class="inspector-row"><dt>Role</dt><dd>${external ? 'Caller outside mesh' : escapeHTML(agentRole(agent))}</dd></div>
            <div class="inspector-row"><dt>Namespace</dt><dd>${external ? 'Outside mesh' : escapeHTML(normalizedNamespace(agent))}</dd></div>
            <div class="inspector-row"><dt>Capabilities</dt><dd><div class="inspector-capabilities">${capabilities}</div></dd></div>
            <div class="inspector-row"><dt>Endpoint</dt><dd>${escapeHTML(agent.endpoint || 'Not reported')}</dd></div>
            <div class="inspector-row"><dt>Sidecar</dt><dd>${external ? 'Not applicable' : health === 'unknown' ? 'Lease not observed' : 'Lease active · heartbeat ' + formatRelative(agent.lastSeen)}</dd></div>
        </dl>
    </div>`;
}

function renderRouteInspector(sourceID, destinationID) {
    const inspector = document.getElementById('mesh-inspector');
    if (!inspector) return;
    const target = agents.get(destinationID);
    const active = currentActiveEdges().find((edge) => edge.source === sourceID && edge.dest === destinationID)
        || currentActiveEdges().find((edge) => edge.source === destinationID && edge.dest === sourceID);
    const phase = active?.phase || 'idle';
    const statusClass = phase === 'failed' ? 'failed' : phase === 'request' || phase === 'response' ? 'working' : 'unknown';
    inspector.innerHTML = `<div class="inspector-detail">
        <div><span class="section-label">Route details</span><div class="inspector-title-row"><div><h3>Sidecar invocation</h3><code>capability-selected route</code></div><span class="status-label ${statusClass}"><i></i>${escapeHTML(phase)}</span></div></div>
        <div><div class="route-direction"><span>${escapeHTML(agentDisplayName(sourceID))}</span><i>→</i><span>${escapeHTML(agentDisplayName(destinationID))}</span></div>
        <dl class="inspector-grid">
            <div class="inspector-row"><dt>Capability</dt><dd>${escapeHTML(target ? capabilitySummary(target) : 'Unknown')}</dd></div>
            <div class="inspector-row"><dt>Selection</dt><dd>Capability + health policy</dd></div>
            <div class="inspector-row"><dt>Transport</dt><dd>Sidecar mediated</dd></div>
            <div class="inspector-row"><dt>Lifecycle</dt><dd>${phase === 'idle' ? 'Route available; no request in flight' : escapeHTML(phase)}</dd></div>
        </dl><p class="inspector-note">The caller requests a capability. The control plane selects a healthy target, and the caller's sidecar sends the invocation directly to the target sidecar.</p></div>
    </div>`;
}

function showFlowTelemetry(hud, root, event, source, destination) {
    if (!hud) return;
    const target = agents.get(destination);
    const active = currentActiveEdges().find((edge) => edge.source === source && edge.dest === destination)
        || currentActiveEdges().find((edge) => edge.source === destination && edge.dest === source);
    const phase = active?.phase === 'response' ? 'Response returning' : active?.phase === 'failed' ? 'Invocation failed' : active?.phase === 'request' ? 'Request in flight' : 'Dormant route';
    const rect = root.getBoundingClientRect();
    const left = Math.min(root.clientWidth - 250, Math.max(12, event.clientX - rect.left + 16));
    const top = Math.min(root.clientHeight - 150, Math.max(12, event.clientY - rect.top + 16));
    hud.style.left = `${left}px`;
    hud.style.top = `${top}px`;
    hud.innerHTML = `<strong>Sidecar-mediated invocation</strong>
        <span>${escapeHTML(agentDisplayName(source))} → ${escapeHTML(agentDisplayName(destination))}</span>
        <dl><div><dt>Capability</dt><dd>${escapeHTML(target ? capabilitySummary(target) : 'Unknown')}</dd></div>
        <div><dt>Lifecycle</dt><dd>${escapeHTML(phase)}</dd></div>
        <div><dt>Transport</dt><dd>Reported per invocation</dd></div>
        <div><dt>Latency</dt><dd>Unavailable</dd></div></dl>`;
    hud.hidden = false;
}

function updateTopologyActivity() {
    const root = document.getElementById('request-flow');
    if (!root) return;
    const active = currentActiveEdges();
    root.querySelectorAll('.topology-link').forEach((link) => {
        const source = link.dataset.source;
        const destination = link.dataset.destination;
        const request = active.some((edge) => edge.phase === 'request' && edge.source === source && edge.dest === destination);
        const response = active.some((edge) => edge.phase === 'response' && edge.source === destination && edge.dest === source);
        const failed = active.some((edge) => edge.phase === 'failed' && edge.source === destination && edge.dest === source);
        const state = failed ? 'failed' : response ? 'response' : request ? 'request' : '';
        link.classList.toggle('is-active', Boolean(state));
        link.classList.toggle('is-request', state === 'request');
        link.classList.toggle('is-response', state === 'response');
        link.classList.toggle('is-failed', state === 'failed');
        link.removeAttribute('marker-start');
        link.removeAttribute('marker-end');
        if (state === 'response') {
            link.setAttribute('marker-start', 'url(#topology-arrow-response)');
        } else if (state) {
            link.setAttribute('marker-end', 'url(#topology-arrow-request)');
        }
    });
    root.querySelectorAll('.topology-node[data-agent-id]').forEach((node) => {
        const agentID = node.dataset.agentId;
        node.classList.toggle('is-active', active.some((edge) => edge.source === agentID || edge.dest === agentID));
        node.classList.toggle('is-failed', active.some((edge) => edge.phase === 'failed' && edge.source === agentID));
    });
}

function agentGlyph(agent) {
    const text = `${agent.id} ${(agent.capabilities || []).join(' ')}`.toLowerCase();
    if (/critic|critique|review/.test(text)) return '★';
    if (/compile|report|doc/.test(text)) return '▤';
    if (/write|question|summar/.test(text)) return '✎';
    if (/search|research/.test(text)) return '⌕';
    return '◆';
}

function agentTone(agent, role) {
    if (role === 'caller') return 'green';
    if (role === 'planner') return 'blue';
    const text = `${agent.id} ${(agent.capabilities || []).join(' ')}`.toLowerCase();
    if (/critic|critique|review/.test(text)) return 'orange';
    if (/compile|report|doc/.test(text)) return 'teal';
    if (/search|research/.test(text)) return 'cyan';
    if (/write|question|summar/.test(text)) return 'violet';
    return 'blue';
}

function updateEmptyState() {
    const empty = document.getElementById('empty-state');
    if (!empty) return;
    const hasRegistered = visibleRegisteredAgents().length > 0;
    empty.classList.toggle('hidden', hasRegistered);
    if (!hasRegistered) {
        setText('empty-title', meshSynced ? 'No agents in this namespace' : 'Syncing agent inventory');
        setText('empty-description', meshSynced ? 'Choose another namespace or start a sidecar.' : 'Waiting for the first sidecar heartbeat.');
    }
}

function updateDashboardMetrics() {
    const registered = visibleRegisteredAgents();
    const capabilities = new Set();
    for (const a of registered) {
        for (const c of a.capabilities || []) capabilities.add(c);
    }
    const healthy = registered.filter((agent) => (agent.health || 'unknown') === 'healthy').length;
    setText('metric-agents', String(registered.length));
    setText('metric-capabilities', String(capabilities.size));
    setText('metric-health', `${healthy} / ${registered.length}`);
    setText('metric-events', String(visibleEvents.length));
    setText('metric-agent-note', registered.length ? `${registered.length} sidecar lease${registered.length === 1 ? '' : 's'} observed` : 'Waiting for inventory');
    setText('metric-health-note', registered.length ? `${healthy === registered.length ? 'All agents available' : `${registered.length - healthy} need attention`}` : 'No agents observed');
    setText('nav-agent-count', String(registered.length));
}

function setConnectionState(state, label, detail) {
    const status = document.getElementById('connection-status');
    if (!status) return;
    status.classList.remove('is-live', 'is-offline', 'is-connecting');
    status.classList.add(`is-${state}`);
    const labelNode = status.querySelector('strong');
    if (labelNode) labelNode.textContent = label;
    setText('connection-detail', detail);
}

function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
}

// ===================== Backend event stream =====================

let visibleEvents = [];
let streamPaused = false;
let visibleInvocations = [];

async function fetchInvocations() {
    setText('invocations-count', 'Loading');
    try {
        const res = await fetch('/api/invocations?limit=100', { cache: 'no-store' });
        if (!res.ok) throw new Error(`invocations request failed: ${res.status}`);
        const body = await res.json();
        visibleInvocations = Array.isArray(body.invocations) ? body.invocations : [];
        renderInvocationsPage();
    } catch (err) {
        console.error(err);
        renderInvocationsError();
    }
}

function renderInvocationsPage() {
    const tbody = document.getElementById('invocations-page-body');
    const empty = document.getElementById('invocations-page-empty');
    if (!tbody) return;
    tbody.innerHTML = visibleInvocations.map((invocation) => {
        const latency = invocation.latency_ms == null ? '—' : `${invocation.latency_ms}ms`;
        return `<tr>
            <td class="es-time">${formatClock(new Date(invocation.started_at))}</td>
            <td class="es-node">${escapeHTML(invocation.caller || '—')}</td>
            <td>${escapeHTML(invocation.capability || '—')}</td>
            <td class="es-node">${escapeHTML(invocation.callee || '—')}</td>
            <td class="es-method">${escapeHTML(invocation.method || '—')}</td>
            <td>${invocationStatus(invocation.status)}</td>
            <td class="${Number(invocation.latency_ms || 0) > 100 ? 'es-lat-slow' : 'es-lat'}">${latency}</td>
        </tr>`;
    }).join('');
    if (empty) empty.classList.toggle('active', visibleInvocations.length === 0);
    if (empty && visibleInvocations.length === 0) empty.innerHTML = '<strong>No invocations recorded</strong><small>Calls will appear after a capability is invoked.</small>';
    setText('invocations-count', `${visibleInvocations.length} latest`);
}

function renderInvocationsError() {
    const tbody = document.getElementById('invocations-page-body');
    const empty = document.getElementById('invocations-page-empty');
    if (!tbody) return;
    tbody.innerHTML = `<tr><td colspan="7" class="es-fail">Invocations unavailable</td></tr>`;
    if (empty) empty.classList.remove('active');
    setText('invocations-count', 'Unavailable');
}

function invocationStatus(status) {
    return eventStatus({ status });
}

async function fetchEvents() {
    setText('events-count', 'Loading');
    try {
        const res = await fetch('/api/events?limit=100', { cache: 'no-store' });
        if (!res.ok) throw new Error(`events request failed: ${res.status}`);
        const body = await res.json();
        visibleEvents = Array.isArray(body.events) ? body.events : [];
        renderEventStream();
        updateDashboardMetrics();
    } catch (err) {
        console.error(err);
        renderEventError();
    }
}

function addLiveEvent(event) {
    if (event.type === 'agent_heartbeat') return;
    visibleEvents = [event, ...visibleEvents.filter((e) => e.id !== event.id)].slice(0, 500);
    if ((event.type === 'invoke_started' || event.type === 'invoke_completed') && window.location.hash === '#invocations') {
        fetchInvocations();
    }
    updateDashboardMetrics();
    if (!streamPaused) renderEventStream();
}

function renderEventStream() {
    const tbody = document.getElementById('es-rows');
    const empty = document.getElementById('es-empty');
    if (!tbody) return;
    const rows = visibleEvents.slice(0, 100);
    tbody.innerHTML = rows.map((event) => {
        const status = eventStatus(event);
        const latency = Number(event.latency_ms || 0);
        const latClass = latency > 100 ? 'es-lat-slow' : 'es-lat';
        const latencyCell = event.latency_ms == null ? '—' : `${latency}ms`;
        return `<tr>
            <td class="es-time">${formatClock(eventTime(event))}</td>
            <td><span class="event-type">${escapeHTML(event.type || '—')}</span></td>
            <td class="es-node">${escapeHTML(event.source || '—')}</td>
            <td class="es-node">${escapeHTML(event.destination || event.agent_id || '—')}</td>
            <td>${escapeHTML(event.capability || '—')}</td>
            <td>${status}</td>
            <td class="${latClass}">${latencyCell}</td>
        </tr>`;
    }).join('');
    if (empty) empty.classList.toggle('active', rows.length === 0);
    if (empty && rows.length === 0) empty.innerHTML = '<strong>No events recorded</strong><small>Control-plane lifecycle events will appear here.</small>';
    setText('events-count', `${rows.length} latest`);
}

function renderEventError() {
    const tbody = document.getElementById('es-rows');
    const empty = document.getElementById('es-empty');
    if (!tbody) return;
    tbody.innerHTML = `<tr><td colspan="7" class="es-fail">Events unavailable</td></tr>`;
    if (empty) empty.classList.remove('active');
    setText('events-count', 'Unavailable');
}

function eventTime(event) {
    return new Date(event.occurred_at || event.timestamp || Date.now());
}

function eventStatus(event) {
    const status = event.status || '—';
    const known = ['ok', 'healthy', 'registered', 'completed', 'failed', 'unhealthy', 'pending', 'working', 'submitted'];
    if (!known.includes(status)) return escapeHTML(status);
    const display = status === 'unhealthy' ? 'unavailable' : status;
    return `<span class="status-label ${escapeHTML(status)}"><i></i>${escapeHTML(display)}</span>`;
}

function formatClock(d) {
    const p = (n, l = 2) => String(n).padStart(l, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function exportEvents() {
    const header = ['id', 'occurred_at', 'type', 'source', 'destination', 'agent_id', 'capability', 'method', 'state', 'status', 'latency_ms', 'payload_bytes'];
    const lines = [header.join(',')];
    for (const event of visibleEvents) {
        lines.push([
            event.id || '',
            eventTime(event).toISOString(),
            event.type || '',
            event.source || '',
            event.destination || '',
            event.agent_id || '',
            event.capability || '',
            event.method || '',
            event.state || '',
            event.status || '',
            event.latency_ms ?? '',
            event.payload_bytes ?? '',
        ].map(csvCell).join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'agentmesh-events.csv';
    a.click();
    URL.revokeObjectURL(url);
}

function csvCell(value) {
    const s = String(value);
    if (!/[",\n]/.test(s)) return s;
    return `"${s.replace(/"/g, '""')}"`;
}

// Drag the handle at the top of the panel to resize it. The 3D viewport
// re-fits because scene.js listens for window resize.
function wireResize() {
    const handle = document.getElementById('es-resize');
    if (!handle) return;
    let dragging = false;

    const apply = (clientY) => {
        const footer = 64;
        let h = (window.innerHeight - footer) - clientY;
        h = Math.max(120, Math.min(h, Math.round(window.innerHeight * 0.7)));
        document.documentElement.style.setProperty('--es-height', `${h}px`);
        window.dispatchEvent(new Event('resize'));
    };

    handle.addEventListener('mousedown', (e) => {
        dragging = true;
        handle.classList.add('dragging');
        document.body.style.userSelect = 'none';
        e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
        if (dragging) apply(e.clientY);
    });
    window.addEventListener('mouseup', () => {
        if (!dragging) return;
        dragging = false;
        handle.classList.remove('dragging');
        document.body.style.userSelect = '';
    });
}

function wireStreamControls() {
    const pauseBtn = document.getElementById('es-pause');
    const exportBtn = document.getElementById('es-export');
    const refreshBtn = document.getElementById('es-refresh');
    const liveBadge = document.getElementById('es-live');
    if (pauseBtn) {
        pauseBtn.addEventListener('click', () => {
            streamPaused = !streamPaused;
            pauseBtn.textContent = streamPaused ? 'Resume' : 'Pause';
            if (liveBadge) {
                liveBadge.innerHTML = streamPaused ? '<i></i>Paused' : '<i></i>Live';
                liveBadge.classList.toggle('paused', streamPaused);
            }
            if (!streamPaused) renderEventStream();
        });
    }
    if (refreshBtn) refreshBtn.addEventListener('click', fetchEvents);
    if (exportBtn) exportBtn.addEventListener('click', exportEvents);
}

function wireHeaderControls() {
    const namespace = document.getElementById('namespace-filter');
    const refresh = document.getElementById('global-refresh');
    if (namespace) {
        namespace.addEventListener('change', () => {
            activeNamespace = namespace.value;
            selectedTopology = null;
            renderRequestFlow();
            renderAgentsPage();
            updateDashboardMetrics();
            updateEmptyState();
            resetInspector();
        });
    }
    if (refresh) {
        refresh.addEventListener('click', () => {
            fetchEvents();
            if (window.location.hash === '#invocations') fetchInvocations();
            renderAgentsPage();
            updateDashboardMetrics();
        });
    }
}

function resetInspector() {
    const inspector = document.getElementById('mesh-inspector');
    if (!inspector) return;
    inspector.innerHTML = `<div class="inspector-empty"><span class="section-label">Inspector</span><div class="inspector-empty-icon">↗</div><h3>Select an agent or route</h3><p>Inspect identity, capability, namespace, sidecar health, and routing behavior.</p><div class="inspector-help"><kbd>Click</kbd><span>to keep a selection</span></div></div>`;
}

function wireInvocationControls() {
    const refreshBtn = document.getElementById('invocations-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', fetchInvocations);
}

function detectedDemoRequestProfile() {
    const capabilities = new Set(Array.from(agents.values()).flatMap((agent) => agent.capabilities || []));
    if (capabilities.has('coordinate-incident')) {
        return {
            key: 'incident',
            capability: 'coordinate-incident',
            caller: 'soc-console',
            button: 'Run incident demo',
            title: 'Investigate incident',
            intro: 'Trigger the ransomware investigation through capability selection and watch the coordinator fan out across the mesh.',
            payload: {
                alert_id: 'INC-2026-0716-042',
                severity: 'critical',
                initial_host: 'fin-ws-042',
                user: 'alex.chen@corp.example',
                related_hosts: ['fin-ws-043', 'hr-ws-118', 'build-runner-07', 'ops-ws-221', 'legal-ws-014'],
                related_identities: ['svc-backup'],
                cloud_resources: ['prod-payments-api', 'finance-archive'],
                indicators: ['185.220.101.17', 'invoice-review.example', 'sha256:8f14e45fceea167a5a36dedd4bea2543'],
                signals: ['mass file rename', 'shadow copy deletion', 'impossible travel login', 'new access key'],
            },
        };
    }
    if (capabilities.has('interview-kit')) {
        return {
            key: 'interview',
            capability: 'interview-kit',
            caller: 'dashboard-demo',
            button: 'Run interview demo',
            title: 'Generate interview kit',
            intro: 'Trigger the interview workflow through capability selection and watch the planner coordinate each stage.',
            payload: { role: 'Senior Backend Engineer' },
        };
    }
    return null;
}

function syncDemoRequestDefaults() {
    const profile = detectedDemoRequestProfile();
    if (!profile || profile.key === demoDefaultsProfile) return;

    const openButton = document.getElementById('demo-invoke-open');
    const title = document.getElementById('demo-panel-title');
    const intro = document.getElementById('demo-dialog-intro');
    const capability = document.getElementById('demo-capability');
    const caller = document.getElementById('demo-caller');
    const payload = document.getElementById('demo-payload');
    if (!openButton || !title || !intro || !capability || !caller || !payload) return;

    openButton.innerHTML = `${escapeHTML(profile.button)} <span aria-hidden="true">→</span>`;
    title.textContent = profile.title;
    intro.textContent = profile.intro;
    capability.value = profile.capability;
    caller.value = profile.caller;
    payload.value = JSON.stringify(profile.payload, null, 2);
    demoDefaultsProfile = profile.key;
}

function wireDemoInvocation() {
    const panel = document.getElementById('demo-invoke-panel');
    const flowContent = panel?.closest('.flow-content');
    const inspector = document.getElementById('mesh-inspector');
    const openButton = document.getElementById('demo-invoke-open');
    const closeButton = document.getElementById('demo-invoke-close');
    const cancelButton = document.getElementById('demo-invoke-cancel');
    const form = document.getElementById('demo-invoke-form');
    const submitButton = document.getElementById('demo-invoke-submit');
    const capabilityInput = document.getElementById('demo-capability');
    const callerInput = document.getElementById('demo-caller');
    const payloadInput = document.getElementById('demo-payload');
    const status = document.getElementById('demo-form-status');
    const result = document.getElementById('demo-result');
    const resultState = document.getElementById('demo-result-state');
    const resultDuration = document.getElementById('demo-result-duration');
    const resultOutput = document.getElementById('demo-result-output');

    if (!panel || !flowContent || !openButton || !form) return;

    const close = () => {
        panel.hidden = true;
        inspector.hidden = false;
        flowContent.classList.remove('is-demo-open');
        openButton.classList.remove('is-active');
        openButton.setAttribute('aria-expanded', 'false');
    };
    const setStatus = (message, isError = false) => {
        status.textContent = message;
        status.classList.toggle('is-error', isError);
    };
    const showResult = (state, output, duration, isError = false) => {
        result.hidden = false;
        result.classList.toggle('is-success', !isError);
        result.classList.toggle('is-error', isError);
        resultState.textContent = state;
        resultDuration.textContent = Number.isFinite(duration) ? `${duration} ms` : '';
        resultOutput.textContent = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
    };

    openButton.addEventListener('click', () => {
        setStatus('');
        inspector.hidden = true;
        panel.hidden = false;
        flowContent.classList.add('is-demo-open');
        openButton.classList.add('is-active');
        openButton.setAttribute('aria-expanded', 'true');
        window.setTimeout(() => payloadInput.focus(), 0);
    });
    closeButton?.addEventListener('click', close);
    cancelButton?.addEventListener('click', close);
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !panel.hidden) close();
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();

        let payload;
        try {
            payload = JSON.parse(payloadInput.value);
        } catch (error) {
            setStatus(`Invalid JSON: ${error.message}`, true);
            payloadInput.focus();
            return;
        }

        const capability = capabilityInput.value.trim();
        const caller = callerInput.value.trim();
        if (!capability || !caller) {
            setStatus('Capability and caller identity are required.', true);
            return;
        }

        submitButton.disabled = true;
        submitButton.innerHTML = '<span class="button-spinner" aria-hidden="true"></span> Running request';
        setStatus('Selecting a healthy target and invoking over A2A…');
        result.hidden = true;

        try {
            const response = await fetch('/api/demo/invoke', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ capability, caller, payload }),
            });
            const body = await response.json().catch(() => ({ error: `Request failed with HTTP ${response.status}` }));
            if (!response.ok || !body.ok) {
                throw Object.assign(new Error(body.error || 'Invocation failed'), { duration: body.duration_ms });
            }
            showResult('Response received', body.result, body.duration_ms);
            setStatus(`Completed as ${body.caller}. The route is recorded in mesh activity.`);
        } catch (error) {
            showResult('Invocation failed', error.message, error.duration, true);
            setStatus('The request did not complete. Review the response and agent health.', true);
        } finally {
            submitButton.disabled = false;
            submitButton.innerHTML = 'Run request <span aria-hidden="true">→</span>';
        }
    });
}

// ===================== Lifecycle =====================

wireStreamControls();
wireInvocationControls();
wireResize();
wireHeaderControls();
wireSidebarCollapse();
wireNavigation();
wireDemoInvocation();
connect();
renderRequestFlow();
renderAgentsPage();
fetchEvents();

// Periodic UI tick: refresh relative times, health, and active routes.
setInterval(() => {
    renderSidebar();
    renderAgentsPage();
    renderTasks();
    updateDashboardMetrics();
    updateTopologyActivity();
}, 1000);
