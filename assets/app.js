/*! Copyright (c) 2026 Ikhwan Arief (ikhwan[at]eng.unand.ac.id). All rights reserved.
 * Licensed under the PolyForm Noncommercial License 1.0.0
 * (https://polyformproject.org/licenses/noncommercial/1.0.0). Commercial use requires prior
 * written permission from the copyright holder. See LICENSE and NOTICE. */
import { MODULES, SDGS, METRIC_KINDS, INSTITUTION, configureInstitution, languageName, csvCell, metricDrill, journalWindow, snapshotYearOf, withoutPeriod, workSdgs, citingShard, CITING_FIELDS } from './metrics.js';
import { renderImpactMetrics, renderJournalRecap, renderJournalHeader, renderAuthorHeader, renderJournalMetrics, renderJournalCitations, renderJournalTable, METRIC_TITLES, metricYear } from './journal-panel.js';
import { EXPORT_CONTROLS, SHOW_AUDIT_TAB, SHOW_REPOSITORIES_TAB, CONTENT_PROTECTION } from './config.js';
import { el, panel, bar, line, donut, stacked, scatter, heatmap, treemap, network, scienceMap, fundingFlow, dots, smallMultiples, countryBubbleMap, destroyCharts, downloadText, PALETTE, applyTheme } from './charts.js';
import { vosviewerFiles } from './sciencemap.js';
const $ = id => document.getElementById(id), nf = new Intl.NumberFormat('en-US'), df = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const num = n => n === null || n === undefined ? 'Not available' : nf.format(n);
const decimal = n => n === null || n === undefined ? 'Not available' : df.format(n);
const pct = n => n === null || n === undefined ? 'Not available' : decimal(n) + '%';
// Institution wording comes from manifest.institution (see setInstitution); nothing here names a specific institution.
const home = () => INSTITUTION.short_name;
const homeCountry = () => manifest?.institution?.country || INSTITUTION.country_code || 'the home country';
let scopeName = {}, descriptions = {};
function setInstitution() {
    configureInstitution(manifest.institution);
    const short = home(), name = INSTITUTION.name;
    scopeName = { all: `All works related to ${short}`, affiliated: `Works affiliated with ${short}`, funded: `Works funded by ${short}`, published: `Works published by ${short}` };
    descriptions = { overview: `Research output, impact and connections of ${name} at a glance.`,
        publications: 'Browse the scholarly works and find the publications behind every indicator.', authors: 'Author contribution profiles based on the affiliations observed on works.',
        citations: 'Citation distribution and research impact, with a population you can inspect.', collaboration: 'Connections with institutions, countries and sectors through co-authored works.',
        topics: 'Research fields, thematic concentration and shifts in focus over time.', sdgs: 'The research portfolio mapped to the Sustainable Development Goals.',
        oa: 'Open access status and the routes through which knowledge is distributed.', funding: `Funders and the research output they support at ${short}.`,
        journals: `Profiles of the sources mapped to ${short} as publisher.`, repositories: 'Availability of copies, document formats and metadata completeness.',
        audit: 'Data quality, coverage and the limits of interpretation, stated openly.' };
    // Optional colour theme (config "theme", checked at build): base colours become CSS variables; every tint derives from them.
    const theme = manifest.institution.theme || {}, root = document.documentElement.style;
    const vars = { primary: '--forest', accent: '--green', highlight: '--gold', paper: '--paper', ink: '--ink', muted: '--muted', border: '--border' };
    for (const [key, name] of Object.entries(vars)) if (theme[key]) root.setProperty(name, theme[key]);
    applyTheme(theme);
    if (theme.accent) for (const [i, name] of [[2, '--teal'], [3, '--blue'], [4, '--plum'], [5, '--sage']]) root.setProperty(name, PALETTE[i]);
    if (theme.primary) document.querySelector('meta[name="theme-color"]').setAttribute('content', theme.primary);
    for (const id of ['breadcrumb-name', 'footer-name']) $(id).textContent = name;
    // The sidebar shows the full institution name; long names get a smaller type size.
    $('brand-name').textContent = name;
    $('brand-name').classList.toggle('long', name.length > 12);
    const mark = $('brand-mark'), logo = manifest.institution.logo || {};
    mark.replaceChildren();
    if (logo.on_dark) mark.append(el('img', { src: logo.on_dark, alt: '', width: '96', height: '44' }));
    else { mark.classList.add('monogram'); mark.textContent = (short.match(/[A-Za-z0-9]/g) || ['?']).slice(0, 3).join('').toUpperCase(); }
    const icon = logo.on_light || logo.on_dark;
    if (icon) document.head.append(el('link', { rel: 'icon', href: icon }));
    const select = $('filter-scope');
    select.replaceChildren();
    for (const scope of ['all', 'affiliated', 'funded', 'published']) if (hasScope(scope))
        option(select, scope, { all: 'All', affiliated: 'Affiliated', funded: `Funded by ${short}`, published: `Published by ${short}` }[scope]);
}
let manifest, history = [], currentModule = 'overview', filter = {}, data, worker, requestID = 0, renderID = 0, tablePage = 0, tableSort = 'citations';
let topicGroup = '', topicSubfield = '';
let geographyPromise;
let journalDataset, journalDatasetPromise;
const pending = new Map(), overviewCache = new Map();
// Neutral tabs default to every related work on the full corpus; research-output tabs keep the institution's affiliation.
// Scopes exist only when the snapshot has them: no publisher role means no "published" scope or Journals tab, no funder role no "funded" scope.
const NEUTRAL_MODULES = new Set(['publications', 'oa', 'repositories']);
const hasScope = scope => Boolean(manifest?.files.overviews[scope]);
const moduleEnabled = id => (id !== 'audit' || SHOW_AUDIT_TAB) && (id !== 'repositories' || SHOW_REPOSITORIES_TAB) && (id !== 'journals' || hasScope('published'));
const defaultScope = module => NEUTRAL_MODULES.has(module) ? 'all' : module === 'journals' ? 'published' : module === 'funding' && hasScope('funded') ? 'funded' : 'affiliated';
const defaultCorpus = module => NEUTRAL_MODULES.has(module) ? 'all' : 'core';
const moduleDefaults = module => ({ ...manifest.default_filter, scope: defaultScope(module), corpus: defaultCorpus(module) });
const corpusName = corpus => corpus === 'core' ? 'Core corpus' : 'All corpus';
const icons = ['◈', '▤', '♙', '↗', '⌘', '▦', '◎', '◉', '◇', '▥', '▱', '◌'];
async function getJSON(url) { const response = await fetch(url); if (!response.ok)
    throw new Error('The snapshot is not available or could not be read.'); return response.json(); }
function note(message, error = false) { $('notice').replaceChildren(); if (message)
    $('notice').append(el('div', { class: 'notice' + (error ? ' error' : '') }, message)); }
function safeURL(value) { try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
}
catch {
    return null;
} }
function external(label, url) { const safe = safeURL(url); return safe ? el('a', { href: safe, target: '_blank', rel: 'noopener noreferrer' }, label) : el('span', {}, label); }
function setHash(module, next = filter) { const p = new URLSearchParams(); for (const [k, v] of Object.entries(next))
    if (v !== '' && v !== null && v !== undefined)
        p.set(k, v); const hash = module + (p.size ? '?' + p : '');
    if (location.hash.slice(1) !== hash) $('content').setAttribute('aria-busy', 'true');
    location.hash = hash; }
const journalPage = () => currentModule === 'journals' && Boolean(filter.journal);
const currentJournal = () => journalPage() ? journalDataset?.journals.find(j => j.id === filter.journal) : null;
// Author profile page (#authors?author=A…): every work in the snapshot that lists the author.
const authorPage = () => currentModule === 'authors' && Boolean(filter.author);
const openAuthor = (author, extra = {}) => setHash('authors', { author, ...extra });
// Drills stay inside a journal or author page; on the journals overview one of the institution's journals opens its own page.
function drill(patch) {
    if (journalPage()) return setHash('journals', { ...filter, ...patch });
    if (authorPage()) return setHash('authors', { ...filter, ...patch });
    if (currentModule === 'journals' && patch.source && journalDataset?.journals.some(j => j.id === patch.source)) {
        const { source, ...rest } = patch;
        return setHash('journals', { journal: source, ...rest });
    }
    setHash('publications', { ...filter, ...patch });
}
function readRoute() {
    const [route, query = ''] = location.hash.slice(1).split('?');
    currentModule = MODULES.some(([id]) => id === route) && moduleEnabled(route) ? route : 'overview';
    const allowed = new Set(['from', 'to', 'scope', 'corpus', 'type', 'language', 'license', 'version', 'locationType', 'local', 'field', 'topic', 'oa', 'author', 'partner', 'country', 'funder', 'award', 'source', 'sdg', 'design', 'bin', 'audit', 'metric', 'dateQuality', 'fwciQuality', 'q', 'journal', 'metricYear', 'metricKind', 'metricPart']);
    filter = moduleDefaults(currentModule);
    for (const [k, v] of new URLSearchParams(query))
        if (allowed.has(k))
            filter[k] = v;
    if (!hasScope(filter.scope))
        filter.scope = defaultScope(currentModule);
    if (!['core', 'all'].includes(filter.corpus))
        filter.corpus = defaultCorpus(currentModule);
    if (!filter.to || Number(filter.to) > Number(manifest.default_filter.to))
        filter.to = manifest.default_filter.to;
    // A journal page has one fixed population: works published by that journal, full corpus.
    if (currentModule === 'journals' && filter.journal) Object.assign(filter, { scope: 'published', corpus: 'all', source: filter.journal });
    else delete filter.journal;
    // An author page also has one fixed population: all works listing the author, any scope, full corpus.
    if (authorPage()) Object.assign(filter, { scope: 'all', corpus: 'all' });
    if (currentModule !== 'publications' && !journalPage()) { delete filter.metricKind; delete filter.metricPart; }
}
function task(action, options = {}) {
    if (!worker) {
        worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data: message }) => { const item = pending.get(message.id); if (!item)
            return; pending.delete(message.id); message.error ? item.reject(new Error(message.error)) : item.resolve(message.result); };
        worker.onerror = () => { for (const item of pending.values())
            item.reject(new Error('Processing the snapshot failed. Reload the page.')); pending.clear(); worker.terminate(); worker = null; };
    }
    return new Promise((resolve, reject) => { const id = ++requestID; pending.set(id, { resolve, reject }); worker.postMessage({ id, action, filter: { ...filter }, options, manifest, history }); });
}
function isDefault() { const baseline = { ...manifest.default_filter, scope: filter.scope, corpus: filter.scope === 'all' ? 'all' : 'core' }; return Object.entries(filter).filter(([k]) => k !== 'metricYear').every(([k, v]) => !v || String(v) === String(baseline[k] ?? '')) && ['from', 'to', 'scope', 'corpus'].every(k => String(filter[k]) === String(baseline[k])); }
async function getSummary() { if (isDefault()) {
    const scope = filter.scope;
    if (!overviewCache.has(scope))
        overviewCache.set(scope, await getJSON(manifest.files.overviews[scope].path));
    return overviewCache.get(scope);
} return task('summary', { ratios: currentModule === 'citations' }); }
function option(select, value, label) { select.append(el('option', { value }, label)); }
// Panel with a VOSviewer-style map. controls: elements or [label, input] pairs; settings() gives the worker options; unit names the nodes.
function mapPanel(grid, title, note, action, controls, settings, unit, onClick) {
    const net = panel(grid, title, note, true), toolbar = el('div', { class: 'map-controls' }), view = el('select', { 'aria-label': 'Map view' }), size = el('select', { 'aria-label': `Maximum number of ${unit}` });
    for (const [v, l] of [['network', 'Network (clusters)'], ['overlay', 'Overlay (year)'], ['density', 'Density']]) option(view, v, l);
    for (const v of [100, 200, 300]) option(size, String(v), `${v} ${unit}`);
    size.value = '300';
    const inputs = [];
    for (const c of controls) { if (Array.isArray(c)) { const label = el('label', {}, c[0]); label.append(c[1]); toolbar.append(label); inputs.push(c[1]); } else { toolbar.append(c); inputs.push(c); } }
    toolbar.append(view, size);
    net.actions.append(toolbar);
    let request = 0, current = null;
    const render = () => {
        net.actions.querySelectorAll('.chart-export').forEach(b => b.remove()); net.node.querySelector('.chart-data')?.remove();
        scienceMap(net, current, { view: view.value, onClick, files: current.nodes.length ? vosviewerFiles(current) : null });
        const s = current.stats;
        if (current.nodes.length) net.body.append(el('p', { class: 'map-note' }, `${num(s.nodes)} ${unit} and ${num(s.shown_links)} of ${num(s.total_links)} links shown (largest connected set). ${num(s.outside_largest_set)} selected ${unit} fall outside it; ${num(s.linked_works)} ${unit} in the filter have at least one link.`));
    };
    const draw = async () => {
        const mine = ++request;
        net.body.replaceChildren(el('div', { class: 'empty-state' }, 'Calculating the map…'));
        const result = await task(action, { ...settings(), maxNodes: Number(size.value) });
        if (mine !== request) return;
        current = result; render();
    };
    for (const input of [...inputs, size]) input.onchange = draw;
    view.onchange = () => current && render();
    draw();
}
async function getJournalDataset() {
    if (!manifest.files.journal_metrics) return null;
    if (!journalDatasetPromise) journalDatasetPromise = getJSON(manifest.files.journal_metrics.path).then(result => {
        if (result.schema_version !== 1 || result.updated_at !== manifest.updated_at || result.policy?.version !== 1 ||
            !Array.isArray(result.journals) || !Array.isArray(result.years)) throw new Error('The journal metrics dataset does not match the snapshot.');
        return result;
    }).catch(error => { journalDatasetPromise = undefined; throw error; });
    return journalDatasetPromise;
}
function openJournal(journal, year) { setHash('journals', { journal, metricYear: year }); }
function periodLabel() {
    if (!filter.from && !filter.to) return 'All years';
    if (!filter.from) return `Up to ${filter.to}`;
    if (!filter.to) return `Since ${filter.from}`;
    return `${filter.from}–${filter.to}`;
}
function syncFilters() {
    const lastYear = Math.max(Number(manifest.default_filter.to), filter.metricKind ? Number(filter.to) : 0);
    const availableYears = [...manifest.dataset_years, lastYear, filter.from, filter.to]
        .map(Number).filter(year => Number.isInteger(year) && year >= 1500 && year <= lastYear);
    const firstYear = Math.min(...availableYears);
    for (const key of ['from', 'to', 'scope', 'corpus', 'type', 'field', 'oa']) {
        const field = $('filter-' + key);
        if (key === 'from' || key === 'to') {
            field.replaceChildren();
            if (key === 'from') option(field, '', 'All years');
            for (let year = lastYear; year >= firstYear; year--)
                option(field, year, `${year}${year === data.current_year ? ' (current)' : ''}`);
        }
        if (['type', 'field'].includes(key)) {
            field.replaceChildren();
            option(field, '', key === 'type' ? 'All types' : 'All fields');
            for (const row of data.facets[key === 'type' ? 'types' : 'fields'])
                option(field, row.id, row.name);
            if (filter[key] && ![...field.options].some(o => o.value === filter[key]))
                option(field, filter[key], filter[key]);
        }
        field.value = filter[key] ?? '';
    }
    $('active-filters').replaceChildren();
    const labels = { topic: 'Topic', author: 'Author', partner: 'Partner', country: 'Country', funder: 'Funder', award: 'Award', source: 'Source', sdg: 'SDG', design: 'Study design', language: 'Language', license: 'License', version: 'Version', locationType: 'Location', local: `${home()} affiliation`, bin: 'Citation range', audit: 'Audit', metric: 'Indicator', dateQuality: 'Timeline-eligible date', fwciQuality: 'FWCI eligibility', q: 'Search' };
    $('filter-scope').disabled = $('filter-corpus').disabled = journalPage() || authorPage();
    for (const [key, label] of Object.entries(labels))
        if (filter[key] !== undefined && filter[key] !== '' && !(key === 'source' && journalPage()) && !(key === 'author' && authorPage())) {
            const chip = el('span', { class: 'chip' }, `${label}: ${key === 'language' ? languageName(filter[key]) : filter[key]}`), button = el('button', { type: 'button', 'aria-label': `Remove filter ${label}` }, '×');
            button.onclick = () => { const next = { ...filter }; delete next[key]; setHash(currentModule, next); };
            chip.append(button);
            $('active-filters').append(chip);
        }
}
function kpis(container) {
    const k = data.kpis, grid = el('div', { class: 'kpi-grid' });
    const rows = [['Publications', num(k.publications), 'Unique works in the active filter', '', data.top.years.map(r => r.count)],
        ['Cumulative citations', num(k.citations), 'Citations to the selected works, as of the snapshot date', '', data.citation_years.map(r => r[1])],
        ['Open access', pct(k.oa), 'Works that can be read openly', 'oa', data.oa_years.map(r => r.total ? Object.entries(r.oa).filter(([key]) => key !== 'closed').reduce((n, [, v]) => n + v, 0) / r.total : 0)],
        ['International collaboration', pct(k.international), 'More than one affiliation country identified', 'international', data.oa_years.map(r => r.total ? r.international / r.total : 0)],
        ['Mean FWCI', decimal(k.fwci), `Available for ${num(k.fwci_n)} works · ${pct(k.fwci_coverage)}`, 'fwci', []],
        ['Top 10% works', k.eligible ? num(k.top10) : 'Not available', `${pct(k.top10_share)} of ${num(k.eligible)} works with the metric`, 'top10', []]];
    for (const [label, value, foot, metric, series] of rows) {
        const card = el('article', { class: 'kpi' });
        card.append(el('div', { class: 'kpi-label' }, label), el('div', { class: 'kpi-value' }, value), el('div', { class: 'kpi-foot' }, foot));
        if (metric === 'fwci') fwciHelp(card);
        const link = el('button', { class: 'kpi-link', type: 'button', 'aria-label': `Show works for ${label}` }, '↗');
        link.onclick = () => drill({ metric });
        card.append(link);
        if (series.length > 1) {
            const max = Math.max(...series, 1), min = Math.min(...series, 0), points = series.map((n, i) => `${i / (series.length - 1) * 70},${22 - (n - min) / (max - min || 1) * 20}`).join(' '), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', '0 0 72 24');
            svg.setAttribute('class', 'sparkline');
            svg.setAttribute('aria-hidden', 'true');
            const poly = document.createElementNS(svg.namespaceURI, 'polyline');
            poly.setAttribute('points', points);
            poly.setAttribute('fill', 'none');
            poly.setAttribute('stroke', PALETTE[0]);
            poly.setAttribute('stroke-width', '1.8');
            svg.append(poly);
            card.append(svg);
        }
        grid.append(card);
    }
    container.append(grid);
}
function minis(container, rows) { const grid = el('div', { class: 'mini-stats' }); for (const [label, value, note] of rows) {
    const c = el('div', { class: 'mini-stat' });
    c.append(el('span', {}, label), el('strong', {}, value), el('small', {}, note || ''));
    if (label.includes('FWCI')) fwciHelp(c);
    grid.append(c);
} container.append(grid); }
function fwciHelp(container, { open = false, work = false, timeline = false } = {}) {
    const details = el('details', { class: 'fwci-help' });
    details.open = open;
    details.append(el('summary', {}, 'What FWCI means and how it is measured'),
        el('p', {}, 'FWCI (Field-Weighted Citation Impact) measures the citation impact of a work while accounting for its field, year and publication type.'),
        el('p', {}, 'FWCI per work = citations received ÷ expected citations. The benchmark is the mean citation count of works with the same year, type and subfield. The window covers the publication year and the three following years; cumulative citation counts may use a different span.'),
        el('p', {}, 'FWCI 1 = the global benchmark mean; 2 = twice that; 0.5 = half. The most recent years have an incomplete citation window.'));
    if (!work) details.append(el('p', {}, `Dashboard mean FWCI = sum of valid FWCI scores ÷ number of works with a valid FWCI in the filter and group shown. FWCI coverage = works with the metric ÷ all works${timeline ? ' with an eligible date in that year' : ' in the same group'} × 100%. Zero values count; missing values are not treated as 0.`));
    details.append(el('p', {}, 'Per-work scores come from the source metadata; the dashboard does not recompute the global benchmark. This is a work metric, not a journal score.'));
    container.append(details);
}
function intro(container, text) { container.append(el('div', { class: 'module-intro' }, text)); }
function years() { return data.top.years.filter(r => Number.isFinite(Number(r.id))).map(r => Number(r.id)); }
function groupedYears(kind) { return years().map(year => ({ year, total: data.top.years.find(r => Number(r.id) === year)?.count || 0, values: Object.fromEntries(data.top[kind].map(r => [r.id, r.years[year] || 0])) })); }
function groupBar(grid, title, kind, key, noteText = '', limit = 10) { const p = panel(grid, title, noteText); bar(p, data.top[kind], { limit, onClick: r => drill({ [key]: r.id }) }); return p; }
function pubTable(container, rows = data.publications, total = data.total, { candidate = false } = {}) {
    const section = el('section', { class: 'panel table-panel publication-table' }), head = el('div', { class: 'panel-head' }), label = el('div');
    label.append(el('h2', {}, candidate ? 'Affiliation candidates to review' : 'Publications behind the numbers'), el('p', {}, candidate ? `Text-based candidates; not confirmed as ${home()} works.` : `${num(total)} works in scope · click a title for details`));
    head.append(label);
    section.append(head);
    if (!candidate) {
        const toolbar = el('div', { class: 'table-toolbar' }), search = el('input', { class: 'search-input', type: 'search', placeholder: 'Search title, DOI or author · press Enter', 'aria-label': 'Search publications' });
        search.value = filter.q || '';
        search.onkeydown = e => { if (e.key === 'Enter') {
            e.preventDefault();
            drill({ q: search.value.trim() });
        } };
        const sort = el('select', { 'aria-label': 'Sort publications' });
        for (const [v, l] of [['citations', 'Most cited'], ['year', 'Newest'], ['title', 'Title A–Z']])
            option(sort, v, l);
        sort.value = tableSort;
        sort.onchange = () => { tableSort = sort.value; tablePage = 0; loadTable(section); };
        toolbar.append(search, sort);
        section.append(toolbar);
    }
    const tableWrap = el('div', { class: 'table-scroll' }), table = el('table'), thead = el('thead'), tr = el('tr');
    const columns = [['Publication', ''], ['Year', 'num'], ...(filter.metricKind ? [[filter.metricKind === 'fwci' ? 'Work FWCI' : 'Citations in window', 'num']] : []), ['Cumulative citations', 'num'], ['Access', '']];
    for (const [text, cls] of columns)
        tr.append(el('th', { scope: 'col', class: cls }, text));
    thead.append(tr);
    table.append(thead);
    const tbody = el('tbody');
    table.append(tbody);
    tableWrap.append(table);
    section.append(tableWrap);
    function renderRows(items) {
        tbody.replaceChildren();
        for (const row of items) {
            const tr = el('tr'), title = el('td'), button = el('button', { class: 'work-title', type: 'button', 'data-work-id': row.id }, row.title);
            button.onclick = () => openWork(row.id);
            title.append(button);
            if (row.source_name)
                title.append(el('span', { class: 'work-source' }, row.source_name));
            if (row.retracted)
                title.append(el('span', { class: 'warning-tag' }, 'Retraction flag · check the context'));
            const access = el('td');
            access.append(el('span', { class: `oa-tag ${row.oa_status === 'closed' ? 'closed' : ''}` }, row.oa_status || 'Audit candidate'));
            tr.append(title, el('td', { class: 'num' }, row.year || '—'));
            if (filter.metricKind) tr.append(el('td', { class: 'num journal-contribution' }, filter.metricKind === 'fwci' ? decimal(row.journal_citations) : num(row.journal_citations)));
            tr.append(el('td', { class: 'num' }, row.citations === undefined ? '—' : num(row.citations)), access);
            tbody.append(tr);
        }
        if (!items.length) {
            const td = el('td', { colspan: columns.length }, 'No publications match this filter.');
            const row = el('tr');
            row.append(td);
            tbody.append(row);
        }
    }
    renderRows(rows);
    const pagination = el('div', { class: 'pagination' }), count = el('span', {}, candidate ? `${num(rows.length)} candidates shown` : `${total?1:0}–${Math.min(50, total)} of ${num(total)}`), buttons = el('div');
    if (!candidate) {
        const prev = el('button', { type: 'button' }, '← Previous'), next = el('button', { type: 'button' }, 'Next →');
        prev.disabled = true;
        next.disabled = total <= 50;
        prev.onclick = () => { tablePage = Math.max(0, tablePage - 1); loadTable(section); };
        next.onclick = () => { tablePage++; loadTable(section); };
        buttons.append(prev, next);
        section.tableControls = { prev, next, count };
    }
    pagination.append(count, buttons);
    section.append(pagination);
    section.renderRows = renderRows;
    container.append(section);
    return section;
}
async function loadTable(section) { note('Loading snapshot details…'); try {
    const page = await task('page', { page: tablePage, sort: tableSort });
    if (!section.isConnected)
        return;
    section.renderRows(page.rows);
    const c = section.tableControls;
    c.prev.disabled = tablePage === 0;
    c.next.disabled = (tablePage + 1) * 50 >= page.total;
    c.count.textContent = `${page.total ? tablePage * 50 + 1 : 0}–${Math.min((tablePage + 1) * 50, page.total)} of ${num(page.total)}`;
    note('');
}
catch (e) {
    note(e.message, true);
} }
function selectors(container) {
    const configs = {
        authors: [['author', `${home()} authors`, data.top.authors]], collaboration: [['partner', 'Partner institutions', data.top.partners], ['country', 'Countries', data.top.countries]],
        topics: [['topic', 'Mapped topics', data.facets.topics]], sdgs: [['sdg', 'SDG goals', Array.from({ length: 17 }, (_, i) => ({ id: String(i + 1), name: `SDG ${i + 1} · ${SDGS[i]}` }))]],
        funding: [['funder', 'Funders', data.top.funders], ['award', 'Awards', data.top.awards]],
        publications: [['topic', 'Mapped topics', data.facets.topics], ['source', 'Sources', data.top.sources]],
        audit: [['audit', 'Check type', [{ id: 'doi', name: 'No DOI' }, { id: 'abstract', name: 'No abstract' }, { id: 'source', name: 'Unknown source' }, { id: 'date', name: 'Implausible date' }, { id: 'affiliation', name: 'Incomplete affiliation' }, {id:'author_id',name:'Authors without a profile ID'}, { id: 'retracted', name: 'Retraction flag' }]]],
    };
    const list = configs[currentModule];
    if (!list)
        return;
    const form = el('form', { class: 'table-toolbar' });
    for (const [key, label, rows] of list) {
        if (key === 'topic') {
            topicSelector(form, rows);
            continue;
        }
        const input = el('select', { 'aria-label': label });
        option(input, '', `All · ${label}`);
        for (const r of rows)
            option(input, r.id, r.name);
        input.value = filter[key] || '';
        input.onchange = () => setHash(currentModule, { ...filter, [key]: input.value });
        form.append(input);
    }
    container.append(form);
}
function topicSelector(form, rows) {
    const groups = new Map(), fieldNames = new Map(data.facets.fields.map(row => [row.id, row.name]));
    for (const row of rows) {
        const field = row.field || 'unknown';
        if (!groups.has(field)) groups.set(field, []);
        groups.get(field).push(row);
    }
    const groupLabel = field => fieldNames.get(field) || 'Unmapped field';
    const activeTopic = rows.find(row => row.id === filter.topic);
    if (activeTopic) {
        topicGroup = activeTopic.field || 'unknown';
        topicSubfield = activeTopic.subfield || 'Other topics';
    }
    if (!groups.has(topicGroup)) { topicGroup = ''; topicSubfield = ''; }
    const group = el('select', { id: 'topic-group', 'aria-label': 'Topic group' });
    const subfield = el('select', { id: 'topic-subfield', 'aria-label': 'Topic subfield' });
    const topic = el('select', { id: 'mapped-topic', 'aria-label': 'Mapped topic', 'aria-describedby': 'topic-help' });
    option(group, '', 'Choose a field group');
    for (const [field, topics] of [...groups].sort((a, b) => groupLabel(a[0]).localeCompare(groupLabel(b[0]), 'en')))
        option(group, field, `${groupLabel(field)} (${num(topics.length)} topics)`);
    group.value = topicGroup;
    function fillTopics() {
        topic.replaceChildren();
        option(topic, '', topicSubfield ? 'Choose a topic' : 'Choose a field and subfield first');
        const topics = (groups.get(topicGroup) || []).filter(row => (row.subfield || 'Other topics') === topicSubfield);
        for (const row of topics.sort((a, b) => a.name.localeCompare(b.name, 'en')))
            option(topic, row.id, row.name);
        if (filter.topic && !rows.some(row => row.id === filter.topic))
            option(topic, filter.topic, `Active topic · ${filter.topic}`);
        topic.disabled = (!topicGroup || !topicSubfield) && !filter.topic;
        topic.value = filter.topic || '';
    }
    function fillSubfields() {
        const subfields = new Map();
        for (const row of groups.get(topicGroup) || []) {
            const label = row.subfield || 'Other topics';
            subfields.set(label, (subfields.get(label) || 0) + 1);
        }
        subfield.replaceChildren();
        option(subfield, '', topicGroup ? 'Choose a subfield' : 'Choose a field group first');
        for (const [label, count] of [...subfields].sort((a, b) => a[0].localeCompare(b[0], 'en')))
            option(subfield, label, `${label} (${num(count)} topics)`);
        if (!subfields.has(topicSubfield)) topicSubfield = '';
        subfield.value = topicSubfield;
        subfield.disabled = !topicGroup;
        fillTopics();
    }
    function clearTopicOrFill() {
        if (!filter.topic) { fillSubfields(); return; }
        const next = { ...filter };
        delete next.topic;
        setHash(currentModule, next);
    }
    group.onchange = () => {
        topicGroup = group.value;
        topicSubfield = '';
        clearTopicOrFill();
    };
    subfield.onchange = () => { topicSubfield = subfield.value; clearTopicOrFill(); };
    topic.onchange = () => setHash(currentModule, { ...filter, topic: topic.value });
    fillSubfields();
    const groupLabelNode = el('label', { class: 'topic-control' }, 'Topic group');
    const subfieldLabelNode = el('label', { class: 'topic-control' }, 'Subfield');
    const topicLabelNode = el('label', { class: 'topic-control mapped-topic-control' }, 'Mapped topic');
    groupLabelNode.append(group);
    subfieldLabelNode.append(subfield);
    topicLabelNode.append(topic);
    form.append(groupLabelNode, subfieldLabelNode, topicLabelNode, el('small', { id: 'topic-help', class: 'topic-help' }, 'Choose a field, a subfield, then a topic. The filter applies once a topic is chosen.'));
}
// The single Journals table: dataset metrics merged with every journal's output in the active filter.
async function journalTable(content) {
    const section = el('section', { class: 'panel table-panel journal-table', 'aria-busy': 'true' });
    section.append(el('p', { class: 'panel-note' }, 'Loading the journal table…'));
    content.append(section);
    if (!journalDataset?.journals.length) { section.replaceChildren(el('p', { class: 'empty-state' }, `No journals are mapped to ${home()} as publisher yet.`)); section.setAttribute('aria-busy', 'false'); return; }
    const thisRender = renderID, year = metricYear(journalDataset.years, journalDataset.defaults.year, filter);
    try {
        const result = await task('entities', { kind: 'sources', pageSize: 'all' });
        if (thisRender !== renderID) return;
        renderJournalTable(section, journalDataset, year, new Map(result.rows.map(r => [r.id, r])), openJournal);
    }
    catch (error) {
        if (thisRender !== renderID) return;
        section.replaceChildren(el('p', { class: 'empty-state' }, 'The journal table could not be shown. Reload the page.'));
        section.setAttribute('aria-busy', 'false');
    }
}
// Context above a drill list: which metric, year and population the listed works form.
function metricContext(content, journal) {
    const kind = filter.metricKind, year = Number(filter.metricYear);
    const row = journal ? journal.series[kind].find(r => r.year === year) : data.metric_row;
    const context = el('section', { class: 'panel journal-drill-context' });
    const owner = journal ? journal.name : scopeName[filter.scope];
    context.append(el('h2', {}, `${journal && kind === 'fwci' ? 'Journal FWCI' : METRIC_TITLES[kind]} · ${year} · ${owner}`));
    if (row) context.append(el('p', {}, kind === 'fwci'
        ? `${num(row.denominator)} works with a valid FWCI out of ${num(row.total_documents)} works published in ${row.year}. Sum of FWCI scores ${decimal(row.numerator)} ÷ ${num(row.denominator)} works with the metric = ${decimal(row.value)}.`
        : `${filter.metricPart === 'numerator' ? 'Documents targeted by the numerator, including documents with zero citations' : 'Denominator documents'}. ${num(row.numerator)} citations ÷ ${num(row.denominator)} documents. Publication period ${row.publication_from}–${row.publication_to}; citations ${row.citation_from}–${row.citation_to}.`));
    context.append(el('p', {}, `The ${kind === 'fwci' ? 'Work FWCI column shows the scores that form the mean' : 'Citations in window column shows what each work contributes'}. Cumulative citations and the general indicator cards use all citations as of the snapshot. ${journal ? 'The list holds only this journal\'s works. ' : 'The list uses the same scope and filters as the indicator. '}Search only narrows the list of documents; it does not recompute the value. Applying Explore the data ends this metric breakdown.`));
    if (kind === 'fwci') fwciHelp(context);
    const back = el('button', { class: 'button secondary', type: 'button' }, journal ? 'Back to the journal page' : 'Back to Citation impact');
    back.onclick = () => journal ? openJournal(journal.id, year)
        : setHash('citations', { ...withoutPeriod(filter), from: manifest.default_filter.from, to: manifest.default_filter.to, metricYear: year });
    context.append(back); content.append(context);
}
function render() {
    destroyCharts();
    const content = $('content');
    content.replaceChildren();
    content.setAttribute('aria-busy', 'false');
    const title = MODULES.find(([id]) => id === currentModule)[1];
    $('page-title').textContent = currentModule === 'overview' ? 'Institution overview' : title;
    $('page-description').textContent = descriptions[currentModule];
    document.title = `${title} · ${INSTITUTION.name}`;
    document.querySelectorAll('.nav-link').forEach(a => { const active = a.dataset.module === currentModule; a.classList.toggle('active', active); active ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); });
    syncFilters();
    const journal = currentJournal(), author = authorPage() ? data.author_profile : null;
    if (author) {
        $('page-title').textContent = author.name;
        $('page-description').textContent = `Publication profile in the ${home()} research dashboard.`;
        document.title = `${author.name} · Authors · ${INSTITUTION.name}`;
        renderAuthorHeader(content, author, home(), () => setHash('authors', {}));
    }
    if (journal) {
        document.title = `${journal.name} · Journals · ${INSTITUTION.name}`;
        renderJournalHeader(content, journalDataset, journal, () => setHash('journals', { metricYear: filter.metricYear }));
    }
    const scope = el('div', { class: 'scope-line' });
    scope.append(el('span', {}, `${journal ? journal.name : author ? `Works of ${author.name}` : scopeName[filter.scope]} · ${periodLabel()} · ${corpusName(filter.corpus)}`), el('strong', {}, `${num(data.total)} unique works`));
    content.append(scope);
    if ((!filter.from || Number(filter.from) <= data.current_year) && (!filter.to || Number(filter.to) >= data.current_year))
        intro(content, `${data.current_year} is not complete yet. The year in progress is not compared as if it were a full calendar year.`);
    if (filter.scope === 'all' && !journal && !author)
        intro(content, `The All scope combines the works affiliated with ${home()}${hasScope('funded') ? `, funded by ${home()}` : ''}${hasScope('published') ? ` and published by ${home()}` : ''}; each work counts once. Some works have no ${home()} author, so these numbers do not measure ${home()} research output alone.`);
    else if (filter.scope !== 'affiliated' && !journal && !author)
        intro(content, filter.scope === 'funded' ? `This scope holds works that list ${home()} as a funder. Authors may be affiliated with other institutions.` : `This scope holds works published by sources under ${home()} as publisher, including articles by authors outside ${home()}.`);
    kpis(content);
    if (currentModule === 'journals' && !journal)
        renderJournalRecap(content, journalDataset, filter, year => setHash('journals', { ...filter, metricYear: year }));
    if (journal && !filter.metricKind)
        renderJournalMetrics(content, journalDataset, journal, filter, { onYear: year => setHash('journals', { ...filter, metricYear: year }),
            onDrill: (kind, part, year) => setHash('journals', { ...metricDrill(year, kind, part, journal.id) }) });
    if (currentModule === 'citations') {
        const ratios = data.citation_ratios, year = metricYear(ratios.years, ratios.default_year, filter);
        renderImpactMetrics(content, ratios, { title: 'Citation impact indicators', fwciTitle: 'FWCI', years: ratios.years, snapshotYear: ratios.snapshot_year, year,
            populationLabel: scopeName[filter.scope].charAt(0).toLowerCase() + scopeName[filter.scope].slice(1),
            populationText: `The population follows the active scope (${scopeName[filter.scope]}) and the Explore the data filters except the period; the publication period is set by the metric year window.`,
            note: `4-year citation ratio (CiteScore pattern), 2-year citation ratio (JIF pattern) and FWCI for ${scopeName[filter.scope]} in the selected metric year. The Explore the data filters apply except the period: the publication window follows the metric year. FWCI uses the same date checks and minimum base as the FWCI timeline.`,
            footer: `${scopeName[filter.scope]} · ${corpusName(filter.corpus)} · Snapshot ${manifest.updated_at}`,
            onYear: next => setHash('citations', { ...filter, metricYear: next }),
            onDrill: (kind, part, metric) => kind === 'fwci' ? drill({ from: metric, to: metric, metric: 'fwci', fwciQuality: 'valid' })
                : setHash('publications', { ...withoutPeriod(filter), ...metricDrill(metric, kind, part) }) });
    }
    if (filter.metricKind) metricContext(content, journal);
    if (!journal && !author) selectors(content);
    const grid = el('div', { class: 'charts-grid' });
    content.append(grid);
    const k = data.kpis;
    const drillYear = r => drill({ from: r.id ?? r.year, to: r.id ?? r.year });
    if (currentModule === 'overview') {
        growthTimeline(grid);
        fwciTimeline(grid);
        const p = panel(grid, 'Publications over time', 'Unique works by publication year.');
        line(p, data.top.years, { onClick: drillYear });
        const q = panel(grid, 'Work types', 'Document types follow the source normalisation.');
        stacked(q, groupedYears('types'), data.top.types.slice(0, 6), { onClick: (y, s) => drill({ from: y.year, to: y.year, type: s.id }) });
        treemap(panel(grid, 'Research field landscape', 'One main field per work; click a field to explore.'), data.top.fields, r => drill({ field: r.id }));
        groupBar(grid, 'Top partner institutions', 'partners', 'partner', 'One work can involve several partners.');
        minis(content, [['Growth ' + k.growth_year, pct(k.growth), 'Compared with the previous complete year'], [`${home()} authors observed`, num(k.authors), 'Not the number of active staff'], ['Partner institutions', num(k.partners), 'From publication affiliations'], ['Works cited', pct(k.cited_share), 'At least one citation in the snapshot']]);
    }
    else if (currentModule === 'publications') {
        growthTimeline(grid);
        const annual = data.annual_fwci;
        fwciTimeline(grid);
        stacked(panel(grid, 'Work types by year', 'Unique works; minor types may fall outside the top six series.'), groupedYears('types'), data.top.types.slice(0, 6), { onClick: (y, s) => drill({ from: y.year, to: y.year, type: s.id }) });
        bar(panel(grid, 'Citation distribution', 'Click a range to see its publications.'), data.histogram, { horizontal: false, onClick: r => drill({ bin: r.id }) });
        groupBar(grid, 'Top publication sources', 'sources', 'source');
        groupBar(grid, 'Metadata language', 'languages', 'language', 'Language of the title or abstract, not necessarily of the full text.');
        annualFWCITable(content, annual);
    }
    else if (author) {
        // Two per row, every chart on this author's works only; clicks narrow this page.
        line(panel(grid, 'Publications over time', 'The author\'s works by publication year. Click a year to narrow this page.'), data.top.years, { onClick: drillYear });
        line(panel(grid, 'Citations by year received', 'Citations to the author\'s works in each year (annual citation counts); the available window is limited.'), data.citation_years.map(([year, count]) => ({ year, count })), { label: 'Citations', unit: 'citations' });
        stacked(panel(grid, 'Work types by year', 'Minor types may fall outside the top six series.'), groupedYears('types'), data.top.types.slice(0, 6), { onClick: (y, s) => drill({ from: y.year, to: y.year, type: s.id }) });
        bar(panel(grid, 'Citation distribution', 'Number of works per citation range. Click a range to see its works.'), data.histogram, { horizontal: false, onClick: r => drill({ bin: r.id }) });
        groupBar(grid, 'Top publication sources', 'sources', 'source');
        groupBar(grid, 'Metadata language', 'languages', 'language', 'Language of the title or abstract, not necessarily of the full text.');
        sdgCard(grid, 'SDGs of the author\'s works');
        donut(panel(grid, 'Open access routes', 'OA status of the author\'s works at the snapshot date.'), data.top.oa, r => drill({ oa: r.id === 'unknown' ? '' : r.id }));
        treemap(panel(grid, 'Research fields', 'One main field per work; click a field to narrow this page.'), data.top.fields, r => drill({ field: r.id }));
        groupBar(grid, 'Leading topics', 'topics', 'topic', 'One work can belong to several topics.');
        groupBar(grid, 'Co-authors\' institutions', 'partners', 'partner', `Institutions other than ${home()} on the author's works.`);
        const fwciYears = data.annual_fwci.filter(r => r.count > 0);
        const fwciPanel = panel(grid, 'Mean FWCI by publication year', 'Mean of valid FWCI scores of the author\'s works per publication year; dashed line: global benchmark 1. Years with few works are volatile.');
        line(fwciPanel, fwciYears.map(r => ({ year: r.year, value: r.fwci, n: r.fwci_n })), { value: 'value', label: 'Mean FWCI', unit: 'FWCI', reference: 1, referenceLabel: 'Global benchmark FWCI 1', color: PALETTE[3],
            tooltip: r => `${r.year}: mean FWCI ${r.value === null ? 'not available' : decimal(r.value)} · ${num(r.n)} works with FWCI${r.n < 5 ? ' · small base' : ''}`, onClick: drillYear });
        fwciHelp(fwciPanel.node);
        minis(content, [['h-index here', num(k.h_index), 'Within the works on this page'], ['Median citations', decimal(k.median_citations), 'Per work'], ['Works cited', pct(k.cited_share), 'At least one citation'], ['FWCI coverage', pct(k.fwci_coverage), 'Works with a valid FWCI']]);
        collaborationMap(grid, { title: 'Collaboration countries', includeHome: true, unit: 'works',
            note: `Affiliation countries of all authors on these works, including ${homeCountry()}. Bubble area is proportional to the number of works; one work can count for several countries.` });
    }
    else if (currentModule === 'authors') {
        intro(content, `Every statistic in the author charts counts authorships that, on the same authorship element, are affiliated with ${home()}. Career statistics are shown separately in the details.`);
        const authorBars = panel(grid, `Authors by works affiliated with ${home()}`, 'Click an author to open their profile.');
        bar(authorBars, data.top.authors, { limit: 10, onClick: r => openAuthor(r.id) });
        scatter(panel(grid, 'Author productivity and citations', 'At most the 50 most productive authors in the active filter. Click an author to open their profile.'), data.top.authors, { onClick: r => openAuthor(r.id) });
        smallMultiples(panel(grid, 'Author activity across years', `Line charts for the top 10 authors by works affiliated with ${home()}. Each author's range starts and ends at their publication years within the selected chart range; gaps in between stay at zero. The vertical scale is shared; horizontal ranges may differ. Click a point to open that author's profile for the year.`, true), data.top.authors, years(), (r, y) => openAuthor(r.id, { from: y, to: y }), { individual: true });
        minis(content, [['Authors observed', num(k.authors), 'Profiles based on publications'], ['With ORCID', num(data.coverage.orcid_authors), 'Of the observed author profiles'], [`${home()} first authors`, num(k.first), 'Per work; same authorship element'], [`${home()} corresponding`, num(k.corresponding), 'Corresponding data is not guaranteed complete']]);
        entityTable(content, 'authors');
        intro(content,`${num(data.quality.author_id)} works have authorships without an author ID. Their available names, affiliations and positions are still shown; these authorships are not merged into one author profile or counted as new staff.`);
    }
    else if (currentModule === 'citations') {
        fwciTimeline(grid);
        bar(panel(grid, 'Citation distribution of works', 'Includes works not yet cited.'), data.histogram, { horizontal: false, onClick: r => drill({ bin: r.id }) });
        line(panel(grid, 'Citations by year received', 'Counts from counts_by_year; the available window is limited, not the full history.'), data.citation_years.map(([year, count]) => ({ year, count })), { label: 'Citations observed',unit:'citations' });
        scatter(panel(grid, 'Work age and citations', 'At most the 250 most cited works; age is counted from the snapshot year.'), data.scatter, { x: 'age', y: 'citations', xTitle: 'Work age (years)', onClick: r => openWork(r.id) });
        bar(panel(grid, 'Normalised impact groups', `Percentile coverage: ${num(k.eligible)} works · ${pct(k.percentile_coverage)}.`), k.eligible ? [{ id: 'top1', name: 'Top 1%', count: k.top1 }, { id: 'top10', name: 'Top 10% (includes top 1%)', count: k.top10 }] : [], { limit: 2, onClick: r => drill({ metric: r.id }) });
        // Citation map in the manner of VOSviewer, computed in the worker for the active filter.
        const kind = el('select', { 'aria-label': 'Link type' });
        for (const [v, l] of [['coupling', 'Bibliographic coupling'], ['direct', 'Direct citation'], ['cocitation', 'Co-citation']]) option(kind, v, l);
        const minimum = el('input', { type: 'number', min: 0, max: 500, value: 0, 'aria-label': 'Minimum citations' });
        mapPanel(grid, filter.scope === 'affiliated' ? `Links between ${home()} works` : 'Links between the selected works',
            'Map of the most strongly linked works: association-strength normalisation, VOS layout and modularity clusters. Links are observed references in the source metadata.',
            'sciencemap', [kind, ['Min. citations', minimum]], () => ({ kind: kind.value, minCitations: Number(minimum.value) || 0 }), 'works', r => openWork(r.id));
        minis(content, [['Median citations', decimal(k.median_citations), 'Little affected by outliers'], ['Scope h-index', num(k.h_index), 'Only the active set of works'], ['Mean citations', decimal(data.total ? k.citations / data.total : null), 'Cumulative citations per work'], ['FWCI coverage', pct(k.fwci_coverage), 'Missing values are left out of the mean']]);
    }
    else if (currentModule === 'collaboration') {
        scatter(panel(grid, 'Partner countries', `Countries other than ${homeCountry()}; one work can count for several countries.`), data.top.countries.filter(r => r.id !== INSTITUTION.country_code), { bubble: true, onClick: r => drill({ country: r.id }) });
        groupBar(grid, 'Connected institutions', 'partners', 'partner', 'Multiple affiliations can also form publication links.');
        collaborationMap(grid);
        // Co-authorship map of institutions in the manner of VOSviewer; the home institution is optional because it is on every affiliated work.
        const minWorks = el('input', { type: 'number', min: 1, max: 500, value: 2, 'aria-label': 'Minimum co-authored works' });
        const withHome = el('input', { type: 'checkbox', 'aria-label': `Include ${home()}` });
        mapPanel(grid, 'Institutional collaboration network', `Co-authorship map of institutions: a link counts works the two share. Association-strength normalisation, VOS layout and modularity clusters; ${home()} is left out unless included. Links are not evidence of a formal agreement.`,
            'collabmap', [['Min. works', minWorks], [`Include ${home()}`, withHome]], () => ({ minWorks: Number(minWorks.value) || 1, includeHome: withHome.checked }), 'institutions',
            r => r.id !== INSTITUTION.id && drill({ partner: r.id }));
        smallMultiples(panel(grid, 'Partners by publication year', 'Line charts for the top 10 partner institutions. Years that are zero for every partner shown are hidden, so the axis years may not be consecutive. This filters the display only; source data is not removed. The vertical scale is shared; one work can involve several partners.', true), data.top.partners, years(), (r, y) => drill({ partner: r.id, from: y, to: y }), { omitEmpty: true });
        line(panel(grid, 'International collaboration share', 'Percentage of works with more than one identified country.'), data.oa_years.map(y => ({ year: y.year, count: y.total ? y.international / y.total * 100 : null })), { percent: true });
        bar(panel(grid, 'Partner sectors', 'One work can cover more than one sector.'), data.top.sectors, { limit: 10 });
        entityTable(content, 'partners');
    }
    else if (currentModule === 'topics') {
        treemap(panel(grid, 'Main field composition', 'Area is proportional to the number of works.', true), data.top.fields, r => drill({ field: r.id }));
        heatmap(panel(grid, 'Research topics over time', 'Top ten topics; one work can belong to several topics.'), data.top.topics, years(), (r, y) => drill({ topic: r.id, from: y, to: y }));
        const impact = panel(grid, 'Field volume and impact', 'Bubble size follows volume; the vertical axis is the mean FWCI of works with the metric in each field.');
        scatter(impact, data.top.fields.filter(r => r.fwci_n).map(r => ({ ...r, impact: r.fwci_sum / r.fwci_n })), { y: 'impact', yTitle: 'Mean FWCI', bubble: true, onClick: r => drill({ field: r.id }) });
        fwciHelp(impact.node);
        groupBar(grid, 'Leading topics', 'topics', 'topic','Categories can overlap; their sum is not a count of unique works.');
        const latest = Math.min(Number(filter.to) || data.current_year - 1, data.current_year - 1), growing = data.top.topics.map(r => ({ ...r, growth: r.years[latest - 1] ? ((r.years[latest] || 0) - r.years[latest - 1]) / r.years[latest - 1] * 100 : null })).filter(r => r.growth !== null && r.growth > 0).sort((a, b) => b.growth - a.growth);
        bar(panel(grid, 'Growing topics', `Percentage growth ${latest} over ${latest - 1} among the top 50 topics; only bases above 0.`), growing, { value: 'growth', unit: '%', onClick: r => drill({ topic: r.id }) });
        minis(content, [['Share of the three largest fields', pct(k.top3_fields_share), 'Includes the unknown category if present'], ['Field concentration (HHI)', decimal(k.field_concentration), 'Range 0–1; higher means more concentrated']]);
    }
    else if (currentModule === 'sdgs') {
        intro(content, 'SDG labels come from a text classification model. One work can belong to several goals. Category counts must not be summed as unique works or read as evidence of measured social impact.');
        const all = Array.from({ length: 17 }, (_, i) => data.top.sdgs.find(r => r.id === String(i + 1)) || { id: String(i + 1), name: `SDG ${i + 1} · ${SDGS[i]}`, count: 0, years: {} });
        const p = panel(grid, 'Portfolio across the 17 goals', 'Click a goal to explore its publications.', true);
        p.body.style.height = '470px';
        bar(p, all, { limit: 17, onClick: r => drill({ sdg: r.id }) });
        smallMultiples(panel(grid, 'SDGs across years', 'Line charts for the 10 goals with the most works. Years that are zero for every goal shown are hidden, so the axis years may not be consecutive. Source data stays intact. The vertical scale is shared; one work can belong to several goals.', true), data.top.sdgs, years(), (r, y) => drill({ sdg: r.id, from: y, to: y }), { omitEmpty: true });
        const fieldIds = data.top.fields.slice(0, 8).map(r => r.id);
        scatter(panel(grid, 'SDGs and fields', 'X axis: SDG number; Y axis: the order of main fields listed below the chart.'), data.sdg_fields.filter(r => fieldIds.includes(r.field)).map(r => ({ ...r, name: `SDG ${r.sdg} · ${r.name}`, x: Number(r.sdg), y: fieldIds.indexOf(r.field) + 1 })), { x: 'x', y: 'y', xTitle: 'SDG number', yTitle: 'Main field order', bubble: true, onClick: r => drill({ sdg: r.sdg, field: r.field }) });
        grid.lastElementChild.append(el('p', { class: 'panel-note' }, data.top.fields.slice(0, 8).map((r, i) => `${i + 1}. ${r.name}`).join(' · ')));
        groupBar(grid, 'Identified study designs', 'designs', 'design', 'Automatic classification; categories can overlap.');
    }
    else if (currentModule === 'oa') {
        donut(panel(grid, 'Open access routes', 'OA status at the snapshot date.'), data.top.oa, r => drill({ oa: r.id === 'unknown' ? '' : r.id }));
        stacked(panel(grid, 'OA composition over time', 'Share of each category per year; the denominator is all works of that year.'), data.oa_years.map(y => ({ ...y, values: y.oa })), data.top.oa, { percentage: true, onClick: (y, s) => drill({ from: y.year, to: y.year, oa: s.id }) });
        const statuses = data.top.oa.map(r => r.id), rows = data.top.fields.slice(0, 8).map(r => ({ ...r, years: Object.fromEntries(statuses.map(s => [s, data.oa_fields.find(x => x.field === r.id && x.oa === s)?.count || 0])) }));
        heatmap(panel(grid, 'Fields and access routes', 'Number of works; categories follow the source status.', true), rows, statuses, (r, s) => drill({ field: r.id, oa: s }));
        minis(content, [['Any repository copy', num(data.coverage.any_repo), 'At least one repository holds a copy'], ['License known', num(data.coverage.license), 'At least one licensed copy'], ['PDF available', num(data.coverage.pdf), 'Content service metadata'], ['Open works', pct(k.oa), 'Does not by itself grant reuse rights']]);
    }
    else if (currentModule === 'funding') {
        intro(content, hasScope('funded') ? `Use the Scope option to tell all works funded by ${home()} apart from the funders of works affiliated with ${home()}. Missing funding metadata does not mean the research was unfunded.` : `The source metadata lists no funder record for ${home()}, so this tab shows the funders recorded on works in the active scope. Missing funding metadata does not mean the research was unfunded.`);
        groupBar(grid, 'Recorded funders', 'funders', 'funder');
        smallMultiples(panel(grid, 'Funding by year', 'Line charts for the 10 funders with the most publications in the active scope. Years that are zero for every funder shown are hidden, so the axis years may not be consecutive. Source data stays intact. The vertical scale is shared; one work can have several funders.', true), data.top.funders, years(), (r, y) => drill({ funder: r.id, from: y, to: y }), { omitEmpty: true });
        // Funding flows: Sankey (or heatmap) from the top funders to fields or topics; click opens the works behind a band, a cell or a node.
        const flowPanel = panel(grid, 'Funders and research topics', 'Band width = works with both the funder and the field (or topic). A work with several funders counts once for each. Only works with funder metadata appear; missing funding metadata does not mean the research was unfunded.', true);
        const flowBy = el('select', { 'aria-label': 'Right side' }), flowView = el('select', { 'aria-label': 'Funding view' }), flowBar = el('div', { class: 'map-controls' });
        for (const [v, l] of [['field', 'By field'], ['topic', 'By topic']]) option(flowBy, v, l);
        for (const [v, l] of [['sankey', 'Sankey'], ['heatmap', 'Heatmap']]) option(flowView, v, l);
        flowBar.append(flowBy, flowView); flowPanel.actions.append(flowBar);
        let flowRequest = 0, flow = null;
        const flowRender = () => {
            flowPanel.actions.querySelectorAll('.chart-export').forEach(b => b.remove()); flowPanel.node.querySelector('.chart-data')?.remove();
            fundingFlow(flowPanel, flow, { view: flowView.value, onClick: ({ funder, target }) => drill({ ...(funder ? { funder } : {}), ...(target && target !== 'unknown' ? { [flow.by]: target } : {}) }) });
            if (flow.funded) flowPanel.body.append(el('p', { class: 'map-note' }, `${num(flow.funded)} of ${num(flow.total)} works in the filter (${pct(flow.total ? flow.funded / flow.total * 100 : 0)}) record at least one funder; ${num(flow.funders)} funders in all. The top ${flow.sources.filter(s => s.id !== 'other').length} are shown separately.`));
        };
        const flowDraw = async () => { const mine = ++flowRequest; flowPanel.body.replaceChildren(el('div', { class: 'empty-state' }, 'Calculating…'));
            const result = await task('fundingflow', { by: flowBy.value }); if (mine !== flowRequest) return; flow = result; flowRender(); };
        flowBy.onchange = flowDraw; flowView.onchange = () => flow && flowRender();
        flowDraw();
        minis(content, [['Works with a funder', num(data.total - data.quality.funder), 'Funding metadata completeness'], ['Awards identified', num(data.top.awards.length), 'At most 50 in the summary'], ['List APC known', num(k.apc_n), 'List price, not institutional spending'], ['OpenAPC payments', num(k.paid_verified), 'Articles with OpenAPC provenance']]);
        intro(content, `Mean known list APC: ${k.apc_mean === null ? 'Not available' : 'US$ ' + decimal(k.apc_mean)}. ${num(k.paid_fallback)} estimated payment records use provenance other than OpenAPC. These are not summed as actual ${home()} spending.`);
        entityTable(content, 'funders');
    }
    else if (journal && !filter.metricKind) {
        // Two per row: citations per year | publications per year, types | access, countries | affiliation origin.
        // Citations per year is fixed for the journal; the other charts use the journal-only summary and narrow this page.
        renderJournalCitations(grid, journalDataset, journal, filter, year => setHash('journals', { ...filter, metricYear: year }));
        line(panel(grid, 'Journal publications over time', 'Journal works by publication year. Click a year to narrow this page.'), data.top.years, { onClick: drillYear });
        stacked(panel(grid, 'Work types by year', 'Unique works of this journal; minor types may fall outside the top six series.'), groupedYears('types'), data.top.types.slice(0, 6), { onClick: (y, s) => drill({ from: y.year, to: y.year, type: s.id }) });
        stacked(panel(grid, 'Access composition by year', 'Share of OA status for this journal\'s works per year.'), data.oa_years.map(y => ({ ...y, values: y.oa })), data.top.oa, { percentage: true, onClick: (y, s) => drill({ from: y.year, to: y.year, oa: s.id }) });
        // SDG card beside author affiliation (as in the OJS widget).
        sdgCard(grid, 'SDGs of journal works');
        const own = data.top.journals.find(r => r.id === journal.id) || { count: 0, local: 0 };
        donut(panel(grid, 'Author affiliation origin', `This journal's works with at least one ${home()} authorship versus works without a ${home()} affiliation.`),
            data.total ? [{ id: 'yes', name: `With ${home()} affiliation`, count: own.local }, { id: 'no', name: `Without ${home()} affiliation`, count: own.count - own.local }] : [], r => drill({ local: r.id }));
        // Contributor countries as a full-width bubble map at the bottom, home country included.
        collaborationMap(grid, { title: 'Contributor countries', includeHome: true, unit: 'works',
            note: `Every author affiliation country on this journal's works, including ${homeCountry()}. Bubble area is proportional to the number of works; one work can count for several countries. Hover, focus or tap a bubble to see its count.` });
    }
    else if (currentModule === 'journals' && !journal) {
        groupBar(grid, 'Sources by output', 'sources', 'source', 'Mapped sources; not an official list of all active journals.');
        scatter(panel(grid, 'Source volume and citations'), data.top.sources, { bubble: true, onClick: r => drill({ source: r.id }) });
        groupBar(grid, 'Contributor countries', 'countries', 'country', `Works published by ${home()} can be written by researchers outside ${home()}.`);
        stacked(panel(grid, 'Access composition by year'), data.oa_years.map(y => ({ ...y, values: y.oa })), data.top.oa, { percentage: true, onClick: (y, s) => drill({ from: y.year, to: y.year, oa: s.id }) });
        const origins = panel(grid, 'Affiliation origin by source', `The 10 journals with the most works in the active filter. Each bar = 100% of that journal's works: at least one ${home()} authorship, or no ${home()} affiliation. Full names and numbers are in the tooltip and the chart data.`, true);
        origins.node.classList.add('source-origins');
        origins.body.style.height = '510px';
        stacked(origins, data.top.journals.map(r => ({ year: r.name, total: r.count, source: r.id, values: { local: r.local, external: r.count - r.local } })), [{ id: 'local', name: `With ${home()} affiliation` }, { id: 'external', name: `Without ${home()} affiliation` }], { percentage: true, horizontal: true, onClick: (y, s) => drill({ source: y.source, local: s.id === 'local' ? 'yes' : 'no' }) });
        journalTable(content);
    }
    else if (currentModule === 'repositories') {
        const c = data.coverage, coverage = [['Abstract', c.abstract], ['Content service PDF', c.pdf], ['TEI XML', c.xml], [`${home()} repository copy`, c.repo], ['License known', c.license]].map(([name, count]) => ({ name: `${name} · ${num(count)} works`, count: data.total ? count / data.total * 100 : 0 }));
        bar(panel(grid, 'Metadata and document coverage', 'Percentage of the unique works matching the filter.'), data.total ? coverage : [], { limit: 5, unit: '%' });
        dots(panel(grid, 'Metadata completeness', 'Percentage of complete works; click to review the incomplete ones.'), data.total ? [['DOI', data.total - data.quality.doi], ['Abstract', c.abstract], ['Source', data.total - data.quality.source], ['Main field', data.total - data.quality.field], ['Funder recorded', data.total - data.quality.funder]].map(([name, n], i) => ({ id: ['doi', 'abstract', 'source', 'field', 'funder'][i], name, count: n / data.total * 100 })) : [], r => drill({ audit: r.id }));
        groupBar(grid, 'Recognised licenses', 'licenses', 'license', 'One work can have several licenses at different locations.');
        bar(panel(grid, 'Available copy versions', 'One work can have more than one version.'), data.top.versions, { onClick: r => drill({ version: r.id }) });
        const rows = data.top.versions.map(r => ({ ...r, name: r.name.replace('Version', '') }));
        smallMultiples(panel(grid, 'Copy versions by publication year', 'Line charts of works per copy version. One work can have more than one version. Years that are zero for every version shown are hidden, so the axis years may not be consecutive. The vertical scale is shared. Click a point to explore the works.', true), rows, years(), (r, y) => drill({ version: r.id, from: y, to: y }), { omitEmpty: true });
        const locationTypes = [...new Set(data.version_locations.map(r => r.type))], versionRows = data.top.versions.map(r => ({ ...r, years: Object.fromEntries(locationTypes.map(t => [t, data.version_locations.find(v => v.version === r.id && v.type === t)?.count || 0])) }));
        heatmap(panel(grid, 'Versions and location types', 'One work can have several version/location pairs.', true), versionRows, locationTypes, (r, type) => drill({ version: r.id, locationType: type }));
    }
    else if (currentModule === 'audit') {
        const labels = { doi: 'No DOI', abstract: 'No abstract', source: 'Empty source', field: 'Empty field', funder: 'No funder recorded', affiliation: 'Incomplete affiliation', author_id:'Authors without a profile ID', date: 'Year needs checking', retracted: 'Retraction flag' };
        bar(panel(grid, 'Coverage and review flags', 'Missing metadata is not always an error.'), Object.entries(data.quality).map(([id, count]) => ({ id, name: labels[id], count })), { limit: 9, onClick: r => drill({ audit: r.id }) });
        heatmap(panel(grid, 'Review flags by year', 'Works with a flag; one work can have several flags.'), Object.entries(data.quality).map(([id, count]) => ({ id, name: labels[id], count, years: data.quality_years[id] })), years(), (r, y) => drill({ audit: r.id, from: y, to: y }));
        methodPanel(grid);
    }
    if (!data.total)
        intro(content, 'No works match this combination of filters. Change the period or remove extra filters to widen the search.');
    if (currentModule === 'publications' || journal || author) pubTable(content);
}
// SDG card shared by journal and author pages: top 8 goals in the chart, the rest named in the note.
function sdgCard(grid, title) {
    const goals = data.top.sdgs.filter(r => r.count > 0), others = goals.slice(8);
    bar(panel(grid, title, `Unique works per goal; one work can belong to several goals. Automatic classification, not a measure of impact.${others.length ? ` Other goals: ${others.map(r => `SDG ${r.id} (${num(r.count)})`).join(', ')}.` : ''} Click a goal to narrow this page.`),
        goals, { limit: 8, onClick: r => drill({ sdg: r.id }) });
}
function timelineTrack(p, label) {
    const controls = el('div', { class: 'timeline-controls' });
    const earlier = el('button', { class: 'text-button', type: 'button', 'aria-label': `Scroll ${label} to earlier years` }, '← Earlier years');
    const later = el('button', { class: 'text-button', type: 'button', 'aria-label': `Scroll ${label} to later years` }, 'Later years →');
    controls.append(el('span', { class: 'timeline-hint' }, 'Click a year to open the works behind the number.'), earlier, later);
    const track = el('div', { class: 'growth-timeline', tabindex: '0', role: 'region', 'aria-label': `${label}; scroll to browse every year` });
    earlier.onclick = () => track.scrollBy({ left: -track.clientWidth * .8, behavior: 'auto' });
    later.onclick = () => track.scrollBy({ left: track.clientWidth * .8, behavior: 'auto' });
    p.node.append(controls, track);
    requestAnimationFrame(() => { if (track.isConnected) track.scrollLeft = track.scrollWidth; });
    return track;
}
function growthTimeline(grid) {
    const rows = data.publication_growth, normalization = data.growth_normalization;
    const signed = value => value === null ? 'Not available' : `${value > 0 ? '+' : ''}${decimal(value)}`;
    const status = row => row.status === 'incomplete' ? 'Year not complete' : row.status === 'small_base' ? 'Small comparison base'
        : row.status === 'zero_base' ? 'Zero base' : row.status === 'no_comparison' ? 'No comparison year' : signed(row.growth) + '%';
    const p = panel(grid, 'Annual publication growth timeline',
        'Growth over the previous calendar year, after date checks and comparison-base eligibility. Dashed line: 0% growth.', true);
    p.node.classList.add('growth-panel');
    const description = row => `${row.year}: ${num(row.count)} timeline-eligible works · previous year ${num(row.previous)} works · growth ${status(row)}`;
    const firstEligible = rows.findIndex(row => row.growth !== null);
    line(p, firstEligible < 0 ? [] : rows.slice(firstEligible), { value: 'growth', label: 'Annual growth after normalisation', unit: '%', color: PALETTE[2], reference: 0, referenceLabel: '0% growth',
        tooltip: description, onClick: row => drill({ from: row.year, to: row.year, dateQuality: 'valid' }) });
    p.node.append(el('p', { class: 'normalization-note' },
        `Normalisation in use: ${num(normalization.excluded_count)} of ${num(normalization.input_count)} works are left out of the timeline because of their dates; KPIs and the original metadata stay available. A percentage is shown only when the base is ≥ ${normalization.policy.min_previous} works and the year is complete. This threshold is a display policy, not a statistical test. The chart starts at the first year that meets the rules; the cards still show the count for every eligible year.`));
    const track = timelineTrack(p, 'Publication growth timeline');
    for (const row of rows) {
        const state = row.incomplete ? 'partial' : row.growth === null ? 'unavailable' : row.growth < 0 ? 'negative' : 'positive';
        const button = el('button', { class: `timeline-year ${state}`, type: 'button', 'data-year': row.year, 'aria-label': description(row), title: description(row) });
        button.append(el('span', { class: 'timeline-date' }, String(row.year)), el('strong', {}, num(row.count)), el('span', {}, 'timeline-eligible works'),
            el('span', { class: 'timeline-growth' }, row.growth === null ? status(row) : `${row.growth > 0 ? '↑ ' : row.growth < 0 ? '↓ ' : '→ '}${signed(row.growth)}%`),
            el('small', {}, row.previous === null ? 'No comparison year' : `Base: ${num(row.previous)} works`));
        if (row.raw_count !== row.count) button.append(el('small', {}, `Raw metadata: ${num(row.raw_count)} works`));
        button.onclick = () => drill({ from: row.year, to: row.year, dateQuality: 'valid' });
        track.append(button);
    }
    const details = el('details', { class: 'normalization-details' });
    details.append(el('summary', {}, 'Normalisation notes and numbers before filtering'));
    const reasons = { invalid_year: 'Missing or invalid year', before_institution: `Year before ${normalization.policy.first_year}`,
        future_year: 'Year after the snapshot year', epoch_date: 'Placeholder date 31 December 1969 / 1 January 1970' };
    const list = el('ul');
    for (const [key, label] of Object.entries(reasons)) list.append(el('li', {}, `${label}: ${num(normalization.excluded[key])} works.`));
    details.append(el('p', {}, 'The date rules screen candidate anomalies for this analysis; they do not decide that every such record is wrong. Years are not guessed or corrected. Large jumps with an adequate base are shown without capping or smoothing.'), list,
        el('p', {}, `${normalization.policy.first_year} is used as the institution's historical start. Publications of predecessor institutions may need a separate review. `));
    if (normalization.policy.year_source) details.lastElementChild.append(external(`Source for the ${home()} founding year ↗`, normalization.policy.year_source));
    details.append(el('p', {}, `Works after filtering: ${num(normalization.retained_count)}. Years with a base of 1–${normalization.policy.min_previous - 1} works: ${num(normalization.small_base_years)}. The numbers below use the metadata before filtering, with the active filter:`));
    const raw = el('ul', { class: 'raw-growth-values' });
    for (const row of normalization.raw_rows.filter(row => row.count || row.growth !== null))
        raw.append(el('li', {}, `${row.year}: ${num(row.count)} works · base ${num(row.previous)} · raw growth ${row.growth === null ? 'Not available' : signed(row.growth) + '%'}`));
    details.append(raw);
    p.node.append(details);
}
// Bubble map of countries; Collaboration leaves the home country out (partners), a journal page keeps it (contributors).
function collaborationMap(grid, { title = 'Partner country map', note, includeHome = false, unit } = {}) {
    const rows = data.country_map.filter(row => includeHome || row.id !== INSTITUTION.country_code);
    const p = panel(grid, title, note ?? `Every country or area other than ${homeCountry()} in the active filter. One work can count for several countries. Hover, focus or tap a bubble to see its data. Map interaction does not change the Explore the data filters.`, true);
    p.node.classList.add('world-map-panel');
    const draw = async () => {
        p.node.setAttribute('aria-busy', 'true');
        p.body.replaceChildren(el('div', { class: 'empty-state' }, 'Preparing the country map…'));
        try {
            if (!rows.length) { p.body.replaceChildren(); countryBubbleMap(p, rows, {}); return; }
            geographyPromise ||= getJSON('assets/world-map.json').catch(error => { geographyPromise = null; throw error; });
            const geography = await geographyPromise;
            if (!p.node.isConnected) return;
            p.body.replaceChildren();
            countryBubbleMap(p, rows, geography, unit ? { unit } : {});
        }
        catch {
            if (!p.node.isConnected) return;
            const retry = el('button', { type: 'button', class: 'button secondary' }, 'Reload map');
            retry.onclick = draw;
            p.body.replaceChildren(el('p', { class: 'empty-state' }, 'The local map data could not be loaded.'), retry);
        }
        finally { p.node.setAttribute('aria-busy', 'false'); }
    };
    draw();
}
function fwciTimeline(grid) {
    const rows = data.fwci_timeline, normalization = data.fwci_normalization;
    const p = panel(grid, 'FWCI timeline',
        `${scopeName[filter.scope]} · mean FWCI by publication year after date and metric eligibility checks. Dashed line: global benchmark FWCI 1.`, true);
    p.node.classList.add('fwci-panel');
    const status = row => row.status === 'small_sample' ? 'Small metric base' : row.status === 'no_metric' ? 'Not available' : decimal(row.fwci);
    const description = row => `${row.year}: mean ${status(row)}${row.status === 'valid' ? ' FWCI' : ''} · ${num(row.fwci_n)} of ${num(row.count)} date-eligible works · coverage ${pct(row.coverage)}${row.year >= data.current_year ? ' · Year not complete' : ''}${row.year + 3 >= data.current_year ? ' · Citation window not complete' : ''}`;
    const open = row => drill({ from: row.year, to: row.year, metric: 'fwci', fwciQuality: 'valid' });
    const firstEligible = rows.findIndex(row => row.status === 'valid');
    line(p, firstEligible < 0 ? [] : rows.slice(firstEligible), { value: 'fwci', label: 'Mean FWCI of eligible works', unit: 'FWCI', reference: 1, referenceLabel: 'FWCI 1 · fixed global benchmark', color: PALETTE[3], tooltip: description, onClick: open });
    p.node.append(el('p', { class: 'normalization-note' },
        `FWCI normalisation: ${num(normalization.excluded_count)} works are left out because of their dates and ${num(normalization.invalid_fwci_count)} invalid FWCI values are removed. The line and card scores are shown only for years with ≥ ${normalization.policy.min_works} works with the metric; small-base years are still listed in the notes. Zero is a valid value and high valid FWCI values are not capped. The general KPIs still follow the metadata and the active filter.`));
    const guide = el('div', { class: 'fwci-guide' });
    guide.append(el('strong', {}, 'Why is the FWCI benchmark 1?'), el('p', {},
        'This global benchmark is fixed. Any target chosen by the institution should be shown separately. The timeline groups snapshot scores by publication year; it is not a history of score changes between snapshots.'));
    fwciHelp(guide, { open: true, timeline: true });
    p.node.append(guide);
    const track = timelineTrack(p, 'FWCI timeline');
    for (const row of rows.filter(row => row.count > 0)) {
        const button = el('button', { class: `timeline-year fwci-year${row.year >= data.current_year ? ' partial' : ''}`, type: 'button', 'data-year': row.year, 'aria-label': description(row), title: description(row) });
        button.append(el('span', { class: 'timeline-date' }, String(row.year)), el('strong', { class: row.status !== 'valid' ? 'metric-unavailable' : '' }, row.status === 'valid' ? decimal(row.fwci) : '—'), el('span', {}, row.status === 'valid' ? 'mean FWCI' : status(row)),
            el('span', { class: 'timeline-growth' }, `Coverage ${pct(row.coverage)}`), el('small', {}, `${num(row.fwci_n)} of ${num(row.count)} works`));
        if (row.year >= data.current_year) button.append(el('small', {}, 'Year not complete'));
        if (row.year + 3 >= data.current_year) button.append(el('small', {}, 'Citation window not complete'));
        button.disabled = row.status !== 'valid';
        button.onclick = () => open(row);
        track.append(button);
    }
    const details = el('details', { class: 'normalization-details fwci-normalization-details' });
    details.append(el('summary', {}, 'FWCI filtering notes and raw numbers'));
    details.append(el('p', {}, `Dates are checked with the same rules as publication growth: missing/invalid year, before ${normalization.date_policy.first_year}, after the snapshot year, and the dates 1969-12-31/1970-01-01. This screens candidate anomalies; correct years are not guessed. The threshold of ${normalization.policy.min_works} works is a display policy, not a statistical test. ${num(normalization.small_sample_years)} years have a base of 1–${normalization.policy.min_works - 1} works with the metric.`));
    const reasons = { invalid_year: 'Missing/invalid year', before_institution: `Before ${normalization.date_policy.first_year}`, future_year: 'After the snapshot year', epoch_date: 'Epoch placeholder date' };
    const list = el('ul');
    for (const [key, label] of Object.entries(reasons)) list.append(el('li', {}, `${label}: ${num(normalization.excluded[key])} works.`));
    list.append(el('li', {}, `Negative/non-numeric/infinite FWCI: ${num(normalization.invalid_fwci_count)} values; missing FWCI on date-eligible works: ${num(normalization.missing_fwci_count)}.`));
    details.append(list);
    const raw = el('ul', { class: 'raw-growth-values raw-fwci-values' });
    for (const row of normalization.raw_rows.filter(row => row.count > 0)) raw.append(el('li', {}, `${row.year}: raw mean ${decimal(row.fwci)} FWCI · ${num(row.fwci_n)} of ${num(row.count)} works · coverage ${pct(row.coverage)}`));
    details.append(raw);
    p.node.append(details, el('p', { class: 'panel-note' }));
}
function annualFWCITable(container, rows) {
    const section = el('section', { class: 'panel table-panel annual-fwci' });
    section.append(el('h2', {}, 'Raw FWCI data by publication year'), el('p', { class: 'panel-note' },
        `${scopeName[filter.scope]}. Numbers before timeline filtering. Mean = sum of valid FWCI / number of works with a valid FWCI in that year. Zero counts; missing values are left out. This is the mean impact of works in the active scope, not a metric for journals published by ${home()}. The year in progress is not complete.`));
    fwciHelp(section);
    const wrap = el('div', { class: 'table-scroll' }), table = el('table', { 'aria-label': 'Annual FWCI' }), head = el('thead'), tr = el('tr');
    for (const label of ['Publication year', 'Works', 'Works with FWCI', 'FWCI coverage', 'Mean FWCI']) tr.append(el('th', { scope: 'col' }, label));
    head.append(tr);
    const body = el('tbody');
    for (const row of rows) {
        const item = el('tr'), year = el('td'), button = el('button', { class: 'work-title', type: 'button' }, `${row.year}${row.year === data.current_year ? ' (current)' : ''}`);
        button.onclick = () => drill({ from: row.year, to: row.year });
        year.append(button);
        item.append(year);
        for (const value of [num(row.count), num(row.fwci_n), pct(row.coverage), decimal(row.fwci)]) item.append(el('td', { class: 'num' }, value));
        body.append(item);
    }
    table.append(head, body);
    wrap.append(table);
    section.append(wrap);
    container.append(section);
}
function entityTable(container, kind) {
    const settings = {
        authors: { title: 'Top 500 authors', key: 'author', name: 'Author',
            note: `Sorted by the number of works with an authorship affiliated with ${home()} in the active filter. At most 500 profiles with an ID; 50 per page. Career numbers can include other affiliations and are shown separately.`,
            columns: [`${home()} works in filter`, `Citations to ${home()} works`, 'Career works', 'Career citations'],
            values: r => [num(r.count), num(r.citations), num(r.career_works), num(r.career_citations)] },
        partners: { title: 'Collaborating institutions', key: 'partner', name: 'Partner institution',
            note: `Every institution other than ${home()} observed on works in the active filter; 50 per page. One work can involve several partners. Click an institution to see the related works.`,
            columns: ['Country (ISO code)', 'Sector', 'Joint publications', 'Citations to joint works'],
            values: r => [r.metadata?.country || 'Not available', r.metadata?.type || 'Not available', num(r.count), num(r.citations)] },
        funders: { title: 'Funding organisations', key: 'funder', name: 'Funding organisation',
            note: 'Every funder recorded on works in the active scope; 50 per page. A work counts once per funder and can list several funders.',
            columns: ['Publications', 'Citations to funded works'], values: r => [num(r.count), num(r.citations)] },
        sources: { title: 'Metadata of every source in the filter', key: 'source', name: 'Source',
            note: `Every source with works in the active filter, not only the top 50; 50 per page. Share without ${home()} affiliation = works without a ${home()} authorship / all of the source's works in the filter × 100%. Unmapped affiliation metadata can affect this classification. APC prices are not institutional spending.`,
            columns: ['Type', 'ISSN', 'Works', `Share without ${home()} affiliation`, 'DOAJ', 'List APC (US$)'],
            values: r => { const s = r.metadata || {}; return [s.type || 'Not available', (s.issn || []).join(', ') || 'Not available', num(r.count), pct(r.count ? (r.count - r.local) / r.count * 100 : null), typeof s.doaj === 'boolean' ? (s.doaj ? 'Yes' : 'No') : 'Not available', decimal(s.apc_usd ?? null)]; } },
    };
    const config = settings[kind], section = el('section', { class: 'panel table-panel entity-table', 'data-kind': kind, 'aria-busy': 'true' });
    section.append(el('h2', {}, config.title), el('p', { class: 'panel-note' }, config.note));
    const form = el('form', { class: 'table-toolbar', role: 'search' }), search = el('input', { class: 'search-input', type: 'search', placeholder: 'Search a name or ID in the list', 'aria-label': `Search ${config.name.toLowerCase()}` }), submit = el('button', { type: 'submit', class: 'button secondary' }, 'Search');
    form.append(search, submit);
    const status = el('p', { class: 'panel-note', role: 'status', 'aria-live': 'polite' }, 'Loading the list from the snapshot…');
    const wrap = el('div', { class: 'table-scroll' }), table = el('table', { 'aria-label': config.title }), head = el('thead'), tr = el('tr'), body = el('tbody');
    for (const label of ['Rank', config.name, ...config.columns]) tr.append(el('th', { scope: 'col' }, label));
    head.append(tr);
    table.append(head, body);
    wrap.append(table);
    const pagination = el('div', { class: 'pagination' }), count = el('span'), buttons = el('div');
    const prev = el('button', { type: 'button' }, '← Previous'), next = el('button', { type: 'button' }, 'Next →'), last = el('button', { type: 'button' }, 'Last →');
    buttons.append(prev, next, last);
    pagination.append(count, buttons);
    section.append(form, status, wrap, pagination);
    container.append(section);
    let page = 0, query = '', lastPage = 0, sequence = 0;
    async function load(targetPage = 0) {
        const request = ++sequence;
        section.setAttribute('aria-busy', 'true');
        prev.disabled = next.disabled = last.disabled = true;
        status.textContent = 'Loading the list from the snapshot…';
        try {
            const result = await task('entities', { kind, search: query, page: targetPage });
            if (request !== sequence || !section.isConnected) return;
            page = result.page;
            lastPage = Math.max(0, Math.ceil(result.total / result.page_size) - 1);
            body.replaceChildren();
            for (const row of result.rows) {
                const item = el('tr'), name = el('td'), button = el('button', { class: 'work-title', type: 'button' }, row.name);
                button.onclick = () => kind === 'authors' ? openAuthor(row.id) : drill({ [config.key]: row.id });
                name.append(button);
                item.append(el('td', { class: 'num' }, num(row.rank)), name);
                for (const value of config.values(row)) item.append(el('td', {}, value));
                body.append(item);
            }
            if (!result.rows.length) {
                const row = el('tr');
                row.append(el('td', { colspan: String(config.columns.length + 2) }, 'No data matches the filter and search.'));
                body.append(row);
            }
            const first = result.total ? page * result.page_size + 1 : 0, end = Math.min((page + 1) * result.page_size, result.total);
            count.textContent = `${num(first)}–${num(end)} of ${num(result.total)}`;
            status.textContent = kind === 'authors'
                ? `Top ${num(Math.min(500, result.eligible))} profiles of ${num(result.eligible)} authors with an ID in the active filter${query ? ' · ' + num(result.total) + ' search results' : ''}.`
                : `${num(result.eligible)} ${kind === 'sources' ? 'sources' : kind === 'funders' ? 'funders' : 'partner institutions'} in the active filter${query ? ' · ' + num(result.total) + ' search results' : ''}.`;
            prev.disabled = page === 0;
            next.disabled = last.disabled = page >= lastPage;
        }
        catch (error) {
            if (request !== sequence || !section.isConnected) return;
            body.replaceChildren();
            count.textContent = '';
            status.textContent = error.message + ' Press Search to try again.';
        }
        finally {
            if (request === sequence) section.setAttribute('aria-busy', 'false');
        }
    }
    form.onsubmit = event => { event.preventDefault(); query = search.value.trim(); load(); };
    prev.onclick = () => load(page - 1);
    next.onclick = () => load(page + 1);
    last.onclick = () => load(lastPage);
    load();
}
function methodPanel(grid) {
    const p = panel(grid, 'Reading the data', 'Definitions, coverage and limitations.', true);
    p.body.className = 'method-grid';
    const rows = [['Consistent scopes', 'Affiliated, funded and published works are different sets. The extended corpus is not merged in without an explicit choice.'],
        ['Citations and time', 'Cumulative citations hold at the snapshot date. The publication year of a work differs from the year a citation was received.'],
        ['Normalised metrics', 'FWCI and percentiles are computed only for works with valid data. Coverage and denominators are always shown.'],
        ['Author profiles', 'Affiliations come from publications and can be mismatched. The number of profiles is not the number of active staff.'],
        ['SDGs and topics', 'Automatic classification. One work can carry several labels and category counts can overlap.'],
        ['Refresh and quality', 'The snapshot is refreshed after validation. The previous data is kept if a run fails.']];
    for (const [title, text] of rows) {
        const box = el('div', { class: 'method-item' });
        box.append(el('h3', {}, title), el('p', {}, text));
        if (title === 'Normalised metrics') fwciHelp(box);
        p.body.append(box);
    }
    p.node.append(el('p', { class: 'panel-note' }, `Snapshot ${manifest.updated_at}. ${manifest.authorships_refreshed_at?'Authorship metadata rechecked '+formatDate(manifest.authorships_refreshed_at)+'. ':''}open bibliographic metadata is CC0; document rights follow their original licenses. Network maps are limited to 300 nodes and 3,000 links.`));
}
// Shared work detail: tabs "Details" and "Citing works" for every module that opens a work.
let detailToken = 0;
const citingCache = new Map();
function workTabs(body) {
    const list = el('div', { class: 'work-tabs', role: 'tablist', 'aria-label': 'Publication detail sections' });
    const tabs = [['detail', 'Details'], ['citing', 'Citing works']].map(([key, label], i) =>
        el('button', { type: 'button', role: 'tab', id: `work-tab-${key}`, 'aria-controls': `work-panel-${key}`, 'aria-selected': String(i === 0), tabindex: i === 0 ? '0' : '-1' }, label));
    const panels = ['detail', 'citing'].map((key, i) => { const p = el('div', { role: 'tabpanel', id: `work-panel-${key}`, 'aria-labelledby': `work-tab-${key}`, tabindex: '0' }); p.hidden = i !== 0; return p; });
    const select = i => tabs.forEach((tab, j) => { tab.setAttribute('aria-selected', String(i === j)); tab.tabIndex = i === j ? 0 : -1; panels[j].hidden = i !== j; if (i === j) tab.focus(); });
    tabs.forEach((tab, i) => {
        tab.onclick = () => select(i);
        tab.onkeydown = e => { if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) { e.preventDefault(); select(e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length); } };
    });
    list.append(...tabs);
    body.append(list, ...panels);
    return { panel: panels[0], citingPanel: panels[1], citingTab: tabs[1] };
}
function sdgSection(w) {
    const box = el('section', { class: 'work-sdgs', 'aria-labelledby': 'work-sdg-title' }), policy = manifest.sdg || {};
    box.append(el('h3', { id: 'work-sdg-title' }, 'Sustainable Development Goals (SDGs)'));
    const goals = workSdgs(w);
    if (goals === null) box.append(el('p', {}, 'The SDG field is not available in this snapshot.'));
    else if (!goals.length) box.append(el('p', {}, 'No SDG labels are identified in the current data.'));
    else {
        const list = el('ul', { class: 'sdg-list' });
        for (const g of goals) {
            const button = el('button', { type: 'button', class: 'sdg-chip', 'data-sdg': g.id, title: 'Show other works with this SDG' }, `SDG ${g.number} · ${g.name}`);
            // Same drill as the SDG charts: keeps the journal page or author filter that is active.
            button.onclick = () => { $('detail-dialog').close(); drill({ sdg: g.id }); };
            const li = el('li'); li.append(button, el('span', { class: 'sdg-score' }, g.score === null ? 'score not available' : `confidence score ${decimal(g.score)}`)); list.append(li);
        }
        box.append(list);
    }
    const classifier = policy.classifier === 'v2026-10' ? 'classifier version of October 2026' : 'classifier version not recorded';
    box.append(el('p', { class: 'panel-note' }, `Automatic SDG classification · ${classifier}${policy.threshold ? ` · score threshold ${decimal(policy.threshold)}` : ''} · retrieved ${formatDate(policy.retrieved_at || manifest.updated_at)}${policy.scores === false || !w.sdg_scores ? ' · scores not stored in this snapshot' : ''}.`),
        el('p', { class: 'panel-note' }, 'Automatic classification from text metadata; not an assessment or verification of real impact on the SDGs. The score is the classifier\'s confidence, not a probability or a measure of contribution. A work can have zero, one or several goals.'));
    return box;
}
async function citingFor(id) {
    const info = manifest.files.citing;
    if (!info?.entries?.length) return { status: 'unavailable', rows: [] };
    const path = `data/citing/${info.large?.includes(id) ? 'w/' + id : citingShard(id)}.json`, entry = info.entries.find(e => e.path === path);
    if (!entry) return { status: info.status, retrieved_at: info.retrieved_at, rows: [] };
    if (!citingCache.has(path)) citingCache.set(path, getJSON(path).catch(error => { citingCache.delete(path); throw error; }));
    const shard = await citingCache.get(path);
    return { status: shard.status, retrieved_at: shard.retrieved_at, rows: (shard.cited[id] || []).map(i => Object.fromEntries(CITING_FIELDS.map((f, j) => [f, shard.works[i][j]]))) };
}
async function loadCiting(w, panel, tab, token) {
    panel.replaceChildren(el('p', { 'aria-live': 'polite' }, 'Loading citing works…'));
    if (!w.scopes.some(s => s === 'published' || s === 'affiliated')) {
        panel.replaceChildren(el('p', {}, `Citing works are prepared for works published by ${home()} and works affiliated with ${home()}.`));
        return;
    }
    let result;
    try { result = await citingFor(w.id); }
    catch { if (token === detailToken) panel.replaceChildren(el('p', { class: 'notice error' }, 'Citing works could not be loaded. Check the connection and open the work details again.')); return; }
    if (token !== detailToken) return;
    if (result.status === 'unavailable') { panel.replaceChildren(el('p', {}, 'Citing works are not available in this snapshot.')); return; }
    tab.textContent = `Citing works (${num(result.rows.length)})`;
    renderCiting(panel, w, result);
}
function renderCiting(panel, w, result) {
    const rows = result.rows, counts = el('div', { class: 'detail-grid' });
    for (const [label, value] of [['Cumulative citations', num(w.citations)], ['Citing works identified', num(rows.length)], ['Relation source', 'Reference lists']]) { const c = el('div'); c.append(el('small', {}, label), el('span', {}, value)); counts.append(c); }
    const status = result.status === 'stale' ? 'Citing data from the previous retrieval because the latest refresh failed' : result.status === 'sample' ? 'Test sample, not complete' : 'Complete for this snapshot';
    panel.replaceChildren(counts, el('p', { class: 'panel-note' }, `${status} · retrieved ${result.retrieved_at ? formatDate(result.retrieved_at) : 'date not recorded'}. A relation is recorded only when the citing work's reference list in the source metadata contains this work. The number of citing works can differ from cumulative citations because of retrieval timing and reference matching. The publication year of a citing work is not the citation year in the Citations per year chart.`));
    // Distinguish "no citations", "not in the local sample" and "cited but no citing work proven by a reference list".
    if (!rows.length) {
        const message = !w.citations ? 'This work has no citations in the current data.'
            : result.status === 'sample' ? `The source metadata records ${num(w.citations)} citations for this work, but it is not in the citing-data test sample. The full list is available after a full retrieval.`
            : `The source metadata records ${num(w.citations)} citations, but this retrieval found no citing work that can be proven through its reference list.`;
        panel.append(el('p', {}, message));
        return;
    }
    const toolbar = el('div', { class: 'table-toolbar' }), search = el('input', { class: 'search-input', type: 'search', placeholder: 'Search title, author or source', 'aria-label': 'Search citing works' });
    const order = el('select', { 'aria-label': 'Sort citing works' });
    for (const [v, l] of [['desc', 'Newest first'], ['asc', 'Oldest first']]) option(order, v, l);
    const shown = el('span', { class: 'panel-note', role: 'status', 'aria-live': 'polite' });
    toolbar.append(search, order, shown);
    const wrap = el('div', { class: 'table-scroll' }), table = el('table', { class: 'citing-table', 'aria-label': 'Citing works' }), head = el('tr'), body = el('tbody');
    for (const [h, cls] of [['Year', 'num'], ['Citing work', ''], ['Source', ''], ['Authors', ''], ['Type', ''], ['Provenance', ''], ['Link', '']]) head.append(el('th', { scope: 'col', class: cls }, h));
    const thead = el('thead'); thead.append(head); table.append(thead, body); wrap.append(table);
    const more = el('button', { type: 'button', class: 'button secondary' }, 'Load more');
    let limit = 50;
    const text = r => [r.title, r.source, ...(r.authors || [])].join(' ').toLocaleLowerCase('en');
    const draw = () => {
        const term = search.value.trim().toLocaleLowerCase('en'), dir = order.value === 'asc' ? 1 : -1;
        const list = rows.filter(r => !term || text(r).includes(term)).sort((a, b) => ((a.year ?? 0) - (b.year ?? 0)) * dir || String(a.title).localeCompare(String(b.title)));
        body.replaceChildren();
        for (const r of list.slice(0, limit)) {
            const authors = r.authors?.length ? r.authors.join('; ') + (r.author_count > r.authors.length ? ` and ${num(r.author_count - r.authors.length)} more` : '') : 'Not available';
            const link = safeURL(r.url) ? external('Open ↗', r.url) : safeURL(r.doi) ? external('DOI ↗', r.doi) : el('span', {}, 'Not available');
            const tr = el('tr', { 'data-citing-id': r.id });
            tr.append(el('td', { class: 'num' }, r.year ?? '—'), el('td', {}, r.title || 'Title not available'), el('td', {}, r.source || 'Not available'),
                el('td', {}, authors), el('td', {}, r.type || 'Not available'), el('td', {}, 'Reference list'));
            // el() takes text only, so the link element is appended to its cell.
            const cell = el('td'); cell.append(link); tr.append(cell);
            body.append(tr);
        }
        if (!list.length) { const tr = el('tr'); tr.append(el('td', { colspan: '7' }, 'No citing works match.')); body.append(tr); }
        shown.textContent = `Showing ${num(Math.min(limit, list.length))} of ${num(list.length)}${term ? ` search results (total ${num(rows.length)})` : ''}`;
        more.hidden = list.length <= limit;
    };
    search.oninput = () => { limit = 50; draw(); };
    order.onchange = () => { limit = 50; draw(); };
    more.onclick = () => { limit += 50; draw(); };
    panel.append(toolbar, wrap, more);
    draw();
}
async function openWork(id) {
    // Each opening gets a token, so a slower response for a previous work is never shown.
    const token = ++detailToken, dialog = $('detail-dialog');
    $('detail-body').replaceChildren(el('p', {}, 'Loading publication details…'));
    if (!dialog.open)
        dialog.showModal();
    try {
        const w = await task('detail', { id });
        if (token !== detailToken) return;
        if (!w)
            throw new Error('The work was not found in the loaded period.');
        const body = $('detail-body');
        body.replaceChildren(el('h2', {}, w.title));
        if (w.scopes.includes('audit') && !w.scopes.includes('affiliated'))
            body.append(el('p', { class: 'notice' }, `Affiliation audit candidate. Not confirmed as a ${home()} work.`));
        if (w.retracted)
            body.append(el('p', { class: 'notice error' }, 'The metadata carries a retraction flag. Check the source and context before using this work.'));
        body.append(el('p', {}, `${w.source_name || 'Unknown source'} · ${w.year || 'Unknown year'} · ${w.type}`));
        const { panel, citingPanel, citingTab } = workTabs(body);
        loadCiting(w, citingPanel, citingTab, token);
        const details = el('div', { class: 'detail-grid' });
        for (const [label, value] of [['Cumulative citations', num(w.citations)], ['FWCI', decimal(w.fwci)], ['Access status', w.oa_status], ['Main topic', w.topic_name || 'Not available'], ['DOI', w.doi || 'Not available'], ['Scope', w.scopes.map(s => scopeName[s] || 'Audit candidate').join(' · ')]]) {
            const c = el('div');
            c.append(el('small', {}, label), el('span', {}, value));
            details.append(c);
        }
        panel.append(details);
        fwciHelp(panel, { work: true });
        panel.append(sdgSection(w));
        panel.append(el('h3', {}, `Authors and ${home()} affiliation`));
        const authors = el('ul', { class: 'detail-list' });
        for (const a of w.author_names) {
            const roles = `${a.home ? ' · ' + home() : ''}${a.position === 'first' ? ' · first author' : ''}${a.corresponding ? ' · corresponding' : ''}`;
            const li = el('li', {}, a.id && a.home ? roles : `${a.name || a.id}${roles}`);
            // Authors with an ID and an affiliated authorship link to their profile page.
            if (a.id && a.home) {
                const open = el('button', { type: 'button', class: 'author-link', 'data-author-profile': a.id, title: 'Open author profile' }, a.name || a.id);
                open.onclick = () => { $('detail-dialog').close(); openAuthor(a.id); };
                li.prepend(open);
            }
            if (a.orcid) {
                li.append(document.createTextNode(' · '), external('ORCID ↗', a.orcid));
            }
            if (a.institution_names?.length)
                li.append(el('div', { class: 'work-source' }, a.institution_names.join('; ')));
            authors.append(li);
        }
        panel.append(authors);
        if (w.funding.length)
            panel.append(el('p', {}, 'Recorded funders: ' + w.funding.filter(Boolean).map(f => f.name).join('; ')));
        if (w.award_details.length)
            panel.append(el('p', {}, 'Awards: ' + w.award_details.filter(Boolean).map(a => a.name).join('; ')));
        if (w.source_details) {
            const s = w.source_details, flag = v => typeof v === 'boolean' ? (v ? 'Yes' : 'No') : 'Not available';
            panel.append(el('p', {}, `Source metadata · ISSN: ${(s.issn || []).join(', ') || 'Not available'} · DOAJ: ${flag(s.doaj)} · OJS: ${flag(s.ojs)} · Source list APC: ${s.apc_usd === null || s.apc_usd === undefined ? 'Not available' : 'US$ ' + decimal(s.apc_usd)}.`));
        }
        if (w.apc_list || w.apc_paid)
            panel.append(el('p', {}, `List APC: ${w.apc_list?.value_usd === undefined ? 'Not available' : 'US$ ' + decimal(w.apc_list.value_usd)}. Estimated payment: ${w.apc_paid?.value_usd === undefined ? 'Not available' : 'US$ ' + decimal(w.apc_paid.value_usd)}. Provenance: ${w.apc_paid?.provenance || 'Not available'}. Not actual ${home()} spending.`));
        const links = el('div', { class: 'detail-links' });
        for (const [label, url] of [['DOI ↗', w.doi], ['Open copy ↗', w.oa_url]])
            if (safeURL(url)) {
                const a = external(label, url);
                a.classList.add('button', 'secondary');
                links.append(a);
            }
        panel.append(links);
        panel.append(el('h3', {}, 'Copy locations and versions'));
        const list = el('ul', { class: 'detail-list' });
        for (const l of w.locations) {
            const li = el('li', {}, `${l.version || 'Unknown version'} · ${l.license || 'Unknown license'} · `);
            li.append(external(l.source || 'Source page', l.url));
            if (safeURL(l.pdf)) {
                li.append(document.createTextNode(' · '), external('PDF ↗', l.pdf));
            }
            list.append(li);
        }
        panel.append(list, el('p', {}, `Data retrieved ${formatDate(manifest.updated_at)}. PDF and XML were not checked by downloading their content.`));
    }
    catch (e) {
        if (token === detailToken) $('detail-body').replaceChildren(el('p', {}, e.message));
    }
}
// Dates are shown in the institution's time zone, with its short zone name (for example WITA or GMT+8).
function formatDate(value) { return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: INSTITUTION.timezone, timeZoneName: 'short' }).format(new Date(value)); }
async function route() {
    const thisRender = ++renderID;
    readRoute();
    tablePage = 0;
    tableSort = 'citations';
    note('');
    const invalidYear = value => value !== '' && value !== undefined && (!Number.isInteger(Number(value)) || Number(value) < 1500 || Number(value) > 2100);
    if (invalidYear(filter.from) || invalidYear(filter.to) || (filter.from && filter.to && Number(filter.from) > Number(filter.to))) {
        destroyCharts();
        $('content').replaceChildren(el('div', { class: 'empty-state' }, 'Fix the year range to show data.'));
        $('content').setAttribute('aria-busy', 'false');
        note('Invalid year range. The start year must be less than or equal to the end year.', true);
        return;
    }
    $('content').setAttribute('aria-busy', 'true');
    if (!isDefault())
        note('Processing the snapshot for the selected filter. Details load only when needed.');
    try {
        if (currentModule === 'journals') {
            journalDataset = await getJournalDataset();
            if (thisRender !== renderID) return;
            if (filter.journal && !journalDataset?.journals.some(j => j.id === filter.journal))
                throw new Error('Journal not found in this snapshot. Go back to the Journals tab.');
        }
        if (filter.metricKind) {
            const year = Number(filter.metricYear), snapshotYear = snapshotYearOf(manifest);
            if (!METRIC_KINDS.includes(filter.metricKind) || !['numerator', 'denominator'].includes(filter.metricPart) ||
                !Number.isInteger(year) || year < snapshotYear - 6 || year > snapshotYear || filter.metricKind === 'fwci' && !filter.journal)
                throw new Error('Invalid metric context. Go back to the tab the metric came from.');
            const window = journalWindow(filter.metricKind, year);
            // A journal drill keeps only the journal and search; a citation drill keeps the active filter.
            filter = filter.journal
                ? { journal: filter.journal, scope: 'published', corpus: 'all', source: filter.journal, ...metricDrill(year, filter.metricKind, filter.metricPart, filter.journal), from: window.publication_from, to: window.publication_to, q: filter.q || '' }
                : { ...filter, from: window.publication_from, to: window.publication_to };
        }
        const result = await getSummary();
        if (thisRender !== renderID)
            return;
        // A profile exists only for authors with an affiliated authorship somewhere in the snapshot.
        if (authorPage() && !filter.from && !result.author_profile?.eligible) {
            destroyCharts();
            const box = el('div', { class: 'empty-state' }), go = el('button', { type: 'button', class: 'button secondary' }, 'Show this author\'s works in Publications');
            go.onclick = () => setHash('publications', { author: filter.author, scope: 'all', corpus: 'all' });
            box.append(el('p', {}, `No profile: author ${filter.author} has no ${home()}-affiliated work in this snapshot.`), go);
            $('content').replaceChildren(box);
            $('content').setAttribute('aria-busy', 'false');
            note('');
            return;
        }
        data = result;
        render();
        note('');
    }
    catch (e) {
        if (thisRender !== renderID)
            return;
        destroyCharts();
        $('content').replaceChildren(el('div', { class: 'empty-state' }, 'Data for this filter cannot be shown. Reload or reset the filters.'));
        note(e.message, true);
        $('content').setAttribute('aria-busy', 'false');
    }
}
const fileSlug = () => (home() || 'institution').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'institution';
async function exportData(type) {
    if (!manifest)
        return;
    const exportFilter = { ...filter }, button = $(type === 'csv' ? 'export-csv' : 'export-json');
    button.disabled = true;
    note('Preparing the export of every work that matches the filter…');
    try {
        const rows = await task('export',{format:type});
        if (type === 'json')
            downloadText(JSON.stringify({ metadata: { snapshot: manifest.updated_at, filter: exportFilter, source: 'Open bibliographic metadata', ror: manifest.institution.ror }, results: rows }, null, 2), `${fileSlug()}-publications.json`, 'application/json');
        else {
            const keys = Object.keys(rows[0] || { id: '', title: '', retrieved_at: '' });
            downloadText('\uFEFF' + [keys, ...rows.map(r => keys.map(k => r[k]))].map(r => r.map(csvCell).join(',')).join('\r\n'), `${fileSlug()}-publications.csv`, 'text/csv;charset=utf-8');
        }
        note('Export complete. The scope and snapshot date are included in the file.');
    }
    catch (e) {
        note(e.message, true);
    }
    finally {
        button.disabled = false;
    }
}
async function init() {
    document.documentElement.dataset.exportControls = EXPORT_CONTROLS ? 'visible' : 'hidden';
    // Pages cannot send frame-ancestors; a dashboard framed by another site is blanked to stop clickjacking and passing it off as theirs.
    try { if (window.top !== window.self) { document.documentElement.replaceChildren(); return; } } catch { document.documentElement.replaceChildren(); return; }
    document.documentElement.dataset.contentProtection = CONTENT_PROTECTION ? 'enabled' : 'disabled';
    if (CONTENT_PROTECTION) {
        document.addEventListener('contextmenu', event => {
            if (!event.target.closest('input,textarea,select,[contenteditable="true"]')) event.preventDefault();
        });
        // Copying and cutting page content is blocked; form fields (search, filters) keep normal editing.
        for (const type of ['copy', 'cut']) document.addEventListener(type, event => {
            if (!event.target.closest?.('input,textarea,select,[contenteditable="true"]')) event.preventDefault();
        });
        document.addEventListener('dragstart', event => {
            if (event.target.closest('img,svg,canvas')) event.preventDefault();
        });
        document.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && !event.altKey && ['s', 'p', 'u'].includes(event.key.toLowerCase())) {
                event.preventDefault();
                note('Save, print and view-source shortcuts are disabled on this dashboard.');
            }
        });
    }
    document.querySelector('.skip-link').onclick = event => {event.preventDefault();$('main').focus();$('main').scrollIntoView();};
    // Built after the manifest arrives: the Journals tab exists only when the institution has a publisher role.
    const buildNav = () => MODULES.forEach(([id, label, number], i) => { if (!moduleEnabled(id)) return; const a = el('a', { href: '#' + id, class: 'nav-link', 'data-module': id }); a.append(el('span', { class: 'nav-number', 'aria-hidden': 'true' }, icons[i]), el('span', {}, label)); a.onclick = e => { e.preventDefault(); if (!manifest)
        return; document.querySelector('.sidebar').classList.remove('open'); $('menu-toggle').setAttribute('aria-expanded', 'false'); // Every tab opens clean: its own default filters, nothing carried over (same as Reset all filters).
        topicGroup = ''; topicSubfield = ''; const previousHash = location.hash; setHash(id, moduleDefaults(id)); if (location.hash === previousHash) route(); }; $('navigation').append(a); });
    $('filters-form').onsubmit = e => { e.preventDefault(); if (!manifest)
        return; const next = { ...filter }; delete next.metricKind; delete next.metricPart; for (const [k, v] of new FormData(e.currentTarget))
        next[k] = v; setHash(currentModule, next); };
    $('reset').onclick = () => {
        topicGroup = '';
        topicSubfield = '';
        if (!manifest) return;
        const previousHash = location.hash;
        setHash(currentModule, journalPage() ? { journal: filter.journal } : authorPage() ? { author: filter.author } : moduleDefaults(currentModule));
        if (location.hash === previousHash) route();
    };
    $('menu-toggle').onclick = () => { const active = document.querySelector('.sidebar').classList.toggle('open'); $('menu-toggle').setAttribute('aria-expanded', String(active)); };
    $('close-detail').onclick = () => $('detail-dialog').close();
    $('detail-dialog').onclick = e => { if (e.target === $('detail-dialog')) {
        const r = e.target.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
            e.target.close();
    } };
    $('print').onclick = () => window.print();
    $('export-csv').onclick = () => exportData('csv');
    $('export-json').onclick = () => exportData('json');
    try {
        manifest = await getJSON('data/manifest.json');
        if (manifest.schema_version !== 1 || !manifest.complete)
            throw new Error('The snapshot is incomplete or its format is not supported.');
        setInstitution();
        buildNav();
        const age = (Date.now() - Date.parse(manifest.updated_at)) / 86400000;
        $('freshness').textContent = age > 10 ? 'Needs refresh' : 'Refreshed weekly';
        $('freshness').classList.toggle('stale', age > 10);
        $('freshness').title = formatDate(manifest.updated_at);
        $('snapshot-caption').textContent = `Snapshot ${formatDate(manifest.updated_at)}`;
        history = await getJSON(manifest.files.history.path);
        window.addEventListener('hashchange', route);
        await route();
    }
    catch (e) {
        note(e.message + ' Run the data collection and build first.', true);
        $('content').replaceChildren(el('div', { class: 'empty-state' }, 'No snapshot is available yet. No sample data is presented as real data.'));
        $('content').setAttribute('aria-busy', 'false');
    }
}
init();
