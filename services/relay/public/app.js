/* BY AI mobile companion client. Talks ONLY to this relay (same origin). */
(function () {
  'use strict';

  var store = window.localStorage;
  var state = {
    token: store.getItem('byai.token') || '',
    deviceId: store.getItem('byai.deviceId') || '',
    deviceName: store.getItem('byai.name') || '',
    desktopOnline: false,
    desktopLastSeenAt: null,
    summary: null,
    notifications: [],
    approvals: [],
    desktopId: '',
    commands: {},
    connState: 'CONNECTING',
    environment: '—',
    protocolVersion: 1
  };

  var $ = function (id) { return document.getElementById(id); };
  var screens = ['home', 'chat', 'security', 'devices', 'commands', 'notifications', 'settings'];

  function show(screen) {
    screens.forEach(function (s) {
      var el = $('m-' + s);
      if (el) el.hidden = s !== screen;
    });
    document.querySelectorAll('.m-nav button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-nav') === screen);
    });
  }

  document.querySelectorAll('[data-nav]').forEach(function (b) {
    b.addEventListener('click', function () { show(b.getAttribute('data-nav')); });
  });

  function setConn(stateName) {
    state.connState = stateName;
    var el = $('m-conn');
    el.textContent = stateName;
    el.setAttribute('data-state', stateName);
  }

  function timeOf(iso) {
    try { return new Date(iso).toLocaleTimeString(); } catch (e) { return iso; }
  }

  function greeting() {
    var h = new Date().getHours();
    return h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.';
  }

  // ---------------- pairing ----------------

  function showPairing() {
    $('screen-pairing').hidden = false;
    $('screen-main').hidden = true;
  }

  function showApp() {
    $('screen-pairing').hidden = true;
    $('screen-main').hidden = false;
    show('home');
  }

  $('btn-pair').addEventListener('click', function () {
    var code = $('pair-code').value.trim();
    var name = $('pair-name').value.trim() || 'My Phone';
    var err = $('pair-error');
    err.hidden = true;
    if (!code) { err.textContent = 'Enter the pairing code from the desktop.'; err.hidden = false; return; }
    fetch('/api/v1/pair/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: code, name: name, platform: navigator.platform || 'Android' })
    }).then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); })
      .then(function (res) {
        if (!res.ok || !res.body.ok) {
          err.textContent = res.body.error || 'Pairing failed.';
          err.hidden = false;
          return;
        }
        // Two-stage pairing: the PC must confirm this device before the
        // connection exists. Wait for the desktop APPROVE/REJECT decision.
        if (res.body.status === 'PENDING_DESKTOP_CONFIRMATION' && res.body.claimId) {
          waitForDesktopConfirmation(res.body.claimId, name, err);
          return;
        }
        finishPairing(res.body.token, res.body.deviceId, name);
      })
      .catch(function () {
        err.textContent = 'Could not reach the relay.';
        err.hidden = false;
      });
  });

  function finishPairing(token, deviceId, name) {
    state.token = token;
    state.deviceId = deviceId;
    state.deviceName = name;
    store.setItem('byai.token', token);
    store.setItem('byai.deviceId', deviceId);
    store.setItem('byai.name', name);
    connect();
  }

  /** Polls the relay until the desktop approves/rejects the claim (or it expires). */
  function waitForDesktopConfirmation(claimId, name, errEl) {
    errEl.textContent = 'Request sent. Confirm it on the PC: NEW DEVICE REQUEST \u2192 APPROVE.';
    errEl.hidden = false;
    $('btn-pair').disabled = true;
    var deadline = Date.now() + 5 * 60 * 1000;
    var timer = setInterval(function () {
      if (Date.now() > deadline) {
        clearInterval(timer);
        $('btn-pair').disabled = false;
        errEl.textContent = 'The request expired before the PC confirmed it. Pair again.';
        return;
      }
      fetch('/api/v1/pair/claim-status?claimId=' + encodeURIComponent(claimId))
        .then(function (r) { return r.json(); })
        .then(function (b) {
          if (b.status === 'APPROVED' && b.token) {
            clearInterval(timer);
            $('btn-pair').disabled = false;
            errEl.hidden = true;
            finishPairing(b.token, b.deviceId, name);
          } else if (b.status === 'REJECTED') {
            clearInterval(timer);
            $('btn-pair').disabled = false;
            errEl.textContent = 'The PC rejected this device. Pair again if this was a mistake.';
          }
          // PENDING / 404: keep waiting; unknown claims simply time out.
        })
        .catch(function () { /* transient network errors: keep polling */ });
    }, 2000);
  }

  // ---------------- live connection (SSE) ----------------

  var stream = null;

  function connect() {
    if (!state.token || !state.deviceId) { showPairing(); return; }
    setConn('CONNECTING');
    fetch('/api/v1/stream', {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({})
    }).then(function (r) {
      if (r.status === 401) { setConn('AUTHENTICATION_ERROR'); throw new Error('auth'); }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (b) {
      var es = new EventSource('/api/v1/stream?ticket=' + encodeURIComponent(b.ticket));
      stream = es;
      es.onopen = function () { setConn('CONNECTED'); sync(); };
      es.onerror = function () {
        setConn('OFFLINE');
        es.close();
        stream = null;
        setTimeout(connect, 3000); // honest reconnection loop
      };
      es.onmessage = function (m) {
        try { handle(JSON.parse(m.data)); } catch (e) { /* ignore bad frame */ }
      };
      maybeSubscribePush();
    }).catch(function (err) {
      if (String(err && err.message) === 'auth') { signOut(false); return; }
      setConn('OFFLINE');
      setTimeout(connect, 3000);
    });
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function maybeSubscribePush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (!window.isSecureContext && location.hostname !== 'localhost') return;
    if (Notification && Notification.permission === 'denied') return;

    navigator.serviceWorker.register('/sw.js').then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        if (sub) {
          return sendPushSubscribe(sub);
        }
        if (Notification && Notification.permission !== 'granted') {
          return Notification.requestPermission().then(function (p) {
            if (p === 'granted') return fetchVapidKey().then(function (pk) { return subscribeWithKey(reg, pk); });
            return undefined;
          });
        }
        return fetchVapidKey().then(function (pk) { return subscribeWithKey(reg, pk); });
      });
    }).catch(function () { /* push is best-effort */ });
  }

  function fetchVapidKey() {
    return fetch('/api/v1/push/key').then(function (r) { return r.json(); }).then(function (b) {
      if (b && b.publicKey) return b.publicKey;
      throw new Error('no vapid key');
    });
  }

  function subscribeWithKey(reg, publicKey) {
    var opts = { userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) };
    return reg.pushManager.subscribe(opts).then(function (sub) { return sendPushSubscribe(sub); });
  }

  function sendPushSubscribe(sub) {
    if (!state.token || !state.deviceId) return;
    return fetch('/api/v1/push/subscribe', {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ subscription: JSON.stringify(sub) })
    }).then(function () { store.setItem('byai.pushSubscribed', state.deviceId); });
  }

  function auth() {
    return {
      'content-type': 'application/json',
      'x-byai-device': state.deviceId,
      'x-byai-token': state.token
    };
  }

  function send(msg) {
    return fetch('/api/v1/messages', { method: 'POST', headers: auth(), body: JSON.stringify(msg) })
      .then(function (r) { return r.json().catch(function () { return {}; }); });
  }

  function sync() {
    send({ v: 1, type: 'SYNC_REQUEST' }).then(function (b) {
      if (!b || b.type !== 'SYNC_RESPONSE') return;
      state.desktopOnline = !!b.desktopOnline;
      state.desktopLastSeenAt = b.desktopLastSeenAt || state.desktopLastSeenAt;
      state.summary = b.statusSummary || state.summary;
      if (Array.isArray(b.notifications)) { state.notifications = b.notifications; renderNotifications(); renderAlerts(); }
      if (Array.isArray(b.pendingApprovals)) { state.approvals = b.pendingApprovals; maybeShowApproval(); }
      // The relay tells the phone which desktop to address, so the phone never
      // has to guess or hardcode an id.
      if (Array.isArray(b.devices)) {
        for (var i = 0; i < b.devices.length; i++) {
          if (b.devices[i] && b.devices[i].role === 'DESKTOP') {
            state.desktopId = b.devices[i].deviceId || '';
            break;
          }
        }
      }
      renderHome(); renderDevices(); renderSecurity(); renderCommands();
    });
  }

  function handle(evt) {
    switch (evt.type) {
      case 'WELCOME':
        state.environment = evt.environment; state.protocolVersion = evt.protocolVersion;
        setConn('CONNECTED');
        sync();
        break;
      case 'DESKTOP_STATUS':
        state.desktopOnline = !!evt.online;
        state.desktopLastSeenAt = evt.lastSeenAt || state.desktopLastSeenAt;
        state.summary = evt.statusSummary || state.summary;
        renderHome(); renderDevices(); renderSecurity(); renderCommands();
        break;
      case 'NOTIFICATION':
        state.notifications = [evt.notification].concat(state.notifications.filter(function (n) { return n.id !== evt.notification.id; }));
        renderNotifications(); renderAlerts();
        break;
      case 'APPROVAL_REQUEST':
        if (!state.approvals.some(function (a) { return a.approvalId === evt.approval.approvalId; })) {
          state.approvals.push(evt.approval);
        }
        maybeShowApproval();
        break;
      case 'APPROVAL_RESULT':
        state.approvals = state.approvals.filter(function (a) { return a.approvalId !== evt.approvalId; });
        hideApproval();
        break;
      case 'COMMAND_UPDATE':
      case 'COMMAND_ACCEPTED':
        applyCommandUpdate(evt);
        break;
      case 'COMMAND_REJECTED':
        applyCommandUpdate(evt);
        break;
      case 'CHAT_RESULT':
        appendChat('ai', evt.error ? ('Error: ' + evt.error) : evt.text);
        if (!evt.error && evt.text) speakIfPossible(evt.text);
        break;
      case 'FILE_TRANSFER_REQUEST':
        showFileOffer(evt.transfer);
        break;
      case 'FILE_TRANSFER_PROGRESS':
        updateFileProgress(evt.transferId, evt.bytesReceived, evt.size);
        break;
      case 'FILE_TRANSFER_DATA':
        acceptFileChunk(evt.transferId, evt.seq, evt.dataB64);
        break;
      case 'FILE_TRANSFER_RESULT':
        applyFileResult(evt.transferId, evt.status, evt.reason);
        break;
      default:
        break;
    }
  }

  // ---------------- secure file transfer (receiver side) ----------------
  // Explicit consent, visible progress, SHA-256 verification, no silent saves.
  var incoming = null;   // { transferId, filename, size, sha256, from }
  var receiving = null;  // { chunks: [], bytes: 0 }

  function showFileOffer(t) {
    incoming = { transferId: t.transferId, filename: t.filename, size: t.size, sha256: t.sha256, from: t.fromDeviceName || 'BY AI Desktop' };
    receiving = null;
    $('file-offer').hidden = false;
    $('file-offer-progress').hidden = true;
    $('file-offer-status').textContent = '';
    $('btn-file-accept').hidden = false;
    $('btn-file-reject').hidden = false;
    $('file-offer-meta').textContent = incoming.filename + ' · ' + humanBytes(incoming.size) + ' · from ' + incoming.from;
  }

  function humanBytes(n) {
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function decideTransfer(decision) {
    if (!incoming) return;
    send({ v: 1, type: 'FILE_TRANSFER_DECIDE', transferId: incoming.transferId, decision: decision });
    if (decision === 'REJECT') {
      $('file-offer-status').textContent = 'Declined.';
      setTimeout(hideFileOffer, 1200);
    } else {
      receiving = { chunks: [], bytes: 0 };
      $('btn-file-accept').hidden = true;
      $('btn-file-reject').hidden = true;
      $('file-offer-progress').hidden = false;
      $('file-offer-status').textContent = 'Receiving…';
    }
  }

  function acceptFileChunk(transferId, seq, dataB64) {
    if (!receiving || !incoming || transferId !== incoming.transferId) return;
    receiving.chunks[seq] = dataB64;
    receiving.bytes += Math.floor(dataB64.length * 3 / 4);
    updateProgress(receiving.bytes, incoming.size);
  }

  function updateFileProgress(transferId, bytes, size) {
    if (!incoming || transferId !== incoming.transferId) return;
    updateProgress(Math.max(bytes, receiving ? receiving.bytes : 0), size);
  }

  function updateProgress(bytes, size) {
    var pct = size > 0 ? Math.min(100, Math.round(bytes * 100 / size)) : 0;
    $('file-offer-fill').style.width = pct + '%';
    $('file-offer-pct').textContent = pct + '%';
  }

  function b64ToBytes(b64) {
    var bin = window.atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToHex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  function applyFileResult(transferId, status, reason) {
    if (!incoming || transferId !== incoming.transferId) return;
    if (status === 'COMPLETED') { verifyAndSave(); return; }
    var friendly = status === 'FAILED' ? 'The transfer failed' + (reason ? ': ' + reason : '.') : 'The transfer was ' + String(status || '').toLowerCase() + '.';
    $('file-offer-status').textContent = friendly;
    receiving = null;
    setTimeout(hideFileOffer, 2500);
  }

  async function verifyAndSave() {
    if (!incoming || !receiving) return;
    var missing = false;
    for (var i = 0; i < receiving.chunks.length; i++) { if (!receiving.chunks[i]) { missing = true; break; } }
    if (missing) {
      $('file-offer-status').textContent = 'Transfer incomplete — file discarded.';
      receiving = null;
      setTimeout(hideFileOffer, 2500);
      return;
    }
    try {
      var parts = receiving.chunks.map(b64ToBytes);
      var total = parts.reduce(function (n, p) { return n + p.length; }, 0);
      var all = new Uint8Array(total);
      var off = 0;
      for (var j = 0; j < parts.length; j++) { all.set(parts[j], off); off += parts[j].length; }
      var digest = await window.crypto.subtle.digest('SHA-256', all.buffer);
      if (bytesToHex(digest) !== incoming.sha256) {
        $('file-offer-status').textContent = 'Checksum mismatch — file discarded. Nothing was saved.';
        receiving = null;
        setTimeout(hideFileOffer, 3000);
        return;
      }
      // Verified: hand the bytes to the user as an explicit download.
      var blob = new Blob([all], { type: 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = incoming.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      $('file-offer-status').textContent = 'Verified by checksum. Saved as ' + incoming.filename + '.';
    } catch (e) {
      $('file-offer-status').textContent = 'Could not verify the file — it was discarded.';
    }
    receiving = null;
    setTimeout(hideFileOffer, 4000);
  }

  function hideFileOffer() {
    $('file-offer').hidden = true;
    incoming = null;
    receiving = null;
  }

  $('btn-file-accept').addEventListener('click', function () { decideTransfer('APPROVE'); });
  $('btn-file-reject').addEventListener('click', function () { decideTransfer('REJECT'); });

  // ---------------- rendering ----------------

  function renderHome() {
    $('hero-greeting').textContent = greeting();
    $('hero-pc').textContent = state.desktopOnline ? 'PC: ONLINE' : 'PC: OFFLINE';
    $('hero-pc-dot').setAttribute('data-state', state.desktopOnline ? 'online' : 'offline');
    var s = state.summary;
    $('hero-ai').textContent = s && s.aiState ? (s.aiState + (s.aiModel ? ' · ' + s.aiModel : '')) : '—';
    $('hero-sec').textContent = s && s.securityState ? s.securityState : '—';
  }

  function alertCard(n) {
    var card = document.createElement('div');
    card.className = 'card';
    var badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = n.severity + (n.groupCount > 1 ? ' ×' + n.groupCount : '');
    badge.setAttribute('data-sev', n.severity);
    var title = document.createElement('div');
    title.className = 'title';
    title.textContent = n.title;
    var meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = n.body + ' — ' + timeOf(n.createdAt);
    card.appendChild(badge); card.appendChild(title); card.appendChild(meta);
    return card;
  }

  function renderAlerts() {
    var home = $('home-alerts'); home.textContent = '';
    var sec = $('sec-alerts'); sec.textContent = '';
    var alerts = state.notifications.filter(function (n) { return n.type === 'SECURITY_ALERT' || n.severity === 'HIGH' || n.severity === 'CRITICAL'; });
    var top = alerts.slice(0, 3);
    top.forEach(function (n) { home.appendChild(alertCard(n)); });
    if (!top.length) home.appendChild(mutedCard('No recent alerts.'));
    alerts.slice(0, 20).forEach(function (n) { sec.appendChild(alertCard(n)); });
    if (!alerts.length) sec.appendChild(mutedCard('No security alerts.'));
    var s = state.summary;
    $('sec-alerts-line').textContent = s && s.alertCounts
      ? 'High: ' + s.alertCounts.high + ' · Medium: ' + s.alertCounts.medium
      : 'Alerts: —';
  }

  function mutedCard(text) {
    var c = document.createElement('div');
    c.className = 'card';
    c.appendChild(Object.assign(document.createElement('p'), { className: 'muted', textContent: text }));
    return c;
  }

  function renderNotifications() {
    var list = $('notif-list'); list.textContent = '';
    if (!state.notifications.length) { list.appendChild(mutedCard('No notifications.')); return; }
    state.notifications.forEach(function (n) {
      list.appendChild(alertCard(n));
    });
  }

  // ---------------- remote commands ----------------

  // Mirrors the desktop's read-only allowlist. The desktop enforces this
  // server-side; this list only decides what the phone offers to press.
  var COMMANDS = [
    { name: 'status.summary', label: 'Status summary', hint: 'What BY AI is doing right now' },
    { name: 'localmodel.status', label: 'Local AI status', hint: 'Your Ollama model and whether it answers' },
    { name: 'system.info', label: 'System info', hint: 'CPU, memory and disk usage' },
    { name: 'security.alerts', label: 'Recent security alerts', hint: 'Alerts recorded recently' },
    { name: 'security.scan', label: 'Run security scan', hint: 'Read-only check of the machine' }
  ];

  function renderCommands() {
    var list = $('command-list');
    if (!list) return;
    list.textContent = '';
    COMMANDS.forEach(function (cmd) {
      var st = state.commands[cmd.name] || {};
      var row = document.createElement('div');
      row.className = 'card';

      var head = document.createElement('div');
      head.className = 'row-between';

      var title = document.createElement('div');
      var name = document.createElement('div');
      name.className = 'k';
      name.textContent = cmd.label;
      var hint = document.createElement('div');
      hint.className = 'muted';
      hint.textContent = cmd.hint;
      title.appendChild(name);
      title.appendChild(hint);

      var btn = document.createElement('button');
      btn.className = 'btn-gold btn-small';
      btn.type = 'button';
      var busy = st.status && st.status !== 'COMPLETED' && st.status !== 'REJECTED' && st.status !== 'FAILED';
      btn.textContent = busy ? st.status : 'Run';
      btn.disabled = !state.desktopOnline || !state.desktopId || busy;
      btn.addEventListener('click', function () { sendCommand(cmd.name, btn); });

      head.appendChild(title);
      head.appendChild(btn);
      row.appendChild(head);

      if (st.status) {
        var status = document.createElement('div');
        status.className = 'cmd-status' + (st.status === 'REJECTED' || st.status === 'FAILED' ? ' bad' : '');
        status.textContent = st.status + (st.detail ? ' — ' + st.detail : '');
        row.appendChild(status);
      }
      list.appendChild(row);
    });
  }

  function sendCommand(name, btn) {
    if (!state.desktopId) {
      showCommandResult(name, 'REJECTED', 'The relay has not told this phone which desktop to address yet.');
      return;
    }
    if (btn) btn.disabled = true;
    state.commands[name] = { status: 'SENDING' };
    renderCommands();
    var commandId = 'cmdc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    state.commands[name] = { status: 'SENDING', commandId: commandId };
    renderCommands();
    send({
      v: 1,
      type: 'COMMAND_REQUEST',
      commandId: commandId,
      targetDeviceId: state.desktopId,
      command: name,
      parameters: {}
    }).then(function (b) {
      // A refusal comes back synchronously; anything else arrives on the stream.
      if (b && b.type === 'COMMAND_REJECTED') {
        state.commands[name] = { status: 'REJECTED', detail: b.reason || 'rejected by the relay' };
        renderCommands();
        showCommandResult(name, 'REJECTED', b.reason || 'rejected by the relay');
        return;
      }
      if (b && b.ok === false) {
        state.commands[name] = { status: 'FAILED', detail: b.error || 'the relay refused the request' };
        renderCommands();
        showCommandResult(name, 'FAILED', b.error || 'the relay refused the request');
        return;
      }
      if (b && b.type === 'COMMAND_QUEUED') {
        state.commands[name] = { status: 'QUEUED', commandId: commandId };
        renderCommands();
      }
    }).catch(function () {
      state.commands[name] = { status: 'FAILED', detail: 'could not reach the relay' };
      renderCommands();
      showCommandResult(name, 'FAILED', 'Could not reach the relay.');
    });
  }

  function showCommandResult(name, status, payload) {
    var box = $('command-result');
    if (!box) return;
    var label = 'Result';
    COMMANDS.forEach(function (c) { if (c.name === name) label = c.label; });
    $('cmd-result-title').textContent = label + ' — ' + status;
    $('cmd-result-body').textContent = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
    box.hidden = false;
  }

  function applyCommandUpdate(evt) {
    var id = evt.commandId;
    var name = '';
    for (var key in state.commands) {
      if (state.commands[key] && state.commands[key].commandId === id) { name = key; break; }
    }
    if (!name) return; // a command from another session, or one this phone did not start
    if (evt.type === 'COMMAND_REJECTED' || evt.status === 'REJECTED' || evt.status === 'FAILED') {
      state.commands[name] = {
        status: 'REJECTED',
        commandId: id,
        detail: evt.reason || evt.error || 'rejected'
      };
      renderCommands();
      showCommandResult(name, 'REJECTED', evt.reason || evt.error || 'rejected');
      return;
    }
    state.commands[name] = { status: evt.status || 'SENT', commandId: id };
    renderCommands();
    if (evt.status === 'COMPLETED') {
      showCommandResult(name, 'COMPLETED', evt.result !== undefined ? evt.result : '(no data returned)');
    } else if (evt.error) {
      showCommandResult(name, 'FAILED', evt.error);
    }
  }

  function renderDevices() {    var list = $('device-list'); list.textContent = '';
    var desktop = document.createElement('div');
    desktop.className = 'card device-row';
    desktop.innerHTML = '<div><span class="k">THIS PC</span><div class="title">BY AI Desktop</div>' +
      '<div class="meta">Windows PC</div></div>';
    var dot = document.createElement('span');
    dot.className = 'dot';
    dot.setAttribute('data-state', state.desktopOnline ? 'online' : 'offline');
    desktop.appendChild(dot);
    list.appendChild(desktop);

    var phone = document.createElement('div');
    phone.className = 'card device-row';
    phone.innerHTML = '<div><span class="k">THIS DEVICE</span><div class="title">' +
      escapeHtml(state.deviceName || 'My Phone') + '</div><div class="meta">Mobile companion</div></div>';
    var dot2 = document.createElement('span');
    dot2.className = 'dot';
    dot2.setAttribute('data-state', 'online');
    phone.appendChild(dot2);
    list.appendChild(phone);
  }

  function renderSecurity() {
    renderAlerts();
  }

  // ---------------- chat ----------------

  function appendChat(who, text) {
    var log = $('chat-log');
    var wrap = document.createElement('div');
    wrap.className = 'chat-msg ' + (who === 'user' ? 'user' : 'ai');
    var label = document.createElement('span');
    label.className = 'who';
    label.textContent = who === 'user' ? 'YOU' : 'BY AI';
    var body = document.createElement('div');
    body.textContent = text;
    wrap.appendChild(label); wrap.appendChild(body);
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }

  $('chat-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var input = $('chat-input');
    var text = input.value.trim();
    if (!text) return;
    input.value = '';
    appendChat('user', text);
    appendChat('ai', '…');
    var messageId = 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    send({ v: 1, type: 'CHAT_MESSAGE', messageId: messageId, text: text });
  });

  // ---------------- voice (works in the APK via the ByaiBridge, or with the
  // ---------------- browser's own recognition where available) ----------------

  function bridge() {
    // The Android app injects window.ByaiBridge (addJavascriptInterface).
    return (typeof window.ByaiBridge === 'object' && window.ByaiBridge) || null;
  }

  var micBtn = $('btn-chat-mic');
  var ttsStop = $('btn-tts-stop');
  if (micBtn) {
    micBtn.addEventListener('click', function () {
      var b = bridge();
      if (b && b.startVoice) {
        micBtn.textContent = 'LISTENING…';
        b.startVoice();
        return;
      }
      var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) {
        appendChat('ai', 'Voice input is not available in this browser. Use the BY AI Android app.');
        return;
      }
      var rec = new SR();
      rec.lang = navigator.language || 'en-US';
      micBtn.textContent = 'LISTENING…';
      rec.onresult = function (e) {
        var text = e.results && e.results[0] && e.results[0][0] ? e.results[0][0].transcript : '';
        if (text) {
          var input = $('chat-input');
          input.value = text;
          $('chat-form').dispatchEvent(new Event('submit'));
        }
      };
      rec.onerror = rec.onend = function () { micBtn.textContent = 'MIC'; };
      rec.start();
    });
  }

  // Voice-output hooks wired by the Android bridge; the desktop/phone chat
  // text itself NEVER depends on TTS working (spec 35).
  window.byaiVoiceResult = function (text) {
    if (micBtn) micBtn.textContent = 'MIC';
    var input = $('chat-input');
    if (input && text) {
      input.value = text;
      $('chat-form').dispatchEvent(new Event('submit'));
    }
  };
  window.byaiVoiceError = function (message) {
    if (micBtn) micBtn.textContent = 'MIC';
    appendChat('ai', message || 'I couldn\'t hear that.');
  };
  window.byaiVoiceState = function (state) {
    if (micBtn && state === 'PROCESSING') micBtn.textContent = 'PROCESSING…';
  };

  function speakIfPossible(text) {
    var b = bridge();
    if (b && b.speak) {
      b.speak(text);
      if (ttsStop) ttsStop.hidden = false;
    }
  }

  if (ttsStop) {
    ttsStop.addEventListener('click', function () {
      var b = bridge();
      if (b && b.stopSpeaking) b.stopSpeaking();
      ttsStop.hidden = true;
    });
  }

  var currentApproval = null;
  var holdTimer = null;
  var holdStart = 0;

  function maybeShowApproval() {
    if (currentApproval || !state.approvals.length) return;
    currentApproval = state.approvals[0];
    $('apr-action').textContent = currentApproval.action;
    $('apr-target').textContent = currentApproval.target || '—';
    $('apr-reason').textContent = currentApproval.reason;
    $('apr-impact').textContent = currentApproval.impact;
    $('apr-risk').textContent = currentApproval.risk;
    $('apr-operation').textContent = currentApproval.operation;
    $('approval-sheet').hidden = false;
  }

  function hideApproval() {
    currentApproval = null;
    $('approval-sheet').hidden = true;
  }

  var approveBtn = $('btn-approve');
  function holdTick() {
    var held = Date.now() - holdStart;
    approveBtn.textContent = held >= 1200 ? 'Release to approve' : 'Hold… ' + Math.min(100, Math.round(held / 12)) + '%';
  }
  approveBtn.addEventListener('touchstart', startHold);
  approveBtn.addEventListener('mousedown', startHold);
  function startHold(e) {
    e.preventDefault();
    holdStart = Date.now();
    holdTimer = setInterval(holdTick, 80);
    setTimeout(function () {
      if (holdTimer && currentApproval && Date.now() - holdStart >= 1200) {
        clearInterval(holdTimer); holdTimer = null;
        approveBtn.textContent = 'Hold to approve';
        send({ v: 1, type: 'APPROVAL_DECISION', approvalId: currentApproval.approvalId, decision: 'APPROVE' });
        hideApproval();
      }
    }, 1200);
  }
  ['touchend', 'mouseup', 'mouseleave'].forEach(function (evt) {
    approveBtn.addEventListener(evt, function () {
      if (holdTimer) { clearInterval(holdTimer); holdTimer = null; approveBtn.textContent = 'Hold to approve'; }
    });
  });

  $('btn-reject').addEventListener('click', function () {
    if (!currentApproval) return;
    send({ v: 1, type: 'APPROVAL_DECISION', approvalId: currentApproval.approvalId, decision: 'REJECT' });
    hideApproval();
  });

  // ---------------- notifications / settings ----------------

  $('btn-cmd-dismiss').addEventListener('click', function () {
    $('command-result').hidden = true;
  });

  $('btn-notif-clear').addEventListener('click', function () {
    var ids = state.notifications.map(function (n) { return n.id; });
    send({ v: 1, type: 'NOTIFICATIONS_ACK', ids: ids }).then(function () {
      state.notifications = [];
      renderNotifications(); renderAlerts();
    });
  });

  $('btn-signout').addEventListener('click', function () { signOut(true); });

  function signOut(forget) {
    if (stream) { stream.close(); stream = null; }
    if (forget) {
      store.removeItem('byai.token');
      store.removeItem('byai.deviceId');
      store.removeItem('byai.name');
      state.token = ''; state.deviceId = ''; state.deviceName = '';
    }
    showPairing();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Settings info is honest: the companion's protocol version and the relay
  // environment are known locally; the desktop version arrives via status.
  var observer = new MutationObserver(function () {
    if ($('screen-main').hidden) return;
    $('set-env').textContent = state.environment;
    $('set-desktop-version').textContent = state.summary && state.summary.aiModel ? 'model ' + state.summary.aiModel : '—';
  });
  observer.observe(document.body, { attributes: true, subtree: true, childList: true });

  // ---------------- boot ----------------
  if (state.token && state.deviceId) { showApp(); connect(); } else { showPairing(); }
})();
