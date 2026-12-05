(() => {
  'use strict';

  const API = '/api';
  const el = (selector, root = document) => root.querySelector(selector);
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  let state = { revision: null, customers: [], serviceOrders: [], serviceSummaries: [], services: [], contacts: [] };
  const NO_RETURN_STORAGE_KEY = 'crm-no-return-v1';
  function loadNoReturnItems() {
    try {
      const parsed = JSON.parse(localStorage.getItem(NO_RETURN_STORAGE_KEY) || '[]');
      return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.key === 'string') : [];
    } catch (_) { return []; }
  }
  let noReturnItems = loadNoReturnItems();
  function saveNoReturnItems() {
    try { localStorage.setItem(NO_RETURN_STORAGE_KEY, JSON.stringify(noReturnItems)); }
    catch (_) { throw Error('Não foi possível guardar a lista “Contato sem retorno” neste navegador.'); }
  }
  function noReturnKey(source, item) {
    const customerId = String(item.customerId ?? item.id);
    if (source === 'Contatos via telefone' || source === 'Clientes sem OS') return `${source}|cliente|${customerId}`;
    return `${source}|${item.recordKind || 'order'}|${item.id}`;
  }
  function isNoReturn(source, item) {
    return noReturnItems.some(entry => entry.key === noReturnKey(source, item));
  }
  function moveToNoReturn(source, kind, item) {
    const key = noReturnKey(source, item);
    if (noReturnItems.some(entry => entry.key === key)) return;
    noReturnItems.push({ key, source, kind, customerId: String(item.customerId ?? item.id),
      recordId: String(item.id), recordKind: item.recordKind || '', movedAt: new Date().toISOString() });
    saveNoReturnItems();
    renderQueues();
  }
  function undoNoReturn(key) {
    noReturnItems = noReturnItems.filter(entry => entry.key !== key);
    saveNoReturnItems();
    renderQueues();
  }
  let loading = false;
  let channel;
  const requestKeys = new WeakMap();
  // Tentativas ficam no escopo da aba e sobrevivem a reloads.
  const pendingContactAttempts = new Map();
  const pendingStorageKey = identity => `crm-pending-action-v1:${encodeURIComponent(identity)}`;
  function readPendingAttempt(identity) {
    if (pendingContactAttempts.has(identity)) return pendingContactAttempts.get(identity);
    let raw;
    try { raw = sessionStorage.getItem(pendingStorageKey(identity)); }
    catch (_) { throw Error('Não foi possível recuperar a tentativa pendente desta aba. Não repita a ação antes de verificar o Histórico.'); }
    if (!raw) return null;
    let attempt;
    try { attempt = JSON.parse(raw); }
    catch (_) { throw Error('A tentativa pendente está ilegível. Verifique o Histórico antes de registrar outro contato.'); }
    if (!attempt || typeof attempt.key !== 'string' || typeof attempt.payload !== 'string') throw Error('A tentativa pendente está inválida. Verifique o Histórico antes de registrar outro contato.');
    pendingContactAttempts.set(identity, attempt);
    return attempt;
  }
  function savePendingAttempt(identity, attempt) {
    try { sessionStorage.setItem(pendingStorageKey(identity), JSON.stringify(attempt)); }
    catch (_) { throw Error('Não foi possível salvar a chave idempotente nesta aba; a ação não foi enviada.'); }
    pendingContactAttempts.set(identity, attempt);
  }
  function clearPendingAttempt(identity) {
    pendingContactAttempts.delete(identity);
    try { sessionStorage.removeItem(pendingStorageKey(identity)); } catch (_) { /* A chave expira ao fechar a sessão. */ }
  }
  async function postIdempotentAttempt(identity, path, payload) {
    const snapshot = JSON.stringify(payload);
    let attempt = readPendingAttempt(identity);
    if (attempt && attempt.payload !== snapshot) {
      throw Error('Há uma tentativa anterior sem confirmação nesta aba. Restaure exatamente os dados enviados antes de tentar novamente.');
    }
    if (!attempt) {
      attempt = { key: idempotencyKey(), payload: snapshot };
      savePendingAttempt(identity, attempt);
    }
    const result = await api(path, { method: 'POST', headers: { 'Idempotency-Key': attempt.key }, body: attempt.payload });
    clearPendingAttempt(identity);
    return result;
  }
  const postContactAttempt = (identity, payload) => postIdempotentAttempt(identity, '/contacts', payload);

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const dateISO = () => {
    const date = new Date();
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
    return date.toISOString().slice(0, 10);
  };
  const addDays = (value, days) => {
    if (!value) return '';
    const date = new Date(`${value}T00:00:00`);
    if (Number.isNaN(date.getTime())) return '';
    date.setDate(date.getDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const formatDate = value => value ? new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString('pt-BR') : '—';
  const formatDateTime = value => value ? new Date(value).toLocaleString('pt-BR') : '—';
  const idempotencyKey = () => crypto.randomUUID();
  const keyForButton = button => {
    if (!requestKeys.has(button)) requestKeys.set(button, idempotencyKey());
    return requestKeys.get(button);
  };
  const customer = id => state.customers.find(item => String(item.id) === String(id));
  const order = id => state.serviceOrders.find(item => String(item.id) === String(id));
  const summary = id => state.serviceSummaries.find(item => String(item.id) === String(id));
  const ordersForCustomer = id => state.serviceOrders.filter(item => String(item.customerId) === String(id));
  const summariesForCustomer = id => state.serviceSummaries.filter(item => String(item.customerId) === String(id));
  const serviceRecords = () => [
    ...state.serviceOrders.map(item => ({ ...item, recordKind: 'order' })),
    ...state.serviceSummaries.map(item => ({ ...item, orderNumber: '', recordKind: 'summary' }))
  ];
  const hasAnyServiceRecord = id => ordersForCustomer(id).length > 0 || summariesForCustomer(id).length > 0;
  const digits = value => String(value || '').replace(/\D/g, '');
  const validPhone = value => digits(value).length >= 8 && digits(value).length <= 15;
  const preferredPhone = person => validPhone(person?.phone) ? person.phone : validPhone(person?.altPhone) ? person.altPhone : '';
  const telHref = value => `tel:${String(value || '').replace(/[^\d+]/g, '')}`;
  const isUndone = contact => ['Retorno desfeito', 'desfeito'].includes(String(contact.status || ''));
  const hasResponse = contact => !isUndone(contact) && (
    ['concluído', 'concluido', 'atendida'].includes(String(contact.status || '').toLocaleLowerCase()) ||
    Boolean(String(contact.response || '').trim())
  );
  const isPhoneReturnMarked = contact => contact?.type === 'Ligação telefônica' && !isUndone(contact) &&
    normalizedStatus(contact.status) === 'concluido';
  const qualityReturnComplete = contact => contact?.type === 'Pesquisa de qualidade' && !isUndone(contact) &&
    ['concluído', 'concluido'].includes(normalizedStatus(contact.status)) && Boolean(String(contact.response || '').trim());
  const contactIsResolvedForQueue = (contact, type) => type === 'Ligação telefônica'
    ? isPhoneReturnMarked(contact)
    : type === 'Pesquisa de qualidade' ? qualityReturnComplete(contact) : hasResponse(contact);
  function pendingPayloadFor(identity) {
    try {
      const attempt = readPendingAttempt(identity);
      return attempt ? JSON.parse(attempt.payload) : null;
    } catch (_) { return null; }
  }

  function showError(message) {
    const node = el('#globalError');
    node.textContent = message;
    node.hidden = false;
    setTimeout(() => { node.hidden = true; }, 9000);
  }

  async function api(path, options = {}) {
    const headers = {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    };
    const response = await fetch(API + path, { ...options, headers });
    let data;
    try { data = await response.json(); } catch { data = {}; }
    if (!response.ok) throw Error(data.error || data.message || `Falha na solicitação (${response.status}).`);
    return data;
  }

  function mergeState(next) {
    if (!next || next.unchanged || !Array.isArray(next.customers)) return;
    if (String(state.revision) === String(next.revision)) return;
    state = {
      revision: next.revision,
      customers: next.customers || [],
      serviceOrders: next.serviceOrders || [],
      serviceSummaries: next.serviceSummaries || [],
      services: next.services || [],
      contacts: next.contacts || []
    };
    render();
    if (channel) channel.postMessage({ revision: next.revision });
    try { localStorage.setItem('crm-state-revision', String(next.revision)); } catch (_) { /* opcional */ }
  }

  async function sync() {
    if (loading) return;
    loading = true;
    try {
      const since = state.revision === null ? '' : `?since=${encodeURIComponent(state.revision)}`;
      mergeState(await api(`/state${since}`));
    } catch (error) {
      showError(`Não foi possível sincronizar os dados. ${error.message}`);
    } finally {
      loading = false;
    }
  }

  function answeredDuringCooldown(customerId) {
    const today = dateISO();
    const latestService = latestCompletedServiceForCustomer(customerId);
    return state.contacts.some(contact => {
      if (String(contact.customerId) !== String(customerId) || !hasResponse(contact) || (latestService && !contactForService(contact, latestService))) return false;
      return !contact.nextEligibility || contact.nextEligibility > today;
    });
  }

  function normalizedStatus(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();
  }

  function isCompletedService(item) {
    return ['concluida', 'concluido', 'completed', 'finalizado geral'].includes(normalizedStatus(item.status)) ||
      normalizedStatus(item.sourceStatus) === 'finalizado geral';
  }

  function activeQualityWindow(today = dateISO()) {
    // Janela única de transição: serviços de 01/07 a 30/11/2026.
    if (today >= '2026-07-01' && today <= '2026-11-30') return { start: '2026-07-01', end: '2026-11-30' };
    // A partir de 01/12/2026, ciclos consecutivos de quatro meses ancorados em dezembro.
    if (today < '2026-12-01') return null;
    const [year, month] = today.slice(0, 7).split('-').map(Number);
    const monthsFromStart = (year - 2026) * 12 + (month - 12);
    const startOffset = Math.floor(monthsFromStart / 4) * 4;
    const start = new Date(2026, 11 + startOffset, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 4, 0);
    const asISO = value => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    return { start: asISO(start), end: asISO(end) };
  }

  function qualityReturnCompleteForService(item) {
    return state.contacts.some(contact => String(contact.customerId) === String(item.customerId) &&
      contact.type === 'Pesquisa de qualidade' && contactForService(contact, item) && qualityReturnComplete(contact));
  }

  function qualityCycleWindows(today = dateISO()) {
    const current = activeQualityWindow(today);
    if (!current) return [];
    if (today < '2026-12-01') return [{ ...current, cycleId: 'transition' }];
    const previous = { start: '2026-07-01', end: '2026-11-30', cycleId: 'previous' };
    const hasPreviousPending = serviceRecords().some(item => {
      if (!isCompletedService(item) || !item.serviceDate) return false;
      const latest = latestCompletedServiceForCustomer(item.customerId);
      const serviceDate = String(item.serviceDate).slice(0, 10);
      return latest && String(latest.id) === String(item.id) && latest.recordKind === item.recordKind &&
        serviceDate >= previous.start && serviceDate <= previous.end && serviceDate <= today &&
        !qualityReturnCompleteForService(item);
    });
    return hasPreviousPending ? [previous, { ...current, cycleId: 'current' }] : [{ ...current, cycleId: 'current' }];
  }

  function isQualityOrder(item, windows = qualityCycleWindows()) {
    if (!isCompletedService(item) || !item.serviceDate) return false;
    const latest = latestCompletedServiceForCustomer(item.customerId);
    if (!latest || String(latest.id) !== String(item.id) || latest.recordKind !== item.recordKind) return false;
    const today = dateISO();
    const serviceDate = String(item.serviceDate).slice(0, 10);
    return serviceDate <= today && windows.some(window => serviceDate >= window.start && serviceDate <= window.end);
  }

  function contactForService(contact, item) {
    if (!item) return false;
    if (contact.serviceOrderId || contact.serviceSummaryId) {
      return item.recordKind === 'summary' ? String(contact.serviceSummaryId || '') === String(item.id) : String(contact.serviceOrderId || '') === String(item.id);
    }
    return String(contact.sentDate || '').slice(0, 10) >= String(item.serviceDate || '').slice(0, 10);
  }

  function pendingQualityContactForService(item) {
    return state.contacts.filter(contact => String(contact.customerId) === String(item.customerId) &&
      contact.type === 'Pesquisa de qualidade' && contactForService(contact, item) && !qualityReturnComplete(contact))
      .sort((a, b) => String(b.sentDate || '').localeCompare(String(a.sentDate || '')))[0] || null;
  }

  function lastCampaignContact(customerId, item) {
    return state.contacts.filter(contact => String(contact.customerId) === String(customerId) &&
      contact.type === 'Campanha de seis meses' && contactForService(contact, item))
      .sort((a, b) => String(b.sentDate || '').localeCompare(String(a.sentDate || '')))[0] || null;
  }

  function campaignRetryDate(customerId, item) {
    const last = lastCampaignContact(customerId, item);
    return last?.nextEligibility || (last?.sentDate ? addDays(String(last.sentDate).slice(0, 10), 30) : '');
  }

  function campaignRetryBlocked(customerId, item, today = dateISO()) {
    const last = lastCampaignContact(customerId, item);
    const retryDate = campaignRetryDate(customerId, item);
    return Boolean(last && !hasResponse(last) && retryDate && retryDate > today);
  }

  function isCampaignOrder(item) {
    if (!isCompletedService(item) || !item.serviceDate) return false;
    const latest = latestCompletedServiceForCustomer(item.customerId);
    if (!latest || String(latest.id) !== String(item.id) || latest.recordKind !== item.recordKind) return false;
    const cutoff = new Date(); cutoff.setHours(0,0,0,0); cutoff.setMonth(cutoff.getMonth()-6);
    if (new Date(`${String(item.serviceDate).slice(0,10)}T00:00:00`) > cutoff) return false;
    const last = lastCampaignContact(item.customerId, item);
    return !last || !hasResponse(last);
  }

  function render() {
    renderCustomers();
    renderServices();
    renderQueues();
    renderHistory();
    renderKpis();
  }

  function latestServiceForCustomer(customerId) {
    return [
      ...ordersForCustomer(customerId).map(item => ({ ...item, recordKind: 'order' })),
      ...summariesForCustomer(customerId).map(item => ({ ...item, recordKind: 'summary' }))
    ].sort((a, b) => String(b.serviceDate || '').localeCompare(String(a.serviceDate || '')))[0] || null;
  }

  function latestCompletedServiceForCustomer(customerId) {
    return serviceRecords().filter(item => String(item.customerId) === String(customerId) && isCompletedService(item))
      .sort((a, b) => String(b.serviceDate || '').localeCompare(String(a.serviceDate || '')))[0] || null;
  }

  function latestDirectoryContact(customerId) {
    return state.contacts.filter(item => String(item.customerId) === String(customerId) && !isUndone(item))
      .sort((a, b) => String(b.sentDate || '').localeCompare(String(a.sentDate || '')))[0] || null;
  }

  function matchesDirectorySource(person, source) {
    const contacts = state.contacts.filter(item => String(item.customerId) === String(person.id));
    if (source === 'quality') return contacts.some(item => item.type === 'Pesquisa de qualidade');
    if (source === 'campaign') return contacts.some(item => item.type === 'Campanha de seis meses');
    if (source === 'phone') return contacts.some(item => item.type === 'Ligação telefônica');
    if (source === 'no-os') return !hasAnyServiceRecord(person.id);
    if (source === 'history-os') return hasAnyServiceRecord(person.id);
    return true;
  }

  function renderCustomers() {
    const node = el('#customerList');
    const query = el('#clientDirectorySearch').value.trim().toLocaleLowerCase();
    const source = el('#clientDirectorySource').value;
    const status = el('#clientDirectoryStatus').value;
    const filtered = state.customers.filter(person => {
      const phone = preferredPhone(person);
      const latest = latestDirectoryContact(person.id);
      const completed = Boolean(latest && hasResponse(latest));
      const matchesStatus = status === 'all' ||
        (status === 'active' && !completed) || (status === 'completed' && completed) ||
        (status === 'has-phone' && Boolean(phone)) || (status === 'no-phone' && !phone);
      const lastService = latestServiceForCustomer(person.id);
      const searchable = [person.name, person.address, person.phone, person.altPhone, person.email,
        lastService?.service, lastService?.orderNumber, lastService?.serviceDate].join(' ').toLocaleLowerCase();
      return matchesStatus && matchesDirectorySource(person, source) && (!query || searchable.includes(query));
    });
    el('#clientDirectoryCount').textContent = `${filtered.length.toLocaleString('pt-BR')} de ${state.customers.length.toLocaleString('pt-BR')} clientes`;
    node.innerHTML = filtered.length ? filtered.map(person => {
      const phone = preferredPhone(person);
      const lastService = latestServiceForCustomer(person.id);
      const latest = latestDirectoryContact(person.id);
      const completed = Boolean(latest && hasResponse(latest));
      const badge = completed ? '<span class="badge completed">Concluído</span>' : '<span class="badge pending">Cadastro / aberto</span>';
      const serviceReference = lastService ? (lastService.recordKind === 'summary' ? 'Resumo · OS não informada' : `OS ${lastService.orderNumber || '—'}`) : 'Sem OS / serviço';
      const serviceMarkup = lastService ? `<strong>${escapeHtml(lastService.service || '—')}</strong><small>${escapeHtml(serviceReference)}</small>` : '<span>Sem serviço registrado</span>';
      const call = phone ? `<a class="action" href="${escapeHtml(telHref(phone))}">Usar telefone</a>` : '';
      const whatsapp = phone ? `<button type="button" class="action" data-client-whatsapp="${escapeHtml(person.id)}" data-phone="${escapeHtml(phone)}">WhatsApp</button>` : '';
      const pendingManual = state.contacts.filter(item => String(item.customerId) === String(person.id) && item.type === 'Contato manual' && !hasResponse(item))
        .sort((a, b) => String(b.sentDate || '').localeCompare(String(a.sentDate || '')))[0];
      const returnForm = `<label>Data do retorno<input type="date" class="directory-return-date" value="${dateISO()}"></label>
        <label class="wide">Resposta do cliente<textarea class="directory-response" maxlength="1000"></textarea></label>
        <label class="wide">Observação<textarea class="directory-note" maxlength="10000"></textarea></label>
        <button type="button" class="secondary" ${pendingManual ? `data-client-return="${escapeHtml(pendingManual.id)}"` : `data-client-new-return="${escapeHtml(person.id)}"`}>Marcar retorno</button>`;
      return `<li class="client-directory-row" data-client-row="${escapeHtml(person.id)}"><div class="client-row-main">
        <div class="client-list-cell client-name"><strong>${escapeHtml(person.name || '—')}</strong>${badge}</div>
        <div class="client-list-cell">${escapeHtml(person.address || '—')}</div>
        <div class="client-list-cell">${escapeHtml(phone || '—')}${person.altPhone && person.altPhone !== phone ? `<small>Alternativo: ${escapeHtml(person.altPhone)}</small>` : ''}</div>
        <div class="client-list-cell">${escapeHtml(person.email || '—')}</div>
        <div class="client-list-cell">${serviceMarkup}</div>
        <div class="client-list-cell">${formatDate(lastService?.serviceDate)}</div>
        <div class="client-list-cell client-actions">${whatsapp}${call}
          <button type="button" class="action" data-edit-customer="${escapeHtml(person.id)}">Editar</button>
          <button type="button" class="action" data-client-register-service="${escapeHtml(person.id)}">Registrar serviço</button>
          <button type="button" class="action" data-client-view-services="${escapeHtml(person.id)}">Ver OS</button></div></div>
        <details class="client-row-workflow"><summary>Marcar contato / retorno</summary><div class="client-row-workflow-panel">
          <label>Data do contato<input type="date" class="directory-sent-date" value="${dateISO()}"></label>
          <label>Canal<select class="directory-channel" required><option value="" selected>Selecione o canal</option><option>WhatsApp</option><option>Telefone</option><option>Pesquisa</option><option>Outro</option></select></label>
          <button type="button" class="primary" data-client-send="${escapeHtml(person.id)}">Marcar envio</button>${returnForm}
          <span class="notice" aria-live="polite"></span></div></details>
      </li>`;
    }).join('') : '<li class="empty-state">Nenhum cliente encontrado.</li>';
  }

  function serviceStatusLabel(value) {
    const normalized = normalizedStatus(value);
    if (['completed', 'concluida', 'concluido', 'finalizado geral'].includes(normalized)) return 'Concluída';
    if (['in_progress', 'em andamento'].includes(normalized)) return 'Em andamento';
    if (['needs_review', 'recebida', 'validada', 'em aberto', 'pre-recebida', 'voltar com pecas'].includes(normalized)) return 'Aguardando revisão';
    return value || '—';
  }

  function renderServices() {
    const node = el('#serviceCatalog');
    const groups = Array.isArray(window.OFFICIAL_SERVICE_CATALOG) ? window.OFFICIAL_SERVICE_CATALOG : [];
    node.innerHTML = groups.length ? groups.map(group => {
      const items = group.items.map(item => {
        const priceGrid = Array.isArray(item.prices) ? `<div class="catalog-price-grid">${item.prices.map((price, index) => `
          <div class="catalog-price-cell"><small>${escapeHtml(group.paymentLabels?.[index] || `Valor ${index + 1}`)}</small><strong>${escapeHtml(price)}</strong></div>`).join('')}</div>` : '';
        const simplePrice = item.priceText ? `<div class="catalog-price-text"><span>Valor da tabela</span><strong>${escapeHtml(item.priceText)}</strong></div>` : '';
        return `<li class="catalog-item" data-catalog-item="${escapeHtml(item.name)}"><div class="catalog-item-copy"><h3>${escapeHtml(item.name)}</h3>${item.detail ? `<p>${escapeHtml(item.detail)}</p>` : ''}</div>${priceGrid}${simplePrice}</li>`;
      }).join('');
      const notes = group.notes?.length ? `<div class="catalog-notes">${group.notes.map(note => `<p>${escapeHtml(note)}</p>`).join('')}</div>` : '';
      const kindLabel = group.kind === 'rental' ? 'Locação' : 'Serviço';
      return `<section class="catalog-category" data-catalog-category="${escapeHtml(group.category)}" data-catalog-kind="${escapeHtml(group.kind || 'service')}">
        <div class="catalog-category-heading"><h2>${escapeHtml(group.category)}</h2><span class="badge">${kindLabel}</span></div>
        <ul class="catalog-items">${items}</ul>${notes}</section>`;
    }).join('') : '<div class="empty-state">O catálogo oficial não está disponível nesta prévia.</div>';
  }

  function renderOperationalHistory() {
    const orderNode = el('#orderRecordList');
    const summaryNode = el('#summaryRecordList');
    const orders = state.serviceOrders;
    const summaries = state.serviceSummaries;
    orderNode.innerHTML = orders.length ? orders.map(item => {
      const person = customer(item.customerId) || {};
      return `<li class="contact-card"><div class="contact-title">${escapeHtml(person.name || '—')} <span class="badge">OS ${escapeHtml(item.orderNumber)}</span></div><div class="contact-details"><span>${escapeHtml(item.service || '—')}</span><span>${formatDate(item.serviceDate)}</span><span>${escapeHtml(item.technician || '—')}</span><span>${escapeHtml(serviceStatusLabel(item.status))}</span></div></li>`;
    }).join('') : '<li class="empty-state">Nenhuma OS cadastrada.</li>';
    summaryNode.innerHTML = summaries.length ? summaries.map(item => {
      const person = customer(item.customerId) || {};
      return `<li class="contact-card"><div class="contact-title">${escapeHtml(person.name || '—')} <span class="badge">Resumo · OS não informada</span></div><div class="contact-details"><span>${escapeHtml(item.service || '—')}</span><span>${formatDate(item.serviceDate)}</span><span>${escapeHtml(item.technician || '—')}</span><span>${escapeHtml(serviceStatusLabel(item.status))}</span></div></li>`;
    }).join('') : '<li class="empty-state">Nenhum resumo de serviço cadastrado.</li>';
  }

  function contactWorkflow(item, type, source) {
    const existingQualityContact = type === 'Pesquisa de qualidade' ? pendingQualityContactForService(item) : null;
    if (existingQualityContact) {
      const status = isUndone(existingQualityContact) ? 'Retorno desfeito — continua pendente' : (existingQualityContact.status || 'Aguardando retorno');
      return `<div class="workflow"><strong>Contacto já registado</strong><div class="contact-details"><span>Data do envio: ${formatDate(existingQualityContact.sentDate)}</span><span>Status: ${escapeHtml(status)}</span></div><small>Use o botão manual para novo contacto e o formulário abaixo para registar o retorno. Este registo será atualizado, sem duplicação.</small></div>`;
    }
    const isPhone = type === 'Ligação telefônica';
    const identity = `service-contact:${item.id}:${type}:${source}`;
    const saved = pendingPayloadFor(identity);
    const retryBlocked = type === 'Campanha de seis meses' && campaignRetryBlocked(item.customerId, item) && !saved;
    const retryDate = retryBlocked ? campaignRetryDate(item.customerId, item) : '';
    const channelValue = isPhone ? 'Telefone' : (saved?.channel || 'WhatsApp');
    const channelField = isPhone
      ? `<label>Canal<input data-f="channel" value="Telefone" readonly></label>`
      : `<label>Canal<select data-f="channel">${['WhatsApp','Telefone','Pesquisa','Outro'].map(value => `<option${channelValue === value ? ' selected' : ''}>${value}</option>`).join('')}</select></label>`;
    const outcomeValue = saved?.status === 'Atendida' ? 'Atendida' : 'Não atendida';
    const outcomeField = isPhone
      ? `<label>Resultado da ligação<select data-f="outcome"><option${outcomeValue === 'Não atendida' ? ' selected' : ''}>Não atendida</option><option${outcomeValue === 'Atendida' ? ' selected' : ''}>Atendida</option></select></label>` : '';
    return `<div class="workflow"><strong>Registrar ${escapeHtml(type.toLocaleLowerCase())}</strong><div class="workflow-grid">
      <label>Data do contato<input type="date" data-f="sentDate" value="${escapeHtml(saved?.sentDate || dateISO())}"></label>${channelField}${outcomeField}
      <label>Data do retorno<input type="date" data-f="returnDate" value="${escapeHtml(saved?.returnDate || '')}"></label>
      <label class="wide">Resposta do cliente<textarea data-f="response" maxlength="1000">${escapeHtml(saved?.response || '')}</textarea></label>
      <label class="wide">Observação<textarea data-f="note" maxlength="10000">${escapeHtml(saved?.note || '')}</textarea></label>
      <button type="button" class="primary" data-save-contact="${escapeHtml(item.id)}" data-record-kind="${escapeHtml(item.recordKind || 'order')}" data-type="${escapeHtml(type)}" data-source="${escapeHtml(source)}" ${retryBlocked ? 'disabled title="A próxima tentativa manual ainda não está liberada."' : ''}>${retryBlocked ? `Próxima tentativa ${formatDate(retryDate)}` : saved ? 'Retentar envio pendente' : 'Registrar contato'}</button>
      <span class="notice" aria-live="polite"></span></div></div>`;
  }

  function hasNoOsReturn(personId) {
    return state.contacts.some(c => String(c.customerId) === String(personId) && ['Contato sem OS','Clientes sem OS','Cliente sem OS'].includes(c.type) && hasResponse(c));
  }

  function isNoOsEligible(person) {
    return !hasAnyServiceRecord(person.id) && !hasNoOsReturn(person.id);
  }

  function buildReturnPatch(contact, values) {
    const responseText = String(values.response || '').trim();
    const noteText = String(values.note || '').trim();
    if (!responseText && !noteText) throw Error('Informe uma resposta ou uma observação.');
    const manualPhoneReturn = contact.type === 'Ligação telefônica';
    const markedReturn = Boolean(responseText) || manualPhoneReturn;
    const returnDate = markedReturn ? (values.returnDate || dateISO()) : (contact.returnDate || '');
    return {
      response: responseText || contact.response || '',
      note: noteText || contact.note || '',
      returnDate,
      status: markedReturn ? 'Concluído' : contact.status,
      nextEligibility: responseText ? addDays(returnDate, 30) : contact.nextEligibility
    };
  }

  function pendingReturnMarkup(item, type) {
    const contact = state.contacts.filter(c => String(c.customerId) === String(item.customerId) && c.type === type && (type === 'Ligação telefônica' || contactForService(c, item)) && !contactIsResolvedForQueue(c, type))
      .sort((a,b) => String(b.sentDate || '').localeCompare(String(a.sentDate || '')))[0];
    const action = contact ? `data-queue-return="${escapeHtml(contact.id)}"` : `data-queue-new-return="${escapeHtml(item.id)}" data-record-kind="${escapeHtml(item.recordKind || 'order')}" data-type="${escapeHtml(type)}"` ;
    return `<div class="workflow"><div class="workflow-grid"><label>Data do retorno<input type="date" data-queue-return-date value="${dateISO()}"></label><label class="wide">Resposta<textarea data-queue-response maxlength="1000"></textarea></label><label class="wide">Observação<textarea data-queue-note maxlength="10000"></textarea></label><button type="button" class="secondary" ${action}>Marcar retorno</button><span class="notice" aria-live="polite"></span></div></div>`;
  }

  function noReturnAction(entry, undo = false) {
    return undo
      ? `<button type="button" class="action" data-no-return-undo="${escapeHtml(entry.key)}">Desfazer</button>`
      : `<button type="button" class="action" data-no-return="${escapeHtml(entry.key)}" data-no-return-source="${escapeHtml(entry.source)}" data-no-return-kind="${escapeHtml(entry.kind)}" data-no-return-customer="${escapeHtml(entry.customerId)}" data-no-return-id="${escapeHtml(entry.recordId)}" data-no-return-record-kind="${escapeHtml(entry.recordKind)}">Sem retorno</button>`;
  }

  function makeCard(item, kind, source, qualityCycle = null, inNoReturn = false, originalSource = source) {
    const person = customer(item.customerId) || {};
    const phone = preferredPhone(person);
    const type = kind === 'quality' ? 'Pesquisa de qualidade' : kind === 'campaign' ? 'Campanha de seis meses' : 'Ligação telefônica';
    const serviceReference = item.recordKind === 'summary' ? 'Resumo · OS não informada' : `OS ${item.orderNumber || '—'}`;
    const call = phone ? `<a class="action" href="${escapeHtml(telHref(phone))}" aria-label="Ligar ${escapeHtml(phone)}">Ligar</a>` : '';
    let whatsapp = '';
    if (kind === 'quality' && phone) {
      const text = `Olá, ${person.name}! Tudo bem? 😊 Aqui é a Renata, da Conceito Ar Condicionado. Estou passando para saber como ficou o serviço de ${item.service}, realizado no dia ${formatDate(item.serviceDate)}. Ficou tudo como você esperava? Se puder, me conta por aqui. E, se tiver qualquer problema ou precisar de ajuda, estou à disposição. 💙 Obrigada!`;
      whatsapp = `<button type="button" class="action" data-whatsapp="${escapeHtml(item.id)}" data-text="${escapeHtml(text)}" data-phone="${escapeHtml(phone)}">Abrir WhatsApp</button>`;
    }
    const keyItem = kind === 'phone' ? { ...item, customerId: item.customerId } : item;
    const action = inNoReturn
      ? noReturnAction({ key: noReturnKey(originalSource, keyItem) }, true)
      : noReturnAction({ key: noReturnKey(source, keyItem), source, kind, customerId: item.customerId, recordId: item.id, recordKind: item.recordKind || '' });
    const origin = inNoReturn ? `<span class="no-return-origin">Origem: ${escapeHtml(originalSource)}</span>` : '';
    return `<article class="contact-card"${kind === 'quality' && qualityCycle ? ` data-quality-cycle="${escapeHtml(qualityCycle.cycleId)}"` : ''}><div class="contact-head"><div>
      <div class="contact-title">${escapeHtml(person.name || '')} <span class="badge">${escapeHtml(type)}</span></div>
      <div class="contact-details"><span><strong>${escapeHtml(serviceReference)}:</strong> ${escapeHtml(item.service)} · ${formatDate(item.serviceDate)}</span><span><strong>Técnico:</strong> ${escapeHtml(item.technician || '—')} · ${escapeHtml(serviceStatusLabel(item.status))}</span>${kind === 'campaign' && campaignRetryDate(item.customerId, item) ? `<span>Próxima tentativa sugerida: ${formatDate(campaignRetryDate(item.customerId, item))}</span>` : ''}<span>Telefone: ${escapeHtml(phone || '—')}</span>${origin}</div>
      </div><div class="row-actions">${call}${whatsapp}${action}</div></div>${contactWorkflow(item, type, source)}${pendingReturnMarkup(item, type)}</article>`;
  }

  function makeNoOsCard(person, inNoReturn = false, originalSource = 'Clientes sem OS') {
    const pending = state.contacts.filter(c => String(c.customerId) === String(person.id) && ['Contato sem OS','Clientes sem OS','Cliente sem OS'].includes(c.type) && !hasResponse(c))
      .sort((a,b) => String(b.sentDate || '').localeCompare(String(a.sentDate || '')))[0];
    const phone = preferredPhone(person);
    const wa = phone ? `<button type="button" class="action" data-client-whatsapp="${escapeHtml(person.id)}" data-phone="${escapeHtml(phone)}">Abrir WhatsApp</button>` : '';
    const call = phone ? `<a class="action" href="${escapeHtml(telHref(phone))}" aria-label="Ligar ${escapeHtml(phone)}">Ligar</a>` : '';
    const action = inNoReturn
      ? noReturnAction({ key: noReturnKey(originalSource, person) }, true)
      : noReturnAction({ key: noReturnKey('Clientes sem OS', person), source: 'Clientes sem OS', kind: 'no-os', customerId: person.id, recordId: person.id, recordKind: '' });
    const origin = inNoReturn ? `<span class="no-return-origin">Origem: ${escapeHtml(originalSource)}</span>` : '';
    return `<article class="contact-card noos-card"><div class="contact-head"><div><div class="contact-title">${escapeHtml(person.name)} <span class="badge pending">● Pendente</span></div></div></div><div class="noos-actions">${call}${wa}${action}</div><div class="contact-details noos-meta"><span><strong>Telefone:</strong> ${escapeHtml(phone || '—')}</span><span><strong>Canal:</strong> ${escapeHtml(pending?.channel || 'Não informado')}</span><span><strong>Próximo contato:</strong> ${formatDate(pending?.nextEligibility || '')}</span><span><strong>OS:</strong> Não informada</span>${origin}</div><div class="workflow noos-workflow"><strong>Acompanhamento do contato</strong><label>Canal do contato<select data-noos-channel><option${pending?.channel === 'Não informado' ? ' selected' : ''}>Não informado</option><option${pending?.channel === 'WhatsApp' ? ' selected' : ''}>WhatsApp</option><option${pending?.channel === 'Telefone' ? ' selected' : ''}>Telefone</option><option${pending?.channel === 'Outro' ? ' selected' : ''}>Outro</option></select></label><div class="noos-status">Status: ${pending?.status || 'Aguardando envio'}<br><small>Sem OS associada.</small></div><label>Data do envio (registro)<input type="date" data-noos-date value="${pending?.sentDate || dateISO()}"></label><label>Data do retorno<input type="date" data-noos-return-date value="${pending?.returnDate || dateISO()}"></label><label class="wide">Comentário/resposta do cliente<textarea data-noos-response maxlength="1000" placeholder="Registre aqui o que a pessoa respondeu."></textarea></label><div class="noos-buttons"><button type="button" class="secondary" data-noos-send="${escapeHtml(person.id)}">Marcar envio</button>${pending ? `<button type="button" class="primary" data-noos-return="${escapeHtml(pending.id)}">Marcar retorno</button>` : `<button type="button" class="primary" data-noos-new-return="${escapeHtml(person.id)}">Marcar retorno</button>`}</div><span class="notice" aria-live="polite"></span></div></article>`;
  }

  function renderNoReturnQueue() {
    const cards = noReturnItems.map(entry => {
      if (entry.kind === 'no-os') {
        const person = customer(entry.customerId);
        return person ? makeNoOsCard(person, true, entry.source) : '';
      }
      if (entry.kind === 'phone') {
        const person = customer(entry.customerId);
        if (!person) return '';
        const service = entry.recordKind
          ? serviceRecords().find(item => String(item.id) === entry.recordId && String(item.recordKind) === String(entry.recordKind))
          : null;
        const item = service || { id: person.id, customerId: person.id, service: 'Sem serviço', serviceDate: '', technician: '', status: '', recordKind: 'none' };
        return makeCard(item, 'phone', entry.source, null, true, entry.source);
      }
      const record = serviceRecords().find(item => String(item.id) === entry.recordId && String(item.recordKind) === String(entry.recordKind));
      if (!record) return '';
      return makeCard(record, entry.kind, entry.source, null, true, entry.source);
    }).filter(Boolean);
    el('#noReturnQueue').innerHTML = cards.length ? cards.join('') : '<div class="empty-state">Nenhum contato foi movido para esta lista.</div>';
  }

  function renderQueues() {
    const window = activeQualityWindow();
    el('#qualityCycleLabel').textContent = window ? `${formatDate(window.start)} a ${formatDate(window.end)}` : 'fora do ciclo definido';
    const qualityWindows = qualityCycleWindows();
    const backlogWindow = qualityWindows.find(item => item.cycleId === 'previous');
    const backlogLabel = el('#qualityBacklogCycleLabel');
    backlogLabel.hidden = !backlogWindow;
    backlogLabel.textContent = backlogWindow ? `Pendências do ciclo anterior: ${formatDate(backlogWindow.start)} a ${formatDate(backlogWindow.end)}.` : '';
    const records = serviceRecords();
    const quality = records.filter(item => isQualityOrder(item, qualityWindows) && !qualityReturnCompleteForService(item) && !isNoReturn('Pesquisa de qualidade', item));
    const qualityMarkup = qualityWindows.map(cycle => {
      const cycleRecords = quality.filter(item => {
        const serviceDate = String(item.serviceDate || '').slice(0, 10);
        return serviceDate >= cycle.start && serviceDate <= cycle.end;
      });
      const heading = cycle.cycleId === 'previous' ? 'Pendências do ciclo anterior' : cycle.cycleId === 'current' ? 'Ciclo atual' : 'Ciclo de pesquisa';
      const cards = cycleRecords.length ? cycleRecords.map(item => makeCard(item, 'quality', 'Pesquisa de qualidade', cycle)).join('') : '<div class="empty-state">Nenhum cliente pendente neste ciclo.</div>';
      return `<section class="quality-cycle-group" data-quality-cycle-group="${escapeHtml(cycle.cycleId)}"><h2>${heading} · ${formatDate(cycle.start)} a ${formatDate(cycle.end)}</h2>${cards}</section>`;
    }).join('');
    el('#qualityQueue').innerHTML = qualityMarkup || '<div class="empty-state">Nenhum ciclo de pesquisa ativo neste momento.</div>';
    const campaigns = records.filter(item => isCampaignOrder(item) && !isNoReturn('Campanha de seis meses', item));
    el('#campaignQueue').innerHTML = campaigns.length ? campaigns.map(item => makeCard(item, 'campaign', 'Campanha de seis meses')).join('') : '<div class="empty-state">Nenhum cliente pendente nesta lista.</div>';
    const phonePeople = state.customers.filter(person => !state.contacts.some(c => String(c.customerId) === String(person.id) && isPhoneReturnMarked(c)) && !isNoReturn('Contatos via telefone', { id: person.id, customerId: person.id }));
    el('#phoneQueue').innerHTML = phonePeople.length ? phonePeople.map(person => { const service = latestServiceForCustomer(person.id); return service ? makeCard(service, 'phone', 'Contatos via telefone') : makeCard({ id: person.id, customerId: person.id, service: 'Sem serviço', serviceDate: '', technician: '', status: '', recordKind: 'none' }, 'phone', 'Contatos via telefone'); }).join('') : '<div class="empty-state">Nenhum cliente pendente nesta lista.</div>';
    const withoutOrders = state.customers.filter(person => isNoOsEligible(person) && !isNoReturn('Clientes sem OS', person));
    el('#noOsQueue').innerHTML = withoutOrders.length ? withoutOrders.map(person => makeNoOsCard(person)).join('') : '<div class="empty-state">Nenhum cliente sem OS pendente.</div>';
    renderNoReturnQueue();
  }

  function fullContact(contact) {
    const person = customer(contact.customerId) || {};
    const serviceOrder = order(contact.serviceOrderId) || {};
    const serviceSummary = summary(contact.serviceSummaryId) || {};
    const isSummary = Boolean(contact.serviceSummaryId);
    return { ...contact, clientName: person.name || '—', phone: preferredPhone(person), orderNumber: isSummary ? 'Resumo · OS não informada' : (serviceOrder.orderNumber || '—'), service: serviceOrder.service || serviceSummary.service || '—', serviceDate: serviceOrder.serviceDate || serviceSummary.serviceDate || '', technician: serviceOrder.technician || serviceSummary.technician || '', recordKind: isSummary ? 'summary' : (contact.serviceOrderId ? 'order' : '') };
  }

  function filteredHistory() {
    const query = el('#search').value.toLocaleLowerCase();
    const type = el('#filterType').value;
    const month = el('#filterMonth').value;
    const view = el('#filterStatus').value;
    const historyComplete = contact => contact.type === 'Ligação telefônica' ? isPhoneReturnMarked(contact) : contact.type === 'Pesquisa de qualidade' ? qualityReturnComplete(contact) : hasResponse(contact);
    const matchesType = contact => {
      if (!type || type === 'all') return true;
      if (type === 'campaign') return contact.type === 'Campanha de seis meses';
      if (type === 'quality') return contact.type === 'Pesquisa de qualidade';
      if (type === 'phone') return contact.type === 'Ligação telefônica';
      if (type === 'whatsapp') return contact.type === 'WhatsApp' || contact.channel === 'WhatsApp';
      if (type === 'no-os') return ['clientes sem os', 'cliente sem os', 'contato sem os'].includes(normalizedStatus(contact.type)) || ['clientes sem os', 'cliente sem os'].includes(normalizedStatus(contact.source));
      return true;
    };
    const matchesView = contact => {
      if (!view || view === 'all') return true;
      if (view === 'undone') return isUndone(contact);
      if (view === 'completed') return historyComplete(contact);
      if (view === 'open') return !isUndone(contact) && !historyComplete(contact);
      return true;
    };
    return state.contacts.map(fullContact).filter(contact =>
      matchesType(contact) && matchesView(contact) &&
      (!month || String(contact.sentDate || '').startsWith(month) || String(contact.returnDate || '').startsWith(month)) &&
      (!query || [contact.clientName, contact.orderNumber, contact.service, contact.type, contact.channel, contact.response, contact.note, contact.status].join(' ').toLocaleLowerCase().includes(query))
    ).sort((a, b) => String(b.returnDate || b.sentDate).localeCompare(String(a.returnDate || a.sentDate)));
  }

  function renderHistory() {
    renderOperationalHistory();
    const rows = filteredHistory();
    const countNode = el('#historyCount');
    if (countNode) countNode.textContent = `${rows.length.toLocaleString('pt-BR')} ${rows.length === 1 ? 'contato' : 'contatos'}`;
    el('#historyRows').innerHTML = rows.map(contact => {
      const audit = (contact.audit || []).map(entry => `${escapeHtml(entry.action)} · ${escapeHtml(formatDateTime(entry.at || entry.date))}`).join('<br>');
      const call = contact.phone ? `<a class="action" href="${escapeHtml(telHref(contact.phone))}">Ligar</a>` : '';
      const returnButton = !['Concluído', 'Retorno desfeito'].includes(contact.status) ? `<button type="button" class="action" data-return="${escapeHtml(contact.id)}">Registrar retorno</button>` : '';
      const auditEntries = contact.audit || [];
      const latestAudit = auditEntries[auditEntries.length - 1]?.action;
      const completedReturn = normalizedStatus(contact.status) === 'concluido' && Boolean(String(contact.response || contact.note || '').trim());
      const undoButton = completedReturn && latestAudit !== 'undo' ? `<button type="button" class="action" data-undo="${escapeHtml(contact.id)}">Desfazer retorno</button>` : '';
      const redoButton = isUndone(contact) && latestAudit === 'undo' ? `<button type="button" class="action" data-redo="${escapeHtml(contact.id)}">Refazer retorno</button>` : '';
      return `<tr><td>${escapeHtml(contact.clientName)}</td><td>${escapeHtml(contact.orderNumber)}<small>${escapeHtml(contact.service)}</small></td>
        <td>${escapeHtml(contact.type)}<small>${escapeHtml(contact.channel || 'Não informado')}</small></td><td>${formatDate(contact.sentDate)}</td><td>${formatDate(contact.returnDate)}</td>
        <td>${escapeHtml(contact.response || contact.note || '—')}</td><td>${formatDate(contact.nextEligibility)}</td>
        <td>${escapeHtml(contact.status || 'Registrado')}<span class="audit">${audit}</span></td>
        <td><div class="row-actions"><button type="button" class="action" data-details="${escapeHtml(contact.id)}">Detalhes do serviço</button>${call}
          <button type="button" class="action" data-repeat-contact="${escapeHtml(contact.id)}">Novo contato</button>${returnButton}${undoButton}${redoButton}</div></td></tr>`;
    }).join('');
    el('#historyEmpty').hidden = rows.length > 0;
  }

  function renderKpis() {
    const today = dateISO();
    const month = today.slice(0, 7);
    const records = serviceRecords();
    const campaign = records.filter(isCampaignOrder).length;
    const qualityRecords = records.filter(item => isQualityOrder(item) && !qualityReturnCompleteForService(item));
    const quality = new Set(qualityRecords.map(item => String(item.customerId))).size;
    const withoutOrders = state.customers.filter(isNoOsEligible);
    const campaignCustomers = new Set(records.filter(isCampaignOrder).map(item => String(item.customerId))).size;
    const qualityCustomers = new Set(qualityRecords.map(item => String(item.customerId))).size;
    const phoneEligible = state.customers.filter(person => !state.contacts.some(c => String(c.customerId) === String(person.id) && isPhoneReturnMarked(c))).length;
    const campaignContacts = state.contacts.filter(contact => contact.type === 'Campanha de seis meses');
    const qualityContacts = state.contacts.filter(contact => contact.type === 'Pesquisa de qualidade');
    const phoneContacts = state.contacts.filter(contact => contact.type === 'Ligação telefônica');
    const noOsContacts = state.contacts.filter(contact =>
      ['clientes sem os', 'cliente sem os','contato sem os'].includes(normalizedStatus(contact.type)) ||
      ['clientes sem os', 'cliente sem os'].includes(normalizedStatus(contact.source))
    );
    const values = {
      pending: campaign + quality + withoutOrders.length,
      contacts: state.contacts.length,
      campaign,
      campaignCustomers,
      today: new Set(state.contacts.filter(contact => String(contact.sentDate || '').slice(0, 10) === today ).map(contact => contact.customerId)).size,
      month: new Set(state.contacts.filter(contact => String(contact.sentDate || '').startsWith(month) ).map(contact => String(contact.customerId))).size,
      campaignSent: campaignContacts.length,
      campaignDone: campaignContacts.filter(hasResponse).length,
      campaignWaiting: campaignContacts.filter(contact => !hasResponse(contact)).length,
      quality,
      qualityCustomers,
      qualitySent: qualityContacts.length,
      qualityDone: qualityContacts.filter(qualityReturnComplete).length,
      qualityWaiting: qualityContacts.filter(contact => !qualityReturnComplete(contact)).length,
      phoneEligible,
      phoneAttended: phoneContacts.filter(contact => !isUndone(contact) && ['atendida', 'concluido'].includes(normalizedStatus(contact.status))).length,
      phoneMissed: phoneContacts.filter(contact => normalizedStatus(contact.status) === 'nao atendida').length,
      phoneResponses: phoneContacts.filter(isPhoneReturnMarked).length,
      noOsEligible: withoutOrders.length,
      noOsSent: noOsContacts.length,
      noOsReturns: noOsContacts.filter(hasResponse).length
    };
    all('[data-kpi]').forEach(node => { node.textContent = values[node.dataset.kpi] ?? 0; });
  }

  function modal(title, fields, record, submit) {
    const fieldMarkup = fields.map(field => {
      const value = record?.[field.name] ?? field.value ?? '';
      const required = field.required ? 'required' : '';
      const wide = field.wide ? 'wide' : '';
      if (field.kind === 'textarea') return `<label class="${wide}">${escapeHtml(field.label)}<textarea name="${escapeHtml(field.name)}" ${required}>${escapeHtml(value)}</textarea></label>`;
      if (field.kind === 'select') {
        const options = (field.options || []).map(option => {
          const optionValue = Array.isArray(option) ? option[0] : option.value;
          const optionLabel = Array.isArray(option) ? option[1] : option.label;
          return `<option value="${escapeHtml(optionValue)}" ${String(optionValue) === String(value) ? 'selected' : ''}>${escapeHtml(optionLabel)}</option>`;
        }).join('');
        return `<label class="${wide}">${escapeHtml(field.label)}<select name="${escapeHtml(field.name)}" ${required}>${options}</select></label>`;
      }
      return `<label class="${wide}">${escapeHtml(field.label)}<input name="${escapeHtml(field.name)}" type="${escapeHtml(field.kind || 'text')}" ${required} value="${escapeHtml(value)}"></label>`;
    }).join('');
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    dialog.innerHTML = `<h2>${escapeHtml(title)}</h2><form><div class="form-grid">${fieldMarkup}</div><div class="notice" aria-live="polite"></div><div class="modal-actions"><button class="secondary" type="button" data-cancel>Cancelar</button><button class="primary" type="submit">Salvar</button></div></form>`;
    document.body.append(dialog);
    dialog.showModal();
    el('[data-cancel]', dialog).onclick = () => { dialog.close(); dialog.remove(); };
    el('form', dialog).onsubmit = async event => {
      event.preventDefault();
      const button = el('button[type="submit"]', dialog);
      const notice = el('.notice', dialog);
      button.disabled = true;
      try {
        await submit(Object.fromEntries(new FormData(event.currentTarget)));
        dialog.close();
        dialog.remove();
        await sync();
      } catch (error) {
        notice.textContent = error.message;
        button.disabled = false;
      }
    };
    return dialog;
  }

  const customerFields = [
    { name: 'name', label: 'Nome', required: true },
    { name: 'phone', label: 'Telefone principal' },
    { name: 'altPhone', label: 'Telefone alternativo' },
    { name: 'email', label: 'E-mail', kind: 'email' },
    { name: 'address', label: 'Endereço', wide: true }
  ];

  function openCustomer(person) {
    modal(person ? 'Editar cliente' : 'Cadastrar cliente', customerFields, person, async values => {
      if (person) await api(`/customers/${encodeURIComponent(person.id)}`, { method: 'PATCH', body: JSON.stringify(values) });
      else await api('/customers', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify(values) });
    });
  }

  async function saveDirectoryContact(button) {
    const row = button.closest('.client-directory-row');
    const person = customer(button.dataset.clientSend);
    if (!row || !person) return showError('Cliente não encontrado.');
    const channelValue = el('.directory-channel', row).value;
    if (!channelValue) return showError('Selecione o canal usado antes de marcar o envio.');
    const sentDate = el('.directory-sent-date', row).value || dateISO();
    button.disabled = true;
    try {
      await postContactAttempt(`directory:${person.id}`, { customerId: person.id, serviceOrderId: null, serviceSummaryId: null,
        type: 'Contato manual', channel: channelValue, source: 'Lista de clientes', sentDate,
        returnDate: '', response: '', note: '', nextEligibility: '', status: 'Aguardando retorno' });
      await sync();
    } catch (error) {
      button.disabled = false;
      el('.notice', row).textContent = error.message;
    }
  }

  async function createDirectReturn({ customerId, type, source, serviceOrderId = null, serviceSummaryId = null, channel = 'Outro', returnDate, response, note, button, container }) {
    const responseText = String(response || '').trim();
    const noteText = String(note || '').trim();
    if (!responseText && !noteText) throw Error('Informe uma resposta ou uma observação.');
    const actualReturnDate = returnDate || dateISO();
    const payload = { customerId, serviceOrderId, serviceSummaryId, type, source, channel, sentDate: '', returnDate: actualReturnDate,
      response: responseText, note: noteText, nextEligibility: responseText ? addDays(actualReturnDate, 30) : '', status: 'Concluído' };
    button.disabled = true;
    try {
      await postContactAttempt(`direct-return:${customerId}:${type}:${source}:${serviceOrderId || serviceSummaryId || ''}`, payload);
      await sync();
    }
    catch (error) { button.disabled = false; el('.notice', container).textContent = error.message; }
  }

  async function recordDirectoryReturn(button) {
    const row = button.closest('.client-directory-row');
    const contact = state.contacts.find(item => String(item.id) === String(button.dataset.clientReturn));
    if (!row || !contact) return showError('Contato pendente não encontrado.');
    try {
      await api(`/contacts/${encodeURIComponent(contact.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(buildReturnPatch(contact, {
          returnDate: el('.directory-return-date', row).value || dateISO(),
          response: el('.directory-response', row).value,
          note: el('.directory-note', row).value
        }))
      });
      await sync();
    } catch (error) {
      el('.notice', row).textContent = error.message;
    }
  }

  function showCustomerServices(customerId) {
    const person = customer(customerId) || {};
    const records = [
      ...ordersForCustomer(customerId).map(item => ({ ...item, recordKind: 'order' })),
      ...summariesForCustomer(customerId).map(item => ({ ...item, recordKind: 'summary' }))
    ].sort((a, b) => String(b.serviceDate || '').localeCompare(String(a.serviceDate || '')));
    const list = records.length ? `<ul class="client-service-details">${records.map(item => {
      const reference = item.recordKind === 'summary' ? 'Resumo · OS não informada' : `OS ${item.orderNumber || '—'}`;
      return `<li><strong>${escapeHtml(reference)}</strong><span>${escapeHtml(item.service || '—')}</span><span>${formatDate(item.serviceDate)}</span><span>${escapeHtml(serviceStatusLabel(item.status))}</span></li>`;
    }).join('')}</ul>` : '<p>Não há OS ou resumo de serviço registrado para este cliente.</p>';
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    dialog.innerHTML = `<h2>Serviços de ${escapeHtml(person.name || 'cliente')}</h2>${list}<div class="modal-actions"><button type="button" class="secondary" data-close-services>Fechar</button></div>`;
    document.body.append(dialog);
    dialog.showModal();
    el('[data-close-services]', dialog).onclick = () => { dialog.close(); dialog.remove(); };
  }

  function openOrder(preselectedCustomerId = '') {
    if (!state.customers.length) return showError('Cadastre pelo menos um cliente antes de criar uma OS.');
    const customers = state.customers.map(person => `<option value="${escapeHtml(person.id)}" ${String(person.id) === String(preselectedCustomerId) ? 'selected' : ''}>${escapeHtml(person.name)}</option>`).join('');
    const officialServices = (window.OFFICIAL_SERVICE_CATALOG || []).filter(group => group.kind === 'service').flatMap(group => group.items || []);
    const services = officialServices.map(service => `<option value="${escapeHtml(service.name)}"></option>`).join('');
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    dialog.innerHTML = `<h2>Cadastrar ordem de serviço</h2><form><div class="form-grid">
      <label>Cliente<select name="customerId" required>${customers}</select></label><label>Número da OS<input name="orderNumber" required></label>
      <label>Serviço<input name="service" list="serviceSuggestions" required><datalist id="serviceSuggestions">${services}</datalist></label>
      <label>Data<input name="serviceDate" type="date" required value="${dateISO()}"></label><label>Técnico<input name="technician"></label>
      <label>Status<input name="status" value="Concluída" required></label></div><div class="notice" aria-live="polite"></div>
      <div class="modal-actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button class="primary" type="submit">Salvar</button></div></form>`;
    document.body.append(dialog);
    dialog.showModal();
    el('[data-cancel]', dialog).onclick = () => { dialog.close(); dialog.remove(); };
    el('form', dialog).onsubmit = async event => {
      event.preventDefault();
      const button = el('button.primary', dialog);
      const notice = el('.notice', dialog);
      button.disabled = true;
      try {
        await api('/orders', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
        dialog.close();
        dialog.remove();
        await sync();
      } catch (error) {
        notice.textContent = error.message;
        button.disabled = false;
      }
    };
  }

  async function saveContact(button) {
    const card = button.closest('.contact-card');
    const isSummary = button.dataset.recordKind === 'summary';
    const serviceRecord = isSummary ? summary(button.dataset.saveContact) : order(button.dataset.saveContact);
    const customerId = serviceRecord?.customerId || (button.dataset.recordKind === 'none' ? button.dataset.saveContact : null);
    if (!customerId) return showError('Registro de serviço não encontrado.');
    const values = Object.fromEntries(all('[data-f]', card).map(node => [node.dataset.f, node.value]));
    const type = button.dataset.type;
    const isPhone = type === 'Ligação telefônica';
    const identity = `service-contact:${button.dataset.saveContact}:${type}:${button.dataset.source}`;
    const retryPending = Boolean(pendingPayloadFor(identity));
    if (type === 'Campanha de seis meses' && campaignRetryBlocked(customerId, serviceRecord || { customerId, id: button.dataset.saveContact, recordKind: button.dataset.recordKind }) && !retryPending) {
      el('.notice', card).textContent = 'A próxima tentativa manual ainda não está liberada.';
      return;
    }
    const responseText = String(values.response || '').trim();
    const attended = isPhone && values.outcome === 'Atendida';
    const sentDate = values.sentDate || dateISO();
    const resolved = !isPhone && Boolean(responseText);
    const returnDate = isPhone ? '' : resolved ? (values.returnDate || sentDate) : (values.returnDate || '');
    const status = isPhone ? (attended ? 'Atendida' : 'Não atendida') : responseText ? 'Concluído' : 'Aguardando retorno';
    const baseDate = resolved ? returnDate : sentDate;
    const payload = {
      customerId, serviceOrderId: isSummary || !serviceRecord ? null : serviceRecord.id, serviceSummaryId: isSummary ? serviceRecord.id : null, type,
      channel: isPhone ? 'Telefone' : (values.channel || 'WhatsApp'), source: button.dataset.source,
      sentDate, returnDate, response: responseText, note: String(values.note || '').trim(),
      nextEligibility: isPhone && !resolved ? '' : addDays(baseDate, 30), status
    };
    button.disabled = true;
    try {
      await postContactAttempt(`service-contact:${button.dataset.saveContact}:${type}:${button.dataset.source}`, payload);
      await sync();
    } catch (error) {
      button.disabled = false;
      el('.notice', card).textContent = error.message;
    }
  }

  function repeatContact(contactId) {
    const original = state.contacts.find(item => String(item.id) === String(contactId));
    if (!original) return;
    const identity = `history-repeat:${contactId}`;
    const pendingAttempt = readPendingAttempt(identity);
    let savedPayload = null;
    if (pendingAttempt) {
      try { savedPayload = JSON.parse(pendingAttempt.payload); }
      catch (_) { throw Error('A tentativa pendente está ilegível. Verifique o Histórico antes de registrar outro contato.'); }
    }
    const isPhone = original.type === 'Ligação telefônica';
    const currentChannel = original.channel || (isPhone ? 'Telefone' : '');
    const campaignRecord = original.serviceSummaryId ? summary(original.serviceSummaryId) : order(original.serviceOrderId);
    const campaignItem = campaignRecord ? { ...campaignRecord, recordKind: original.serviceSummaryId ? 'summary' : 'order' } : null;
    if (original.type === 'Campanha de seis meses' && campaignItem && campaignRetryBlocked(original.customerId, campaignItem) && !pendingAttempt) {
      showError(`A próxima tentativa manual estará disponível em ${formatDate(campaignRetryDate(original.customerId, campaignItem))}.`);
      return;
    }
    const fields = [
      { name: 'sentDate', label: 'Data do contato', kind: 'date', required: true, value: savedPayload?.sentDate || dateISO() },
      { name: 'channel', label: 'Canal', kind: 'select', required: true, value: savedPayload?.channel || currentChannel, options: [['', 'Selecione o canal'], ['WhatsApp', 'WhatsApp'], ['Telefone', 'Telefone'], ['Pesquisa', 'Pesquisa'], ['Outro', 'Outro']] },
      { name: 'returnDate', label: 'Data do retorno', kind: 'date', value: savedPayload?.returnDate || '' },
      { name: 'response', label: 'Resposta do cliente', kind: 'textarea', wide: true, value: savedPayload?.response || '' },
      { name: 'note', label: 'Observação', kind: 'textarea', wide: true, value: savedPayload?.note || '' }
    ];
    if (isPhone) fields.splice(2, 0, { name: 'outcome', label: 'Resultado da ligação', kind: 'select', value: savedPayload?.status === 'Atendida' ? 'Atendida' : 'Não atendida', options: [['Não atendida', 'Não atendida'], ['Atendida', 'Atendida']] });
    modal(`Novo contato · ${original.type}`, fields, null, async values => {
      const responseText = String(values.response || '').trim();
      const attended = isPhone && values.outcome === 'Atendida';
      const sentDate = values.sentDate || dateISO();
      const resolved = !isPhone && Boolean(responseText);
      const returnDate = isPhone ? '' : resolved ? (values.returnDate || sentDate) : (values.returnDate || '');
      const status = isPhone ? (attended ? 'Atendida' : 'Não atendida') : responseText ? 'Concluído' : 'Aguardando retorno';
      const baseDate = resolved ? returnDate : sentDate;
      const payload = {
        customerId: original.customerId, serviceOrderId: original.serviceOrderId || null, serviceSummaryId: original.serviceSummaryId || null,
        type: original.type, channel: isPhone ? 'Telefone' : (values.channel || currentChannel),
        source: original.source || 'Histórico de contatos', sentDate, returnDate,
        response: responseText, note: String(values.note || '').trim(),
        nextEligibility: isPhone ? '' : addDays(baseDate, 30), status
      };
      if (original.type === 'Campanha de seis meses' && campaignItem && campaignRetryBlocked(original.customerId, campaignItem) && !pendingAttempt) {
        throw Error('A próxima tentativa manual ainda não está liberada.');
      }
      await postContactAttempt(identity, payload);
    });
  }

  function showContactDetails(contact) {
    const serviceOrder = order(contact.serviceOrderId);
    const serviceSummary = summary(contact.serviceSummaryId);
    const person = customer(contact.customerId);
    const audit = (contact.audit || []).map(entry => `${entry.action} · ${formatDateTime(entry.at || entry.date)}`).join('\n');
    const serviceReference = serviceSummary ? 'Resumo · OS não informada' : `OS ${serviceOrder?.orderNumber || '—'}`;
    const record = serviceOrder || serviceSummary || {};
    alert(`${contact.type}\n${person?.name || '—'} · ${serviceReference}\nServiço: ${record.service || '—'} · Data: ${formatDate(record.serviceDate)} · Técnico: ${record.technician || '—'}\nCanal: ${contact.channel || 'Não informado'} · Status: ${contact.status || '—'}\nContato: ${formatDate(contact.sentDate)} · Retorno: ${formatDate(contact.returnDate)}\nPróxima elegibilidade: ${formatDate(contact.nextEligibility)}\nResposta: ${contact.response || '—'}\nObservação: ${contact.note || '—'}${audit ? `\nAuditoria:\n${audit}` : ''}`);
  }

  function go(page, link) {
    all('.page').forEach(node => node.classList.toggle('active', node.id === `page-${page}`));
    all('.nav-link').forEach(node => {
      const active = node === link;
      node.classList.toggle('active', active);
      active ? node.setAttribute('aria-current', 'page') : node.removeAttribute('aria-current');
    });
    el('#appShell').classList.toggle('home-mode', page === 'home');
    el('#appShell').classList.toggle('secondary-mode', page !== 'home');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  all('.nav-link').forEach(link => link.addEventListener('click', () => go(link.dataset.page, link)));
  el('#clientDirectorySearch').addEventListener('input', renderCustomers);
  el('#clientDirectorySource').addEventListener('change', renderCustomers);
  el('#clientDirectoryStatus').addEventListener('change', renderCustomers);
  el('#refreshClientDirectory').addEventListener('click', sync);
  el('#refreshHome').addEventListener('click', sync);
  all('[data-open]').forEach(button => button.addEventListener('click', () => openCustomer()));
  const orderButton = document.createElement('button');
  orderButton.type = 'button';
  orderButton.className = 'secondary';
  orderButton.textContent = 'Cadastrar OS';
  orderButton.addEventListener('click', openOrder);
  el('#page-clients .topline').append(orderButton);

  el('#exportCsv').addEventListener('click', () => {
    const rows = filteredHistory();
    const headers = ['Cliente', 'OS', 'Serviço', 'Tipo', 'Canal', 'Data do contato', 'Data do retorno', 'Resposta', 'Observação', 'Próxima elegibilidade', 'Status', 'Auditoria'];
    const csvCell = value => {
      let text = String(value ?? '');
      if (/^[\t\r\n ]*[=+\-@]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const csv = [headers, ...rows.map(contact => [
      contact.clientName, contact.orderNumber, contact.service, contact.type, contact.channel,
      contact.sentDate, contact.returnDate, contact.response, contact.note, contact.nextEligibility,
      contact.status, (contact.audit || []).map(entry => `${entry.action} (${entry.at || entry.date})`).join(' → ')
    ])].map(row => row.map(csvCell).join(';')).join('\r\n');
    const anchor = document.createElement('a');
    const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    anchor.href = url;
    anchor.download = `historico_contatos_${el('#filterMonth').value || 'todos-os-meses'}.csv`;
    anchor.click();
    const exportStatus = el('#historyExportStatus');
    if (exportStatus) exportStatus.textContent = `CSV exportado · ${rows.length.toLocaleString('pt-BR')} contatos com os filtros atuais.`;
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  ['search', 'filterType', 'filterMonth', 'filterStatus'].forEach(id => {
    el(`#${id}`).addEventListener(id === 'search' ? 'input' : 'change', renderHistory);
  });

  document.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.noReturn) {
      try { moveToNoReturn(button.dataset.noReturnSource, button.dataset.noReturnKind, {
        id: button.dataset.noReturnId, customerId: button.dataset.noReturnCustomer, recordKind: button.dataset.noReturnRecordKind
      }); } catch (error) { showError(error.message); }
      return;
    }
    if (button.dataset.noReturnUndo) { try { undoNoReturn(button.dataset.noReturnUndo); } catch (error) { showError(error.message); } return; }
    if (button.dataset.homeNav) {
      const link = all('.nav-link').find(candidate => candidate.dataset.page === button.dataset.homeNav);
      if (link) go(button.dataset.homeNav, link);
      return;
    }
    if (button.dataset.editCustomer) return openCustomer(customer(button.dataset.editCustomer));
    if (button.dataset.clientWhatsapp) {
      const person = customer(button.dataset.clientWhatsapp);
      const phone = button.dataset.phone || preferredPhone(person);
      if (phone) window.open(`https://wa.me/${digits(phone)}`, '_blank', 'noopener');
      return;
    }
    if (button.dataset.clientRegisterService) return openOrder(button.dataset.clientRegisterService);
    if (button.dataset.clientViewServices) return showCustomerServices(button.dataset.clientViewServices);
    if (button.dataset.queueNewReturn) { const card=button.closest('.contact-card'); const isSummary=button.dataset.recordKind==='summary'; const record=button.dataset.recordKind==='none'?null:(isSummary?summary(button.dataset.queueNewReturn):order(button.dataset.queueNewReturn)); const customerId=record?.customerId || (button.dataset.recordKind==='none'?button.dataset.queueNewReturn:null); if(!customerId)return; try { await createDirectReturn({customerId,type:button.dataset.type,source:button.dataset.type,serviceOrderId:isSummary?record.id:(record?.id||null),serviceSummaryId:isSummary?record.id:null,returnDate:el('[data-queue-return-date]',card).value,response:el('[data-queue-response]',card).value,note:el('[data-queue-note]',card).value,button,container:card}); } catch(e){el('.notice',card).textContent=e.message;} return; }
    if (button.dataset.queueReturn) {
      const card = button.closest('.contact-card');
      const contact = state.contacts.find(c => String(c.id) === String(button.dataset.queueReturn));
      if (!contact) return;
      try { await api(`/contacts/${encodeURIComponent(contact.id)}`, { method: 'PATCH', body: JSON.stringify(buildReturnPatch(contact, { returnDate: el('[data-queue-return-date]', card).value || dateISO(), response: el('[data-queue-response]', card).value, note: el('[data-queue-note]', card).value })) }); await sync(); }
      catch (error) { el('.notice', card).textContent = error.message; }
      return;
    }
    if (button.dataset.noosNewReturn) { const card=button.closest('.contact-card'); const person=customer(button.dataset.noosNewReturn); if(!person)return; await createDirectReturn({customerId:person.id,type:'Clientes sem OS',source:'Clientes sem OS',returnDate:el('[data-noos-return-date]',card).value,response:el('[data-noos-response]',card).value,note:el('[data-noos-note]',card)?.value || '',button,container:card}); return; }
    if (button.dataset.noosSend) { const card=button.closest('.contact-card'); const person=customer(button.dataset.noosSend); if(!person)return; button.disabled=true; try { await postContactAttempt(`noos-send:${person.id}`,{customerId:person.id,serviceOrderId:null,serviceSummaryId:null,type:'Contato sem OS',source:'Clientes sem OS',channel:el('[data-noos-channel]',card).value,sentDate:el('[data-noos-date]',card).value||dateISO(),returnDate:'',response:'',note:'',nextEligibility:'',status:'Aguardando retorno'}); await sync(); } catch(e){button.disabled=false;el('.notice',card).textContent=e.message;} return; }
    if (button.dataset.noosReturn) { const card=button.closest('.contact-card'); const contact=state.contacts.find(c=>String(c.id)===String(button.dataset.noosReturn)); if(!contact)return; try { await api(`/contacts/${encodeURIComponent(contact.id)}`,{method:'PATCH',body:JSON.stringify(buildReturnPatch(contact,{returnDate:el('[data-noos-return-date]',card).value,response:el('[data-noos-response]',card).value,note:el('[data-noos-note]',card)?.value || ''}))}); await sync(); } catch(e){el('.notice',card).textContent=e.message;} return; }
    if (button.dataset.clientNewReturn) { const row=button.closest('.client-directory-row'); const person=customer(button.dataset.clientNewReturn); if(!person)return; await createDirectReturn({customerId:person.id,type:'Contato manual',source:'Lista de clientes',returnDate:el('.directory-return-date',row).value,response:el('.directory-response',row).value,note:el('.directory-note',row).value,button,container:row}); return; }
    if (button.dataset.clientSend) return saveDirectoryContact(button);
    if (button.dataset.clientReturn) return recordDirectoryReturn(button);
    if (button.dataset.saveContact) return saveContact(button);
    if (button.dataset.whatsapp) {
      window.open(`https://wa.me/${digits(button.dataset.phone)}?text=${encodeURIComponent(button.dataset.text)}`, '_blank', 'noopener');
      return;
    }
    if (button.dataset.details) {
      const contact = state.contacts.find(item => String(item.id) === button.dataset.details);
      if (contact) showContactDetails(contact);
      return;
    }
    if (button.dataset.repeatContact) return repeatContact(button.dataset.repeatContact);
    if (button.dataset.return) {
      const contact = state.contacts.find(item => String(item.id) === button.dataset.return);
      if (contact) modal('Registrar retorno', [
        { name: 'returnDate', label: 'Data do retorno', kind: 'date' },
        { name: 'response', label: 'Resposta do cliente', kind: 'textarea', wide: true },
        { name: 'note', label: 'Observação', kind: 'textarea', wide: true }
      ], null, async values => {
        await api(`/contacts/${encodeURIComponent(contact.id)}`, {
          method: 'PATCH', body: JSON.stringify(buildReturnPatch(contact, values))
        });
      });
      return;
    }
    if (button.dataset.undo || button.dataset.redo) {
      const action = button.dataset.undo ? 'undo' : 'redo';
      const id = button.dataset[action];
      button.disabled = true;
      try {
        await postIdempotentAttempt(`history:${action}:${id}`, `/contacts/${encodeURIComponent(id)}/${action}`, {});
        await sync();
      } catch (error) {
        button.disabled = false;
        showError(error.message);
      }
    }
  });

  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel('crm-state');
    channel.onmessage = () => sync();
  }
  window.addEventListener('storage', event => { if (event.key === 'crm-state-revision') sync(); });
  sync();
  setInterval(sync, 25000);
})();
