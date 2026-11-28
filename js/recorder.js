/* Leakvue — record a scan from the LeakVue, either running it ourselves or alongside its own app.
 *
 * "Direct" (LeakVue 2, since 28 Nov 2026): with the ALD app closed the LeakVue advertises, we find it by
 * scanning, connect, and unlock it exactly as the ALD app does (from the owner's Bluetooth captures):
 * subscribe, the text "0x01" to flow control, then ATr+BINREQ and AT+BINREQACK to the Bluetooth chip's
 * command service, each answered OK. Then, like the ALD app's sensor screen, we send L then C every
 * 1.2 s (C answers with one level, feeding the settled light), B to start a scan and Q to stop it.
 * Only those letters, nothing else.
 *
 * "Record alongside": the tech starts the test in the ALD app (LeakVue 2) or the old LeakVue 1 app as
 * usual. That app holds the Bluetooth link and tells the device to start; iOS also passes the device's
 * readings to us when we connect to the same device (see CLAUDE.md, Experiment A). We only listen:
 * one subscribe to the readings value, never a read or a write.
 *
 * The recording lives here, not in the test screen, so it carries on (and keeps saving) if the tech
 * switches screens. While a test screen shows the test being recorded it attaches a "sink" and saves
 * the readings itself; otherwise we save them straight to the database. Readings are saved about every
 * two seconds, so a crash or a phone call loses at most that much.
 *
 * Readings are stored the way calc.js expects: [secondsSinceStart, levelInches], level relative to the
 * first reading (higher = more water). Out-of-zone readings are skipped and counted.
 */
(function () {
  'use strict';
  const LV = window.LV;
  const D = LV.decode;

  const DSPS = '0783b03e-8535-b5a0-7140-a304d2495cb7';          // LeakVue 2 serial port
  const LEAKVUE1_SERVICE = '5a460000-4bd6-4b1a-acd4-456a038e3bae'; // LeakVue 1
  const CL_IN = '914f8fb9-e8cd-411d-b7d1-14594de45425';    // Bluetooth chip's AT command in (write with response)
  const CL_OUT = '3bb535aa-50b2-4fbe-aa09-6b06dc59a404';   // its reply (read)
  const CL_READY = 'e2048b39-d4f9-4a45-9f25-1856c10d5639'; // "reply ready" (notify)
  const TO_DEVICE = '0783b03e-8535-b5a0-7140-a304d2495cba'; // letters go here (write without response)
  const FLOW = '0783b03e-8535-b5a0-7140-a304d2495cb9';      // serial-port flow control
  const POLL_MS = 1230;                                      // the ALD sensor screen's L, C rhythm
  const SCAN_MS = 4000;
  const SAVE_MS = 2000;
  const QUIET_MS = 4000; // no reading for this long = "waiting for readings"

  const st = {
    status: 'idle',   // idle | finding | choose | none | connecting | connected | error
    message: '',
    device: null,     // { id, name, model: 1 | 2, service, characteristic, direct, cmd, flow, clIn, clOut, clReady }
    version: '',      // firmware version a direct LeakVue 2 reported ("V2.0.5")
    candidates: [],   // [{ deviceId, name }] when more than one LeakVue is connected
    level: null,      // latest level in inches (absolute, only for "change since")
    lastAt: 0,        // Date.now() of the latest frame
    outOfZone: false, // latest frame said the float is out of the testing zone
    slow: false,      // latest frame had no packet number (ALD Sensor Details / old app's Delta screen)
    active: null,     // { testId, scanId, start, durationSec, readings, skipped, base, sink }
    recent: [],       // last ~45 s of [seconds, inches] for the "settled" light
    errTimes: [],     // Date.now() of out-of-zone frames in the last 10 s
  };
  const listeners = new Set();
  const sinks = new Map(); // testId -> fn(active)
  let saveTimer = null;
  let tickTimer = null;
  let pollTimer = null;
  let readyWaiters = [];

  function emit(kind) { listeners.forEach((fn) => { try { fn(kind, st); } catch (e) { console.error(e); } }); }
  function set(patch, kind) { Object.assign(st, patch); emit(kind || 'state'); }
  const norm = (u) => D.normUuid(u);

  function available() { return !!(LV.ble && LV.ble.available()); }
  function connected() { return st.status === 'connected'; }

  /** Find the LeakVue another app already has open, and connect to it. */
  async function connect() {
    if (!available()) { set({ status: 'error', message: 'Recording from the LeakVue works in the iPhone/iPad app.' }); return; }
    if (LV.labConnectedId && LV.labConnectedId()) {
      set({ status: 'error', message: 'The Lab is connected to a device. Open Lab and tap Disconnect first.' });
      return;
    }
    set({ status: 'finding', message: '', candidates: [] });
    try {
      const on = await LV.ble.init();
      if (!on) { set({ status: 'error', message: 'Bluetooth is off. Turn it on in Control Center, then try again.' }); return; }
      // 1. A LeakVue its own app already has open: record alongside, send nothing.
      const found = ((await LV.ble.alreadyConnected([DSPS, LEAKVUE1_SERVICE])) || []).filter((d) => d && d.deviceId);
      if (found.length > 1) { set({ status: 'choose', candidates: found.map((d) => Object.assign({ how: 'alongside' }, d)) }); return; }
      if (found.length === 1) { await connectTo(found[0].deviceId, found[0].name, 'alongside'); return; }
      // 2. Otherwise look for a LeakVue 2 that is free (advertising) and run it ourselves.
      set({ status: 'finding', message: 'Looking for a LeakVue 2 nearby…' });
      const heard = new Map();
      let lv1 = false;
      await LV.ble.startScan((r) => {
        const dev = r && r.device;
        if (!dev || !dev.deviceId) return;
        const uuids = (r.uuids || []).map(norm);
        const name = dev.name || r.localName || '';
        if (uuids.includes(LEAKVUE1_SERVICE)) lv1 = true;
        if (!uuids.includes(DSPS) && !/leakvue/i.test(name)) return;
        const prev = heard.get(dev.deviceId);
        heard.set(dev.deviceId, { deviceId: dev.deviceId, name: /leakvue/i.test(name) ? name : (prev && prev.name) || name, rssi: r.rssi, how: 'direct' });
      });
      await new Promise((r) => setTimeout(r, SCAN_MS));
      await LV.ble.stopScan();
      const free = Array.from(heard.values()).sort((a, b) => (b.rssi || -999) - (a.rssi || -999));
      if (!free.length) {
        set({ status: 'none', message: lv1
          ? 'Found a LeakVue 1. It can only be recorded alongside the old LeakVue 1 app: open that app, connect it, then tap Connect LeakVue again.'
          : 'No LeakVue found. Turn the LeakVue on and hold the phone near it. (If you use the ALD app, connect it there first instead.)' });
        return;
      }
      if (free.length > 1) { set({ status: 'choose', candidates: free }); return; }
      await connectTo(free[0].deviceId, free[0].name, 'direct');
    } catch (err) {
      set({ status: 'error', message: LV.native.errText(err) });
    }
  }

  /** how: 'alongside' (its own app holds it: listen only) or 'direct' (we run it). */
  async function connectTo(id, name, how) {
    set({ status: 'connecting', message: how === 'direct' ? 'Connecting and unlocking the LeakVue…' : '', candidates: [] });
    try {
      await LV.ble.connect(id, () => onLost(id));
      const services = await LV.ble.services(id);
      let device = null;
      const ch = {};
      for (const svc of services) {
        for (const chr of svc.characteristics || []) {
          const u = norm(chr.uuid);
          const ref = { service: svc.uuid, uuid: chr.uuid };
          if (u === D.LEAKVUE1_DATA_UUID) device = { id, name: name || 'LeakVue', model: 1, service: svc.uuid, characteristic: chr.uuid };
          else if (u === D.LEAKVUE_DATA_UUID && !device) device = { id, name: name || 'LeakVue', model: 2, service: svc.uuid, characteristic: chr.uuid };
          if (u === TO_DEVICE) ch.cmd = ref;
          if (u === FLOW) ch.flow = ref;
          if (u === CL_IN) ch.clIn = ref;
          if (u === CL_OUT) ch.clOut = ref;
          if (u === CL_READY) ch.clReady = ref;
        }
      }
      if (!device) {
        try { await LV.ble.disconnect(id); } catch (_) { /* gone */ }
        set({ status: 'error', message: 'That device does not look like a LeakVue (no readings value found).' });
        return;
      }
      const direct = how === 'direct' && device.model === 2 && ch.cmd && ch.flow && ch.clIn && ch.clOut && ch.clReady;
      Object.assign(device, ch, { direct: !!direct });
      st.device = device;
      st.version = '';
      if (direct) {
        // Subscribe in the ALD app's order: reply-ready, data, flow control.
        await LV.ble.subscribe(id, ch.clReady.service, ch.clReady.uuid, () => { const w = readyWaiters; readyWaiters = []; w.forEach((f) => f()); });
        await LV.ble.subscribe(id, device.service, device.characteristic, onValue);
        await LV.ble.subscribe(id, ch.flow.service, ch.flow.uuid, () => {});
        await unlock(device);
      } else {
        if (how === 'direct' && device.model === 1) throw new Error('this is a LeakVue 1; run its test in the old LeakVue 1 app and connect again to record alongside');
        await LV.ble.subscribe(id, device.service, device.characteristic, onValue);
      }
      set({ status: 'connected', connectedAt: Date.now(), level: null, lastAt: 0, outOfZone: false, slow: false, message: '', recent: [], errTimes: [] });
      tickTimer = tickTimer || setInterval(() => emit('tick'), 1000);
      if (direct) startPolling();
    } catch (err) {
      const d = st.device;
      st.device = null;
      if (d) { try { await LV.ble.disconnect(d.id); } catch (_) { /* gone */ } }
      set({ status: 'error', message: 'Could not connect: ' + LV.native.errText(err), device: null });
    }
  }

  /* ---------- running a LeakVue 2 ourselves ---------- */
  const textHex = (txt) => Array.from(txt).map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  function nextReady(ms) {
    return new Promise((resolve) => {
      const f = () => { clearTimeout(timer); resolve(true); };
      const timer = setTimeout(() => { readyWaiters = readyWaiters.filter((x) => x !== f); resolve(false); }, ms);
      readyWaiters.push(f);
    });
  }
  /** The ALD app's connect-time handshake, step for step. Throws if the LeakVue doesn't answer OK. */
  async function unlock(d) {
    await LV.ble.writeNoReply(d.id, d.flow.service, d.flow.uuid, textHex('0x01'));
    for (const cmd of ['ATr+BINREQ', 'AT+BINREQACK']) {
      const ready = nextReady(3000);
      await LV.ble.write(d.id, d.clIn.service, d.clIn.uuid, textHex(cmd) + '00');
      await ready;
      const ans = D.ascii(D.hexToBytes(await LV.ble.read(d.id, d.clOut.service, d.clOut.uuid)).filter((b) => b >= 32));
      if (!/OK/.test(ans)) throw new Error('the LeakVue didn\'t accept the connection (it answered "' + (ans || 'nothing') + '")');
    }
    await send('V'); // the ALD app asks for the firmware version next; the answer comes back as text
  }
  async function send(letter) {
    const d = st.device;
    if (!d || !d.direct) return;
    await LV.ble.writeNoReply(d.id, d.cmd.service, d.cmd.uuid, textHex(letter));
  }
  // Like the ALD app's sensor screen: L, then C ~0.1 s later; C answers with one level (~1 a second).
  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!connected() || st.active || !st.device || !st.device.direct) return;
      send('L').then(() => setTimeout(() => { if (!st.active) send('C').catch(() => {}); }, 110)).catch(() => {});
    }, POLL_MS);
  }
  function stopPolling() { clearInterval(pollTimer); pollTimer = null; }

  async function disconnect() {
    const d = st.device;
    if (st.active) await stopRecording('stopped');
    stopPolling();
    set({ status: 'idle', device: null, level: null, message: '' });
    clearInterval(tickTimer); tickTimer = null;
    // This only ends OUR link; the ALD app keeps its own connection and its test keeps running.
    if (d) { try { await LV.ble.disconnect(d.id); } catch (_) { /* already gone */ } }
  }

  function onLost(id) {
    if (!st.device || st.device.id !== id) return;
    const wasRecording = !!st.active;
    const wasDirect = st.device.direct;
    stopPolling();
    if (wasRecording) stopRecording('lost');
    set({ status: 'error', device: null, level: null,
      message: 'Lost the LeakVue connection.' + (wasRecording ? ' The readings so far are saved.' : '') +
        (wasDirect ? ' Check the LeakVue is on and the phone is near it, then tap Connect LeakVue.' : ' Check the LeakVue app is still connected, then tap Connect LeakVue.') });
    clearInterval(tickTimer); tickTimer = null;
  }

  /** One frame from the device: hex string. */
  function onValue(hex) {
    const d = st.device;
    if (!d) return;
    const bytes = D.hexToBytes(hex);
    if (d.direct && bytes[0] === 0x56 && bytes.length >= 4) { st.version = D.ascii(bytes.filter((b) => b >= 32)); emit('state'); return; }
    let r = null;
    if (d.model === 1) {
      const x = D.leakvue1(bytes);
      if (x) r = { error: x.error, inches: x.inches, counter: x.counter };
    } else {
      const x = D.leakvue(bytes);
      if (x) r = { error: x.error, inches: x.error ? null : x.px * D.LEAKVUE_IN_PER_PX, counter: x.counter };
    }
    if (!r) return; // not a reading (the 1-byte "01", Align picture pieces)
    const now = Date.now();
    st.lastAt = now;
    st.slow = r.counter == null;
    st.outOfZone = !!r.error;
    st.errTimes = st.errTimes.filter((x) => now - x < 10000);
    if (r.error) st.errTimes.push(now);
    else {
      st.level = r.inches;
      st.recent.push([now / 1000, r.inches]);
      while (st.recent.length && st.recent[0][0] < now / 1000 - 45) st.recent.shift();
    }
    const a = st.active;
    if (a) {
      if (r.error) a.skipped++;
      else {
        if (a.base == null) a.base = r.inches;
        a.readings.push([Math.round((now - a.start) / 10) / 100, Math.round((r.inches - a.base) * 1e7) / 1e7]);
      }
      if ((now - a.start) / 1000 >= a.durationSec) { stopRecording('done'); return; }
    }
    emit('reading');
  }

  /* ---------- recording ---------- */

  function startRecording(opts) {
    if (!connected()) throw new Error('Connect the LeakVue first.');
    if (st.active) throw new Error('Already recording a scan.');
    st.active = {
      testId: opts.testId, scanId: opts.scanId, start: Date.now(), durationSec: opts.durationSec || 900,
      readings: [], skipped: 0, base: null, direct: !!(st.device && st.device.direct),
    };
    if (st.active.direct) {
      stopPolling();
      send('B').catch((err) => { console.error(err); }); // start the LeakVue's test
    }
    LV.native.keepAwake(true);
    saveTimer = setInterval(persist, SAVE_MS);
    emit('started');
    return st.active;
  }

  /** reason: 'done' (time is up), 'stopped' (tech), 'lost' (connection). */
  async function stopRecording(reason) {
    const a = st.active;
    if (!a) return;
    clearInterval(saveTimer); saveTimer = null;
    a.endReason = reason || 'stopped';
    if (a.direct && reason !== 'lost') { try { await send('Q'); } catch (_) { /* gone */ } } // stop the LeakVue's test
    await persist(a);
    st.active = null;
    if (a.direct && connected()) startPolling();
    LV.native.keepAwake(false);
    listeners.forEach((fn) => { try { fn('finished', st, a); } catch (e) { console.error(e); } });
  }

  /** Save the readings so far: through the test screen if it is showing this test, else to the database. */
  async function persist(a) {
    a = a || st.active;
    if (!a) return;
    const sink = sinks.get(a.testId);
    if (sink) { sink(a); return; }
    try {
      const t = await LV.db.getTest(a.testId);
      const s = t && (t.scans || []).find((x) => x.id === a.scanId);
      if (!s) { if (st.active === a) stopRecording('gone'); return; }
      s.readings = a.readings.slice();
      s.skipped = a.skipped;
      await LV.db.saveTest(t);
    } catch (err) { console.error('Saving readings failed', err); }
  }

  /** A test screen showing testId takes over saving while it is open. Returns a function that detaches it. */
  function attach(testId, fn) {
    sinks.set(testId, fn);
    return () => { if (sinks.get(testId) === fn) sinks.delete(testId); };
  }

  /** fn(kind, state, extra): kind is state | reading | tick | started | finished */
  function on(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  LV.recorder = {
    available, connected, connect, connectTo, disconnect, startRecording, stopRecording, attach, on,
    state: () => st,
    quiet: () => connected() && Date.now() - (st.lastAt || st.connectedAt || 0) > QUIET_MS,
    heard: () => st.lastAt > 0,
    direct: () => !!(st.device && st.device.direct),
    recent: () => st.recent,
    // One stray out-of-zone frame is normal; several in 10 s means the float is at the edge.
    zoneTrouble: () => st.outOfZone || st.errTimes.filter((x) => Date.now() - x < 10000).length >= 3,
    recordingScan: () => (st.active ? st.active.scanId : null),
  };
})();
