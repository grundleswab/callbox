/* Callbox — host console logic. */
'use strict';

(() => {
  const C = window.Callbox;
  const $ = C.$;

  const els = {
    siteName: $('#siteName'),
    hostDot: $('#hostDot'),
    hostStatus: $('#hostStatus'),
    queueBadge: $('#queueBadge'),
    clock: $('#clock'),
    fatalView: $('#fatalView'),
    fatalText: $('#fatalText'),
    idleView: $('#idleView'),
    idleTitle: $('#idleTitle'),
    idleText: $('#idleText'),
    availabilityHint: $('#availabilityHint'),
    onlineToggle: $('#onlineToggle'),
    onlineToggleLabel: $('#onlineToggleLabel'),
    hostNote: $('#hostNote'),
    linkBox: $('#linkBox'),
    publicUrl: $('#publicUrl'),
    copyBtn: $('#copyBtn'),
    deviceBox: $('#deviceBox'),
    cameraSelect: $('#cameraSelect'),
    micSelect: $('#micSelect'),
    detectDevicesBtn: $('#detectDevicesBtn'),
    deviceHint: $('#deviceHint'),
    trustedList: $('#trustedList'),
    trustedForm: $('#trustedForm'),
    trustedName: $('#trustedName'),
    trustedMode: $('#trustedMode'),
    trustedAddBtn: $('#trustedAddBtn'),
    trustedError: $('#trustedError'),
    notifyBtn: $('#notifyBtn'),
    incomingModal: $('#incomingModal'),
    incomingEyebrow: $('#incomingEyebrow'),
    callerName: $('#callerName'),
    callerInitial: $('#callerInitial'),
    incomingMeta: $('#incomingMeta'),
    incomingCallerInfo: $('#incomingCallerInfo'),
    acceptBtn: $('#acceptBtn'),
    declineBtn: $('#declineBtn'),
    acceptError: $('#acceptError'),
    hostCallView: $('#hostCallView'),
    remoteVideo: $('#hostRemoteVideo'),
    remoteFallback: $('#hostRemoteFallback'),
    remoteInitial: $('#hostRemoteInitial'),
    callPeer: $('#hostCallPeer'),
    callTimer: $('#hostCallTimer'),
    callState: $('#hostCallState'),
    micLabel: $('#hostMicLabel'),
    micBar: $('#hostMicBar'),
    selfVideo: $('#hostSelfVideo'),
    muteBtn: $('#hostMuteBtn'),
    camBtn: $('#hostCamBtn'),
    hangupBtn: $('#hostHangupBtn'),
    fullBtn: $('#hostFullBtn'),
    playTap: $('#hostPlayTap'),
    hostCallIp: $('#hostCallIp'),
    hostCallNameField: $('#hostCallNameField'),
    hostCallNameToggle: $('#hostCallNameToggle'),
    hostCallBlockBtn: $('#hostCallBlockBtn'),
    hostCallLabelInput: $('#hostCallLabelInput'),
    hostCallRings: $('#hostCallRings'),
    incomingBlockBtn: $('#incomingBlockBtn'),
    toast: $('#toast'),
    messagesClearBtn: $('#messagesClearBtn'),
    messagesCount: $('#messagesCount'),
    messagesEmpty: $('#messagesEmpty'),
    messagesList: $('#messagesList'),
    callersCount: $('#callersCount'),
    callersEmpty: $('#callersEmpty'),
    callersList: $('#callersList'),
    version: $('#version')
  };

  const state = {
    rpc: null,
    peer: null,
    media: null,
    config: { siteName: 'Callbox', ownerName: 'the host' },
    publicUrl: '',
    pendingId: null,
    pendingName: '',
    pendingPriority: false,
    pendingBusy: false,
    trustedCallers: [],
    inCall: false,
    startedAt: 0,
    timer: null,
    finishTimer: null,
    acceptTimer: null,
    queue: 0,
    busy: false,
    available: true,
    mediaWarning: false,
    noReconnect: false,
    noticeTimer: null,
    availabilityTimer: null,
    devices: { cameraId: '', micId: '' },
    micMeter: null,
    micLabelText: 'Mic',
    messages: [],
    callers: {},
    callerIp: '',
    callerLabelTimer: null,
    pendingIp: '',
    pendingRings: 0,
    pendingCustomName: ''
  };

  state.devices = loadDevicePrefs();

  window.__callbox = Object.assign(window.__callbox || {}, {
    role: 'host',
    host: state
  });

  const params = new URLSearchParams(location.search);
  const urlKey = params.get('key') || '';
  if (urlKey) {
    try {
      sessionStorage.setItem('callbox.hostKey', urlKey);
    } catch {
      /* private mode */
    }
    params.delete('key');
    const query = params.toString();
    history.replaceState(null, '', location.pathname + (query ? `?${query}` : '') + location.hash);
  }
  const hostKey = urlKey || sessionStorage.getItem('callbox.hostKey') || '';

  els.onlineToggle.addEventListener('click', toggleOnline);
  els.trustedForm.addEventListener('submit', addTrustedCaller);
  els.acceptBtn.addEventListener('click', acceptCall);
  els.declineBtn.addEventListener('click', declineCall);
  els.hangupBtn.addEventListener('click', hangUp);
  els.muteBtn.addEventListener('click', toggleMute);
  els.camBtn.addEventListener('click', toggleCamera);
  els.fullBtn.addEventListener('click', toggleFullscreen);
  els.copyBtn.addEventListener('click', copyPublicUrl);
  els.notifyBtn.addEventListener('click', enableNotifications);
  els.detectDevicesBtn.addEventListener('click', detectDevices);
  els.cameraSelect.addEventListener('change', () => {
    state.devices.cameraId = els.cameraSelect.value;
    saveDevicePrefs();
    C.toast(
      els.toast,
      state.inCall ? 'Camera saved for the next call.' : 'Camera selected.'
    );
  });
  els.micSelect.addEventListener('change', () => {
    state.devices.micId = els.micSelect.value;
    saveDevicePrefs();
    C.toast(
      els.toast,
      state.inCall ? 'Microphone saved for the next call.' : 'Microphone selected.'
    );
  });
  els.playTap.addEventListener('click', () => C.playRemote(els.remoteVideo, els.playTap));
  els.messagesClearBtn.addEventListener('click', clearMessages);
  els.messagesList.addEventListener('change', (event) => {
    const input = event.target.closest('.host-message-label-input');
    if (!input) return;
    const ip = input.dataset.callerIp || '';
    if (!ip) return;
    updateCallerLabel(ip, input.value);
  });
  els.messagesList.addEventListener('click', (event) => {
    const nameBtn = event.target.closest('.host-message-name-btn');
    if (nameBtn) {
      const card = nameBtn.closest('.host-message');
      const row = card && card.querySelector('.host-message-label-row');
      const input = card && card.querySelector('.host-message-label-input');
      if (!row || !input) return;
      const show = row.hidden;
      row.hidden = !show;
      nameBtn.setAttribute('aria-expanded', String(show));
      nameBtn.textContent = show ? 'Done' : 'Name';
      if (show) input.focus();
      return;
    }
    const blockBtn = event.target.closest('.host-message-block-btn');
    if (blockBtn) {
      const ip = blockBtn.dataset.callerIp || '';
      if (!ip) return;
      setIpBlocked(ip, blockBtn.dataset.blocked !== 'true');
    }
  });
  els.callersList.addEventListener('change', (event) => {
    const input = event.target.closest('.host-caller-label-input');
    if (!input) return;
    const ip = input.dataset.callerIp || '';
    if (!ip) return;
    updateCallerLabel(ip, input.value);
  });
  els.callersList.addEventListener('click', (event) => {
    const nameBtn = event.target.closest('.host-caller-name-btn');
    if (nameBtn) {
      const card = nameBtn.closest('.host-caller');
      const row = card && card.querySelector('.host-caller-label-row');
      const input = card && card.querySelector('.host-caller-label-input');
      if (!row || !input) return;
      const show = row.hidden;
      row.hidden = !show;
      nameBtn.setAttribute('aria-expanded', String(show));
      nameBtn.textContent = show ? 'Done' : 'Name';
      if (show) input.focus();
      return;
    }
    const blockBtn = event.target.closest('.host-caller-block-btn');
    if (blockBtn) {
      const ip = blockBtn.dataset.callerIp || '';
      if (!ip) return;
      setIpBlocked(ip, blockBtn.dataset.blocked !== 'true');
    }
  });
  els.hostCallNameToggle.addEventListener('click', () => {
    toggleHostCallNameField();
  });
  els.hostCallBlockBtn.addEventListener('click', () => {
    if (!state.callerIp) return;
    setIpBlocked(state.callerIp, !isCallerBlocked(state.callerIp));
  });
  els.incomingBlockBtn.addEventListener('click', () => {
    if (!state.pendingIp) return;
    setIpBlocked(state.pendingIp, !isCallerBlocked(state.pendingIp));
  });
  els.hostCallLabelInput.addEventListener('input', () => {
    clearTimeout(state.callerLabelTimer);
    state.callerLabelTimer = setTimeout(() => {
      if (!state.callerIp) return;
      updateCallerLabel(state.callerIp, els.hostCallLabelInput.value);
    }, 350);
  });
  els.hostCallLabelInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      els.hostCallLabelInput.blur();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !state.rpc) return;
    if (!state.rpc.connected) state.rpc.reconnect();
    else state.rpc.send({ type: 'sync-state' });
  });
  window.addEventListener('focus', () => {
    if (!state.rpc) return;
    if (!state.rpc.connected) state.rpc.reconnect();
    else state.rpc.send({ type: 'sync-state' });
  });

  els.clock.textContent = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  });
  setInterval(() => {
    els.clock.textContent = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });
  }, 15000);

  applyConfig();
  applyAvailability();
  refreshNotifyButton();
  refreshDevices(false);
  C.keepScreenAwake();

  if (!hostKey) {
    showFatal('No host key. Open the host console link printed by the installer.');
  } else {
    connect();
  }

  function connect() {
    state.rpc = C.connect({
      role: 'host',
      key: hostKey,
      onOpen() {
        if (!state.inCall) setStatus(null, 'Connecting…');
      },
      onMessage: handleMessage,
      onClose: handleClose
    });
  }

  function handleMessage(message) {
    switch (message.type) {
      case 'host-ready':
        clearTimeout(state.availabilityTimer);
        state.availabilityTimer = null;
        state.config = { ...state.config, ...(message.config || {}) };
        state.publicUrl = message.publicUrl || '';
        state.queue = message.queue || 0;
        state.busy = Boolean(message.busy);
        state.available = message.available !== false;
        state.trustedCallers = Array.isArray(message.trustedCallers)
          ? message.trustedCallers
          : [];
        state.messages = Array.isArray(message.messages) ? message.messages.slice() : [];
        state.callers =
          message.callers && typeof message.callers === 'object' && !Array.isArray(message.callers)
            ? { ...message.callers }
            : {};
        renderTrustedCallers();
        renderMessages();
        renderCallers();
        updateCallerBlockButtons();
        applyConfig();
        applyAvailability();
        C.show(els.fatalView, false);
        if (!state.inCall) C.show(els.idleView, true);
        if (!state.inCall && !state.pendingId) updateHostStatus();
        setQueueBadge(state.queue);
        showPublicLink();
        refreshNotifyButton();
        refreshDevices(false);
        document.title = `${state.config.siteName} — host`;
        break;

      case 'host-state':
        clearTimeout(state.availabilityTimer);
        state.availabilityTimer = null;
        state.queue = message.queue || 0;
        state.busy = Boolean(message.busy);
        state.available = message.available !== false;
        setQueueBadge(state.queue);
        applyAvailability();
        if (!state.inCall && !state.pendingId) updateHostStatus();
        break;

      case 'trusted-list':
        state.trustedCallers = Array.isArray(message.trustedCallers)
          ? message.trustedCallers
          : [];
        renderTrustedCallers();
        break;

      case 'incoming':
        showIncoming(message);
        break;

      case 'message':
        if (message.message && typeof message.message === 'object') {
          if (message.caller && typeof message.caller === 'object') {
            const ip = message.caller.ip || message.message.ip || '';
            if (ip) {
              state.callers[ip] = {
                name: message.caller.customName || '',
                rings: Number(message.caller.rings) || 0,
                blocked: Boolean(message.caller.blocked)
              };
            }
          }
          state.messages.push(message.message);
          if (state.messages.length > 100) state.messages = state.messages.slice(-100);
          renderMessages();
          renderCallers();
          C.toast(els.toast, `New message from ${message.message.name || 'Guest'}`, {
            duration: 5000
          });
          C.notify('New message', `${message.message.name || 'Guest'}: ${message.message.text || ''}`);
        }
        break;

      case 'messages-cleared':
        state.messages = [];
        renderMessages();
        C.toast(els.toast, 'Messages cleared.', { duration: 3000 });
        break;

      case 'caller-label-updated':
        if (message.ip) {
          const entry = state.callers[message.ip] || { name: '', rings: 0 };
          entry.name = message.customName || '';
          if (Number.isFinite(Number(message.rings))) entry.rings = Number(message.rings);
          if (typeof message.blocked === 'boolean') entry.blocked = message.blocked;
          state.callers[message.ip] = entry;
          if (state.callerIp === message.ip && document.activeElement !== els.hostCallLabelInput) {
            els.hostCallLabelInput.value = entry.name;
          }
          if (state.pendingIp === message.ip) {
            state.pendingCustomName = entry.name;
            renderIncomingCallerInfo();
          }
          renderMessages();
          renderCallers();
        }
        break;

      case 'caller-block-updated':
        if (message.ip) {
          const entry = state.callers[message.ip] || { name: '', rings: 0, blocked: false };
          entry.blocked = Boolean(message.blocked);
          state.callers[message.ip] = entry;
          renderMessages();
          renderCallers();
          updateCallerBlockButtons();
        }
        break;

      case 'incoming-cancelled':
        if (state.pendingId === message.id) {
          const missed = message.reason === 'caller-left' || message.reason === 'expired';
          const caller = state.pendingName;
          hideIncoming();
          if (message.reason !== 'went-offline') {
            C.toast(els.toast, cancelReasonText(message.reason), { duration: 4000 });
          }
          if (missed) {
            C.notify('Missed call', `${caller || 'Someone'} tried to call.`);
          }
        }
        break;

      case 'call-start':
        startCall(message);
        break;

      case 'signal':
        if (state.peer) state.peer.handleSignal(message.data);
        break;

      case 'ended':
        if (state.inCall) finishCall(reasonText(message.reason));
        break;

      case 'replaced':
        state.noReconnect = true;
        if (state.rpc) state.rpc.close();
        showFatal('This host console was opened in another window. Close this one and use the other.');
        break;

      case 'error':
        handleError(message);
        break;

      default:
        break;
    }
  }

  function applyConfig() {
    els.siteName.textContent = state.config.siteName;
    document.title = `${state.config.siteName} — host`;
  }

  function setStatus(kind, text) {
    C.setDot(els.hostDot, kind);
    els.hostStatus.textContent = text;
  }

  function updateHostStatus() {
    if (state.inCall) {
      setStatus('busy', 'On a call');
    } else if (state.pendingId) {
      setStatus('busy', 'Incoming call');
    } else if (!state.available) {
      setStatus('offline', 'Offline — not accepting calls');
    } else if (state.busy) {
      setStatus('busy', 'On a call');
    } else {
      setStatus('online', 'Waiting for calls');
    }
  }

  function applyAvailability() {
    const online = state.available;
    els.onlineToggle.setAttribute('aria-checked', String(online));
    els.onlineToggleLabel.textContent = online ? 'Online' : 'Offline';
    els.onlineToggle.disabled =
      !state.rpc || !state.rpc.connected || state.inCall || Boolean(state.pendingId);
    els.availabilityHint.textContent = online
      ? 'Visitors can request a call right now.'
      : 'Visitors see that you are offline and cannot request a call.';
    els.idleView.classList.toggle('is-offline', !online);
    if (!state.inCall) {
      els.idleTitle.textContent = online ? 'Ready for calls' : "You're offline";
      els.idleText.textContent = online
        ? 'Call requests from your public page will ring here. Accept to start the video chat.'
        : 'Flip the switch to come back online and accept calls.';
    }
  }

  function toggleOnline() {
    if (!state.rpc || !state.rpc.connected || state.inCall) return;
    const next = !state.available;
    state.rpc.send({ type: 'set-available', available: next });
    els.onlineToggle.disabled = true;
    clearTimeout(state.availabilityTimer);
    state.availabilityTimer = setTimeout(() => {
      state.availabilityTimer = null;
      if (state.rpc && state.rpc.connected) state.rpc.send({ type: 'sync-state' });
      applyAvailability();
    }, 2500);
  }

  function setQueueBadge(count) {
    if (count > 0) {
      els.queueBadge.textContent = `${count} waiting`;
      els.queueBadge.hidden = false;
    } else {
      els.queueBadge.hidden = true;
    }
  }

  function visitorUrl() {
    if (!state.publicUrl) return '';
    return `${state.publicUrl.replace(/\/+$/, '')}/`;
  }

  function showPublicLink() {
    if (!state.publicUrl) {
      C.show(els.linkBox, false);
      els.hostNote.textContent =
        'No public URL configured yet. Run the installer (or set publicUrl in the config) to expose this page. Headphones prevent echo.';
      return;
    }
    els.publicUrl.textContent = visitorUrl();
    C.show(els.linkBox, true);
    els.hostNote.textContent =
      'Keep this window open. The camera and microphone start only after you accept a call. Headphones prevent echo.';
  }

  function loadDevicePrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem('callbox.devices') || '{}');
      return {
        cameraId: typeof saved.cameraId === 'string' ? saved.cameraId : '',
        micId: typeof saved.micId === 'string' ? saved.micId : ''
      };
    } catch {
      return { cameraId: '', micId: '' };
    }
  }

  function saveDevicePrefs() {
    try {
      localStorage.setItem('callbox.devices', JSON.stringify(state.devices));
    } catch {
      /* ignore */
    }
  }

  function populateDeviceSelect(select, devices, kind, selectedId) {
    const options = devices.filter((device) => device.kind === kind);
    const nodes = [];
    const fallback = document.createElement('option');
    fallback.value = '';
    fallback.textContent = 'System default';
    nodes.push(fallback);

    options.forEach((device, index) => {
      const option = document.createElement('option');
      option.value = device.deviceId;
      option.textContent =
        device.label ||
        `${kind === 'videoinput' ? 'Camera' : 'Microphone'} ${index + 1}`;
      nodes.push(option);
    });

    if (selectedId && !options.some((device) => device.deviceId === selectedId)) {
      const saved = document.createElement('option');
      saved.value = selectedId;
      saved.textContent =
        kind === 'videoinput'
          ? 'Saved camera (not connected)'
          : 'Saved microphone (not connected)';
      nodes.push(saved);
    }

    select.replaceChildren(...nodes);
    select.value = selectedId || '';
  }

  async function refreshDevices({ requestAccess = false } = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      els.deviceHint.textContent =
        'This browser cannot list camera or microphone devices.';
      return;
    }

    let probe = null;
    if (requestAccess) {
      try {
        probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      } catch {
        /* permission denied or device busy; still try to enumerate */
      }
    }

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      populateDeviceSelect(els.cameraSelect, devices, 'videoinput', state.devices.cameraId);
      populateDeviceSelect(els.micSelect, devices, 'audioinput', state.devices.micId);
      const hasLabels = devices.some((device) => device.label);
      els.deviceHint.textContent = hasLabels
        ? 'Pick the camera and microphone you want. Changes apply to the next call.'
        : 'Click "Detect devices" once to allow access and reveal device names.';
    } catch {
      els.deviceHint.textContent = 'Could not list devices. Check camera permissions.';
    } finally {
      C.stopStream(probe);
    }
  }

  async function detectDevices() {
    els.detectDevicesBtn.disabled = true;
    try {
      await refreshDevices({ requestAccess: true });
    } finally {
      els.detectDevicesBtn.disabled = false;
    }
  }

  function renderTrustedCallers() {
    els.trustedList.replaceChildren();
    if (!state.trustedCallers.length) {
      const empty = document.createElement('p');
      empty.className = 'trusted-empty';
      empty.textContent = 'No trusted callers yet. Add one to create a personal auto-answer link.';
      els.trustedList.append(empty);
      return;
    }

    for (const caller of state.trustedCallers) {
      const item = document.createElement('div');
      item.className = 'trusted-item';

      const info = document.createElement('div');
      info.className = 'trusted-info';
      const name = document.createElement('strong');
      name.textContent = caller.name;
      const link = document.createElement('code');
      link.className = 'trusted-url';
      link.textContent = caller.url || `/p/${caller.token}`;
      link.title = link.textContent;
      info.append(name, link);

      const actions = document.createElement('div');
      actions.className = 'trusted-actions';

      const mode = document.createElement('select');
      mode.className = 'trusted-mode';
      mode.setAttribute('aria-label', `Auto-answer mode for ${caller.name}`);
      const video = document.createElement('option');
      video.value = 'video';
      video.textContent = 'Video + audio';
      const audio = document.createElement('option');
      audio.value = 'audio';
      audio.textContent = 'Audio only';
      mode.append(video, audio);
      mode.value = caller.mode === 'audio' ? 'audio' : 'video';
      mode.addEventListener('change', () => {
        state.rpc.send({ type: 'trusted-update', id: caller.id, mode: mode.value });
      });

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn btn-ghost btn-small';
      copy.textContent = 'Copy link';
      copy.addEventListener('click', () => copyTrustedLink(caller, copy));

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-ghost btn-small';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        state.rpc.send({ type: 'trusted-remove', id: caller.id });
        C.toast(els.toast, `${caller.name} removed from trusted callers.`);
      });

      actions.append(mode, copy, remove);
      item.append(info, actions);
      els.trustedList.append(item);
    }
  }

  async function copyTrustedLink(caller, button) {
    const path = caller.url || `/p/${caller.token}`;
    const text = /^https?:\/\//i.test(path) ? path : `${location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
      setTimeout(() => {
        button.textContent = 'Copy link';
      }, 1500);
    } catch {
      C.toast(els.toast, 'Could not copy the link. Select it manually.', { error: true });
    }
  }

  function addTrustedCaller(event) {
    event.preventDefault();
    const name = els.trustedName.value.trim();
    if (!name) {
      els.trustedError.textContent = 'Enter a name for the trusted caller.';
      els.trustedError.hidden = false;
      els.trustedName.focus();
      return;
    }
    els.trustedError.hidden = true;
    if (!state.rpc || !state.rpc.connected) {
      els.trustedError.textContent = 'Not connected to the server yet.';
      els.trustedError.hidden = false;
      return;
    }
    state.rpc.send({ type: 'trusted-add', name, mode: els.trustedMode.value });
    els.trustedName.value = '';
  }

  function showIncoming(message) {
    if (state.inCall && !message.priority) return;
    const priority = Boolean(message.priority);
    const busy = Boolean(message.busy || state.inCall);
    state.pendingId = message.id;
    state.pendingName = message.name || 'Guest';
    state.pendingPriority = priority;
    state.pendingBusy = busy;
    state.pendingIp = typeof message.ip === 'string' ? message.ip : '';
    state.pendingRings = Number.isFinite(Number(message.rings)) ? Number(message.rings) : 0;
    state.pendingCustomName = typeof message.customName === 'string' ? message.customName : '';
    if (state.pendingIp) {
      const entry =
        state.callers[state.pendingIp] ||
        { name: '', rings: 0, blocked: false, callerName: '', names: [], lastCallAt: '' };
      if (state.pendingCustomName && !entry.name) entry.name = state.pendingCustomName;
      if (state.pendingRings) entry.rings = state.pendingRings;
      if (typeof message.callerName === 'string' && message.callerName) {
        entry.callerName = message.callerName;
        if (!Array.isArray(entry.names)) entry.names = [];
        entry.names = entry.names.filter((item) => item !== message.callerName);
        entry.names.unshift(message.callerName);
        entry.names = entry.names.slice(0, 20);
      }
      if (typeof message.lastCallAt === 'string' && message.lastCallAt) {
        entry.lastCallAt = message.lastCallAt;
      }
      if (typeof message.blocked === 'boolean') entry.blocked = message.blocked;
      state.callers[state.pendingIp] = entry;
    }

    els.callerName.textContent = state.pendingName;
    els.callerInitial.textContent = C.initial(state.pendingName);
    els.incomingEyebrow.textContent = priority ? 'Priority caller' : 'Incoming call';
    els.incomingMeta.textContent = priority
      ? busy
        ? 'is a trusted caller. Accepting will end the current call.'
        : 'is a trusted caller.'
      : 'is asking to talk';
    renderIncomingCallerInfo();
    renderCallers();
    updateCallerBlockButtons();
    els.acceptError.hidden = true;
    restoreAcceptButtons();
    C.show(els.incomingModal, true);
    applyAvailability();
    setStatus('busy', priority ? 'Priority caller' : 'Incoming call');
    setQueueBadge(message.queue || 0);

    C.playRing();
    C.notify(
      priority ? `Priority caller: ${state.pendingName}` : `${state.pendingName} is calling`,
      busy && priority
        ? 'Accept to end the current call and answer.'
        : 'Open Callbox to answer.'
    );
    document.title = `${priority ? 'Priority call' : 'Incoming call'} — ${state.config.siteName}`;
    try {
      window.focus();
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      if (state.pendingId) els.acceptBtn.focus();
    }, 60);
  }

  function hideIncoming() {
    state.pendingId = null;
    state.pendingPriority = false;
    state.pendingBusy = false;
    state.pendingIp = '';
    state.pendingRings = 0;
    state.pendingCustomName = '';
    if (els.incomingCallerInfo) C.show(els.incomingCallerInfo, false);
    updateCallerBlockButtons();
    clearTimeout(state.acceptTimer);
    state.acceptTimer = null;
    C.stopRing();
    C.closeNotification();
    C.show(els.incomingModal, false);
    els.acceptError.hidden = true;
    restoreAcceptButtons();
    document.title = `${state.config.siteName} — host`;
    applyAvailability();
    if (!state.inCall) updateHostStatus();
  }

  function restoreAcceptButtons() {
    const busyPriority = state.pendingPriority && state.inCall;
    els.acceptBtn.disabled = false;
    els.declineBtn.disabled = false;
    els.acceptBtn.textContent = busyPriority ? 'Accept & end call' : 'Accept';
    els.declineBtn.textContent = busyPriority ? 'Keep current call' : 'Decline';
  }

  function acceptCall() {
    if (!state.pendingId) return;
    const id = state.pendingId;
    els.acceptBtn.disabled = true;
    els.declineBtn.disabled = true;
    els.acceptBtn.textContent = 'Accepting…';
    els.acceptError.hidden = true;
    state.rpc.send({ type: 'accept', id });

    clearTimeout(state.acceptTimer);
    state.acceptTimer = setTimeout(() => {
      if (state.pendingId !== id) return;
      restoreAcceptButtons();
      els.acceptError.textContent = 'The caller did not respond. Try again.';
      els.acceptError.hidden = false;
    }, 8000);
  }

  function declineCall() {
    if (!state.pendingId) return;
    const keepCurrent = state.pendingPriority && state.inCall;
    state.rpc.send({ type: 'decline', id: state.pendingId });
    hideIncoming();
    C.toast(
      els.toast,
      keepCurrent ? 'Priority call declined. Current call continues.' : 'Call declined.',
      { duration: 3000 }
    );
  }

  function startCall(message) {
    clearTimeout(state.acceptTimer);
    state.acceptTimer = null;
    const replacingCall = state.inCall;
    hideIncoming();
    if (replacingCall) cleanupCall();

    const priority = Boolean(message.priority);
    const autoAnswer = Boolean(message.autoAnswer);
    const audioOnly = message.mediaMode === 'audio';

    state.inCall = true;
    state.startedAt = 0;
    state.mediaWarning = false;
    applyAvailability();

    C.show(els.idleView, false);
    C.show(els.hostCallView, true);
    C.keepScreenAwake();

    const peerName = message.peerName || 'Guest';
    const caller = message.caller && typeof message.caller === 'object' ? message.caller : {};
    const callerIp = typeof caller.ip === 'string' ? caller.ip : '';
    const callerRings = Number.isFinite(Number(caller.rings)) ? Number(caller.rings) : 0;
    state.callerIp = callerIp;
    if (callerIp) {
      const prev =
        state.callers[callerIp] ||
        { name: '', rings: 0, blocked: false, callerName: '', names: [], lastCallAt: '' };
      state.callers[callerIp] = {
        ...prev,
        name: typeof caller.customName === 'string' ? caller.customName : prev.name || '',
        rings: callerRings,
        blocked: typeof caller.blocked === 'boolean' ? caller.blocked : prev.blocked,
        callerName:
          typeof caller.callerName === 'string' && caller.callerName
            ? caller.callerName
            : prev.callerName || '',
        names:
          Array.isArray(caller.names) && caller.names.length ? caller.names.slice(0, 20) : prev.names || [],
        lastCallAt:
          typeof caller.lastCallAt === 'string' && caller.lastCallAt
            ? caller.lastCallAt
            : prev.lastCallAt || ''
      };
      renderCallers();
    }
    els.hostCallIp.textContent = callerIp ? `IP ${callerIp}` : 'IP unknown';
    els.hostCallRings.textContent = `Called ${callerRings} ${callerRings === 1 ? 'time' : 'times'}`;
    els.hostCallLabelInput.value = typeof caller.customName === 'string' ? caller.customName : '';
    els.hostCallLabelInput.disabled = !callerIp;
    toggleHostCallNameField(false);
    updateCallerBlockButtons();
    els.callPeer.textContent = priority ? `${peerName} · Priority` : peerName;
    els.remoteInitial.textContent = C.initial(peerName);
    els.callTimer.textContent = '00:00';
    els.callState.hidden = false;
    els.callState.textContent = audioOnly ? 'Audio only' : 'Connecting…';
    els.playTap.hidden = true;
    C.show(els.remoteFallback, false);
    document.title = `${priority ? 'Priority call' : 'On a call'} — ${state.config.siteName}`;
    setStatus('busy', priority ? 'Priority call' : 'On a call');

    if (autoAnswer) {
      C.toast(
        els.toast,
        `Auto-answered ${priority ? 'priority caller' : 'trusted caller'} ${peerName} (${audioOnly ? 'audio only' : 'video + audio'}).`,
        { duration: 6500 }
      );
    }

    cleanupPeer();

    const peer = new C.CallPeer({
      polite: true,
      iceServers: Array.isArray(message.iceServers) ? message.iceServers : [],
      send(data) {
        state.rpc.send({ type: 'signal', data });
      },
      onRemoteStream: attachRemote,
      onState: onPeerState,
      onError(error) {
        console.warn('Callbox peer error:', error);
      }
    });
    state.peer = peer;
    if (state.micMeter) {
      state.micMeter.stop();
      state.micMeter = null;
    }
    state.micLabelText = 'Mic';
    els.micLabel.textContent = 'Mic';
    els.micLabel.title = 'Microphone level';
    els.micBar.style.width = '0';

    try {
      if (localStorage.getItem('callbox.echoTipShown') !== '1') {
        localStorage.setItem('callbox.echoTipShown', '1');
        C.toast(els.toast, 'Tip: use headphones on this machine to prevent echo.', {
          duration: 7000
        });
      }
    } catch {
      /* ignore */
    }

    C.getMedia({
      preferVideo: !audioOnly,
      cameraId: state.devices.cameraId,
      micId: state.devices.micId,
      processedAudio: false
    }).then((media) => {
      if (state.peer !== peer) {
        C.stopStream(media.stream);
        return;
      }
      state.media = media;

      if (media.stream) {
        peer.addStream(media.stream);
        els.selfVideo.srcObject = media.stream;
        C.show(els.selfVideo, media.hasVideo);
        els.selfVideo.play().catch(() => {});
      }

      if (media.hasAudio) {
        const audioTrack = media.stream.getAudioTracks()[0];
        const settings = audioTrack.getSettings ? audioTrack.getSettings() : {};
        const sourceLabel = audioTrack.label || 'Mic';
        const pwAec = /echo.?cancel|callbox_aec/i.test(sourceLabel);
        const shortLabel = sourceLabel
          .replace(/^Webcam\s+/i, '')
          .replace(/\s+Mono$/i, '');
        const aec = pwAec
          ? ' · PW AEC'
          : settings.echoCancellation === false
            ? ' · no AEC'
            : settings.echoCancellation
              ? ' · AEC'
              : '';
        state.micLabelText = pwAec ? 'PW AEC' : `${shortLabel}${aec}`;
        els.micLabel.textContent = state.micLabelText;
        els.micLabel.title = sourceLabel;
        state.micMeter = C.attachAudioMeter(media.stream, els.micBar);
      } else {
        state.micLabelText = 'No mic';
        els.micLabel.textContent = 'No mic';
        els.micLabel.title = 'No microphone';
      }

      if (!media.stream) {
        state.mediaWarning = true;
        els.callState.hidden = false;
        els.callState.textContent = 'Camera & mic unavailable';
        C.toast(els.toast, C.mediaErrorText(media.error), { error: true, duration: 7000 });
      } else if (!media.hasVideo) {
        if (!audioOnly) {
          state.mediaWarning = true;
          els.callState.hidden = false;
          els.callState.textContent = 'Audio only';
          C.toast(els.toast, 'No camera found — the caller will only hear you.', {
            duration: 6000
          });
        }
      } else if (!media.hasAudio) {
        state.mediaWarning = true;
        els.callState.hidden = false;
        els.callState.textContent = 'No microphone';
        C.toast(els.toast, 'No microphone found — the caller will not hear you.', {
          duration: 6000
        });
      }

      updateMediaButtons();
    });
  }

  function attachRemote(stream) {
    if (els.remoteVideo.srcObject !== stream) {
      els.remoteVideo.srcObject = stream;
    }
    C.playRemote(els.remoteVideo, els.playTap);

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      C.show(els.remoteFallback, false);
      videoTrack.onmute = () => C.show(els.remoteFallback, true);
      videoTrack.onunmute = () => C.show(els.remoteFallback, false);
    } else {
      C.show(els.remoteFallback, true);
      els.remoteInitial.textContent = C.initial(els.callPeer.textContent);
    }
  }

  function onPeerState(connectionState) {
    if (!state.inCall) return;
    switch (connectionState) {
      case 'connected':
        els.callState.textContent = 'Connected';
        if (!state.startedAt) {
          state.startedAt = Date.now();
          startTimer();
        }
        if (state.peer) state.peer.capVideoBitrate(900000);
        if (!state.peer || !state.peer.remoteStream) {
          C.show(els.remoteFallback, true);
          els.remoteInitial.textContent = C.initial(els.callPeer.textContent);
        }
        if (!state.mediaWarning) {
          setTimeout(() => {
            if (state.inCall && !state.mediaWarning) els.callState.hidden = true;
          }, 1800);
        }
        break;
      case 'disconnected':
        els.callState.hidden = false;
        els.callState.textContent = 'Reconnecting…';
        break;
      case 'failed':
        els.callState.hidden = false;
        els.callState.textContent = 'Connection lost';
        C.toast(els.toast, 'The video connection dropped.', { error: true });
        clearTimeout(state.finishTimer);
        state.finishTimer = setTimeout(() => {
          if (!state.inCall) return;
          state.rpc.send({ type: 'hangup' });
          finishCall('Call ended');
        }, 8000);
        break;
      default:
        break;
    }
  }

  function startTimer() {
    clearInterval(state.timer);
    const tick = () => {
      const seconds = (Date.now() - state.startedAt) / 1000;
      els.callTimer.textContent = C.formatDuration(seconds);
    };
    tick();
    state.timer = setInterval(tick, 1000);
  }

  function updateMediaButtons() {
    const stream = state.media && state.media.stream;
    const hasAudio = Boolean(stream && stream.getAudioTracks().length);
    const hasVideo = Boolean(stream && stream.getVideoTracks().length);
    els.muteBtn.disabled = !hasAudio;
    els.camBtn.disabled = !hasVideo;
  }

  function toggleMute() {
    const track = state.media && state.media.stream && state.media.stream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    const muted = !track.enabled;
    els.muteBtn.classList.toggle('is-off', muted);
    els.muteBtn.setAttribute('aria-pressed', String(muted));
    els.muteBtn.title = muted ? 'Unmute microphone' : 'Mute microphone';
    els.muteBtn.setAttribute('aria-label', muted ? 'Unmute microphone' : 'Mute microphone');
    els.micLabel.textContent = muted
      ? `${state.micLabelText} (muted)`
      : state.micLabelText;
  }

  async function toggleCamera() {
    const track = state.media && state.media.stream && state.media.stream.getVideoTracks()[0];
    if (!track || !state.peer) return;
    const enable = !track.enabled;
    await state.peer.setCameraEnabled(enable);
    els.camBtn.classList.toggle('is-off', !enable);
    els.camBtn.setAttribute('aria-pressed', String(!enable));
    els.camBtn.title = enable ? 'Turn camera off' : 'Turn camera on';
    els.camBtn.setAttribute('aria-label', enable ? 'Turn camera off' : 'Turn camera on');
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }

  function hangUp() {
    if (!state.inCall) return;
    state.rpc.send({ type: 'hangup' });
    finishCall('Call ended');
  }

  function finishCall(message) {
    const wasInCall = state.inCall;
    cleanupCall();
    if (wasInCall) {
      C.toast(els.toast, message || 'Call ended.');
      applyAvailability();
      updateHostStatus();
    }
  }

  function cleanupCall() {
    clearTimeout(state.callerLabelTimer);
    state.callerLabelTimer = null;
    state.callerIp = '';
    if (els.hostCallLabelInput) {
      els.hostCallLabelInput.disabled = true;
      els.hostCallLabelInput.value = '';
    }
    toggleHostCallNameField(false);
    updateCallerBlockButtons();
    clearInterval(state.timer);
    state.timer = null;
    clearTimeout(state.finishTimer);
    state.finishTimer = null;
    state.startedAt = 0;
    state.inCall = false;
    state.mediaWarning = false;

    cleanupPeer();
    cleanupMedia();

    if (state.micMeter) {
      state.micMeter.stop();
      state.micMeter = null;
    }
    els.micBar.style.width = '0';
    els.micLabel.textContent = 'Mic';
    els.micLabel.title = 'Microphone level';
    state.micLabelText = 'Mic';

    els.remoteVideo.srcObject = null;
    els.selfVideo.srcObject = null;
    C.show(els.selfVideo, false);
    C.show(els.remoteFallback, false);
    els.playTap.hidden = true;
    els.callState.hidden = false;
    els.callState.textContent = 'Connecting…';
    els.callTimer.textContent = '00:00';
    els.muteBtn.classList.remove('is-off');
    els.camBtn.classList.remove('is-off');
    els.muteBtn.setAttribute('aria-pressed', 'false');
    els.camBtn.setAttribute('aria-pressed', 'false');
    els.muteBtn.disabled = false;
    els.camBtn.disabled = false;

    C.show(els.hostCallView, false);
    C.show(els.idleView, true);
    document.title = `${state.config.siteName} — host`;
  }

  function cleanupPeer() {
    if (state.peer) {
      state.peer.close();
      state.peer = null;
    }
  }

  function cleanupMedia() {
    if (state.media && state.media.stream) C.stopStream(state.media.stream);
    state.media = null;
    els.selfVideo.srcObject = null;
    C.show(els.selfVideo, false);
  }

  function handleError(message) {
    if (message.code === 'bad-key') {
      state.noReconnect = true;
      if (state.rpc) state.rpc.close();
      showFatal('The host key was rejected. The key may have been rotated; restart the host window.');
      return;
    }

    if (message.code === 'no-request' || message.code === 'caller-left') {
      if (state.pendingId) hideIncoming();
    }

    C.toast(els.toast, message.message || 'Something went wrong.', { error: true });
  }

  function handleClose() {
    if (state.noReconnect) return;
    clearTimeout(state.availabilityTimer);
    state.availabilityTimer = null;
    setStatus(null, 'Reconnecting…');
    els.onlineToggle.disabled = true;
    if (state.inCall) {
      cleanupCall();
      C.toast(els.toast, 'Connection lost. Reconnecting…', { error: true });
    }
    if (state.pendingId) {
      hideIncoming();
      C.toast(els.toast, 'The call request was lost. Reconnecting…', { error: true });
    }
  }

  function renderCallers() {
    if (!els.callersList) return;
    const items = Object.entries(state.callers || {})
      .map(([ip, entry]) => ({
        ip,
        name: entry && entry.name ? entry.name : '',
        rings: entry && Number.isFinite(Number(entry.rings)) ? Number(entry.rings) : 0,
        blocked: Boolean(entry && entry.blocked),
        callerName: entry && entry.callerName ? entry.callerName : '',
        names: entry && Array.isArray(entry.names) ? entry.names : [],
        lastCallAt: entry && entry.lastCallAt ? entry.lastCallAt : ''
      }))
      .filter((item) => item.rings > 0 || item.callerName || item.name || item.blocked)
      .sort(
        (a, b) =>
          b.rings - a.rings ||
          String(b.lastCallAt).localeCompare(String(a.lastCallAt)) ||
          a.ip.localeCompare(b.ip)
      );
    els.callersList.textContent = '';
    if (els.callersCount) els.callersCount.textContent = `${items.length} tracked`;
    if (els.callersEmpty) C.show(els.callersEmpty, items.length === 0);
    for (const item of items) {
      const knownNames = item.names.length ? item.names : item.callerName ? [item.callerName] : [];
      const displayName = item.name || item.callerName || 'Guest';
      const card = document.createElement('article');
      card.className = 'host-message host-caller';

      const meta = document.createElement('div');
      meta.className = 'host-message-meta';
      const name = document.createElement('strong');
      name.textContent = displayName;
      const time = document.createElement('time');
      time.dateTime = item.lastCallAt || '';
      time.textContent = item.lastCallAt ? `Last call ${formatMessageTime(item.lastCallAt)}` : 'No call time';
      const ipEl = document.createElement('span');
      ipEl.className = 'host-message-ip';
      ipEl.textContent = `IP ${item.ip}`;
      const calls = document.createElement('span');
      calls.className = 'host-message-calls';
      calls.textContent = `Called ${item.rings} ${item.rings === 1 ? 'time' : 'times'}`;
      meta.append(name);
      const showNames = knownNames.filter((value) => value !== displayName);
      if (showNames.length) {
        const namesEl = document.createElement('span');
        namesEl.className = 'host-message-caller';
        namesEl.textContent = showNames.join(', ');
        meta.append(namesEl);
      }
      meta.append(time, ipEl, calls);

      const actions = document.createElement('div');
      actions.className = 'host-message-actions';
      const inputId = `caller-label-${item.ip.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      const nameToggle = document.createElement('button');
      nameToggle.className = 'host-inline-btn host-caller-name-btn';
      nameToggle.type = 'button';
      nameToggle.textContent = 'Name';
      nameToggle.setAttribute('aria-expanded', 'false');
      nameToggle.setAttribute('aria-controls', inputId);
      const blockBtn = document.createElement('button');
      blockBtn.className = 'host-inline-btn host-inline-danger host-caller-block-btn';
      blockBtn.type = 'button';
      blockBtn.dataset.callerIp = item.ip;
      blockBtn.dataset.blocked = String(item.blocked);
      blockBtn.classList.toggle('is-blocked', item.blocked);
      blockBtn.setAttribute('aria-pressed', String(item.blocked));
      blockBtn.textContent = item.blocked ? 'Unblock IP' : 'Block IP';
      actions.append(nameToggle, blockBtn);

      const labelRow = document.createElement('div');
      labelRow.className = 'host-message-label-row host-caller-label-row';
      labelRow.hidden = true;
      const labelText = document.createElement('label');
      labelText.htmlFor = inputId;
      labelText.textContent = 'Name this IP';
      const labelInput = document.createElement('input');
      labelInput.id = inputId;
      labelInput.className = 'host-message-label-input host-caller-label-input';
      labelInput.type = 'text';
      labelInput.maxLength = 40;
      labelInput.dataset.callerIp = item.ip;
      labelInput.placeholder = item.callerName || 'Name this IP';
      labelInput.autocomplete = 'off';
      labelInput.value = item.name;
      labelRow.append(labelText, labelInput);

      card.append(meta, actions, labelRow);
      els.callersList.appendChild(card);
    }
  }

  function clearMessages() {
    if (!state.rpc || !state.rpc.connected) {
      C.toast(els.toast, 'Still reconnecting to the server. Try again in a second.', { error: true });
      return;
    }
    if (!state.messages.length) return;
    state.rpc.send({ type: 'clear-messages' });
  }

  function isCallerBlocked(ip) {
    const entry = ip && state.callers[ip];
    return Boolean(entry && entry.blocked);
  }

  function toggleHostCallNameField(force) {
    const field = els.hostCallNameField;
    const button = els.hostCallNameToggle;
    if (!field || !button) return;
    const show = typeof force === 'boolean' ? force : field.hidden;
    field.hidden = !show;
    button.setAttribute('aria-expanded', String(show));
    button.textContent = show ? 'Done' : 'Name';
    if (show && els.hostCallLabelInput && !els.hostCallLabelInput.disabled) {
      els.hostCallLabelInput.focus();
    }
  }

  function updateCallerBlockButtons() {
    if (els.hostCallBlockBtn) {
      const ip = state.callerIp;
      const blocked = isCallerBlocked(ip);
      els.hostCallBlockBtn.disabled = !ip;
      els.hostCallBlockBtn.textContent = blocked ? 'Unblock IP' : 'Block IP';
      els.hostCallBlockBtn.classList.toggle('is-blocked', blocked);
      els.hostCallBlockBtn.setAttribute('aria-pressed', String(blocked));
    }
    if (els.incomingBlockBtn) {
      const ip = state.pendingIp;
      const hasIp = Boolean(ip);
      C.show(els.incomingBlockBtn, hasIp);
      if (hasIp) {
        const blocked = isCallerBlocked(ip);
        els.incomingBlockBtn.textContent = blocked ? 'Unblock IP' : 'Block IP';
        els.incomingBlockBtn.classList.toggle('is-blocked', blocked);
        els.incomingBlockBtn.setAttribute('aria-pressed', String(blocked));
      }
    }
  }

  function setIpBlocked(ip, blocked) {
    if (!ip) return;
    const entry =
      state.callers[ip] ||
      { name: '', rings: 0, blocked: false, callerName: '', names: [], lastCallAt: '' };
    entry.blocked = Boolean(blocked);
    state.callers[ip] = entry;
    renderMessages();
    renderCallers();
    updateCallerBlockButtons();
    if (state.rpc && state.rpc.connected) {
      state.rpc.send({ type: 'caller-block', ip, blocked: Boolean(blocked) });
    }
  }

  function callerEntry(ip) {
    if (!ip) return { name: '', rings: 0 };
    const entry = state.callers[ip];
    return {
      name: entry && entry.name ? entry.name : '',
      rings: entry && Number.isFinite(Number(entry.rings)) ? Number(entry.rings) : 0,
      blocked: Boolean(entry && entry.blocked),
      callerName: entry && entry.callerName ? entry.callerName : '',
      names: entry && Array.isArray(entry.names) ? entry.names : [],
      lastCallAt: entry && entry.lastCallAt ? entry.lastCallAt : ''
    };
  }

  function callerInfoText(ip, rings, customName) {
    const parts = [];
    if (customName) parts.push(customName);
    if (ip) parts.push(`IP ${ip}`);
    const count = Number.isFinite(Number(rings)) ? Number(rings) : 0;
    parts.push(`Called ${count} ${count === 1 ? 'time' : 'times'}`);
    return parts.join(' · ');
  }

  function renderIncomingCallerInfo() {
    if (!els.incomingCallerInfo) return;
    if (!state.pendingIp) {
      C.show(els.incomingCallerInfo, false);
      return;
    }
    els.incomingCallerInfo.textContent = callerInfoText(
      state.pendingIp,
      state.pendingRings,
      state.pendingCustomName
    );
    C.show(els.incomingCallerInfo, true);
  }

  function updateCallerLabel(ip, rawName) {
    if (!ip) return;
    const name = String(rawName || '').trim().slice(0, 40);
    const entry =
      state.callers[ip] ||
      { name: '', rings: 0, blocked: false, callerName: '', names: [], lastCallAt: '' };
    entry.name = name;
    state.callers[ip] = entry;
    if (state.callerIp === ip && document.activeElement !== els.hostCallLabelInput) {
      els.hostCallLabelInput.value = name;
    }
    if (state.pendingIp === ip) {
      state.pendingCustomName = name;
      renderIncomingCallerInfo();
    }
    renderMessages();
    renderCallers();
    if (state.rpc && state.rpc.connected) {
      state.rpc.send({ type: 'caller-label', ip, name });
    }
  }

  function formatMessageTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value || '';
    try {
      return date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      return date.toLocaleString();
    }
  }

  function renderMessages() {
    if (!els.messagesList) return;
    const list = Array.isArray(state.messages) ? state.messages : [];
    els.messagesList.textContent = '';
    if (els.messagesCount) {
      els.messagesCount.textContent = `${list.length} saved`;
    }
    if (els.messagesEmpty) C.show(els.messagesEmpty, list.length === 0);
    if (els.messagesClearBtn) els.messagesClearBtn.disabled = list.length === 0;
    for (const item of list) {
      const ip = item.ip || '';
      const caller = callerEntry(ip);
      const displayName = caller.name || item.name || 'Guest';

      const card = document.createElement('article');
      card.className = 'host-message';

      const meta = document.createElement('div');
      meta.className = 'host-message-meta';
      const name = document.createElement('strong');
      name.textContent = displayName;
      const time = document.createElement('time');
      time.dateTime = item.at || '';
      time.textContent = formatMessageTime(item.at);
      const ipEl = document.createElement('span');
      ipEl.className = 'host-message-ip';
      ipEl.textContent = ip ? `IP ${ip}` : 'IP unknown';
      const calls = document.createElement('span');
      calls.className = 'host-message-calls';
      calls.textContent = `Called ${caller.rings} ${caller.rings === 1 ? 'time' : 'times'}`;
      meta.append(name);
      if (caller.name && item.name && caller.name !== item.name) {
        const original = document.createElement('span');
        original.className = 'host-message-caller';
        original.textContent = item.name;
        meta.append(original);
      }
      meta.append(time, ipEl, calls);

      const actions = document.createElement('div');
      actions.className = 'host-message-actions';
      const inputId = `msg-label-${item.id || Math.random().toString(36).slice(2)}`;
      const nameToggle = document.createElement('button');
      nameToggle.className = 'host-inline-btn host-message-name-btn';
      nameToggle.type = 'button';
      nameToggle.textContent = 'Name';
      nameToggle.setAttribute('aria-expanded', 'false');
      nameToggle.setAttribute('aria-controls', inputId);
      const blockBtn = document.createElement('button');
      blockBtn.className = 'host-inline-btn host-inline-danger host-message-block-btn';
      blockBtn.type = 'button';
      blockBtn.dataset.callerIp = ip;
      blockBtn.dataset.blocked = String(caller.blocked);
      blockBtn.disabled = !ip;
      blockBtn.classList.toggle('is-blocked', caller.blocked);
      blockBtn.setAttribute('aria-pressed', String(caller.blocked));
      blockBtn.textContent = caller.blocked ? 'Unblock IP' : 'Block IP';
      actions.append(nameToggle, blockBtn);

      const labelRow = document.createElement('div');
      labelRow.className = 'host-message-label-row';
      labelRow.hidden = true;
      const labelText = document.createElement('label');
      labelText.htmlFor = inputId;
      labelText.textContent = 'Name this IP';
      const labelInput = document.createElement('input');
      labelInput.id = inputId;
      labelInput.className = 'host-message-label-input';
      labelInput.type = 'text';
      labelInput.maxLength = 40;
      labelInput.dataset.callerIp = ip;
      labelInput.placeholder = item.name || 'Name this IP';
      labelInput.autocomplete = 'off';
      labelInput.disabled = !ip;
      labelInput.value = caller.name;
      labelRow.append(labelText, labelInput);

      const text = document.createElement('p');
      text.className = 'host-message-text';
      text.textContent = item.text || '';
      card.append(meta, actions, labelRow, text);
      els.messagesList.appendChild(card);
    }
  }

  function showFatal(text) {
    C.stopRing();
    C.closeNotification();
    C.show(els.incomingModal, false);
    if (state.inCall) cleanupCall();
    C.show(els.idleView, false);
    C.show(els.fatalView, true);
    els.fatalText.textContent = text;
    els.onlineToggle.disabled = true;
    setStatus('offline', 'Error');
    document.title = 'Callbox — error';
  }

  async function enableNotifications() {
    const granted = await C.enableNotifications();
    refreshNotifyButton();
    C.toast(
      els.toast,
      granted ? 'Desktop notifications enabled.' : 'Notification permission was not granted. The ringtone still works.',
      { error: !granted }
    );
  }

  function refreshNotifyButton() {
    if (!('Notification' in window)) {
      els.notifyBtn.hidden = true;
      return;
    }
    els.notifyBtn.hidden = Notification.permission !== 'default';
  }

  async function copyPublicUrl() {
    if (!state.publicUrl) return;
    const url = visitorUrl();
    try {
      await navigator.clipboard.writeText(url);
      els.copyBtn.textContent = 'Copied';
      setTimeout(() => {
        els.copyBtn.textContent = 'Copy';
      }, 1500);
    } catch {
      C.toast(els.toast, 'Could not copy. Select the link manually.', { error: true });
    }
  }

  function cancelReasonText(reason) {
    switch (reason) {
      case 'caller-left':
        return 'The caller hung up.';
      case 'expired':
        return 'The call request timed out.';
      case 'declined':
        return 'Call declined.';
      case 'went-offline':
        return 'You are offline. New requests are paused.';
      case 'priority':
        return 'A priority caller is calling.';
      default:
        return 'Call request cancelled.';
    }
  }

  function reasonText(reason) {
    switch (reason) {
      case 'visitor-disconnected':
        return 'The caller disconnected.';
      case 'host-disconnected':
        return 'You disconnected.';
      case 'hangup':
        return 'Call ended.';
      default:
        return 'Call ended.';
    }
  }

  els.version.textContent = `Callbox ${window.__callbox.version || ''}`.trim();
})();
