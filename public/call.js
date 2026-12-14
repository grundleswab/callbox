/* Callbox shared browser helpers: WebRTC, media, ringtone, notifications. */
'use strict';

(() => {
  const $ = (selector, root = document) => root.querySelector(selector);

  /* ---------------------------------------------------------------- */
  /* WebRTC                                                            */
  /* ---------------------------------------------------------------- */

  class CallPeer {
    constructor({ polite, iceServers, send, onRemoteStream, onState, onError }) {
      this.polite = Boolean(polite);
      this.send = send;
      this.onRemoteStream = onRemoteStream || (() => {});
      this.onState = onState || (() => {});
      this.onError = onError || (() => {});

      this.makingOffer = false;
      this.settingRemote = false;
      this.ignoreOffer = false;
      this.pendingCandidates = [];
      this.remoteStream = null;
      this.negotiationPending = false;
      this.negotiating = false;

      const pc = new RTCPeerConnection({
        iceServers: iceServers || [],
        bundlePolicy: 'max-bundle'
      });
      this.pc = pc;

      pc.onnegotiationneeded = () => {
        this.negotiationPending = true;
        this.negotiate();
      };

      pc.onicecandidate = ({ candidate }) => {
        if (candidate) this.send({ candidate });
      };

      pc.ontrack = (event) => {
        if (event.streams && event.streams[0]) {
          this.remoteStream = event.streams[0];
        } else {
          if (!this.remoteStream) this.remoteStream = new MediaStream();
          this.remoteStream.addTrack(event.track);
        }
        this.onRemoteStream(this.remoteStream, event.track);
      };

      pc.onconnectionstatechange = () => {
        this.onState(pc.connectionState, pc.iceConnectionState);
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed' && !this.polite) {
          try {
            pc.restartIce();
          } catch {
            /* ignore */
          }
        }
      };
    }

    async handleSignal(data) {
      if (!data || typeof data !== 'object') return;
      const pc = this.pc;

      if (data.description) {
        const description = data.description;
        const offerCollision =
          description.type === 'offer' && (this.makingOffer || pc.signalingState !== 'stable');
        this.ignoreOffer = !this.polite && offerCollision;
        if (this.ignoreOffer) return;

        this.settingRemote = true;
        try {
          await pc.setRemoteDescription(description);
          if (description.type === 'offer') {
            await pc.setLocalDescription();
            this.send({ description: pc.localDescription });
          }
          await this.flushCandidates();
        } catch (err) {
          this.onError(err);
        } finally {
          this.settingRemote = false;
          if (this.negotiationPending) this.negotiate();
        }
        return;
      }

      if (data.candidate) {
        if (!pc.remoteDescription) {
          this.pendingCandidates.push(data.candidate);
          return;
        }
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (err) {
          if (!this.ignoreOffer) this.onError(err);
        }
      }
    }

    async flushCandidates() {
      const candidates = this.pendingCandidates;
      this.pendingCandidates = [];
      for (const candidate of candidates) {
        try {
          await this.pc.addIceCandidate(candidate);
        } catch (err) {
          this.onError(err);
        }
      }
    }

    addStream(stream) {
      if (!stream) return;
      for (const track of stream.getTracks()) {
        const sender = this.pc.addTrack(track, stream);
        if (track.kind === 'video') {
          this.videoSender = sender;
          this.videoTrack = track;
        }
      }
    }

    async setCameraEnabled(enabled) {
      if (this.videoTrack) this.videoTrack.enabled = enabled;
      if (this.videoSender) {
        try {
          await this.videoSender.replaceTrack(enabled ? this.videoTrack : null);
        } catch {
          /* keep the track enabled state even if replaceTrack fails */
        }
      }
    }

    receiveOnly() {
      const kinds = new Set(this.pc.getTransceivers().map((t) => t.receiver.track.kind));
      for (const kind of ['audio', 'video']) {
        if (!kinds.has(kind)) {
          try {
            this.pc.addTransceiver(kind, { direction: 'recvonly' });
          } catch {
            /* ignore */
          }
        }
      }
    }

    async start() {
      this.negotiationPending = true;
      await this.negotiate();
    }

    async negotiate() {
      if (!this.negotiationPending || this.negotiating || this.settingRemote) return;
      const pc = this.pc;
      if (pc.signalingState !== 'stable') return;

      this.negotiationPending = false;
      this.negotiating = true;
      try {
        this.makingOffer = true;
        await pc.setLocalDescription();
        this.send({ description: pc.localDescription });
      } catch (err) {
        this.negotiationPending = false;
        this.onError(err);
      } finally {
        this.makingOffer = false;
        this.negotiating = false;
        if (this.negotiationPending && pc.signalingState === 'stable') this.negotiate();
      }
    }

    async capVideoBitrate(bitsPerSecond = 900000) {
      for (const sender of this.pc.getSenders()) {
        if (!sender.track || sender.track.kind !== 'video') continue;
        try {
          const params = sender.getParameters();
          if (!params.encodings || !params.encodings.length) params.encodings = [{}];
          params.encodings[0].maxBitrate = bitsPerSecond;
          params.encodings[0].maxFramerate = 24;
          await sender.setParameters(params);
        } catch {
          /* not fatal */
        }
      }
    }

    close() {
      try {
        this.pc.close();
      } catch {
        /* ignore */
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Media                                                             */
  /* ---------------------------------------------------------------- */

  async function getMedia({
    preferVideo = true,
    cameraId = '',
    micId = '',
    processedAudio = true
  } = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return {
        stream: null,
        error: Object.assign(new Error('Camera access requires HTTPS or localhost.'), {
          name: 'SecurityError'
        })
      };
    }

    const video = {
      width: { ideal: 640, max: 960 },
      height: { ideal: 480, max: 720 },
      frameRate: { ideal: 24, max: 30 },
      facingMode: 'user'
    };
    const audio = processedAudio
      ? {
          echoCancellation: { ideal: true },
          noiseSuppression: { ideal: true },
          autoGainControl: { ideal: true },
          channelCount: { ideal: 1 },
          googEchoCancellation: true,
          googAutoGainControl: true,
          googNoiseSuppression: true,
          googHighpassFilter: true
        }
      : {
          channelCount: { ideal: 1 }
        };

    const withDevice = (constraints, deviceId) => {
      if (!deviceId) return constraints;
      const { facingMode, ...rest } = constraints;
      return { ...rest, deviceId: { exact: deviceId } };
    };

    const videoWith = withDevice(video, cameraId);
    const audioWith = withDevice(audio, micId);

    // Fall back through the selected devices to system defaults if one was
    // unplugged, then to audio-only.
    const attempts = [];
    if (preferVideo) {
      attempts.push({ video: videoWith, audio: audioWith });
      if (cameraId) attempts.push({ video, audio: audioWith });
      if (micId) attempts.push({ video: false, audio: audioWith });
    } else if (micId) {
      attempts.push({ video: false, audio: audioWith });
    }
    attempts.push({ video: false, audio });

    let lastError = null;
    for (const constraints of attempts) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        return {
          stream,
          hasVideo: stream.getVideoTracks().length > 0,
          hasAudio: stream.getAudioTracks().length > 0,
          error: null
        };
      } catch (err) {
        lastError = err;
      }
    }

    return { stream: null, hasVideo: false, hasAudio: false, error: lastError };
  }

  function mediaErrorText(err) {
    if (!err) return 'Camera and microphone unavailable.';
    switch (err.name) {
      case 'NotAllowedError':
        return 'Permission to use the camera or microphone was denied.';
      case 'NotFoundError':
        return 'No camera or microphone was found.';
      case 'NotReadableError':
        return 'The camera or microphone is busy in another app.';
      case 'OverconstrainedError':
        return 'The camera does not support this quality setting.';
      case 'SecurityError':
        return 'Camera access requires HTTPS (or localhost).';
      default:
        return 'Could not open the camera or microphone.';
    }
  }

  function stopStream(stream) {
    if (!stream) return;
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    }
  }

  function attachAudioMeter(stream, bar) {
    if (!stream || !bar) return { stop() {} };
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return { stop() {} };

    let ctx = null;
    let source = null;
    let analyser = null;
    let raf = 0;

    try {
      ctx = new Ctx();
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
    } catch {
      return { stop() {} };
    }

    const data = new Uint8Array(analyser.fftSize);
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) {
        const value = (data[i] - 128) / 128;
        sum += value * value;
      }
      const rms = Math.sqrt(sum / data.length);
      bar.style.width = `${Math.min(100, Math.round(rms * 400))}%`;
      raf = requestAnimationFrame(tick);
    };

    ctx.resume().catch(() => {});
    tick();

    return {
      stop() {
        cancelAnimationFrame(raf);
        try {
          source.disconnect();
        } catch {
          /* ignore */
        }
        try {
          analyser.disconnect();
        } catch {
          /* ignore */
        }
        try {
          ctx.close();
        } catch {
          /* ignore */
        }
      }
    };
  }

  function playRemote(video, overlay) {
    if (!video || !overlay) return;

    if (!video.dataset.callboxPlayBound) {
      video.dataset.callboxPlayBound = '1';
      video.addEventListener('playing', () => {
        overlay.hidden = true;
      });
    }

    const showIfStillBlocked = () => {
      overlay.hidden = !video.paused;
    };

    let result;
    try {
      result = video.play();
    } catch {
      setTimeout(showIfStillBlocked, 300);
      return;
    }

    if (result && typeof result.then === 'function') {
      result
        .then(() => {
          overlay.hidden = true;
        })
        .catch((error) => {
          // Reassigning srcObject aborts an in-flight play(); a later track or
          // play() call succeeds, so do not show the prompt for AbortError.
          if (error && error.name === 'AbortError') return;
          setTimeout(showIfStillBlocked, 300);
        });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Ringtone                                                          */
  /* ---------------------------------------------------------------- */

  let audioContext = null;
  let ringTimer = null;

  function audio() {
    if (!audioContext) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioContext = new Ctx();
    }
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    return audioContext;
  }

  function tone(frequency, at, duration, volume) {
    const ctx = audio();
    if (!ctx) return;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(volume, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + duration + 0.03);
  }

  function playRing() {
    if (ringTimer) return;
    const pattern = () => {
      const ctx = audio();
      if (!ctx) return;
      const at = ctx.currentTime + 0.02;
      tone(880, at, 0.16, 0.07);
      tone(660, at + 0.2, 0.16, 0.07);
      tone(880, at + 0.4, 0.16, 0.06);
    };
    pattern();
    ringTimer = setInterval(pattern, 2400);
  }

  function stopRing() {
    if (ringTimer) {
      clearInterval(ringTimer);
      ringTimer = null;
    }
  }

  function unlockAudio() {
    const ctx = audio();
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  document.addEventListener('pointerdown', unlockAudio, { once: true, passive: true });

  /* ---------------------------------------------------------------- */
  /* Notifications and wake lock                                       */
  /* ---------------------------------------------------------------- */

  async function enableNotifications() {
    if (!('Notification' in window)) return false;
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') return false;
    try {
      return (await Notification.requestPermission()) === 'granted';
    } catch {
      return false;
    }
  }

  let activeNotification = null;

  function closeNotification() {
    if (!activeNotification) return;
    try {
      activeNotification.close();
    } catch {
      /* ignore */
    }
    activeNotification = null;
  }

  function notify(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    closeNotification();
    try {
      const notification = new Notification(title, {
        body,
        icon: '/callbox/favicon.svg',
        tag: 'callbox-incoming',
        renotify: true
      });
      activeNotification = notification;
      notification.onclick = () => {
        try {
          window.focus();
        } catch {
          /* ignore */
        }
        notification.close();
        if (activeNotification === notification) activeNotification = null;
      };
      notification.onclose = () => {
        if (activeNotification === notification) activeNotification = null;
      };
    } catch {
      /* notifications can fail silently */
    }
  }

  let wakeLock = null;

  async function keepScreenAwake() {
    if (!('wakeLock' in navigator)) return;
    if (document.visibilityState !== 'visible' || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } catch {
      /* wake lock is best effort */
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') keepScreenAwake();
  });

  /* ---------------------------------------------------------------- */
  /* WebSocket with reconnect                                          */
  /* ---------------------------------------------------------------- */

  function connect({ role, key, name, inviteToken, onOpen, onMessage, onClose }) {
    let socket = null;
    let stopped = false;
    let attempt = 0;
    let retryTimer = null;

    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

    const open = () => {
      if (stopped) return;
      try {
        socket = new WebSocket(url);
      } catch {
        scheduleRetry();
        return;
      }

      socket.onopen = () => {
        attempt = 0;
        try {
          const hello = { type: 'hello', role, key, name };
          if (inviteToken) hello.inviteToken = inviteToken;
          socket.send(JSON.stringify(hello));
        } catch {
          /* ignore */
        }
        if (onOpen) onOpen();
      };

      socket.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (onMessage) onMessage(message);
      };

      socket.onerror = () => {
        /* close follows */
      };

      socket.onclose = (event) => {
        socket = null;
        if (onClose) onClose(event);
        scheduleRetry();
      };
    };

    const scheduleRetry = () => {
      if (stopped) return;
      attempt += 1;
      const delay = Math.min(15000, 800 * 2 ** Math.min(attempt - 1, 4));
      clearTimeout(retryTimer);
      retryTimer = setTimeout(open, delay);
    };

    const reconnect = () => {
      if (stopped) return;
      clearTimeout(retryTimer);
      retryTimer = null;
      attempt = 0;
      if (socket) {
        const old = socket;
        socket = null;
        old.onopen = null;
        old.onmessage = null;
        old.onerror = null;
        old.onclose = null;
        try {
          old.close();
        } catch {
          /* ignore */
        }
      }
      open();
    };

    open();

    return {
      send(message) {
        if (socket && socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify(message));
          } catch {
            /* ignore */
          }
        }
      },
      close() {
        stopped = true;
        clearTimeout(retryTimer);
        try {
          if (socket) socket.close();
        } catch {
          /* ignore */
        }
      },
      reconnect,
      get connected() {
        return Boolean(socket && socket.readyState === WebSocket.OPEN);
      }
    };
  }

  /* ---------------------------------------------------------------- */
  /* Small UI helpers                                                  */
  /* ---------------------------------------------------------------- */

  function show(element, visible) {
    if (element) element.hidden = !visible;
  }

  function formatDuration(totalSeconds) {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const mins = String(Math.floor(seconds / 60)).padStart(2, '0');
    const secs = String(seconds % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function initial(name) {
    const first = Array.from(String(name || '').trim())[0];
    return first ? first.toUpperCase() : '?';
  }

  function toast(element, message, { error = false, duration = 4500 } = {}) {
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('error', error);
    element.hidden = false;
    clearTimeout(element._callboxTimer);
    element._callboxTimer = setTimeout(() => {
      element.hidden = true;
    }, duration);
  }

  function setDot(dot, state) {
    if (!dot) return;
    dot.classList.remove('online', 'busy', 'offline');
    if (state) dot.classList.add(state);
  }

  window.Callbox = {
    $,
    CallPeer,
    getMedia,
    mediaErrorText,
    stopStream,
    attachAudioMeter,
    playRemote,
    playRing,
    stopRing,
    unlockAudio,
    enableNotifications,
    notify,
    closeNotification,
    keepScreenAwake,
    connect,
    show,
    formatDuration,
    initial,
    toast,
    setDot
  };

  // The test harness and curious operators can inspect current state.
  window.__callbox = window.__callbox || {};
  window.__callbox.version = '0.1.0';
})();
