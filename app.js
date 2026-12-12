/* Pokaz PWA – logika aplikacji */
const $ = (sel, root = document) => root.querySelector(sel);
const state = { deferredPrompt: null, badge: 0, fileHandle: null, wakeLock: null, pipWindow: null, swReg: null };

/* ---------- Pomocnicze ---------- */
function toast(message, action) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span></span>`;
  el.firstChild.textContent = message;
  if (action) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = action.label;
    b.onclick = () => { action.run(); close(); };
    el.append(b);
  }
  $('#toasts').append(el);
  const close = () => { el.classList.add('out'); el.addEventListener('animationend', () => el.remove(), { once: true }); };
  setTimeout(close, action ? 9000 : 3800);
}

function log(id, text, isError = false) {
  const out = $(`#log-${id}`);
  if (!out) return;
  const time = new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const line = document.createElement('div');
  if (isError) line.className = 'err';
  line.textContent = `${time}  ${text}`;
  out.prepend(line);
  while (out.children.length > 4) out.lastChild.remove();
}

const fmtBytes = (b) => {
  if (!b && b !== 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(b < 10 && i ? 1 : 0)} ${u[i]}`;
};

function displayMode() {
  const modes = ['window-controls-overlay', 'tabbed', 'fullscreen', 'standalone', 'minimal-ui'];
  for (const m of modes) if (matchMedia(`(display-mode: ${m})`).matches) return m;
  if (navigator.standalone) return 'standalone';
  return 'browser';
}
const isInstalled = () => displayMode() !== 'browser';

function focusCard(id) {
  const card = $(`#card-${id}`);
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.classList.remove('flash');
  void card.offsetWidth;
  card.classList.add('flash');
}

function showLaunch(title, body) {
  $('#launch-title').textContent = title;
  $('#launch-body').textContent = body;
  $('#launch-panel').hidden = false;
}

/* ---------- Definicje funkcji ---------- */
const groups = [
  {
    title: 'Instalacja i integracja z systemem',
    desc: 'Po instalacji aplikacja dostaje własne okno, ikonę, skróty, odznakę i może obsługiwać pliki oraz protokoły jak program natywny.',
    features: [
      {
        id: 'install',
        title: 'Instalacja aplikacji',
        api: 'beforeinstallprompt · manifest · display-mode',
        desc: 'Własny przycisk instalacji zamiast ukrytej opcji w menu przeglądarki. Manifest deklaruje ikony, kolory, tryb okna i identyfikator aplikacji.',
        supported: () => 'onbeforeinstallprompt' in window || isInstalled() || /iPhone|iPad|Macintosh/.test(navigator.userAgent),
        actions: [{ label: 'Zainstaluj', primary: true, run: () => promptInstall() }],
      },
      {
        id: 'wco',
        title: 'Własny pasek tytułu',
        api: 'navigator.windowControlsOverlay · display_override',
        desc: 'Na komputerze aplikacja może zająć obszar paska tytułu okna. Nagłówek tej strony automatycznie się w nim układa (env(titlebar-area-*)).',
        supported: () => 'windowControlsOverlay' in navigator,
        actions: [{
          label: 'Sprawdź pasek', run: () => {
            const wco = navigator.windowControlsOverlay;
            if (!wco) return log('wco', 'API niedostępne w tej przeglądarce.', true);
            const r = wco.getTitlebarAreaRect();
            log('wco', wco.visible
              ? `Nakładka aktywna. Obszar paska: ${Math.round(r.width)}×${Math.round(r.height)} px od x=${Math.round(r.x)}.`
              : 'Nakładka wyłączona. Zainstaluj aplikację i kliknij ikonę „^” w pasku tytułu okna.');
          },
        }],
      },
      {
        id: 'badge',
        title: 'Odznaka na ikonie',
        api: 'navigator.setAppBadge() · clearAppBadge()',
        desc: 'Licznik nieprzeczytanych elementów na ikonie aplikacji w docku, pasku zadań lub ekranie głównym.',
        supported: () => 'setAppBadge' in navigator,
        actions: [
          { label: '+1', primary: true, run: () => setBadge(state.badge + 1) },
          { label: 'Wyczyść', run: () => setBadge(0) },
        ],
      },
      {
        id: 'notify',
        title: 'Powiadomienia systemowe',
        api: 'Notification · registration.showNotification()',
        desc: 'Powiadomienia z przyciskami akcji, wysyłane przez service workera — działają także, gdy karta jest zamknięta (z Web Push).',
        supported: () => 'Notification' in window && 'serviceWorker' in navigator,
        actions: [{ label: 'Wyślij powiadomienie', primary: true, run: () => sendNotification() }],
      },
      {
        id: 'launch',
        title: 'Skróty, pliki i protokoły',
        api: 'shortcuts · file_handlers · protocol_handlers · launch_handler',
        desc: 'Kliknij prawym przyciskiem ikonę zainstalowanej aplikacji, by zobaczyć skróty. Aplikacja rejestruje się też jako program do plików .txt/.md i linków web+pokaz://, a ponowne uruchomienie trafia do już otwartego okna.',
        supported: () => 'launchQueue' in window,
        actions: [
          {
            label: 'Symuluj link web+pokaz:', run: () => {
              history.replaceState(null, '', './?protocol=' + encodeURIComponent('web+pokaz://powitanie?od=pokaz'));
              handleLaunchParams();
              log('launch', 'Obsłużono parametr protocol z adresu – tak samo uruchomi się aplikacja po kliknięciu prawdziwego linku.');
            },
          },
        ],
      },
    ],
  },
  {
    title: 'Offline i praca w tle',
    desc: 'Service worker przechwytuje żądania sieciowe, trzyma kopię aplikacji w Cache Storage i kończy zadania, gdy wróci połączenie.',
    features: [
      {
        id: 'offline',
        title: 'Działanie bez sieci',
        api: 'Service Worker · Cache Storage · navigation preload',
        desc: 'Powłoka aplikacji jest buforowana przy pierwszej wizycie. Nawigacje idą najpierw do sieci, zasoby statyczne według strategii stale‑while‑revalidate.',
        supported: () => 'serviceWorker' in navigator && 'caches' in window,
        actions: [
          { label: 'Pokaż cache', primary: true, run: () => showCache() },
          { label: 'Szukaj aktualizacji', run: () => checkUpdate() },
        ],
      },
      {
        id: 'sync',
        title: 'Wysyłka w tle',
        api: 'registration.sync.register() · IndexedDB',
        desc: 'Notatka trafia do kolejki w IndexedDB. Jeśli jesteś offline, przeglądarka wyśle ją sama, gdy wróci sieć — nawet po zamknięciu karty.',
        supported: () => 'serviceWorker' in navigator && 'SyncManager' in window,
        extra: () => `<input class="field" id="note-input" type="text" maxlength="140" placeholder="Wpisz notatkę, np. „Kupić mleko”" aria-label="Treść notatki">`,
        actions: [{ label: 'Dodaj do kolejki', primary: true, run: () => queueNote() }],
      },
      {
        id: 'periodic',
        title: 'Okresowe odświeżanie',
        api: 'registration.periodicSync.register()',
        desc: 'Zainstalowana aplikacja może co jakiś czas pobrać świeże treści w tle, żeby po otwarciu od razu były aktualne.',
        supported: () => 'serviceWorker' in navigator && 'PeriodicSyncManager' in window,
        actions: [{ label: 'Zarejestruj', primary: true, run: () => registerPeriodic() }],
      },
      {
        id: 'storage',
        title: 'Trwała pamięć',
        api: 'navigator.storage.estimate() · persist()',
        desc: 'Sprawdź, ile miejsca zajmują dane aplikacji, i poproś przeglądarkę, by nie usuwała ich przy braku miejsca.',
        supported: () => 'storage' in navigator && 'persist' in navigator.storage,
        actions: [
          { label: 'Zużycie', run: () => showStorage(true) },
          { label: 'Poproś o trwałość', primary: true, run: () => requestPersist() },
        ],
      },
    ],
  },
  {
    title: 'Pliki i udostępnianie',
    desc: 'Aplikacja webowa może edytować pliki na dysku w miejscu, udostępniać treści do innych aplikacji i sama być celem udostępniania.',
    features: [
      {
        id: 'files',
        title: 'Edytor plików z dysku',
        api: 'showOpenFilePicker() · FileSystemWritableFileStream',
        desc: 'Otwórz plik tekstowy, zmień go i zapisz z powrotem w tym samym miejscu — bez pobierania kopii. Działa też przez „Otwórz za pomocą…” po instalacji.',
        supported: () => 'showOpenFilePicker' in window,
        extra: () => `<p class="file-meta" id="file-meta">Brak otwartego pliku</p><textarea class="field" id="editor" spellcheck="false" aria-label="Treść pliku">Witaj w Pokazie PWA!\nOtwórz plik .txt lub .md albo zapisz tę notatkę na dysku.</textarea>`,
        actions: [
          { label: 'Otwórz', primary: true, run: () => openFile() },
          { label: 'Zapisz', run: () => saveFile(false) },
          { label: 'Zapisz jako…', run: () => saveFile(true) },
        ],
      },
      {
        id: 'share',
        title: 'Udostępnianie',
        api: 'navigator.share() · canShare({ files }) · share_target',
        desc: 'Systemowy arkusz udostępniania z linkiem lub plikiem. Po instalacji aplikacja pojawia się też na liście celów, gdy udostępniasz coś z innych aplikacji.',
        supported: () => 'share' in navigator,
        actions: [
          { label: 'Udostępnij link', primary: true, run: () => shareLink() },
          { label: 'Udostępnij plik', run: () => shareFile() },
        ],
      },
      {
        id: 'clipboard',
        title: 'Schowek',
        api: 'navigator.clipboard.writeText() · read()',
        desc: 'Asynchroniczny dostęp do schowka: kopiowanie tekstu i odczyt zawartości po zgodzie użytkownika.',
        supported: () => 'clipboard' in navigator && 'writeText' in navigator.clipboard,
        actions: [
          { label: 'Kopiuj', primary: true, run: () => copyText() },
          { label: 'Wklej', run: () => pasteText() },
        ],
      },
    ],
  },
  {
    title: 'Urządzenie i interfejs',
    desc: 'Dostęp do zachowań sprzętu i nowoczesne mechanizmy interfejsu, które dotąd były zarezerwowane dla aplikacji natywnych.',
    features: [
      {
        id: 'pip',
        title: 'Pływające okno',
        api: 'documentPictureInPicture.requestWindow()',
        desc: 'Dowolny fragment HTML w oknie zawsze na wierzchu — tutaj stoper, który zostaje widoczny, gdy przełączysz się do innej aplikacji.',
        supported: () => 'documentPictureInPicture' in window,
        actions: [{ label: 'Otwórz stoper', primary: true, run: () => openPip() }],
      },
      {
        id: 'wakelock',
        title: 'Ekran zawsze włączony',
        api: 'navigator.wakeLock.request("screen")',
        desc: 'Zapobiega wygaszaniu ekranu — przydatne przy przepisach, prezentacjach i nawigacji.',
        supported: () => 'wakeLock' in navigator,
        actions: [{ label: 'Włącz blokadę', primary: true, id: 'wakelock-btn', run: () => toggleWakeLock() }],
      },
      {
        id: 'vt',
        title: 'Płynne przejścia',
        api: 'document.startViewTransition() · @view-transition',
        desc: 'Animowane przejścia między stanami interfejsu i między stronami bez bibliotek. Zmiana motywu odsłania nowy wygląd kołem od miejsca kliknięcia.',
        supported: () => 'startViewTransition' in document,
        actions: [{ label: 'Zmień motyw', primary: true, run: (e) => toggleTheme(e) }],
      },
      {
        id: 'vibrate',
        title: 'Wibracje',
        api: 'navigator.vibrate()',
        desc: 'Wzorzec wibracji jako dotykowe potwierdzenie akcji na telefonach z Androidem.',
        supported: () => 'vibrate' in navigator,
        actions: [{
          label: 'Zawibruj', primary: true, run: () => {
            const ok = navigator.vibrate?.([60, 40, 60, 40, 180]);
            log('vibrate', ok ? 'Wysłano wzorzec 60·40·60·40·180 ms.' : 'Urządzenie nie obsługuje wibracji.', !ok);
          },
        }],
      },
    ],
  },
];

/* ---------- Render ---------- */
const ICON_YES = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_NO = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 6h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

function render() {
  const root = $('#features');
  let supportedCount = 0, total = 0, i = 0;
  groups.forEach((g, gi) => {
    const section = document.createElement('section');
    section.className = 'group';
    section.setAttribute('aria-labelledby', `group-${gi}`);
    section.innerHTML = `
      <div class="group-head">
        <span class="group-num">0${gi + 1}</span>
        <h2 id="group-${gi}">${g.title}</h2>
        <p class="group-desc">${g.desc}</p>
      </div>
      <div class="cards"></div>`;
    const cards = $('.cards', section);
    g.features.forEach((f) => {
      let ok = false;
      try { ok = !!f.supported(); } catch {}
      total++; if (ok) supportedCount++;
      const card = document.createElement('article');
      card.className = 'card';
      card.id = `card-${f.id}`;
      card.style.setProperty('--i', i++);
      card.innerHTML = `
        <div>
          <div class="card-head">
            <h3>${f.title}</h3>
            <span class="chip ${ok ? 'yes' : 'no'}">${ok ? ICON_YES + 'Dostępne' : ICON_NO + 'Niedostępne tutaj'}</span>
          </div>
          <code class="api">${f.api}</code>
          <p class="card-desc">${f.desc}</p>
        </div>
        <div class="card-actions"></div>
        <div class="card-extra">${f.extra ? f.extra() : ''}</div>
        <output class="log" id="log-${f.id}"></output>`;
      const actions = $('.card-actions', card);
      f.actions.forEach((a, ai) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `btn btn-sm ${a.primary ? 'btn-primary' : ''}`;
        b.id = a.id || `btn-${f.id}-${ai}`;
        b.textContent = a.label;
        b.addEventListener('click', async (e) => {
          try { await a.run(e); } catch (err) { log(f.id, `${err.name || 'Błąd'}: ${err.message}`, true); }
        });
        actions.append(b);
      });
      cards.append(card);
    });
    root.append(section);
  });
  requestAnimationFrame(() => { $('#support-fill').style.width = `${(supportedCount / total) * 100}%`; });
  $('#support-text').textContent = `Twoja przeglądarka obsługuje ${supportedCount} z ${total} prezentowanych możliwości.`;
}

/* ---------- Instalacja ---------- */
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredPrompt = e;
  $('#install-btn').hidden = false;
});
window.addEventListener('appinstalled', () => {
  state.deferredPrompt = null;
  $('#install-btn').hidden = true;
  toast('Aplikacja zainstalowana. Znajdziesz ją wśród swoich programów.');
  log('install', 'Zdarzenie appinstalled – instalacja zakończona.');
});

async function promptInstall() {
  if (isInstalled()) return log('install', `Działasz już w zainstalowanej aplikacji (display-mode: ${displayMode()}).`);
  if (!state.deferredPrompt) {
    const ios = /iPhone|iPad/.test(navigator.userAgent);
    return log('install', ios
      ? 'Na iOS: stuknij „Udostępnij”, a potem „Do ekranu początkowego”.'
      : 'Przeglądarka nie zaproponowała jeszcze instalacji. Użyj ikony instalacji w pasku adresu lub menu „Zainstaluj aplikację”.', !ios);
  }
  state.deferredPrompt.prompt();
  const { outcome } = await state.deferredPrompt.userChoice;
  log('install', outcome === 'accepted' ? 'Użytkownik zaakceptował instalację.' : 'Instalacja odrzucona – przycisk zostanie, gdy zmienisz zdanie.');
  if (outcome === 'accepted') state.deferredPrompt = null;
}

/* ---------- Odznaka i powiadomienia ---------- */
async function setBadge(n) {
  state.badge = Math.max(0, n);
  if (!('setAppBadge' in navigator)) {
    document.title = (state.badge ? `(${state.badge}) ` : '') + 'Pokaz PWA — nowoczesne możliwości aplikacji webowych';
    return log('badge', `Brak API odznak – licznik ${state.badge} pokazano w tytule karty.`);
  }
  if (state.badge) await navigator.setAppBadge(state.badge); else await navigator.clearAppBadge();
  log('badge', state.badge ? `Odznaka: ${state.badge}. ${isInstalled() ? '' : 'Widoczna po instalacji aplikacji.'}` : 'Odznaka wyczyszczona.');
}

async function sendNotification() {
  if (!('Notification' in window)) return log('notify', 'Powiadomienia nie są obsługiwane.', true);
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return log('notify', `Brak zgody na powiadomienia (${perm}).`, true);
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification('Cześć z Pokazu PWA 👋', {
    body: 'To powiadomienie wysłał service worker. Wybierz akcję poniżej.',
    icon: './icons/icon-192.png',
    badge: './icons/badge-96.png',
    tag: 'demo',
    renotify: true,
    actions: [{ action: 'badge', title: 'Ustaw odznakę' }, { action: 'dismiss', title: 'Zamknij' }],
    data: { sentAt: Date.now() },
  });
  log('notify', 'Powiadomienie wysłane. Kliknięcie wróci do tej karty.');
}

/* ---------- Offline / cache ---------- */
async function showCache() {
  const keys = await caches.keys();
  if (!keys.length) return log('offline', 'Cache jest pusty – odśwież stronę, by service worker go wypełnił.');
  const parts = await Promise.all(keys.map(async (k) => {
    const reqs = await (await caches.open(k)).keys();
    return `${k}: ${reqs.length} plików (${reqs.slice(0, 4).map((r) => new URL(r.url).pathname).join(', ')}${reqs.length > 4 ? ', …' : ''})`;
  }));
  log('offline', parts.join('\n'));
}

async function checkUpdate() {
  const reg = state.swReg || await navigator.serviceWorker.getRegistration();
  if (!reg) return log('offline', 'Service worker nie jest zarejestrowany.', true);
  await reg.update();
  log('offline', reg.waiting || reg.installing ? 'Znaleziono nową wersję – trwa instalacja.' : 'Masz najnowszą wersję aplikacji.');
}

/* ---------- Background Sync ---------- */
async function queueNote() {
  const input = $('#note-input');
  const text = input.value.trim();
  if (!text) { input.focus(); return log('sync', 'Wpisz treść notatki.', true); }
  await PokazDB.add({ text });
  input.value = '';
  const queued = (await PokazDB.all()).length;
  const reg = await navigator.serviceWorker.ready;
  if ('sync' in reg) {
    await reg.sync.register('outbox');
    log('sync', navigator.onLine
      ? `W kolejce: ${queued}. Sieć jest dostępna, więc wysyłka nastąpi za chwilę. Wyłącz sieć, by zobaczyć opóźnioną wysyłkę.`
      : `W kolejce: ${queued}. Jesteś offline – notatka wyśle się automatycznie po powrocie sieci.`);
  } else {
    log('sync', `Brak Background Sync – wysyłam przy zdarzeniu „online” (${queued} w kolejce).`);
    if (navigator.onLine) flushFallback();
  }
}
async function flushFallback() {
  const items = await PokazDB.all();
  if (!items.length) return;
  await PokazDB.clear();
  log('sync', `Wysłano ${items.length} z kolejki (tryb zapasowy).`);
}

async function registerPeriodic() {
  const reg = await navigator.serviceWorker.ready;
  if (!('periodicSync' in reg)) return log('periodic', 'Periodic Background Sync niedostępny w tej przeglądarce.', true);
  const status = await navigator.permissions.query({ name: 'periodic-background-sync' }).catch(() => ({ state: 'unknown' }));
  if (status.state !== 'granted') return log('periodic', `Uprawnienie: ${status.state}. Zainstaluj aplikację i używaj jej regularnie – przeglądarka przyzna je automatycznie.`, true);
  await reg.periodicSync.register('refresh-content', { minInterval: 12 * 60 * 60 * 1000 });
  const tags = await reg.periodicSync.getTags();
  log('periodic', `Zarejestrowano: ${tags.join(', ')} (min. co 12 h).`);
}

/* ---------- Pamięć ---------- */
async function showStorage(verbose) {
  if (!navigator.storage?.estimate) return;
  const { usage, quota } = await navigator.storage.estimate();
  const persisted = await navigator.storage.persisted?.();
  $('#storage-status').textContent = `${fmtBytes(usage)}${persisted ? ' · trwała' : ''}`;
  if (verbose) log('storage', `Zajęte ${fmtBytes(usage)} z dostępnych ${fmtBytes(quota)} (${((usage / quota) * 100).toFixed(3)}%). Trwała: ${persisted ? 'tak' : 'nie'}.`);
}
async function requestPersist() {
  const granted = await navigator.storage.persist();
  log('storage', granted ? 'Przeglądarka zgodziła się zachować dane na stałe.' : 'Odmowa – przeglądarka częściej przyznaje to zainstalowanym lub często używanym aplikacjom.', !granted);
  showStorage();
}

/* ---------- Pliki ---------- */
const pickerOpts = {
  types: [{ description: 'Tekst', accept: { 'text/plain': ['.txt'], 'text/markdown': ['.md'] } }],
  excludeAcceptAllOption: false,
};

async function loadFile(file, handle) {
  state.fileHandle = handle || null;
  $('#editor').value = await file.text();
  $('#file-meta').textContent = `${file.name} · ${fmtBytes(file.size)}${handle ? ' · zapis w miejscu' : ''}`;
  log('files', `Otwarto ${file.name}.`);
}

async function openFile() {
  if (!('showOpenFilePicker' in window)) {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.txt,.md,text/plain' });
    input.onchange = () => input.files[0] && loadFile(input.files[0]);
    input.click();
    return;
  }
  try {
    const [handle] = await showOpenFilePicker(pickerOpts);
    await loadFile(await handle.getFile(), handle);
  } catch (e) { if (e.name !== 'AbortError') throw e; }
}

async function saveFile(asNew) {
  const text = $('#editor').value;
  if (!('showSaveFilePicker' in window)) {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: 'notatka.txt' });
    a.click(); URL.revokeObjectURL(a.href);
    return log('files', 'Brak File System Access – plik pobrano jako kopię.');
  }
  try {
    let handle = state.fileHandle;
    if (asNew || !handle) handle = await showSaveFilePicker({ ...pickerOpts, suggestedName: 'notatka.txt' });
    if ((await handle.queryPermission?.({ mode: 'readwrite' })) !== 'granted') await handle.requestPermission?.({ mode: 'readwrite' });
    const w = await handle.createWritable();
    await w.write(text);
    await w.close();
    state.fileHandle = handle;
    $('#file-meta').textContent = `${handle.name} · ${fmtBytes(new Blob([text]).size)} · zapis w miejscu`;
    log('files', `Zapisano ${handle.name} bezpośrednio na dysku.`);
  } catch (e) { if (e.name !== 'AbortError') throw e; }
}

/* ---------- Udostępnianie i schowek ---------- */
async function shareLink() {
  if (!navigator.share) return log('share', 'Web Share niedostępne – użyj przycisku „Kopiuj” w karcie Schowek.', true);
  try {
    await navigator.share({ title: 'Pokaz PWA', text: 'Zobacz, co potrafią dziś aplikacje webowe.', url: new URL('./', location.href).href });
    log('share', 'Udostępniono link.');
  } catch (e) { if (e.name !== 'AbortError') throw e; else log('share', 'Anulowano udostępnianie.'); }
}
async function shareFile() {
  const file = new File([$('#editor')?.value || 'Pozdrowienia z Pokazu PWA!'], 'pokaz-pwa.txt', { type: 'text/plain' });
  if (!navigator.canShare?.({ files: [file] })) return log('share', 'Ta przeglądarka nie udostępnia plików przez Web Share.', true);
  try {
    await navigator.share({ files: [file], title: 'Notatka z Pokazu PWA' });
    log('share', 'Udostępniono plik pokaz-pwa.txt (treść z edytora).');
  } catch (e) { if (e.name !== 'AbortError') throw e; else log('share', 'Anulowano udostępnianie.'); }
}
async function copyText() {
  const text = `Pokaz PWA – ${new URL('./', location.href).href}`;
  await navigator.clipboard.writeText(text);
  log('clipboard', `Skopiowano: „${text}”`);
}
async function pasteText() {
  const text = await navigator.clipboard.readText();
  log('clipboard', text ? `Ze schowka: „${text.slice(0, 160)}${text.length > 160 ? '…' : ''}”` : 'Schowek jest pusty.');
}

/* ---------- Picture-in-Picture ---------- */
async function openPip() {
  if (!('documentPictureInPicture' in window)) return log('pip', 'Document Picture-in-Picture działa w Chrome i Edge na komputerze.', true);
  if (state.pipWindow) { state.pipWindow.focus?.(); return; }
  const pip = await documentPictureInPicture.requestWindow({ width: 280, height: 160 });
  state.pipWindow = pip;
  [...document.styleSheets].forEach((s) => {
    try {
      const style = document.createElement('style');
      style.textContent = [...s.cssRules].map((r) => r.cssText).join('');
      pip.document.head.append(style);
    } catch { if (s.href) pip.document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: s.href })); }
  });
  pip.document.documentElement.dataset.theme = document.documentElement.dataset.theme;
  pip.document.body.innerHTML = `
    <div style="display:grid;place-items:center;gap:10px;height:100vh;padding:16px;text-align:center">
      <div class="eyebrow" style="margin:0">Stoper · Pokaz PWA</div>
      <div id="t" style="font:600 2.6rem/1 var(--mono);letter-spacing:-.02em">00:00.0</div>
      <button class="btn btn-sm btn-primary" id="p">Pauza</button>
    </div>`;
  let start = performance.now(), paused = false, acc = 0;
  const t = pip.document.getElementById('t');
  const tick = () => {
    if (pip.closed) return;
    const ms = paused ? acc : acc + performance.now() - start;
    const m = String(Math.floor(ms / 60000)).padStart(2, '0');
    const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
    t.textContent = `${m}:${s}.${Math.floor((ms % 1000) / 100)}`;
    pip.requestAnimationFrame(tick);
  };
  pip.document.getElementById('p').onclick = (e) => {
    if (paused) { start = performance.now(); paused = false; e.target.textContent = 'Pauza'; }
    else { acc += performance.now() - start; paused = true; e.target.textContent = 'Wznów'; }
  };
  tick();
  pip.addEventListener('pagehide', () => { state.pipWindow = null; log('pip', 'Zamknięto pływające okno.'); });
  log('pip', 'Stoper otwarty w oknie zawsze na wierzchu. Przełącz się na inną aplikację.');
}

/* ---------- Wake Lock ---------- */
async function toggleWakeLock() {
  const btn = $('#wakelock-btn');
  if (state.wakeLock) {
    await state.wakeLock.release();
    return;
  }
  if (!('wakeLock' in navigator)) return log('wakelock', 'Screen Wake Lock niedostępny.', true);
  state.wakeLock = await navigator.wakeLock.request('screen');
  btn.textContent = 'Wyłącz blokadę';
  log('wakelock', 'Ekran nie zgaśnie, dopóki ta karta jest widoczna.');
  state.wakeLock.addEventListener('release', () => {
    state.wakeLock = null;
    btn.textContent = 'Włącz blokadę';
    log('wakelock', 'Blokada zwolniona.');
  });
}

/* ---------- Motyw z View Transition ---------- */
function toggleTheme(e) {
  const root = document.documentElement;
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  const apply = () => {
    root.dataset.theme = next;
    localStorage.setItem('theme', next);
    $('meta[name="theme-color"]').content = next === 'dark' ? '#111614' : '#1f4d43';
  };
  const x = e?.clientX ?? innerWidth / 2;
  const y = e?.clientY ?? 0;
  root.style.setProperty('--vt-x', `${x}px`);
  root.style.setProperty('--vt-y', `${y}px`);
  root.style.setProperty('--vt-r', `${Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))}px`);
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    apply();
  } else {
    document.startViewTransition(apply);
  }
  log('vt', `Motyw: ${next === 'dark' ? 'ciemny' : 'jasny'}${document.startViewTransition ? ' (View Transition)' : ''}.`);
}

/* ---------- Status ---------- */
function updateNet() {
  const on = navigator.onLine;
  $('#net-dot').className = `dot ${on ? 'on' : 'off'}`;
  $('#net-status').textContent = on ? 'Online' : 'Offline';
}
window.addEventListener('online', () => { updateNet(); toast('Połączenie przywrócone.'); if (!('SyncManager' in window)) flushFallback(); });
window.addEventListener('offline', () => { updateNet(); toast('Jesteś offline – aplikacja nadal działa.'); });

function updateMode() {
  const labels = { browser: 'Karta przeglądarki', standalone: 'Samodzielne okno', 'window-controls-overlay': 'Własny pasek tytułu', tabbed: 'Okno z kartami', fullscreen: 'Pełny ekran', 'minimal-ui': 'Minimalny interfejs' };
  $('#mode-status').textContent = labels[displayMode()];
  $('#install-btn').hidden = isInstalled() || !state.deferredPrompt;
}
['standalone', 'window-controls-overlay', 'tabbed', 'fullscreen', 'minimal-ui'].forEach((m) =>
  matchMedia(`(display-mode: ${m})`).addEventListener('change', updateMode));

/* ---------- Service worker ---------- */
async function registerSW() {
  const status = $('#sw-status');
  if (!('serviceWorker' in navigator)) { status.textContent = 'Nieobsługiwany'; return; }
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
    state.swReg = reg;
    const setStatus = () => {
      status.textContent = navigator.serviceWorker.controller ? 'Aktywny' : (reg.installing ? 'Instalacja…' : 'Gotowy');
    };
    setStatus();
    let updating = false;
    const offerUpdate = (worker) => toast('Dostępna nowa wersja aplikacji.', { label: 'Odśwież', run: () => { updating = true; worker.postMessage('skipWaiting'); } });
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        setStatus();
        if (w.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(w);
        if (w.state === 'activated') showStorage();
      });
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      setStatus();
      if (updating) location.reload();
    });
    navigator.serviceWorker.addEventListener('message', (e) => {
      const d = e.data || {};
      if (d.type === 'synced') { log('sync', `Service worker wysłał w tle ${d.count} ${d.count === 1 ? 'notatkę' : 'notatki'}.`); toast('Notatki z kolejki zostały wysłane.'); }
      if (d.type === 'periodic') log('periodic', `Odświeżono treści w tle o ${new Date(d.at).toLocaleTimeString('pl-PL')}.`);
      if (d.type === 'notification-click') {
        focusCard('notify');
        log('notify', `Kliknięto powiadomienie (akcja: ${d.action}).`);
        if (d.action === 'badge') setBadge(state.badge + 1);
      }
    });
  } catch (e) {
    status.textContent = 'Błąd';
    console.error(e);
  }
}

/* ---------- Obsługa uruchomień (share target, protokół, skróty, pliki) ---------- */
function handleLaunchParams() {
  const p = new URLSearchParams(location.search);
  const shared = ['share_title', 'share_text', 'share_url'].map((k) => p.get(k)).filter(Boolean);
  if (shared.length) {
    showLaunch('Odebrano udostępnioną treść', shared.join('\n'));
    focusCard('share');
  }
  if (p.has('protocol')) {
    showLaunch('Otwarto link web+pokaz:', p.get('protocol'));
    focusCard('launch');
  }
  switch (p.get('action')) {
    case 'note': focusCard('sync'); setTimeout(() => $('#note-input')?.focus(), 400); break;
    case 'open': focusCard('files'); showLaunch('Skrót: Otwórz plik', 'Kliknij „Otwórz”, aby wybrać plik z dysku.'); break;
    case 'badge': setBadge(state.badge + 1); focusCard('badge'); break;
  }
}

function setupLaunchQueue() {
  if (!('launchQueue' in window)) return;
  launchQueue.setConsumer(async (params) => {
    if (params.files?.length) {
      const handle = params.files[0];
      const file = await handle.getFile();
      await loadFile(file, handle);
      showLaunch('Otwarto plik z systemu', `${file.name} – załadowany do edytora.`);
      focusCard('files');
    } else if (params.targetURL) {
      const url = new URL(params.targetURL);
      if (url.search && url.search !== location.search) {
        history.replaceState(null, '', url.pathname + url.search);
        handleLaunchParams();
      }
    }
  });
}

/* ---------- Start ---------- */
render();
updateNet();
updateMode();
registerSW().then(() => showStorage());
setupLaunchQueue();
handleLaunchParams();

$('#install-btn').addEventListener('click', promptInstall);
$('#theme-toggle').addEventListener('click', toggleTheme);
$('#launch-close').addEventListener('click', () => {
  $('#launch-panel').hidden = true;
  history.replaceState(null, '', './');
});
