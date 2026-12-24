// Amiiloop Studio — Full PWA Logic
// Offline-first IndexedDB library, RU/EN search, AmiiboAPI sync & artwork fallback,
// favorites, custom collections, write history, ZIP import/export, BLE manager.

(function () {
  'use strict';

  const DB_NAME = 'AmiiloopStudioDB';
  const DB_VERSION = 1;
  const STORE_ITEMS = 'items';
  const STORE_META = 'meta';

  const PAGE_SIZE = 90;

  const API_SOURCES = [
    { name: 'amiiboapi.com', url: 'https://www.amiiboapi.com/api/amiibo/' },
    { name: 'amiiboapi.org', url: 'https://amiiboapi.org/api/amiibo/' },
    { name: 'GitHub JSON', url: 'https://raw.githubusercontent.com/N3evin/AmiiboAPI/master/database/amiibo.json' }
  ];

  // Popular RU -> EN search dictionary
  const RU_ALIASES = {
    'риджу': 'riju', 'сидон': 'sidon', 'тулин': 'tulin', 'юнобо': 'yunobo',
    'минеру': 'mineru', 'голем': 'mineru', 'линк': 'link', 'зельда': 'zelda',
    'ганон': 'ganondorf', 'ганондорф': 'ganondorf', 'волк': 'wolf link',
    'мифа': 'mipha', 'дарук': 'daruk', 'ревали': 'revali', 'урбоза': 'urbosa',
    'бокоблин': 'bokoblin', 'страж': 'guardian', 'лофтвинг': 'loftwing',
    'леон': 'leon', 'грейс': 'grace', 'марио': 'mario', 'луиджи': 'luigi',
    'пич': 'peach', 'дейзи': 'daisy', 'розалина': 'rosalina', 'баузер': 'bowser',
    'йоши': 'yoshi', 'тоад': 'toad', 'варио': 'wario', 'валуиджи': 'waluigi',
    'донкий конг': 'donkey kong', 'донки конг': 'donkey kong', 'дидди': 'diddy',
    'паулина': 'pauline', 'слон': 'elephant', 'кирби': 'kirby', 'мета найт': 'meta knight',
    'дедеде': 'dedede', 'самус': 'samus', 'сайлакс': 'sylux', 'ридли': 'ridley',
    'пикачу': 'pikachu', 'чаризард': 'charizard', 'мьюту': 'mewtwo',
    'пайра': 'pyra', 'митра': 'mythra', 'сора': 'sora', 'ноа': 'noah',
    'мио': 'mio', 'шулк': 'shulk', 'клауд': 'cloud', 'сефирот': 'sephiroth',
    'байонета': 'bayonetta', 'соник': 'sonic', 'снейк': 'snake', 'джокер': 'joker',
    'стив': 'steve', 'алекс': 'alex', 'рю': 'ryu', 'кен': 'ken', 'акума': 'akuma',
    'чун ли': 'chun-li', 'байсон': 'bison', 'дзюри': 'juri', 'кэмми': 'cammy',
    'кэлли': 'callie', 'мари': 'marie', 'перл': 'pearl', 'марина': 'marina',
    'биг мен': 'big man', 'фрай': 'frye', 'шивер': 'shiver', 'инклинг': 'inkling',
    'октолинг': 'octoling', 'рата': 'ratha', 'руди': 'rudy', 'диана': 'diana',
    'солар': 'solaire', 'солер': 'solaire', 'изабель': 'isabelle', 'нук': 'nook'
  };

  const QUICK_CHIPS = [
    { key: 'ALL', label: 'Все' },
    { key: 'TOTK', label: 'TotK' },
    { key: 'ZELDA', label: 'Zelda' },
    { key: 'RESIDENT', label: 'Resident Evil' },
    { key: 'SMASH', label: 'Smash Bros' },
    { key: 'MARIO', label: 'Mario' },
    { key: 'SPLATOON', label: 'Splatoon' },
    { key: 'METROID', label: 'Metroid' },
    { key: 'STREET', label: 'Street Fighter' },
    { key: 'XENOBLADE', label: 'Xenoblade' },
    { key: 'AC', label: 'Animal Crossing' }
  ];

  // === STATE ===
  const state = {
    db: null,
    items: [],          // lightweight metadata array (no bytes in RAM unless needed)
    itemsById: new Map(),
    apiMap: {},         // keyed by 16-char lowercase hex ID
    favorites: new Set(),
    collections: [],    // [{ id, name, ids: [] }]
    history: [],        // [{ id, ts, name }]
    lastWrittenId: '',
    activeTab: 'catalog',
    activeChip: 'ALL',
    selectedSeries: 'ALL',
    searchQuery: '',
    viewMode: 'list',   // 'list' | 'grid'
    visibleLimit: PAGE_SIZE,
    activeCollectionId: '__FAV__', // '__FAV__' | '__HISTORY__' | collection id
    detailItemId: null,
    settings: {
      protocol: 'amiloop',
      packetDelay: 15,
      strictAck: false,
      lastDeviceId: '',
      deviceMode: 0
    }
  };

  const ble = new window.AmiiloopBLE();
  let bleLogLines = [];

  // === DOM HELPERS ===
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  let toastTimer = null;
  function showToast(msg, duration = 2800) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), duration);
  }

  function bytesToHex(bytes) {
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function formatId(hex16) {
    if (!hex16 || hex16.length !== 16) return hex16 || '';
    return `${hex16.slice(0, 8)}-${hex16.slice(8)}`;
  }

  function getArtUrls(hex16) {
    if (!hex16 || hex16.length !== 16) return [];
    const head = hex16.slice(0, 8);
    const tail = hex16.slice(8);
    const urls = [];
    const meta = state.apiMap[hex16];
    if (meta && meta.image) urls.push(meta.image);
    const u1 = `https://raw.githubusercontent.com/8bitDream/AmiiboAPI/master/images/icon_${head}-${tail}.png`;
    const u2 = `https://raw.githubusercontent.com/N3evin/AmiiboAPI/master/images/icon_${head}-${tail}.png`;
    if (!urls.includes(u1)) urls.push(u1);
    if (!urls.includes(u2)) urls.push(u2);
    return urls;
  }

  function monogram(name) {
    const clean = (name || 'AM').replace(/[^A-Za-zА-Яа-я0-9\s]/g, '').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return (clean.slice(0, 2) || 'AM').toUpperCase();
  }

  function buildThumbHtml(item, sizeClass = '') {
    const title = getDisplayTitle(item);
    const urls = getArtUrls(item.id);
    const mono = escapeHtml(monogram(title));
    if (urls.length === 0) return mono;
    const primary = escapeHtml(urls[0]);
    const fallbackAttr = urls[1] ? ` data-fb="${escapeHtml(urls[1])}"` : '';
    const fallbackAttr2 = urls[2] ? ` data-fb2="${escapeHtml(urls[2])}"` : '';
    return `<img src="${primary}"${fallbackAttr}${fallbackAttr2} data-mono="${mono}" loading="lazy" alt="" onerror="window.__imgErr(this)" />`;
  }

  window.__imgErr = function (img) {
    if (img.dataset.fb) {
      const next = img.dataset.fb;
      img.dataset.fb = img.dataset.fb2 || '';
      img.dataset.fb2 = '';
      img.src = next;
    } else {
      const parent = img.parentElement;
      if (parent) parent.textContent = img.dataset.mono || 'AM';
    }
  };

  function getDisplayTitle(item) {
    return (state.apiMap[item.id] && state.apiMap[item.id].name) || item.rawName;
  }

  function getDisplaySeries(item) {
    const meta = state.apiMap[item.id];
    if (meta && meta.amiiboSeries) return meta.amiiboSeries;
    return item.topCategory;
  }

  // === INDEXEDDB ===
  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_ITEMS)) {
          db.createObjectStore(STORE_ITEMS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function metaGet(key) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function metaSet(key, val) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function getAllItemsFromDb() {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE_ITEMS, 'readonly');
      const req = tx.objectStore(STORE_ITEMS).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  function getItemBytesFromDb(id) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE_ITEMS, 'readonly');
      const req = tx.objectStore(STORE_ITEMS).get(id);
      req.onsuccess = () => resolve(req.result ? req.result.data : null);
      req.onerror = () => reject(req.error);
    });
  }

  function putItemsBulk(records, clearFirst = false) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE_ITEMS, 'readwrite');
      const store = tx.objectStore(STORE_ITEMS);
      if (clearFirst) store.clear();
      for (const rec of records) {
        store.put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function clearAllItemsDb() {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE_ITEMS, 'readwrite');
      tx.objectStore(STORE_ITEMS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function refreshInMemoryIndex(records) {
    const light = records.map((r) => ({
      id: r.id,
      rawName: r.rawName,
      fileName: r.fileName,
      path: r.path,
      category: r.category,
      topCategory: r.topCategory,
      origSize: r.origSize
    }));
    light.sort((a, b) => a.rawName.localeCompare(b.rawName, 'ru', { sensitivity: 'base' }));
    state.items = light;
    state.itemsById = new Map(light.map((x) => [x.id, x]));
  }

  // === BIN & ZIP PARSING ===
  function normalizeBin540(uint8) {
    if (uint8.length === 540) return uint8;
    const out = new Uint8Array(540);
    out.set(uint8.subarray(0, Math.min(uint8.length, 540)));
    return out;
  }

  function cleanCategoryPath(fullPath) {
    const parts = fullPath.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length > 1 && /^amiiboall/i.test(parts[0])) {
      parts.shift();
    }
    parts.pop(); // filename
    const cleaned = parts.map((p) => p.replace(/ Amiibo$/i, '').replace(/_/g, ' ').trim()).filter(Boolean);
    const category = cleaned.join(' / ') || 'Прочее';
    const topCategory = cleaned[0] || 'Прочее';
    return { category, topCategory };
  }

  function cleanFileTitle(fileName) {
    const base = fileName.replace(/\.bin$/i, '');
    return (
      base
        .replace(/^\[[^\]]+\]\s*\d*\s*-?\s*/i, '')
        .replace(/^\d+\s*-\s*/, '')
        .replace(/_/g, ' ')
        .trim() || base
    );
  }

  async function importZipFile(file, mergeMode = true) {
    if (typeof JSZip === 'undefined') {
      showToast('JSZip не загрузился. Подключите интернет при первом запуске.', 4200);
      return;
    }

    showProgress(5, `Чтение ${file.name}...`, 'Подготовка архива');
    try {
      const buf = await file.arrayBuffer();
      const zip = await JSZip.loadAsync(buf);
      const entries = Object.values(zip.files).filter(
        (f) => !f.dir && f.name.toLowerCase().endsWith('.bin') && !f.name.includes('!Essential Files') && !/UNOFFICIAL/i.test(f.name)
      );

      if (entries.length === 0) {
        hideProgress();
        showToast('В архиве не найдено .bin файлов amiibo.');
        return;
      }

      const existingIds = mergeMode ? new Set(state.itemsById.keys()) : new Set();
      const toSave = [];
      let skipped = 0;

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (i % 40 === 0 || i === entries.length - 1) {
          const pct = 10 + Math.round(((i + 1) / entries.length) * 75);
          showProgress(pct, `Разбор ${i + 1} / ${entries.length}`, entry.name);
        }

        const raw = await entry.async('uint8array');
        if (![532, 540, 572].includes(raw.length)) {
          skipped++;
          continue;
        }
        const norm = normalizeBin540(raw);
        const id = bytesToHex(norm.subarray(0x54, 0x5c));
        if (existingIds.has(id)) continue;
        existingIds.add(id);

        const normPath = entry.name.replace(/\\/g, '/');
        const fileName = normPath.split('/').pop();
        const { category, topCategory } = cleanCategoryPath(normPath);

        toSave.push({
          id,
          rawName: cleanFileTitle(fileName),
          fileName,
          path: normPath,
          category,
          topCategory,
          origSize: raw.length,
          data: norm
        });
      }

      showProgress(92, 'Сохранение в память...', `${toSave.length} новых фигурок`);
      await putItemsBulk(toSave, !mergeMode);
      await metaSet('last_import_name', file.name);
      await metaSet('last_import_ts', Date.now());

      const allRecords = await getAllItemsFromDb();
      refreshInMemoryIndex(allRecords);
      populateSeriesSelect();
      renderAll();
      hideProgress();

      const msg = mergeMode
        ? `Добавлено ${toSave.length} новых (всего: ${state.items.length}, пропущено нестандартных: ${skipped})`
        : `Импортировано ${toSave.length} фигурок (пропущено нестандартных: ${skipped})`;
      showToast(msg, 3800);
      addBleLog(msg);

      if (Object.keys(state.apiMap).length === 0 && navigator.onLine) {
        syncAmiiboApi(false);
      }
    } catch (err) {
      hideProgress();
      showToast('Ошибка импорта ZIP: ' + err.message, 4000);
      addBleLog('Ошибка импорта ZIP: ' + err.message);
    }
  }

  async function importSingleBins(fileList) {
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.bin'));
    if (files.length === 0) return;

    const toSave = [];
    let skipped = 0;

    for (const f of files) {
      const raw = new Uint8Array(await f.arrayBuffer());
      if (![532, 540, 572].includes(raw.length)) {
        skipped++;
        continue;
      }
      const norm = normalizeBin540(raw);
      const id = bytesToHex(norm.subarray(0x54, 0x5c));
      toSave.push({
        id,
        rawName: cleanFileTitle(f.name),
        fileName: f.name,
        path: `Custom/${f.name}`,
        category: 'Добавленные вручную',
        topCategory: 'Добавленные вручную',
        origSize: raw.length,
        data: norm
      });
    }

    if (toSave.length > 0) {
      await putItemsBulk(toSave, false);
      const allRecords = await getAllItemsFromDb();
      refreshInMemoryIndex(allRecords);
      populateSeriesSelect();
      renderAll();
    }
    showToast(`Добавлено .bin: ${toSave.length}${skipped ? ` (пропущено: ${skipped})` : ''}`);
  }

  async function exportMergedZip() {
    if (typeof JSZip === 'undefined') {
      showToast('JSZip недоступен.');
      return;
    }
    if (state.items.length === 0) {
      showToast('Библиотека пуста.');
      return;
    }
    showProgress(5, 'Сборка ZIP-архива...', `${state.items.length} файлов`);
    try {
      const zip = new JSZip();
      const allRecords = await getAllItemsFromDb();
      for (let i = 0; i < allRecords.length; i++) {
        const rec = allRecords[i];
        const safePath = rec.path.includes('/') ? rec.path : `amiiboall0630/${rec.category}/${rec.fileName}`;
        zip.file(safePath, rec.data);
        if (i % 80 === 0) {
          showProgress(10 + Math.round((i / allRecords.length) * 60), `Упаковка ${i}/${allRecords.length}`);
        }
      }
      showProgress(80, 'Сжатие...', 'Подождите пару секунд');
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `amiibo_clean_${state.items.length}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      hideProgress();
      showToast('Чистый ZIP сохранён!');
    } catch (err) {
      hideProgress();
      showToast('Ошибка экспорта: ' + err.message);
    }
  }

  async function downloadSingleBin(item) {
    const data = await getItemBytesFromDb(item.id);
    if (!data) {
      showToast('Файл не найден в базе.');
      return;
    }
    const blob = new Blob([data], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = item.fileName || `${item.rawName}.bin`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  // === AMIIBO API SYNC ===
  async function syncAmiiboApi(force = true) {
    const btn = $('syncApiBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Синхронизация...';
    }
    let lastErr = null;
    for (const src of API_SOURCES) {
      try {
        addBleLog(`Загрузка AmiiboAPI из ${src.name}...`);
        const res = await fetch(src.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const list = json.amiibo || [];
        const map = {};
        for (const a of list) {
          const fullId = ((a.head || '') + (a.tail || '')).toLowerCase();
          if (fullId.length !== 16) continue;
          const head = fullId.slice(0, 8);
          const tail = fullId.slice(8);
          map[fullId] = {
            name: a.name || '',
            character: a.character || '',
            amiiboSeries: a.amiiboSeries || '',
            gameSeries: a.gameSeries || '',
            type: a.type || '',
            release: a.release && (a.release.eu || a.release.na || a.release.jp) || '',
            image: a.image || `https://raw.githubusercontent.com/8bitDream/AmiiboAPI/master/images/icon_${head}-${tail}.png`
          };
        }
        state.apiMap = map;
        await metaSet('api_cache', map);
        await metaSet('api_cache_source', src.name);
        await metaSet('api_cache_ts', Date.now());
        renderAll();
        showToast(`AmiiboAPI обновлён (${Object.keys(map).length} записей, ${src.name})`);
        addBleLog(`AmiiboAPI OK: ${Object.keys(map).length} записей (${src.name})`);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        addBleLog(`Источник ${src.name} недоступен: ${err.message}`);
      }
    }
    if (lastErr && force) {
      showToast('Не удалось обновить AmiiboAPI (картинки будут подгружаться напрямую с GitHub).', 3800);
    }
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Обновить базу AmiiboAPI';
    }
  }

  // === SEARCH & FILTER ===
  function resolveSearch(raw) {
    const q = (raw || '').trim().toLowerCase();
    if (!q) return [];
    const terms = [q];
    if (RU_ALIASES[q]) terms.push(RU_ALIASES[q]);
    // Partial alias match for longer phrases
    for (const [ru, en] of Object.entries(RU_ALIASES)) {
      if (q.length >= 3 && ru.startsWith(q)) terms.push(en);
    }
    return terms;
  }

  function matchesChip(item, chip) {
    if (chip === 'ALL') return true;
    const cat = item.category.toLowerCase();
    const meta = state.apiMap[item.id];
    const g = ((meta && meta.gameSeries) || '').toLowerCase();
    const s = ((meta && meta.amiiboSeries) || '').toLowerCase();
    switch (chip) {
      case 'TOTK': return cat.includes('tears of the kingdom');
      case 'ZELDA': return cat.includes('zelda') || g.includes('zelda');
      case 'RESIDENT': return cat.includes('resident evil') || g.includes('resident');
      case 'SMASH': return cat.includes('smash') || s.includes('smash');
      case 'MARIO': return cat.includes('mario') || g.includes('mario');
      case 'SPLATOON': return cat.includes('splatoon') || g.includes('splatoon');
      case 'METROID': return cat.includes('metroid') || g.includes('metroid');
      case 'STREET': return cat.includes('street fighter') || g.includes('street fighter');
      case 'XENOBLADE': return cat.includes('xenoblade') || g.includes('xenoblade');
      case 'AC': return cat.includes('animal crossing') || g.includes('animal crossing');
      default: return true;
    }
  }

  function getFilteredItems() {
    const terms = resolveSearch(state.searchQuery);
    return state.items.filter((item) => {
      if (!matchesChip(item, state.activeChip)) return false;
      if (state.selectedSeries !== 'ALL' && item.topCategory !== state.selectedSeries) return false;
      if (terms.length > 0) {
        const meta = state.apiMap[item.id];
        const hay = [
          item.rawName,
          item.fileName,
          item.category,
          item.id,
          formatId(item.id),
          meta ? meta.name : '',
          meta ? meta.character : '',
          meta ? meta.amiiboSeries : '',
          meta ? meta.gameSeries : ''
        ].join(' ').toLowerCase();
        return terms.some((t) => hay.includes(t));
      }
      return true;
    });
  }

  // === PROGRESS & LOG ===
  function showProgress(pct, label, sub = '') {
    const card = $('progressCard');
    card.classList.remove('hidden');
    $('progressLabel').textContent = label || 'Выполнение...';
    $('progressPct').textContent = `${Math.max(0, Math.min(100, pct))}%`;
    $('progressFill').style.width = `${Math.max(0, Math.min(100, pct))}%`;
    $('progressSub').textContent = sub || '';
  }

  function hideProgress(delayMs = 0) {
    if (delayMs > 0) {
      setTimeout(() => $('progressCard').classList.add('hidden'), delayMs);
    } else {
      $('progressCard').classList.add('hidden');
    }
  }

  function addBleLog(msg) {
    const t = new Date().toLocaleTimeString('ru-RU', { hour12: false });
    bleLogLines.push(`[${t}] ${msg}`);
    if (bleLogLines.length > 400) bleLogLines = bleLogLines.slice(-400);
    const box = $('bleLogBox');
    if (box) {
      box.textContent = bleLogLines.join('\n');
      box.scrollTop = box.scrollHeight;
    }
  }

  // === FAVORITES, COLLECTIONS, HISTORY ===
  async function toggleFavorite(id) {
    if (state.favorites.has(id)) state.favorites.delete(id);
    else state.favorites.add(id);
    await metaSet('favorites', Array.from(state.favorites));
    renderCatalog();
    renderCollectionsTab();
    if (state.detailItemId === id) updateDetailFavBtn();
  }

  async function addHistoryEntry(item) {
    state.lastWrittenId = item.id;
    state.history.unshift({ id: item.id, ts: Date.now(), name: getDisplayTitle(item) });
    // Keep unique recent order up to 60
    const seen = new Set();
    state.history = state.history.filter((h) => {
      if (seen.has(h.id)) return false;
      seen.add(h.id);
      return true;
    }).slice(0, 60);
    await metaSet('last_written_id', state.lastWrittenId);
    await metaSet('history', state.history);
  }

  async function createCollection() {
    const name = prompt('Название нового набора (например: TotK фарм):');
    if (!name || !name.trim()) return;
    const col = {
      id: 'col_' + Date.now(),
      name: name.trim(),
      ids: []
    };
    state.collections.push(col);
    state.activeCollectionId = col.id;
    await metaSet('collections', state.collections);
    renderCollectionsTab();
    showToast(`Набор «${col.name}» создан`);
  }

  async function deleteActiveCollection() {
    const col = state.collections.find((c) => c.id === state.activeCollectionId);
    if (!col) return;
    if (!confirm(`Удалить набор «${col.name}»? Сами фигурки останутся в каталоге.`)) return;
    state.collections = state.collections.filter((c) => c.id !== col.id);
    state.activeCollectionId = '__FAV__';
    await metaSet('collections', state.collections);
    renderCollectionsTab();
  }

  async function toggleItemInCollection(colId, itemId) {
    const col = state.collections.find((c) => c.id === colId);
    if (!col) return;
    if (col.ids.includes(itemId)) {
      col.ids = col.ids.filter((x) => x !== itemId);
    } else {
      col.ids.push(itemId);
    }
    await metaSet('collections', state.collections);
    renderCollectionsTab();
  }

  // === BLE ACTIONS ===
  async function handleConnectToggle(filterAmiibo = false) {
    try {
      const res = await ble.connect({ filterAmiibo });
      if (res) {
        state.settings.lastDeviceId = ble.device ? ble.device.id : '';
        await metaSet('settings', state.settings);
        showToast(`Подключено: ${ble.device.name || 'брелок'}`);
      } else {
        showToast('Отключено');
      }
    } catch (err) {
      addBleLog('Ошибка подключения: ' + err.message);
      if (err.name !== 'NotFoundError') {
        showToast('Ошибка Bluetooth: ' + err.message, 3800);
      }
    }
  }

  async function writeItem(itemId) {
    const item = state.itemsById.get(itemId);
    if (!item) return;

    if (!ble.isConnected()) {
      if (ble.native) {
        showToast('Поиск брелока...');
        const autoOk = await ble.autoConnectByScan(state.settings.lastDeviceId, 5000);
        if (autoOk && ble.device) {
          state.settings.lastDeviceId = ble.device.deviceId || ble.device.id || '';
          metaSet('settings', state.settings);
        }
      }
    }

    if (!ble.isConnected()) {
      showToast('Сначала подключите брелок (кнопка вверху).');
      try {
        const ok = await ble.connect({ filterAmiibo: false });
        if (!ok) return;
      } catch (err) {
        if (err.name !== 'NotFoundError') showToast('Ошибка Bluetooth: ' + err.message, 3500);
        return;
      }
    }

    try {
      const bin = await getItemBytesFromDb(item.id);
      if (!bin) throw new Error('Данные .bin не найдены в IndexedDB');
      await ble.writeAmiibo(bin, state.settings, (pct, text) => {
        showProgress(pct, `Запись: ${getDisplayTitle(item)}`, text);
      });
      await addHistoryEntry(item);
      renderCatalog();
      renderCollectionsTab();
      showToast(`✅ Записано: ${getDisplayTitle(item)}`, 3200);
      hideProgress(1300);
    } catch (err) {
      hideProgress(0);
      addBleLog('Ошибка записи: ' + err.message);
      showToast('Ошибка записи: ' + err.message, 4200);
    }
  }

  async function handleSetMode(modeNum) {
    if (!ble.isConnected()) {
      showToast('Сначала подключите брелок.');
      return;
    }
    try {
      const labels = { 1: 'Случайный (Random)', 2: 'Последовательный', 3: 'Чтение / Запись' };
      await ble.setMode(modeNum, state.settings);
      state.settings.deviceMode = modeNum;
      await metaSet('settings', state.settings);
      updateModeButtons();
      showToast(`Режим отправлен: ${labels[modeNum]}`);
    } catch (err) {
      showToast('Ошибка смены режима: ' + err.message, 3600);
      addBleLog('Ошибка смены режима: ' + err.message);
    }
  }

  function updateModeButtons() {
    document.querySelectorAll('.mode-btn[data-mode]').forEach((btn) => {
      const m = Number(btn.dataset.mode);
      btn.classList.toggle('active', m === state.settings.deviceMode);
    });
  }

  // === RENDERING ===
  function renderChips() {
    const wrap = $('quickChips');
    wrap.innerHTML = QUICK_CHIPS.map(
      (c) => `<button class="chip ${state.activeChip === c.key ? 'active' : ''}" data-chip="${c.key}">${escapeHtml(c.label)}</button>`
    ).join('');
  }

  function populateSeriesSelect() {
    const counts = new Map();
    for (const item of state.items) {
      counts.set(item.topCategory, (counts.get(item.topCategory) || 0) + 1);
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    const sel = $('seriesSelect');
    sel.innerHTML =
      `<option value="ALL">Все серии (${state.items.length})</option>` +
      sorted.map(([name, cnt]) => `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${cnt})</option>`).join('');
    sel.value = state.selectedSeries;
  }

  function renderQuickWriteCard() {
    const el = $('quickWriteSlot');
    const last = state.lastWrittenId ? state.itemsById.get(state.lastWrittenId) : null;
    if (!last) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML = `
      <div class="quick-write">
        <div class="thumb" style="width:42px;height:42px;border-radius:10px;">${buildThumbHtml(last)}</div>
        <div class="quick-write-info">
          <div class="quick-write-label">Последняя запись</div>
          <div class="quick-write-name">${escapeHtml(getDisplayTitle(last))}</div>
        </div>
        <button class="btn btn-primary btn-sm" data-write="${last.id}">Повторить</button>
      </div>
    `;
  }

  function renderCatalog() {
    renderQuickWriteCard();
    const container = $('catalogContainer');
    const stats = $('catalogStats');

    if (state.items.length === 0) {
      stats.textContent = '';
      container.className = '';
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">📦</div>
          <h3>Загрузите ваш ZIP-архив с amiibo</h3>
          <p>Выберите готовый <code>amiibo_merged.zip</code> (или <code>Umiibo_BIN_only.zip</code>). Файлы сохранятся локально в памяти телефона и будут открываться мгновенно даже без интернета.</p>
          <div class="btn-row" style="justify-content:center;">
            <label class="btn btn-primary" for="zipImportInput" style="cursor:pointer;">Выбрать ZIP-архив</label>
            <label class="btn" for="binImportInput" style="cursor:pointer;">Добавить .bin</label>
          </div>
        </div>
      `;
      return;
    }

    const filtered = getFilteredItems();
    stats.innerHTML = `<span>Найдено: <strong>${filtered.length}</strong> из ${state.items.length}</span>` +
      `<span>${Object.keys(state.apiMap).length ? `AmiiboAPI: ${Object.keys(state.apiMap).length}` : 'Иконки: GitHub fallback'}</span>`;

    if (filtered.length === 0) {
      container.className = '';
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🔍</div>
          <h3>Ничего не найдено</h3>
          <p>Попробуйте другое имя (на русском или английском) или сбросьте фильтр серии.</p>
          <button class="btn btn-sm" id="resetFiltersBtn">Сбросить фильтры</button>
        </div>
      `;
      const rb = $('resetFiltersBtn');
      if (rb) {
        rb.onclick = () => {
          state.searchQuery = '';
          state.activeChip = 'ALL';
          state.selectedSeries = 'ALL';
          $('searchInput').value = '';
          $('searchClearBtn').classList.remove('visible');
          $('seriesSelect').value = 'ALL';
          renderChips();
          renderCatalog();
        };
      }
      return;
    }

    const slice = filtered.slice(0, state.visibleLimit);
    if (state.viewMode === 'grid') {
      container.className = 'amiibo-grid';
      container.innerHTML = slice.map((item) => {
        const isFav = state.favorites.has(item.id);
        const isLast = item.id === state.lastWrittenId;
        return `
          <div class="item-tile ${isLast ? 'last-written' : ''}" data-open="${item.id}">
            <button class="tile-fav ${isFav ? 'active' : ''}" data-fav="${item.id}" title="В избранное">★</button>
            <div class="thumb">${buildThumbHtml(item)}</div>
            <div class="tile-name">${escapeHtml(getDisplayTitle(item))}</div>
          </div>
        `;
      }).join('');
    } else {
      container.className = 'amiibo-list';
      container.innerHTML = slice.map((item) => {
        const isFav = state.favorites.has(item.id);
        const isLast = item.id === state.lastWrittenId;
        return `
          <div class="item-row ${isLast ? 'last-written' : ''}">
            <div class="item-main" data-open="${item.id}">
              <div class="thumb">${buildThumbHtml(item)}</div>
              <div class="item-info">
                <div class="item-name">${escapeHtml(getDisplayTitle(item))}</div>
                <div class="item-meta">${escapeHtml(getDisplaySeries(item))} • ${escapeHtml(item.fileName)}</div>
              </div>
            </div>
            <div class="item-actions">
              <button class="fav-btn ${isFav ? 'active' : ''}" data-fav="${item.id}" title="В избранное">★</button>
              <button class="btn btn-primary btn-sm" data-write="${item.id}">Записать</button>
            </div>
          </div>
        `;
      }).join('');
    }

    const loadMoreWrap = $('loadMoreWrap');
    if (filtered.length > state.visibleLimit) {
      loadMoreWrap.classList.remove('hidden');
      $('loadMoreBtn').textContent = `Показать ещё (${filtered.length - state.visibleLimit})`;
    } else {
      loadMoreWrap.classList.add('hidden');
    }
  }

  function renderCollectionsTab() {
    const pills = $('collectionPills');
    const allPills = [
      { id: '__FAV__', label: `★ Избранное (${state.favorites.size})` },
      { id: '__HISTORY__', label: `История (${state.history.length})` },
      ...state.collections.map((c) => ({ id: c.id, label: `${c.name} (${c.ids.length})` }))
    ];
    pills.innerHTML = allPills
      .map((p) => `<button class="chip ${state.activeCollectionId === p.id ? 'active' : ''}" data-col="${p.id}">${escapeHtml(p.label)}</button>`)
      .join('');

    const delBtn = $('deleteCollectionBtn');
    const isCustom = state.collections.some((c) => c.id === state.activeCollectionId);
    delBtn.classList.toggle('hidden', !isCustom);

    let ids = [];
    if (state.activeCollectionId === '__FAV__') {
      ids = Array.from(state.favorites);
    } else if (state.activeCollectionId === '__HISTORY__') {
      ids = state.history.map((h) => h.id);
    } else {
      const col = state.collections.find((c) => c.id === state.activeCollectionId);
      ids = col ? col.ids : [];
    }

    const items = ids.map((id) => state.itemsById.get(id)).filter(Boolean);
    const wrap = $('collectionItemsWrap');
    if (items.length === 0) {
      wrap.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">${state.activeCollectionId === '__HISTORY__' ? '🕒' : '⭐'}</div>
          <h3>Здесь пока пусто</h3>
          <p>${state.activeCollectionId === '__HISTORY__' ? 'Записанные на брелок фигурки появятся здесь автоматически.' : 'Отметьте нужные фигурки звёздочкой ★ или добавьте их в набор из карточки фигурки.'}</p>
        </div>
      `;
      return;
    }

    wrap.innerHTML = `<div class="amiibo-list">` + items.map((item) => {
      const isFav = state.favorites.has(item.id);
      return `
        <div class="item-row">
          <div class="item-main" data-open="${item.id}">
            <div class="thumb">${buildThumbHtml(item)}</div>
            <div class="item-info">
              <div class="item-name">${escapeHtml(getDisplayTitle(item))}</div>
              <div class="item-meta">${escapeHtml(getDisplaySeries(item))}</div>
            </div>
          </div>
          <div class="item-actions">
            ${isCustom
              ? `<button class="fav-btn" data-remove-from-col="${item.id}" title="Убрать из набора">✕</button>`
              : `<button class="fav-btn ${isFav ? 'active' : ''}" data-fav="${item.id}" title="В избранное">★</button>`}
            <button class="btn btn-primary btn-sm" data-write="${item.id}">Записать</button>
          </div>
        </div>
      `;
    }).join('') + `</div>`;
  }

  async function renderLibraryStats() {
    $('statTotalItems').textContent = String(state.items.length);
    const seriesCount = new Set(state.items.map((x) => x.topCategory)).size;
    $('statTotalSeries').textContent = String(seriesCount);
    $('statApiCount').textContent = String(Object.keys(state.apiMap).length);

    const lastImport = await metaGet('last_import_name');
    $('libraryMetaSub').textContent = lastImport
      ? `Последний импорт: ${lastImport}`
      : 'Локальная база пока пуста';

    const apiTs = await metaGet('api_cache_ts');
    const apiSrc = await metaGet('api_cache_source');
    $('apiMetaSub').textContent = apiTs
      ? `Обновлено: ${new Date(apiTs).toLocaleDateString('ru-RU')} (${apiSrc || 'API'})`
      : 'Используются прямые иконки с GitHub (нажмите для загрузки названий)';
  }

  function renderAll() {
    renderChips();
    renderCatalog();
    renderCollectionsTab();
    renderLibraryStats();
  }

  // === DETAIL MODAL ===
  function openDetail(id) {
    const item = state.itemsById.get(id);
    if (!item) return;
    state.detailItemId = id;
    const meta = state.apiMap[id];
    const title = getDisplayTitle(item);

    $('detailArt').innerHTML = buildThumbHtml(item);
    $('detailTitle').textContent = title;
    $('detailSub').textContent = meta
      ? `${meta.gameSeries || ''}${meta.amiiboSeries ? ' • ' + meta.amiiboSeries : ''}`
      : item.category;

    const rows = [
      ['Amiibo ID', formatId(item.id), false],
      ['Файл', item.fileName, true],
      ['Категория', item.category, true],
      ['Размер', `${item.origSize} B → 540 B`, false]
    ];
    if (meta && meta.release) rows.push(['Релиз', meta.release, false]);

    $('detailMeta').innerHTML = rows
      .map(([k, v, sans]) => `<div class="meta-key">${escapeHtml(k)}</div><div class="meta-val ${sans ? 'sans' : ''}">${escapeHtml(v)}</div>`)
      .join('');

    // Collections chips inside modal
    const colWrap = $('detailCollections');
    if (state.collections.length === 0) {
      colWrap.innerHTML = `<span class="hint">Создайте набор во вкладке «Наборы», чтобы группировать фигурки.</span>`;
    } else {
      colWrap.innerHTML = state.collections.map((c) => {
        const inside = c.ids.includes(id);
        return `<button class="chip ${inside ? 'active' : ''}" data-toggle-col="${c.id}">${inside ? '✓ ' : '+ '}${escapeHtml(c.name)}</button>`;
      }).join('');
    }

    updateDetailFavBtn();
    $('detailModal').classList.remove('hidden');
  }

  function updateDetailFavBtn() {
    const btn = $('detailFavBtn');
    const isFav = state.favorites.has(state.detailItemId);
    btn.textContent = isFav ? '★ В избранном' : '☆ В избранное';
    btn.classList.toggle('active', isFav);
  }

  function closeDetail() {
    $('detailModal').classList.add('hidden');
    state.detailItemId = null;
  }

  // === TABS ===
  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.tab-view').forEach((v) => v.classList.toggle('active', v.id === `tab-${tab}`));
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    if (tab === 'library') renderLibraryStats();
    if (tab === 'favorites') renderCollectionsTab();
    window.location.hash = tab;
  }

  // === BLE STATE UI ===
  function updateBleUi(st) {
    const dot = $('headerBleDot');
    const pill = $('headerBlePill');
    const txt = $('headerBleText');
    dot.classList.toggle('connected', st.connected && !st.busy);
    dot.classList.toggle('busy', st.busy);
    pill.classList.toggle('connected', st.connected);
    txt.textContent = st.busy ? 'Запись...' : (st.connected ? (st.name || 'Подключено') : 'Подключить');

    const devStatus = $('deviceStatusTitle');
    const devSub = $('deviceStatusSub');
    if (st.connected) {
      devStatus.textContent = st.name || 'Брелок подключён';
      devSub.textContent =
        (st.detectedProtocol ? `${st.detectedProtocol.toUpperCase()}` : 'BLE') +
        (st.firmware ? ` • FW: ${st.firmware}` : '') +
        (st.batteryLevel !== null ? ` • Батарея: ${st.batteryLevel}%` : '');
      $('deviceConnectBtn').textContent = 'Отключить';
      $('deviceConnectBtn').classList.remove('btn-primary');
      $('deviceConnectBtn').classList.add('btn-danger');
      $('scanGattBtn').disabled = false;
      $('sendRawBtn').disabled = false;
      $('deviceInfoBtn').disabled = false;
      $('deviceBlankBtn').disabled = false;
      $('deviceResetBtn').disabled = false;
    } else {
      devStatus.textContent = 'Брелок не подключён';
      devSub.textContent = 'Разбудите брелок кнопкой и нажмите «Подключить».';
      $('deviceConnectBtn').textContent = 'Подключить брелок';
      $('deviceConnectBtn').classList.add('btn-primary');
      $('deviceConnectBtn').classList.remove('btn-danger');
      $('scanGattBtn').disabled = true;
      $('sendRawBtn').disabled = true;
      $('deviceInfoBtn').disabled = true;
      $('deviceBlankBtn').disabled = true;
      $('deviceResetBtn').disabled = true;
    }
  }

  // === INIT ===
  async function init() {
    ble.onLog = addBleLog;
    ble.onStateChange = updateBleUi;
    ble.onProtocolDetected = (proto, fw) => {
      state.settings.protocol = proto;
      $('protocolSelect').value = proto;
      metaSet('settings', state.settings);
      showToast(`Определён протокол: ${proto === 'amiloop' ? 'AmiLoop' : 'AmiiboLink'}${fw ? ` (${fw})` : ''}`);
    };

    // Warn when opened via file:// or without Bluetooth support
    if (!ble.isSupported() || (!ble.native && location.protocol === 'file:')) {
      $('bleWarnBanner').classList.remove('hidden');
    }

    // Load DB & persisted state
    state.db = await openDB();
    const [savedApi, savedFavs, savedCols, savedHist, savedLast, savedSettings, savedItems] = await Promise.all([
      metaGet('api_cache'),
      metaGet('favorites'),
      metaGet('collections'),
      metaGet('history'),
      metaGet('last_written_id'),
      metaGet('settings'),
      getAllItemsFromDb()
    ]);

    if (savedApi) state.apiMap = savedApi;
    if (Array.isArray(savedFavs)) state.favorites = new Set(savedFavs);
    if (Array.isArray(savedCols)) state.collections = savedCols;
    if (Array.isArray(savedHist)) state.history = savedHist;
    if (savedLast) state.lastWrittenId = savedLast;
    if (savedSettings) Object.assign(state.settings, savedSettings);
    if (state.settings.protocol !== 'amiloop' && state.settings.protocol !== 'amiibolink') {
      state.settings.protocol = 'amiloop';
    }

    // Sync settings controls
    $('protocolSelect').value = state.settings.protocol;
    $('packetDelayInput').value = String(state.settings.packetDelay);
    $('strictAckCheck').checked = !!state.settings.strictAck;
    updateModeButtons();

    refreshInMemoryIndex(savedItems);
    populateSeriesSelect();
    renderAll();

    // Restore tab from hash
    const hash = location.hash.replace('#', '');
    if (['catalog', 'favorites', 'device', 'library'].includes(hash)) {
      switchTab(hash);
    }

    // Bind events
    bindEvents();

    // Register Service Worker (browser PWA only)
    if (!ble.native && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch((e) => addBleLog('SW skipped: ' + e.message));
    }

    // Attempt automatic background scan/connect (works natively in Android APK even on first wake!)
    if (ble.isSupported()) {
      if (ble.native) {
        ble.tryReconnect(state.settings.lastDeviceId).then((ok) => {
          if (ok && ble.device) {
            state.settings.lastDeviceId = ble.device.deviceId || ble.device.id || '';
            metaSet('settings', state.settings);
            showToast(`Автоподключено: ${ble.device.name || 'брелок'}`);
          }
        });
      } else if (state.settings.lastDeviceId) {
        ble.tryReconnect(state.settings.lastDeviceId);
      }
    }

    // Re-run auto-connect when returning to the app on Android
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && ble.native && !ble.isConnected() && !ble.busy) {
        ble.autoConnectByScan(state.settings.lastDeviceId, 7000).then((ok) => {
          if (ok && ble.device) {
            state.settings.lastDeviceId = ble.device.deviceId || ble.device.id || '';
            metaSet('settings', state.settings);
            showToast(`Автоподключено: ${ble.device.name || 'брелок'}`);
          }
        });
      }
    });
  }

  function bindEvents() {
    // Bottom nav
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Header BLE pill
    $('headerBlePill').addEventListener('click', () => handleConnectToggle(false));
    $('deviceConnectBtn').addEventListener('click', () => handleConnectToggle(false));
    $('deviceFilterConnectBtn').addEventListener('click', () => handleConnectToggle(true));

    // Search
    let searchTimer = null;
    $('searchInput').addEventListener('input', (e) => {
      const val = e.target.value;
      $('searchClearBtn').classList.toggle('visible', !!val);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.searchQuery = val;
        state.visibleLimit = PAGE_SIZE;
        renderCatalog();
      }, 90);
    });

    $('searchClearBtn').addEventListener('click', () => {
      $('searchInput').value = '';
      $('searchClearBtn').classList.remove('visible');
      state.searchQuery = '';
      state.visibleLimit = PAGE_SIZE;
      renderCatalog();
    });

    // Series select
    $('seriesSelect').addEventListener('change', (e) => {
      state.selectedSeries = e.target.value;
      state.visibleLimit = PAGE_SIZE;
      renderCatalog();
    });

    // View toggle
    $('viewListBtn').addEventListener('click', () => {
      state.viewMode = 'list';
      $('viewListBtn').classList.add('active');
      $('viewGridBtn').classList.remove('active');
      renderCatalog();
    });
    $('viewGridBtn').addEventListener('click', () => {
      state.viewMode = 'grid';
      $('viewGridBtn').classList.add('active');
      $('viewListBtn').classList.remove('active');
      renderCatalog();
    });

    // Quick chips
    $('quickChips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-chip]');
      if (!chip) return;
      state.activeChip = chip.dataset.chip;
      state.visibleLimit = PAGE_SIZE;
      renderChips();
      renderCatalog();
    });

    // Load more
    $('loadMoreBtn').addEventListener('click', () => {
      state.visibleLimit += PAGE_SIZE;
      renderCatalog();
    });

    // Delegated clicks inside catalog, quick write, collections
    document.body.addEventListener('click', (e) => {
      const favBtn = e.target.closest('[data-fav]');
      if (favBtn) {
        e.stopPropagation();
        toggleFavorite(favBtn.dataset.fav);
        return;
      }
      const writeBtn = e.target.closest('[data-write]');
      if (writeBtn) {
        e.stopPropagation();
        writeItem(writeBtn.dataset.write);
        return;
      }
      const remColBtn = e.target.closest('[data-remove-from-col]');
      if (remColBtn) {
        e.stopPropagation();
        toggleItemInCollection(state.activeCollectionId, remColBtn.dataset.removeFromCol);
        return;
      }
      const openEl = e.target.closest('[data-open]');
      if (openEl) {
        openDetail(openEl.dataset.open);
        return;
      }
      const colPill = e.target.closest('[data-col]');
      if (colPill) {
        state.activeCollectionId = colPill.dataset.col;
        renderCollectionsTab();
        return;
      }
      const toggleCol = e.target.closest('[data-toggle-col]');
      if (toggleCol && state.detailItemId) {
        toggleItemInCollection(toggleCol.dataset.toggleCol, state.detailItemId);
        openDetail(state.detailItemId);
      }
    });

    // Collections buttons
    $('createCollectionBtn').addEventListener('click', createCollection);
    $('deleteCollectionBtn').addEventListener('click', deleteActiveCollection);

    // Detail modal
    $('detailModal').addEventListener('click', (e) => {
      if (e.target.id === 'detailModal') closeDetail();
    });
    $('detailCloseBtn').addEventListener('click', closeDetail);
    $('detailWriteBtn').addEventListener('click', () => {
      const id = state.detailItemId;
      closeDetail();
      if (id) writeItem(id);
    });
    $('detailFavBtn').addEventListener('click', () => {
      if (state.detailItemId) toggleFavorite(state.detailItemId);
    });
    $('detailDownloadBtn').addEventListener('click', () => {
      const item = state.itemsById.get(state.detailItemId);
      if (item) downloadSingleBin(item);
    });
    $('detailCopyIdBtn').addEventListener('click', async () => {
      if (!state.detailItemId) return;
      try {
        await navigator.clipboard.writeText(formatId(state.detailItemId));
        showToast('Amiibo ID скопирован');
      } catch (_) {
        showToast(formatId(state.detailItemId));
      }
    });

    // Mode buttons
    document.querySelectorAll('.mode-btn[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => handleSetMode(Number(btn.dataset.mode)));
    });

    // Device utility buttons
    $('deviceInfoBtn').addEventListener('click', async () => {
      try {
        await ble.resetOrInfo('info', state.settings);
        showToast(ble.firmware ? `Прошивка: ${ble.firmware}` : 'Запрос Info отправлен');
      } catch (err) { showToast(err.message); }
    });
    $('deviceBlankBtn').addEventListener('click', async () => {
      if (!confirm('Записать пустой тег на брелок?')) return;
      try {
        await ble.resetOrInfo('blank', state.settings);
        showToast('Пустой тег записан');
      } catch (err) { showToast(err.message); }
    });
    $('deviceResetBtn').addEventListener('click', async () => {
      if (!confirm('Сбросить брелок?')) return;
      try {
        await ble.resetOrInfo('reset', state.settings);
        showToast('Команда сброса отправлена');
      } catch (err) { showToast(err.message); }
    });

    // BLE Settings
    const saveSettings = () => {
      state.settings.protocol = $('protocolSelect').value;
      state.settings.packetDelay = Number($('packetDelayInput').value) || 0;
      state.settings.strictAck = $('strictAckCheck').checked;
      metaSet('settings', state.settings);
    };
    ['protocolSelect', 'packetDelayInput', 'strictAckCheck'].forEach((id) => {
      $(id).addEventListener('change', saveSettings);
    });

    // GATT Scan & Log
    $('scanGattBtn').addEventListener('click', async () => {
      try {
        await ble.scanGatt();
        $('diagDetails').open = true;
        showToast('GATT-отчёт добавлен в лог');
      } catch (err) {
        showToast('Ошибка сканирования: ' + err.message);
      }
    });
    $('copyLogBtn').addEventListener('click', async () => {
      const txt = bleLogLines.join('\n') || '(лог пуст)';
      try {
        await navigator.clipboard.writeText(txt);
        showToast('Лог скопирован в буфер');
      } catch (_) {
        showToast('Не удалось скопировать лог');
      }
    });
    $('clearLogBtn').addEventListener('click', () => {
      bleLogLines = [];
      $('bleLogBox').textContent = '';
    });
    $('sendRawBtn').addEventListener('click', async () => {
      try {
        await ble.sendRawHex($('rawHexInput').value);
      } catch (err) {
        showToast(err.message);
      }
    });

    // Import & Export
    $('zipImportInput').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) await importZipFile(f, true);
    });
    $('zipReplaceInput').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f && confirm('Полностью заменить текущую библиотеку содержимым этого ZIP?')) {
        await importZipFile(f, false);
      }
    });
    $('binImportInput').addEventListener('change', async (e) => {
      if (e.target.files && e.target.files.length) {
        await importSingleBins(e.target.files);
      }
      e.target.value = '';
    });
    $('exportZipBtn').addEventListener('click', exportMergedZip);
    $('syncApiBtn').addEventListener('click', () => syncAmiiboApi(true));
    $('clearLibraryBtn').addEventListener('click', async () => {
      if (!confirm('Очистить локальную библиотеку amiibo? Избранное и настройки останутся.')) return;
      await clearAllItemsDb();
      refreshInMemoryIndex([]);
      populateSeriesSelect();
      renderAll();
      showToast('Библиотека очищена');
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
