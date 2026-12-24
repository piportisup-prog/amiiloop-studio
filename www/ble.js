// Amiiloop Studio — Dual-Mode BLE Driver
// Automatically uses native @capacitor-community/bluetooth-le inside Android APK
// and falls back to Web Bluetooth API when running in Chrome (PWA).

(function () {
  const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  const NUS_WRITE = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
  const NUS_NOTIFY = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
  const BATTERY_SERVICE = '0000180f-0000-1000-8000-00805f9b34fb';
  const BATTERY_CHAR = '00002a19-0000-1000-8000-00805f9b34fb';

  const KNOWN_OPTIONAL_SERVICES = [
    NUS_SERVICE,
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '0000fff0-0000-1000-8000-00805f9b34fb',
    '0000fee0-0000-1000-8000-00805f9b34fb',
    '0000180a-0000-1000-8000-00805f9b34fb',
    BATTERY_SERVICE
  ];

  function toHex(bytes) {
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join(' ');
  }

  function parseHex(str) {
    const clean = (str || '').replace(/[^0-9a-fA-F]/g, '');
    if (clean.length === 0 || clean.length % 2 !== 0) {
      throw new Error('Введите чётное количество hex-символов (например: a0 b0)');
    }
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(clean.substr(i * 2, 2), 16);
    }
    return out;
  }

  function toDataView(uint8) {
    return new DataView(uint8.buffer, uint8.byteOffset, uint8.byteLength);
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function bytesContain(haystack, needle) {
    if (needle.length === 0) return true;
    for (let i = 0; i <= haystack.length - needle.length; i++) {
      let ok = true;
      for (let j = 0; j < needle.length; j++) {
        if (haystack[i + j] !== needle[j]) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }

  function isNativeCapacitor() {
    return !!(
      typeof window !== 'undefined' &&
      window.Capacitor &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform() &&
      window.NativeBleClient
    );
  }

  class AmiiloopBLE {
    constructor() {
      this.native = isNativeCapacitor();
      this.nativeInitialized = false;
      this.nativeConnected = false;
      this.device = null; // web device OR { id, name, deviceId }
      this.server = null;
      this.service = null;
      this.writeChar = null;
      this.notifyChar = null;
      this.nativeWriteTarget = null; // { service, char, writeNoResp }
      this.nativeNotifyTarget = null; // { service, char }
      this.rxWaiters = [];
      this.rxBuffer = [];
      this.onLog = () => {};
      this.onStateChange = () => {};
      this.busy = false;
      this.batteryLevel = null;
      this.serviceUuidUsed = null;
    }

    isSupported() {
      this.native = isNativeCapacitor();
      if (this.native) return true;
      return typeof navigator !== 'undefined' && !!navigator.bluetooth;
    }

    isConnected() {
      if (this.native) {
        return !!(this.nativeConnected && this.device && this.nativeWriteTarget);
      }
      return !!(this.device && this.device.gatt && this.device.gatt.connected && this.writeChar);
    }

    emitLog(msg) {
      this.onLog(msg);
    }

    emitState() {
      this.onStateChange({
        connected: this.isConnected(),
        busy: this.busy,
        name: this.device ? (this.device.name || 'BLE-устройство') : '',
        id: this.device ? (this.device.deviceId || this.device.id || '') : '',
        serviceUuid: this.serviceUuidUsed,
        batteryLevel: this.batteryLevel
      });
    }

    _onIncomingBytes(bytes) {
      this.emitLog(`RX <- ${toHex(bytes)}`);
      this.rxBuffer.push(...bytes);
      if (this.rxBuffer.length > 512) {
        this.rxBuffer = this.rxBuffer.slice(-512);
      }
      this._resolveWaiters();
    }

    async connect(options = {}) {
      this.native = isNativeCapacitor();
      if (!this.isSupported()) {
        throw new Error('Bluetooth недоступен в текущем режиме.');
      }
      if (this.isConnected()) {
        await this.disconnect();
        return false;
      }
      if (this.native) {
        return await this._connectNative(options);
      }
      return await this._connectWeb(options);
    }

    // === NATIVE CAPACITOR ANDROID BLE ===
    async _ensureNativeInit() {
      if (this.nativeInitialized) return;
      const BleClient = window.NativeBleClient;
      await BleClient.initialize({ androidNeverForLocation: true });
      this.nativeInitialized = true;
      this.emitLog('Native Android BLE инициализирован.');
    }

    async _connectNative(options = {}) {
      const BleClient = window.NativeBleClient;
      await this._ensureNativeInit();
      this.emitLog('Поиск BLE-устройств (Android Native)...');

      const reqOpts = options.filterAmiibo
        ? { services: [NUS_SERVICE], optionalServices: KNOWN_OPTIONAL_SERVICES }
        : { optionalServices: KNOWN_OPTIONAL_SERVICES };

      const dev = await BleClient.requestDevice(reqOpts);
      return await this._attachNativeDevice(dev);
    }

    async _attachNativeDevice(dev) {
      const BleClient = window.NativeBleClient;
      this.device = { id: dev.deviceId, deviceId: dev.deviceId, name: dev.name || 'BLE-устройство' };
      this.batteryLevel = null;
      this.serviceUuidUsed = null;
      this.nativeWriteTarget = null;
      this.nativeNotifyTarget = null;

      this.emitLog(`Подключение к "${this.device.name}" (${this.device.deviceId})...`);
      await BleClient.connect(dev.deviceId, () => {
        this.emitLog('Соединение разорвано.');
        this.nativeConnected = false;
        this.nativeWriteTarget = null;
        this.nativeNotifyTarget = null;
        this.busy = false;
        this.emitState();
      });

      this.nativeConnected = true;
      const services = await BleClient.getServices(dev.deviceId);
      const findChar = (svc, pred) => (svc.characteristics || []).find(pred);

      // Prefer Nordic UART Service
      let nus = services.find((s) => s.uuid.toLowerCase() === NUS_SERVICE);
      if (nus) {
        const w = findChar(nus, (c) => c.uuid.toLowerCase() === NUS_WRITE);
        const n = findChar(nus, (c) => c.uuid.toLowerCase() === NUS_NOTIFY);
        if (w) {
          this.serviceUuidUsed = nus.uuid;
          this.nativeWriteTarget = {
            service: nus.uuid,
            char: w.uuid,
            writeNoResp: !!(w.properties && w.properties.writeWithoutResponse)
          };
          if (n) {
            this.nativeNotifyTarget = { service: nus.uuid, char: n.uuid };
          }
          this.emitLog('Найден Nordic UART Service (NUS 6e400001).');
        }
      }

      // Fallback to first writable service for unknown clones
      if (!this.nativeWriteTarget) {
        for (const svc of services) {
          const w = findChar(svc, (c) => c.properties && (c.properties.writeWithoutResponse || c.properties.write));
          const n = findChar(svc, (c) => c.properties && (c.properties.notify || c.properties.indicate));
          if (w) {
            this.serviceUuidUsed = svc.uuid;
            this.nativeWriteTarget = {
              service: svc.uuid,
              char: w.uuid,
              writeNoResp: !!(w.properties && w.properties.writeWithoutResponse)
            };
            if (n) this.nativeNotifyTarget = { service: svc.uuid, char: n.uuid };
            this.emitLog(`Выбран сервис ${svc.uuid} (write: ${w.uuid})`);
            break;
          }
        }
      }

      if (!this.nativeWriteTarget) {
        throw new Error('На устройстве не найдена характеристика для записи данных.');
      }

      if (this.nativeNotifyTarget) {
        await BleClient.startNotifications(
          dev.deviceId,
          this.nativeNotifyTarget.service,
          this.nativeNotifyTarget.char,
          (value) => {
            const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
            this._onIncomingBytes(bytes);
          }
        );
      }

      // Optional battery read
      try {
        const batSvc = services.find((s) => s.uuid.toLowerCase() === BATTERY_SERVICE);
        if (batSvc) {
          const val = await BleClient.read(dev.deviceId, BATTERY_SERVICE, BATTERY_CHAR);
          this.batteryLevel = val.getUint8(0);
          this.emitLog(`Заряд брелока: ${this.batteryLevel}%`);
        }
      } catch (_) {}

      this.emitState();
      return true;
    }

    // === WEB BLUETOOTH (CHROME PWA) ===
    async _connectWeb(options = {}) {
      this.emitLog('Поиск BLE-устройств (Web Bluetooth)...');
      const reqOpts = options.filterAmiibo
        ? {
            filters: [
              { namePrefix: 'amiibo' }, { namePrefix: 'Amiibo' },
              { namePrefix: 'amiiloop' }, { namePrefix: 'Amiiloop' },
              { namePrefix: 'AmiLoop' }, { namePrefix: 'amiloop' },
              { services: [NUS_SERVICE] }
            ],
            optionalServices: KNOWN_OPTIONAL_SERVICES
          }
        : {
            acceptAllDevices: true,
            optionalServices: KNOWN_OPTIONAL_SERVICES
          };

      const device = await navigator.bluetooth.requestDevice(reqOpts);
      return await this._attachWebDevice(device);
    }

    async tryReconnect(lastDeviceId = '') {
      if (this.native) {
        if (!lastDeviceId) return false;
        try {
          await this._ensureNativeInit();
          const list = await window.NativeBleClient.getDevices([lastDeviceId]);
          if (list && list.length > 0) {
            this.emitLog(`Автоподключение к ${list[0].name || lastDeviceId}...`);
            return await this._attachNativeDevice(list[0]);
          }
        } catch (err) {
          this.emitLog('Автоподключение пропущено: ' + err.message);
        }
        return false;
      }

      if (!this.isSupported() || typeof navigator.bluetooth.getDevices !== 'function') return false;
      try {
        const devices = await navigator.bluetooth.getDevices();
        if (!devices || devices.length === 0) return false;
        const target =
          (lastDeviceId && devices.find((d) => d.id === lastDeviceId)) ||
          devices.find((d) => /amiibo|amiloop|amiiloop/i.test(d.name || '')) ||
          devices[0];
        if (!target) return false;
        this.emitLog(`Автоподключение к ${target.name || target.id}...`);
        return await this._attachWebDevice(target);
      } catch (err) {
        this.emitLog('Автоподключение пропущено: ' + err.message);
        return false;
      }
    }

    async _attachWebDevice(device) {
      this.device = device;
      this.batteryLevel = null;
      this.serviceUuidUsed = null;

      device.addEventListener('gattserverdisconnected', () => {
        this.emitLog('Соединение разорвано.');
        this.server = null;
        this.service = null;
        this.writeChar = null;
        this.notifyChar = null;
        this.busy = false;
        this.emitState();
      });

      this.emitLog(`Подключение к "${device.name || 'Без имени'}"...`);
      this.server = await device.gatt.connect();

      let found = false;
      try {
        this.service = await this.server.getPrimaryService(NUS_SERVICE);
        this.writeChar = await this.service.getCharacteristic(NUS_WRITE);
        this.notifyChar = await this.service.getCharacteristic(NUS_NOTIFY);
        this.serviceUuidUsed = NUS_SERVICE;
        found = true;
        this.emitLog('Найден Nordic UART Service (NUS 6e400001).');
      } catch (_) {
        this.emitLog('NUS не найден, проверяю альтернативные GATT-сервисы...');
      }

      if (!found) {
        const services = await this.server.getPrimaryServices();
        for (const svc of services) {
          const chars = await svc.getCharacteristics();
          const w = chars.find((c) => c.properties.writeWithoutResponse || c.properties.write);
          const n = chars.find((c) => c.properties.notify || c.properties.indicate);
          if (w) {
            this.service = svc;
            this.writeChar = w;
            this.notifyChar = n || null;
            this.serviceUuidUsed = svc.uuid;
            found = true;
            this.emitLog(`Выбран сервис ${svc.uuid} (write: ${w.uuid})`);
            break;
          }
        }
      }

      if (!found || !this.writeChar) {
        throw new Error('На устройстве не найдена характеристика для записи данных.');
      }

      if (this.notifyChar) {
        await this.notifyChar.startNotifications();
        this.notifyChar.addEventListener('characteristicvaluechanged', (ev) => {
          const dv = ev.target.value;
          const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
          this._onIncomingBytes(bytes);
        });
      }

      try {
        const batSvc = await this.server.getPrimaryService(BATTERY_SERVICE);
        const batChar = await batSvc.getCharacteristic(BATTERY_CHAR);
        const val = await batChar.readValue();
        this.batteryLevel = val.getUint8(0);
        this.emitLog(`Заряд брелока: ${this.batteryLevel}%`);
      } catch (_) {}

      this.emitState();
      return true;
    }

    async disconnect() {
      if (this.native && this.device && this.device.deviceId) {
        try { await window.NativeBleClient.disconnect(this.device.deviceId); } catch (_) {}
        this.nativeConnected = false;
        this.nativeWriteTarget = null;
        this.nativeNotifyTarget = null;
      } else if (this.device && this.device.gatt && this.device.gatt.connected) {
        this.device.gatt.disconnect();
      }
      this.writeChar = null;
      this.notifyChar = null;
      this.busy = false;
      this.emitState();
    }

    _resolveWaiters() {
      const remaining = [];
      for (const w of this.rxWaiters) {
        if (bytesContain(this.rxBuffer, w.expected)) {
          clearTimeout(w.timer);
          w.resolve(true);
        } else {
          remaining.push(w);
        }
      }
      this.rxWaiters = remaining;
    }

    waitFor(expectedBytes, timeoutMs = 1500) {
      if (bytesContain(this.rxBuffer, expectedBytes)) return Promise.resolve(true);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.rxWaiters = this.rxWaiters.filter((w) => w.timer !== timer);
          resolve(false);
        }, timeoutMs);
        this.rxWaiters.push({ expected: expectedBytes, timer, resolve });
      });
    }

    clearRx() {
      this.rxBuffer = [];
    }

    async _writeLowLevel(chunk) {
      const arr = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      if (this.native) {
        const dv = toDataView(arr);
        if (this.nativeWriteTarget.writeNoResp) {
          await window.NativeBleClient.writeWithoutResponse(
            this.device.deviceId,
            this.nativeWriteTarget.service,
            this.nativeWriteTarget.char,
            dv
          );
        } else {
          await window.NativeBleClient.write(
            this.device.deviceId,
            this.nativeWriteTarget.service,
            this.nativeWriteTarget.char,
            dv
          );
        }
        return;
      }

      if (this.writeChar.properties.writeWithoutResponse) {
        await this.writeChar.writeValueWithoutResponse(arr);
      } else {
        await this.writeChar.writeValue(arr);
      }
    }

    async sendRawBytes(bytes, maxMtuPayload = 20, delayMs = 20) {
      if (!this.isConnected()) throw new Error('Брелок не подключён');
      const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      this.emitLog(`TX -> ${toHex(payload)}`);

      if (payload.length <= maxMtuPayload) {
        await this._writeLowLevel(payload);
        if (delayMs > 0) await sleep(delayMs);
        return;
      }

      if (maxMtuPayload > 20) {
        try {
          await this._writeLowLevel(payload);
          if (delayMs > 0) await sleep(delayMs);
          return;
        } catch (err) {
          this.emitLog(`MTU fallback на 20 байт (${err.message})`);
        }
      }

      const step = Math.min(20, maxMtuPayload);
      for (let off = 0; off < payload.length; off += step) {
        const slice = payload.subarray(off, Math.min(off + step, payload.length));
        await this._writeLowLevel(slice);
        if (delayMs > 0) await sleep(delayMs);
      }
    }

    async sendAndWait(bytes, expectedAck, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? 1800;
      const maxMtu = opts.maxMtu ?? 180;
      const delayMs = opts.delayMs ?? 20;
      const strict = opts.strictAck ?? false;

      this.clearRx();
      await this.sendRawBytes(bytes, maxMtu, delayMs);

      const hasNotify = this.native ? !!this.nativeNotifyTarget : !!this.notifyChar;
      if (!expectedAck || expectedAck.length === 0 || !hasNotify) return true;

      const ok = await this.waitFor(expectedAck, timeoutMs);
      if (!ok) {
        const msg = `Нет ожидаемого ответа [${toHex(expectedAck)}] за ${timeoutMs} мс`;
        if (strict) throw new Error(msg);
        this.emitLog('⚠️ ' + msg + ' (продолжаю)');
      }
      return ok;
    }

    async sendRawHex(hexStr, maxMtu = 20) {
      await this.sendRawBytes(parseHex(hexStr), maxMtu, 15);
    }

    async scanGatt() {
      if (!this.isConnected()) throw new Error('Сначала подключите брелок');
      const lines = [
        `=== GATT Report (${this.native ? 'Android Native' : 'Web Bluetooth'}) ===`,
        `Device: ${this.device.name || '(unnamed)'}`,
        `ID: ${this.device.deviceId || this.device.id}`,
        `Time: ${new Date().toISOString()}`
      ];

      if (this.native) {
        const services = await window.NativeBleClient.getServices(this.device.deviceId);
        for (const svc of services) {
          lines.push(`\nService: ${svc.uuid}`);
          for (const ch of (svc.characteristics || [])) {
            const p = ch.properties || {};
            const props = [];
            if (p.read) props.push('read');
            if (p.write) props.push('write');
            if (p.writeWithoutResponse) props.push('writeNoResp');
            if (p.notify) props.push('notify');
            if (p.indicate) props.push('indicate');
            lines.push(`  Char: ${ch.uuid} [${props.join(', ')}]`);
          }
        }
      } else {
        const services = await this.server.getPrimaryServices();
        for (const svc of services) {
          lines.push(`\nService: ${svc.uuid}`);
          const chars = await svc.getCharacteristics();
          for (const ch of chars) {
            const props = [];
            if (ch.properties.read) props.push('read');
            if (ch.properties.write) props.push('write');
            if (ch.properties.writeWithoutResponse) props.push('writeNoResp');
            if (ch.properties.notify) props.push('notify');
            if (ch.properties.indicate) props.push('indicate');
            lines.push(`  Char: ${ch.uuid} [${props.join(', ')}]`);
          }
        }
      }

      const report = lines.join('\n');
      this.emitLog(report);
      return report;
    }

    async setMode(modeNum, settings = {}) {
      if (!this.isConnected()) throw new Error('Брелок не подключён');
      if (this.busy) throw new Error('Идёт передача данных...');
      this.busy = true;
      this.emitState();
      try {
        return await this.sendAndWait(
          [0xa1, 0xb1, modeNum & 0xff],
          [0xb1, 0xa1],
          { timeoutMs: 1500, strictAck: !!settings.strictAck, maxMtu: 20, delayMs: 20 }
        );
      } finally {
        this.busy = false;
        this.emitState();
      }
    }

    async writeAmiibo(bin540, settings = {}, onProgress = () => {}) {
      if (!this.isConnected()) throw new Error('Брелок не подключён');
      if (this.busy) throw new Error('Уже выполняется запись...');

      const data = bin540 instanceof Uint8Array ? bin540 : new Uint8Array(bin540);
      if (data.length !== 540) {
        throw new Error(`Ожидается 540 байт NTAG215, получено ${data.length}`);
      }

      const protocol = settings.protocol || 'amiibolink_v1';
      const chunkSize = Math.max(10, Math.min(180, Number(settings.chunkSize) || 150));
      const packetDelay = Math.max(10, Math.min(200, Number(settings.packetDelay) || 25));
      const maxMtu = Number(settings.maxMtu) || 180;
      const strictAck = !!settings.strictAck;

      const totalLen = data.length;
      const lenHi = (totalLen >> 8) & 0xff;
      const lenLo = totalLen & 0xff;

      this.busy = true;
      this.emitState();

      try {
        this.emitLog(`--- Старт записи (${this.native ? 'Native' : 'Web'}, ${protocol}, chunk=${chunkSize}B, delay=${packetDelay}ms) ---`);
        onProgress(5, 'Рукопожатие (a0 b0)...');
        await this.sendAndWait([0xa0, 0xb0], [0xb0, 0xa0], { timeoutMs: 1800, strictAck, maxMtu, delayMs: packetDelay });

        onProgress(12, 'Инициализация буфера (ac ac)...');
        await this.sendAndWait([0xac, 0xac, 0x00, 0x04, 0x00, 0x00, lenHi, lenLo], [0xca, 0xca], { timeoutMs: 1800, strictAck, maxMtu, delayMs: packetDelay });

        onProgress(18, 'Подтверждение размера (ab ab)...');
        await this.sendAndWait([0xab, 0xab, lenHi, lenLo], [0xba, 0xba], { timeoutMs: 1800, strictAck, maxMtu, delayMs: packetDelay });

        const totalChunks = Math.ceil(totalLen / chunkSize);
        for (let seq = 0; seq < totalChunks; seq++) {
          const offset = seq * chunkSize;
          const slice = data.subarray(offset, Math.min(offset + chunkSize, totalLen));
          const cLenHi = (slice.length >> 8) & 0xff;
          const cLenLo = slice.length & 0xff;
          const seqHi = (seq >> 8) & 0xff;
          const seqLo = seq & 0xff;

          let pkt;
          if (protocol === 'amiibolink_prefixed') {
            pkt = new Uint8Array(6 + slice.length);
            pkt[0] = seqHi; pkt[1] = seqLo;
            pkt[2] = 0xdd; pkt[3] = 0xaa;
            pkt[4] = cLenHi; pkt[5] = cLenLo;
            pkt.set(slice, 6);
          } else {
            pkt = new Uint8Array(6 + slice.length);
            pkt[0] = 0xdd; pkt[1] = 0xaa;
            pkt[2] = cLenHi; pkt[3] = cLenLo;
            pkt.set(slice, 4);
            pkt[4 + slice.length] = seqHi;
            pkt[5 + slice.length] = seqLo;
          }

          onProgress(20 + Math.round(((seq + 1) / totalChunks) * 68), `Передача блока ${seq + 1}/${totalChunks}...`);
          await this.sendAndWait(pkt, [0xaa, 0xdd], { timeoutMs: 2000, strictAck, maxMtu, delayMs: packetDelay });
        }

        onProgress(92, 'Завершение (bc bc)...');
        await this.sendAndWait([0xbc, 0xbc], [0xcb, 0xcb], { timeoutMs: 1800, strictAck, maxMtu, delayMs: packetDelay });

        onProgress(97, 'Фиксация (cc dd)...');
        await this.sendAndWait([0xcc, 0xdd], [0xdd, 0xcc], { timeoutMs: 1800, strictAck, maxMtu, delayMs: packetDelay });

        onProgress(100, 'Готово!');
        this.emitLog('--- Запись завершена ---');
      } finally {
        this.busy = false;
        this.emitState();
      }
    }
  }

  window.AmiiloopBLE = AmiiloopBLE;
  window.AmiiloopBLEUtils = { toHex, parseHex };
})();
