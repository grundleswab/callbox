/* Callbox — visitor page logic. */
'use strict';

(() => {
  const C = window.Callbox;
  const $ = C.$;
  const inviteMatch = location.pathname.match(/^(?:\/callbox)?\/p\/([A-Za-z0-9_-]{16,96})\/?$/);
  const inviteToken = inviteMatch ? inviteMatch[1] : '';

  const els = {
    siteName: $('#siteName'),
    ownerName: $('#ownerName'),
    ownerNameInline: $('#ownerNameInline'),
    ownerNameFine: $('#ownerNameFine'),
    hostDot: $('#hostDot'),
    hostStatus: $('#hostStatus'),
    lobbyView: $('#lobbyView'),
    lobbyHint: $('#lobbyHint'),
    permissionHelp: $('#permissionHelp'),
    retryPermissionBtn: $('#retryPermissionBtn'),
    continueWithoutBtn: $('#continueWithoutBtn'),
    nameInput: $('#nameInput'),
    requestBtn: $('#requestBtn'),
    waitingView: $('#waitingView'),
    waitingTitle: $('#waitingTitle'),
    waitingText: $('#waitingText'),
    waitingAvatar: $('#waitingAvatar'),
    queueLine: $('#queueLine'),
    messageOption: $('#messageOption'),
    messageOwner: $('#messageOwner'),
    messageForm: $('#messageForm'),
    messageInput: $('#messageInput'),
    messageCount: $('#messageCount'),
    messageSendBtn: $('#messageSendBtn'),
    messageSendEndBtn: $('#messageSendEndBtn'),
    messageStatus: $('#messageStatus'),
    cancelBtn: $('#cancelBtn'),
    previewWrap: $('#previewWrap'),
    previewVideo: $('#previewVideo'),
    callView: $('#callView'),
    remoteVideo: $('#remoteVideo'),
    remoteFallback: $('#remoteFallback'),
    remoteInitial: $('#remoteInitial'),
    callPeer: $('#callPeer'),
    callTimer: $('#callTimer'),
    callState: $('#callState'),
    audioBar: $('#visitorAudioBar'),
    selfVideo: $('#selfVideo'),
    muteBtn: $('#muteBtn'),
    camBtn: $('#camBtn'),
    hangupBtn: $('#hangupBtn'),
    fullBtn: $('#fullBtn'),
    playTap: $('#playTap'),
    toast: $('#toast')
  };

  const state = {
    rpc: null,
    peer: null,
    media: null,
    config: {
      siteName: (els.siteName && els.siteName.textContent.trim()) || 'Callbox',
      ownerName: (els.ownerName && els.ownerName.textContent.trim()) || 'the host',
      maxQueue: 3
    },
    snapshot: null,
    iceServers: [],
    view: 'lobby',
    inviteToken,
    requesting: false,
    ringing: false,
    priorityRinging: false,
    inCall: false,
    startedAt: 0,
    timer: null,
    finishTimer: null,
    notice: null,
    noticeTimer: null,
    permissionBlocked: false,
    remoteMeter: null,
    requestedName: '',
    blocked: false,
    ringRevealTimer: null,
    messageSending: false,
    messageSent: false,
    endAfterMessage: false
  };

  window.__callbox = Object.assign(window.__callbox || {}, { role: 'visitor', visitor: state });

  const savedName = localStorage.getItem('callbox.name') || '';
  els.nameInput.value = savedName;

  els.nameInput.addEventListener('input', () => {
    localStorage.setItem('callbox.name', els.nameInput.value.slice(0, 40));
    if (els.nameInput.value.trim() && els.nameInput.getAttribute('aria-invalid') === 'true') {
      els.nameInput.removeAttribute('aria-invalid');
      clearNotice();
      updateRequestButton();
    }
  });

  els.nameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!els.requestBtn.disabled) requestCall();
    }
  });

  els.requestBtn.addEventListener('click', requestCall);
  els.cancelBtn.addEventListener('click', cancelRequest);
  els.messageForm.addEventListener('submit', sendMessage);
  els.messageSendEndBtn.addEventListener('click', (event) => sendMessage(event, true));
  els.messageInput.addEventListener('input', updateMessageCount);
  els.retryPermissionBtn.addEventListener('click', retryPermission);
  els.continueWithoutBtn.addEventListener('click', continueWithoutMedia);
  els.hangupBtn.addEventListener('click', hangUp);
  els.muteBtn.addEventListener('click', toggleMute);
  els.camBtn.addEventListener('click', toggleCamera);
  els.fullBtn.addEventListener('click', toggleFullscreen);
  els.playTap.addEventListener('click', () => C.playRemote(els.remoteVideo, els.playTap));

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.rpc && !state.rpc.connected) {
      state.rpc.reconnect();
    }
  });
  window.addEventListener('focus', () => {
    if (state.rpc && !state.rpc.connected) state.rpc.reconnect();
  });

  connect();
  applyConfig();
  setView('lobby');

  function setHostDot(kind) {
    document.querySelectorAll('.host-dot').forEach((dot) => C.setDot(dot, kind));
  }

  function setHostStatus(text) {
    document.querySelectorAll('.host-status').forEach((status) => {
      status.textContent = text;
    });
  }

  function connect() {
    state.rpc = C.connect({
      role: 'visitor',
      name: els.nameInput.value.trim(),
      inviteToken: state.inviteToken,
      onOpen() {
        if (!state.inCall) {
          setHostDot(null);
          setHostStatus('Connecting…');
        }
      },
      onMessage: handleMessage,
      onClose: handleSocketClose
    });
  }

  function handleMessage(message) {
    switch (message.type) {
      case 'welcome':
        state.config = { ...state.config, ...(message.config || {}) };
        state.iceServers = Array.isArray(message.iceServers) ? message.iceServers : [];
        if (message.trustedName && !els.nameInput.value.trim()) {
          els.nameInput.value = message.trustedName;
          try {
            localStorage.setItem('callbox.name', message.trustedName);
          } catch {
            /* ignore */
          }
        }
        applyConfig();
        updateSnapshot(message.snapshot);
        break;

      case 'snapshot':
        updateSnapshot(message);
        break;

      case 'queued':
        state.requesting = false;
        state.ringing = false;
        state.priorityRinging = false;
        showWaiting(false);
        updateQueue(message.position);
        break;

      case 'ringing':
        state.requesting = false;
        state.priorityRinging = Boolean(message.priority);
        showWaiting(true);
        break;

      case 'call-start':
        startCall(message);
        break;

      case 'signal':
        if (state.peer) state.peer.handleSignal(message.data);
        break;

      case 'declined':
        endRequest('Call declined', 'The host cannot take the call right now. You can try again.');
        break;

      case 'timeout':
        endRequest('No answer', 'The host did not answer. Try again in a moment.');
        break;

      case 'message-sent':
        state.messageSending = false;
        if (state.endAfterMessage) {
          state.endAfterMessage = false;
          endWaitingAfterMessage();
          break;
        }
        state.messageSent = true;
        setMessageSending(false, false);
        C.show(els.messageForm, false);
        setMessageStatus('Message sent.', false);
        break;

      case 'message-error':
        state.messageSending = false;
        state.endAfterMessage = false;
        setMessageSending(false, false);
        setMessageStatus(message.message || 'Could not send message.', true);
        break;

      case 'cancelled':
        if (state.view === 'waiting') {
          state.requesting = false;
          state.ringing = false;
          cleanupMedia();
          setView('lobby');
        }
        break;

      case 'ended':
        if (state.inCall) {
          finishCall(reasonText(message.reason));
        }
        break;

      case 'host-offline':
        endRequest('Host offline', 'The host went offline. Please try again later.');
        break;

      case 'error':
        handleError(message);
        break;

      default:
        break;
    }
  }

  function applyConfig() {
    const { siteName, ownerName } = state.config;
    els.siteName.textContent = siteName;
    els.ownerName.textContent = ownerName;
    els.ownerNameInline.textContent = ownerName;
    els.ownerNameFine.textContent = ownerName;
    if (els.messageOwner) els.messageOwner.textContent = ownerName;
    els.waitingAvatar.textContent = C.initial(ownerName);
    document.title = `${siteName} — request a video call`;
  }

  function updateSnapshot(snapshot) {
    if (!snapshot) return;
    state.snapshot = { ...(state.snapshot || {}), ...snapshot };

    if (state.snapshot.hostOnline) {
      const busy =
        state.snapshot.busy || state.snapshot.pending || state.snapshot.queue > 0;
      setHostDot(busy ? 'busy' : 'online');
      if (state.ringing) {
        setHostStatus('Ringing…');
      } else if (state.snapshot.busy) {
        setHostStatus(state.snapshot.queue
          ? `On a call · ${state.snapshot.queue} waiting`
          : 'On a call');
      } else if (state.snapshot.pending) {
        setHostStatus('Answering a call');
      } else if (state.snapshot.queue > 0) {
        setHostStatus(`${state.snapshot.queue} waiting`);
      } else {
        setHostStatus('Available now');
      }
    } else {
      setHostDot('offline');
      setHostStatus('Offline');
    }

    if (state.view === 'waiting' && !state.ringing) {
      if (state.snapshot.position > 0) updateQueue(state.snapshot.position);
      else if (state.snapshot.inCall) showWaiting(true);
    }

    updateRequestButton();
  }

  function updateRequestButton() {
    if (state.inCall) return;
    if (state.blocked) {
      els.requestBtn.disabled = true;
      els.requestBtn.textContent = 'Access blocked';
      els.lobbyHint.textContent = 'This Callbox access has been blocked.';
      return;
    }
    if (state.permissionBlocked) {
      els.requestBtn.disabled = true;
      els.requestBtn.textContent = 'Camera/mic blocked';
      return;
    }
    const snapshot = state.snapshot;
    if (!snapshot) {
      els.requestBtn.disabled = true;
      els.requestBtn.textContent = 'Connecting…';
      return;
    }

    const online = snapshot.hostOnline;
    const availableNow =
      online && !snapshot.busy && !snapshot.pending && snapshot.queue === 0;
    const full = !availableNow && snapshot.queue >= snapshot.maxQueue;
    const canRequest = online && !full;

    if (!state.requesting) {
      els.requestBtn.disabled = !canRequest;
      if (!online) els.requestBtn.textContent = 'Host is offline';
      else if (full) els.requestBtn.textContent = 'Waiting list is full';
      else if (snapshot.busy || snapshot.pending || snapshot.queue > 0)
        els.requestBtn.textContent = 'Join the waiting list';
      else els.requestBtn.textContent = 'Request a video call';
    }

    if (state.notice) return;
    if (!online) {
      els.lobbyHint.textContent = 'The host is offline right now. Check back soon.';
    } else if (full) {
      els.lobbyHint.textContent = 'Too many people are waiting. Try again in a few minutes.';
    } else if (state.requesting) {
      els.lobbyHint.textContent = 'Opening your camera and asking the host…';
    } else if (snapshot.busy || snapshot.pending) {
      els.lobbyHint.textContent =
        'The host is on a call. Join the line and they will ring you when they are free.';
    } else {
      els.lobbyHint.textContent =
        'Your camera and microphone stay off until you request a call.';
    }
  }

  function requireName() {
    const name = els.nameInput.value.trim();
    if (name) {
      els.nameInput.value = name;
      els.nameInput.removeAttribute('aria-invalid');
      return name;
    }
    els.nameInput.setAttribute('aria-invalid', 'true');
    els.nameInput.focus();
    setNotice('Please enter your name before requesting a call.');
    C.toast(els.toast, 'Please enter your name.', { error: true });
    return '';
  }

  async function requestCall() {
    if (state.requesting || state.inCall) return;
    if (!state.rpc || !state.rpc.connected || !state.snapshot) {
      C.toast(els.toast, 'Still connecting to the server. Try again in a second.', { error: true });
      return;
    }
    if (!state.snapshot.hostOnline) {
      C.toast(els.toast, 'The host is offline right now.', { error: true });
      return;
    }
    const name = requireName();
    if (!name) return;
    state.requestedName = name;

    hidePermissionHelp();
    state.requesting = true;
    state.ringing = false;
    clearNotice();
    els.requestBtn.disabled = true;
    els.requestBtn.textContent = 'Opening camera…';
    els.lobbyHint.textContent = 'Allow camera and microphone access when your browser asks.';

    const media = await C.getMedia();
    if (!state.requesting) {
      C.stopStream(media.stream);
      return;
    }
    state.media = media;

    if (!media.stream && media.error && media.error.name === 'NotAllowedError') {
      state.requesting = false;
      state.permissionBlocked = true;
      state.media = null;
      C.show(els.previewWrap, false);
      C.show(els.permissionHelp, true);
      els.requestBtn.disabled = true;
      els.requestBtn.textContent = 'Camera/mic blocked';
      setNotice('Allow camera and microphone for this site, then try again.');
      updateRequestButton();
      return;
    }

    if (media.stream) {
      els.previewVideo.srcObject = media.stream;
      C.show(els.previewWrap, media.hasVideo);
      els.previewVideo.play().catch(() => {});
    }

    if (!media.stream) {
      C.toast(
        els.toast,
        `${C.mediaErrorText(media.error)} You can still request a call and watch/listen.`,
        { error: true, duration: 7000 }
      );
    } else if (!media.hasVideo) {
      C.toast(els.toast, 'No camera found — the call will be audio only.', { duration: 5500 });
    } else if (!media.hasAudio) {
      C.toast(els.toast, 'No microphone found — the host will not hear you.', {
        duration: 5500
      });
    }

    els.requestBtn.textContent = 'Requesting…';
    state.rpc.send({ type: 'request', name, inviteToken: state.inviteToken });
  }

  function retryPermission() {
    hidePermissionHelp();
    requestCall();
  }

  function continueWithoutMedia() {
    if (state.requesting || state.inCall) return;
    if (!state.rpc || !state.rpc.connected || !state.snapshot) {
      C.toast(els.toast, 'Still connecting to the server. Try again in a second.', { error: true });
      return;
    }
    if (!state.snapshot.hostOnline) {
      C.toast(els.toast, 'The host is offline right now.', { error: true });
      return;
    }
    const name = requireName();
    if (!name) return;
    state.requestedName = name;

    hidePermissionHelp();
    clearNotice();
    state.requesting = true;
    state.ringing = false;
    state.media = null;
    els.requestBtn.disabled = true;
    els.requestBtn.textContent = 'Requesting…';
    els.lobbyHint.textContent = 'Requesting a call without camera or microphone…';
    state.rpc.send({ type: 'request', name, inviteToken: state.inviteToken });
  }

  function hidePermissionHelp() {
    state.permissionBlocked = false;
    C.show(els.permissionHelp, false);
  }

  function cancelRequest() {
    if (!state.requesting && state.view !== 'waiting') return;
    if (state.rpc) state.rpc.send({ type: 'cancel' });
    state.requesting = false;
    state.ringing = false;
    state.priorityRinging = false;
    cleanupMedia();
    hidePermissionHelp();
    setView('lobby');
    setNotice('Request cancelled.');
    updateRequestButton();
    document.title = `${state.config.siteName} — request a video call`;
  }

  function updateMessageCount() {
    if (!els.messageCount || !els.messageInput) return;
    els.messageCount.textContent = `${els.messageInput.value.length} / 140`;
  }

  function setMessageStatus(text, isError) {
    if (!els.messageStatus) return;
    els.messageStatus.textContent = text || '';
    els.messageStatus.classList.toggle('is-error', Boolean(isError));
  }

  function setMessageSending(sending, endAfter) {
    state.messageSending = Boolean(sending);
    if (els.messageSendBtn) {
      els.messageSendBtn.disabled = Boolean(sending);
      els.messageSendBtn.textContent = sending && !endAfter ? 'Sending…' : 'Send & Wait';
    }
    if (els.messageSendEndBtn) {
      els.messageSendEndBtn.disabled = Boolean(sending);
      els.messageSendEndBtn.textContent = sending && endAfter ? 'Sending…' : 'Send & end call';
    }
  }

  function resetMessageOption() {
    clearTimeout(state.ringRevealTimer);
    state.ringRevealTimer = null;
    state.messageSending = false;
    state.messageSent = false;
    state.endAfterMessage = false;
    if (els.messageOption) C.show(els.messageOption, false);
    if (els.messageForm) C.show(els.messageForm, true);
    if (els.messageInput) {
      els.messageInput.value = '';
      els.messageInput.disabled = false;
    }
    setMessageSending(false, false);
    setMessageStatus('', false);
    updateMessageCount();
  }

  function sendMessage(event, endAfter = false) {
    event.preventDefault();
    if (state.messageSending || state.messageSent) return;
    if (!state.rpc || !state.rpc.connected) {
      setMessageStatus('Connection lost. Try again in a moment.', true);
      return;
    }
    const text = els.messageInput.value.trim();
    if (!text) {
      setMessageStatus('Write a short message first.', true);
      els.messageInput.focus();
      return;
    }
    state.endAfterMessage = Boolean(endAfter);
    setMessageSending(true, Boolean(endAfter));
    setMessageStatus('', false);
    const name = state.requestedName || els.nameInput.value.trim() || 'Guest';
    state.rpc.send({ type: 'message', name, text });
  }

  function endWaitingAfterMessage() {
    if (state.rpc) state.rpc.send({ type: 'cancel' });
    state.requesting = false;
    state.ringing = false;
    state.priorityRinging = false;
    cleanupMedia();
    hidePermissionHelp();
    setView('lobby');
    setNotice('Message sent. Call ended.');
    C.toast(els.toast, 'Message sent. Call ended.');
    document.title = `${state.config.siteName} — request a video call`;
    updateRequestButton();
  }

  function showWaiting(ringing) {
    const wasRinging = state.ringing;
    state.ringing = ringing;
    setView('waiting');
    const owner = state.config.ownerName;
    if (ringing && state.priorityRinging) {
      els.waitingTitle.textContent = `Priority call to ${owner}…`;
      els.waitingText.textContent =
        'They are on another call. Accepting yours will end theirs.';
    } else {
      els.waitingTitle.textContent = ringing ? `Ringing ${owner}…` : `Waiting for ${owner}…`;
      els.waitingText.textContent = ringing
        ? 'They can see your request. Keep this tab open.'
        : 'Your request is in line. Keep this tab open.';
    }
    els.waitingAvatar.textContent = C.initial(owner);
    if (ringing) {
      els.queueLine.hidden = true;
      els.queueLine.textContent = 'Ringing now…';
      document.title = `${state.priorityRinging ? 'Priority call' : 'Ringing'} — ${state.config.siteName}`;
      if (!wasRinging) {
        resetMessageOption();
        clearTimeout(state.ringRevealTimer);
        state.ringRevealTimer = setTimeout(() => {
          state.ringRevealTimer = null;
          if (state.view === 'waiting' && state.ringing && !state.inCall) {
            C.show(els.messageOption, true);
          }
        }, 5000);
      }
    } else {
      els.queueLine.hidden = false;
      updateQueue(1);
      document.title = `Waiting — ${state.config.siteName}`;
      resetMessageOption();
    }
  }

  function updateQueue(position) {
    if (!position) {
      els.queueLine.textContent = state.ringing ? 'Ringing now…' : 'Waiting for an answer…';
      return;
    }
    if (state.ringing) {
      els.queueLine.textContent = 'Ringing now…';
    } else if (position <= 1) {
      els.queueLine.textContent = 'You are next in line';
    } else {
      const ahead = position - 1;
      els.queueLine.textContent = `${ahead} ${ahead === 1 ? 'person' : 'people'} ahead of you`;
    }
  }

  function startCall(message) {
    state.requesting = false;
    state.ringing = false;
    state.priorityRinging = false;
    state.inCall = true;
    state.startedAt = 0;
    if (state.remoteMeter) {
      state.remoteMeter.stop();
      state.remoteMeter = null;
    }
    els.audioBar.style.width = '0';
    setView('call');
    C.keepScreenAwake();

    const peerName = message.peerName || state.config.ownerName;
    els.callPeer.textContent = peerName;
    els.remoteInitial.textContent = C.initial(peerName);
    els.callTimer.textContent = '00:00';
    els.callState.hidden = false;
    els.callState.textContent = 'Connecting…';
    els.playTap.hidden = true;
    C.show(els.remoteFallback, false);
    document.title = `In call — ${state.config.siteName}`;

    cleanupPeer();

    const peer = new C.CallPeer({
      polite: false,
      iceServers:
        Array.isArray(message.iceServers) && message.iceServers.length
          ? message.iceServers
          : state.iceServers,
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

    if (state.media && state.media.stream) {
      peer.addStream(state.media.stream);
      els.selfVideo.srcObject = state.media.stream;
      C.show(els.selfVideo, state.media.hasVideo);
      els.selfVideo.play().catch(() => {});
    } else {
      peer.receiveOnly();
    }

    updateMediaButtons();
    peer.start();
  }

  function attachRemote(stream) {
    if (els.remoteVideo.srcObject !== stream) {
      els.remoteVideo.srcObject = stream;
    }
    C.playRemote(els.remoteVideo, els.playTap);

    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack && !state.remoteMeter) {
      state.remoteMeter = C.attachAudioMeter(
        new MediaStream([audioTrack]),
        els.audioBar
      );
    }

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
        setTimeout(() => {
          if (state.inCall) els.callState.hidden = true;
        }, 1800);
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
    els.muteBtn.classList.toggle(
      'is-off',
      Boolean(hasAudio && !stream.getAudioTracks()[0].enabled)
    );
    els.camBtn.classList.toggle(
      'is-off',
      Boolean(hasVideo && !stream.getVideoTracks()[0].enabled)
    );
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

  function finishCall(message, sendToLobby = true) {
    cleanupCall();
    if (sendToLobby) {
      setView('lobby');
      setNotice(message);
      C.toast(els.toast, message);
    }
    updateRequestButton();
  }

  function cleanupCall() {
    clearInterval(state.timer);
    state.timer = null;
    clearTimeout(state.finishTimer);
    state.finishTimer = null;
    state.startedAt = 0;
    state.ringing = false;
    state.priorityRinging = false;
    state.inCall = false;
    cleanupPeer();
    cleanupMedia();
    if (state.remoteMeter) {
      state.remoteMeter.stop();
      state.remoteMeter = null;
    }
    els.audioBar.style.width = '0';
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
    document.title = `${state.config.siteName} — request a video call`;
    setView('lobby');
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
    els.previewVideo.srcObject = null;
    C.show(els.previewWrap, false);
    els.selfVideo.srcObject = null;
    C.show(els.selfVideo, false);
  }

  function endRequest(title, text) {
    state.requesting = false;
    state.ringing = false;
    state.priorityRinging = false;
    cleanupPeer();
    cleanupMedia();
    hidePermissionHelp();
    setView('lobby');
    setNotice(text);
    C.toast(els.toast, title);
    document.title = `${state.config.siteName} — request a video call`;
    updateRequestButton();
  }

  function handleError(message) {
    if (message.code === 'blocked') {
      state.blocked = true;
      state.requesting = false;
      state.ringing = false;
      state.priorityRinging = false;
      cleanupPeer();
      cleanupMedia();
      hidePermissionHelp();
      setView('lobby');
      setNotice('This Callbox access has been blocked.');
      C.toast(els.toast, 'This Callbox access has been blocked.', { error: true });
      if (state.rpc) state.rpc.close();
      updateRequestButton();
      return;
    }
    state.requesting = false;
    state.ringing = false;
    state.priorityRinging = false;
    if (!state.inCall) {
      cleanupPeer();
      cleanupMedia();
      hidePermissionHelp();
      setView('lobby');
      if (message.code === 'name-required') {
        els.nameInput.setAttribute('aria-invalid', 'true');
        els.nameInput.focus();
      }
      setNotice(message.message || 'Something went wrong. Try again.');
      C.toast(els.toast, message.message || 'Something went wrong.', { error: true });
      updateRequestButton();
    }
  }

  function handleSocketClose() {
    if (state.blocked) {
      setHostDot('offline');
      setHostStatus('Offline');
      return;
    }
    if (state.inCall) {
      cleanupCall();
      setNotice('Connection lost. Reconnecting…');
      C.toast(els.toast, 'Connection lost. Reconnecting…', { error: true });
    } else if (state.view === 'waiting' || state.requesting) {
      state.requesting = false;
      state.ringing = false;
      state.priorityRinging = false;
      cleanupMedia();
      setView('lobby');
      setNotice('Connection lost. Reconnecting…');
    }
    setHostDot('offline');
    setHostStatus('Reconnecting…');
  }

  function setView(view) {
    state.view = view;
    if (view !== 'waiting') resetMessageOption();
    if (view !== 'lobby') hidePermissionHelp();
    C.show(els.lobbyView, view === 'lobby');
    C.show(els.waitingView, view === 'waiting');
    C.show(els.callView, view === 'call');
    C.show(
      els.previewWrap,
      view !== 'call' && Boolean(state.media && state.media.stream && state.media.hasVideo)
    );
  }

  function setNotice(text) {
    state.notice = text;
    els.lobbyHint.textContent = text;
    clearTimeout(state.noticeTimer);
    state.noticeTimer = setTimeout(() => {
      state.notice = null;
      updateRequestButton();
    }, 9000);
  }

  function clearNotice() {
    state.notice = null;
    clearTimeout(state.noticeTimer);
  }

  function reasonText(reason) {
    switch (reason) {
      case 'visitor-disconnected':
        return 'The call disconnected.';
      case 'host-disconnected':
        return 'The host disconnected.';
      case 'preempted':
        return 'The host ended this call for a priority caller.';
      case 'hangup':
        return 'Call ended.';
      default:
        return 'Call ended.';
    }
  }
})();

/* Periodically wink the Callbox logo and favicon with the speaker icon (same timing as swab.party) */
(() => {
  const mark = document.querySelector('.brand-mark');
  if (!mark) return;
  const icon = document.querySelector('link[rel="icon"]');
  const openHref = icon ? icon.getAttribute('href') || '/logo-mark.webp' : '';
  const winkHref = '/logo-mark-wink.webp';

  const CYCLE_MS = 12000;
  const FIRST_WINK_MS = 2000;
  const WINK_DURATION_MS = 650;

  let nextWinkAt = performance.now() + FIRST_WINK_MS;
  let winkTimer = null;

  function setFavicon(href) {
    if (icon && href && icon.getAttribute('href') !== href) {
      icon.setAttribute('href', href);
    }
  }

  function tick() {
    const now = performance.now();
    if (now >= nextWinkAt) {
      mark.classList.add('is-winking');
      setFavicon(winkHref);
      window.clearTimeout(winkTimer);
      winkTimer = window.setTimeout(() => {
        mark.classList.remove('is-winking');
        setFavicon(openHref);
      }, WINK_DURATION_MS);
      nextWinkAt += CYCLE_MS;
      while (nextWinkAt <= now) nextWinkAt += CYCLE_MS;
    }
    const delay = Math.max(16, Math.ceil(nextWinkAt - performance.now()));
    window.setTimeout(tick, delay);
  }

  tick();
})();
