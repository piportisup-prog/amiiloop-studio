// Amiiloop Studio — Dual-Mode BLE Driver (Verified AmiLoop + AmiiboLink protocols)
// Protocols match DanTheMan827/amiibolink-amiloop-webbluetooth line for line.
// Uses native @capacitor-community/bluetooth-le inside Android APK and Web Bluetooth in Chrome.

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

  // Exact AmiiboLink fixed commands from DanTheMan827/amiibolink-amiloop-webbluetooth
  const AMIIBOLINK_CMDS = {
    autoRandom:   Uint8Array.from([0x00, 0x00, 0x10, 0x03, 0xE3, 0x96, 0x51, 0xEC, 0x07, 0xE7, 0xE5, 0x54, 0x37, 0xB6, 0x13, 0x8E, 0x80, 0xC9, 0xB3, 0x09]),
    manualRandom: Uint8Array.from([0x00, 0x00, 0x10, 0x03, 0x34, 0x1F, 0x98, 0xE8, 0x46, 0x19, 0x85, 0x75, 0xE3, 0xD3, 0xE0, 0x42, 0x5D, 0x41, 0x89, 0x42]),
    sequential:   Uint8Array.from([0x00, 0x00, 0x10, 0x03, 0x2F, 0x25, 0xD8, 0x0C, 0x49, 0x42, 0xC0, 0xD5, 0x0B, 0x0B, 0xC6, 0xDF, 0xCA, 0x60, 0x21, 0xFC]),
    factoryReset: Uint8Array.from([0x00, 0x00, 0x10, 0x02, 0xAA, 0x54, 0x54, 0x2B, 0xD5, 0xCC, 0x22, 0x42, 0x36, 0x7D, 0x6D, 0xB2, 0x6A, 0xAC, 0xA6, 0xAC]),
    info:         Uint8Array.from([0x00, 0x00, 0x10, 0x02, 0x33, 0x53, 0x34, 0xAB, 0x1F, 0xE8, 0xC2, 0x6D, 0xE5, 0x35, 0x27, 0x4B, 0x52, 0xE0, 0x1F, 0x26])
  };

  // Exact AmiLoop fixed commands from DanTheMan827/amiibolink-amiloop-webbluetooth
  const AMILOOP_CMDS = {
    handshake:  Uint8Array.from([0x02, 0x01, 0x89, 0x88, 0x03]),
    manual:     Uint8Array.from([0x02, 0x02, 0x8a, 0x00, 0x88, 0x03]),
    sequential: Uint8Array.from([0x02, 0x02, 0x8a, 0x01, 0x89, 0x03]),
    automatic:  Uint8Array.from([0x02, 0x02, 0x8a, 0x02, 0x8a, 0x03]),
    reset:      Uint8Array.from([0x12, 0x0d, 0x00, 0x02, 0x01, 0x8f, 0x8e, 0x03])
  };

  function toHex(bytes) {
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join(' ');
  }

  function parseHex(str) {
    const clean = (str || '').replace(/[^0-9a-fA-F]/g, '');
    if (clean.length === 0 || clean.length % 2 !== 0) {
      throw new Error('Введите чётное количество hex-символов (например: 02 01 89 88 03)');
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

  function xorByteArray(byteArray) {
    let result = byteArray[0];
    for (let i = 1; i < byteArray.length; i++) result ^= byteArray[i];
    return result & 0xff;
  }

  // Exact AmiLoop framing (STX=0x02, len=chunk+3, cmd=0x87, isLast, seq, data[<=128], xor, ETX=0x03)
  function buildAmiLoopCommands(fileData) {
    const tagData = new Uint8Array(540);
    tagData.set(fileData.slice(0, Math.min(540, fileData.length)), 0);
    tagData[536] = 0x80;
    tagData[537] = 0x80;

    const output = [];
    let start = 0;
    while (start < tagData.length) {
      const chunkSize = Math.min(128, tagData.length - start);
      const chunk = tagData.slice(start, start + chunkSize);
      const pkt = new Uint8Array(5 + chunk.length + 2);
      pkt[0] = 0x02;
      pkt[1] = chunk.length + 3;
      pkt[2] = 0x87;
      pkt[3] = chunk.length < 128 ? 1 : 0;
      pkt[4] = output.length;
      pkt.set(chunk, 5);
      pkt[pkt.length - 2] = xorByteArray(pkt.slice(1, pkt.length - 2));
      pkt[pkt.length - 1] = 0x03;
      output.push(pkt);
      start += chunkSize;
    }
    return output;
  }

  // Exact AmiiboLink framing (20-byte chunks, 1-based iteration counter)
  function buildAmiiboLinkCommands(fileData) {
    const workingArray = new Uint8Array(540);
    workingArray.set(fileData.slice(0, Math.min(540, fileData.length)), 0);

    const cmds = [];
    cmds.push(Uint8Array.from([0xA0, 0xB0]));
    cmds.push(Uint8Array.from([0xAC, 0xAC, 0x00, 0x04, 0x00, 0x00, 0x02, 0x1C]));
    cmds.push(Uint8Array.from([0xAB, 0xAB, 0x02, 0x1C]));

    for (let i = 0; i < workingArray.length; i += 20) {
      const slice = workingArray.slice(i, i + 20);
      const iteration = Math.floor(i / 20) + 1; // 1..27
      const pkt = new Uint8Array(6 + slice.length);
      pkt[0] = 0xDD;
      pkt[1] = 0xAA;
      pkt[2] = 0x00;
      pkt[3] = slice.length; // 0x14 = 20
      pkt.set(slice, 4);
      pkt[4 + slice.length] = 0x00;
      pkt[5 + slice.length] = iteration;
      cmds.push(pkt);
    }

    cmds.push(Uint8Array.from([0xBC, 0xBC]));
    cmds.push(Uint8Array.from([0xCC, 0xDD]));
    return cmds;
  }

  function getBlankNtag540() {
    const tag = new Uint8Array(572);
    tag[0] = 0x04;
    tag[1] = Math.floor(Math.random() * 256);
    tag[2] = Math.floor(Math.random() * 256);
    tag[3] = tag[0] ^ tag[1] ^ tag[2] ^ 0x88;
    tag[4] = Math.floor(Math.random() * 256);
    tag[5] = Math.floor(Math.random() * 256);
    tag[6] = Math.floor(Math.random() * 256);
    tag[7] = Math.floor(Math.random() * 256);
    tag[8] = tag[4] ^ tag[5] ^ tag[6] ^ tag[7];
    tag.set([0x48, 0x00, 0x00, 0xE1, 0x10, 0x3E, 0x00, 0x03, 0x00, 0xFE], 0x09);
    tag.set([0xBD, 0x04, 0x00, 0x00, 0xFF, 0x00, 0x05], 0x20B);
    return tag.slice(0, 540);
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
      this.device = null;
      this.server = null;
      this.service = null;
      this.writeChar = null;
      this.notifyChar = null;
      this.nativeWriteTarget = null;
      this.nativeNotifyTarget = null;
      this.nextNotifyWaiters = [];
      this.onLog = () => {};
      this.onStateChange = () => {};
      this.onProtocolDetected = () => {};
      this.busy = false;
      this.batteryLevel = null;
      this.firmware = '';
      this.serviceUuidUsed = null;
      this.detectedProtocol = null;
    }

    isSupported() {
      this.native = isNativeCapacitor();
      if (this.native) return true;
      return typeof navigator !== 'undefined' && !!navigator.bluetooth;
    }

    isConnected() {
      if (this.native) return !!(this.nativeConnected && this.device && this.nativeWriteTarget);
      return !!(this.device && this.device.gatt && this.device.gatt.connected && this.writeChar);
    }

    emitLog(msg) { this.onLog(msg); }

    emitState() {
      this.onStateChange({
        connected: this.isConnected(),
        busy: this.busy,
        name: this.device ? (this.device.name || 'BLE-устройство') : '',
        id: this.device ? (this.device.deviceId || this.device.id || '') : '',
        serviceUuid: this.serviceUuidUsed,
        batteryLevel: this.batteryLevel,
        firmware: this.firmware,
        detectedProtocol: this.detectedProtocol
      });
    }

    _onIncomingBytes(bytes) {
      this.emitLog(`RX <- ${toHex(bytes)}`);
      const waiters = this.nextNotifyWaiters.splice(0, this.nextNotifyWaiters.length);
      for (const w of waiters) {
        clearTimeout(w.timer);
        w.resolve(bytes);
      }
    }

    _waitForNextNotification(timeoutMs = 3000) {
      return new Promise((resolve) => {
        const waiter = {
          timer: setTimeout(() => {
            this.nextNotifyWaiters = this.nextNotifyWaiters.filter((w) => w !== waiter);
            resolve(null);
          }, timeoutMs),
          resolve
        };
        this.nextNotifyWaiters.push(waiter);
      });
    }

    async connect(options = {}) {
      this.native = isNativeCapacitor();
      if (!this.isSupported()) throw new Error('Bluetooth недоступен в текущем режиме.');
      if (this.isConnected()) {
        await this.disconnect();
        return false;
      }
      if (this.native) return await this._connectNative(options);
      return await this._connectWeb(options);
    }

    async _ensureNativeInit() {
      if (this.nativeInitialized) return;
      await window.NativeBleClient.initialize({ androidNeverForLocation: true });
      this.nativeInitialized = true;
      this.emitLog('Native Android BLE инициализирован.');
    }

    async _connectNative(options = {}) {
      await this._ensureNativeInit();
      this.emitLog('Поиск BLE-устройств (Android Native)...');
      const reqOpts = options.filterAmiibo
        ? { services: [NUS_SERVICE], optionalServices: KNOWN_OPTIONAL_SERVICES }
        : { optionalServices: KNOWN_OPTIONAL_SERVICES };
      const dev = await window.NativeBleClient.requestDevice(reqOpts);
      return await this._attachNativeDevice(dev);
    }

    async _attachNativeDevice(dev) {
      const BleClient = window.NativeBleClient;
      this.device = { id: dev.deviceId, deviceId: dev.deviceId, name: dev.name || 'BLE-устройство' };
      this.batteryLevel = null;
      this.firmware = '';
      this.serviceUuidUsed = null;
      this.detectedProtocol = null;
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

      let nus = services.find((s) => s.uuid.toLowerCase() === NUS_SERVICE);
      if (nus) {
        const w = findChar(nus, (c) => c.uuid.toLowerCase() === NUS_WRITE);
        const n = findChar(nus, (c) => c.uuid.toLowerCase() === NUS_NOTIFY);
        if (w) {
          this.serviceUuidUsed = nus.uuid;
          this.nativeWriteTarget = {
            service: nus.uuid,
            char: w.uuid,
            canWriteWithResp: !!(w.properties && w.properties.write),
            writeNoResp: !!(w.properties && w.properties.writeWithoutResponse)
          };
          if (n) this.nativeNotifyTarget = { service: nus.uuid, char: n.uuid };
          this.emitLog('Найден Nordic UART Service (NUS 6e400001).');
        }
      }

      if (!this.nativeWriteTarget) {
        for (const svc of services) {
          const w = findChar(svc, (c) => c.properties && (c.properties.write || c.properties.writeWithoutResponse));
          const n = findChar(svc, (c) => c.properties && (c.properties.notify || c.properties.indicate));
          if (w) {
            this.serviceUuidUsed = svc.uuid;
            this.nativeWriteTarget = {
              service: svc.uuid,
              char: w.uuid,
              canWriteWithResp: !!(w.properties && w.properties.write),
              writeNoResp: !!(w.properties && w.properties.writeWithoutResponse)
            };
            if (n) this.nativeNotifyTarget = { service: svc.uuid, char: n.uuid };
            this.emitLog(`Выбран сервис ${svc.uuid} (write: ${w.uuid})`);
            break;
          }
        }
      }

      if (!this.nativeWriteTarget) throw new Error('Не найдена характеристика записи.');

      if (this.nativeNotifyTarget) {
        await BleClient.startNotifications(
          dev.deviceId,
          this.nativeNotifyTarget.service,
          this.nativeNotifyTarget.char,
          (value) => this._onIncomingBytes(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
        );
      }

      // Optional battery read
      try {
        if (services.find((s) => s.uuid.toLowerCase() === BATTERY_SERVICE)) {
          const val = await BleClient.read(dev.deviceId, BATTERY_SERVICE, BATTERY_CHAR);
          this.batteryLevel = val.getUint8(0);
        }
      } catch (_) {}

      await this._autoDetectProtocol();
      this.emitState();
      return true;
    }

    async _connectWeb(options = {}) {
      this.emitLog('Поиск BLE-устройств (Web Bluetooth)...');
      const reqOpts = options.filterAmiibo
        ? {
            filters: [
              { namePrefix: 'AmiLoop' }, { namePrefix: 'amiloop' },
              { namePrefix: 'amiiloop' }, { namePrefix: 'Amiiloop' },
              { namePrefix: 'amiibo' }, { namePrefix: 'Amiibo' },
              { services: [NUS_SERVICE] }
            ],
            optionalServices: KNOWN_OPTIONAL_SERVICES
          }
        : { acceptAllDevices: true, optionalServices: KNOWN_OPTIONAL_SERVICES };

      const device = await navigator.bluetooth.requestDevice(reqOpts);
      return await this._attachWebDevice(device);
    }

    async _attachWebDevice(device) {
      this.device = device;
      this.batteryLevel = null;
      this.firmware = '';
      this.serviceUuidUsed = null;
      this.detectedProtocol = null;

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
      } catch (_) {}

      if (!found) {
        const services = await this.server.getPrimaryServices();
        for (const svc of services) {
          const chars = await svc.getCharacteristics();
          const w = chars.find((c) => c.properties.write || c.properties.writeWithoutResponse);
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

      if (!found || !this.writeChar) throw new Error('Не найдена характеристика записи.');

      if (this.notifyChar) {
        await this.notifyChar.startNotifications();
        this.notifyChar.addEventListener('characteristicvaluechanged', (ev) => {
          const dv = ev.target.value;
          this._onIncomingBytes(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength));
        });
      }

      try {
        const batSvc = await this.server.getPrimaryService(BATTERY_SERVICE);
        const batChar = await batSvc.getCharacteristic(BATTERY_CHAR);
        const val = await batChar.readValue();
        this.batteryLevel = val.getUint8(0);
      } catch (_) {}

      await this._autoDetectProtocol();
      this.emitState();
      return true;
    }

    async _autoDetectProtocol() {
      const name = (this.device && this.device.name) || '';
      if (/amiloop|amiiloop/i.test(name)) {
        this.detectedProtocol = 'amiloop';
        this.emitLog(`Автовыбор протокола: AmiLoop (по имени "${name}")`);
        await this.readAmiLoopFirmware();
        this.onProtocolDetected('amiloop', this.firmware);
      } else if (/amiibolink/i.test(name)) {
        this.detectedProtocol = 'amiibolink';
        this.emitLog(`Автовыбор протокола: AmiiboLink (по имени "${name}")`);
        this.onProtocolDetected('amiibolink', '');
      } else {
        // Probe AmiLoop handshake silently
        try {
          const resp = await this.sendAndWaitNotify(AMILOOP_CMDS.handshake, 900);
          if (resp && resp.length >= 4 && resp[0] === 0x02) {
            this.detectedProtocol = 'amiloop';
            this.firmware = new TextDecoder().decode(resp.slice(3, 3 + resp[1])).trim();
            this.emitLog(`Обнаружен AmiLoop по handshake! Прошивка: ${this.firmware}`);
            this.onProtocolDetected('amiloop', this.firmware);
            return;
          }
        } catch (_) {}
      }
    }

    async readAmiLoopFirmware() {
      try {
        const resp = await this.sendAndWaitNotify(AMILOOP_CMDS.handshake, 1500);
        if (resp && resp.length >= 4) {
          this.firmware = new TextDecoder().decode(resp.slice(3, 3 + resp[1])).trim();
          this.emitLog(`Прошивка AmiLoop: ${this.firmware}`);
          return this.firmware;
        }
      } catch (err) {
        this.emitLog('Handshake AmiLoop не удался: ' + err.message);
      }
      return '';
    }

    async autoConnectByScan(lastDeviceId = '', timeoutMs = 9000) {
      if (!this.native || this.isConnected() || this.busy) return false;
      try {
        await this._ensureNativeInit();
        // 1. Fast path: try connecting directly to known deviceId first
        if (lastDeviceId) {
          try {
            const known = await window.NativeBleClient.getDevices([lastDeviceId]);
            if (known && known.length > 0) {
              this.emitLog(`Быстрое автоподключение к ${known[0].name || lastDeviceId}...`);
              return await this._attachNativeDevice(known[0]);
            }
          } catch (_) {}
        }

        // 2. Active LE scan like the official AmiLoop app
        this.emitLog('Автопоиск AmiLoop / AmiiboLink...');
        const matched = await new Promise((resolve) => {
          let done = false;
          const finish = async (res) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try { await window.NativeBleClient.stopLEScan(); } catch (_) {}
            resolve(res);
          };
          const timer = setTimeout(() => finish(null), timeoutMs);

          window.NativeBleClient.requestLEScan(
            { allowDuplicates: false },
            (result) => {
              if (done || !result || !result.device) return;
              const d = result.device;
              const name = d.name || result.localName || '';
              const idMatch = lastDeviceId && d.deviceId === lastDeviceId;
              const nameMatch = /amiloop|amiiloop|amiibolink/i.test(name);
              if (idMatch || nameMatch) {
                this.emitLog(`Найден автоматически: "${name || d.deviceId}"`);
                finish({ deviceId: d.deviceId, name: name || 'AmiLoop' });
              }
            }
          ).catch((err) => {
            this.emitLog('Автоскан недоступен: ' + err.message);
            finish(null);
          });
        });

        if (!matched) {
          this.emitLog('Автопоиск: брелок пока не в сети (нажмите кнопку на брелоке).');
          return false;
        }
        await sleep(150);
        return await this._attachNativeDevice(matched);
      } catch (err) {
        this.emitLog('Автоподключение не удалось: ' + err.message);
        return false;
      }
    }

    async tryReconnect(lastDeviceId = '') {
      if (this.native) {
        return await this.autoConnectByScan(lastDeviceId, 9000);
      }
      if (!this.isSupported() || typeof navigator.bluetooth.getDevices !== 'function') return false;
      try {
        const devices = await navigator.bluetooth.getDevices();
        if (!devices || devices.length === 0) return false;
        const target =
          (lastDeviceId && devices.find((d) => d.id === lastDeviceId)) ||
          devices.find((d) => /amiloop|amiiloop|amiibo/i.test(d.name || '')) ||
          devices[0];
        if (!target) return false;
        return await this._attachWebDevice(target);
      } catch (_) { return false; }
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

    async _writeWithResponse(arr) {
      const payload = arr instanceof Uint8Array ? arr : new Uint8Array(arr);
      if (this.native) {
        const dv = toDataView(payload);
        if (this.nativeWriteTarget.canWriteWithResp) {
          await window.NativeBleClient.write(
            this.device.deviceId,
            this.nativeWriteTarget.service,
            this.nativeWriteTarget.char,
            dv
          );
        } else {
          await window.NativeBleClient.writeWithoutResponse(
            this.device.deviceId,
            this.nativeWriteTarget.service,
            this.nativeWriteTarget.char,
            dv
          );
        }
        return;
      }
      if (typeof this.writeChar.writeValueWithResponse === 'function' && this.writeChar.properties.write) {
        await this.writeChar.writeValueWithResponse(payload);
      } else if (this.writeChar.properties.write) {
        await this.writeChar.writeValue(payload);
      } else {
        await this.writeChar.writeValueWithoutResponse(payload);
      }
    }

    // Write a single command packet (auto-splitting to 20B ONLY if larger write fails)
    async sendPacket(bytes, delayMs = 0) {
      if (!this.isConnected()) throw new Error('Брелок не подключён');
      const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      this.emitLog(`TX -> ${toHex(payload)}`);
      try {
        await this._writeWithResponse(payload);
      } catch (err) {
        if (payload.length > 20) {
          this.emitLog(`Fallback разбивки по 20 байт (${err.message})`);
          for (let off = 0; off < payload.length; off += 20) {
            await this._writeWithResponse(payload.subarray(off, Math.min(off + 20, payload.length)));
            await sleep(15);
          }
        } else {
          throw err;
        }
      }
      if (delayMs > 0) await sleep(delayMs);
    }

    // Exact sendAndWait pattern matching DanTheMan827's reference code
    async sendAndWaitNotify(bytes, timeoutMs = 3000) {
      const hasNotify = this.native ? !!this.nativeNotifyTarget : !!this.notifyChar;
      const waitPromise = hasNotify ? this._waitForNextNotification(timeoutMs) : Promise.resolve(null);
      await this.sendPacket(bytes, 0);
      if (!hasNotify) return null;
      const resp = await waitPromise;
      if (!resp) this.emitLog(`⚠️ Нет ответа за ${timeoutMs} мс`);
      return resp;
    }

    async sendRawHex(hexStr) {
      await this.sendAndWaitNotify(parseHex(hexStr), 2000);
    }

    async scanGatt() {
      if (!this.isConnected()) throw new Error('Сначала подключите брелок');
      const lines = [
        `=== GATT Report (${this.native ? 'Android Native' : 'Web Bluetooth'}) ===`,
        `Device: ${this.device.name || '(unnamed)'}`,
        `ID: ${this.device.deviceId || this.device.id}`,
        `Firmware: ${this.firmware || '-'}`,
        `Protocol: ${this.detectedProtocol || 'manual'}`
      ];
      if (this.native) {
        const services = await window.NativeBleClient.getServices(this.device.deviceId);
        for (const svc of services) {
          lines.push(`\nService: ${svc.uuid}`);
          for (const ch of (svc.characteristics || [])) {
            const p = ch.properties || {};
            const props = Object.keys(p).filter((k) => p[k]);
            lines.push(`  Char: ${ch.uuid} [${props.join(', ')}]`);
          }
        }
      } else {
        const services = await this.server.getPrimaryServices();
        for (const svc of services) {
          lines.push(`\nService: ${svc.uuid}`);
          for (const ch of await svc.getCharacteristics()) {
            const props = ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'].filter((k) => ch.properties[k]);
            lines.push(`  Char: ${ch.uuid} [${props.join(', ')}]`);
          }
        }
      }
      const report = lines.join('\n');
      this.emitLog(report);
      return report;
    }

    // Set operating mode using the selected protocol
    // modeNum: 1 = Automatic/Random, 2 = Sequential, 3 = Manual/R-W
    async setMode(modeNum, settings = {}) {
      if (!this.isConnected()) throw new Error('Брелок не подключён');
      if (this.busy) throw new Error('Идёт передача данных...');
      const proto = settings.protocol || this.detectedProtocol || 'amiloop';
      this.busy = true;
      this.emitState();
      try {
        let cmd;
        if (proto === 'amiibolink') {
          cmd = modeNum === 1 ? AMIIBOLINK_CMDS.autoRandom
              : modeNum === 2 ? AMIIBOLINK_CMDS.sequential
              : AMIIBOLINK_CMDS.manualRandom;
        } else {
          cmd = modeNum === 1 ? AMILOOP_CMDS.automatic
              : modeNum === 2 ? AMILOOP_CMDS.sequential
              : AMILOOP_CMDS.manual;
        }
        this.emitLog(`Установка режима (${proto}, #${modeNum})...`);
        await this.sendAndWaitNotify(cmd, 2500);
        return true;
      } finally {
        this.busy = false;
        this.emitState();
      }
    }

    async resetOrInfo(action, settings = {}) {
      if (!this.isConnected()) throw new Error('Брелок не подключён');
      if (this.busy) throw new Error('Идёт передача данных...');
      const proto = settings.protocol || this.detectedProtocol || 'amiloop';
      this.busy = true;
      this.emitState();
      try {
        if (action === 'blank') {
          await this._writeCommands(getBlankNtag540(), proto, () => {});
        } else if (action === 'reset') {
          if (proto === 'amiibolink') {
            await this.sendAndWaitNotify(AMIIBOLINK_CMDS.factoryReset, 2500);
          } else {
            await this.sendPacket(AMILOOP_CMDS.reset, 100);
          }
        } else if (action === 'info') {
          if (proto === 'amiibolink') {
            await this.sendAndWaitNotify(AMIIBOLINK_CMDS.info, 2500);
          } else {
            await this.readAmiLoopFirmware();
          }
        }
      } finally {
        this.busy = false;
        this.emitState();
      }
    }

    async _writeCommands(bin540, proto, onProgress, strictAck = false, packetDelay = 20) {
      const commands = proto === 'amiibolink'
        ? buildAmiiboLinkCommands(bin540)
        : buildAmiLoopCommands(bin540);

      this.emitLog(`--- Старт записи (${this.native ? 'Native' : 'Web'}, протокол: ${proto}, пакетов: ${commands.length}) ---`);
      for (let i = 0; i < commands.length; i++) {
        const pct = Math.round(((i + 1) / commands.length) * 100);
        onProgress(pct, `Пакет ${i + 1} / ${commands.length} (${proto})`);
        const resp = await this.sendAndWaitNotify(commands[i], 3000);
        if (!resp && strictAck) {
          throw new Error(`Нет ответа от брелока на пакете ${i + 1}/${commands.length}`);
        }
        if (packetDelay > 0) await sleep(packetDelay);
      }
      this.emitLog('--- Запись завершена ---');
    }

    async writeAmiibo(bin540, settings = {}, onProgress = () => {}) {
      if (!this.isConnected()) throw new Error('Брелок не подключён');
      if (this.busy) throw new Error('Уже выполняется запись...');

      const data = bin540 instanceof Uint8Array ? bin540 : new Uint8Array(bin540);
      const proto = settings.protocol || this.detectedProtocol || 'amiloop';
      const packetDelay = Math.max(0, Math.min(200, Number(settings.packetDelay) || 15));
      const strictAck = !!settings.strictAck;

      this.busy = true;
      this.emitState();
      try {
        await this._writeCommands(data, proto, onProgress, strictAck, packetDelay);
      } finally {
        this.busy = false;
        this.emitState();
      }
    }
  }

  window.AmiiloopBLE = AmiiloopBLE;
  window.AmiiloopBLEUtils = { toHex, parseHex };
})();
